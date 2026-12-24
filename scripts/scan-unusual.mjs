// Hourly unusual-options-flow scanner. Sweeps the curated ticker universe
// during US market hours and flags option contracts where a meaningful
// block of volume hit the tape inside the last hour — the kind of
// directional, single-shot activity that often signals informed flow.
//
// Criteria (all must hold):
//   1. OTM band: 5% <= |strike - spot|/spot <= 50% (directional bets, not
//      ITM hedges or far-OTM lottos). Upper bound is loose enough to keep
//      low-delta LEAPs (~0.2 delta, 25-35% OTM) in scope.
//   2. Volume > open interest (the classic baseline "unusual" signal).
//   3. Hourly delta gate, scaled by days-to-expiry: vol - prevVol must clear
//      the stock's own bar (lib/flow-scan-rules.mjs, FLOW_STOCK_BARS): 1% of
//      its median full-day option volume inside 14 days to expiry, 0.5%
//      past, capped at the old flat 4,000 / 2,000 and floored at 500 / 250;
//      the flat bar until a stock has 5 complete sessions on file.
//   4. A baseline exists for that contract: the last same-day in-session
//      snapshot, or, on the first in-session scan of the day
//      (FLOW_OPEN_WINDOW), zero for a contract that has traded today, so
//      9:30-10:00 ET is measured ("since the open").
//
// Each hit is tagged with a "tape" string (ask/abv/mid/blw/bid) derived
// from where the last print sat relative to bid/ask, as a read-the-tape
// hint for execution context. Informational only.
//
// Writes data/unusual.json (today's accumulated flagged contracts — each
// scan merges its new hits into the prior file when both fall on the same
// ET calendar day, so a contract flagged at 10am stays visible at 2pm
// even if it didn't re-flag; the file resets on the next market day) and
// data/unusual-history.json (rolling window of recent snapshots — stores
// per-contract volume for every in-band candidate, not just flagged hits,
// so the next scan can compute deltas for contracts that weren't flagged
// last hour, plus `dailyVol`: each stock's session option volume per day,
// the last 20 days, which sets its bar).
// Invoked by .github/workflows/unusual-flow.yml at the top of every hour
// 14:00-21:00 UTC Mon-Fri.
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { isStaleTickerCopy } from "../lib/stale-ticker-copy.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YahooFinance from "yahoo-finance2";
import { yahooClientWithBreaker } from "../lib/yahoo-session.mjs";
import { TICKERS, loadAiUsageState, writeAiUsageState } from "./build.mjs";
import { computeGexSummary } from "../lib/gex.mjs";
import { pickScanExpirations } from "../lib/scan-expirations.mjs";
import { greeks as bsGreeks, bsPrice, yearsToExpiry } from "../lib/greeks.mjs";
import { buildFlowExplanation } from "../lib/flow-explanation.mjs";
import { FLOW_TAPE_KEY, TAPE_MAX_CALLS, tapeBudgetMs, tapeCounts, updateFlowTape } from "../lib/flow-tape.mjs";
import { alpacaOn, createAlpacaClient } from "../lib/alpaca/client.mjs";
import { tapeTag, stalePrint, contractDelta, lastTradeMs as flowLastTradeMs, joinNextDayOi, FLOW_DIRECTION_VERSION } from "../lib/flow-direction.mjs";
import {
  flowScanSwitches,
  tradedThisSession,
  recordDailyVolume,
  stockVolumeBaseline,
  flowVolumeBars,
  barForDte,
  OPEN_WINDOW_MAX_MIN,
} from "../lib/flow-scan-rules.mjs";
import { OWNER_SETTINGS_KEY, applyOwnerSettingsToEnv } from "../lib/owner-settings.mjs";
import {
  evaluateTicker as evaluateVolumeFlag,
  etDateKey as volEtDateKey,
  etMinutesSinceOpen,
  bucketForMinute,
  cumFracExpected as volCumFracExpected,
  sessionCloseMinForDate as volSessionCloseMin,
  BUCKETS as VOLUME_BUCKETS,
  SESSION_OPEN_MIN,
  SESSION_CLOSE_MIN,
  VOLUME_CURVE_VERSION,
  CURVE_KEEP_DAYS,
  volumeSwitches,
  learnCurveDay,
  curveFromDays,
  closeRereadOn,
  closeRereadWaitMs,
  applyCloseReread,
} from "../lib/volume-flags.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DATA_DIR = resolve(ROOT, "data");

// Strike scan band is wider than the OTM-flag band so we still see a few
// ITM strikes for context, but only OTM 5–50% can actually flag.
const STRIKE_BAND = 0.55;
// Expirations per ticker: the nearest one (it arrives with the quote), the
// next two week-end expirations and the next monthly (lib/scan-expirations.mjs).
// Until 2026-12-22 this took the first two on the list, which are thin Monday
// and Wednesday dailies on the biggest names.
const OTM_MIN = 0.05;
const OTM_MAX = 0.50;
// The volume bars live in lib/flow-scan-rules.mjs (per stock since
// 2026-11-17; the old flat 4,000 / 2,000 is the cap and the fallback).
// Minimum vol to bother persisting a contract in history. Skips dead
// contracts and keeps history file size reasonable.
const HISTORY_MIN_VOL = 50;
const POLITENESS_MS = 250;
// Rolling per-hour snapshot history used to compute hour-over-hour volume
// deltas. The only reader (buildPrevVolLookup) consumes the MOST RECENT
// same-session snapshot — older ones are never read — and each snapshot is
// ~700 KB committed hourly, so every extra slot is pure git-history bloat
// (the file had grown past 5 MB at 8 slots). 2 = latest + one spare.
const HISTORY_FILE = "unusual-history.json";
const HISTORY_MAX_SNAPSHOTS = 2;
// Long-running log of every flagged hit across hourly scans. Used to surface
// "repeat conviction" — contracts that flag in multiple scans across days,
// which is a much stronger informed-flow signal than a one-off block. Pruned
// to a 7-day calendar window (covers ~5 trading days plus a weekend).
const LOG_FILE = "unusual-log.json";
const LOG_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
// Flag the "🔥 ×N" repeat badge on the UI when a contract has been flagged
// at least this many times in the window.
const REPEAT_MIN = 2;
// Intraday price path stamped onto each flagged contract in unusual.json so the
// card UI can draw a tiny price sparkline across the session's hourly scans.
// Points are {m: ET-minutes-since-open, p: last}; the scan runs ~8x/session, so
// this cap (with headroom for manual reruns) keeps each per-contract series tiny.
const PRICEHX_MAX_POINTS = 12;
// Current-metrics explanation snapshot. This used to call Gemini and cache by
// contract identity, which could quote old volume/tape/premium after a re-flag.
// The explanation is entirely mechanical, so deterministic prose is both
// fresher and free. The sidecar remains for operator inspection/compatibility.
const FLOW_EXPLANATIONS_FILE = "flow-explanations.json";
// Yahoo intermittently 401s GitHub Actions runners ("Host not in allowlist")
// or rate-limits after a burst — match build.mjs's retry pattern.
const FETCH_RETRIES = 3;
const FETCH_BACKOFF_MS = [1000, 3000, 8000];
const EXCLUDE_FROM_SCAN = new Set([]);

// Intraday volume + S/R break tracker — piggy-backs on the same options()
// fetch we already do per ticker (the response includes the underlying
// quote, which has regularMarketVolume / regularMarketPreviousClose).
// volume-flags.json is today's flagged tickers (merged across same-session
// scans, like unusual.json). volume-history.json is per-ticker cumulative
// volume snapshots used by the next scan to compute hour-over-hour deltas.
const VOLUME_FLAGS_FILE = "volume-flags.json";
const VOLUME_HISTORY_FILE = "volume-history.json";
const VOLUME_HISTORY_MAX_SNAPSHOTS = 10;
const MARKET_STRUCTURE_FILE = "market-structure.json";

const yahooRaw = new YahooFinance({
  suppressNotices: ["yahooSurvey"],
  validation: { logErrors: false },
  fetchOptions: {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    },
  },
});
// Lockout breaker (lib/yahoo-session.mjs): a failed crumb request no longer
// fails every later call in this run; after repeated crumb/429 errors it
// pauses, starts a fresh session and probes once.
const { client: yahooFinance } = yahooClientWithBreaker(yahooRaw, { label: "Yahoo" });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Per-call wall clock so a hung Yahoo connection can't stall the entire
// hourly scan — without this, one stuck ticker would tie up a worker
// past the next hourly trigger. 12s is the inner budget; the retry
// loop below gets up to FETCH_RETRIES attempts at that limit each.
const YAHOO_CALL_TIMEOUT_MS = 12000;
function withYahooTimeout(promise, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`yahoo ${label} timed out after ${YAHOO_CALL_TIMEOUT_MS}ms`)),
      YAHOO_CALL_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function isTransientYahooError(err) {
  const msg = String(err?.message || err || "");
  if (/allowlist|401|403|429|5\d\d|ENOTFOUND|ECONNRESET|ETIMEDOUT|fetch failed|network|timed out/i.test(msg)) return true;
  if (/validation|schema|FailedYahooValidationError/i.test(msg)) return false;
  return true;
}

async function fetchOptionsWithRetry(symbol, opts) {
  let lastErr;
  for (let attempt = 1; attempt <= FETCH_RETRIES; attempt++) {
    try {
      const result = await withYahooTimeout(
        yahooFinance.options(symbol, opts),
        `options(${symbol})`,
      );
      if (attempt > 1) console.log(`    ↻ ${symbol} succeeded on attempt ${attempt}`);
      return result;
    } catch (err) {
      lastErr = err;
      if (attempt === FETCH_RETRIES || !isTransientYahooError(err)) break;
      const wait = FETCH_BACKOFF_MS[attempt - 1] ?? 8000;
      console.log(`    ↻ ${symbol} attempt ${attempt} failed (${err.message}) — retrying in ${wait}ms`);
      await sleep(wait);
    }
  }
  throw lastErr;
}

