#!/usr/bin/env node
// Checks for the "every page's data" archive (2026-12-05): the site, stocks
// and runs kinds (lib/data-archive-site.mjs), clearing the store after the
// Mac copy with its receipt (lib/data-archive-receipt.mjs), the Mac copy's
// receipt and CSVs, and rebuilding a whole day on the Mac
// (scripts/archive-open.mjs). Every file kept must read back byte for byte
// the same value. No network. Run by scripts/data-archive-smoke.mjs.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { archiveKey, packArchive, unpackArchive, archiveStatus, ARCHIVE_PREFIX } from "../lib/data-archive.mjs";
import {
  classifySiteKey, classifyRawKey, stockText, buildSnapshotDay, mergeRunsDay, runFile, rollIndex, textSha, rawBodyText, SITE_INDEX_KEY, RAW_MAX_BYTES,
} from "../lib/data-archive-site.mjs";
import {
  buildReceipt, parseReceipt, planClear, clearWithReceipt, guardCleared, readPruned, hash16, RECEIPT_KEY, PRUNED_KEY, RECEIPT_HEAD, CLEAR_START_DATE,
  RECEIPT_TOKEN_KEY, ensureReceiptToken, readReceiptToken, receiptTokenOk,
} from "../lib/data-archive-receipt.mjs";
import { archiveDayCsv } from "../lib/archive-browse.mjs";
import { runDataArchive } from "./data-archive.mjs";
import { openDay } from "./archive-open.mjs";

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepStrictEqual(a, b, msg); n++; };
const quiet = () => {};
const exists = (p) => stat(p).then(() => true, () => false);
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

function fakeStore({ publication = null } = {}) {
  const objs = new Map(), site = new Map();
  let t = 0;
  const up = new Map();
  const store = {
    objs, site,
    rawGet: async (k) => objs.get(k) ?? null,
    rawPut: async (k, b) => { objs.set(k, Buffer.from(b)); up.set(k, "u" + (++t)); },
    rawDel: async (k) => { objs.delete(k); up.delete(k); },
    rawList: async (p) => [...objs].filter(([k]) => k.startsWith(p)).map(([k, v]) => ({ key: k, size: v.length, uploadedAt: up.get(k) || "u0" })),
    get: async (k) => (site.has(k) ? Buffer.from(site.get(k)) : null),
    list: async () => [...site].map(([k, v]) => ({ key: k, size: v.length, uploadedAt: "s1" })),
  };
  if (publication) store.getPublication = async () => publication(store);
  return store;
}
const manifestOf = (site) => ({ manifest: { objects: Object.fromEntries([...site].map(([k, v]) => [k, { path: "_stonks/generations/g/objects/" + k, size: Buffer.byteLength(v), sha256: sha256(Buffer.from(v)), uploadedAt: "p1" }])) } });

