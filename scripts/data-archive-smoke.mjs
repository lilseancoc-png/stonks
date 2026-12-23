#!/usr/bin/env node
// Checks for the data storage work (2026-12-04): the dated archive
// (lib/data-archive.mjs + scripts/data-archive.mjs), the closed-trade archives
// (lib/closed-archive.mjs), the Unified Signal forward record, the Mac copy's
// CSV and browse page (lib/archive-browse.mjs), and the GPU marketplace gauge.
// Every number written must read back as the same number. No network.
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  archiveKey, parseArchiveKey, packArchive, unpackArchive, flowDays, mergeFlowDay, gradeRun, mergeGradesDay, newsReadOf, mergeNewsDay,
  chainSnapshot, chainsDay, isPostCloseBuild, isInSessionBuild, intradayRun, mergeIntradayDay, ARCHIVE_KINDS, signalRun, mergeSignalDay, backupsToPrune, tradingDaysBetween, archiveStatus, isBackupLocalKey, BACKUP_LOCAL_EXTRA, ARCHIVE_PREFIX,
} from "../lib/data-archive.mjs";
import { runDataArchive } from "./data-archive.mjs";
import { foldClosed, allTimeSummary } from "../lib/closed-archive.mjs";
import { updateUnifiedRecord } from "../lib/unified-signal-record.mjs";
import { archiveDayCsv, csvField, browseIndexHtml } from "../lib/archive-browse.mjs";
import { gpuMarketplaceChange } from "../lib/shadow-signals.mjs";

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };

// --- keys --------------------------------------------------------------------
eq(archiveKey("grades", "2026-12-04"), "_stonks/archive/v1/grades/2026/2026-12-04.json.gz", "dated key");
eq(parseArchiveKey(archiveKey("chains", "2026-01-02")), { kind: "chains", date: "2026-01-02" }, "key parses back");
eq(parseArchiveKey("_stonks/archive/v1/chains/2025/2026-01-02.json.gz"), null, "year folder must match the date");
assert.throws(() => archiveKey("nope", "2026-12-04")); n++;
ok(packArchive({ a: 1 })[0] === 0x1f, "packed as gzip");
eq(unpackArchive(packArchive({ a: 1.23456789 })), { a: 1.23456789 }, "round trip keeps every digit");

// --- flow: a newer copy of a print wins, nothing doubles ------------------------
const e1 = { scannedAt: "2026-12-03T15:00:00Z", symbol: "AAA", side: "call", strike: 100, expSec: 1798761600, volume: 10, oi: 5 };
const e2 = { ...e1, oi: 900 };
const e3 = { ...e1, scannedAt: "2026-12-04T15:00:00Z" };
const days = flowDays({ entries: [e1, e3] });
eq([...days.keys()], ["2026-12-03", "2026-12-04"], "flags split by ET day");
const f1 = mergeFlowDay(null, [e1], { date: "2026-12-03", nowIso: "a" });
const f2 = mergeFlowDay(f1, [e2], { date: "2026-12-03", nowIso: "b" });
eq([f2.count, f2.entries[0].oi], [1, 900], "the newer copy of one print replaces it");

// --- grades: exact numbers, one run per build ------------------------------------
const gradesPayload = { builtAtIso: "2026-12-03T16:00:00Z", gradeModelVersion: "g", minConviction: 4, grades: {
  BBB: { symbol: "BBB", total: -4.125, side: "put", conviction: 4.125, pillars: { fundamentals: { score: -1.5 }, technicals: { score: -2 } }, spot: 55.1234, rsi: 31.27, ivPctile: 88, sentiment: "bearish", sector: "Energy" },
  AAA: { symbol: "AAA", total: 6.5, side: "call", conviction: 6.5, pillars: { fundamentals: { score: 2 }, narrative: { score: 1.25 } }, spot: 101.5, sector: "Tech, Hardware" } } };
const run = gradeRun(gradesPayload);
eq(run.rows.map((r) => r[0]), ["AAA", "BBB"], "rows sorted by symbol");
eq([run.rows[1][1], run.rows[1][4], run.rows[1][10]], [-4.125, -1.5, 55.1234], "stored numbers are the payload's numbers");
const gd = mergeGradesDay(mergeGradesDay(null, run, { date: "2026-12-03", nowIso: "a" }), run, { date: "2026-12-03", nowIso: "b" });
eq(gd.count, 1, "the same build is kept once");
const gcsv = archiveDayCsv(unpackArchive(packArchive(gd)))[0];
ok(gcsv.csv.includes('"Tech, Hardware"') && gcsv.csv.split("\n")[2].startsWith("2026-12-03T16:00:00Z,BBB,-4.125,put,4.125,-1.5,-2,"), "CSV row carries the exact numbers, commas quoted");

