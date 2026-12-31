// Every page's data, kept day by day (2026-12-05, owner: "make sure the site
// saves every form of data, graphs, options, engine picks, anything and
// everything"; "no information is missing"; "we don't want to overload
// Mingstreet storages").
//
// The dated archive (lib/data-archive.mjs) already kept flow flags, grades,
// news reads, closing chains, Unified Signal rows and a daily backup of the
// records that accumulate. Everything else the site publishes (the data behind
// every page and graph: Top Picks, the engines, the briefs, the heatmap, the
// calendar, Valuation lab, every stock page...) was overwritten by the next
// build. Three more kinds close that gap:
//
//   site    every published data file at the day's last build, plus the
//           private records outside the publication (Sports models, Webull
//           registry...), one object per ET day
//   stocks  every stock's own files the same way (the stock page payload
//           without its option chains, which the `chains` kind keeps; IV
//           history, fundamentals history, the call transcript brief)
//   runs    the decision files at each build of the day (Top Picks, the
//           engines and their checks, the desks), so an 11:00 decision is
//           not lost when 15:30 rewrites the file
//
// To stay small, `site` and `stocks` store a file only on a day it changed:
// a file that is byte for byte the copy already kept is listed under `same`
// with the day that holds it, so a day still names every file. `runs` keeps
// a file once per day and points later runs of that day to it the same way.
// scripts/archive-open.mjs rebuilds any day (every file, as it was) from the
// Mac copy. Files written once and never changed (dated or id-named:
// picks-run-<date>, alpaca-news-<date>, evidence/<date>, Unified Signal snapshots, Earnings
// Forecast sources and runs) are not copied again: the weekly Mac copy keeps
// each under site/current/ and never deletes one.
//
// Pure helpers are exported for tests; the store side never throws past its
// caller (a failed archive step must not fail a build).
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isBackupLocalKey, BACKUP_RAW_KEYS, BACKUP_RAW_PREFIXES, BACKUP_RAW_PATTERN, ARCHIVE_PREFIX, archiveKey, readArchive, writeArchive } from "./data-archive.mjs";
import { etClock } from "./us-equity-calendar.mjs";
import { REQUEST_TIME_EXCLUSIVE_KEYS } from "./data-ownership.mjs";

export const SITE_VERSION = 1;
export const SITE_INDEX_KEY = (kind) => `${ARCHIVE_PREFIX}index/${kind}.json`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const sha16 = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

// ---- What goes where -----------------------------------------------------------
// Published keys written once (dated or id-named) and kept in the store. The
// weekly Mac copy keeps every one of these under site/current/. The SEC 13F
// book parts are not here: the bake drops a part from the publication about a
// day after a newer one replaces it, before a weekly copy would see it, so
// they go into the site kind (each new part once, then pointers).
const WRITE_ONCE = [
  /^picks-run-\d{4}-\d{2}-\d{2}\.json$/,
  // Alpaca news day files: a day is final within a few days of its date.
  /^alpaca-news-\d{4}-\d{2}-\d{2}\.json$/,
  /^(evidence|ai-rejections)\/\d{4}-\d{2}-\d{2}\.json$/,
  /^signal-decisions\//,
  /^earnings-forecast\//,
];
const STOCK_KEY = /^([A-Z][A-Z0-9.]{0,9}\.json|transcript-[A-Z][A-Z0-9.]{0,9}\.json|iv-history\/[^/]+\.json|fundamentals-history\/[^/]+\.json)$/;
// Derived from the archive itself.
const SELF_KEYS = new Set(["data-archive-status.json"]);

// One published key -> "site" | "stocks" | null, with the reason for null.
export function classifySiteKey(key) {
  const k = String(key || "");
  if (!k || k.includes("..") || k.startsWith("/")) return { kind: null, why: "not a data key" };
  if (SELF_KEYS.has(k)) return { kind: null, why: "the archive's own status" };
  if (WRITE_ONCE.some((re) => re.test(k))) return { kind: null, why: "written once; the Mac copy keeps it" };
  if (isBackupLocalKey(k) || REQUEST_TIME_EXCLUSIVE_KEYS.has(k)) return { kind: null, why: "in the daily backup" };
  if (STOCK_KEY.test(k)) return { kind: "stocks", why: null };
  return { kind: "site", why: null };
}

