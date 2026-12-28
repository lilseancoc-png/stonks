// Twice-daily near-term open-interest tracker. Sweeps the curated ticker
// universe and snapshots the next two week-end expirations plus the next
// monthly (lib/scan-expirations.mjs) for each symbol. For every ticker we surface:
//
//   • Top 12 highest-OI strikes (calls + puts, mixed)
//   • Call wall (highest call-OI strike) and put wall (highest put-OI strike)
//   • Call/Put OI ratio across the short-dated chain
//   • Per-strike Δ open interest vs the most recent prior-trading-day
//     snapshot (Δ + %Δ), with +30% / +100% flag chips
//   • Vol / OI ratio per strike (only meaningful for the EOD scan — pre-
//     market scans have zero session volume so this rolls to 0)
//   • % distance from spot, plus an OI > 1000 chip
//   • Gamma Squeeze Score 0–5 with reason chips, computed rule-by-rule
//     against the 5 criteria in CLAUDE.md / the product spec
//
// Scheduling (managed externally by cron-job.org, dispatched as
// .github/workflows/oi-tracker.yml):
//   • Pre-market scan ~08:30 ET (1h before the bell). OI is reported T+1, so
//     this is when the overnight OI update lands — ΔOI vs the prior
//     trading-day snapshot reflects the just-closed session's net OI change.
//     Session volume is 0, so rule 3 of the gamma score can't fire pre-market.
//   • EOD scan ~17:00 ET (1h after the close). Re-runs mainly to light up the
//     volume-based signals (rule 3 needs session volume). Today's trades won't
//     post to OI until tomorrow's T+1 update, so this scan's ΔOI equals the
//     morning scan's — it reflects the prior session, NOT today's OI move.
//
// Writes:
//   data/oi-tracker.json    Today's payload (lazy-fetched by the OI tab —
//                           the manifest carries only the oiMeta stub).
//   data/oi-history.json    Rolling ~4 snapshots used to compute ΔOI
//                           against the previous trading-day snapshot.
//                           Bounded so the file stays small.
//
// Gracefully degrades: when no prior-day snapshot exists (first run), or the
// provider has not updated open interest since the baseline scan, ΔOI
// fields are null and the UI renders "—". When unusual.json is missing
// the "aggressive ask flow" rule simply doesn't fire.