// --- news: a cached read is kept once, a new read adds a row ----------------------
const news = { builtAt: "2026-12-03T15:00:00Z", sentiment: "bullish", paragraph: "p", headlines: [{ title: "T1", publisher: "X" }] };
const nd = mergeNewsDay(mergeNewsDay(null, [newsReadOf("AAA", news)], { date: "d", nowIso: "a" }), [newsReadOf("AAA", news), newsReadOf("AAA", { ...news, builtAt: "2026-12-03T17:00:00Z", headlines: [{ title: "T2" }] })], { date: "d", nowIso: "b" });
eq([nd.count, nd.symbols], [2, 1], "two distinct reads of one name");
eq(archiveDayCsv(nd).map((p) => p.rows), [2, 2], "reads and headlines CSVs");

// --- chains: after the close only, every contract kept ---------------------------
ok(isPostCloseBuild("2026-12-03T21:10:00Z") && !isPostCloseBuild("2026-12-03T16:00:00Z") && !isPostCloseBuild("2026-12-05T21:10:00Z"), "16:10 ET on a trading day only");
const snap = chainSnapshot("AAA", { spot: 100, quoteAsOf: "q", chains: { 1798761600: { c: [{ s: 100, b: 1.1, a: 1.2, l: 1.15, iv: 0.31, oi: 10, v: 3 }], p: [{ s: 95, b: 0.5, a: 0.6, l: 0.55, iv: 0.35, oi: 4, v: 1 }] }, 1799366400: { c: [], p: [] } } });
eq([snap.contracts, snap.expirations.length], [2, 1], "empty expirations dropped");
const cd = chainsDay([snap], { date: "2026-12-03", at: "x", nowIso: "y" });
const ccsv = archiveDayCsv(cd)[0];
eq(ccsv.rows, cd.contracts, "one CSV row per contract");
ok(ccsv.csv.includes("AAA,100,q,2027-01-01,call,100,1.1,1.2,1.15,0.31,10,3"), "contract fields in order, expiry as a date");

// --- chains at every build during the session (2026-12-07) ------------------------
ok(isInSessionBuild("2026-12-03T15:00:00Z") && isInSessionBuild("2026-12-03T20:30:00Z") && !isInSessionBuild("2026-12-03T14:00:00Z") && !isInSessionBuild("2026-12-03T21:10:00Z") && !isInSessionBuild("2026-12-05T15:00:00Z"), "10:00-15:59 ET on a trading day only (pre-open and the close excluded)");
ok(!isInSessionBuild("2026-11-27T18:30:00Z") && isPostCloseBuild("2026-11-27T18:30:00Z"), "a half day's 13:30 build counts as after its 13:00 close");
ok(ARCHIVE_KINDS.includes("chains-intraday"), "a kind of its own");
const snap2 = { ...snap, spot: 101 };
let idd = mergeIntradayDay(null, intradayRun([snap], { at: "2026-12-03T15:00:00Z" }), { date: "2026-12-03", nowIso: "a" });
idd = mergeIntradayDay(idd, intradayRun([snap2], { at: "2026-12-03T20:30:00Z" }), { date: "2026-12-03", nowIso: "b" });
idd = mergeIntradayDay(idd, intradayRun([snap2], { at: "2026-12-03T15:00:00Z" }), { date: "2026-12-03", nowIso: "c" });
eq([idd.count, idd.contracts, idd.runs.map((x) => x.at), idd.runs[0].symbols.AAA.spot], [2, 4, ["2026-12-03T15:00:00Z", "2026-12-03T20:30:00Z"], 101], "one run per build, a rerun replaces its own run");
eq(intradayRun([], { at: "x" }), null, "no chains, no run");
const icsv = archiveDayCsv(idd);
eq(icsv.map((p) => [p.name, p.rows]), [["chains-1000", 2], ["chains-1530", 2]], "one CSV per build, named by its ET time");
ok(icsv[1].csv.split("\n")[1].startsWith("2026-12-03T20:30:00Z,AAA,101,q,2027-01-01,call,100,1.1,1.2"), "each row carries its build time; numbers unchanged");

// --- unified signal day ----------------------------------------------------------
const uni = { builtAtIso: "2026-12-03T16:00:00Z", snapshotId: "s", decisions: [{ symbol: "AAA", status: "eligible", direction: "bullish", grade: 6.5, quote: { value: 101.5 }, supporting: [1, 2], opposing: [], blocks: [] }] };
const sd = mergeSignalDay(null, signalRun(uni), { date: "2026-12-03", nowIso: "a" });
eq(sd.runs[0].rows[0].slice(0, 5), ["AAA", "eligible", "bullish", 6.5, 101.5], "decision row");

