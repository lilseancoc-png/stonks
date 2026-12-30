// Site-down protection (docs/site-down.md): the restore, the list of trades to
// handle by hand, the wait for a new deploy, and the practice drill itself.
// Offline: folders, a pretend bucket and a pretend site on this machine.
// Usage: node scripts/site-down-smoke.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createStore, withPublishedGenerations } from "../lib/datastore.mjs";
import { archiveKey, packArchive } from "../lib/data-archive.mjs";
import { PRUNED_KEY } from "../lib/data-archive-receipt.mjs";
import { RESTORE_STATE_KEY, checkCopy, folderStore, planRestore, restoreStore } from "../lib/store-restore.mjs";
import { heldQty, outageCountsText, outageFullText, outageList } from "../lib/outage-list.mjs";
import { SITE_GAPS, siteGapAt } from "../lib/site-gaps.mjs";
import { renderEnginesJs } from "./render/engines-client.mjs";
import { DEFAULT_MIRROR_URL, lastCompletedSession, mirrorUrl, missedSessions, pageBuiltAt, pageIsStale, siteDown } from "../lib/site-return.mjs";
import { MONITORED_WORKFLOWS } from "../lib/update-checker.mjs";
import { runExport } from "./archive-export.mjs";
import { runDriveCopy } from "./archive-to-drive.mjs";
import { readOnly, runDrill } from "./site-down-drill.mjs";

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, "..");
const root = await mkdtemp(join(tmpdir(), "site-down-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
const dir = (name) => join(root, name);
const quiet = () => {};
const sha = (b) => createHash("sha256").update(b).digest("hex");
const codeOf = async (p) => { try { await p; return null; } catch (e) { return e.code || "error"; } };
const json = (v) => Buffer.from(JSON.stringify(v));
let n = 0;
const eq = (a, b, what) => { assert.deepEqual(a, b, what); n++; };
const ok = (v, what) => { assert.ok(v, what); n++; };

// A store in memory with the calls the R2 backend has.
function memoryRaw(objects = new Map()) {
  let tick = Date.parse("2026-12-01T00:00:00Z");
  const seen = { puts: 0, broken: null };
  return { objects, seen,
    async get(k) { if (seen.broken?.(k)) throw new Error("connection lost"); return objects.has(k) ? Buffer.from(objects.get(k).body) : null; },
    async put(k, body) { seen.puts++; objects.set(k, { body: Buffer.from(body), at: new Date(tick += 1000).toISOString() }); },
    async del(k) { objects.delete(k); },
    async list(p = "") { return [...objects].filter(([k]) => k.startsWith(p)).map(([key, o]) => ({ key, size: o.body.length, uploadedAt: o.at })); },
    hasToken: () => true, backend: "memory" };
}
const CLEARED = archiveKey("grades", "2026-08-03"), OLD = archiveKey("grades", "2026-08-04"), BACKUP = archiveKey("backups", "2026-12-01");
const LEDGER = { v: 1, lastRunIso: "2026-12-17T21:30:00Z", trades: {} };
async function liveStore() {
  const raw = memoryRaw(), store = withPublishedGenerations(raw);
  await store.publishGeneration({ owner: "bake", updates: new Map([["grades.json", json({ a: 1 })], ["AAPL.json", json({ spot: 200 })], ["picks-accuracy.json", json({ open: [], closed: [] })], ["engines-record.json", json({ open: [], closed: [] })], ["briefs.json", json({ t: "x".repeat(5000) })]]) });
  await store.publishGeneration({ owner: "bake", updates: new Map([["grades.json", json({ a: 2 })]]) });
  await store.put("webull-paper-ledger.json", json(LEDGER));
  await store.put("owner-settings.json", json({ values: {} }));
  const day = (d) => packArchive({ v: 1, kind: "grades", date: d, columns: ["symbol", "total"], runs: [{ at: `${d}T15:00:00Z`, rows: [["AAA", 1]] }] });
  await store.rawPut(OLD, day("2026-08-04"));
  await store.rawPut(BACKUP, packArchive({ v: 1, kind: "backups", date: "2026-12-01", files: { "a.json": "{}" } }));
  await store.rawPut("_stonks/sports/v1/journal/entries.json", json({ events: [1, 2] }));
  await store.rawPut("_stonks/journal/v1/shots/a b&c.png", Buffer.from([1, 2, 3, 255]));
  await store.rawPut("_stonks/schwab/v1/token.json", json({ sealed: "secret" }));
  await store.rawPut("_stonks/leases/webull-mirror.json", json({ until: 1 }));
  return { raw, store };
}

// --- 1. The restore, from the real copy script --------------------------------
const { raw: liveRaw, store: live } = await liveStore();
const copy = dir("copy");
const first = await runExport({ store: live, dir: copy, nowIso: "2026-12-20T12:00:00Z", log: quiet, workers: 4 });
eq([first.copied, first.failed], [11, 0], "seven site files and four private records are copied; the sign-in, locks and publications are not");
{
  const target = withPublishedGenerations(folderStore(dir("restored")));
  const r = await restoreStore({ from: copy, target, nowIso: "2026-12-21T12:00:00Z" });
  eq([r.files, r.written, r.verified, r.complete], [11, 11, 11, true], "every file comes back and reads back right");
  eq([r.missing, r.damaged, r.mismatched, r.unexpected], [[], [], [], 0], "nothing named as wrong");
  eq((await target.list("")).map((o) => o.key).sort(), (await live.list("")).map((o) => o.key).sort(), "the same site files are listed");
  for (const o of await live.list("")) ok(Buffer.from(await target.get(o.key)).equals(Buffer.from(await live.get(o.key))), `${o.key} is byte for byte the live one`);
  eq(JSON.parse(await target.get("grades.json")), { a: 2 }, "the newest version, not the first");
  ok(Buffer.from(await target.rawGet("_stonks/journal/v1/shots/a b&c.png")).equals(Buffer.from([1, 2, 3, 255])), "a picture with odd characters in its name survives");
  eq(await target.rawGet("_stonks/schwab/v1/token.json"), null, "the Schwab sign-in is never in the copy");
  ok(existsSync(join(dir("restored"), "webull-paper-ledger.json")), "a file the site writes on a click sits at its fixed place, not in a publication");
  const state = JSON.parse(await target.rawGet(RESTORE_STATE_KEY));
  eq([state.finishedAtIso, state.copiedAtIso, state.files], ["2026-12-21T12:00:00Z", "2026-12-20T12:00:00Z", 11], "the marker says finished, and from which copy");
  // A build can publish on top of a restored store as usual.
  await target.publishGeneration({ owner: "bake", updates: new Map([["grades.json", json({ a: 3 })]]) });
  eq([JSON.parse(await target.get("grades.json")), JSON.parse(await target.get("AAPL.json"))], [{ a: 3 }, { spot: 200 }], "the next build publishes over the restored store and keeps the rest");
  // Refusals, all before the first write.
  eq(await codeOf(restoreStore({ from: copy, target })), "TARGET_NOT_EMPTY", "a place that holds anything is refused");
  eq(await codeOf(restoreStore({ from: copy, target, resume: true })), "TARGET_OTHER_RESTORE", "a finished restore a build has used cannot be continued");
  const before = liveRaw.seen.puts;
  eq(await codeOf(restoreStore({ from: copy, target: live })), "TARGET_NOT_EMPTY", "the live store is refused");
  eq(await codeOf(restoreStore({ from: copy, target: live, resume: true })), "TARGET_OTHER_RESTORE", "also with --continue");
  eq(liveRaw.seen.puts, before, "and nothing was written there");
}
// An unfinished restore can be continued; anything else in the target stops it.
{
  const base = memoryRaw(); let left = 5;
  const flaky = { ...base, put: async (k, b) => { if (left-- <= 0) throw new Error("connection lost"); return base.put(k, b); } };
  await assert.rejects(restoreStore({ from: copy, target: withPublishedGenerations(flaky), workers: 1 })); n++;
  ok(base.objects.size > 1 && base.objects.has(RESTORE_STATE_KEY), "a stopped restore leaves its marker and some files");
  const again = withPublishedGenerations(base);
  eq(await codeOf(restoreStore({ from: copy, target: again })), "TARGET_NOT_EMPTY", "without --continue it is refused");
  const other = dir("other-copy");
  await runExport({ store: live, dir: other, nowIso: "2026-12-22T12:00:00Z", log: quiet });
  eq(await codeOf(restoreStore({ from: other, target: again, resume: true })), "TARGET_OTHER_RESTORE", "a different copy cannot continue it");
  base.objects.set("_stonks/somebody/else.json", { body: json(1), at: null });
  eq(await codeOf(restoreStore({ from: copy, target: again, resume: true })), "TARGET_OTHER_RESTORE", "nor can a target with a file this copy does not have");
  base.objects.delete("_stonks/somebody/else.json");
  // A build published there meanwhile: the place is in use.
  const used = memoryRaw(new Map(base.objects)), usedStore = withPublishedGenerations(used);
  await usedStore.publishGeneration({ owner: "bake", updates: new Map([["grades.json", json({ a: 9 })]]) });
  eq(await codeOf(restoreStore({ from: copy, target: usedStore, resume: true })), "TARGET_OTHER_RESTORE", "nor can one a build has published to since");
  // The Owner's own files, changed there since, are never overwritten.
  const own = memoryRaw(new Map(base.objects)), ownStore = withPublishedGenerations(own), puts = own.seen.puts;
  own.objects.set("owner-settings.json", { body: json({ values: { changed: 1 } }), at: null });
  eq(await codeOf(restoreStore({ from: copy, target: ownStore, resume: true })), "TARGET_OTHER_RESTORE", "nor one whose settings someone changed since");
  eq([own.seen.puts - puts, JSON.parse(own.objects.get("owner-settings.json").body)], [0, { values: { changed: 1 } }], "and they are left as they are");
  const look = await restoreStore({ from: copy, target: again, resume: true, dry: true }), before = base.seen.puts;
  ok(look.dry && look.already >= 4 && look.files === 11, "a dry run counts what is already there");
  const r = await restoreStore({ from: copy, target: again, resume: true });
  eq([r.verified, r.complete], [11, true], "the same copy finishes it");
  eq(look.already + (base.seen.puts - before - 2) >= 11, true, "without writing again what was there");
  // Bytes that come back different are named, and the restore stays open.
  const odd = memoryRaw(), oddStore = withPublishedGenerations({ ...odd, get: async (k) => k === OLD ? Buffer.from("other") : odd.get(k) });
  const w = await restoreStore({ from: copy, target: oddStore });
  eq([w.verified, w.mismatched, w.complete], [10, [`raw/${OLD}`], false], "a file that reads back different is named");
}
// Old dated files: cleared by the site, or held only on the drive.
{
  const mac = dir("mac"), drive = dir("drive"), { store } = await liveStore();
  await store.rawPut(CLEARED, packArchive({ v: 1, kind: "grades", date: "2026-08-03", columns: ["symbol"], runs: [] }));
  await runExport({ store, dir: mac, nowIso: "2026-12-05T12:00:00Z", log: quiet });
  await runDriveCopy({ from: mac, to: drive, nowIso: "2026-12-05T13:00:00Z", log: quiet });
  await store.rawDel(CLEARED);
  await store.rawPut(PRUNED_KEY, json({ v: 1, days: { grades: { "2026-08-03": { at: "2026-12-05T20:00:00Z" } } } }));
  await store.rawDel("_stonks/sports/v1/journal/entries.json");
  await runExport({ store, dir: mac, nowIso: "2026-12-06T12:00:00Z", log: quiet });
  const plan = await planRestore({ from: mac });
  const tomb = JSON.parse(await readFile(join(mac, "raw", PRUNED_KEY), "utf8"));
  ok(tomb.days, "the list of cleared days is in the copy");
  eq([plan.leftOut.cleared, plan.leftOut.onDriveOnly], [1, 1], "a day the site cleared stays out; a day only the drive holds is counted");
  eq(plan.gone, 1, "a record that vanished from the store is still restored, and counted");
  ok(plan.items.some((i) => i.key === "_stonks/sports/v1/journal/entries.json"), "it is in the plan");
  const withDrive = await restoreStore({ from: mac, drive, target: withPublishedGenerations(folderStore(dir("with-drive"))) });
  eq([withDrive.leftOut.onDriveOnly, withDrive.complete], [0, true], "with the drive, nothing is left out but the cleared day");
  ok(existsSync(join(dir("with-drive"), OLD)) && !existsSync(join(dir("with-drive"), CLEARED)), "the drive's day is back, the cleared day is not");
  // A file damaged on the Mac comes from the drive instead.
  const { objects } = JSON.parse(await readFile(join(mac, "manifest.json"), "utf8"));
  const spot = objects["raw:" + BACKUP].path;
  await writeFile(join(mac, spot), "damaged");
  eq((await checkCopy({ from: mac })).damaged, [spot], "a damaged file is named");
  eq((await checkCopy({ from: mac, drive })).damaged, [], "and replaced by the drive's good one");
  await rm(join(mac, spot));
  const part = await restoreStore({ from: mac, target: withPublishedGenerations(folderStore(dir("part"))) });
  eq([part.missing, part.complete], [[spot], false], "without the drive a missing file is named and the restore is not complete");
  eq(JSON.parse(await readFile(join(dir("part"), RESTORE_STATE_KEY), "utf8")).finishedAtIso, null, "its marker stays open");
  const fixed = await restoreStore({ from: mac, drive, target: withPublishedGenerations(folderStore(dir("part"))), resume: true });
  ok(fixed.complete, "so it can be continued with the drive");
}
eq(await codeOf(planRestore({ from: dir("nowhere") })), "NO_COPY", "a folder with no copy is refused");
await assert.rejects(folderStore(dir("x")).put("../out.json", "{}")); n++;
// The copy keeps its last good version when a download fails.
{
  const { raw, store } = await liveStore(), mac = dir("keeps");
  await runExport({ store, dir: mac, nowIso: "2026-12-01T00:00:00Z", log: quiet });
  const key = "_stonks/sports/v1/journal/entries.json", was = await readFile(join(mac, "raw", key));
  await store.rawPut(key, json({ events: [1, 2, 3] }));
  raw.seen.broken = (k) => k === key;
  const bad = await runExport({ store, dir: mac, nowIso: "2026-12-02T00:00:00Z", log: quiet });
  ok(bad.failed === 1 && was.equals(await readFile(join(mac, "raw", key))), "a failed download leaves the last good copy in place");
  eq((await checkCopy({ from: mac })).damaged, [], "and the list of files still matches it");
  raw.seen.broken = null;
  const good = await runExport({ store, dir: mac, nowIso: "2026-12-03T00:00:00Z", log: quiet });
  eq([good.failed, JSON.parse(await readFile(join(mac, "raw", key), "utf8")).events.length], [0, 3], "the next run fetches the new version");
  eq((await readdir(join(mac, "raw/_stonks/sports/v1/journal"))), ["entries.json"], "with no half-written file left behind");
  // A download that arrives whole but is not a readable archive.
  const day = await readFile(join(mac, "raw", OLD));
  await store.rawPut(OLD, Buffer.from("not an archive"));
  const torn = await runExport({ store, dir: mac, nowIso: "2026-12-04T00:00:00Z", log: quiet });
  ok(torn.failed === 1 && day.equals(await readFile(join(mac, "raw", OLD))), "an unreadable archive never replaces the good copy");
  eq((await readdir(dirname(join(mac, "raw", OLD)))).filter((f) => f.endsWith(".part")), [], "nor leaves a half-written file");
}

// --- 2. The command, against a pretend bucket ----------------------------------
const run = (script, args = [], env = {}) => new Promise((resolve) => {
  const out = join(root, `out-${n}-${Math.random().toString(36).slice(2)}`);
  const child = spawn(process.execPath, [join(HERE, script), ...args], { env: { PATH: process.env.PATH, HOME: root, GITHUB_OUTPUT: out, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  child.stdout.on("data", (d) => { text += d; }); child.stderr.on("data", (d) => { text += d; });
  child.on("close", async (code) => resolve({ code, text, out: await readFile(out, "utf8").catch(() => "") }));
});
async function serve(handler, fn) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}
const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
{
  const buckets = { "new-place": new Map(), "live-place": new Map([["x.json", Buffer.from("{}")]]) };
  let broken = null;
  const handler = (q, a) => {
    const u = new URL(q.url, "http://x"), [, bucket, ...rest] = u.pathname.split("/"), key = rest.map(decodeURIComponent).join("/");
    const store = buckets[bucket], parts = [];
    q.on("data", (d) => parts.push(d));
    q.on("end", () => {
      if (!store) { a.writeHead(404); return a.end(); }
      if (broken && q.method === "GET" && u.pathname.startsWith(broken)) { a.writeHead(403); return a.end(); }
      if (q.method === "PUT") {
        if (q.headers["if-none-match"] === "*" && store.has(key)) { a.writeHead(412); return a.end(); }
        if (q.headers["if-match"] && (!store.has(key) || q.headers["if-match"] !== `"${sha(store.get(key))}"`)) { a.writeHead(412); return a.end(); }
        store.set(key, Buffer.concat(parts)); a.writeHead(200, { etag: `"${sha(store.get(key))}"` }); return a.end();
      }
      if (q.method === "DELETE") { store.delete(key); a.writeHead(204); return a.end(); }
      if (!key) {
        // Three names a page, so paging is exercised.
        const names = [...store.keys()].filter((k) => k.startsWith(u.searchParams.get("prefix") || "")).sort(), at = Number(u.searchParams.get("continuation-token") || 0), page = names.slice(at, at + 3);
        a.writeHead(200); return a.end(`<R>${page.map((k) => `<Contents><Key>${xml(k)}</Key><Size>${store.get(k).length}</Size><LastModified>2026-12-01T00:00:00Z</LastModified></Contents>`).join("")}<IsTruncated>${at + 3 < names.length}</IsTruncated><NextContinuationToken>${at + 3}</NextContinuationToken></R>`);
      }
      if (!store.has(key)) { a.writeHead(404); return a.end(); }
      a.writeHead(200, { etag: `"${sha(store.get(key))}"` }); a.end(store.get(key));
    });
  };
  await serve(handler, async (endpoint) => {
    const key = { RESTORE_R2_ACCOUNT_ID: "a", RESTORE_R2_ACCESS_KEY_ID: "b", RESTORE_R2_SECRET_ACCESS_KEY: "c", RESTORE_R2_ENDPOINT: endpoint };
    const liveEnv = { R2_ACCOUNT_ID: "z", R2_ACCESS_KEY_ID: "z", R2_SECRET_ACCESS_KEY: "z", R2_BUCKET: "live-place" };
    const from = `--from=${copy}`;
    let r = await run("restore-store.mjs", [from, "--to-bucket=live-place", "--write"], { ...key, ...liveEnv });
    ok(r.code === 2 && /live bucket/.test(r.text), "the live bucket is refused by name");
    r = await run("restore-store.mjs", [from, "--to-bucket=live-place", "--write"], key);
    ok(r.code === 2 && /already holds 1 file\b/.test(r.text), "and by being in use, when its name is not known");
    eq([...buckets["live-place"].keys()], ["x.json"], "nothing was written to it");
    r = await run("restore-store.mjs", [from, "--to-bucket=new-place", "--write"], liveEnv);
    ok(r.code === 2 && /RESTORE_R2_ACCOUNT_ID/.test(r.text), "the live key is never used in place of the new bucket's own");
    r = await run("restore-store.mjs", [from, "--to-bucket=new-place"], { ...key, ...liveEnv });
    ok(r.code === 0 && /Nothing was written\. 11 files/.test(r.text) && !buckets["new-place"].size, `without --write it only says what it would do: ${r.text}`);
    r = await run("restore-store.mjs", [from, "--to-bucket=new-place", "--write"], { ...key, ...liveEnv });
    ok(r.code === 0 && /11 of 11 files restored/.test(r.text) && /restore is complete/.test(r.text), `a new, empty bucket is filled: ${r.text}`);
    const back = createStore({ r2AccountId: "a", r2AccessKeyId: "b", r2SecretAccessKey: "c", r2Bucket: "new-place", r2Endpoint: endpoint });
    eq((await back.list("")).length, 7, "the site's store code lists the seven site files in it");
    eq(JSON.parse(await back.get("grades.json")), { a: 2 }, "and reads them");
    r = await run("restore-store.mjs", [from, "--to-bucket=new-place", "--continue", "--write"], key);
    ok(r.code === 2 && /cannot be continued/.test(r.text), "a finished restore is not run over again");
    // The second half of the return check reads the mirror's last run from the
    // store the workflow points at.
    const guard = { R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_BUCKET: "new-place", R2_ENDPOINT: endpoint };
    r = await run("webull-return-guard.mjs", ["ledger"], guard);
    ok(r.code === 0 && r.out === "hold=1\n" && /Waiting for a new deploy/.test(r.text), `missed days hold the mirror: ${r.text}`);
    await back.put("webull-paper-ledger.json", json({ ...LEDGER, lastRunIso: new Date().toISOString() }));
    r = await run("webull-return-guard.mjs", ["ledger"], guard);
    eq([r.code, r.out], [0, ""], "a mirror that ran today is let through");
    r = await run("webull-return-guard.mjs", ["ledger"], { ...guard, R2_BUCKET: "no-such-place" });
    eq([r.code, r.out], [0, ""], "a store it cannot read means no wait");
    // The drill's own command, as the workflow runs it.
    r = await run("site-down-drill.mjs", [], { ...guard, GITHUB_ACTIONS: "1" });
    ok(r.code === 0 && /all \d+ checks passed/.test(r.text) && !/grades|AAPL|ledger|_stonks/.test(r.text), `the drill passes and names no file: ${r.text}`);
    broken = "/new-place/_stonks/journal/v1/shots/";
    r = await run("site-down-drill.mjs", [], { ...guard, GITHUB_ACTIONS: "1" });
    broken = null;
    ok(r.code === 1 && /FAIL every file in the store was copied/.test(r.text) && !/shots|_stonks/.test(r.text), `a file it cannot read turns the drill red, still without its name: ${r.text}`);
  });
  let r = await run("restore-store.mjs", [`--from=${copy}`]);
  ok(r.code === 0 && /11 of 11 files match/.test(r.text), "with no place named it only checks the copy");
  r = await run("restore-store.mjs", [`--from=${copy}`, `--to-folder=${dir("cli")}`, "--write"]);
  ok(r.code === 0 && existsSync(join(dir("cli"), "webull-paper-ledger.json")), "--to-folder makes the folder");
  const torn = dir("torn");
  await cp(copy, torn, { recursive: true }); await writeFile(join(torn, "raw", BACKUP), "damaged");
  r = await run("restore-store.mjs", [`--from=${torn}`, "--check"]);
  ok(r.code === 1 && /Damaged in the copy \(1\)/.test(r.text), "--check fails on a damaged file and names it");
  r = await run("restore-store.mjs", [`--from=${torn}`, `--to-folder=${dir("cli-torn")}`, "--write"]);
  ok(r.code === 1 && /NOT complete/.test(r.text), "a restore with a damaged file fails and says so");
  for (const args of [["--write"], ["--check", "--to-folder=x"], ["--check", "--force"]]) { r = await run("restore-store.mjs", [`--from=${copy}`, ...args]); ok(r.code === 2, `refused: ${args.join(" ") || "no target"}`); }
}

// --- 3. The list of trades to handle by hand -------------------------------------
{
  // Tuesday December 22, 2026, noon ET. December 25 is a holiday.
  const now = Date.parse("2026-12-22T17:00:00Z");
  const leg = (expiry, side = "BUY", strike = 100, type = "CALL") => ({ side, expiry, strike, type });
  const opt = (id, symbol, expiry, extra = {}) => ({ tradeId: id, symbol, structure: "long", legs: [leg(expiry)], state: "open", filledQty: 3, openQty: 3, entryAttempts: [], exitAttempts: [], ...extra });
  const share = (id, symbol, extra = {}) => ({ tradeId: id, symbol, structure: "shares", engine: "technicals", legs: [], state: "open", filledQty: 40, openQty: 40, entryAttempts: [], exitAttempts: [], ...extra });
  const stop = (tif, sentIso, status = "SENT") => [{ phase: "stop", tif, sentIso, status, quantity: 40 }];
  const trades = {
    today: opt("today", "TDY", "2026-12-22", { engine: "earnings" }),
    near: opt("near", "NEA", "2026-12-28", { engine: "macro" }),
    far: opt("far", "FAR", "2026-12-29", { engine: "macro" }),
    past: opt("past", "PST", "2026-12-18", { engine: "macro" }),
    pick: opt("PCK-C-12/01/26-11:00", "PCK", "2027-02-19"),
    spread: opt("spread", "SPR", "2026-12-24", { legs: [leg("2026-12-24"), leg("2026-12-24", "SELL", 110)], structure: "debit" }),
    review: opt("review", "REV", "2027-01-15", { engine: "flow", needsReview: true, engineExitIso: "2026-12-18T16:00:00Z" }),
    sold: opt("sold", "SLD", "2026-12-22", { engine: "macro", state: "closed", openQty: 0, closedQty: 3 }),
    never: opt("never", "NVR", "2026-12-22", { state: "missed", filledQty: 0, openQty: 0 }),
    shOut: share("shOut", "OUT", { stopAttempts: stop("GTC", "2026-12-16T15:00:00Z") }),
    shOk: share("shOk", "SOK", { stopAttempts: stop("GTC", "2026-12-16T15:00:00Z") }),
    shDay: share("shDay", "DAY", { stopAttempts: stop("DAY", "2026-12-17T15:00:00Z") }),
    shNone: share("shNone", "NON"),
    core: share("core", "SPY", { engine: "trend" }),
  };
  const acc = { open: [], closed: [], archive: [{ symbol: "PCK", side: "call", entryDate: "2026-12-01T16:00:00Z", exitDate: "2026-12-21T16:05:00Z", status: "hit-tp" }] };
  const engines = { closed: [{ tradeId: "shOut", engine: "technicals", exitDate: "2026-12-18T16:05:00Z", status: "stock-target" }, { tradeId: "sold", engine: "macro" }],
    open: ["shOk", "shDay", "shNone"].map((tradeId) => ({ tradeId, engine: "technicals", stopLevel: 90 })).concat([{ tradeId: "core", engine: "trend", stopLevel: null }]) };
  const r = outageList({ ledger: { ...LEDGER, trades }, acc, engines }, now);
  eq(r.rows.slice(0, 3).map((x) => x.symbol), ["TDY", "SPR", "NEA"], "soonest expiry first");
  eq(r.rows.map((x) => x.symbol).sort(), ["NEA", "OUT", "PCK", "PST", "REV", "SPR", "TDY"], "near or past expiry, or closed on a record; not the far, sold, missed or healthy ones");
  const why = Object.fromEntries(r.rows.map((x) => [x.symbol, x.why.join("; ")])), step = Object.fromEntries(r.rows.map((x) => [x.symbol, x.step]));
  eq([why.TDY, why.NEA, why.PST], ["expires today", "expires 2026-12-28, 3 trading days away", "expired 2026-12-18"], "the December 25 holiday is not counted");
  eq(why.PCK, "the record closed it on 2026-12-21 (hit-tp)", "a Top Pick is matched by its symbol, side and time when the record has no ID");
  eq([r.counts.nearExpiry, r.counts.expired, r.counts.exitsNotMade, r.counts.held], [3, 1, 3, 12], "the counts agree");
  const after = outageList({ ledger: { ...LEDGER, trades }, acc, engines }, Date.parse("2026-12-22T21:00:00Z"));
  eq([after.counts.expired, after.rows.find((x) => x.symbol === "TDY").why[0]], [2, "expired 2026-12-22"], "after the close, today's expiry is over");
  const calendar = { cal: { ...trades.near, symbol: "CAL", legs: [{ ...trades.near.legs[0], expiry: "2027-02-19" }, { ...trades.near.legs[0], side: "SELL", expiry: "2026-12-23" }] } };
  eq(outageList({ ledger: { ...LEDGER, trades: calendar } }, now).rows[0]?.left, 1, "with two expiry dates, the first one counts");
  ok(/Sell exactly 3\. The mirror takes that sale/.test(step.NEA), "an engine's single option: the mirror adopts an exact sale");
  ok(/hold it for review/.test(step.PCK) && /all legs together/.test(step.SPR), "a Top Pick and a spread are held for review");
  ok(/Cancel its resting stop order first/.test(step.OUT) && /Marked for review/.test(step.REV) && /It has expired/.test(step.PST), "shares, reviews and expired options say what to check first");
  eq(r.noStop.map((s) => s.symbol), ["DAY", "NON"], "a lapsed day stop and no stop at all are named; a working one, a closed trade and a core holding are not");
  const counts = outageCountsText(r).join("\n"), full = outageFullText(r).join("\n");
  ok(!/TDY|SPR|NEA|PST|OUT|PCK|REV|DAY|NON|2026/.test(counts), "the public lines carry no name and no date");
  ok(/3 trading days since the last mirror run/.test(counts), "and say how long the mirror has been away");
  ok(/TDY {2}2026-12-22 100 call {2}x3 {2}\(earnings\)/.test(full) && /Dec 17, 2026/.test(full), "the private text names each trade");
  eq(outageList({ ledger: null }, now).ledgerRead, false, "no log, no list");
  ok(/could not be read, so sales may be missing/.test(outageCountsText(outageList({ ledger: { ...LEDGER, trades }, acc: null, engines }, now)).join(" ")), "a missing record is said");
  eq(outageList({ ledger: { ...LEDGER, trades: { bad: opt("bad", "BAD", "") } }, acc, engines }, now).rows[0].why, ["its expiry date is not in the log"], "an option with no date is shown, not dropped");
  eq(heldQty({ entryAttempts: [{ status: "FILLED", quantity: 5 }], exitAttempts: [{ status: "CANCELLED", filledQty: 2 }] }), 3, "an old log row without totals counts its fills");
  // The command prints counts only on GitHub, whatever it is asked.
  const place = dir("listing"), st = withPublishedGenerations(folderStore(place));
  await st.publishGeneration({ owner: "bake", updates: new Map([["picks-accuracy.json", json(acc)], ["engines-record.json", json(engines)]]) });
  await st.put("webull-paper-ledger.json", json({ ...LEDGER, trades }));
  const pub = await run("outage-list.mjs", [`--from-folder=${place}`], { GITHUB_ACTIONS: "true" });
  ok(pub.code === 0 && /held trades need a look/.test(pub.text) && !/PCK|OUT|SPR/.test(pub.text), "names never reach a public log");
  const own = await run("outage-list.mjs", [`--from-folder=${place}`]);
  ok(own.code === 0 && /PCK/.test(own.text), "run privately it names them");
  const none = await run("outage-list.mjs", ["--counts"]);
  ok(none.code === 1 && /could not read the store\./.test(none.text), "no key: says so and fails");
}

// --- 4. Back on old code -----------------------------------------------------------
{
  const at = (s) => Date.parse(s), H = 3600000;
  eq(mirrorUrl("").href, DEFAULT_MIRROR_URL, "no address set: the site");
  eq(mirrorUrl(undefined).href, DEFAULT_MIRROR_URL, "also when unset");
  eq(mirrorUrl(" https://second.example/api/auth/webull-mirror\n").host, "second.example", "a second copy's address, pasted with spaces");
  for (const bad of ["http://second.example/x", "second.example", "https://user:pass@second.example/x", "ftp://x"]) { assert.throws(() => mirrorUrl(bad), /full https address/); n++; }
  ok(pageBuiltAt(readFileSync(join(REPO, "index.html"), "utf8")) > 0, "the real page carries a build time");
  eq([pageBuiltAt("<p>"), pageBuiltAt('data-built-at="soon"')], [null, null], "none, or not a time");
  eq([pageIsStale(at("2026-12-17T21:00:00Z"), at("2026-12-22T21:00:00Z")), pageIsStale(at("2026-12-22T15:00:00Z"), at("2026-12-22T21:00:00Z")), pageIsStale(null, 1), pageIsStale(1, null)], [true, false, false, false], "a day or more behind, or unknown");
  eq([lastCompletedSession(at("2026-12-22T17:00:00Z")), lastCompletedSession(at("2026-12-22T21:00:00Z")), lastCompletedSession(at("2026-12-24T18:00:00Z")), lastCompletedSession(at("2026-12-26T15:00:00Z"))], ["2026-12-21", "2026-12-22", "2026-12-24", "2026-12-24"], "midday, the close, a half day, the holiday weekend");
  eq([missedSessions("2026-12-17T21:30:00Z", at("2026-12-22T22:00:00Z")), missedSessions("2026-12-18T23:30:00Z", at("2026-12-20T23:00:00Z")), missedSessions("2026-12-22T15:00:00Z", at("2026-12-22T22:00:00Z")), missedSessions(null, at("2026-12-22T22:00:00Z"))], [3, 0, 0, 0], "three missed days; a quiet weekend, the same day and no log are none");
  eq([siteDown({ ok: false, json: false }), siteDown({ ok: false, json: true }), siteDown({ ok: true, json: true }), siteDown({ ok: true, json: false }), siteDown({ error: "TypeError" }), siteDown({ error: "TimeoutError" })], [true, false, false, false, true, false], "down: the host's error page or no connection; not the mirror's own error, and not a slow answer");
  const env = (base, more = {}) => ({ WEBULL_MIRROR_URL: `${base}/api/auth/webull-mirror`, RETURN_GUARD_PAGE: join(root, "repo.html"), ...more });
  await writeFile(join(root, "repo.html"), `<div data-built-at="2026-12-28T21:00:00Z">`);
  let asked = null;
  const page = (stamp, status = 200) => (q, a) => { asked = q.url; a.writeHead(status, { "content-type": "text/html" }); a.end(`<div data-built-at="${stamp}">`); };
  await serve(page("2026-12-17T21:00:00Z"), async (b) => {
    const r = await run("webull-return-guard.mjs", ["page"], env(b));
    eq([r.code, r.out, asked], [0, "stale=1\n", "/"], "the front page is read and old code is flagged");
    eq((await run("webull-return-guard.mjs", ["page"], env(b, { WEBULL_RETURN_GUARD: "off" }))).out, "", "the switch turns it off");
  });
  await serve(page("2026-12-28T20:00:00Z"), async (b) => eq((await run("webull-return-guard.mjs", ["page"], env(b))).out, "", "current code passes"));
  await serve(page("2026-12-17T21:00:00Z", 402), async (b) => eq((await run("webull-return-guard.mjs", ["page"], env(b))).out, "", "a paused site is an outage, not old code"));
  for (const [args, e] of [[["page"], env("http://127.0.0.1:9")], [["page"], { WEBULL_MIRROR_URL: "nonsense" }], [["ledger"], {}], [["other"], {}]]) {
    const r = await run("webull-return-guard.mjs", args, e);
    eq([r.code, r.out, /Error/.test(r.text)], [0, "", false], "anything it cannot tell means no wait, and does not read as a crash in the log");
  }
}

// --- 5. The mirror job says when the site is not answering ---------------------------
{
  const env = (base) => ({ WEBULL_MIRROR_URL: `${base}/api/auth/webull-mirror`, R2_SECRET_ACCESS_KEY: "test-only", WEBULL_MIRROR_STRICT: "1" });
  const answer = (status, body, type = "application/json") => (q, a) => { a.writeHead(status, { "content-type": type }); a.end(body); };
  await serve(answer(402, "Payment required", "text/plain"), async (b) => { const r = await run("webull-mirror-trigger.mjs", [], env(b)); eq([r.code, r.out], [1, "unreachable=1\n"], "a paused site: red, and the list is asked for"); ok(/HTTP 402/.test(r.text) && /docs\/site-down\.md/.test(r.text) && !/test-only/.test(r.text), "the log says why, without the key"); });
  await serve(answer(500, '{"error":"x"}'), async (b) => { const r = await run("webull-mirror-trigger.mjs", [], env(b)); eq([r.code, r.out], [1, ""], "the mirror's own error is not an outage"); });
  await serve(answer(200, '{"ran":true,"summary":{}}'), async (b) => { const r = await run("webull-mirror-trigger.mjs", [], env(b)); eq([r.code, r.out], [0, ""], "a good run is unchanged"); });
  { const r = await run("webull-mirror-trigger.mjs", [], env("http://127.0.0.1:9")); eq([r.code, r.out], [1, "unreachable=1\n"], "no connection at all counts as down"); }
  { const r = await run("webull-mirror-trigger.mjs", [], { WEBULL_MIRROR_URL: "http://second.example/x", R2_SECRET_ACCESS_KEY: "test-only" }); ok(r.code === 1 && !r.out, "the key is never sent to an address without https"); }
}

// --- 6. The drill passes, and fails when it should -------------------------------------
{
  const { raw, store } = await liveStore();
  for (let i = 0; i < 90; i++) await store.rawPut(`_stonks/filler/v1/${i}.json`, json({ i }));
  const before = raw.seen.puts, lines = [];
  const good = await runDrill({ store, log: (l) => lines.push(l), sample: 12 });
  eq([good.failed, raw.seen.puts, raw.objects.size > 100], [0, before, true], `the whole drill passes and writes nothing to the store:\n${lines.join("\n")}`);
  ok(good.checks.length >= 13 && !/filler|grades|AAPL|_stonks/.test(lines.join("\n")), "its lines name no file");
  raw.seen.broken = (k) => k.endsWith("/7.json");
  const bad = await runDrill({ store, log: quiet, sample: 12 });
  ok(bad.failed >= 1, "a file that cannot be read fails it");
  assert.throws(() => readOnly(store).rawPut("a", "b"), (e) => e.code === "READ_ONLY"); n++;
  assert.throws(() => readOnly(store).publishGeneration({}), (e) => e.code === "READ_ONLY"); n++;
}

// --- 7. The workflows ---------------------------------------------------------------------
{
  const wf = (f) => readFileSync(join(REPO, ".github/workflows", f), "utf8");
  const drill = wf("restore-drill.yml");
  ok(/cron: "\d+ \d+ \d+ 1,4,7,10 \*"/.test(drill) && /workflow_dispatch:/.test(drill), "four times a year, and by hand");
  ok(/node scripts\/site-down-drill\.mjs/.test(drill) && !/upload-artifact|actions\/cache|contents: write/.test(drill), "nothing from the store leaves the runner");
  ok(MONITORED_WORKFLOWS.includes("restore-drill.yml"), "the Update checker watches it");
  for (const f of ["webull-mirror.yml", "webull-eod.yml"]) {
    const y = wf(f), page = y.indexOf("webull-return-guard.mjs page"), hold = y.indexOf("webull-return-guard.mjs ledger"), stopAt = y.indexOf("steps.hold.outputs.hold == '1'"), ping = y.search(/run: node scripts\/webull-(mirror|eod)-trigger\.mjs/);
    ok(page > 0 && page < hold && hold < stopAt && stopAt < ping, `${f}: the return check comes before the call`);
    eq((y.match(/continue-on-error: true/g) || []).length, 2, `${f}: neither check can block the call by failing`);
    eq((y.match(/WEBULL_MIRROR_URL: \$\{\{ vars\.WEBULL_MIRROR_URL \}\}/g) || []).length, 2, `${f}: the same address for the check and the call`);
    ok(/id: hold\n +if: \$\{\{ steps\.page\.outputs\.stale == '1' \}\}/.test(y) && /id: page\n +if: \$\{\{ !inputs\.skip_return_check \}\}/.test(y), `${f}: the store is read only for old code, and the run input skips both`);
  }
  ok(/needs\.ping\.outputs\.unreachable == '1'/.test(wf("webull-mirror.yml")) && /outage-list\.mjs --counts/.test(wf("webull-mirror.yml")), "the outage list runs only when the site is not answering");
  const doc = readFileSync(join(REPO, "docs/site-down.md"), "utf8");
  for (const name of ["restore-store.mjs", "outage-list.mjs", "webull-return-guard.mjs", "restore-drill.yml", "WEBULL_MIRROR_URL", "WEBULL_RETURN_GUARD", "webull-data.yml", "archive-export.mjs"]) ok(doc.includes(name), `the guide covers ${name}`);
}

// --- 8. The dated gap label (lib/site-gaps.mjs) ----------------------------------------------
{
  const g = SITE_GAPS[0];
  ok(SITE_GAPS.every((x) => Date.parse(x.startIso) < Date.parse(x.endIso) && x.label && x.from && x.until), "every gap has a start, an end and its words");
  eq([siteGapAt("2026-12-17T21:30:00Z"), siteGapAt("2026-12-18T15:13:00Z")?.id, siteGapAt("2026-12-23T19:35:00Z")?.id, siteGapAt("2026-12-24T03:56:00Z"), siteGapAt(null), siteGapAt("x")], [null, g.id, g.id, null, null, null], "only an instant inside the pause is in the gap");
  // The page's own copy, run as the browser runs it.
  const src = renderEnginesJs(), at = src.indexOf("  function engGapAt("), stop = src.indexOf("  function engCell(k)");
  ok(at > 0 && stop > at, "the page carries the gap label");
  const page = new Function("ENG_SITE_GAPS", "escapeHtml", `${src.slice(at, stop)}; return { engGapAt, engGapNote };`)(SITE_GAPS, (x) => String(x));
  for (const iso of ["2026-12-17T15:11:00Z", g.startIso, "2026-12-21T15:13:00Z", g.endIso, "", null]) eq(page.engGapAt(iso)?.id ?? null, siteGapAt(iso)?.id ?? null, `the page and the library agree on ${iso}`);
  eq([page.engGapNote([]), page.engGapNote([{ entryDate: "2026-12-04T16:10:00Z", exitDate: "2026-12-24T15:13:00Z" }])], ["", ""], "a record the pause never touched has no label");
  for (const t of [{ entryDate: "2026-12-18T15:13:00Z" }, { entryDate: "2026-12-11T15:13:00Z", exitDate: "2026-12-18T15:13:00Z" }, { engineEntryIso: "2026-12-22T15:13:00Z" }, { engineEntryIso: "2026-12-14T18:38:00Z", engineExitIso: "2026-12-21T15:13:00Z" }]) ok(page.engGapNote([t]).includes("Gap, December 17 to 23, 2026"), "opened or closed in the pause shows the label");
  eq((page.engGapNote().match(/eng-gap/g) || []).length, SITE_GAPS.length, "the Scorecard shows every gap");
  ok(/A pick opened then was never bought/.test(page.engGapNote(null, true)) && !/engine record/.test(page.engGapNote(null, true)), "Top Picks fills have their own words");
  // A label only: nothing that trades, sizes, counts or grades may read it.
  const readers = (dir) => readdirSync(join(REPO, dir), { recursive: true }).filter((f) => /\.mjs$/.test(f) && readFileSync(join(REPO, dir, f), "utf8").includes("site-gaps.mjs"));
  eq([readers("lib"), readers("api"), readers("scripts").sort()], [[], [], ["render/engines-client.mjs", "site-down-smoke.mjs"]], "only the page reads the gap list");
}
console.log(`site down smoke: ${n} checks passed`);
