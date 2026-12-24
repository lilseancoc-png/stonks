// The dated data archive (2026-12-04, owner request: "store any and all
// useful data ... easy to go over, efficient, no errors in the numbers").
//
// What the site already collects but kept only for a while (unusual-options
// flags for 7 days, grades as one row a day, each stock's news read only as
// its newest copy, option chains only as today's) is copied once a run into
// dated objects under `_stonks/archive/v1/<kind>/<YYYY>/<YYYY-MM-DD>.json.gz`
// in the private R2 store. Like the Webull data and Sports records, the
// `_stonks/` prefix is outside the published data generations: the public
// /data reader cannot serve it, sync-data never pushes or deletes it, the
// generation GC never touches it and the MCP refuses it.
//
// Every object is one ET trading day of one kind, gzipped JSON with a fixed
// header ({ v, kind, date, updatedAtIso, count, ... }), so a person can open
// any day on its own and the Mac copy (scripts/archive-export.mjs) can turn
// each kind into CSV without knowing the site's code. Runs on the same day
// merge into the day's object (newer copy of the same row wins), so a rerun
// never duplicates a row and never loses one.
//
// Kinds:
//   flow            every unusual-options flag (the 7-day log, kept for good)
//   grades          every build's grade for every name (not one a day)
//   news            every distinct AI news read with its headlines, per name
//   chains          the post-close option chains of every name (16:10 ET)
//   chains-intraday the option chains of every name at each build during the
//                   session (10:00, 11:00, 13:30, 15:30 ET), one run a build
//                   (since 2026-12-07, owner: keep every build's chains)
//   unified-signal  each decision run's Unified Signal rows, slim
//   backups         one bundle a day of the records that exist only once
//                   (request-time Owner files, Sports journal and records,
//                   the accumulating track records); kept in R2 until the
//                   Mac copy has it, each month's last day always (the
//                   age-only 30-day prune is off since 2026-12-05)
//   site            every other page's data file at the day's last build,
//                   stored only on a day it changed (lib/data-archive-site.mjs)
//   stocks          every stock's own files, the same way
//   runs            the decision files (Top Picks, engines, desks) at each build
//
// Once the Mac copy has a day, the Owner's receipt lets the store clear it a
// week later (lib/data-archive-receipt.mjs), so the store stays small.
//
// Pure helpers are exported for tests; the store calls are in the bottom half
// and never throw past `runArchive` (a failed archive must not fail a build).
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { etClock, sessionForDate } from "./us-equity-calendar.mjs";

export const ARCHIVE_PREFIX = "_stonks/archive/v1/";
export const ARCHIVE_VERSION = 1;
export const ARCHIVE_KINDS = Object.freeze(["flow", "grades", "news", "chains", "chains-intraday", "unified-signal", "backups", "site", "stocks", "runs"]);
export const ARCHIVE_LABELS = Object.freeze({
  flow: "Unusual options flags",
  grades: "Grades, every build",
  news: "News reads and headlines",
  chains: "Option chains at the close",
  "chains-intraday": "Option chains during the day, every build",
  "unified-signal": "Unified Signal decisions",
  backups: "Daily backups of one-copy records",
  site: "Every page's data, end of day",
  stocks: "Every stock's data, end of day",
  runs: "Decisions at each build",
});
// What a kind is expected to have: one object every trading day ("trading"),
// or only on days something happened ("event").
export const ARCHIVE_CADENCE = Object.freeze({ flow: "trading", grades: "trading", news: "trading", chains: "trading", "chains-intraday": "trading", "unified-signal": "trading", backups: "daily", site: "trading", stocks: "trading", runs: "trading" });
export const BACKUP_KEEP_DAYS = 30;
const MAX_OBJECT_BYTES = 48 * 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const archiveOn = (env = process.env) => !["0", "off", "false", "no"].includes(String(env?.DATA_ARCHIVE ?? "").trim().toLowerCase());