// --- backups: 30 days + month ends -------------------------------------------------
const bdays = []; for (let d = new Date("2026-09-01T12:00:00Z"); d <= new Date("2026-12-04T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) bdays.push(d.toISOString().slice(0, 10));
const pruned = backupsToPrune(bdays, "2026-12-04");
ok(!pruned.includes("2026-09-30") && !pruned.includes("2026-10-31") && pruned.includes("2026-09-15") && !pruned.includes("2026-11-20"), "month ends and the last 30 days stay");
{
  // Every named backup file must be one the site really writes (a typo backs up nothing).
  const { execFileSync } = await import("node:child_process");
  const named = (n) => { try { return execFileSync("grep", ["-rlF", '"' + n + '"', "lib", "scripts"], { encoding: "utf8" }).split("\n").some((f) => f && !/data-archive(-smoke)?\.mjs$/.test(f)); } catch { return false; } };
  eq(BACKUP_LOCAL_EXTRA.filter((n) => !named(n)), [], "every extra backup name is a key the site writes");
}
ok(isBackupLocalKey("picks-accuracy.json") && isBackupLocalKey("engines-state.json") && !isBackupLocalKey("day-trades-log.json") && !isBackupLocalKey("AAPL.json"), "which local files are backed up");

// --- status: missing trading days ---------------------------------------------------
eq(tradingDaysBetween("2026-11-25", "2026-12-01"), ["2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01"], "Thanksgiving and the weekend skipped");
const st = archiveStatus([{ key: archiveKey("grades", "2026-11-25"), size: 10 }, { key: archiveKey("grades", "2026-12-01"), size: 20 }, { key: "_stonks/other.json", size: 99 }], { nowIso: "n" });
const gs = st.kinds.find((k) => k.kind === "grades");
eq([gs.objects, gs.bytes, gs.days, gs.missing, gs.missingDates], [2, 30, 2, 2, ["2026-11-27", "2026-11-30"]], "two missing trading days between the first and last");
eq(st.totals, { objects: 2, bytes: 30, missing: 2, onMacOnly: 0, onMacBytes: 0 }, "totals add the kinds");

// --- the Owner page script starts with the site's holiday map ------------------------
{
  const { dataArchiveClient } = await import("./render/data-archive-client.mjs");
  const doc = { getElementById: () => null };
  for (const holidays of [{ "2026-12-25": "Christmas" }, ["2026-12-25"], undefined]) {
    let threw = null;
    try { dataArchiveClient({}, doc, { owner: () => true, fetchData: async () => null, holidays }); } catch (e) { threw = e.message; }
    eq(threw, null, "the page script starts with holidays as " + (Array.isArray(holidays) ? "a list" : typeof holidays));
  }
}

// --- the whole run against a fake store ----------------------------------------------
{
  const objs = new Map();
  const store = {
    rawGet: async (k) => objs.get(k) ?? null, rawPut: async (k, b) => { objs.set(k, Buffer.from(b)); }, rawDel: async (k) => { objs.delete(k); },
    rawList: async (p) => [...objs].filter(([k]) => k.startsWith(p)).map(([k, v]) => ({ key: k, size: v.length, uploadedAt: "t" })),
  };
  objs.set("_stonks/sports/v1/journal/entries.json", Buffer.from('{"events":[1]}'));
  objs.set("webull-closes.json", Buffer.from('{"rows":[7]}')); // a request-time key, never in data/ after the wipe
  const dir = await mkdtemp(join(tmpdir(), "da-"));
  const closeGrades = { ...gradesPayload, builtAtIso: "2026-12-03T21:10:00Z" }; // the 16:10 ET build
  await writeFile(join(dir, "grades.json"), JSON.stringify(closeGrades));
  await writeFile(join(dir, "unusual-log.json"), JSON.stringify({ entries: [e1, e3] }));
  await writeFile(join(dir, "AAA.json"), JSON.stringify({ spot: 100, chains: { 1798761600: { c: [{ s: 100, b: 1, a: 1.1 }], p: [] } }, news }));
  await writeFile(join(dir, "picks-accuracy.json"), JSON.stringify({ closed: [1, 2, 3] }));
  const quiet = () => {};
  const dry = await runDataArchive({ store, dataDir: dir, owner: "bake", nowIso: "2026-12-03T21:15:00Z", log: quiet, write: false });
  ok(![...objs.keys()].some((k) => k.startsWith(ARCHIVE_PREFIX)), "a dry run writes nothing");
  ok(dry.length > 0, "and still reports each kind");
  const res = await runDataArchive({ store, dataDir: dir, owner: "bake", nowIso: "2026-12-03T21:15:00Z", log: quiet });
  eq(res.filter((r) => r.state === "failed"), [], "no step failed");
  const backup = unpackArchive(objs.get(archiveKey("backups", "2026-12-03")));
  eq([backup.files["picks-accuracy.json"], backup.files["_stonks/sports/v1/journal/entries.json"]], [{ closed: [1, 2, 3] }, { events: [1] }], "the backup holds the local file and the raw record as they were");
  eq(backup.files["webull-closes.json"], { rows: [7] }, "the Webull closes log is read from the store root");
  ok(objs.has(archiveKey("chains", "2026-12-03")) && objs.has(archiveKey("flow", "2026-12-04")), "chains after the close; every flow day in the log");
  const again = await runDataArchive({ store, dataDir: dir, owner: "unusual", nowIso: "2026-12-03T22:00:00Z", log: quiet });
  ok(again.every((r) => r.state === "unchanged"), "an unchanged day is not written again");
  const status = JSON.parse(await (await import("node:fs/promises")).readFile(join(dir, "data-archive-status.json"), "utf8"));
  ok(status.kinds.length === ARCHIVE_KINDS.length && ARCHIVE_KINDS.length === 10 && status.lastRun.owner === "bake" && status.builtAtIso === closeGrades.builtAtIso, "the status file for the Owner page");
  ok(!objs.has(archiveKey("chains-intraday", "2026-12-03")), "the close does not go to the intraday kind");
  // A build during the session: its chains go to chains-intraday, and the
  // stock copy leaves them out, naming where they are.
  const midGrades = { ...gradesPayload, builtAtIso: "2026-12-04T16:00:00Z" }; // 11:00 ET
  await writeFile(join(dir, "grades.json"), JSON.stringify(midGrades));
  await writeFile(join(dir, "BBB.json"), JSON.stringify({ spot: 50, staleCopy: true, chains: { 1798761600: { c: [{ s: 50, b: 2, a: 2.2 }], p: [] } } }));
  const mid = await runDataArchive({ store, dataDir: dir, owner: "bake", nowIso: "2026-12-04T16:05:00Z", log: quiet });
  eq(mid.filter((r) => r.state === "failed"), [], "no step failed during the session");
  const iday = unpackArchive(objs.get(archiveKey("chains-intraday", "2026-12-04")));
  eq([iday.count, iday.runs[0].at, iday.runs[0].symbols.AAA.contracts], [1, "2026-12-04T16:00:00Z", 1], "this build's run is kept");
  ok(!objs.has(archiveKey("chains", "2026-12-04")), "no close copy before the close");
  const sday = unpackArchive(objs.get(archiveKey("stocks", "2026-12-04")));
  const aaa = sday?.files?.["AAA.json"];
  ok(aaa && !aaa.chains && aaa.chainsIn === "chains-intraday archive", "the stock copy points to the intraday chains");
  ok(sday.files["BBB.json"]?.chains && !sday.files["BBB.json"].chainsIn && !iday.runs[0].symbols.BBB, "a stale copy (chains not archived this build) keeps its chains in the stock copy");
  // Opening that day on the Mac puts the chains back from the intraday run.
  const mac = await mkdtemp(join(tmpdir(), "da-mac-"));
  const { mkdir: mk, readFile: rf } = await import("node:fs/promises");
  for (const kind of ["stocks", "chains-intraday"]) {
    const key = archiveKey(kind, "2026-12-04");
    await mk(join(mac, "raw", key, ".."), { recursive: true });
    await writeFile(join(mac, "raw", key), objs.get(key));
  }
  const { openDay } = await import("./archive-open.mjs");
  const opened = await openDay({ date: "2026-12-04", kinds: ["stocks"], roots: [mac], to: join(mac, "open"), log: quiet });
  const back = JSON.parse(await rf(join(mac, "open", "2026-12-04", "stocks", "AAA.json"), "utf8"));
  eq([opened.missing, back.chains?.["1798761600"]?.c?.[0]?.a, back.chainsFrom, "chainsIn" in back], [[], 1.1, { kind: "chains-intraday", date: "2026-12-04", at: "2026-12-04T16:00:00Z" }, false], "the opened stock file has its chains again, saying which build they came from");
  await rm(mac, { recursive: true, force: true });
  // A build refused because main moved keeps only its raw chains (--only=chains).
  {
    const refused = await mkdtemp(join(tmpdir(), "da-refused-"));
    const objs2 = new Map();
    const store2 = { ...store, rawGet: async (k) => objs2.get(k) ?? null, rawPut: async (k, b) => { objs2.set(k, Buffer.from(b)); }, rawList: async (p) => [...objs2].filter(([k]) => k.startsWith(p)).map(([k, v]) => ({ key: k, size: v.length, uploadedAt: "t" })) };
    await writeFile(join(refused, "grades.json"), JSON.stringify({ ...gradesPayload, builtAtIso: "2026-12-07T21:10:00Z" }));
    await writeFile(join(refused, "unusual-log.json"), JSON.stringify({ entries: [e1] }));
    await writeFile(join(refused, "AAA.json"), JSON.stringify({ spot: 100, chains: { 1798761600: { c: [{ s: 100, b: 1, a: 1.1 }], p: [] } }, news }));
    const only = await runDataArchive({ store: store2, dataDir: refused, owner: "bake", nowIso: "2026-12-07T21:15:00Z", log: quiet, only: ["chains"] });
    eq(only.map((r) => [r.kind, r.state]), [["chains", "written"]], "a chains-only run writes the chains and nothing else");
    eq([...objs2.keys()].filter((k) => k.startsWith(ARCHIVE_PREFIX)), [archiveKey("chains", "2026-12-07")], "only the close chains object is stored");
    ok(!(await (await import("node:fs/promises")).readdir(refused)).includes("data-archive-status.json"), "a chains-only run writes no status file");
    await rm(refused, { recursive: true, force: true });
  }
  await rm(dir, { recursive: true, force: true });
}

// --- the dealer-gamma history fills recent days from their archived closes ----------
{
  const { readFile: rf } = await import("node:fs/promises");
  const objs = new Map([[archiveKey("chains", "2026-12-02"), packArchive({ kind: "chains", date: "2026-12-02", at: "2026-12-02T21:10:00Z", symbols: { SPY: { spot: 600, chains: { 1797552000: { c: [{ s: 610, oi: 1e5, iv: 0.15 }], p: [{ s: 590, oi: 2e4, iv: 0.15 }] } } } } })]]);
  const store = {
    rawGet: async (k) => objs.get(k) ?? null, rawPut: async (k, b) => { objs.set(k, Buffer.from(b)); }, rawDel: async (k) => { objs.delete(k); },
    rawList: async (p) => [...objs].filter(([k]) => k.startsWith(p)).map(([k, v]) => ({ key: k, size: v.length, uploadedAt: "t" })),
  };
  const dir = await mkdtemp(join(tmpdir(), "da-gamma-"));
  const t = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 2 + i)).toISOString().slice(0, 10));
  await writeFile(join(dir, "SPY.json"), JSON.stringify({ spot: 600, priceSeries: { t, c: t.map(() => 600), v: t.map(() => 1e6) } }));
  await writeFile(join(dir, "grades-daily.json"), JSON.stringify({ days: [{ date: "2026-12-02", totals: {}, shadow: { v: 9, keys: ["sv"], rows: { SPY: [41] } } }] }));
  const row = async () => JSON.parse(await rf(join(dir, "grades-daily.json"), "utf8")).days[0].shadow;
  const run = (write) => runDataArchive({ store, dataDir: dir, owner: "bake", nowIso: "2026-12-03T21:15:00Z", log: () => {}, write });
  await run(false);
  eq((await row()).keys, ["sv"], "a dry run leaves the grade rows alone");
  const res = await run(true);
  const d = await row();
  eq(res.filter((x) => x.kind === "gamma"), [], "the gamma step did not fail");
  ok(d.keys.join() === "sv,gxn" && d.rows.SPY[0] === 41 && d.rows.SPY[1] > 0 && d.mkt.gxSpy > 0, "yesterday's dealer gamma is filled from its archived close");
  await rm(dir, { recursive: true, force: true });
}