import { writeFile, mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YahooFinance from "yahoo-finance2";
import { yahooClientWithBreaker } from "../lib/yahoo-session.mjs";
import { TICKERS } from "./build.mjs";
import { pickScanExpirations } from "../lib/scan-expirations.mjs";
import { concentratedNearMoneyCall, oiWall } from "../lib/gamma-squeeze.mjs";
import { oiSettledRead, previousDaySnapshot } from "../lib/oi-baseline.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const DATA_DIR = resolve(ROOT, "data");

// The squeeze score's "this or next week" rule reads expirations this close.
const NEAR_EXPIRY_DAYS = 14;

// Strike scan band: ±60% of spot. Wider than the unusual-flow scanner's
// ±55% so we don't accidentally clip a deep ITM put wall on a high-
// volatility name. Tighter than unbounded so we don't pull thousands of
// lottery-ticket strikes that will never matter for gamma exposure.
const STRIKE_BAND = 0.60;

// Top-N OI strikes to surface per ticker. Spec says "top 12".
const TOP_STRIKES = 12;

// Floor at which a strike's OI is large enough to surface a chip. Spec
// says "OI > 1000+".
const BIG_OI = 1000;

// ΔOI flag thresholds (per spec):
//   +30%  → new buying, surface a chip
//   +100% → very aggressive new buying, stronger chip
const DELTA_OI_PCT_NEW = 0.30;
const DELTA_OI_PCT_AGGR = 1.00;
// A strike that went from 0 OI yesterday to a meaningful book today is the
// strongest new-positioning signal there is — an infinite % increase that the
// prevOi>0 percentage simply can't express. We surface it as both ΔOI chips
// when the fresh OI clears the "big OI" bar, so 0→noise (e.g. 0→3) doesn't
// trip it. Reusing BIG_OI keeps this on the same notability scale as the rest
// of the tracker rather than inventing a new magic number.
const NEW_OI_FROM_ZERO_FLOOR = BIG_OI;

// Gamma squeeze rule thresholds (made explicit for tuning). Rule 1's band
// and ratio (a 0-10% OTM call strike at 1.5x the average of its nearby
// strikes) live in lib/gamma-squeeze.mjs.
//   CP_RATIO_HOT: call/put OI ratio that fires rule 2.
//   VOL_OVER_OI_HOT: Vol/OI on the top call wall strike that fires
//     rule 3. Spec says "Vol >> OI (Vol 1.5x+ higher than OI)".
//   NEAR_WALL_PCT: how close spot has to be to an overhead call wall for
//     rule 4 to fire.
//   GAMMA_FLAG_MIN: score at which we set ticker.flagged = true. Spec
//     says 4 or 5 = strong potential setup.
const CP_RATIO_HOT = 2.0;
const VOL_OVER_OI_HOT = 1.5;
const NEAR_WALL_PCT = 0.075;
const GAMMA_FLAG_MIN = 4;

// A successful Yahoo response is not sufficient publication evidence by
// itself: schema regressions can leave most otherwise-valid chains with no OI
// to surface. Require at least one surfaced ticker for every four fetched
// tickers before replacing the last-good tracker/history. This remains useful
// with OI_SCAN_LIMIT because it is ratio-based (the first ticker is SPY), not a
// hard minimum sized for the production universe.
const MIN_SURFACED_COVERAGE_RATE = 0.25;

// Rolling-history retention. Each snapshot stores per-strike OI for every
// in-band contract across every ticker (~3 MB/snapshot), and the file is
// COMMITTED twice a day — every byte here lives in git history forever (it
// had reached 18 MB at 6 snapshots). The ΔOI baseline only ever needs the
// most recent PRIOR-DAY snapshot (findPreviousDaySnapshot), so 4 snapshots
// = today's two + yesterday's two — one full spare day of headroom for a
// missed dispatch.
const HISTORY_FILE = "oi-history.json";
const HISTORY_MAX_SNAPSHOTS = 4;
const MARKET_STRUCTURE_FILE = "market-structure.json";

async function loadMarketStructure() {
  try {
    const raw = await readFile(resolve(DATA_DIR, MARKET_STRUCTURE_FILE), "utf8");
    const parsed = JSON.parse(raw);
    return parsed?.bySymbol && typeof parsed.bySymbol === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// Politeness between Yahoo expiration fetches per ticker. Same delay
// scan-unusual.mjs uses.
const POLITENESS_MS = 250;

// Retry budget mirrors scan-unusual.mjs — Yahoo intermittently 401s
// GitHub Actions runner IPs ("Host not in allowlist") and benefits from
// a quick re-try at increasing backoff before giving up on a ticker.
const FETCH_RETRIES = 3;
const FETCH_BACKOFF_MS = [1000, 3000, 8000];
const YAHOO_CALL_TIMEOUT_MS = 12000;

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

// YYYY-MM-DD in America/New_York. Used to find the previous trading-day
// snapshot in history — we want "the most recent snapshot whose etDate is
// strictly earlier than today's", which is always yesterday's EOD when
// both scans ran.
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

// Heuristic for the scan label. Pre-market run sits in 6–10 ET, EOD run
// sits in 16–22 ET. Anything else (manual / out-of-band) is tagged
// "manual" so it doesn't get misclassified.
function classifyScan(date) {
  const etHour = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hour12: false })
      .format(date)
      .replace(/[^0-9]/g, ""),
  );
  if (etHour >= 6 && etHour < 10) return "premarket";
  if (etHour >= 16 && etHour < 22) return "eod";
  return "manual";
}

async function loadOiHistory() {
  try {
    const raw = await readFile(resolve(DATA_DIR, HISTORY_FILE), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.snapshots)) return parsed;
    return { snapshots: [] };
  } catch {
    return { snapshots: [] };
  }
}

// The ΔOI baseline: the newest snapshot from an earlier TRADING day (a
// weekend or holiday scan carries the same settled OI as the next morning,
// so comparing with it read ~0 everywhere the day after Labor Day 2026).
// See lib/oi-baseline.mjs; falls back to the newest earlier-date snapshot.
function findPreviousDaySnapshot(history, todayKey) {
  return previousDaySnapshot(history, todayKey);
}