export function archiveKey(kind, date) {
  if (!ARCHIVE_KINDS.includes(kind) || !DATE.test(String(date || ""))) throw new Error("invalid archive key part");
  return `${ARCHIVE_PREFIX}${kind}/${date.slice(0, 4)}/${date}.json.gz`;
}
export function parseArchiveKey(key) {
  const m = /^_stonks\/archive\/v1\/([a-z-]+)\/(\d{4})\/(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(String(key || ""));
  if (!m || !ARCHIVE_KINDS.includes(m[1]) || m[3].slice(0, 4) !== m[2]) return null;
  return { kind: m[1], date: m[3] };
}
export const isArchiveKey = (key) => typeof key === "string" && key.startsWith(ARCHIVE_PREFIX) && !key.includes("..");

export function packArchive(value) {
  const body = gzipSync(Buffer.from(JSON.stringify(value), "utf8"), { level: 9 });
  if (body.length > MAX_OBJECT_BYTES) throw Object.assign(new Error("archive object exceeds its size ceiling"), { code: "RESOURCE_LIMIT" });
  return body;
}
export function unpackArchive(buf) {
  if (buf == null) return null;
  const b = Buffer.from(buf);
  const text = b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b, { maxOutputLength: 256 * 1024 * 1024 }).toString("utf8") : b.toString("utf8");
  return JSON.parse(text);
}

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r = (v, d = 4) => { const n = num(v); if (n == null) return null; const f = 10 ** d; return Math.round(n * f) / f; };
const etDateOf = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms).date : null; };
const sha = (v) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// ---- Flow: the unusual-options flag log -------------------------------------
// The scan keeps 7 days in unusual-log.json and later stamps next-morning open
// interest onto earlier prints, so every day still in the log is merged again:
// the newer copy of a print (same scan time, contract and side) wins.
export const flowRowKey = (e) => [e.scannedAt, e.symbol, e.side, e.strike, e.expSec].join("|");
export function flowDays(log) {
  const out = new Map();
  for (const e of Array.isArray(log?.entries) ? log.entries : []) {
    const d = etDateOf(e?.scannedAt);
    if (!d || !e.symbol) continue;
    if (!out.has(d)) out.set(d, []);
    out.get(d).push(e);
  }
  return out;
}
export function mergeFlowDay(prior, entries, { date, nowIso, flowDirectionVersion = null }) {
  const by = new Map();
  for (const e of Array.isArray(prior?.entries) ? prior.entries : []) by.set(flowRowKey(e), e);
  for (const e of entries) {
    // A read of the hour's trades, once kept, stays on the row.
    const k = flowRowKey(e), was = by.get(k);
    by.set(k, was?.trades && !e.trades ? { ...e, trades: was.trades } : e);
  }
  const rows = [...by.values()].sort((a, b) => String(a.scannedAt).localeCompare(String(b.scannedAt)) || String(a.symbol).localeCompare(String(b.symbol)));
  return { v: ARCHIVE_VERSION, kind: "flow", date, updatedAtIso: nowIso, flowDirectionVersion: flowDirectionVersion ?? prior?.flowDirectionVersion ?? null, count: rows.length, entries: rows };
}

// ---- Grades: every build ------------------------------------------------------
// One compact row per name per build: total, side, conviction, the five pillar
// scores, spot, RSI, IV percentile and news sentiment. `columns` names the
// array positions so the file reads without the site's code.
export const GRADE_COLUMNS = Object.freeze(["symbol", "total", "side", "conviction", "fundamentals", "technicals", "mechanicals", "narrative", "ivCost", "timing", "spot", "rsi", "ivPctile", "sentiment", "sector"]);
export function gradeRun(gradesPayload) {
  const at = gradesPayload?.builtAtIso;
  const g = gradesPayload?.grades;
  if (!at || !g || typeof g !== "object") return null;
  const pill = (row, k) => r(row?.pillars?.[k]?.score, 3);
  const rows = Object.values(g).filter((row) => row && row.symbol).map((row) => [
    row.symbol, r(row.total, 3), row.side || null, r(row.conviction, 3),
    pill(row, "fundamentals"), pill(row, "technicals"), pill(row, "mechanicals"), pill(row, "narrative"), pill(row, "ivCost"), pill(row, "timing"),
    r(row.spot, 4), r(row.rsi, 2), r(row.ivPctile, 2), typeof row.sentiment === "string" ? row.sentiment : row.sentiment?.label || null, row.sector || null,
  ]).sort((a, b) => a[0].localeCompare(b[0]));
  return { at, gradeModelVersion: gradesPayload.gradeModelVersion || null, minConviction: num(gradesPayload.minConviction), regimeBand: gradesPayload.regimeBand || null, rows };
}
export function mergeGradesDay(prior, run, { date, nowIso }) {
  const runs = (Array.isArray(prior?.runs) ? prior.runs : []).filter((x) => x?.at !== run.at);
  runs.push(run);
  runs.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { v: ARCHIVE_VERSION, kind: "grades", date, updatedAtIso: nowIso, columns: [...GRADE_COLUMNS], count: runs.length, runs };
}