// --- closed-trade archives: nothing dropped, nothing doubled -------------------------
{
  const key = (t) => t.id;
  const closed = Array.from({ length: 12 }, (_, i) => ({ id: "t" + i, ret: i % 3 === 0 ? -5 : 10, d: "2026-11-" + String(10 + i) }));
  const a = foldClosed(closed, [], { keep: 8, keyOf: key });
  eq([a.closed.length, a.archive.map(key)], [8, ["t3", "t2", "t1", "t0"]], "oldest four move to the archive, newest first");
  const b = foldClosed([...a.closed, { id: "t12", ret: 4, d: "2026-11-22" }], a.archive, { keep: 8, keyOf: key });
  eq(b.archive.map(key), ["t4", "t3", "t2", "t1", "t0"], "the next fold adds the next oldest");
  const c = foldClosed(b.closed, [...b.archive, b.closed[0]], { keep: 8, keyOf: key });
  ok(!c.archive.some((t) => t.id === b.closed[0].id), "a kept trade never also sits in the archive");
  const all = allTimeSummary(b.closed, b.archive, { valueOf: (t) => t.ret, dateOf: (t) => t.d });
  const wins = [...closed, { ret: 4 }].filter((t) => t.ret > 0).length;
  eq([all.closedCount, all.wins, all.losses, all.archived, all.first, all.last], [13, wins, 13 - wins, 5, "2026-11-10", "2026-11-22"], "all-time counts every trade once");
  eq(all.avg, Math.round(([...closed, { ret: 4 }].reduce((s, t) => s + t.ret, 0) / 13) * 100) / 100, "all-time average");
}