// Private records outside the publication. Kept: the undated ones that are
// rewritten in place (Sports models and players, the Webull option registry,
// status files...). Left out: publication internals, leases, the archive
// itself, records already in the daily backup, and dated or id-named records
// (each is written for its own day or game and kept by the Mac copy as is).
const RAW_SKIP_PREFIXES = [
  "_stonks/generations/", "_stonks/published.json", "_stonks/leases/", "_stonks/lease", ARCHIVE_PREFIX,
  "_stonks/research-lab/", "_stonks/webull-data/v1/options/expired/", "_stonks/webull-data/v1/options/snapshots/",
  // The Owner's sealed Schwab sign-in (lib/schwab.mjs): never copied.
  "_stonks/schwab/",
];
const RAW_DATED = /(^|\/)\d{4}-\d{2}(-\d{2})?(\/|\.|$)|(^|\/)[a-f0-9]{12,}(\/|\.|$)|(^|\/)\d{6,}(\/|\.|$)/i;
export const RAW_MAX_BYTES = 24 * 1024 * 1024;
// Caches the hourly props scan rebuilds every run from records already kept
// (the saved props board, lib/sports/saved-board.mjs, and the saved MCP
// answers, lib/sports/mcp-slate.mjs; 2026-12-22).
const RAW_CACHES = /^_stonks\/sports\/v1\/(nba|nfl|mlb|soccer)\/(props-board|mcp-slate|all-picks)\.json$/;
export function classifyRawKey(key, size = 0) {
  const k = String(key || "");
  if (!k.startsWith("_stonks/") || k.includes("..")) return { kind: null, why: "not a private record" };
  if (RAW_SKIP_PREFIXES.some((p) => k.startsWith(p))) return { kind: null, why: "publication internals, leases or dated option files" };
  if (RAW_CACHES.test(k)) return { kind: null, why: "a cache the props scan rebuilds every run" };
  if (BACKUP_RAW_KEYS.includes(k) || BACKUP_RAW_PATTERN.test(k) || BACKUP_RAW_PREFIXES.some((p) => k.startsWith(p))) return { kind: null, why: "in the daily backup" };
  if (RAW_DATED.test(k.slice("_stonks/".length))) return { kind: null, why: "dated or id-named; the Mac copy keeps it" };
  if (Number(size) > RAW_MAX_BYTES) return { kind: null, why: "over the per-record size limit" };
  return { kind: "site", why: null };
}

// The stock page payload without its option chains (the `chains` kind keeps
// the close and `chains-intraday` each build during the session; dropped only
// when this same build's chains were archived). `chainsIn` names that kind.
// dropChains may be a Set of the symbols whose chains were archived: a stock
// left out (a stale copy carried from an earlier build) keeps its chains.
export function stockText(key, text, { dropChains = false, chainsIn = "chains" } = {}) {
  if (!dropChains || !/^[A-Z][A-Z0-9.]{0,9}\.json$/.test(key)) return text;
  if (dropChains instanceof Set && !dropChains.has(key.slice(0, -5))) return text;
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || !j.chains) return text;
    const { chains, ...rest } = j;
    return JSON.stringify({ ...rest, chainsIn: chainsIn === "chains-intraday" ? "chains-intraday archive" : "chains archive" });
  } catch { return text; }
}

// A stored file: parsed JSON when it parses, else the text itself.
function asValue(text) {
  try { return { json: true, value: JSON.parse(text) }; } catch { return { json: false, value: String(text) }; }
}