// --- which file goes to which kind ----------------------------------------------
eq(["picks.json", "engines.json", "heatmap.json", "valuation-lab.json"].map((k) => classifySiteKey(k).kind), ["site", "site", "site", "site"], "page data goes to site");
eq(["AAPL.json", "BRK.B.json", "iv-history/AAPL.json", "fundamentals-history/MSFT.json", "transcript-NVDA.json"].map((k) => classifySiteKey(k).kind), ["stocks", "stocks", "stocks", "stocks", "stocks"], "each stock's own files go to stocks");
eq(["picks-run-2026-12-04.json", "evidence/2026-12-04.json", "signal-decisions/2026-12-04T15-00.json", "earnings-forecast/sources/a.json"].map((k) => classifySiteKey(k).kind), [null, null, null, null], "files written once are left to the Mac copy");
eq(["picks-accuracy.json", "engines-record.json", "owner-settings.json", "picks-fills.json", "data-archive-status.json"].map((k) => classifySiteKey(k).kind), [null, null, null, null, null], "backup files, request-time files and the archive's own status are not copied twice");
eq(classifyRawKey("_stonks/sports/v1/nba/model.json").kind, "site", "an undated private record is kept");
eq(classifySiteKey("13f-books/summary-0123456789abcdef01234567.json").kind, "site", "13F book parts are kept: the bake drops old parts within a day");
eq([
  "_stonks/sports/v1/nba/lines/2026-12-04.json", "_stonks/sports/v1/nba/line-history/2026-12-04.json.gz", "_stonks/generations/g1/objects/a.json",
  "_stonks/published.json", "_stonks/archive/v1/site/2026/2026-12-04.json.gz", "_stonks/sports/v1/journal/entries.json",
  "_stonks/sports/v1/nba/prop-record/2026.json", "_stonks/webull-data/v1/options/snapshots/x.json.gz", "_stonks/sports/v1/nba/research/0123456789abcdef.json",
].map((k) => classifyRawKey(k).kind), [null, null, null, null, null, null, null, null, null], "dated, id-named, internal, archived and backed-up records are left out");
eq(classifyRawKey("_stonks/x/big.json", RAW_MAX_BYTES + 1).kind, null, "an over-size record is left out");
eq(["_stonks/sports/v1/nba/props-board.json", "_stonks/sports/v1/soccer/mcp-slate.json"].map((k) => classifyRawKey(k).why), ["a cache the props scan rebuilds every run", "a cache the props scan rebuilds every run"], "the props scan's saved board and MCP answers are left out");
{
  const t = JSON.stringify({ spot: 1.5, chains: { 1: { c: [1] } }, news: { a: 1 } });
  eq(JSON.parse(stockText("AAA.json", t, { dropChains: true })), { spot: 1.5, news: { a: 1 }, chainsIn: "chains archive" }, "the stock file drops its chains when the close's chains were archived");
  eq(stockText("AAA.json", t, { dropChains: false }), t, "and keeps them otherwise");
  eq(stockText("iv-history/AAA.json", t, { dropChains: true }), t, "other stock files are kept whole");
}

// --- snapshots: a day names every file; an unchanged one points to its day -------
{
  const e = (key, text) => ({ key, text, sha: textSha(text), size: Buffer.byteLength(text), up: null });
  const d1 = buildSnapshotDay({ kind: "site", date: "2026-12-01", entries: [e("a.json", '{"x":1.25}'), e("b.json", '{"y":2}'), e("c.txt", "plain text")], index: null, prior: null, nowIso: "n" });
  eq([d1.day.count, d1.day.sameCount, d1.day.tracked, d1.day.text], [3, 0, 3, ["c.txt"]], "first day stores every file; a file that is not JSON is kept as text");
  eq(d1.day.files["a.json"], { x: 1.25 }, "stored as the parsed value, every digit");
  // Second day: a unchanged (known by hash only), b changed, c gone, d new.
  const d2 = buildSnapshotDay({ kind: "site", date: "2026-12-02", entries: [{ key: "a.json", sha: textSha('{"x":1.25}'), size: 10 }, e("b.json", '{"y":3}'), e("d.json", "[1]")], index: d1.index, prior: null, nowIso: "n" });
  eq([Object.keys(d2.day.files), d2.day.same, d2.day.removed], [["b.json", "d.json"], { "a.json": "2026-12-01" }, ["c.txt"]], "unchanged points back, changed and new stored, gone listed");
  eq(Object.keys(d2.day.sha), ["a.json", "b.json", "d.json"], "the day still names every file");
  // A second build the same day: b changed again; a known by hash; d known by hash = carried from the day's own copy.
  const d2b = buildSnapshotDay({ kind: "site", date: "2026-12-02", entries: [{ key: "a.json", sha: textSha('{"x":1.25}') }, e("b.json", '{"y":4}'), { key: "d.json", sha: textSha("[1]") }], index: d2.index, prior: d2.day, nowIso: "n" });
  eq([d2b.day.files, d2b.day.same, d2b.day.removed], [{ "b.json": { y: 4 }, "d.json": [1] }, { "a.json": "2026-12-01" }, ["c.txt"]], "a later build of the day replaces the day's copy; the hash-only file comes from the earlier build");
  // A file known only by hash that nobody holds must be read.
  eq(buildSnapshotDay({ kind: "site", date: "2026-12-03", entries: [{ key: "z.json", sha: "0000000000000000" }], index: d2b.index, prior: null, nowIso: "n" }).missing, "z.json", "a file the archive does not hold is asked for");
  // Day 3 with the private listing failed: a private record not seen is kept, not removed.
  const i2 = { ...d2b.index, today: { ...d2b.index.today, "_stonks/r.json": { sha: "1111111111111111", date: "2026-12-02", size: 3 } } };
  const d3 = buildSnapshotDay({ kind: "site", date: "2026-12-03", entries: [{ key: "a.json", sha: textSha('{"x":1.25}') }], index: i2, prior: null, nowIso: "n", keepUnseen: (k) => k.startsWith("_stonks/") });
  eq([d3.day.same, d3.day.removed], [{ "_stonks/r.json": "2026-12-02", "a.json": "2026-12-01" }, ["b.json", "d.json"]], "an unlisted private record keeps its place; page files not seen are gone");
  const rolled = rollIndex(d3.index, "2026-12-04");
  ok(!rolled.before["b.json"] && rolled.before["a.json"].date === "2026-12-01", "a removed file leaves the index when the day rolls");
}