// ---- News: every distinct read ----------------------------------------------
// A per-stock read is the AI paragraph, its sentiment and the headlines it
// read. Reads reused from the cache carry the same builtAt, so they are kept
// once; a new read (new headlines) adds a row.
export function newsReadOf(sym, news) {
  if (!news || typeof news !== "object" || !news.builtAt) return null;
  const headlines = (Array.isArray(news.headlines) ? news.headlines : []).slice(0, 20).map((h) => ({
    title: h?.title || null, publisher: h?.publisher || null, publishedAt: h?.publishedAt || null, link: h?.link || null, kind: h?.contentKind || null,
  })).filter((h) => h.title);
  return { symbol: sym, at: news.builtAt, sentiment: news.sentiment || null, paragraph: typeof news.paragraph === "string" ? news.paragraph : null, stale: !!news.stale, fallback: !!news.fallback, headlines };
}
export const newsRowKey = (x) => `${x.symbol}|${x.at}|${sha(x.headlines.map((h) => h.title))}`;
export function mergeNewsDay(prior, reads, { date, nowIso }) {
  const by = new Map();
  for (const x of Array.isArray(prior?.reads) ? prior.reads : []) by.set(newsRowKey(x), x);
  for (const x of reads) if (x) by.set(newsRowKey(x), x);
  const rows = [...by.values()].sort((a, b) => a.symbol.localeCompare(b.symbol) || String(a.at).localeCompare(String(b.at)));
  return { v: ARCHIVE_VERSION, kind: "news", date, updatedAtIso: nowIso, count: rows.length, symbols: new Set(rows.map((x) => x.symbol)).size, reads: rows };
}

// ---- Chains: the close -------------------------------------------------------
// The compact per-ticker chain the site already writes (expirations as epoch
// seconds; each contract { s strike, b bid, a ask, l last, iv, oi, v volume }).
export const CHAIN_FIELDS = Object.freeze({ s: "strike", b: "bid", a: "ask", l: "last", iv: "impliedVolatility", oi: "openInterest", v: "volume" });
export function chainSnapshot(sym, data) {
  if (!data || !data.chains || typeof data.chains !== "object") return null;
  const chains = {};
  let contracts = 0;
  for (const [exp, ch] of Object.entries(data.chains)) {
    const c = Array.isArray(ch?.c) ? ch.c : [], p = Array.isArray(ch?.p) ? ch.p : [];
    if (!c.length && !p.length) continue;
    chains[exp] = { c, p };
    contracts += c.length + p.length;
  }
  if (!contracts) return null;
  return { symbol: sym, spot: num(data.spot), quoteAsOf: data.quoteAsOf || null, expirations: Object.keys(chains).map(Number).sort((a, b) => a - b), contracts, chains };
}
export function chainsDay(snapshots, { date, at, nowIso }) {
  const symbols = {};
  let contracts = 0;
  for (const s of snapshots) if (s) { symbols[s.symbol] = s; contracts += s.contracts; }
  return { v: ARCHIVE_VERSION, kind: "chains", date, at, updatedAtIso: nowIso, fields: { ...CHAIN_FIELDS }, count: Object.keys(symbols).length, contracts, symbols };
}
// The builds of one day during the session (chains-intraday): one run per
// build, merged by its time, so a rerun of a build replaces only its own run.
export function intradayRun(snapshots, { at }) {
  const symbols = {};
  let contracts = 0;
  for (const s of snapshots) if (s) { symbols[s.symbol] = s; contracts += s.contracts; }
  const count = Object.keys(symbols).length;
  return count ? { at, count, contracts, symbols } : null;
}
export function mergeIntradayDay(prior, run, { date, nowIso }) {
  const runs = (Array.isArray(prior?.runs) ? prior.runs : []).filter((x) => x?.at !== run.at);
  runs.push(run);
  runs.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { v: ARCHIVE_VERSION, kind: "chains-intraday", date, updatedAtIso: nowIso, fields: { ...CHAIN_FIELDS }, count: runs.length, contracts: runs.reduce((a, x) => a + (Number(x.contracts) || 0), 0), runs };
}
// A build inside the regular session of a trading day (open to close).
export function isInSessionBuild(builtAtIso) {
  const ms = Date.parse(builtAtIso);
  if (!Number.isFinite(ms)) return false;
  const c = etClock(ms), s = sessionForDate(c.date);
  return !!s?.open && c.minute >= s.openMinute && c.minute < s.closeMinute;
}
// A build after the regular close of a trading day (the 16:10 ET bake).
export function isPostCloseBuild(builtAtIso) {
  const ms = Date.parse(builtAtIso);
  if (!Number.isFinite(ms)) return false;
  const c = etClock(ms), s = sessionForDate(c.date);
  return !!s?.open && c.minute >= s.closeMinute;
}