// --- Unified Signal forward record -----------------------------------------------------
{
  const dates = []; for (let d = new Date("2026-10-01T12:00:00Z"); dates.length < 20; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) dates.push(d.toISOString().slice(0, 10));
  const ser = (g) => ({ dates, closes: dates.map((_, i) => 100 * (1 + g) ** i) });
  const series = { AAA: ser(0.01), BBB: ser(-0.01), SPY: ser(0.002) };
  const pay = (at, status) => ({ builtAtIso: at, decisions: [{ symbol: "AAA", status, direction: "bullish", grade: 6, quote: { value: 100 } }, { symbol: "BBB", status, direction: "bearish", grade: -6, quote: { value: 100 } }] });
  let r = updateUnifiedRecord(null, { payload: pay(dates[0] + "T15:00:00Z", "eligible"), series, nowIso: "a" });
  r = updateUnifiedRecord(r, { payload: pay(dates[0] + "T19:30:00Z", "wait"), series, nowIso: "b" });
  eq(r.rows.map((x) => x[2]), ["eligible", "eligible"], "the day's first decision is the one kept");
  const spy10 = (1.002 ** 10 - 1) * 100;
  eq(r.rows[0][8], Math.round(((1.01 ** 10 - 1) * 100 - spy10) * 100) / 100, "excess over SPY, 10 sessions, close to close");
  ok(r.summary.byState.every((g) => g.mean > 0) && r.summary.all.n === 2, "a bearish call that lagged SPY scores as right");
  const late = updateUnifiedRecord(null, { payload: pay(dates[15] + "T15:00:00Z", "eligible"), series, nowIso: "c" });
  eq([late.summary.scored, late.summary.pending], [0, 2], "a call without 10 later sessions waits");
}