// --- runs: each build's decisions, unchanged files point to the earlier build ------
{
  const ent = (key, text) => ({ key, text, sha: textSha(text) });
  const r1 = mergeRunsDay(null, { at: "2026-12-04T16:00:00Z", entries: [ent("picks.json", '{"p":[1]}'), ent("engines.json", '{"e":1}')] }, { date: "2026-12-04", nowIso: "a" });
  const r2 = mergeRunsDay(r1, { at: "2026-12-04T20:30:00Z", entries: [ent("picks.json", '{"p":[2]}'), ent("engines.json", '{"e":1}')] }, { date: "2026-12-04", nowIso: "b" });
  const r3 = mergeRunsDay(r2, { at: "2026-12-04T21:10:00Z", entries: [ent("picks.json", '{"p":[2]}'), ent("engines.json", '{"e":1}')] }, { date: "2026-12-04", nowIso: "c" });
  eq(r3.count, 3, "three builds");
  eq([r3.runs[1].same, r3.runs[2].same], [{ "engines.json": "2026-12-04T16:00:00Z" }, { "engines.json": "2026-12-04T16:00:00Z", "picks.json": "2026-12-04T20:30:00Z" }], "unchanged files point to the build that holds them");
  eq([runFile(r3, "2026-12-04T16:00:00Z", "picks.json"), runFile(r3, "2026-12-04T21:10:00Z", "picks.json"), runFile(r3, "2026-12-04T21:10:00Z", "engines.json")], [{ p: [1] }, { p: [2] }, { e: 1 }], "each build's file reads back as that build saw it");
  eq(mergeRunsDay(r3, { at: "2026-12-04T21:10:00Z", entries: [ent("picks.json", '{"p":[2]}'), ent("engines.json", '{"e":1}')] }, { date: "2026-12-04", nowIso: "d" }).count, 3, "a rerun of one build is kept once");
  const top = { picks: [{ symbol: "AAA", side: "call", group: "actionable", total: 7.25, conviction: 7.25, contract: { structure: "single", optionType: "call", strike: 105, expiry: "2027-01-15", mid: 3.4 } }] };
  const day = mergeRunsDay(null, { at: "2026-12-04T16:00:00Z", entries: [ent("picks.json", JSON.stringify(top))] }, { date: "2026-12-04", nowIso: "a" });
  const csvs = archiveDayCsv(day);
  const tp = csvs.find((c) => /top-picks/.test(c.name || c.file || ""));
  ok(tp && tp.rows === 1 && tp.csv.includes("AAA") && tp.csv.includes("7.25") && tp.csv.includes("105"), "the runs CSV lists each build's Top Picks with the stored numbers");
  ok(csvs.some((c) => /runs-files/.test(c.name || c.file || "")), "and every file of every build");
}