// ---- Unified Signal: slim decision rows --------------------------------------
export const SIGNAL_COLUMNS = Object.freeze(["symbol", "status", "direction", "grade", "price", "investment", "trading", "supporting", "opposing", "blocks"]);
export function signalRun(payload) {
  if (!payload?.builtAtIso || !Array.isArray(payload.decisions)) return null;
  const rows = payload.decisions.filter((d) => d?.symbol).map((d) => [
    d.symbol, d.status || null, d.direction || null, r(d.grade, 3), r(d.quote?.value, 4),
    d.perspectives?.investment?.status || null, d.perspectives?.trading?.status || null,
    Array.isArray(d.supporting) ? d.supporting.length : 0, Array.isArray(d.opposing) ? d.opposing.length : 0,
    Array.isArray(d.blocks) ? d.blocks.slice(0, 6).join(";") : "",
  ]).sort((a, b) => a[0].localeCompare(b[0]));
  return { at: payload.builtAtIso, snapshotId: payload.snapshotId || null, engineVersion: payload.engineVersion || null, rows };
}
export function mergeSignalDay(prior, run, { date, nowIso }) {
  const runs = (Array.isArray(prior?.runs) ? prior.runs : []).filter((x) => x?.at !== run.at);
  runs.push(run);
  runs.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { v: ARCHIVE_VERSION, kind: "unified-signal", date, updatedAtIso: nowIso, columns: [...SIGNAL_COLUMNS], count: runs.length, runs };
}

// ---- Backups -------------------------------------------------------------------
// Local data files that accumulate across builds and cannot be rebuilt from
// a source (track records, logs, histories). Everything else is either
// rebuilt each build or already archived above.
export const BACKUP_LOCAL_PATTERN = /^(?!day-trad)[a-z0-9-]+(-log|-history|-accuracy|-record|-ledger|-journal|-paper|-daily|-state|-scoreboard|-decisions)\.json$/;
export const BACKUP_LOCAL_EXTRA = Object.freeze(["engines-record.json", "engines-state.json", "engines-history.json", "earnings-history.json", "stock-picks.json", "picks-changes.json", "picks-roster.json", "event-desk.json", "news-events.json", "news-storylines.json", "news-story-memory.json", "company-credit.json", "evidence-board.json", "grade-research.json", "forward-calls.json"]);
export const isBackupLocalKey = (name) => BACKUP_LOCAL_PATTERN.test(name) || BACKUP_LOCAL_EXTRA.includes(name);
// Raw `_stonks/` records with one copy (request-time Owner files are read by
// their logical key; these by their raw key).
export const BACKUP_RAW_KEYS = Object.freeze([
  "_stonks/sports/v1/journal/entries.json",
  "_stonks/sports/v1/journal/archive.json",
  "_stonks/sports/v1/markets/observations-archive.json",
  "_stonks/sports/v1/markets/observations.json",
  "_stonks/sports/v1/markets/payout-log.json",
  "_stonks/owner-trades/v1/record.json",
  "_stonks/owner-trades/v1/notes.json",
  "_stonks/journal/v1/entries.json",
  "_stonks/contact/v1/messages.json",
]);
export const BACKUP_RAW_PREFIXES = Object.freeze(["_stonks/sports/v1/nba/payouts/"]);
// Sports per-season records of the seasons in play: prop records and the
// team-model win-by records (frozen forecasts graded after the game).
export const BACKUP_RAW_PATTERN = /^_stonks\/sports\/v1\/[a-z]+\/(prop-record|win-by-record)\/\d{4}\.json$/;