// --- CSV and browse page ------------------------------------------------------------------
eq([csvField(1.5), csvField(null), csvField('say "hi", ok'), csvField(-0)], ["1.5", "", '"say ""hi"", ok"', "0"], "CSV fields");
{
  const html = browseIndexHtml({ updatedAtIso: "2026-12-04T12:00:00Z", days: [{ kind: "grades", date: "2026-12-03", bytes: 2048, rows: 85, csv: ["browse/grades/2026/2026-12-03-grades.csv"], gz: "raw/x.gz" }], raw: { objects: 3, bytes: 4096 } });
  ok(html.includes("prefers-color-scheme:dark") && html.includes("2026-12-03-grades.csv") && html.includes("<td class=\"num\">85</td>"), "the browse page lists the day, its rows and its CSV, light and dark");
  ok(!browseIndexHtml({ days: [{ kind: "news", date: "<x>", csv: [], gz: "g" }] }).includes("<x>"), "escaped");
}

// --- engine gate shadows: running totals of trimmed trades --------------------------------
{
  const { foldGatePast, gateScoreboard } = await import("../lib/engines/gate-shadow.mjs");
  const t = (why, pnl, extra = {}) => ({ shadowWhy: why, optionPnlPct: pnl, status: "closed", exitDate: "2026-11-01", ...extra });
  const dropped = [t("news gate: x", 10), t("news gate: x", -4), t("news gate: x", 2, { contract: { structure: "shares" } }),
    t("news gate: x", 50, { status: "left-coverage" }), t("event gate: y", -6, { status: "gate-cleared" }), t("not a gate", 99)];
  const past = foldGatePast({ news: { held: 1, cleared: 0, options: { n: 1, wins: 1, sum: 3 }, shares: { n: 0, wins: 0, sum: 0 } } }, dropped);
  eq(past.news, { held: 5, cleared: 0, options: { n: 3, wins: 2, sum: 9 }, shares: { n: 1, wins: 1, sum: 2 } }, "news: 4 more held, the coverage close not scored, shares apart");
  eq(past.event, { held: 1, cleared: 1, options: { n: 1, wins: 0, sum: -6 }, shares: { n: 0, wins: 0, sum: 0 } }, "event: a cleared trade counts as cleared and scored");
  ok(!("undefined" in past) && Object.keys(past).length === 2, "a non-gate shadow is ignored");
  const sb = gateScoreboard({ engines: { technicals: { shadow: { open: [], closed: [t("news gate: x", -1)], gatePast: past } } } });
  const news = (sb.kinds || sb).news || (Array.isArray(sb.kinds) ? sb.kinds.find((k) => k.kind === "news") : null);
  eq([news.held, news.options.closed, news.options.wins, news.options.avgPct, news.options.archived], [6, 4, 2, 2, 3], "scoreboard adds the kept trade to the totals: (10-4+3-1)/4 = 2.0");
}