// --- the receipt ------------------------------------------------------------------
{
  const files = [
    { key: archiveKey("site", "2026-12-01"), sha256: "a".repeat(64) }, { key: archiveKey("grades", "2026-12-01"), sha256: "b".repeat(64) },
    { key: archiveKey("flow", "2026-12-02"), sha256: "c".repeat(64) }, { key: "_stonks/sports/v1/x.json", sha256: "d".repeat(64) }, { key: archiveKey("news", "2026-12-02"), sha256: "short" },
  ];
  const text = buildReceipt(files, { atIso: "2026-12-06T15:00:00.000Z" });
  eq(text, `${RECEIPT_HEAD} 2026-12-06T15:00:00.000Z\n2026-12-01 grades:bbbbbbbbbbbbbbbb site:aaaaaaaaaaaaaaaa\n2026-12-02 flow:cccccccccccccccc\n`, "one line a day, kinds in a fixed order, only dated archive files with a checksum");
  const p = parseReceipt("me@mac % node scripts/archive-export.mjs\n\n  " + text.replace(/\n/g, "\r\n"));
  eq([p.atIso, p.entries.length, p.entries[0]], ["2026-12-06T15:00:00.000Z", 3, { kind: "grades", date: "2026-12-01", hash: "bbbbbbbbbbbbbbbb" }], "a pasted receipt reads back, with a shell prompt and Windows line ends around it");
  ok(parseReceipt("").error && parseReceipt("hello").error && parseReceipt(`${RECEIPT_HEAD} x\n2026-12-01 site:aa`).error && parseReceipt(`${RECEIPT_HEAD} 2026-12-06T15:00:00Z\n2026-12-01 nope:aaaaaaaaaaaaaaaa`).error, "a wrong receipt is refused with a reason");
}