// Where the last print sat against the quote (ask/abv/mid/blw/bid) now comes
// from lib/flow-direction.mjs (tapeTag): compared in whole cents, so a print at
// the bid on a 1-cent-wide market is no longer tagged "ask". A last trade more
// than 15 minutes older than the feed's own clock (the scan less Yahoo's
// ~15-minute delay, capped at the close) is not tagged at all (tapeStale).

// Calendar days from the scan's ET date to the expiration date. Yahoo's
// expiration epoch is 00:00 UTC of the expiry date, i.e. the evening BEFORE
// it in New York, so subtracting the scan time from it read every contract a
// day early during market hours (a Monday expiry on Friday as 2 DTE, a
// next-day expiry as 0 DTE). QC of builds #23-#72 (2026-11-08).
function flowDte(expSec, nowMs) {
  const expDate = new Date(Number(expSec) * 1000).toISOString().slice(0, 10);
  const today = ET_DATE_FMT.format(new Date(nowMs));
  const days = Math.round((Date.parse(`${expDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
  return Number.isFinite(days) ? Math.max(0, days) : null;
}

// Compresses one in-band contract into the candidate record that's used
// both for flagging logic AND persisted to history. Returns the raw record
// (no flag decision); caller filters on whether `flagged` is true.
function buildCandidate(symbol, side, c, expSec, scannedAt, spot, prevVolLookup, nowMs, ctx = {}) {
  const vol = c.volume ?? 0;
  const oi = c.openInterest ?? 0;
  const strike = c.strike;
  if (strike == null) return null;
  const otmPct = side === "call" ? (strike - spot) / spot : (spot - strike) / spot;
  const dte = flowDte(expSec, nowMs);
  const last = c.lastPrice ?? null;
  const bid = c.bid ?? null;
  const ask = c.ask ?? null;
  const lastTradeMs = flowLastTradeMs(c.lastTradeDate);
  let prevVol = prevVolLookup
    ? (prevVolLookup.get(`${symbol}|${side}|${strike}|${expSec}`)
      ?? (prevVolLookup.covered?.has(`${symbol}|${expSec}`) ? 0 : null))
    : null;
  // First in-session scan of the day (no same-day snapshot at all): a
  // contract that has traded today counts every contract since the open.
  let sinceOpen = false;
  if (prevVol == null && !prevVolLookup && ctx.openWindow && tradedThisSession(lastTradeMs, ctx.todayKey)) {
    prevVol = 0;
    sinceOpen = true;
  }
  const havePrev = prevVol != null;
  const deltaVol = havePrev ? vol - prevVol : null;
  const deltaThreshold = barForDte(ctx.bars, dte);

  // Flag check — all four conditions must hold.
  const flagged =
    havePrev &&
    deltaVol >= deltaThreshold &&
    vol > oi &&
    otmPct >= OTM_MIN &&
    otmPct <= OTM_MAX;

  // Option premium in dollars: vol * last * 100 (each contract = 100 shares).
  const premium = (last != null && vol > 0) ? Math.round(vol * last * 100) : null;
  // Premium that hit THIS hour — the dollar value of the volume that came in
  // since the prior snapshot (deltaVol * last * 100). The whole tab is framed
  // around the hourly delta, so this is the honest "size of this hour's flow",
  // whereas `premium` above is the full-day cumulative notional. Null when we
  // have no prior snapshot or the delta is non-positive.
  const deltaPremium = (last != null && deltaVol != null && deltaVol > 0)
    ? Math.round(deltaVol * last * 100)
    : null;
  const tapeStale = stalePrint(lastTradeMs, nowMs);
  const tape = tapeStale ? null : tapeTag(bid, ask, last);
  const iv = c.impliedVolatility ?? null;
  const delta = contractDelta(side, spot, strike, expSec, iv, nowMs);

  return {
    symbol,
    side,
    strike,
    expSec,
    vol,
    oi,
    last,
    bid,
    ask,
    iv,
    delta,
    spot,
    lastTradeAt: lastTradeMs != null ? new Date(lastTradeMs).toISOString() : null,
    prevVol: havePrev ? prevVol : null,
    deltaVol,
    otmPct: Math.round(otmPct * 1000) / 1000,
    dte,
    premium,
    deltaPremium,
    tape,
    tapeStale,
    bar: deltaThreshold,
    ...(ctx.bars?.relative ? { stockBar: true } : {}),
    ...(sinceOpen ? { sinceOpen: true } : {}),
    flagged,
    scannedAt,
  };
}

// YYYY-MM-DD in America/New_York. Used to decide whether the prior
// unusual.json belongs to "today's" market session — if so, we merge its
// flagged contracts in; if not, we start fresh.
const ET_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function etDateKey(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return ET_DATE_FMT.format(d);
}

async function loadPriorUnusual() {
  try {
    const raw = await readFile(resolve(DATA_DIR, "unusual.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.tickers)) return parsed;
    return null;
  } catch {
    return null;
  }
}

async function loadMarketStructure() {
  try {
    const raw = await readFile(resolve(DATA_DIR, MARKET_STRUCTURE_FILE), "utf8");
    const parsed = JSON.parse(raw);
    return parsed?.bySymbol && typeof parsed.bySymbol === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// Merges this scan's flagged ticker rows on top of yesterday's-still-today
// ones. Keyed by contract identity (symbol|side|strike|expSec); when a
// contract appears in both, the new scan's record wins (fresher vol, last,
// bid/ask, deltaVol). Spot price is taken from the new scan when present
// since it's the live price.
function mergeTickerRows(priorTickers, newTickers) {
  const symMap = new Map();
  function ingest(t, isNew) {
    if (!t || !t.symbol) return;
    let entry = symMap.get(t.symbol);
    if (!entry) {
      entry = { symbol: t.symbol, spot: t.spot ?? null, contracts: new Map() };
      symMap.set(t.symbol, entry);
    }
    if (isNew && t.spot != null) entry.spot = t.spot;
    else if (entry.spot == null && t.spot != null) entry.spot = t.spot;
    for (const c of t.contracts || []) {
      if (c == null || c.strike == null || c.expSec == null || !c.side) continue;
      const key = `${c.side}|${c.strike}|${c.expSec}`;
      if (isNew || !entry.contracts.has(key)) {
        entry.contracts.set(key, c);
      }
    }
  }
  for (const t of priorTickers || []) ingest(t, false);
  for (const t of newTickers || []) ingest(t, true);
  const out = [];
  for (const v of symMap.values()) {
    const contracts = Array.from(v.contracts.values());
    if (!contracts.length) continue;
    contracts.sort((a, b) => (b.deltaVol ?? 0) - (a.deltaVol ?? 0));
    const topDelta = contracts.reduce((acc, c) => Math.max(acc, c.deltaVol ?? 0), 0);
    out.push({ symbol: v.symbol, spot: v.spot, topDelta, contracts });
  }
  out.sort((a, b) => b.topDelta - a.topDelta);
  return out;
}

async function loadUnusualHistory() {
  try {
    const raw = await readFile(resolve(DATA_DIR, HISTORY_FILE), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.snapshots)) return parsed;
    return { snapshots: [] };
  } catch {
    return { snapshots: [] };
  }
}

async function loadUnusualLog() {
  try {
    const raw = await readFile(resolve(DATA_DIR, LOG_FILE), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.entries)) return parsed;
    return { entries: [] };
  } catch {
    return { entries: [] };
  }
}

// Build a lookup from the persisted log: contract-key -> {count, firstSeen,
// lastSeen}. Counts how many distinct scans flagged each contract within the
// window, so the UI can render a "🔥 ×N" repeat-conviction badge inline.
// firstSeen tracks the EARLIEST sighting (for the "first flagged at …" badge);
// lastSeen tracks the most recent.
function buildRepeatLookup(log, nowMs) {
  const cutoff = nowMs - LOG_WINDOW_MS;
  const map = new Map();
  for (const e of log.entries || []) {
    const t = Date.parse(e.scannedAt || "");
    if (!Number.isFinite(t) || t < cutoff) continue;
    const key = `${e.symbol}|${e.side}|${e.strike}|${e.expSec}`;
    const prior = map.get(key);
    if (!prior) {
      map.set(key, { count: 1, firstSeen: e.scannedAt, firstSeenMs: t, lastSeen: e.scannedAt, lastSeenMs: t });
    } else {
      prior.count += 1;
      if (t > prior.lastSeenMs) { prior.lastSeen = e.scannedAt; prior.lastSeenMs = t; }
      if (t < prior.firstSeenMs) { prior.firstSeen = e.scannedAt; prior.firstSeenMs = t; }
    }
  }
  return map;
}

// Flattens the most recent SAME-SESSION snapshot's per-contract volumes into
// a lookup keyed by contract identity tuple. "Same session" = the snapshot's
// ET calendar date equals `todayKey`. Option `volume` is a daily counter that
// resets each session, so diffing against a prior-day snapshot would compute a
// meaningless cross-session delta (vol − yesterdayEOD) and can produce a false
// flag on the day's first scan. Returns null when there's no same-session
// snapshot — flagging is then correctly skipped this run (legacy snapshots
// written before etDate existed have no etDate and are treated as not-today,
// so the gate self-heals after one scan).
// Pre-open snapshots (the ~9:00 ET scan) are excluded the same way
// buildBucketStartLookup excludes them: before the bell Yahoo's option
// `volume` still carries the PRIOR session's daily total, so diffing the
// first in-session scan against it yields a large negative delta that
// suppresses flags for any contract that was also active yesterday.
function buildPrevVolLookup(history, todayKey) {
  const snaps = history?.snapshots;
  if (!Array.isArray(snaps) || !todayKey) return null;
  let last = null;
  for (let i = snaps.length - 1; i >= 0; i--) {
    const s = snaps[i];
    if (s?.etDate !== todayKey || !Array.isArray(s.contracts)) continue;
    if (s.etMin == null || s.etMin < SESSION_OPEN_MIN) continue;
    last = s;
    break;
  }
  if (!last) return null;
  const map = new Map();
  // Chains (symbol and expiration) the prior snapshot actually covered: a
  // contract ABSENT from a covered chain's rows was below the
  // HISTORY_MIN_VOL floor last hour, so its baseline is ~0 (bounded above by
  // the floor) — NOT unknown. Without this, a contract going ~0 → 10,000 in
  // one hour (the archetypal informed block) had no baseline and could never
  // flag on its burst hour. A chain the last scan did not read (its fetch
  // failed, or the scan did not pick that expiration yet) stays unknown — no
  // flag; until 2026-12-22 this was per symbol, so its whole day of volume
  // read as one hour.
  const covered = new Set();
  for (const [symbol, secs] of Object.entries(last.expiries || {})) {
    for (const sec of secs || []) covered.add(`${symbol}|${sec}`);
  }
  for (const h of last.contracts) {
    if (h.symbol == null || h.strike == null || h.expSec == null) continue;
    covered.add(`${h.symbol}|${h.expSec}`);
    map.set(`${h.symbol}|${h.side}|${h.strike}|${h.expSec}`, h.vol ?? 0);
  }
  map.covered = covered;
  return map;
}

async function scanTicker(symbol, scannedAt, prevVolLookup, nowMs, ctx = {}) {
  const first = await fetchOptionsWithRetry(symbol);
  const spot =
    first.quote?.regularMarketPrice ??
    first.quote?.postMarketPrice ??
    first.quote?.preMarketPrice ??
    null;
  if (spot == null) return null;
  const marketState = first.quote?.marketState ?? null;
  // Underlying-level data piggy-backed from the same fetch — used by the
  // intraday volume + S/R break pass downstream so we don't pay an extra
  // Yahoo round-trip per ticker.
  const cumVol = first.quote?.regularMarketVolume ?? null;
  const prevClose = first.quote?.regularMarketPreviousClose ?? null;
  // Live day range + % move — used by the Day Trades engine to set/track stops
  // and targets and to catch an intra-hour take-profit / stop-loss touch.
  const dayHigh = first.quote?.regularMarketDayHigh ?? null;
  const dayLow = first.quote?.regularMarketDayLow ?? null;
  const changePct = first.quote?.regularMarketChangePercent ?? null;
  const minK = spot * (1 - STRIKE_BAND);
  const maxK = spot * (1 + STRIKE_BAND);
  const inBand = (c) => c.strike != null && c.strike >= minK && c.strike <= maxK;

  const expirationDates = Array.isArray(first.expirationDates) ? first.expirationDates : [];
  // Picked as of the start of the day, so the set holds for every scan of a
  // session (the 16:00 ET one too: today's chain settles at that minute).
  const expirations = pickScanExpirations(expirationDates, ctx.todayKey ? Date.parse(`${ctx.todayKey}T00:00:00Z`) : nowMs);

  const candidates = [];
  const expiries = [];
  const firstEntry = first.options?.[0];
  const firstExpSec = firstEntry?.expirationDate
    ? Math.round(new Date(firstEntry.expirationDate).getTime() / 1000)
    : null;
  const scanEntry = (entry, expSec) => {
    expiries.push(expSec);
    for (const c of entry.calls || []) {
      if (!inBand(c)) continue;
      const rec = buildCandidate(symbol, "call", c, expSec, scannedAt, spot, prevVolLookup, nowMs, ctx);
      if (rec) candidates.push(rec);
    }
    for (const c of entry.puts || []) {
      if (!inBand(c)) continue;
      const rec = buildCandidate(symbol, "put", c, expSec, scannedAt, spot, prevVolLookup, nowMs, ctx);
      if (rec) candidates.push(rec);
    }
  };
  if (firstEntry && firstExpSec) scanEntry(firstEntry, firstExpSec);

  for (const d of expirations) {
    if (Math.round(d.getTime() / 1000) === firstExpSec) continue;
    await sleep(POLITENESS_MS);
    try {
      const r = await fetchOptionsWithRetry(symbol, { date: d });
      const entry = r.options?.[0];
      if (!entry) continue;
      const expSec = entry.expirationDate
        ? Math.round(new Date(entry.expirationDate).getTime() / 1000)
        : Math.round(d.getTime() / 1000);
      scanEntry(entry, expSec);
    } catch (err) {
      console.log(`    · ${symbol} expiration ${d.toISOString().slice(0, 10)} failed: ${err.message}`);
    }
  }

  const hits = candidates.filter((c) => c.flagged);
  hits.sort((a, b) => (b.deltaVol ?? 0) - (a.deltaVol ?? 0));
  return { symbol, spot, marketState, cumVol, prevClose, dayHigh, dayLow, changePct, hits, candidates, expiries };
}

// ---------------------------------------------------------------------------
// Current unusual-flow explanations
// ---------------------------------------------------------------------------

function flowExplanationKey(contract) {
  return `${contract.symbol}|${contract.side}|${contract.strike}|${contract.expSec}`;
}

// Rebuild every visible note from the metrics carried by this scan. New hits
// therefore quote current volume/tape/premium; carried earlier-session hits
// remain tied to their own scannedAt metrics. No model, cache hit, or external
// causal claim participates in this layer.
function attachFlowExplanations(mergedTickers, scannedAt) {
  const entries = {};
  for (const ticker of mergedTickers || []) {
    for (const contract of ticker?.contracts || []) {
      const note = buildFlowExplanation(contract, ticker.spot);
      contract.note = note;
      entries[flowExplanationKey(contract)] = {
        note,
        generatedAt: scannedAt,
        sourceScannedAt: contract.scannedAt || scannedAt,
        expSec: contract.expSec,
      };
    }
  }
  return { updatedAt: scannedAt, mode: "deterministic-v1", entries };
}

async function writeFlowExplanations(snapshot) {
  const json = JSON.stringify(snapshot);
  await writeFile(resolve(DATA_DIR, FLOW_EXPLANATIONS_FILE), json, "utf8");
}

// ---------------------------------------------------------------------------
// Intraday volume + S/R break tracker
// ---------------------------------------------------------------------------

// Reads avg20 daily vol + 20D support/resistance from the per-ticker JSON
// baked by scripts/build.mjs. Returns null when the file is missing or the
// expected fields aren't present — caller treats that as "skip this ticker."
async function loadTickerTechnicals(symbol, todayKey) {
  try {
    const raw = await readFile(resolve(DATA_DIR, `${symbol}.json`), "utf8");
    const j = JSON.parse(raw);
    if (isStaleTickerCopy(j)) return null; // a kept last-good copy is display only
    const t = j?.technicals;
    if (!t) return null;
    const ps = j?.priceSeries;
    let priorSr = null;
    let atrPct = null;
    if (
      Array.isArray(ps?.t) &&
      Array.isArray(ps?.h) &&
      Array.isArray(ps?.l) &&
      Array.isArray(ps?.c)
    ) {
      const n = Math.min(ps.t.length, ps.h.length, ps.l.length, ps.c.length);
      // Freeze breakout levels to completed sessions. If today's in-progress
      // daily candle is already in priceSeries, exclude it; otherwise the
      // latest row is yesterday's completed session and belongs in the window.
      const end = n > 0 && String(ps.t[n - 1]).slice(0, 10) === todayKey ? n - 1 : n;
      if (end >= 20) {
        const lows = ps.l.slice(end - 20, end).map(Number).filter(Number.isFinite);
        const highs = ps.h.slice(end - 20, end).map(Number).filter(Number.isFinite);
        if (lows.length === 20 && highs.length === 20) {
          priorSr = { s20: Math.min(...lows), r20: Math.max(...highs) };
        }
      }
      if (end >= 15) {
        const trs = [];
        for (let i = end - 14; i < end; i++) {
          const hi = Number(ps.h[i]);
          const lo = Number(ps.l[i]);
          const prevClose = Number(ps.c[i - 1]);
          if (!(hi > 0) || !(lo > 0) || !(prevClose > 0)) continue;
          trs.push(Math.max(hi - lo, Math.abs(hi - prevClose), Math.abs(lo - prevClose)));
        }
        const lastClose = Number(ps.c[end - 1]);
        if (trs.length >= 10 && lastClose > 0) {
          atrPct = (trs.reduce((sum, x) => sum + x, 0) / trs.length) / lastClose * 100;
        }
      }
    }
    const moveThresholdPct = atrPct != null
      ? Math.min(2, Math.max(0.6, atrPct * 0.5))
      : 1.2;
    const srBufferPct = atrPct != null
      ? Math.min(0.005, Math.max(0.0015, (atrPct / 100) * 0.1))
      : 0.0025;
    return {
      avg20: t.volume?.avg20 ?? null,
      sr: priorSr || (t.sr ? { s20: t.sr.s20 ?? null, r20: t.sr.r20 ?? null } : null),
      atrPct,
      moveThresholdPct,
      srBufferPct,
      // asOfClose is the most recent regular-session close baked into the
      // per-ticker data. We prefer the live quote's regularMarketPreviousClose,
      // but fall back to this when Yahoo omits it (rare).
      asOfClose: t.asOfClose ?? null,
    };
  } catch {
    return null;
  }
}

// Compact dealer gamma-exposure read for a flagged ticker, computed from the
// FULL baked chain in data/<SYM>.json (every expiration/strike build wrote, far
// richer than the 2-expiration band this scanner fetches) evaluated at the
// scan's live spot — so the unusual-flow tab can show net GEX / gamma flip /
// call+put walls next to each ticker with no extra browser fetch. Mirrors the
// GEX tab's math via lib/gex.mjs. Returns null when the file or chain is
// missing so the row simply renders without a GEX strip.
async function loadTickerGex(symbol, spot) {
  if (!(spot > 0)) return null;
  try {
    const raw = await readFile(resolve(DATA_DIR, `${symbol}.json`), "utf8");
    const j = JSON.parse(raw);
    if (!j?.chains || isStaleTickerCopy(j)) return null;
    return computeGexSummary(j.chains, spot);
  } catch {
    return null;
  }
}

// The finished daily-bar volume the bake stored for `symbol` on `date` (the
// same basis as the 20-day average), for re-measuring the volume curve. Only
// once a bake on a later day has written a newer bar: the 16:10 bake can
// catch the day's bar before the late volume settles, and a short total
// would make the curve read too high. Until then the day waits (the snapshot
// history keeps it through the next morning's 11:00 scan).
async function loadDailyVolume(symbol, date) {
  try {
    const raw = await readFile(resolve(DATA_DIR, `${symbol}.json`), "utf8");
    const parsed = JSON.parse(raw);
    if (isStaleTickerCopy(parsed)) return null;
    const ps = parsed?.priceSeries;
    if (!Array.isArray(ps?.t) || !Array.isArray(ps?.v)) return null;
    let newer = false;
    for (let i = ps.t.length - 1; i >= 0; i--) {
      const key = String(ps.t[i]).slice(0, 10);
      if (key > date) { newer = true; continue; }
      if (key === date) { const v = Number(ps.v[i]); return newer && v > 0 ? v : null; }
      break;
    }
  } catch {}
  return null;
}

// The volume switches from the Owner Settings page (a repo variable wins).
// The bake applies the page through scripts/owner-settings-env.mjs; this
// scanner reads the same file itself and copies only its own keys.
const VOLUME_SETTING_KEYS = ["VOLUME_MEASURED_CURVE", "VOLUME_SESSION_READ", "VOLUME_CLOSE_REREAD"];
async function applyVolumeOwnerSettings(env = process.env) {
  try {
    const raw = await readFile(resolve(DATA_DIR, OWNER_SETTINGS_KEY), "utf8");
    const scratch = {};
    for (const k of VOLUME_SETTING_KEYS) if (env[k] != null) scratch[k] = env[k];
    const report = applyOwnerSettingsToEnv(raw, scratch);
    for (const k of VOLUME_SETTING_KEYS) {
      if (Object.prototype.hasOwnProperty.call(report.applied, k)) env[k] = scratch[k];
    }
  } catch {
    // No settings file (or a bad one): the defaults stand.
  }
}

// Re-measure the volume curve: each finished session still in the snapshot
// history (it keeps about a day and a half) adds one day of points, read
// against the bake's finished daily volume. Returns the curve in use (null =
// the fixed U-curve when VOLUME_MEASURED_CURVE=0) and a summary for the page.
async function updateVolumeCurve(history, todayKey, switches) {
  const days = Array.isArray(history.curveDays) ? history.curveDays.filter((d) => d && d.date) : [];
  const have = new Set(days.map((d) => d.date));
  const pending = [...new Set((history.snapshots || []).map((s) => s?.etDate))]
    .filter((d) => d && todayKey && d < todayKey && !have.has(d) && volSessionCloseMin(d) === SESSION_CLOSE_MIN)
    .sort();
  for (const date of pending) {
    const symbols = new Set();
    for (const snap of history.snapshots || []) {
      if (snap?.etDate !== date) continue;
      for (const t of snap.tickers || []) if (t?.symbol) symbols.add(t.symbol);
    }
    const vols = new Map();
    for (const sym of symbols) vols.set(sym, await loadDailyVolume(sym, date));
    const day = learnCurveDay(history.snapshots, date, (sym) => vols.get(sym));
    if (day) days.push(day);
  }
  history.curveDays = days.sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-CURVE_KEEP_DAYS);
  const fitted = curveFromDays(history.curveDays);
  return {
    curve: switches.measuredCurve ? fitted.knots : null,
    info: {
      version: VOLUME_CURVE_VERSION,
      mode: switches.measuredCurve ? "measured" : "fixed",
      learnedKnots: fitted.learnedSlots,
      days: fitted.days,
      knots: fitted.knots,
    },
  };
}

async function loadVolumeHistory() {
  try {
    const raw = await readFile(resolve(DATA_DIR, VOLUME_HISTORY_FILE), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.snapshots)) return parsed;
  } catch {}
  return { snapshots: [] };
}

async function loadVolumeFlags() {
  try {
    const raw = await readFile(resolve(DATA_DIR, VOLUME_FLAGS_FILE), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.tickers)) return parsed;
  } catch {}
  return null;
}

// Build a lookup of the most recent same-session snapshot per symbol.
// "Same session" = the snapshot's ET calendar date equals `todayKey`.
// Without this gate we'd diff today's cumulative volume against yesterday's
// end-of-day total and produce nonsense deltas at the first scan of the day.
function buildVolPrevSnapLookup(history, todayKey) {
  const map = new Map();
  for (const snap of history.snapshots || []) {
    if (snap.etDate !== todayKey) continue;
    // Yahoo's pre-open cumulative volume/spot can still describe the prior
    // regular session. Never use it as the first cash-session price anchor.
    if (snap.etMin == null || snap.etMin < SESSION_OPEN_MIN) continue;
    for (const t of snap.tickers || []) {
      if (!t.symbol) continue;
      const prior = map.get(t.symbol);
      if (!prior || (snap.etMin ?? -1) > (prior.etMin ?? -1)) {
        map.set(t.symbol, {
          etDate: snap.etDate,
          etMin: snap.etMin,
          spot: t.spot,
          cumVol: t.cumVol,
        });
      }
    }
  }
  return map;
}

// Build a lookup of cumulative volume at the start of the current hour
// bucket. For each ticker, picks the latest same-session snapshot whose
// etMin is at or before the bucket's startMin. Returns null when bucket 1
// (startMin=0) since every ticker starts at 0 — caller handles that case.
// The returned entry's etMin lets the caller detect when the bucket-start
// snapshot was stale (boundary scan was missed) so the resulting actualHourVol
// can be tagged with the gap size.
function buildBucketStartLookup(history, todayKey, currentBucket) {
  if (!currentBucket || currentBucket.startMin === 0) return null;
  const map = new Map();
  for (const snap of history.snapshots || []) {
    if (snap.etDate !== todayKey) continue;
    // Pre-open snapshots (the ~9:00 ET scan) carry whatever cumulative volume
    // Yahoo reports before the bell — typically the PRIOR session's full-day
    // total, not 0 — so using one as a bucket-start baseline clamps
    // actualBucketVol to ~0 for the rest of the day. Session snapshots only.
    if (snap.etMin == null || snap.etMin < SESSION_OPEN_MIN || snap.etMin > currentBucket.startMin) continue;
    for (const t of snap.tickers || []) {
      if (!t.symbol || t.cumVol == null) continue;
      const prior = map.get(t.symbol);
      if (!prior || snap.etMin > prior.etMin) {
        map.set(t.symbol, { etMin: snap.etMin, cumVol: t.cumVol });
      }
    }
  }
  return map;
}

// Returns labels of past buckets (bucket.endMin <= etMin) that have NO
// snapshot inside them in today's history. Used to inject "scan missed"
// placeholders so the per-bucket list stays honest when cron-job dispatch
// drops a slot. The current scan's etMin is implicitly included.
function detectMissedBuckets(history, todayKey, etMin) {
  if (etMin == null) return [];
  const covered = new Set();
  for (const snap of history.snapshots || []) {
    if (snap.etDate !== todayKey) continue;
    if (snap.etMin == null) continue;
    const b = bucketForMinute(snap.etMin);
    if (b) covered.add(b.label);
  }
  const currentBucket = bucketForMinute(etMin);
  if (currentBucket) covered.add(currentBucket.label);
  const missed = [];
  for (const bucket of VOLUME_BUCKETS) {
    if (bucket.endMin > etMin) continue;
    if (!covered.has(bucket.label)) missed.push(bucket.label);
  }
  return missed;
}

// Same-session merge: a ticker flagged at 10:30-11:30 should still appear at
// 14:30 even though the current bucket is 13:30-14:30. We bucket by symbol,
// then dedupe rows by hourly.bucketLabel — a new scan in the same bucket
// replaces the old row; a new scan in a fresh bucket appends. EOD + srBreak
// take the latest scan's value.
function mergeVolumeFlagRows(prior, fresh) {
  const map = new Map();
  function ingest(row, fromNew) {
    if (!row || !row.symbol) return;
    const existing = map.get(row.symbol);
    if (!existing) {
      map.set(row.symbol, {
        symbol: row.symbol,
        spot: row.spot,
        avg20: row.avg20,
        bucketHits: Array.isArray(row.bucketHits) ? row.bucketHits.slice() : [],
        eod: row.eod ?? null,
        scannedAt: row.scannedAt,
      });
      return;
    }
    if (fromNew) {
      existing.spot = row.spot;
      existing.avg20 = row.avg20 ?? existing.avg20;
      existing.scannedAt = row.scannedAt;
      if (row.eod) existing.eod = row.eod;
    }
    const incoming = Array.isArray(row.bucketHits) ? row.bucketHits : [];
    for (const hit of incoming) {
      if (!hit?.bucketLabel) continue;
      const ix = existing.bucketHits.findIndex(
        (h) => h.bucketLabel === hit.bucketLabel,
      );
      if (ix >= 0) {
        if (fromNew) existing.bucketHits[ix] = hit;
      } else {
        existing.bucketHits.push(hit);
      }
    }
  }
  for (const r of prior || []) ingest(r, false);
  for (const r of fresh || []) ingest(r, true);
  // Sort buckets within each symbol chronologically by bucketLabel start.
  const sortByBucket = (a, b) => bucketStartMin(a.bucketLabel) - bucketStartMin(b.bucketLabel);
  const out = [];
  for (const v of map.values()) {
    v.bucketHits.sort(sortByBucket);
    out.push(v);
  }
  return out;
}

// Parses "HH:MM-HH:MM" → start minute past 9:30, for stable sort order.
function bucketStartMin(label) {
  if (!label) return Infinity;
  const m = /^(\d{1,2}):(\d{2})/.exec(label);
  if (!m) return Infinity;
  return (parseInt(m[1], 10) - 9) * 60 + (parseInt(m[2], 10) - 30);
}

// Build one ticker's flag row from the evaluator output, only keeping
// material flag fields. Returns null when nothing is worth surfacing.
// `isFinalScan` is true at the closing tick (etMin === SESSION_CLOSE_MIN);
// when set, we push the bucket hit even if unflagged so it overwrites the
// prior mid-bucket partial in mergeVolumeFlagRows. `bucketStartGap` is the
// minutes between the bucket-start snapshot used and the bucket boundary —
// large gaps mean the actualHourVol absorbed earlier-bucket volume.
function buildFlagRow(symbol, evalOut, scannedAt, isFinalScan, bucketStartGap) {
  if (!evalOut) return null;
  const hits = [];
  const hasHourly = !!evalOut.hourly;
  const shouldPush =
    evalOut.hourly?.flagged ||
    evalOut.srBreak ||
    (isFinalScan && hasHourly);
  if (shouldPush) {
    hits.push({
      bucketLabel: evalOut.hourly?.bucketLabel ?? null,
      actualHourVol: evalOut.hourly?.actualHourVol ?? null,
      expectedHourVol: evalOut.hourly?.expectedHourVol ?? null,
      volRatio: evalOut.hourly?.volRatio ?? null,
      priceMovePct: evalOut.hourly?.priceMovePct ?? null,
      hourlyFlagged: !!evalOut.hourly?.flagged,
      moveClass: evalOut.moveClass ?? null,
      srBreak: evalOut.srBreak ?? null,
      moveThresholdPct: evalOut.hourly?.moveThresholdPct ?? null,
      srBufferPct: evalOut.hourly?.srBufferPct ?? null,
      bucketStartGap: bucketStartGap ?? null,
      scannedAt,
    });
  }
  const eodFlagged = evalOut.eod?.flagged;
  if (!hits.length && !eodFlagged) return null;
  return {
    symbol,
    spot: evalOut.spot,
    avg20: evalOut.avg20,
    bucketHits: hits,
    eod: evalOut.eod ?? null,
    scannedAt,
  };
}

// The closing-auction re-read (lib/volume-flags.mjs closeRereadWaitMs): the
// scan just after the close waits until a few minutes past it, then reads
// every name's day volume again in batched quotes (50 a call). A failed
// chunk leaves those names on the scan's own reading.
async function closeAuctionReread(rows) {
  await applyVolumeOwnerSettings();
  if (!closeRereadOn(process.env)) return { rows, info: null };
  const waitMs = closeRereadWaitMs(new Date());
  if (waitMs == null) return { rows, info: null };
  if (waitMs > 0) {
    console.log(`volume pass: waiting ${Math.round(waitMs / 1000)}s for the closing auction to reach the day volume`);
    await sleep(waitMs);
  }
  const symbols = [...new Set(rows.map((r) => r?.symbol).filter(Boolean))];
  const quotes = {};
  for (let i = 0; i < symbols.length; i += 50) {
    const chunk = symbols.slice(i, i + 50);
    try {
      const got = await yahooFinance.quote(chunk, { fields: ["symbol", "regularMarketVolume", "regularMarketPrice"] });
      for (const q of Array.isArray(got) ? got : got ? [got] : []) if (q?.symbol) quotes[q.symbol] = q;
    } catch (err) {
      console.log(`volume pass: closing re-read chunk failed (${String(err?.message || err).split("\n")[0]})`);
    }
    if (i + 50 < symbols.length) await sleep(300);
  }
  const { rows: out, summary } = applyCloseReread(rows, quotes);
  const info = { at: new Date().toISOString(), ...summary };
  console.log(`volume pass: closing re-read ${summary.names}/${symbols.length} names, median ${summary.medianPct ?? "n/a"}%, ${summary.up10} up 10% or more`);
  return { rows: out, info };
}

async function runVolumePass({
  perTickerResults,
  scannedAt,
  marketState,
  nowDate,
  // When false, compute + return the flag rows WITHOUT persisting
  // volume-flags.json / volume-history.json — so an out-of-band caller can read
  // the live volume board without disturbing the hourly snapshot cadence the
  // hour-over-hour bucket deltas depend on. The hourly full scan (the only
  // caller today) persists.
  persist = true,
  // The closing-auction re-read summary, stored on the file (null = none).
  closeReread = null,
}) {
  const todayKey = volEtDateKey(nowDate);
  const etMin = etMinutesSinceOpen(nowDate);
  const history = await loadVolumeHistory();
  await applyVolumeOwnerSettings();
  const switches = volumeSwitches(process.env);
  const { curve, info: curveInfo } = await updateVolumeCurve(history, todayKey, switches);
  const prevLookup = buildVolPrevSnapLookup(history, todayKey);
  const currentBucket = bucketForMinute(etMin);
  const bucketStartLookup = buildBucketStartLookup(history, todayKey, currentBucket);
  const isFinalScan = etMin >= SESSION_CLOSE_MIN;

  // Weekday market holiday: cron fires every weekday with no holiday calendar,
  // but the market never traded, so Yahoo's regularMarketVolume still carries the
  // PRIOR session's full-day total. Feeding that into the intraday bucket math
  // (bucket 1's baseline is a hardcoded 0) false-flags ~the whole universe. On an
  // all-day CLOSED tape, don't compute or persist flags — leave the last trading
  // day's volume-flags.json in place.
  const marketClosed = typeof marketState === "string" && marketState.startsWith("CLOSED");
  if (marketClosed) {
    const priorFlags = await loadVolumeFlags();
    return priorFlags || {
      scannedAt, etDate: todayKey, etMin, marketState: marketState || null,
      summary: { tickerCount: 0, hourlyFlagCount: 0, eodFlagCount: 0, srBreakCount: 0 },
      tickers: [],
    };
  }

  const freshRows = [];
  const snapshotTickers = [];
  // Session-so-far read for every evaluated name (flagged or not), for the
  // grade's unusual-volume vote: r = ratio to normal by now, m = move from
  // yesterday's close in %, t = minutes past 9:30 ET.
  const sessionReads = {};

  for (const r of perTickerResults) {
    if (!r || !r.symbol) continue;
    // Always record a snapshot so the next scan has hour-over-hour deltas.
    if (r.cumVol != null && r.spot != null) {
      snapshotTickers.push({
        symbol: r.symbol,
        spot: r.spot,
        cumVol: r.cumVol,
      });
    }
    const tech = await loadTickerTechnicals(r.symbol, todayKey);
    if (!tech || tech.avg20 == null) continue;
    const prevClose = r.prevClose ?? tech.asOfClose ?? null;
    const prev = prevLookup.get(r.symbol);
    // Bucket 1 always starts at 0; later buckets resolve from history.
    // bucketStartGap = minutes between the lookup snapshot and the bucket
    // boundary. Zero means we have a snapshot exactly at the boundary; a large
    // gap means a prior hourly scan was missed and the resulting actualHourVol
    // absorbs earlier volume. The raw minutes ride on the hit; the UI applies
    // the staleness threshold client-side (renderVolumeBucketRow in app.js).
    let bucketStartCumVol = null;
    let bucketStartEtMin = null;
    let bucketStartGap = null;
    if (currentBucket) {
      if (currentBucket.startMin === 0) {
        bucketStartCumVol = 0;
        bucketStartEtMin = 0;
        bucketStartGap = 0;
      } else if (bucketStartLookup) {
        const entry = bucketStartLookup.get(r.symbol);
        if (entry) {
          bucketStartCumVol = entry.cumVol ?? null;
          bucketStartEtMin = entry.etMin ?? null;
          bucketStartGap = currentBucket.startMin - (entry.etMin ?? currentBucket.startMin);
        }
      }
    }
    const evalOut = evaluateVolumeFlag({
      now: nowDate,
      spot: r.spot,
      cumVol: r.cumVol,
      prevClose,
      avg20: tech.avg20,
      sr: tech.sr,
      prev,
      bucketStartCumVol,
      bucketStartEtMin,
      moveThresholdPct: tech.moveThresholdPct,
      srBufferPct: tech.srBufferPct,
      curve,
    });
    if (evalOut?.session?.ratio != null) {
      sessionReads[r.symbol] = { r: evalOut.session.ratio, m: evalOut.session.movePct, t: evalOut.etMin };
    }
    const row = buildFlagRow(r.symbol, evalOut, scannedAt, isFinalScan, bucketStartGap);
    if (row) freshRows.push(row);
  }

  // Merge with this session's prior file so earlier-bucket hits stay visible.
  const prior = await loadVolumeFlags();
  const priorKey = prior ? prior.etDate : null;
  const sameSession = priorKey && todayKey && priorKey === todayKey;
  const merged = sameSession
    ? mergeVolumeFlagRows(prior.tickers, freshRows)
    : freshRows;

  // Keep event history and current state separate: a ticker can remain visible
  // because an earlier bucket flagged even when the latest bucket is quiet.
  // Refresh its spot anyway so "level holding" never evaluates an old quote.
  const latestBySymbol = new Map(
    (perTickerResults || [])
      .filter((r) => r?.symbol && r?.spot != null)
      .map((r) => [r.symbol, r.spot]),
  );
  for (const row of merged) {
    if (!latestBySymbol.has(row.symbol)) continue;
    row.spot = latestBySymbol.get(row.symbol);
    row.scannedAt = scannedAt;
  }

  // Inject scan-missed placeholders for past buckets where no scan ran. A
  // "missed" bucket is one whose endMin <= current etMin and no snapshot
  // (across today's history + the current scan) falls inside it. Without
  // these, the per-bucket list can silently omit whole hours when cron-job
  // dispatch fails — leaving the user wondering why the buckets don't sum
  // close to the EOD total.
  const missedBucketLabels = detectMissedBuckets(history, todayKey, etMin);
  if (missedBucketLabels.length) {
    for (const row of merged) {
      const have = new Set((row.bucketHits || []).map((h) => h.bucketLabel));
      for (const label of missedBucketLabels) {
        if (have.has(label)) continue;
        const bucket = VOLUME_BUCKETS.find((b) => b.label === label);
        if (!bucket) continue;
        row.bucketHits.push({
          bucketLabel: label,
          actualHourVol: null,
          expectedHourVol: row.avg20 != null
            ? Math.round(row.avg20 * (volCumFracExpected(bucket.endMin, curve) - volCumFracExpected(bucket.startMin, curve)))
            : null,
          volRatio: null,
          priceMovePct: null,
          hourlyFlagged: false,
          moveClass: null,
          srBreak: null,
          bucketStartGap: null,
          scanMissed: true,
          scannedAt: null,
        });
      }
      row.bucketHits.sort(
        (a, b) => bucketStartMin(a.bucketLabel) - bucketStartMin(b.bucketLabel),
      );
    }
  }

  // Sort tickers by "most interesting" — hourly volRatio descending, then EOD ratio.
  function topRatio(row) {
    let best = 0;
    for (const h of row.bucketHits || []) {
      if (h.volRatio != null && h.volRatio > best) best = h.volRatio;
    }
    if (row.eod?.ratio != null && row.eod.ratio > best) best = row.eod.ratio;
    return best;
  }
  merged.sort((a, b) => topRatio(b) - topRatio(a));

  // Attach the same compact gamma-exposure read the unusual-flow tab carries
  // (net GEX, gamma flip, call/put walls) so the Volume tab can show it next
  // to each ticker too — computed from the baked full chain at the row's spot.
  await Promise.all(
    merged.map(async (row) => {
      row.gex = await loadTickerGex(row.symbol, row.spot);
    }),
  );

  const summary = {
    tickerCount: merged.length,
    hourlyFlagCount: 0,
    eodFlagCount: 0,
    srBreakCount: 0,
  };
  for (const row of merged) {
    let countedHourly = false;
    let countedSr = false;
    for (const h of row.bucketHits || []) {
      if (h.hourlyFlagged && !countedHourly) {
        summary.hourlyFlagCount++;
        countedHourly = true;
      }
      // Count only CONFIRMED S/R breaks, once per ticker — matching the
      // hourlyFlagCount dedup and the engine's own flag rule
      // (srBreak.conviction !== "None"). evaluateTicker emits a
      // "None"/"No confirmation" placeholder srBreak for unconfirmed
      // crossings; tallying those (and per bucket-hit) double-counted the
      // headline vs the rows the UI renders.
      if (h.srBreak && h.srBreak.conviction && h.srBreak.conviction !== "None" && !countedSr) {
        summary.srBreakCount++;
        countedSr = true;
      }
    }
    if (row.eod?.flagged) summary.eodFlagCount++;
  }

  const payload = {
    scannedAt,
    etDate: todayKey,
    etMin,
    marketState: marketState || null,
    summary,
    // Which "normal volume by now" curve this scan used (measured or fixed),
    // how many of its knots have been re-measured, from how many sessions.
    curve: curveInfo,
    // This scan's session-so-far read for every name (empty before 9:50 ET).
    session: { etMin, reads: sessionReads },
    // The closing-auction re-read on the scan just after the close: when it
    // ran, how many names it re-read, how many rose 10%+, the median change.
    ...(closeReread ? { closeReread } : {}),
    tickers: merged,
  };

  // Skip all persistence when the caller only wants the in-memory rows — see
  // the `persist` param above.
  if (persist) {
    await mkdir(DATA_DIR, { recursive: true });
    const outPath = resolve(DATA_DIR, VOLUME_FLAGS_FILE);
    await writeFile(outPath, JSON.stringify(payload), "utf8");
    console.log(
      `wrote ${outPath} — ${merged.length} ticker${merged.length === 1 ? "" : "s"}, ` +
        `${summary.hourlyFlagCount} hourly, ${summary.eodFlagCount} EOD, ${summary.srBreakCount} S/R break${summary.srBreakCount === 1 ? "" : "s"}` +
        (sameSession ? " (merged with earlier today)" : prior ? " (new session — reset)" : ""),
    );

    // Append this scan's snapshot to history, cap retention.
    history.snapshots.push({
      scannedAt,
      etDate: todayKey,
      etMin,
      tickers: snapshotTickers,
    });
    history.snapshots = history.snapshots.slice(-VOLUME_HISTORY_MAX_SNAPSHOTS);
    const historyPath = resolve(DATA_DIR, VOLUME_HISTORY_FILE);
    await writeFile(historyPath, JSON.stringify(history), "utf8");
    console.log(
      `wrote ${historyPath} — ${history.snapshots.length}/${VOLUME_HISTORY_MAX_SNAPSHOTS} snapshot${history.snapshots.length === 1 ? "" : "s"}, ${snapshotTickers.length} tickers in this snapshot`,
    );
  }
  // Hand the freshly-built flag rows (pace, S/R breaks, dealer gamma) back to
  // the caller.
  return merged;
}

// The Owner Settings page can turn the two flow switches and the Alpaca
// source off. The scanner does not run under scripts/owner-settings-env.mjs,
// so copy just these keys from the hydrated settings file; a repo variable
// that is set wins. A missing or unreadable file leaves them on.
const FLOW_SETTING_KEYS = ["FLOW_OPEN_WINDOW", "FLOW_STOCK_BARS", "ALPACA"];
async function applyFlowOwnerSettings(env = process.env) {
  try {
    const raw = await readFile(resolve(DATA_DIR, OWNER_SETTINGS_KEY), "utf8");
    const scratch = {};
    for (const k of FLOW_SETTING_KEYS) if (env[k] != null) scratch[k] = env[k];
    const report = applyOwnerSettingsToEnv(raw, scratch);
    for (const k of FLOW_SETTING_KEYS) {
      if (Object.prototype.hasOwnProperty.call(report.applied, k)) env[k] = scratch[k];
    }
  } catch {
    // No settings file (or a bad one): the defaults stand.
  }
}

// Read every trade behind the flags in the log (lib/flow-tape.mjs, build 53)
// into flow-tape.json, Owner only. It runs with FLOW_ALL_TRADES off too, so
// both votes stay logged; only the Alpaca switch stops it. A failure leaves
// the flags waiting for the next scan and never fails this one. Counts only in
// the log line: the Actions log is public.
async function runFlowTape(entries, { nowMs, scanEtMin }) {
  try {
    const path = resolve(DATA_DIR, FLOW_TAPE_KEY);
    let prior = null;
    try { prior = JSON.parse(await readFile(path, "utf8")); } catch { /* first run */ }
    const state = await updateFlowTape({
      entries, prior, nowMs, on: alpacaOn(process.env),
      client: createAlpacaClient({ maxCalls: TAPE_MAX_CALLS }), maxMs: tapeBudgetMs(scanEtMin),
    });
    await writeFile(path, JSON.stringify(state), "utf8");
    const c = tapeCounts(state, entries), h = state.health;
    console.log(`flow trades: ${h.read} flag${h.read === 1 ? "" : "s"} read this scan in ${h.calls} request${h.calls === 1 ? "" : "s"}${h.why ? ` (${h.why})` : ""}; of ${c.countable} that can count, ${c.side} with a side, ${c.even} without, ${c.unread} unread`);
  } catch (err) {
    console.log(`flow trades: skipped (${String(err?.message || err).split("\n")[0]})`);
  }
}

async function main() {
  const scannedAt = new Date().toISOString();
  const nowMs = Date.now();
  // ET calendar date of this scan — used to gate the per-contract volume delta
  // (and stamped onto each history snapshot) so we never diff across sessions.
  const todayKey = etDateKey(scannedAt);
  // AI usage totals are shared with the daily build and the post-close heatmap
  // recap. Flow notes no longer spend AI, but carry/rewrite the shared state so
  // this owner never drops another producer's daily accounting.
  await loadAiUsageState();
  const history = await loadUnusualHistory();
  const log = await loadUnusualLog();
  const prevVolLookup = buildPrevVolLookup(history, todayKey);
  // Two switches from the 2026-11-17 audit (lib/flow-scan-rules.mjs). A repo
  // variable wins; otherwise the Owner Settings page decides; both default on.
  await applyFlowOwnerSettings();
  const switches = flowScanSwitches(process.env);
  const scanEtMin = etMinutesSinceOpen(new Date(scannedAt));
  // Opening window: no same-day in-session snapshot yet (the 9:00 ET scan is
  // before the open). Only up to 11:30 ET, so a day whose morning scans all
  // failed doesn't read hours of volume against an hourly bar.
  const openWindow = switches.openWindow && !prevVolLookup &&
    Number.isFinite(scanEtMin) && scanEtMin >= SESSION_OPEN_MIN && scanEtMin <= OPEN_WINDOW_MAX_MIN;
  const dailyVol = history.dailyVol && typeof history.dailyVol === "object" ? history.dailyVol : {};
  const barsFor = (symbol) => flowVolumeBars(stockVolumeBaseline(dailyVol, symbol, todayKey), { stockBars: switches.stockBars });
  // Repeat lookup is built from the log BEFORE we append this scan's hits, so
  // a contract that fires for the first time today shows count=1 (not 2) on
  // its inaugural badge.
  const repeatLookup = buildRepeatLookup(log, nowMs);
  console.log(
    `Scanning ${TICKERS.length} tickers for unusual options flow…` +
      (prevVolLookup
        ? ` (delta comparison vs ${prevVolLookup.size} prior contracts)`
        : openWindow
          ? " (first scan of the session — counting each contract's volume since the open)"
          : " (no prior snapshot — flagging skipped this run)") +
      ` [opening window ${switches.openWindow ? "on" : "off"}, per-stock bars ${switches.stockBars ? "on" : "off"}]`,
  );
  // Each stock's in-band option volume this session (contracts that traded
  // today only), kept per day for the per-stock bar's baseline.
  const sessionVolBySymbol = new Map();
  let relativeBarCount = 0;
  const tickerRows = [];
  const allCandidates = [];
  const scannedExpiries = {};
  // Underlying-level scan results for the volume + S/R break pass. Populated
  // for every ticker we successfully fetched, regardless of whether any
  // options-flow hits were flagged.
  const volumeScanResults = [];
  let firstMarketState = null;
  let scannedCount = 0;
  let failedCount = 0;

  // Bounded worker pool — matches the daily build's TICKER_CONCURRENCY (now 6)
  // against the identical Yahoo options() endpoint, restoring the "track the
  // build" invariant this comment describes (it drifted to 4 when the build was
  // bumped 4→6). Each scan ticker fetches 2-4 chains with
  // the same POLITENESS_MS pacing, so at 6 workers the aggregate options() rate
  // is ~17 req/s — *below* the build's empirically-clean ~18 req/s on this same
  // endpoint and runner IP — and the two workflows never run concurrently (the
  // shared concurrency group serializes them), so this adds no rate-limit risk.
  // Each worker keeps scanTicker's inner
  // per-expiration pacing plus a trailing politeness sleep. The collectors below
  // are append-only and the counters are plain numbers: JS runs these tasks
  // cooperatively on a single thread (interleaving only at awaits), so the
  // pushes/increments can't race. `firstMarketState` becomes "any scanned
  // ticker's market state" rather than strictly the first — harmless, since all
  // tickers report the same market.
  const scanList = TICKERS.filter((s) => !EXCLUDE_FROM_SCAN.has(s));
  let scanCursor = 0;
  async function scanWorker() {
    while (true) {
      const idx = scanCursor++;
      if (idx >= scanList.length) return;
      const symbol = scanList[idx];
      try {
        const bars = barsFor(symbol);
        if (bars.relative) relativeBarCount++;
        const result = await scanTicker(symbol, scannedAt, prevVolLookup, nowMs, { openWindow, todayKey, bars });
        if (!result) {
          failedCount++;
        } else {
          scannedCount++;
          let sessionVol = 0;
          for (const c of result.candidates) {
            if (tradedThisSession(Date.parse(c.lastTradeAt || ""), todayKey)) sessionVol += c.vol ?? 0;
          }
          sessionVolBySymbol.set(symbol, sessionVol);
          scannedExpiries[symbol] = result.expiries;
          if (!firstMarketState && result.marketState) firstMarketState = result.marketState;
          volumeScanResults.push({
            symbol: result.symbol,
            spot: result.spot,
            cumVol: result.cumVol,
            prevClose: result.prevClose,
            dayHigh: result.dayHigh,
            dayLow: result.dayLow,
            changePct: result.changePct,
          });
          for (const c of result.candidates) {
            if ((c.vol ?? 0) >= HISTORY_MIN_VOL) allCandidates.push(c);
          }
          if (result.hits.length) {
            const top = result.hits[0];
            const topDelta = top.deltaVol ?? 0;
            const stripped = result.hits.map((h) => {
              const out = stripCandidate(h);
              const key = `${out.symbol}|${out.side}|${out.strike}|${out.expSec}`;
              const prior = repeatLookup.get(key);
              // +1 includes the current scan, so a contract flagged once before
              // and again this hour shows "×2", a brand-new hit shows "×1" (badge
              // won't render until count >= REPEAT_MIN).
              out.repeatCount = (prior?.count ?? 0) + 1;
              out.firstSeen = prior?.firstSeen ?? scannedAt;
              return out;
            });
            tickerRows.push({
              symbol: result.symbol,
              spot: result.spot,
              topDelta,
              contracts: stripped,
            });
            console.log(`  ✓ ${symbol} — ${result.hits.length} hit${result.hits.length === 1 ? "" : "s"}, top +${topDelta}/hr (${top.side} $${top.strike})`);
          } else {
            console.log(`  · ${symbol} — no unusual flow`);
          }
        }
      } catch (err) {
        failedCount++;
        console.log(`  ✗ ${symbol} — ${err.message}`);
      }
      await sleep(POLITENESS_MS);
    }
  }
  const SCAN_CONCURRENCY = 6;
  await Promise.all(
    Array.from({ length: Math.min(SCAN_CONCURRENCY, scanList.length) }, scanWorker),
  );

  tickerRows.sort((a, b) => b.topDelta - a.topDelta);

  // Abort before writing anything if a systemic fetch failure (e.g. Yahoo
  // IP-blocking the runner) means almost nothing came back. The first scan of a
  // session has no prior hits to carry over, so writing now would commit a
  // near-empty unusual.json + history (and a degraded volume-flags/heatmap),
  // blanking the tab and poisoning the next run's deltas. Exiting non-zero fails
  // the workflow step so the commit never runs and last-good data stays — this
  // sits before every write below (flow-explanations, unusual, history, log,
  // volume pass).
  const MIN_SCAN_SUCCESS_RATE = 0.5;
  const attempted = scannedCount + failedCount;
  // `!attempted` also aborts the degenerate empty-universe case — mirrors
  // scan-oi.mjs's guard so an empty run can never write empty flow files.
  if (!attempted || scannedCount / attempted < MIN_SCAN_SUCCESS_RATE) {
    console.error(
      `Only ${scannedCount}/${attempted} tickers fetched (${((scannedCount / attempted) * 100).toFixed(0)}% < ${MIN_SCAN_SUCCESS_RATE * 100}%) — likely a systemic Yahoo block. Leaving last-good flow data in place.`,
    );
    process.exit(1);
  }

  // Carry over earlier-today hits so contracts that flagged at 10am stay on
  // the page at 2pm even if they didn't re-flag. The prior file is treated
  // as same-session only when its ET calendar date matches this scan's; on
  // the next market day (or a manual run on a different ET date) we reset
  // and only show this scan's hits.
  const prior = await loadPriorUnusual();
  const priorKey = prior ? etDateKey(prior.scannedAt) : null;
  const sameSession = !!(prior && todayKey && priorKey && todayKey === priorKey);
  const mergedTickers = sameSession ? mergeTickerRows(prior.tickers, tickerRows) : tickerRows;
  const carriedOver = sameSession
    ? mergedTickers.reduce((sum, t) => sum + t.contracts.length, 0) - tickerRows.reduce((sum, t) => sum + t.contracts.length, 0)
    : 0;

  // Stamp each contract with its intraday price path (priceHx) so the UI can
  // draw a per-contract price sparkline across the session. Self-contained in
  // unusual.json — no extra client fetch: carried-over contracts keep their
  // prior points (captured BEFORE the merge replaces them with this scan's
  // fresher record), and any contract still trading in-band gets a fresh point
  // this scan. Resets with the session (a non-same-session run starts clean).
  {
    const scanEtMin = etMinutesSinceOpen(new Date(scannedAt));
    // Prior paths, keyed by full contract identity, captured before the merge
    // overwrites prior records. Same-session only — a new session starts fresh.
    const priorPriceHx = new Map();
    if (sameSession) {
      for (const t of prior.tickers || []) {
        for (const c of t.contracts || []) {
          if (Array.isArray(c.priceHx) && c.priceHx.length) {
            priorPriceHx.set(`${t.symbol}|${c.side}|${c.strike}|${c.expSec}`, c.priceHx);
          }
        }
      }
    }
    // This scan's live mark for every in-band contract (flagged hits + the wider
    // candidate set), so a contract that didn't re-flag this hour still extends
    // its line while it keeps trading in-band.
    const currentLast = new Map();
    for (const c of allCandidates) {
      if (Number.isFinite(c?.last)) currentLast.set(`${c.symbol}|${c.side}|${c.strike}|${c.expSec}`, c.last);
    }
    for (const t of tickerRows) {
      for (const c of t.contracts) {
        if (Number.isFinite(c?.last)) currentLast.set(`${t.symbol}|${c.side}|${c.strike}|${c.expSec}`, c.last);
      }
    }
    for (const t of mergedTickers) {
      for (const c of t.contracts || []) {
        const k = `${t.symbol}|${c.side}|${c.strike}|${c.expSec}`;
        const hx = (Array.isArray(c.priceHx) && c.priceHx) || priorPriceHx.get(k) || [];
        const last = currentLast.get(k);
        if (last != null) {
          const p = Math.round(last * 100) / 100;
          const tail = hx[hx.length - 1];
          if (tail && tail.m === scanEtMin) tail.p = p;        // same scan-minute → replace in place
          else hx.push({ m: scanEtMin, p });
        }
        if (hx.length) c.priceHx = hx.slice(-PRICEHX_MAX_POINTS);
      }
    }
  }

  // Explain each contract from the current metrics before serializing. The
  // note cannot lag a re-flag or invent a catalyst.
  const flowCache = attachFlowExplanations(mergedTickers, scannedAt);

  // Attach a compact gamma-exposure read to each flagged ticker (net GEX,
  // gamma flip, call/put walls) computed from the baked full chain at the
  // scan's live spot. Done after the merge so carried-over rows get a fresh
  // read too, and best-effort per ticker so a missing per-ticker JSON just
  // omits the strip rather than failing the row.
  await Promise.all(
    mergedTickers.map(async (t) => {
      t.gex = await loadTickerGex(t.symbol, t.spot);
    }),
  );
  // Delayed FINRA ATS context is a secondary signal only. It does not alter
  // unusual-contract discovery, direction, or the actionable queue score.
  const marketStructure = await loadMarketStructure();
  if (marketStructure) {
    for (const t of mergedTickers) {
      t.ats = marketStructure.bySymbol?.[t.symbol]?.ats || null;
    }
  }

  const contractCount = mergedTickers.reduce((sum, t) => sum + t.contracts.length, 0);
  const hottestDelta = mergedTickers[0]?.topDelta ?? 0;

  const payload = {
    scannedAt,
    marketState: firstMarketState,
    summary: {
      tickerCount: mergedTickers.length,
      contractCount,
      hottestDelta,
      scanned: scannedCount,
      failed: failedCount,
      hadPrior: !!prevVolLookup || openWindow,
      window: prevVolLookup ? "hour" : openWindow ? "open" : null,
      stockBars: switches.stockBars,
      relativeBars: relativeBarCount,
    },
    tickers: mergedTickers,
  };

  await mkdir(DATA_DIR, { recursive: true });
  const outPath = resolve(DATA_DIR, "unusual.json");
  await writeFile(outPath, JSON.stringify(payload), "utf8");
  console.log(
    `wrote ${outPath} — ${mergedTickers.length} ticker${mergedTickers.length === 1 ? "" : "s"}, ${contractCount} contract${contractCount === 1 ? "" : "s"} flagged${hottestDelta ? `, hottest +${hottestDelta}/hr` : ""}` +
      (sameSession ? ` (${carriedOver} carried from earlier today)` : prior ? " (new session — prior day reset)" : ""),
  );

  // Append this scan to history. Persist EVERY in-band candidate (above the
  // min-vol floor), not just the flagged hits, so next hour's scan can
  // compute deltas for contracts that didn't flag this hour.
  history.snapshots.push({
    scannedAt,
    etDate: todayKey,
    // etMin lets buildPrevVolLookup skip pre-open snapshots next run (legacy
    // snapshots without it are treated as not-usable and age out in one scan).
    etMin: etMinutesSinceOpen(new Date(scannedAt)),
    // The chains this scan read, so the next one knows a missing contract
    // had almost no volume rather than no reading (buildPrevVolLookup).
    expiries: scannedExpiries,
    contracts: allCandidates.map((c) => ({
      symbol: c.symbol,
      side: c.side,
      strike: c.strike,
      expSec: c.expSec,
      vol: c.vol,
    })),
  });
  history.snapshots = history.snapshots.slice(-HISTORY_MAX_SNAPSHOTS);
  // Session option volume per stock (cumulative, so the day's last scan holds
  // the full day). In-session scans only: a pre-open read still shows
  // yesterday's totals.
  if (Number.isFinite(scanEtMin) && scanEtMin >= SESSION_OPEN_MIN) {
    let recorded = dailyVol;
    for (const [symbol, total] of sessionVolBySymbol) {
      recorded = recordDailyVolume(recorded, symbol, todayKey, scanEtMin, total);
    }
    history.dailyVol = recorded;
  } else if (Object.keys(dailyVol).length) {
    history.dailyVol = dailyVol;
  }
  const historyPath = resolve(DATA_DIR, HISTORY_FILE);
  await writeFile(historyPath, JSON.stringify(history), "utf8");
  console.log(
    `wrote ${historyPath} — ${history.snapshots.length}/${HISTORY_MAX_SNAPSHOTS} snapshot${history.snapshots.length === 1 ? "" : "s"} retained, ${allCandidates.length} contract volume${allCandidates.length === 1 ? "" : "s"} stored`,
  );

  // Append this scan's flagged hits to the long-running log, then prune
  // anything older than LOG_WINDOW_MS so the file size stays bounded.
  const cutoff = nowMs - LOG_WINDOW_MS;
  const kept = (log.entries || []).filter((e) => {
    const t = Date.parse(e.scannedAt || "");
    return Number.isFinite(t) && t >= cutoff;
  });
  for (const t of tickerRows) {
    for (const c of t.contracts) {
      kept.push({
        scannedAt,
        symbol: c.symbol,
        side: c.side,
        strike: c.strike,
        expSec: c.expSec,
        deltaVol: c.deltaVol,
        vol: c.vol,
        premium: c.premium,
        // Signed-flow inputs (lib/flow-direction.mjs): the print's side, the
        // contract's delta and price, and the OI shown at flag time, which the
        // next morning's settled OI is compared against (joinNextDayOi).
        oi: c.oi,
        last: c.last,
        iv: c.iv,
        delta: c.delta,
        spot: c.spot,
        dte: c.dte,
        tape: c.tape,
        ...(c.tapeStale ? { tapeStale: true } : {}),
        ...(Number.isFinite(c.bar) ? { bar: c.bar } : {}),
        ...(c.stockBar ? { stockBar: true } : {}),
        ...(c.sinceOpen ? { sinceOpen: true } : {}),
      });
    }
  }
  // Next-morning OI: stamp opened / mixed / closed on earlier days' prints
  // from the 08:30 ET settled-OI snapshot (oi-history.json, hydrated for this
  // workflow). A failed read leaves them pending; nothing else depends on it.
  try {
    const oiHistory = JSON.parse(await readFile(resolve(DATA_DIR, "oi-history.json"), "utf8"));
    const stamped = joinNextDayOi(kept, oiHistory);
    if (stamped) console.log(`flow log: ${stamped} print${stamped === 1 ? "" : "s"} matched to next-morning open interest`);
  } catch (err) {
    console.log(`flow log: next-morning OI join skipped (${String(err?.message || err).split("\n")[0]})`);
  }
  const logPayload = { updatedAt: scannedAt, flowDirectionVersion: FLOW_DIRECTION_VERSION, entries: kept };
  const logPath = resolve(DATA_DIR, LOG_FILE);
  await writeFile(logPath, JSON.stringify(logPayload), "utf8");
  console.log(
    `wrote ${logPath} — ${kept.length} log entr${kept.length === 1 ? "y" : "ies"} retained (${LOG_WINDOW_MS / 86400000}-day window)`,
  );

  await runFlowTape(kept, { nowMs, scanEtMin });

  if (flowCache) {
    await writeFlowExplanations(flowCache);
  }

  // Intraday volume + S/R break pass — reuses the cumVol / spot / prevClose
  // already pulled from each ticker's options() response above. Writes
  // data/volume-flags.json (today's flagged tickers, merged across same-
  // session scans) and data/volume-history.json (rolling snapshots used by
  // the next scan to compute hour-over-hour deltas). Independent of the
  // unusual-options-flow output — never throws back into the main flow so
  // one bad ticker's per-ticker JSON read can't kill the whole scan.
  try {
    const marketClosedAllDay = typeof firstMarketState === "string" && firstMarketState.startsWith("CLOSED");
    const reread = marketClosedAllDay ? { rows: volumeScanResults, info: null } : await closeAuctionReread(volumeScanResults);
    await runVolumePass({
      perTickerResults: reread.rows,
      scannedAt,
      marketState: firstMarketState,
      nowDate: new Date(scannedAt),
      closeReread: reread.info,
    });
  } catch (err) {
    console.log(`volume pass failed: ${err.message}`);
  }

  await writeAiUsageState();
}

// Trim the candidate object down to the fields the UI actually renders.
function stripCandidate(c) {
  return {
    symbol: c.symbol,
    side: c.side,
    strike: c.strike,
    expSec: c.expSec,
    vol: c.vol,
    oi: c.oi,
    last: c.last,
    bid: c.bid,
    ask: c.ask,
    iv: c.iv,
    prevVol: c.prevVol,
    deltaVol: c.deltaVol,
    otmPct: c.otmPct,
    dte: c.dte,
    premium: c.premium,
    deltaPremium: c.deltaPremium,
    tape: c.tape,
    ...(c.tapeStale ? { tapeStale: true } : {}),
    ...(Number.isFinite(c.bar) ? { bar: c.bar } : {}),
    ...(c.stockBar ? { stockBar: true } : {}),
    ...(c.sinceOpen ? { sinceOpen: true } : {}),
    delta: c.delta ?? null,
    spot: c.spot ?? null,
    lastTradeAt: c.lastTradeAt ?? null,
    flagged: c.flagged !== false,
    scannedAt: c.scannedAt,
  };
}

// The intraday volume pass + the shared data dir. Importing this module must
// NOT trigger a live scan — only run main() when invoked directly (mirrors
// build.mjs's entry guard).
export {
  runVolumePass, DATA_DIR, flowDte, buildCandidate,
};

const isEntryPoint = process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntryPoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