// ---- The index: which day holds each file's current copy -----------------------
// { v, kind, todayDate, before: { key: { sha, date, size, up } }, today: {...} }
// `before` = the newest copy of each key on a day before `todayDate`; `today`
// = the copies stored in the `todayDate` object (rebuilt at every build).
export function rollIndex(index, date) {
  const base = index && typeof index === "object" ? index : {};
  const before = { ...(base.before || {}) };
  let today = { ...(base.today || {}) };
  if (base.todayDate && base.todayDate !== date) {
    if (base.todayDate < date) {
      for (const [k, v] of Object.entries(today)) { if (v?.removed) delete before[k]; else before[k] = v; }
    }
    today = {};
  }
  return { v: SITE_VERSION, kind: base.kind || null, todayDate: date, before, today };
}

// entries: [{ key, sha, size, up, text? }] (no text = the content is known
// only by its hash: an unchanged record, taken from `prior` or pointed to). `prior` is the object
// already stored for `date` (an earlier build today) or null.
// `keepUnseen(key)` true = a key missing from `entries` was not looked at this
// build (its source could not be listed), so it is not marked removed.
export function buildSnapshotDay({ kind, date, entries, index, prior, nowIso, builtAtIso, keepUnseen = () => false }) {
  if (!DATE.test(String(date || ""))) throw new Error("snapshot date");
  const idx = rollIndex(index, date);
  idx.kind = kind;
  const files = {}, same = {}, sha = {}, sizes = {}, text = [];
  const seen = new Set();
  for (const e of entries) {
    if (!e?.key || seen.has(e.key)) continue;
    seen.add(e.key);
    sha[e.key] = e.sha; sizes[e.key] = e.size;
    const held = idx.before[e.key];
    if (held && held.sha === e.sha && held.date && held.date < date) { same[e.key] = held.date; continue; }
    if (e.text !== undefined && e.text !== null) { const v = asValue(e.text); files[e.key] = v.value; if (!v.json) text.push(e.key); continue; }
    if (prior?.sha?.[e.key] === e.sha && prior.files && Object.prototype.hasOwnProperty.call(prior.files, e.key)) {
      files[e.key] = prior.files[e.key];
      if ((prior.text || []).includes(e.key)) text.push(e.key);
      continue;
    }
    return { missing: e.key };
  }
  // A key the day before still had and this build no longer has.
  const removed = Object.keys(idx.before).filter((k) => !seen.has(k) && !keepUnseen(k)).sort();
  // An unseen key that was not looked at keeps its place in the day's list:
  // the copy an earlier build stored today, else the day that holds it.
  const carried = {};
  for (const k of new Set([...Object.keys(idx.before), ...Object.keys(prior?.sha || {})])) {
    if (seen.has(k) || !keepUnseen(k)) continue;
    if (prior?.files && Object.prototype.hasOwnProperty.call(prior.files, k)) {
      files[k] = prior.files[k]; sha[k] = prior.sha[k]; sizes[k] = prior.sizes?.[k] ?? null;
      if ((prior.text || []).includes(k)) text.push(k);
      carried[k] = idx.today[k]?.up || null;
      continue;
    }
    const held = idx.before[k];
    if (held?.sha && held.date && held.date < date) { same[k] = held.date; sha[k] = held.sha; sizes[k] = held.size ?? null; }
  }
  const today = {};
  const upOf = new Map(entries.filter((e) => e?.key).map((e) => [e.key, e.up || null]));
  for (const k of Object.keys(files)) today[k] = { sha: sha[k], date, size: sizes[k], up: upOf.has(k) ? upOf.get(k) : (carried[k] ?? null) };
  for (const k of removed) today[k] = { removed: true, date };
  idx.today = today;
  const keys = Object.keys(sha).sort();
  const day = {
    v: SITE_VERSION, kind, date, updatedAtIso: nowIso, builtAtIso: builtAtIso || null,
    count: Object.keys(files).length, tracked: keys.length, sameCount: Object.keys(same).length,
    bytes: keys.reduce((a, k) => a + (Number(sizes[k]) || 0), 0),
    files: sortObj(files), same: sortObj(same), sha: sortObj(sha), sizes: sortObj(sizes), text: text.sort(), removed,
  };
  return { day, index: idx };
}
const sortObj = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