// Compresses a prior snapshot into a Map keyed by contract identity so
// per-strike ΔOI lookups stay O(1) in the hot loop.
function buildPrevOiLookup(snap) {
  if (!snap || !Array.isArray(snap.contracts)) return null;
  const map = new Map();
  for (const h of snap.contracts) {
    if (h.symbol == null || h.strike == null || h.expSec == null || !h.side) continue;
    map.set(`${h.symbol}|${h.side}|${h.strike}|${h.expSec}`, {
      oi: h.oi ?? 0,
    });
  }
  return map;
}

// Pulls today's unusual-flow file so rule 5 of the gamma score can read
// "aggressive ask buying" for a ticker. Soft-fails: missing or corrupt
// file just disables the rule.
// maxAgeDays bounds staleness: the pre-market run reading the PRIOR session's
// flow is coherent (ΔOI reflects that session too), but with no bound a
// week-old file (flow workflow down over a long weekend/outage) kept feeding
// rule 5 a +1 "today's flow" vote indefinitely.
async function loadUnusualForFlow(todayKey, maxAgeDays = 4) {
  try {
    const raw = await readFile(resolve(DATA_DIR, "unusual.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.tickers)) {
      const scanKey = etDateKey(parsed.scannedAt);
      if (scanKey && todayKey) {
        const age = Math.round((Date.parse(todayKey) - Date.parse(scanKey)) / 86400000);
        if (age > maxAgeDays) return null;
      }
      return parsed;
    }
  } catch {}
  return null;
}

// Returns symbol -> aggressive call-flow records. Rule 5 later requires the
// flow to align with the actual call-wall strike/expiry; a random call sweep
// elsewhere on the ticker is not confirmation of that wall.
function buildAskCallFlowLookup(unusual) {
  const map = new Map();
  if (!unusual) return map;
  for (const t of unusual.tickers || []) {
    for (const c of t.contracts || []) {
      const tape = String(c?.tape || "").toLowerCase();
      const premium = Number(c?.deltaPremium ?? c?.premium);
      if (
        c?.side !== "call" ||
        (tape !== "ask" && tape !== "abv") ||
        !(premium >= 25000) ||
        !(Number(c.strike) > 0) ||
        !(Number(c.expSec) > 0)
      ) continue;
      if (!map.has(t.symbol)) map.set(t.symbol, []);
      map.get(t.symbol).push({
        strike: Number(c.strike),
        expSec: Number(c.expSec),
        premium,
      });
    }
  }
  return map;
}

function hasWallAlignedAskFlow(records, callWall) {
  if (!callWall || !Array.isArray(records)) return false;
  return records.some((r) =>
    r.expSec === callWall.expSec &&
    Math.abs(r.strike - callWall.strike) / callWall.strike <= 0.03);
}

// Fetches the front-N expirations for a ticker and returns every in-band
// contract (calls + puts, both sides, every strike). Mirrors the scan-
// unusual.mjs pattern: pull the first expiration via the bare options()
// call, then iterate the remaining expirationDates with explicit { date }.
async function fetchTickerChain(symbol) {
  const first = await fetchOptionsWithRetry(symbol);
  const spot = first.quote?.regularMarketPrice ?? first.quote?.postMarketPrice ?? first.quote?.preMarketPrice;
  if (!(Number.isFinite(spot) && spot > 0)) return null;
  const marketState = first.quote?.marketState ?? null;
  const minK = spot * (1 - STRIKE_BAND);
  const maxK = spot * (1 + STRIKE_BAND);
  const inBand = (c) => c.strike != null && c.strike >= minK && c.strike <= maxK;

  const expirationDates = Array.isArray(first.expirationDates) ? first.expirationDates : [];
  // The next two week-end expirations and the next monthly, by date
  // (lib/scan-expirations.mjs): the first two on the list are thin Monday and
  // Wednesday dailies on the biggest names. Expirations that settled at the
  // 16:00 ET close are dropped, so the EOD scan never reads a dead 0DTE chain.
  const expirations = pickScanExpirations(expirationDates);

  const contracts = [];
  const ingest = (entry, expSec) => {
    for (const c of entry.calls || []) {
      if (!inBand(c)) continue;
      contracts.push({
        symbol,
        side: "call",
        strike: c.strike,
        expSec,
        oi: c.openInterest ?? 0,
        vol: c.volume ?? 0,
        last: c.lastPrice ?? null,
        bid: c.bid ?? null,
        ask: c.ask ?? null,
        iv: c.impliedVolatility ?? null,
      });
    }
    for (const c of entry.puts || []) {
      if (!inBand(c)) continue;
      contracts.push({
        symbol,
        side: "put",
        strike: c.strike,
        expSec,
        oi: c.openInterest ?? 0,
        vol: c.volume ?? 0,
        last: c.lastPrice ?? null,
        bid: c.bid ?? null,
        ask: c.ask ?? null,
        iv: c.impliedVolatility ?? null,
      });
    }
  };

  // first.options[0] is the chain for expirationDates[0] — which may now be
  // an expired or daily one we do not read. Only ingest it directly when it
  // matches a live expiration; otherwise re-fetch the first LIVE expiration so
  // the expired chain never enters the snapshot.
  const firstEntry = first.options?.[0];
  const firstExpSec = firstEntry?.expirationDate
    ? Math.round(new Date(firstEntry.expirationDate).getTime() / 1000)
    : null;
  const firstIsLive =
    firstExpSec != null &&
    expirations.some((d) => Math.round(d.getTime() / 1000) === firstExpSec);
  if (firstEntry && firstExpSec && firstIsLive) {
    ingest(firstEntry, firstExpSec);
  } else if (expirations[0]) {
    await sleep(POLITENESS_MS);
    try {
      const r0 = await fetchOptionsWithRetry(symbol, { date: expirations[0] });
      const e0 = r0.options?.[0];
      if (e0) {
        const e0Sec = e0.expirationDate
          ? Math.round(new Date(e0.expirationDate).getTime() / 1000)
          : Math.round(expirations[0].getTime() / 1000);
        ingest(e0, e0Sec);
      }
    } catch (err) {
      console.log(`    · ${symbol} first live expiration fetch failed: ${err.message}`);
    }
  }

  for (let i = 1; i < expirations.length; i++) {
    const d = expirations[i];
    await sleep(POLITENESS_MS);
    try {
      const r = await fetchOptionsWithRetry(symbol, { date: d });
      const entry = r.options?.[0];
      if (!entry) continue;
      const expSec = entry.expirationDate
        ? Math.round(new Date(entry.expirationDate).getTime() / 1000)
        : Math.round(d.getTime() / 1000);
      ingest(entry, expSec);
    } catch (err) {
      console.log(`    · ${symbol} expiration ${d.toISOString().slice(0, 10)} failed: ${err.message}`);
    }
  }

  // Yahoo can return a quote and expiration metadata while silently omitting
  // every contract row (API/schema outage). Count that ticker as a fetch
  // failure so the systemic-success guard can preserve last-good data. A real
  // chain whose contracts all have zero OI still succeeds here; OI is an
  // output/surfacing concern below, not a transport-validity requirement.
  if (!contracts.length) return null;
  return { symbol, spot, marketState, contracts };
}

// % distance from spot, signed. Calls: positive = OTM (strike above spot).
// Puts: positive = OTM (strike below spot). Stored as a fraction
// (0.034 = 3.4%) so the UI can format consistently.
function otmPct(side, strike, spot) {
  if (!(spot > 0) || strike == null) return null;
  return side === "call" ? (strike - spot) / spot : (spot - strike) / spot;
}

// Enriches each contract with rendering fields. Pure transform, no
// network. `prevOiLookup` is from yesterday's EOD; null on cold start.
function decorateContract(c, spot, prevOiLookup) {
  const key = `${c.symbol}|${c.side}|${c.strike}|${c.expSec}`;
  const prev = prevOiLookup ? prevOiLookup.get(key) : null;
  const prevOi = prev?.oi ?? null;
  const oiDelta = prevOi != null ? c.oi - prevOi : null;
  const oiDeltaPct = prevOi != null && prevOi > 0 ? oiDelta / prevOi : null;
  // 0 → big book: the percentage above is null (can't divide by 0), so flag
  // it explicitly off the absolute fresh OI instead of dropping the signal.
  const freshFromZero = prevOi === 0 && c.oi >= NEW_OI_FROM_ZERO_FLOOR;
  const volOiRatio = c.oi > 0 ? c.vol / c.oi : null;
  const fromSpot = otmPct(c.side, c.strike, spot);
  return {
    ...c,
    prevOi,
    oiDelta,
    oiDeltaPct: oiDeltaPct != null ? Math.round(oiDeltaPct * 1000) / 1000 : null,
    volOiRatio: volOiRatio != null ? Math.round(volOiRatio * 100) / 100 : null,
    fromSpotPct: fromSpot != null ? Math.round(fromSpot * 1000) / 1000 : null,
    flagOiBig: c.oi >= BIG_OI,
    flagOiDelta30: freshFromZero || (oiDeltaPct != null && oiDeltaPct >= DELTA_OI_PCT_NEW),
    flagOiDelta100: freshFromZero || (oiDeltaPct != null && oiDeltaPct >= DELTA_OI_PCT_AGGR),
  };
}

// Top-N strikes by absolute OI across calls + puts mixed. Ties broken
// by side (call before put) then by lower strike — stable and
// deterministic.
function pickTopStrikes(contracts) {
  return contracts
    .slice()
    .sort((a, b) => {
      if (b.oi !== a.oi) return b.oi - a.oi;
      if (a.side !== b.side) return a.side === "call" ? -1 : 1;
      return a.strike - b.strike;
    })
    .slice(0, TOP_STRIKES);
}

// Call / put walls: the largest OI on the right side of the price and within
// 10% of it (oiWall in lib/gamma-squeeze.mjs, since 2026-11-22).

// Sum OI on one side across the full short-dated chain.
function sumOi(contracts, side) {
  let total = 0;
  for (const c of contracts) if (c.side === side) total += c.oi;
  return total;
}

// Computes the gamma squeeze score for one ticker. Returns
// { score, reasons[] } where reasons is the user-facing breakdown of
// which rules fired. Pure function — no I/O.
function computeGammaScore({ contracts, spot, callWall, callOiTotal, putOiTotal, askCallFlow }) {
  const reasons = [];
  let score = 0;

  // Rule 1: heavy call OI at a strike 0-10% OTM, this/next week (the extra
  // monthly is left out, so the rule reads the same two weeks as before), that
  // stands out against its neighboring strikes in the same expiration
  // (at least CONCENTRATED_RATIO x their average and BIG_OI; see
  // lib/gamma-squeeze.mjs, 2026-11-17). Until then it compared with the
  // average of every strike in the +/-60% band, which the far strikes dragged
  // down, so it fired for almost every stock. The HEAVIEST qualifying strike
  // is named (NVDA 2026-11-06: the nearest one disagreed with the $200 wall).
  const nearSec = Date.now() / 1000 + NEAR_EXPIRY_DAYS * 86400;
  const concentrated = concentratedNearMoneyCall(contracts.filter((c) => c.expSec <= nearSec), spot, { bigOi: BIG_OI });
  if (concentrated) {
    const c = concentrated.contract;
    score += 1;
    reasons.push({
      rule: "concentrated",
      label: `Heavy call OI at $${c.strike} (${(concentrated.otm * 100).toFixed(1)}% OTM${concentrated.ratio != null ? `, ${concentrated.ratio.toFixed(1)}× the nearby strikes` : ""})`,
    });
  }

  // Rule 2: call / put OI ratio ≥ CP_RATIO_HOT.
  const cpRatio = putOiTotal > 0 ? callOiTotal / putOiTotal : (callOiTotal > 0 ? Infinity : 0);
  if (cpRatio >= CP_RATIO_HOT) {
    score += 1;
    reasons.push({
      rule: "cp_ratio",
      label: `C/P OI ratio ${isFinite(cpRatio) ? cpRatio.toFixed(2) : "∞"}:1`,
    });
  }

  // Rule 3: today's call volume on the call wall strike "much greater"
  // than its OI. Only meaningful on the EOD scan — in pre-market the
  // session hasn't started, so vol = 0 and this rule never fires.
  if (callWall && callWall.oi > 0) {
    const ratio = callWall.vol / callWall.oi;
    if (ratio >= VOL_OVER_OI_HOT) {
      score += 1;
      reasons.push({
        rule: "vol_over_oi",
        label: `Call wall Vol/OI ${ratio.toFixed(2)}× (Vol ${callWall.vol.toLocaleString()})`,
      });
    }
  }

  // Rule 4: an overhead call wall is within NEAR_WALL_PCT of spot. A wall
  // already below price is not an approaching squeeze trigger.
  if (callWall && spot > 0 && callWall.strike >= spot) {
    const distance = (callWall.strike - spot) / spot;
    if (distance <= NEAR_WALL_PCT) {
      score += 1;
      reasons.push({
        rule: "near_wall",
        label: `Spot ${(distance * 100).toFixed(1)}% from call wall $${callWall.strike}`,
      });
    }
  }

  // Rule 5: unusual.json has material ask-side call flow on the same expiry
  // and within 3% of the call-wall strike. This avoids crediting unrelated
  // far-away call activity on the same ticker.
  if (askCallFlow) {
    score += 1;
    reasons.push({
      rule: "ask_sweeps",
      label: "Material ask-side call flow aligned to the call wall",
    });
  }

  return { score, reasons };
}

async function main() {
  const scannedAtDate = new Date();
  const scannedAt = scannedAtDate.toISOString();
  const todayKey = etDateKey(scannedAt);
  const scanType = classifyScan(scannedAtDate);
  const scanPurpose = scanType === "premarket"
    ? "settled-oi"
    : scanType === "eod"
      ? "eod-volume-positioning"
      : "manual";

  const history = await loadOiHistory();
  const prevSnap = findPreviousDaySnapshot(history, todayKey);
  const prevOiLookup = buildPrevOiLookup(prevSnap);
  const baselineEtDate = prevSnap?.etDate ?? null;

  const unusual = await loadUnusualForFlow(todayKey);
  const askCallFlow = buildAskCallFlowLookup(unusual);
  const marketStructure = await loadMarketStructure();

  // OI_SCAN_LIMIT env var caps the universe to the first N tickers —
  // useful for local smoke tests and CI dry runs without hitting Yahoo
  // for the full ~137 symbols. Unset in production. Parse defensively: a
  // value of "0" / non-numeric must NOT collapse the universe to zero
  // tickers (which would skip the success-rate guard below and commit an
  // empty oi-tracker.json + poison the ΔOI baseline) — treat it as "no cap".
  const scanLimit = Number(process.env.OI_SCAN_LIMIT);
  const SCAN_TICKERS = Number.isFinite(scanLimit) && scanLimit > 0
    ? TICKERS.slice(0, scanLimit)
    : TICKERS;

  console.log(
    `Scanning ${SCAN_TICKERS.length} tickers for near-term OI (${scanType} scan, ` +
      (prevOiLookup ? `ΔOI baseline: ${baselineEtDate}` : "no prior-day baseline yet") +
      ", " + (unusual ? `${askCallFlow.size} tickers with material ask-side call flow` : "no unusual.json available") +
      ")…",
  );

  const tickerRows = [];
  const historyContracts = [];
  let firstMarketState = null;
  let scannedCount = 0;
  let failedCount = 0;
  let flaggedCount = 0;

  for (const symbol of SCAN_TICKERS) {
    try {
      const result = await fetchTickerChain(symbol);
      if (!result) {
        failedCount++;
        continue;
      }
      scannedCount++;
      if (!firstMarketState && result.marketState) firstMarketState = result.marketState;

      const decorated = result.contracts.map((c) => decorateContract(c, result.spot, prevOiLookup));

      // History persists every in-band contract's raw OI so the next scan
      // can compute ΔOI for any strike, not just the top 12 we surface
      // today. OI only — the baseline lookup (decorateContract) never reads
      // prior vol, and this file is committed to git twice a day, so every
      // extra field costs repo history forever (it had grown to 18 MB).
      for (const c of result.contracts) {
        if (c.oi > 0 || c.vol > 0) {
          historyContracts.push({
            symbol: c.symbol,
            side: c.side,
            strike: c.strike,
            expSec: c.expSec,
            oi: c.oi,
          });
        }
      }

      const callWall = oiWall(decorated, "call", result.spot);
      const putWall = oiWall(decorated, "put", result.spot);
      const callOiTotal = sumOi(decorated, "call");
      const putOiTotal = sumOi(decorated, "put");
      const cpRatio = putOiTotal > 0 ? callOiTotal / putOiTotal : (callOiTotal > 0 ? Infinity : 0);

      const { score, reasons } = computeGammaScore({
        contracts: decorated,
        spot: result.spot,
        callWall,
        callOiTotal,
        putOiTotal,
        askCallFlow: hasWallAlignedAskFlow(askCallFlow.get(symbol), callWall),
      });

      const topStrikes = pickTopStrikes(decorated).map(stripStrike);
      const totalOi = callOiTotal + putOiTotal;

      // Skip tickers with no surfaced OI — these are typically newly-
      // listed names with no chain activity in the scanned
      // expirations. They'd render as empty rows and add noise.
      if (totalOi === 0) {
        console.log(`  · ${symbol} — no OI in the scanned expirations`);
        continue;
      }

      const flagged = score >= GAMMA_FLAG_MIN;
      if (flagged) flaggedCount++;

      tickerRows.push({
        symbol: result.symbol,
        spot: result.spot,
        callWall: callWall ? { strike: callWall.strike, oi: callWall.oi, expSec: callWall.expSec } : null,
        putWall: putWall ? { strike: putWall.strike, oi: putWall.oi, expSec: putWall.expSec } : null,
        cpRatio: isFinite(cpRatio) ? Math.round(cpRatio * 100) / 100 : null,
        callOiTotal,
        putOiTotal,
        score,
        flagged,
        reasons,
        // FINRA short interest is a delayed secondary squeeze context. It is
        // intentionally excluded from the 0–5 gamma score, whose five rules
        // remain purely near-term options-positioning evidence.
        shortInterest: marketStructure?.bySymbol?.[symbol]?.shortInterest || null,
        strikes: topStrikes,
      });

      const status = flagged ? "⚠" : "·";
      console.log(`  ${status} ${symbol} — score ${score}/5, C/P ${isFinite(cpRatio) ? cpRatio.toFixed(2) : "∞"}, top strike $${topStrikes[0]?.strike ?? "—"}`);
    } catch (err) {
      failedCount++;
      console.log(`  ✗ ${symbol} — ${err.message}`);
    }
    await sleep(POLITENESS_MS);
  }

  // Abort before writing if a systemic fetch failure (e.g. Yahoo IP-blocking the
  // runner — see CLAUDE.md) means almost nothing came back. Writing now would
  // commit an empty oi-tracker.json (blanking the Gamma Squeeze tab) and push an
  // empty snapshot into oi-history.json, poisoning the next run's ΔOI baseline.
  // Exiting non-zero fails the workflow step so the commit never runs and the
  // last-good files stay — mirrors build.mjs's MIN_SUCCESS_RATE guard.
  const MIN_SCAN_SUCCESS_RATE = 0.5;
  const attempted = scannedCount + failedCount;
  // `!attempted` also aborts the degenerate empty-universe case (e.g. a bad
  // OI_SCAN_LIMIT) so it can never write an empty tracker + poison history.
  if (!attempted || scannedCount / attempted < MIN_SCAN_SUCCESS_RATE) {
    console.error(
      `Only ${scannedCount}/${attempted} tickers fetched (${((scannedCount / attempted) * 100).toFixed(0)}% < ${MIN_SCAN_SUCCESS_RATE * 100}%) — likely a systemic Yahoo block. Leaving last-good OI data in place.`,
    );
    process.exit(1);
  }

  // A schema change can preserve contract rows while zeroing/omitting OI
  // throughout the universe. Do not publish an empty or systemically sparse
  // tracker, nor append an unusable baseline snapshot. The ratio scales down
  // with OI_SCAN_LIMIT; a one-ticker SPY smoke scan simply requires SPY to
  // produce one surfaced row.
  const surfacedCoverage = scannedCount > 0 ? tickerRows.length / scannedCount : 0;
  if (
    tickerRows.length === 0 ||
    historyContracts.length === 0 ||
    surfacedCoverage < MIN_SURFACED_COVERAGE_RATE
  ) {
    console.error(
      `Only ${tickerRows.length}/${scannedCount} fetched tickers produced usable OI ` +
        `(${(surfacedCoverage * 100).toFixed(0)}% < ${MIN_SURFACED_COVERAGE_RATE * 100}%), ` +
        `with ${historyContracts.length} history contracts — leaving last-good OI data in place.`,
    );
    process.exit(1);
  }

  // A morning when the provider skipped its update serves the day before's
  // numbers again. Then there is no change to show: blank ΔOI and its chips
  // instead of calling every strike unchanged (lib/oi-baseline.mjs).
  const oiSettled = oiSettledRead({ history, baseline: prevOiLookup ? prevSnap : null, contracts: historyContracts, todayKey });
  if (oiSettled.updated === false) {
    for (const row of tickerRows) {
      for (const s of row.strikes) Object.assign(s, { prevOi: null, oiDelta: null, oiDeltaPct: null, flagOiDelta30: false, flagOiDelta100: false });
    }
    console.log(`⚠ open interest has not updated since ${oiSettled.since}: ${oiSettled.unchanged} of ${oiSettled.shared} shared contracts carry the same number. ΔOI left blank.`);
  } else if (oiSettled.sessions > 1) {
    console.log(`  · ΔOI covers ${oiSettled.sessions} sessions (since ${oiSettled.baselineDate}).`);
  }

  // Sort tickers: flagged first (highest score), then by score desc,
  // then by total OI desc. Gives the UI a sensible default order.
  tickerRows.sort((a, b) => {
    if (a.flagged !== b.flagged) return a.flagged ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return (b.callOiTotal + b.putOiTotal) - (a.callOiTotal + a.putOiTotal);
  });

  const payload = {
    scannedAt,
    scanType,
    scanPurpose,
    // Providers publish open interest as a settled T+1 field. The evening
    // pass refreshes session volume/Vol-OI context, not today's net new OI.
    deltaOiFresh: scanType === "premarket" && oiSettled.updated !== false,
    oiSettled,
    sessionVolumeFresh: scanType === "eod",
    etDate: todayKey,
    baselineEtDate: oiSettled.baselineDate ?? baselineEtDate,
    marketState: firstMarketState,
    summary: {
      tickerCount: tickerRows.length,
      flaggedCount,
      scanned: scannedCount,
      failed: failedCount,
      hadBaseline: !!prevOiLookup,
    },
    tickers: tickerRows,
  };

  await mkdir(DATA_DIR, { recursive: true });
  const outPath = resolve(DATA_DIR, "oi-tracker.json");
  await writeFile(outPath, JSON.stringify(payload), "utf8");
  console.log(
    `wrote ${outPath} — ${tickerRows.length} ticker${tickerRows.length === 1 ? "" : "s"}, ${flaggedCount} flagged (score ≥ ${GAMMA_FLAG_MIN})`,
  );

  history.snapshots.push({
    scannedAt,
    etDate: todayKey,
    scanType,
    scanPurpose,
    oiFrom: oiSettled.since,
    contracts: historyContracts,
  });
  history.snapshots = history.snapshots.slice(-HISTORY_MAX_SNAPSHOTS);
  const historyPath = resolve(DATA_DIR, HISTORY_FILE);
  await writeFile(historyPath, JSON.stringify(history), "utf8");
  console.log(
    `wrote ${historyPath} — ${history.snapshots.length}/${HISTORY_MAX_SNAPSHOTS} snapshot${history.snapshots.length === 1 ? "" : "s"} retained, ${historyContracts.length} contracts in this snapshot`,
  );
}

// Trim a decorated contract down to the fields the UI actually renders.
// Keeps the payload tight — the full per-strike chain would otherwise be
// included on every commit and bloat the data file.
function stripStrike(c) {
  return {
    side: c.side,
    strike: c.strike,
    expSec: c.expSec,
    oi: c.oi,
    vol: c.vol,
    iv: c.iv,
    prevOi: c.prevOi,
    oiDelta: c.oiDelta,
    oiDeltaPct: c.oiDeltaPct,
    volOiRatio: c.volOiRatio,
    fromSpotPct: c.fromSpotPct,
    flagOiBig: c.flagOiBig,
    flagOiDelta30: c.flagOiDelta30,
    flagOiDelta100: c.flagOiDelta100,
  };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