// --- clearing: only exact copies a week old, month-end backups kept ----------------
{
  const store = fakeStore();
  const put = (kind, date, value) => store.rawPut(archiveKey(kind, date), packArchive(value));
  await put("site", "2026-11-20", { a: 1 });
  await put("site", "2026-12-04", { a: 2 });
  await put("flow", "2026-11-29", { f: 1 });
  await put("backups", "2026-11-27", { b: 1 });
  await put("backups", "2026-11-30", { b: 2 });
  await put("grades", "2026-11-21", { g: 1 });
  const h = (kind, date) => hash16(store.objs.get(archiveKey(kind, date)));
  const receipt = { entries: [
    { kind: "site", date: "2026-11-20", hash: h("site", "2026-11-20") },
    { kind: "site", date: "2026-12-04", hash: h("site", "2026-12-04") },
    { kind: "flow", date: "2026-11-29", hash: h("flow", "2026-11-29") },
    { kind: "backups", date: "2026-11-27", hash: h("backups", "2026-11-27") },
    { kind: "backups", date: "2026-11-30", hash: h("backups", "2026-11-30") },
    { kind: "grades", date: "2026-11-21", hash: "0123456789abcdef" },
  ] };
  await store.rawPut(RECEIPT_KEY, Buffer.from(JSON.stringify(receipt)));
  const listing = await store.rawList(ARCHIVE_PREFIX);
  // Before the first clearing date (CLEAR_START_DATE, owner 2026-12-07: wait
  // for the drive) nothing is cleared, however old.
  const early = planClear({ receipt, listing, pruned: readPruned(null), today: "2026-12-16" });
  ok(CLEAR_START_DATE === "2026-12-17" && early.every((x) => x.act === "wait" && x.until === CLEAR_START_DATE), "nothing clears before the start date");
  const r00 = await clearWithReceipt(store, quiet, { nowIso: "2026-12-16T21:30:00Z", today: "2026-12-16", listing });
  ok(r00.summary.cleared === 0 && r00.summary.waiting === 6 && r00.summary.startsOn === CLEAR_START_DATE && store.objs.has(archiveKey("site", "2026-11-20")), "the build before it keeps every file and says when clearing starts");
  ok(planClear({ receipt, listing, pruned: readPruned(null), today: "2026-12-17" })[0].act === "check", "from the start date on, the week-old rule applies");
  const plan = planClear({ receipt, listing, pruned: readPruned(null), today: "2026-12-08", startDate: "2026-12-08" });
  eq(plan.map((x) => x.act), ["check", "wait", "wait", "check", "keep-month-end", "check"], "a week old to clear; flow waits 10 days; the month's last backup stays");
  const r1 = await clearWithReceipt(store, quiet, { nowIso: "2026-12-08T21:30:00Z", today: "2026-12-08", listing, startDate: "2026-12-08" });
  eq([r1.summary.cleared, r1.summary.waiting, r1.summary.monthEnds, r1.summary.changed], [2, 2, 1, 1], "two cleared, two waiting, one month end kept, one that differs from the Mac kept");
  ok(!store.objs.has(archiveKey("site", "2026-11-20")) && !store.objs.has(archiveKey("backups", "2026-11-27")) && store.objs.has(archiveKey("grades", "2026-11-21")), "only the exact copies left the store");
  const pruned = readPruned(store.objs.get(PRUNED_KEY).toString("utf8"));
  ok(pruned.days.site["2026-11-20"] && pruned.days.backups["2026-11-27"] && pruned.checked[archiveKey("grades", "2026-11-21")], "each cleared day is written down; the mismatch is remembered");
  const r2 = await clearWithReceipt(store, quiet, { nowIso: "2026-12-08T22:30:00Z", today: "2026-12-08", listing: await store.rawList(ARCHIVE_PREFIX), startDate: "2026-12-08" });
  eq([r2.summary.cleared, r2.summary.done, r2.summary.changed], [0, 2, 1], "the next build reads nothing again");
  // A cleared day is never written again.
  const guarded = guardCleared(store, pruned, quiet);
  await assert.rejects(() => guarded.rawPut(archiveKey("site", "2026-11-20"), packArchive({ late: 1 })), (e) => e.code === "ARCHIVE_CLEARED"); n++;
  await guarded.rawPut(archiveKey("site", "2026-12-05"), packArchive({ ok: 1 }));
  ok(store.objs.has(archiveKey("site", "2026-12-05")), "other days still write");
  // The status page counts the cleared days as kept on the Mac.
  const st = archiveStatus(await store.rawList(ARCHIVE_PREFIX), { nowIso: "n", pruned });
  const site = st.kinds.find((k) => k.kind === "site");
  eq([site.onMacOnly, site.days, site.inStore, site.missingDates.includes("2026-11-20"), site.recentOnMac], [1, 3, 2, false, ["2026-11-20"]], "a cleared day counts as kept, on the Mac, and not missing");
  ok(st.totals.onMacOnly === 2 && st.budget.bytes > 0 && st.budget.over === false, "totals and the storage budget");
  // No receipt: nothing cleared.
  const empty = fakeStore();
  await empty.rawPut(archiveKey("site", "2026-01-02"), packArchive({ a: 1 }));
  const r0 = await clearWithReceipt(empty, quiet, { nowIso: "2026-12-05T21:30:00Z", today: "2026-12-05", listing: await empty.rawList(ARCHIVE_PREFIX) });
  ok(r0.summary === null && empty.objs.has(archiveKey("site", "2026-01-02")), "without a receipt nothing is ever cleared");
}