// ---- Runs: the decision files at each build ---------------------------------------
export const RUN_KEYS = Object.freeze([
  "picks.json", "picks-open.json", "auto-picks.json", "engines.json", "market-analysis.json", "owner-market-brief.json",
  "briefs.json", "event-desk.json", "news-storylines.json", "trends.json", "stock-picks.json", "sector-rotation.json",
  "leveraged-etfs.json", "leaps-picks.json", "heatmap.json", "macro.json", "crowd.json", "prediction-odds.json",
  "bottom-tracker.json", "valuation-lab.json", "news-feed.json",
]);
// run: { at, entries: [{ key, sha, text }] }
export function mergeRunsDay(prior, run, { date, nowIso }) {
  const runs = (Array.isArray(prior?.runs) ? prior.runs : []).filter((r) => r?.at !== run.at);
  const earlier = runs.filter((r) => String(r.at) < String(run.at)).sort((a, b) => String(a.at).localeCompare(String(b.at))).pop() || null;
  const files = {}, same = {}, sha = {}, text = [];
  for (const e of run.entries) {
    sha[e.key] = e.sha;
    if (earlier?.sha?.[e.key] === e.sha) { same[e.key] = earlier.same?.[e.key] || earlier.at; continue; }
    const v = asValue(e.text);
    files[e.key] = v.value;
    if (!v.json) text.push(e.key);
  }
  runs.push({ at: run.at, files: sortObj(files), same: sortObj(same), sha: sortObj(sha), text });
  runs.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  // A later run that pointed at a replaced run of the same time keeps pointing
  // at that time, which still exists (same `at`).
  return { v: SITE_VERSION, kind: "runs", date, updatedAtIso: nowIso, count: runs.length, keys: [...RUN_KEYS], runs };
}
// The file a run saw: its own copy, or the earlier run of the day that holds it.
export function runFile(day, at, key) {
  const runs = Array.isArray(day?.runs) ? day.runs : [];
  let r = runs.find((x) => x.at === at);
  for (let hop = 0; r && hop < 64; hop++) {
    if (r.files && Object.prototype.hasOwnProperty.call(r.files, key)) return r.files[key];
    const ref = r.same?.[key];
    if (!ref) return undefined;
    r = runs.find((x) => x.at === ref);
  }
  return undefined;
}

// ---- Store side -------------------------------------------------------------------
export function textSha(text) { return sha16(text); }
export function rawBodyText(buf) {
  if (buf == null) return null;
  const b = Buffer.from(buf);
  return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b, { maxOutputLength: 256 * 1024 * 1024 }).toString("utf8") : b.toString("utf8");
}


const etDateOf = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms).date : null; };