// --- Unified Signal record: t over separate days, not rows or overlapping days --------------
{
  const { summarizeUnifiedRecord } = await import("../lib/unified-signal-record.mjs");
  const { addSessions } = await import("../lib/us-equity-calendar.mjs");
  const row = (d, j, e, dir = "bullish") => [d, "S" + j, "eligible", dir, 5, 100, e, 0, e];
  // Four call days exactly 10 sessions apart (the Martin Luther King and Presidents holidays between them).
  const days = ["2026-01-02"]; while (days.length < 4) days.push(addSessions(days[days.length - 1], 10));
  const ex = [[1, 3], [2, 2], [-1, 1], [4, 0]];
  const rows = days.flatMap((d, i) => ex[i].map((e, j) => row(d, j, e)));
  const all = summarizeUnifiedRecord(rows).all;
  eq([all.mean, all.days, all.periods, all.t], [1.5, 4, 4, 3], "day averages 2, 2, 0, 2: mean 1.5, sd 1, t = 1.5 / (1 / sqrt 4) = 3");
  const bear = summarizeUnifiedRecord(rows.map((r) => { const c = r.slice(); c[3] = "bearish"; return c; })).all;
  eq(bear.mean, -1.5, "a bearish call that beat SPY scores negative");
  // The days in between share most of the same 10 sessions: they join the average, never the t.
  const more = summarizeUnifiedRecord([...rows, row(addSessions(days[0], 1), 0, 9), row(addSessions(days[0], 9), 0, 9)]).all;
  eq([more.days, more.periods, more.t], [6, 4, 3], "a call day under 10 sessions after the last counted one adds nothing to the t");
  // 40 calls on 7 separate days is still collecting; the 8th gives a read.
  const long = ["2026-01-02"]; while (long.length < 8) long.push(addSessions(long[long.length - 1], 10));
  const many = long.flatMap((d, i) => Array.from({ length: 6 }, (_, j) => row(d, j, 2 + (i % 2))));
  eq(summarizeUnifiedRecord(many.slice(0, 42)).all.read, "too-few", "7 separate periods: no label yet");
  eq([summarizeUnifiedRecord(many).all.read, summarizeUnifiedRecord(many.map((r) => { const c = r.slice(); c[3] = "bearish"; return c; })).all.read], ["beats", "lags"], "8 separate periods and a t past 2: labeled, either way");
  // 30 days in a row are only 3 separate periods, however high the plain t.
  const run = []; let d = "2026-01-02"; for (let i = 0; i < 30; i++) { run.push(row(d, 0, 2 + (i % 2)), row(d, 1, 2)); d = addSessions(d, 1); }
  const streak = summarizeUnifiedRecord(run).all;
  eq([streak.days, streak.periods, streak.read], [30, 3, "too-few"], "30 days in a row are 3 separate periods");
}