// Which backups to keep in R2: the newest BACKUP_KEEP_DAYS days plus the last
// backup of every month. Returns the dates to delete.
export function backupsToPrune(dates, today, keepDays = BACKUP_KEEP_DAYS) {
  const sorted = [...new Set(dates.filter((d) => DATE.test(d)))].sort();
  const cutoff = new Date(Date.parse(today + "T12:00:00Z") - keepDays * 86400000).toISOString().slice(0, 10);
  const lastOfMonth = new Map();
  for (const d of sorted) lastOfMonth.set(d.slice(0, 7), d);
  const keep = new Set(lastOfMonth.values());
  return sorted.filter((d) => d < cutoff && !keep.has(d));
}

// ---- Status: what the archive holds ---------------------------------------------
// From a raw listing of the archive prefix. Missing trading days are counted
// between each kind's first and last day (a kind written only after the close
// is not "missing" today before the close).
export function tradingDaysBetween(first, last) {
  const out = [];
  if (!DATE.test(first || "") || !DATE.test(last || "") || first > last) return out;
  const d = new Date(first + "T12:00:00Z");
  for (let i = 0; i < 4000; i++) {
    const key = d.toISOString().slice(0, 10);
    if (key > last) break;
    const s = sessionForDate(key);
    if (s?.open) out.push(key);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
// `pruned` (lib/data-archive-receipt.mjs readPruned) names the days already
// cleared from the store because the Mac holds them: they count as kept, on
// the Mac, never as missing.
export const ARCHIVE_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
export function archiveStatus(listing, { nowIso, startedFrom = null, pruned = null, clear = null } = {}) {
  const kinds = {};
  for (const k of ARCHIVE_KINDS) kinds[k] = { kind: k, label: ARCHIVE_LABELS[k], cadence: ARCHIVE_CADENCE[k], objects: 0, bytes: 0, first: null, last: null, lastWriteIso: null, dates: [], onMac: [], onMacBytes: 0 };
  const see = (k, d) => { if (!k.first || d < k.first) k.first = d; if (!k.last || d > k.last) k.last = d; };
  for (const o of Array.isArray(listing) ? listing : []) {
    const p = parseArchiveKey(o?.key);
    if (!p) continue;
    const k = kinds[p.kind];
    k.objects += 1;
    k.bytes += Number(o.size) || 0;
    k.dates.push(p.date);
    see(k, p.date);
    const at = o.uploadedAt || o.lastModified || null;
    if (at && (!k.lastWriteIso || String(at) > k.lastWriteIso)) k.lastWriteIso = String(at);
  }
  for (const [kind, days] of Object.entries(pruned?.days || {})) {
    const k = kinds[kind];
    if (!k) continue;
    for (const [d, info] of Object.entries(days || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || k.dates.includes(d)) continue;
      k.onMac.push(d); k.onMacBytes += Number(info?.bytes) || 0; see(k, d);
    }
  }
  const rows = ARCHIVE_KINDS.map((kind) => {
    const k = kinds[kind];
    const have = new Set([...k.dates, ...k.onMac]);
    let missing = [];
    if (k.first && k.cadence === "trading") missing = tradingDaysBetween(k.first, k.last).filter((d) => !have.has(d));
    const { dates, onMac, ...rest } = k;
    return { ...rest, days: have.size, inStore: new Set(dates).size, onMacOnly: onMac.length, missing: missing.length, missingDates: missing.slice(-20), recent: [...have].sort().slice(-30), recentOnMac: onMac.sort().slice(-30) };
  });
  const bytes = rows.reduce((a, x) => a + x.bytes, 0);
  return {
    v: ARCHIVE_VERSION,
    updatedAtIso: nowIso,
    prefix: ARCHIVE_PREFIX,
    startedFrom,
    totals: { objects: rows.reduce((a, x) => a + x.objects, 0), bytes, missing: rows.reduce((a, x) => a + x.missing, 0), onMacOnly: rows.reduce((a, x) => a + x.onMacOnly, 0), onMacBytes: rows.reduce((a, x) => a + x.onMacBytes, 0) },
    budget: { bytes: ARCHIVE_BUDGET_BYTES, usedPct: Math.round((bytes / ARCHIVE_BUDGET_BYTES) * 1000) / 10, over: bytes > ARCHIVE_BUDGET_BYTES },
    clear: clear || pruned?.last || null,
    kinds: rows,
    note: "Dated copies in the private store. Each object is one ET day of one kind, gzipped JSON. Your Mac copies everything weekly (scripts/archive-export.mjs); paste its receipt on this page and the store clears what the Mac has once it is a week old.",
  };
}

// ---- Store side ------------------------------------------------------------------
export async function readArchive(store, key) {
  try { return unpackArchive(await store.rawGet(key)); } catch { return null; }
}
export async function writeArchive(store, key, value) {
  const body = packArchive(value);
  await store.rawPut(key, body);
  return body.length;
}
// Write only when the content changed (an hourly rerun of an unchanged day
// costs a read, not a write).
async function upsertDay(store, kind, date, build, log) {
  const key = archiveKey(kind, date);
  const prior = await readArchive(store, key);
  const next = build(prior);
  if (!next) return null;
  const strip = (x) => (x ? { ...x, updatedAtIso: null } : null);
  if (prior && sha(strip(prior)) === sha(strip(next))) { log?.(`archive ${kind} ${date}: unchanged (${next.count ?? 0})`); return { kind, date, state: "unchanged", count: next.count ?? 0 }; }
  let bytes;
  try { bytes = await writeArchive(store, key, next); }
  catch (err) { if (err?.code === "ARCHIVE_CLEARED") return { kind, date, state: "cleared", count: next.count ?? 0 }; throw err; }
  log?.(`archive ${kind} ${date}: wrote ${next.count ?? 0} (${(bytes / 1024).toFixed(1)} KB gz)`);
  return { kind, date, state: "written", count: next.count ?? 0, bytes };
}

// flowTape (flow-tape.json, build 53): each flag's own read of its hour's
// trades, { net, single, n }, rides the row as `trades`; the scan drops it from
// its file once the flag leaves the 7-day log.
export async function archiveFlow(store, log, { nowIso, flowLog, flowTape = null }) {
  const out = [];
  const withRead = (e) => { const t = flowTape?.reads?.[flowRowKey(e)]; return t ? { ...e, trades: { net: t.net, single: t.single, n: t.n } } : e; };
  for (const [date, rows] of flowDays(flowLog)) {
    const entries = rows.map(withRead);
    out.push(await upsertDay(store, "flow", date, (prior) => mergeFlowDay(prior, entries, { date, nowIso, flowDirectionVersion: flowLog?.flowDirectionVersion ?? null }), log));
  }
  return out.filter(Boolean);
}
export async function archiveGrades(store, log, { nowIso, grades }) {
  const run = gradeRun(grades);
  if (!run) return [];
  const date = etDateOf(run.at);
  return [await upsertDay(store, "grades", date, (prior) => mergeGradesDay(prior, run, { date, nowIso }), log)].filter(Boolean);
}
export async function archiveNews(store, log, { nowIso, builtAtIso, perTicker }) {
  const reads = Object.entries(perTicker || {}).map(([sym, data]) => newsReadOf(sym, data?.news)).filter(Boolean);
  if (!reads.length) return [];
  const date = etDateOf(builtAtIso);
  return [await upsertDay(store, "news", date, (prior) => mergeNewsDay(prior, reads, { date, nowIso }), log)].filter(Boolean);
}
// The close goes to `chains` (one copy a day, the 16:10 ET build); every build
// during the session adds its own run to `chains-intraday`. Pre-open builds
// carry the prior close and are skipped.
export async function archiveChains(store, log, { nowIso, builtAtIso, perTicker }) {
  const close = isPostCloseBuild(builtAtIso);
  if (!close && !isInSessionBuild(builtAtIso)) return [];
  const snaps = Object.entries(perTicker || {}).map(([sym, data]) => (data?.staleCopy ? null : chainSnapshot(sym, data))).filter(Boolean);
  if (!snaps.length) return [];
  const date = etDateOf(builtAtIso);
  if (close) return [await upsertDay(store, "chains", date, () => chainsDay(snaps, { date, at: builtAtIso, nowIso }), log)].filter(Boolean);
  const run = intradayRun(snaps, { at: builtAtIso });
  if (!run) return [];
  return [await upsertDay(store, "chains-intraday", date, (prior) => mergeIntradayDay(prior, run, { date, nowIso }), log)].filter(Boolean);
}
export async function archiveSignal(store, log, { nowIso, unified }) {
  const run = signalRun(unified);
  if (!run) return [];
  const date = etDateOf(run.at);
  return [await upsertDay(store, "unified-signal", date, (prior) => mergeSignalDay(prior, run, { date, nowIso }), log)].filter(Boolean);
}

// One backup bundle a day: { files: { name: <parsed JSON> } }. Written once per
// ET day (a later run the same day replaces it, so the day's last state wins).
export async function archiveBackups(store, log, { nowIso, localFiles = {}, rawKeys = [], prune = true }) {
  const date = etDateOf(nowIso);
  const files = {};
  const sizes = {};
  for (const [name, text] of Object.entries(localFiles)) {
    try { files[name] = JSON.parse(text); sizes[name] = text.length; } catch { /* unreadable file: left out */ }
  }
  // Request-time files (logical keys, one copy at the store root): the Owner's
  // own files and the Webull runner's logs (webull-closes / -flow / -breadth /
  // -backup), which the bake's wipe removes from data/ before this runs.
  const { REQUEST_TIME_EXCLUSIVE_KEYS } = await import("./data-ownership.mjs");
  for (const key of REQUEST_TIME_EXCLUSIVE_KEYS) {
    try { const b = await store.rawGet(key); if (b != null) { const t = Buffer.from(b).toString("utf8"); files[key] = JSON.parse(t); sizes[key] = t.length; } } catch { /* missing or unreadable */ }
  }
  for (const key of rawKeys) {
    try {
      const b = await store.rawGet(key);
      if (b == null) continue;
      const buf = Buffer.from(b);
      const t = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
      files[key] = JSON.parse(t); sizes[key] = t.length;
    } catch { /* missing or unreadable */ }
  }
  const names = Object.keys(files).sort();
  if (!names.length) return [];
  const bundle = { v: ARCHIVE_VERSION, kind: "backups", date, updatedAtIso: nowIso, count: names.length, sizes, files };
  const bytes = await writeArchive(store, archiveKey("backups", date), bundle);
  log?.(`archive backups ${date}: ${names.length} files (${(bytes / 1024 / 1024).toFixed(2)} MB gz)`);
  const out = [{ kind: "backups", date, state: "written", count: names.length, bytes }];
  if (prune) {
    try {
      const listing = await store.rawList(`${ARCHIVE_PREFIX}backups/`);
      const dates = listing.map((o) => parseArchiveKey(o.key)?.date).filter(Boolean);
      for (const d of backupsToPrune(dates, date)) { await store.rawDel(archiveKey("backups", d)); log?.(`archive backups ${d}: pruned (older than ${BACKUP_KEEP_DAYS} days, not a month end)`); }
    } catch (err) { log?.(`archive backups: prune skipped (${String(err?.message || err).split("\n")[0]})`); }
  }
  return out;
}