// Every file under data/, as store keys ("iv-history/AAPL.json").
export async function listDataFiles(dir, prefix = "") {
  const out = [];
  let ents = [];
  try { ents = await readdir(join(dir, prefix), { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    const rel = prefix ? `${prefix}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...(await listDataFiles(dir, rel)));
    else if (d.isFile()) out.push(rel);
  }
  return out.sort();
}

async function readJsonRaw(store, key) {
  try { const b = await store.rawGet(key); return b == null ? null : JSON.parse(Buffer.from(b).toString("utf8")); } catch { return null; }
}

// Build and store one snapshot kind for the day. `read(key)` fetches the text
// of a key whose content is known only by hash (an unchanged raw record) when
// the day object must hold it.
async function storeSnapshot(store, log, { kind, date, entries, nowIso, builtAtIso, keepUnseen, read }) {
  const key = archiveKey(kind, date);
  const index = await readJsonRaw(store, SITE_INDEX_KEY(kind));
  const prior = await readArchive(store, key);
  // Read, once, every file known only by its hash that no kept copy holds
  // (changed since it was kept, or never kept). The size stays the listed
  // object's, so the next build can tell an unchanged record without reading it.
  const idx0 = rollIndex(index, date);
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const fill = async (e) => {
    const text = await read(e.key);
    if (text == null) return false;
    e.text = text; e.sha = textSha(text); if (!(Number(e.size) > 0)) e.size = Buffer.byteLength(text);
    return true;
  };
  const keep = [];
  for (const e of entries) {
    if (e.text == null) {
      const held = idx0.before[e.key];
      const kept = (held && held.sha === e.sha && held.date && held.date < date) || (prior?.sha?.[e.key] === e.sha && has(prior.files, e.key));
      if (!kept && !(await fill(e))) continue;
    }
    keep.push(e);
  }
  let built = buildSnapshotDay({ kind, date, entries: keep, index, prior, nowIso, builtAtIso, keepUnseen });
  // A file the hash check above passed but the day cannot hold (should not
  // happen): read it and build again, a few times at most.
  for (let tries = 0; built.missing && tries < 5; tries++) {
    const e = keep.find((x) => x.key === built.missing);
    if (!(await fill(e))) keep.splice(keep.indexOf(e), 1);
    built = buildSnapshotDay({ kind, date, entries: keep, index, prior, nowIso, builtAtIso, keepUnseen });
  }
  if (built.missing) throw new Error("snapshot could not be assembled");
  const { day, index: nextIndex } = built;
  const strip = (x) => (x ? { ...x, updatedAtIso: null, builtAtIso: null } : null);
  const same = prior && JSON.stringify(strip(prior)) === JSON.stringify(strip(day));
  let bytes = null;
  if (same) log?.(`archive ${kind} ${date}: unchanged (${day.count} saved, ${day.sameCount} same as an earlier day)`);
  else {
    try { bytes = await writeArchive(store, key, day); }
    catch (err) { if (err?.code === "ARCHIVE_CLEARED") return { kind, date, state: "cleared", count: day.count }; throw err; }
    log?.(`archive ${kind} ${date}: ${day.count} files saved, ${day.sameCount} same as an earlier day, ${day.removed.length} gone (${(bytes / 1048576).toFixed(2)} MB gz)`);
  }
  await store.rawPut(SITE_INDEX_KEY(kind), Buffer.from(JSON.stringify(nextIndex)));
  return { kind, date, state: same ? "unchanged" : "written", count: day.count, bytes, tracked: day.tracked, same: day.sameCount };
}

// The site and stocks kinds from the local data/ the build just wrote plus
// the private records. dropChains: this build's chains went to `chainsIn`
// (the `chains` kind at the close, `chains-intraday` during the session).
export async function archiveSiteAndStocks(store, log, { dataDir, nowIso, builtAtIso, dropChains = false, chainsIn = "chains" }) {
  const date = etDateOf(builtAtIso || nowIso);
  if (!date) return [];
  const site = [], stocks = [], local = new Set();
  for (const key of await listDataFiles(dataDir)) {
    const c = classifySiteKey(key);
    if (!c.kind) continue;
    let text;
    try { text = await readFile(join(dataDir, key), "utf8"); } catch { continue; }
    local.add(key);
    if (c.kind === "stocks") text = stockText(key, text, { dropChains, chainsIn });
    (c.kind === "stocks" ? stocks : site).push({ key, text, sha: textSha(text), size: Buffer.byteLength(text), up: null });
  }
  // A build does not have every published file on disk (another job owns it,
  // or it is not hydrated, like the call transcripts), so the publication
  // decides which files exist; the local copy wins where there is one. The
  // manifest's sha256 (of the same bytes) says when a file is unchanged, so
  // only a changed one is read.
  let pubOk = false;
  try {
    const pub = typeof store.getPublication === "function" ? await store.getPublication({ fresh: true }) : null;
    const objects = pub?.manifest?.objects;
    if (objects && typeof objects === "object") {
      pubOk = true;
      for (const [key, rec] of Object.entries(objects)) {
        if (local.has(key)) continue;
        const c = classifySiteKey(key);
        if (!c.kind) continue;
        const sha = typeof rec?.sha256 === "string" ? rec.sha256.slice(0, 16) : `unknown:${rec?.path}:${rec?.size}`;
        (c.kind === "stocks" ? stocks : site).push({ key, sha, size: Number(rec?.size) || 0, up: rec?.uploadedAt || null });
      }
    }
  } catch (err) {
    log?.(`archive site: publication not read (${String(err?.message || err).split("\n")[0]}); files not on disk kept as before`);
  }
  // Private records: known unchanged by size and upload time, read otherwise.
  let rawOk = true;
  const siteIndex = rollIndex(await readJsonRaw(store, SITE_INDEX_KEY("site")), date);
  try {
    let big = 0;
    for (const o of await store.rawList("_stonks/")) {
      // The old Sports prefix is a frozen recovery source, never a Stocks input.
      if (o.key.startsWith("_stonks/sports/")) continue;
      const c = classifyRawKey(o.key, o.size);
      if (!c.kind) { if (c.why === "over the per-record size limit") big++; continue; }
      const held = siteIndex.today[o.key] || siteIndex.before[o.key];
      const up = o.uploadedAt || null;
      if (held?.sha && up && held.up === up && Number(held.size) === Number(o.size)) { site.push({ key: o.key, sha: held.sha, size: Number(o.size), up }); continue; }
      let text;
      try { text = rawBodyText(await store.rawGet(o.key)); } catch { continue; }
      if (text == null) continue;
      // `size` is the stored object's size, so the next build can tell it is unchanged.
      site.push({ key: o.key, text, sha: textSha(text), size: Number(o.size) || Buffer.byteLength(text), up });
    }
    if (big) log?.(`archive site: ${big} private records over ${RAW_MAX_BYTES / 1048576} MB left out (the weekly Mac copy keeps each, byte for byte)`);
  } catch (err) {
    rawOk = false;
    log?.(`archive site: private records not listed (${String(err?.message || err).split("\n")[0]}); kept as before`);
  }
  const read = async (key) => {
    try { return key.startsWith("_stonks/") ? rawBodyText(await store.rawGet(key)) : (await store.get(key))?.toString("utf8") ?? null; } catch { return null; }
  };
  const readStock = async (key) => { const t = await read(key); return t == null ? null : stockText(key, t, { dropChains }); };
  // Not looked at this build (its listing failed) = not marked removed.
  const unseen = (k) => (k.startsWith("_stonks/") ? !rawOk : !pubOk);
  const out = [];
  out.push(await storeSnapshot(store, log, { kind: "site", date, entries: site, nowIso, builtAtIso, read, keepUnseen: unseen }));
  out.push(await storeSnapshot(store, log, { kind: "stocks", date, entries: stocks, nowIso, builtAtIso, read: readStock, keepUnseen: unseen }));
  return out;
}

// The decision files at this build, appended to the day's runs.
export async function archiveRuns(store, log, { dataDir, nowIso, builtAtIso }) {
  const at = builtAtIso || nowIso;
  const date = etDateOf(at);
  if (!date) return [];
  const entries = [];
  for (const key of RUN_KEYS) {
    let text;
    try { text = await readFile(join(dataDir, key), "utf8"); } catch { continue; }
    entries.push({ key, text, sha: textSha(text) });
  }
  if (!entries.length) return [];
  const key = archiveKey("runs", date);
  const prior = await readArchive(store, key);
  const next = mergeRunsDay(prior, { at, entries }, { date, nowIso });
  const strip = (x) => (x ? { ...x, updatedAtIso: null } : null);
  if (prior && JSON.stringify(strip(prior)) === JSON.stringify(strip(next))) { log?.(`archive runs ${date}: unchanged (${next.count} builds)`); return [{ kind: "runs", date, state: "unchanged", count: next.count }]; }
  let bytes;
  try { bytes = await writeArchive(store, key, next); }
  catch (err) { if (err?.code === "ARCHIVE_CLEARED") return [{ kind: "runs", date, state: "cleared", count: next.count }]; throw err; }
  const r = next.runs.find((x) => x.at === at);
  log?.(`archive runs ${date}: build ${next.count} of the day, ${Object.keys(r.files).length} files new, ${Object.keys(r.same).length} same as an earlier build (${(bytes / 1048576).toFixed(2)} MB gz)`);
  return [{ kind: "runs", date, state: "written", count: next.count, bytes }];
}