// --- the Mac copy and the drive copy, end to end -------------------------------------------
{
  const { runExport } = await import("./archive-export.mjs");
  const { runDriveCopy } = await import("./archive-to-drive.mjs");
  const { readFile, stat } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  const exists = (p) => stat(p).then(() => true, () => false);
  const day = { v: 1, kind: "grades", date: "2026-08-03", columns: ["symbol", "total"], runs: [{ at: "2026-08-03T15:00:00Z", rows: [["AAA", 4.25], ["B,C", -0.1]] }] };
  const gk = archiveKey("grades", "2026-08-03"), bad = archiveKey("flow", "2026-08-04");
  const objs = new Map([[gk, packArchive(day)], ["_stonks/sports/v1/journal/entries.json", Buffer.from('{"events":[1]}')],
    ["_stonks/published.json", Buffer.from("{}")], ["_stonks/generations/g1/objects/x.json", Buffer.from("{}")], [bad, Buffer.from("not gzip")]]);
  const site = new Map([["grades.json", ['{"a":1}', "u1"]], ["picks-watchlist.json", ['{"w":[]}', null]]]);
  const store = {
    rawList: async (p) => [...objs].filter(([k]) => k.startsWith(p)).map(([k, v]) => ({ key: k, size: v.length, uploadedAt: "r1" })),
    rawGet: async (k) => objs.get(k) ?? null,
    list: async () => [...site].map(([k, [b, u]]) => ({ key: k, size: b.length, uploadedAt: u })),
    get: async (k) => (site.has(k) ? Buffer.from(site.get(k)[0]) : null),
  };
  const mac = await mkdtemp(join(tmpdir(), "mac-")), drive = await mkdtemp(join(tmpdir(), "drive-"));
  const quiet = () => {};
  const r1 = await runExport({ store, dir: mac, nowIso: "2026-08-05T12:00:00Z", log: quiet });
  eq([r1.copied, r1.failed, r1.listed], [4, 1, 5], "copies the archive day, the raw record and both site files; publication internals skipped; a bad .gz fails");
  ok(!(await exists(join(mac, "raw", bad))), "a file that fails its check is not left on disk");
  const m1 = JSON.parse(await readFile(join(mac, "manifest.json"), "utf8"));
  eq(m1.objects["raw:" + gk].sha256, sha(await readFile(join(mac, "raw", gk))), "the manifest checksum is the file on disk");
  eq(sha(await readFile(join(mac, "raw", gk))), sha(objs.get(gk)), "byte for byte the store object");
  const csv = await readFile(join(mac, "browse/grades/2026/2026-08-03-grades.csv"), "utf8");
  eq(csv, 'build_at,symbol,total\n2026-08-03T15:00:00Z,AAA,4.25\n2026-08-03T15:00:00Z,"B,C",-0.1\n', "the CSV holds the stored numbers, unrounded, quoted where needed");
  eq(m1.days.map((d) => [d.kind, d.date, d.rows]), [["grades", "2026-08-03", 2]], "one browsable day with its row count");
  ok((await readFile(join(mac, "index.html"), "utf8")).includes("2026-08-03-grades.csv"), "the index links the CSV");
  const r2 = await runExport({ store, dir: mac, nowIso: "2026-11-15T12:00:00Z", log: quiet });
  eq([r2.same, r2.copied, r2.pruned], [3, 1, 0], "a rerun reads only the request-time file again; nothing is cleared before it is on a drive");
  const d1 = await runDriveCopy({ from: mac, to: drive, nowIso: "2026-11-15T13:00:00Z", log: quiet });
  eq([d1.copied, d1.failed], [4, 0], "every Mac file copied to the drive and checked");
  const d2 = await runDriveCopy({ from: mac, to: drive, nowIso: "2026-11-15T13:05:00Z", log: quiet });
  eq([d2.copied, d2.same], [0, 4], "a second drive copy finds everything already there");
  const r3 = await runExport({ store, dir: mac, nowIso: "2026-11-15T14:00:00Z", log: quiet });
  eq(r3.pruned, 1, "the 104-day-old archive day is cleared from the Mac once it is on the drive");
  ok(!(await exists(join(mac, "raw", gk))) && !(await exists(join(mac, "browse/grades/2026/2026-08-03-grades.csv"))), "its .gz and CSV leave the Mac");
  ok(await exists(join(mac, "raw/_stonks/sports/v1/journal/entries.json")), "an undated record stays");
  eq(sha(await readFile(join(drive, "raw", gk))), sha(objs.get(gk)), "the drive still holds it, byte for byte");
  ok((await readFile(join(drive, "index.html"), "utf8")).includes("2026-08-03"), "the drive's index still lists the day");
  ok(!(await readFile(join(mac, "index.html"), "utf8")).includes("2026-08-03-grades.csv"), "the Mac's index no longer links the cleared file");
  const r4 = await runExport({ store, dir: mac, nowIso: "2026-11-15T15:00:00Z", log: quiet });
  eq([r4.copied, r4.pruned], [1, 0], "a cleared day is not downloaded again");
  await rm(mac, { recursive: true, force: true }); await rm(drive, { recursive: true, force: true });
}

// --- GPU marketplace gauge -----------------------------------------------------------------
{
  ok(gpuMarketplaceChange(null, 30) === null && gpuMarketplaceChange({}, 30) === null, "no data, no gauge");
  const hist = [{ d: "2026-10-30", p: 2.0 }, { d: "2026-11-27", p: 2.1 }, { d: "2026-12-04", p: 2.5 }];
  const acc = (built, vastStale = false) => ({ builtAtIso: built, summary: { focus: { modelId: "h100" } }, benchmarks: [{ modelId: "h100",
    quotes: [{ key: "vast-bid", providerId: "vast", stale: vastStale }, { key: "cw-od", providerId: "coreweave" }],
    history: { "vast-bid": hist, "cw-od": [{ d: "2026-10-30", p: 4 }, { d: "2026-12-04", p: 4 }] } }] });
  eq(gpuMarketplaceChange(acc("2026-12-04T16:30:00Z"), 30), 25, "Vast.ai lane only: 2.00 to 2.50 over 30+ days = +25%");
  eq(gpuMarketplaceChange(acc("2026-12-12T16:30:00Z"), 30), null, "a lane not priced this week is not a current change");
  eq(gpuMarketplaceChange(acc("2026-12-04T16:30:00Z", true), 30), null, "a stale marketplace quote is left out");
}

console.log(`data archive smoke: ${n} checks passed`);
await import("./data-archive-site-smoke.mjs");