// --- end to end: two days of builds, the Mac copy, the receipt, a whole day rebuilt ---
{
  const store = fakeStore({ publication: (s) => manifestOf(s.site) });
  // Published files another job owns (not on this build's disk).
  store.site.set("ram-prices.json", '{"spot":[1,2]}');
  store.site.set("transcript-AAA.json", '{"brief":"q3"}');
  store.site.set("picks-run-2026-12-04.json", '{"once":1}');
  // Private records: an undated model, a dated capture, a backed-up journal.
  await store.rawPut("_stonks/test/v1/market/model.json", Buffer.from('{"fit":0.125}'));
  await store.rawPut("_stonks/sports/v1/nba/lines/2026-12-04.json", Buffer.from('{"l":1}'));
  await store.rawPut("_stonks/sports/v1/journal/entries.json", Buffer.from('{"events":[]}'));
  await store.rawPut("_stonks/test/v1/market/players.json.gz", gzipSync(Buffer.from('{"p":["x"]}')));
  const dir = await mkdtemp(join(tmpdir(), "das-"));
  const write = (k, v) => mkdir(join(dir, k, ".."), { recursive: true }).then(() => writeFile(join(dir, k), typeof v === "string" ? v : JSON.stringify(v)));
  const build = async (at, picks, close) => {
    await write("grades.json", { builtAtIso: at, grades: { AAA: { symbol: "AAA", total: 5, side: "call", conviction: 5, pillars: {} } } });
    await write("picks.json", picks);
    await write("engines.json", { checks: { iso: at, rows: { AAA: [{ engine: "REV", setup: "washout", side: "call", score: 61.5, taken: true, why: "" }] } } });
    await write("heatmap.json", { tiles: [1, 2, 3] });
    await write("AAA.json", { spot: 100.25, chains: { 1798761600: { c: [{ s: 100, b: 1, a: 1.1 }], p: [] } }, news: { builtAt: at, sentiment: "bullish", headlines: [] } });
    await write("iv-history/AAA.json", { iv: [0.31, 0.32] });
    // The run-through clears on Dec 15, so it starts clearing earlier than
    // the real first clearing date (CLEAR_START_DATE, checked above).
    const res = await runDataArchive({ store, dataDir: dir, owner: "bake", nowIso: at, log: quiet, clearStartDate: "2026-12-14" });
    eq(res.filter((r) => r.state === "failed"), [], "no step failed at " + at + (close ? " (close)" : ""));
    return res;
  };
  await build("2026-12-04T16:00:00Z", { picks: [{ symbol: "AAA", side: "call", total: 5 }] });
  await build("2026-12-04T21:10:00Z", { picks: [{ symbol: "AAA", side: "call", total: 6.5 }] }, true);
  const site1 = unpackArchive(store.objs.get(archiveKey("site", "2026-12-04")));
  eq(site1.files["picks.json"], { picks: [{ symbol: "AAA", side: "call", total: 6.5 }] }, "the day keeps the last build's page file");
  eq([site1.files["ram-prices.json"], site1.files["_stonks/test/v1/market/model.json"], site1.files["_stonks/test/v1/market/players.json.gz"]], [{ spot: [1, 2] }, { fit: 0.125 }, { p: ["x"] }], "a file another job publishes and the private records (gzipped ones unpacked) are kept");
  ok(!("picks-run-2026-12-04.json" in site1.sha) && !("_stonks/sports/v1/nba/lines/2026-12-04.json" in site1.sha) && !("_stonks/sports/v1/journal/entries.json" in site1.sha), "written-once, dated and backed-up files are not copied again");
  const stocks1 = unpackArchive(store.objs.get(archiveKey("stocks", "2026-12-04")));
  eq([stocks1.files["AAA.json"].chainsIn, "chains" in stocks1.files["AAA.json"], stocks1.files["AAA.json"].spot, stocks1.files["transcript-AAA.json"], stocks1.files["iv-history/AAA.json"]], ["chains archive", false, 100.25, { brief: "q3" }, { iv: [0.31, 0.32] }], "the stock file without its chains (kept by the chains kind), the published transcript, the IV history");
  ok(store.objs.has(archiveKey("chains", "2026-12-04")), "the close's chains are in the chains kind");
  const runs1 = unpackArchive(store.objs.get(archiveKey("runs", "2026-12-04")));
  eq([runs1.count, runFile(runs1, "2026-12-04T16:00:00Z", "picks.json").picks[0].total, runFile(runs1, "2026-12-04T21:10:00Z", "picks.json").picks[0].total], [2, 5, 6.5], "both builds' picks are kept");
  // Next day: only the picks and the model change.
  await store.rawPut("_stonks/test/v1/market/model.json", Buffer.from('{"fit":0.25}'));
  store.site.delete("ram-prices.json");
  await build("2026-12-07T21:10:00Z", { picks: [] }, true);
  const site2 = unpackArchive(store.objs.get(archiveKey("site", "2026-12-07")));
  eq([Object.keys(site2.files).sort(), site2.same["heatmap.json"], site2.same["_stonks/test/v1/market/players.json.gz"], site2.removed], [["_stonks/test/v1/market/model.json", "engines.json", "grades.json", "picks.json"], "2026-12-04", "2026-12-04", ["ram-prices.json"]], "the next day stores only what changed and names the rest");
  ok(site2.files["engines.json"].checks.iso === "2026-12-07T21:10:00Z", "a file whose content changed is stored again");
  // The Mac copy, its receipt, and the whole day rebuilt from it.
  const { runExport } = await import("./archive-export.mjs");
  const mac = await mkdtemp(join(tmpdir(), "dasmac-"));
  const ex = await runExport({ store, dir: mac, nowIso: "2026-12-07T23:00:00Z", log: quiet });
  eq(ex.failed, 0, "the Mac copy checks every file");
  const parsed = parseReceipt(await readFile(join(mac, "receipt.txt"), "utf8"));
  const want = (await store.rawList(ARCHIVE_PREFIX)).filter((o) => /\.json\.gz$/.test(o.key)).length;
  eq(parsed.entries.length, want, "the receipt names every dated file the Mac now holds");
  for (const e of parsed.entries) ok(hash16(store.objs.get(archiveKey(e.kind, e.date))) === e.hash, `receipt hash for ${e.kind} ${e.date} is the store file's`);
  const opened = await openDay({ date: "2026-12-07", roots: [mac], to: join(mac, "open"), log: quiet });
  eq(opened.missing, [], "every file of the day is found");
  const back = async (rel) => JSON.parse(await readFile(join(mac, "open", "2026-12-07", rel), "utf8"));
  eq([await back("site/heatmap.json"), await back("site/picks.json"), await back("site/private/test/v1/market/model.json"), await back("stocks/AAA.json")].map((x) => JSON.stringify(x)),
    [JSON.stringify({ tiles: [1, 2, 3] }), JSON.stringify({ picks: [] }), JSON.stringify({ fit: 0.25 }), JSON.stringify((({ chainsIn, ...x }) => ({ ...x, news: { ...x.news, builtAt: "2026-12-07T21:10:00Z" }, chains: { 1798761600: { c: [{ s: 100, b: 1, a: 1.1 }], p: [] } }, chainsFrom: { kind: "chains", date: "2026-12-07", at: "2026-12-07T21:10:00Z" } }))(stocks1.files["AAA.json"]))], "the rebuilt day: unchanged files from the day that holds them, changed ones from this day, the stock's option chains put back from the close");
  ok(!(await exists(join(mac, "open", "2026-12-07", "site", "ram-prices.json"))), "a file gone that day is not brought back");
  ok(await exists(join(mac, "open", "2026-12-07", "runs", "16-10 ET", "picks.json")), "each build's decisions in a folder named for its time");
  const siteCsv = (await readFile(join(mac, "browse", "site", "2026", "2026-12-07-site-files.csv"), "utf8").catch(() => ""));
  ok(siteCsv.includes("heatmap.json,same,2026-12-04") && siteCsv.includes("ram-prices.json,removed"), "the site CSV lists each file: saved, same (with the day that holds it) or removed");
  // The Mac sends the receipt itself with the token the build left in the store
  // (the site side below does what api/auth/[action].js data-archive does).
  const tok = readReceiptToken(store.objs.get(RECEIPT_TOKEN_KEY));
  ok(tok && /^[0-9a-f]{64}$/.test(tok.token), "the build made the receipt token");
  eq((await ensureReceiptToken(store)).token, tok.token, "the token is made once, then only read");
  ok(!receiptTokenOk(tok, "") && !receiptTokenOk(tok, tok.token.slice(0, 63) + (tok.token.endsWith("0") ? "1" : "0")) && !receiptTokenOk(null, tok.token) && receiptTokenOk(tok, " " + tok.token + " "), "only the exact token passes");
  const { sendReceipt } = await import("./archive-export.mjs");
  const sent = [];
  const site = async (url, init) => {
    sent.push(url);
    const bearer = /^Bearer (\S+)$/.exec(init.headers.authorization)?.[1];
    if (!receiptTokenOk(readReceiptToken(store.objs.get(RECEIPT_TOKEN_KEY)), bearer)) return { ok: false, status: 401, json: async () => ({ error: "auth required" }) };
    const p = parseReceipt(JSON.parse(init.body).receipt);
    if (p.error) return { ok: false, status: 400, json: async () => ({ error: p.error }) };
    await store.rawPut(RECEIPT_KEY, Buffer.from(JSON.stringify({ v: 1, by: "Mac copy", ...p })));
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const noTok = fakeStore();
  eq((await sendReceipt({ store: noTok, receipt: ex.receipt, fetchImpl: site })).sent, false, "no token in the store: nothing sent, the receipt is printed instead");
  const wrong = await sendReceipt({ store: { rawGet: async () => Buffer.from(JSON.stringify({ token: "f".repeat(64) })) }, receipt: ex.receipt, fetchImpl: site });
  ok(!wrong.sent && /401/.test(wrong.why) && !store.objs.has(RECEIPT_KEY), "a wrong token is refused and saves nothing");
  const down = await sendReceipt({ store, receipt: ex.receipt, fetchImpl: async () => { throw new Error("offline"); } });
  ok(!down.sent && /could not reach/.test(down.why), "the site unreachable: not sent, never throws");
  const good = await sendReceipt({ store, receipt: ex.receipt, url: "https://example.test/", fetchImpl: site });
  ok(good.sent && sent.at(-1) === "https://example.test/api/auth/data-archive", "the right token sends the receipt to the site");
  // The receipt on the site clears the Mac's days a week later, and the next build does not rewrite them.
  await build("2026-12-15T21:10:00Z", { picks: [{ symbol: "AAA", side: "put", total: -5 }] }, true);
  ok(!store.objs.has(archiveKey("site", "2026-12-04")) && !store.objs.has(archiveKey("runs", "2026-12-07")) && store.objs.has(archiveKey("site", "2026-12-15")), "days the Mac holds leave the store; today stays");
  const status = JSON.parse(await readFile(join(dir, "data-archive-status.json"), "utf8"));
  ok(status.clear && status.clear.cleared > 0 && status.kinds.find((k) => k.kind === "site").onMacOnly === 2, "the status page shows what was cleared and what the Mac holds");
  const site3 = unpackArchive(store.objs.get(archiveKey("site", "2026-12-15")));
  eq(site3.same["heatmap.json"], "2026-12-04", "a later day still points to the day the Mac holds");
  const opened3 = await openDay({ date: "2026-12-15", roots: [mac], to: join(mac, "open"), log: quiet });
  ok(opened3.kinds.site === "not on this Mac or drive", "a day not yet copied says so");
  await rm(dir, { recursive: true, force: true }); await rm(mac, { recursive: true, force: true });
}

// --- many files known only by hash on the first day: each read once, none lost ---------
{
  const store = fakeStore({ publication: (s) => manifestOf(s.site) });
  for (let i = 0; i < 260; i++) store.site.set(`page-${i}.json`, JSON.stringify({ i }));
  let reads = 0;
  const get = store.get; store.get = async (k) => { reads++; return get(k); };
  const dir = await mkdtemp(join(tmpdir(), "das2-"));
  await writeFile(join(dir, "grades.json"), JSON.stringify({ builtAtIso: "2026-12-04T16:00:00Z", grades: {} }));
  const { archiveSiteAndStocks } = await import("../lib/data-archive-site.mjs");
  const r = await archiveSiteAndStocks(store, quiet, { dataDir: dir, nowIso: "2026-12-04T16:05:00Z", builtAtIso: "2026-12-04T16:00:00Z" });
  const day = unpackArchive(store.objs.get(archiveKey("site", "2026-12-04")));
  eq([r[0].state, day.count, day.files["page-259.json"], reads], ["written", 261, { i: 259 }, 260], "260 published files not on disk: every one read once and kept");
  reads = 0;
  await archiveSiteAndStocks(store, quiet, { dataDir: dir, nowIso: "2026-12-07T16:05:00Z", builtAtIso: "2026-12-07T16:00:00Z" });
  eq(reads, 0, "the next day reads none of them: the manifest's checksum says they are unchanged");
  await rm(dir, { recursive: true, force: true });
}

ok(rawBodyText(gzipSync(Buffer.from("x"))) === "x" && rawBodyText(Buffer.from("y")) === "y" && SITE_INDEX_KEY("site").startsWith(ARCHIVE_PREFIX), "helpers");
console.log(`data archive site smoke: ${n} checks passed`);
