// Data source health (2026-11-08): what each outside source delivered, from
// the payloads the bake already writes.
//
// Every fetcher in the bake degrades gracefully: a failed read carries the
// last-good copy forward and marks it `stale` (or `aged`, `carriedForward`),
// so the site never blanks, but a parser that quietly broke shows up only as
// a carry-forward that never ends. This module reads each source's payload
// after the bake, records the newest observation it holds and how much of it
// is carried, keeps 60 days of those states, and flags a source whose
// carry-forward streak has reached three days. The Update Checker shows the
// table; nothing here fetches, retries or changes a payload.
//
// Pure except the two file helpers. No network, no AI.

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export const SOURCE_HEALTH_KEY = "source-health.json";
export const SOURCE_HEALTH_VERSION = 1;
export const SOURCE_HEALTH_KEEP_DAYS = 60;
// A carry-forward streak this long is a check to make, not a bad day.
export const SOURCE_REVIEW_STREAK = 3;
// How old the newest observation may be before a source reads "aged", by
// how often the source publishes. Daily sources get a long weekend plus a
// holiday; quarterly filings a full reporting lag.
export const SOURCE_AGE_HOURS = Object.freeze({ hourly: 30, daily: 96, weekly: 240, monthly: 45 * 24, quarterly: 120 * 24 });

// Each outside source and the payload that shows what it delivered. The
// readers below are generic: they look for the newest dated observation and
// the bake's own stale / aged / carriedForward markers at any depth.
export const SOURCES = Object.freeze([
  { id: "yahoo-chains", label: "Option chains and daily bars", provider: "Yahoo Finance", key: "manifest.json", cadence: "daily" },
  { id: "yahoo-quotes", label: "Live quotes (heatmap)", provider: "Yahoo Finance", key: "heatmap.json", cadence: "hourly", builtAtCounts: true },
  { id: "yahoo-global", label: "Overnight markets sweep", provider: "Yahoo Finance", key: "correlations.json", cadence: "daily" },
  { id: "unusual-flow", label: "Unusual options flow scan", provider: "Yahoo Finance", key: "unusual.json", cadence: "hourly" },
  { id: "oi-tracker", label: "Open-interest tracker", provider: "Yahoo Finance", key: "oi-tracker.json", cadence: "daily", check: "oi-settled" },
  { id: "macro-levels", label: "Yields, dollar, VIX, inflation", provider: "Yahoo Finance / FRED / BLS", key: "macro.json", cadence: "daily" },
  { id: "fed-liquidity", label: "Fed liquidity line", provider: "FRED", key: "macro-history.json", path: "liquidity", cadence: "weekly" },
  { id: "fedwatch", label: "Fed funds futures", provider: "CME via Yahoo", key: "fedwatch-history.json", cadence: "daily" },
  { id: "rfr", label: "3-month T-bill rate", provider: "US Treasury / FRED", key: "rfr-history.json", cadence: "daily" },
  { id: "fear-greed", label: "Fear & Greed", provider: "CNN", key: "fear-greed.json", cadence: "daily" },
  { id: "calendar", label: "Macro and earnings calendar", provider: "BLS / FRED / Fed / Nasdaq", key: "calendar.json", cadence: "daily" },
  { id: "treasury-auctions", label: "Treasury auction results", provider: "Fiscal Data", key: "treasury-auctions.json", cadence: "daily" },
  { id: "commodities", label: "Commodities", provider: "Yahoo / FRED / World Bank / scrapes", key: "commodities.json", cadence: "daily" },
  { id: "ai-capex", label: "AI CapEx", provider: "SEC XBRL", key: "ai-capex.json", cadence: "quarterly" },
  // Dated by the newest flagged headline, and a quiet week has none: two weeks
  // without a flagged raise is normal, not a stalled source (2026-11-22).
  { id: "capital-raises", label: "Capital raises", provider: "SEC XBRL", key: "capital-raises.json", cadence: "daily", maxAgeHours: 14 * 24 },
  { id: "ipo-credit", label: "IPOs, bond issuance, credit", provider: "stockanalysis / EDGAR / SIFMA / FRED / NY Fed", key: "ipo-credit.json", cadence: "monthly" },
  { id: "pending-buyouts", label: "Pending buyouts", provider: "ditat.io / Yahoo news", key: "pending-buyouts.json", cadence: "daily" },
  { id: "f13", label: "13F holdings and Form 4", provider: "SEC EDGAR", key: "13f.json", cadence: "quarterly" },
  { id: "leverage-distress", label: "Hot funds and pledges", provider: "SEC EDGAR", key: "leverage-distress.json", cadence: "daily" },
  { id: "news", label: "News feeds", provider: "issuer feeds / RSS", key: "news-feed.json", cadence: "daily" },
  { id: "narratives", label: "Market narratives", provider: "Gemini", key: "trends.json", cadence: "daily" },
  { id: "briefs", label: "Brief", provider: "Gemini", key: "briefs.json", cadence: "daily" },
  { id: "earnings-history", label: "Earnings dates and prints", provider: "Yahoo Finance", key: "earnings-history.json", cadence: "daily" },
  { id: "earnings-calls", label: "Earnings call transcripts", provider: "Motley Fool / MarketBeat", key: "earnings-calls.json", cadence: "weekly" },
  { id: "bottom-tracker", label: "Credit spreads (Bottom tracker)", provider: "FRED", key: "bottom-tracker.json", cadence: "daily" },
  // Dated by the last session each market download confirmed (`confirmedThrough`
  // in the records); the cache had no observation dates of its own, so it read
  // ok however old it was (2026-11-22).
  { id: "historical-sources", label: "Long index and FRED history", provider: "Yahoo Finance / FRED", key: "historical-source-history.json", path: "records", cadence: "daily", obsKeys: ["confirmedThrough"], zeroOk: true, unchangedOk: true },
  // Both World Gold Council charts are dated by quarter end. A quarter shows
  // up about six weeks after it ends, so the newest point is up to ~140 days
  // old just before the next one (2026-12-28: an 80-day limit called September
  // data late from December 19, with nothing newer published).
  { id: "central-bank-gold", label: "Central bank gold", provider: "World Gold Council / IMF", key: "central-bank-gold.json", cadence: "quarterly", maxAgeHours: 140 * 24 },
  { id: "overnight-preopen", label: "Pre-open call", provider: "Yahoo Finance", key: "overnight-preopen.json", cadence: "daily" },
  // The 19:00 ET read of after-close reporters (2026-12-22). Many evenings have
  // no after-close reporter, so its counts are often all zero and unchanged.
  { id: "earnings-after-hours", label: "After-hours earnings read", provider: "Yahoo Finance", key: "earnings-after-hours.json", path: "latest", cadence: "daily", obsKeys: ["capturedAtIso"], zeroOk: true, unchangedOk: true },
  { id: "ram-prices", label: "RAM prices", provider: "TrendForce / WhereIsMyRam", key: "ram-prices.json", cadence: "weekly" },
  // Most GPU lanes are published list prices, so a week's median lane change is
  // often exactly 0 for every model (2026-11-27: all four providers fresh, every
  // change7dPct 0). That is a quiet market, not a broken feed.
  { id: "accelerator-prices", label: "GPU cloud prices", provider: "Vast / CoreWeave / Runpod / Lambda", key: "accelerator-prices.json", cadence: "weekly", zeroFieldsOk: ["change7dPct", "change30dPct"] },
  { id: "search-interest", label: "Search interest", provider: "Google Trends", key: "search-interest.json", cadence: "weekly" },
  // These two are dated by the session they cover (the prior session), so a
  // Friday read is still newest all Tuesday after a Monday holiday.
  { id: "crowd-short-volume", label: "Short sale volume", provider: "FINRA Reg SHO", key: "crowd.json", path: "shortVolume", cadence: "daily", maxAgeHours: 5 * 24 },
  { id: "crowd-put-call", label: "Put/call ratios", provider: "Cboe", key: "crowd.json", path: "putCall", cadence: "daily", maxAgeHours: 5 * 24 },
  // crowd-borrow (IBKR) left the list 2026-11-13: the read is off by default
  // (lib/crowd/borrow.mjs), so it is not a source the site depends on.
  // Two reports a week since 2026-12-16 (Monday positions on Wednesday,
  // Wednesday positions on Friday), so the newest report is about a week old
  // just before a release; the limit leaves room for a holiday or a late one.
  { id: "crowd-cot", label: "Commitments of Traders", provider: "CFTC", key: "crowd.json", path: "cot", cadence: "weekly", maxAgeHours: 15 * 24 },
  { id: "crowd-reddit", label: "Reddit mentions", provider: "ApeWisdom", key: "crowd.json", path: "reddit", cadence: "daily" },
  { id: "crowd-wikipedia", label: "Wikipedia page views", provider: "Wikimedia", key: "crowd.json", path: "wikipedia", cadence: "daily" },
  // crowd-lev-flows left the list 2026-11-22: off by default
  // (lib/crowd/lev-flows.mjs), Yahoo stopped sending the figures it needs.
  { id: "crowd-stocktwits", label: "Stocktwits watchers and trending", provider: "Stocktwits", key: "crowd.json", path: "stocktwits", cadence: "daily" },
  { id: "crowd-margin-debt", label: "Margin debt", provider: "FINRA", key: "crowd.json", path: "marginDebt", cadence: "monthly" },
  { id: "crowd-kalshi", label: "Kalshi odds", provider: "Kalshi", key: "crowd.json", path: "kalshi", cadence: "daily" },
  { id: "crowd-perps", label: "Stock perpetuals", provider: "Hyperliquid", key: "crowd.json", path: "perps", cadence: "daily" },
  { id: "prediction-kalshi", label: "Prediction market odds", provider: "Kalshi", key: "prediction-odds.json", path: "venues.kalshi", cadence: "daily", check: "errors" },
  { id: "prediction-polymarket", label: "Prediction market odds", provider: "Polymarket", key: "prediction-odds.json", path: "venues.polymarket", cadence: "daily", check: "errors" },
  { id: "federal-register", label: "Federal Register rules and orders", provider: "Federal Register", key: "policy-news.json", path: "fr", cadence: "daily" },
  // Filing red flags (2026-12-22, lib/filing-flags.mjs): each covered
  // company's newest 10-Q / 10-K, read once per report. Counted over the
  // companies tried so far, so the first days' backfill is not a fault.
  { id: "filing-flags", label: "Red flags in SEC reports", provider: "SEC EDGAR", key: "filing-flags-state.json", path: "health", cadence: "daily", obsOnly: ["lastOkAt"], countOk: true, unchangedOk: true, zeroOk: true, check: "answered", answered: { ok: "read", of: "tried", status: "status" } },
  // Dated only by the last day any stock was read (`lastOkDate`); `date` and
  // `health.ranAt` are the last attempt, not an observation. A block whose
  // `coverage` reads "low" or "none" (under half the covered stocks with a
  // fresh read) is partial: on 2026-11-23 four of 64 were read and this row
  // still said ok.
  // GDELT refuses GitHub's runners (HTTP 429 after two calls since
  // 2026-11-25); the engines read Mingstreet's own headline counts instead
  // (`own`, lib/policy-news/own-news.mjs). While those are ready the low
  // GDELT coverage is a known, covered gap, not a source to look at
  // (`standIn`); before they are ready it stays partial.
  // Since 2026-12-10 Alpaca's story counts (`alpaca`, lib/policy-news/
  // alpaca-news.mjs) stand in first, the same way.
  { id: "gdelt-news", label: "News volume and tone", provider: "GDELT Project", key: "policy-news.json", path: "gdelt", cadence: "daily", obsOnly: ["lastOkDate"], standIn: "own-news" },
  // Alpaca's free market data (lib/alpaca/, 2026-12-10): read every bake
  // (news, movers) or once an ET day (corporate actions). A failed read keeps
  // its prior block marked stale, which shows here as carried.
  { id: "alpaca-news", label: "Company news with full text", provider: "Alpaca", key: "alpaca.json", path: "news", cadence: "hourly", obsOnly: ["lastOkAt"] },
  { id: "alpaca-movers", label: "Most active stocks and movers", provider: "Alpaca", key: "alpaca.json", path: "movers", cadence: "hourly", obsOnly: ["lastOkAt"] },
  { id: "alpaca-corp-actions", label: "Corporate actions", provider: "Alpaca", key: "alpaca.json", path: "corp", cadence: "daily", obsOnly: ["lastOkAt"], unchangedOk: true },
  // The Webull data logs (W3, written after the close by the Vercel
  // webull-data runner, not by the bake). The Flow engine's big-order trial
  // reads the flow log; a runner that stops leaves it to age quietly, so the
  // bake reports the newest session each log holds (audit 2026-11-22).
  { id: "webull-flow", label: "Big-order flow", provider: "Webull OpenAPI", key: "webull-flow.json", cadence: "daily" },
  // tastytrade market metrics (2026-12-10, lib/tastytrade.mjs; Owner-only
  // file). Dated by each name's own `asOf`; a failed login carries the prior
  // rows (marked stale) and reads "carried"; under half the names fresh
  // reads partial through `coverage`. Off writes no rows and no dates.
  { id: "tastytrade", label: "Vol metrics and report times (Owner)", provider: "tastytrade API", key: "tastytrade-metrics.json", cadence: "daily", obsOnly: ["asOf"] },
  // Schwab market data (2026-12-13, lib/schwab.mjs; Owner-only file). Dated
  // by `asOf`; a run that read nothing (the 7-day sign-in ran out) carries
  // the prior quotes marked stale and reads partial through `coverage`. No
  // app key or SCHWAB=0 writes an "off" file with nothing to check.
  // Waiting for the Owner's first sign-in is not a broken feed (every reader
  // uses tastytrade and Yahoo meanwhile): it reads ok with a note, so it does
  // not open the public data-health issue. A sign-in that ran out, or one
  // made under another app key, reads partial (audit 2026-12-13).
  { id: "schwab", label: "Real-time quotes, movers, market hours (Owner)", provider: "Schwab API", key: "schwab.json", cadence: "daily", obsOnly: ["asOf"], signInGate: true },
  { id: "webull-breadth", label: "Whole-market breadth", provider: "Webull OpenAPI", key: "webull-breadth.json", cadence: "daily" },
  // The AI disruption collector's per-lab readers (one row each: ok, lastOk).
  // A lab page that changes its layout fails quietly while the others carry
  // on, so the list reports failed readers and the newest good read
  // (audit 2026-11-22). The collector runs once a trading day.
  { id: "ai-disruption", label: "AI lab release notes", provider: "AI lab blogs and release notes", key: "ai-disruption.json", path: "sources", cadence: "daily", feedList: true },
  // Providers with no row of their own until 2026-11-26 (stability audit):
  // each reads the bake's own record of what the provider answered.
  // Nasdaq's earnings-session lookup (AM / PM tags on the calendar).
  { id: "nasdaq-sessions", label: "Earnings session times (AM / PM)", provider: "Nasdaq", key: "calendar.json", path: "coverage.nasdaq", cadence: "daily", countOk: true, unchangedOk: true, check: "answered", answered: { ok: "succeeded", of: "requested", status: "status" } },
  // The weekly economic event feed behind the calendar's report rows.
  { id: "forex-factory", label: "Weekly economic events", provider: "ForexFactory", key: "calendar.json", path: "coverage.reportSources", cadence: "daily", countOk: true, unchangedOk: true, check: "status", statusField: "forexFactory" },
  // Google News RSS headlines per stock (real publisher names beside Yahoo's
  // feed). Not a file: the bake counts the names it asked and the names that
  // answered and passes { coverage } in (synthetic key, never written).
  { id: "google-news", label: "Headlines with publisher names", provider: "Google News RSS", key: "google-news-rss.synthetic", cadence: "daily", countOk: true, unchangedOk: true },
  // Article text for the per-stock news read (2026-11-29): how many article
  // pages the bake tried and how many gave the full text. Not a file: the
  // bake passes its own counts (synthetic key). Most publishers block the
  // build's network, so a low rate is normal; only a near-total stop is
  // partial. The detail always gives the numbers for the Update checker.
  { id: "article-bodies", label: "Article text for the news read", provider: "Publisher web pages", key: "article-bodies.synthetic", cadence: "daily", countOk: true, unchangedOk: true, check: "rate", rate: { ok: "ok", of: "tried", extra: "summary", floor: 0.03, min: 20 } },
  // The S&P 500 and Nasdaq-100 member lists behind the wide tier, re-read
  // once a week (lib/wide-tier.mjs membersMaxAgeDays; sooner when a member's
  // closes stop). The 45-day "monthly" age only flags reads failing for weeks.
  { id: "index-members", label: "S&P 500 and Nasdaq-100 member lists", provider: "Wikipedia list / n100tickers", key: "wide-tier.json", path: "members", cadence: "monthly", countKey: "count", unchangedOk: true, check: "lastError", obsOnly: ["asOf"] },
]);

// Sources whose numbers can honestly stay the same from one session to the
// next, or whose main list honestly swings with the news, skip the generic
// unchanged / coverage checks below (countOk / unchangedOk on the row).
const EVENT_LIST_SOURCES = new Set(["calendar", "fedwatch", "oi-tracker", "unusual-flow", "capital-raises", "pending-buyouts", "news", "federal-register", "gdelt-news", "ai-disruption",
  "narratives", "briefs", "earnings-calls", "ipo-credit", "treasury-auctions", "crowd-kalshi", "prediction-kalshi", "prediction-polymarket", "crowd-stocktwits", "crowd-reddit"]);
const STEADY_SOURCES = new Set(["capital-raises", "treasury-auctions", "pending-buyouts", "earnings-history", "earnings-calls", "narratives", "briefs", "federal-register", "leverage-distress", "f13", "ai-capex", "historical-sources", "bottom-tracker"]);

export const SOURCE_STATES = Object.freeze(["ok", "partial", "carried", "aged", "missing", "unreadable"]);
const STATE_CODE = { ok: 0, partial: 1, carried: 2, aged: 3, missing: 4, unreadable: 5 };
const CODE_STATE = Object.fromEntries(Object.entries(STATE_CODE).map(([k, v]) => [v, k]));

// Dates that say when the data itself is from, and stamps that say when the
// bake read or wrote it. Within one object an observation date wins over a
// stamp: a weekly COT block carries `asOf` (the report date) beside
// `fetchedAt` (today's read), and taking the newest of both showed an
// eleven-day-old report as six hours old (review 2026-11-22). A stamp still
// counts on an object that has no observation date of its own.
const OBS_KEY_RE = /^(asOf|asOfIso|date|observedAt|observed_utc|lastDate|at|etDate|dataBuiltAtIso|publishedAt)$/;
const STAMP_KEY_RE = /^(fetchedAt|fetchedDate|updatedAt|updatedAtIso|scannedAt|capturedAt|aiGeneratedAtIso|generatedAtIso|refreshedAtIso)$/;
const FLAG_KEYS = ["stale", "aged", "carriedForward"];
const OK_STATUSES = new Set(["ok", "available", "unchanged", "cached", "fresh", "success"]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_DEPTH = 4;
const ARRAY_SAMPLE = 60;

// Why a part was not fresh, from a short fixed list (2026-12-28). The error
// text a fetcher keeps can hold a ticker, a contract or a web address, and
// the reason is printed in the public build log and the public data-health
// issue, so only these words ever leave this function.
export function reasonCode(error) {
  const text = String(error ?? "");
  if (!text) return null;
  const http = /\bHTTP ([1-5]\d{2})\b/i.exec(text)?.[1];
  if (http) return `HTTP ${http}`;
  if (/time[d]?[ -]?out|abort/i.test(text)) return "timed out";
  if (/fetch failed|network|socket|ENOTFOUND|ECONN|EAI_AGAIN|getaddrinfo/i.test(text)) return "no connection";
  if (/no open events|no usable|no rows|no data|empty/i.test(text)) return "empty answer";
  if (/JSON|parse|unexpected token|layout|format/i.test(text)) return "unreadable answer";
  return "error";
}

function reasonText(reasons) {
  return [...reasons].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3)
    .map(([code, n]) => (n > 1 ? `${code} on ${n} parts` : code)).join(", ") || null;
}

// A feed that missed this read but was read less than a day or so ago is
// late, not failed: two company feeds that turn away one build a day made the
// whole News row read partial (2026-12-28).
const LATE_FEED_HOURS = 26;

function dateMs(v) {
  if (typeof v !== "string" || !ISO_DATE_RE.test(v.trim())) return null;
  const t = Date.parse(v.trim().length === 10 ? `${v.trim()}T12:00:00Z` : v.trim());
  return Number.isFinite(t) ? t : null;
}

// Walks a payload (bounded) and gathers: the newest dated observation that is
// not in the future, the bake's carry markers, and failed source statuses.
export function scanPayload(payload, nowMs = Date.now(), { obsKeys = null, obsOnly = null } = {}) {
  const extraObs = Array.isArray(obsKeys) && obsKeys.length ? new Set(obsKeys) : null;
  // obsOnly: only these keys date the payload (no observation or stamp
  // pattern), for a block whose other dates are attempt times.
  const onlyObs = Array.isArray(obsOnly) && obsOnly.length ? new Set(obsOnly) : null;
  const out = { at: null, flagged: 0, carried: 0, aged: 0, failed: 0, late: 0, statuses: 0, reasons: new Map() };
  // Upcoming dates (next week's earnings, tomorrow's release) are not
  // observations; the old 36-hour slack let them show as "newest" (2026-11-12).
  const horizon = nowMs + 6 * 3600000;
  const seen = new Set();
  const visit = (node, depth, parentKey) => {
    if (!node || typeof node !== "object" || depth > MAX_DEPTH || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      const start = Math.max(0, node.length - ARRAY_SAMPLE);
      for (let i = start; i < node.length; i++) visit(node[i], depth + 1, parentKey);
      return;
    }
    // One part counts once: a carried block marks both `stale` and
    // `carriedForward`, which read as "2 of 10 parts carried" for one Kalshi
    // series (2026-12-04).
    let hasFlag = false, isCarried = false, isAged = false;
    for (const key of FLAG_KEYS) {
      if (typeof node[key] === "boolean") hasFlag = true;
      if (node[key] === true) {
        if (key === "aged") isAged = true;
        else isCarried = true;
      }
    }
    if (isCarried) out.carried++;
    if (isAged) out.aged++;
    if (hasFlag) out.flagged++;
    let isBad = isCarried || isAged;
    if (typeof node.status === "string" && (parentKey === "sourceHealth" || parentKey === "coverage" || parentKey === "sources")) {
      out.statuses++;
      if (!OK_STATUSES.has(node.status)) {
        const good = node.status === "error" ? dateMs(node.lastSuccessAt) : null;
        if (good != null && nowMs - good <= LATE_FEED_HOURS * 3600000) out.late++;
        else { out.failed++; isBad = true; }
      }
    }
    if (isBad) {
      const why = reasonCode(node.error ?? node.lastError);
      if (why) out.reasons.set(why, (out.reasons.get(why) || 0) + 1);
    }
    let obs = null;
    let stamp = null;
    for (const [key, value] of Object.entries(node)) {
      if (key === "builtAtIso" || key === "renderedAtIso") continue;
      const isObs = onlyObs ? onlyObs.has(key) : OBS_KEY_RE.test(key) || (extraObs != null && extraObs.has(key));
      if (isObs || (!onlyObs && STAMP_KEY_RE.test(key))) {
        const t = dateMs(value);
        if (t != null && t <= horizon) {
          if (isObs) obs = obs == null ? t : Math.max(obs, t);
          else stamp = stamp == null ? t : Math.max(stamp, t);
        }
        continue;
      }
      if (value && typeof value === "object") visit(value, depth + 1, key);
    }
    const t = obs ?? stamp;
    if (t != null && (out.at == null || t > out.at)) out.at = t;
  };
  visit(payload, 0, null);
  return out;
}

// A list of feed readers ({ ok, lastOk }): failed readers count as failed
// source checks and the newest good read is the observation.
function scanFeedList(list, nowMs) {
  const out = { at: null, flagged: 0, carried: 0, aged: 0, failed: 0, late: 0, statuses: 0, reasons: new Map() };
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    out.statuses++;
    if (r.ok !== true) out.failed++;
    const t = dateMs(r.lastOk);
    if (t != null && t <= nowMs + 6 * 3600000 && (out.at == null || t > out.at)) out.at = t;
  }
  return out;
}

function selectPath(payload, path) {
  if (!path) return payload;
  return String(path).split(".").reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), payload);
}

// Row-specific checks for the providers added 2026-11-26 (def.check).
function customCheck(def, block) {
  if (!block || typeof block !== "object") return null;
  if (def.check === "answered") {
    const f = def.answered || {};
    const ok = Number(block[f.ok]), of = Number(block[f.of]);
    const status = typeof block[f.status] === "string" ? block[f.status] : null;
    if (status === "unavailable") return { state: "partial", detail: "The lookup did not answer this run." };
    if (Number.isFinite(ok) && Number.isFinite(of) && of > 0 && ok * 2 < of) return { state: "partial", why: "under half answered", detail: `Answered ${ok} of ${of} lookups.` };
    return null;
  }
  if (def.check === "rate") {
    const f = def.rate || {};
    const ok = Number(block[f.ok]), of = Number(block[f.of]), extra = Number(block[f.extra]);
    if (!(of > 0) || !Number.isFinite(ok)) return { state: "ok", detail: "No article page was tried this run (every read reused or no new headline)." };
    const pct = Math.round((ok / of) * 100);
    const more = Number.isFinite(extra) && extra > 0 ? `, a summary for ${extra} more` : "";
    const detail = `Full text for ${ok} of ${of} article pages tried (${pct}%)${more}.`;
    if (of >= (f.min ?? 20) && ok / of < (f.floor ?? 0.03)) return { state: "partial", why: "few pages gave their text", detail };
    return { state: "ok", detail };
  }
  if (def.check === "status") {
    const v = block[def.statusField];
    if (v === "partial" || v === "unavailable") return { state: "partial", detail: `The feed read ${v} this run.` };
    return null;
  }
  // The provider can skip a morning and serve the day before's open interest
  // again (Dec 24, 2026); the scan itself says so (lib/oi-baseline.mjs).
  if (def.check === "oi-settled") {
    const o = block.oiSettled;
    if (o?.updated === false) return { state: "partial", why: "not updated by the provider", detail: `Open interest has not updated since ${/^\d{4}-\d{2}-\d{2}$/.test(o.since || "") ? o.since : "the last scan"}; the change numbers are left blank.` };
    return null;
  }
  if (def.check === "lastError") {
    if (block.lastError) return { state: "partial", detail: "The last re-read of the lists failed; the stored lists are in use." };
    return null;
  }
  // Refused reads and a list cut short (2026-12-22): Polymarket answered
  // quotes while every price-history read returned HTTP 410 for days, and the
  // row read ok because only quotes decided it.
  if (def.check === "errors") {
    const n = Number(block.errors);
    const parts = [];
    if (Number.isFinite(n) && n >= (def.errorsMin ?? 5)) parts.push(`${n} reads were refused this run${block.firstError ? ` (first: ${String(block.firstError).slice(0, 80)})` : ""}`);
    if (block.cutShort === true) parts.push("today's market list has not been read to its end yet");
    return parts.length ? { state: "partial", why: reasonCode(block.firstError) || (block.cutShort === true ? "list cut short" : null), detail: `${parts.join("; ")}.` } : null;
  }
  return null;
}

// Generic value checks for every source (2026-11-26, stability audit): a
// feed that keeps answering but answers wrong. The leveraged-ETF flows read
// $0 for every fund while the Update Checker said ok.
const TIME_NUM_KEY_RE = /(At|Ms|Iso|Ts|Epoch|Sec|Time|time|date|Date|age|Age|hours|Hours|days|Days|stamp|Stamp|version|Version|ttl|Ttl)$|^(v|t|ts|version|year|month|day)$/;
const PROFILE_MAX_DEPTH = 5;
const PROFILE_MAX_NUMS = 4000;

// Numbers in a block: how many, how many are zero, a hash of them all (for
// "identical to the last session"), and, for lists of rows, which fields had
// any non-zero value. Timestamps and version numbers are left out.
export function numericProfile(block) {
  let count = 0, zeros = 0, h = 2166136261;
  const fields = new Map();
  const mix = (str) => { for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } };
  const seen = new Set();
  const visit = (node, depth, key, rowField) => {
    if (count >= PROFILE_MAX_NUMS || depth > PROFILE_MAX_DEPTH) return;
    if (typeof node === "number") {
      if (!Number.isFinite(node) || (key && TIME_NUM_KEY_RE.test(key))) return;
      count++;
      if (node === 0) zeros++;
      mix(`${key || ""}=${node};`);
      if (rowField) {
        const f = fields.get(rowField) || { rows: 0, nonzero: 0 };
        f.rows++; if (node !== 0) f.nonzero++;
        fields.set(rowField, f);
      }
      return;
    }
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      const start = Math.max(0, node.length - ARRAY_SAMPLE);
      for (let i = start; i < node.length; i++) {
        const item = node[i];
        if (item && typeof item === "object" && !Array.isArray(item)) {
          for (const [k, v] of Object.entries(item)) visit(v, depth + 1, k, typeof v === "number" ? k : null);
        } else visit(item, depth + 1, key, null);
      }
      return;
    }
    // A by-name map ({ AAPL: {...}, MSFT: {...} }) is a list of rows too.
    const vals = Object.values(node);
    if (vals.length >= 5 && vals.filter((x) => x && typeof x === "object" && !Array.isArray(x)).length * 2 > vals.length) {
      for (const [k, item] of Object.entries(node)) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          for (const [kk, v] of Object.entries(item)) visit(v, depth + 2, kk, typeof v === "number" ? kk : null);
        } else visit(item, depth + 1, k, null);
      }
      return;
    }
    for (const [k, v] of Object.entries(node)) visit(v, depth + 1, k, null);
  };
  visit(block, 0, null, null);
  const live = [...fields].filter(([, f]) => f.rows >= 5 && f.nonzero > 0).map(([k]) => k).sort().slice(0, 40);
  const zeroed = [...fields].filter(([, f]) => f.rows >= 5 && f.nonzero === 0).map(([k]) => k);
  return { count, zeros, hash: count ? h.toString(36) : null, live, zeroed };
}

// The size of a block's main list: an array's length, else the biggest list
// or by-name map among its top-level fields (def.countKey names the count).
export function listCount(block, def = {}) {
  if (def.countKey && block && typeof block === "object") {
    const n = Number(block[def.countKey]);
    return Number.isFinite(n) ? n : null;
  }
  if (Array.isArray(block)) return block.length;
  if (!block || typeof block !== "object") return null;
  let best = null;
  for (const v of Object.values(block)) {
    let n = null;
    if (Array.isArray(v)) n = v.length;
    else if (v && typeof v === "object") {
      const vals = Object.values(v);
      if (vals.length >= 3 && vals.filter((x) => x && typeof x === "object").length * 2 > vals.length) n = vals.length;
    }
    if (n != null && (best == null || n > best)) best = n;
  }
  return best;
}

const ZERO_FIELD_KEEP_DAYS = 7;
const daysApart = (a, b) => (Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000;
const median = (xs) => { const a = xs.slice().sort((x, y) => x - y); const m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };

// Applies the generic checks to an ok row. `profile` from numericProfile,
// `count` from listCount, `priorRow` the same source in the last table,
// `priorCounts` its list sizes on earlier days. Returns the row with fp /
// fpSince / n / live set, and a partial state when a check fails.
export function applyValueChecks(row, def, { profile, count, priorRow = null, priorCounts = [], today } = {}) {
  const out = { ...row };
  if (profile) {
    out.fp = profile.hash;
    out.fpSince = profile.hash && priorRow?.fp === profile.hash && typeof priorRow.fpSince === "string" ? priorRow.fpSince : today;
    out.live = profile.live;
  }
  if (Number.isFinite(count)) out.n = count;
  // A field that had values and is now zero in every row stays on the live
  // list (so it keeps reading partial, and three days of it alert) until it
  // has been zero for ZERO_FIELD_KEEP_DAYS.
  let zeroedNow = [];
  if (profile) {
    const wasLive = new Set(Array.isArray(priorRow?.live) ? priorRow.live : []);
    const priorSince = priorRow?.zeroSince && typeof priorRow.zeroSince === "object" ? priorRow.zeroSince : {};
    const zeroSince = {};
    // zeroFieldsOk: fields whose healthy value can be 0 in every row (a
    // week-over-week change of list prices), never read as zeroed.
    const zeroFine = new Set(Array.isArray(def.zeroFieldsOk) ? def.zeroFieldsOk : []);
    for (const k of profile.zeroed) {
      if (!wasLive.has(k) || zeroFine.has(k)) continue;
      const since = typeof priorSince[k] === "string" ? priorSince[k] : today;
      if (today && daysApart(since, today) > ZERO_FIELD_KEEP_DAYS) continue;
      zeroSince[k] = since;
      zeroedNow.push(k);
    }
    out.live = [...new Set([...profile.live, ...zeroedNow])].sort().slice(0, 40);
    if (zeroedNow.length) out.zeroSince = zeroSince; else delete out.zeroSince;
  }
  if (row.state !== "ok" || !profile) return out;
  // zeroOk: the source's only numbers are counts whose healthy value is 0
  // (historical-sources: offCalendarRows per series); its freshness is read
  // from obsKeys instead.
  if (!def.zeroOk && profile.count >= 6 && profile.zeros === profile.count) {
    return { ...out, state: "partial", why: "all zeros", detail: "Every number in it is zero." };
  }
  // Flagged from the second build in a row with the field all zero, so one
  // quiet snapshot (a pre-market scan) never reads as a broken feed.
  const priorZero = priorRow?.zeroSince && typeof priorRow.zeroSince === "object" ? priorRow.zeroSince : {};
  const zeroedTwice = def.zeroOk ? [] : zeroedNow.filter((k) => typeof priorZero[k] === "string");
  if (zeroedTwice.length) {
    return { ...out, state: "partial", why: "a field went to zero", detail: `${zeroedTwice.slice(0, 3).join(", ")} ${zeroedTwice.length === 1 ? "is" : "are"} zero in every row since ${out.zeroSince[zeroedTwice[0]]}, after having values.` };
  }
  const steady = def.unchangedOk || STEADY_SOURCES.has(def.id);
  if (!steady && (def.cadence === "daily" || def.cadence === "hourly") && profile.count >= 8 &&
      typeof out.fpSince === "string" && today && out.fpSince < today) {
    return { ...out, state: "partial", why: "same numbers as an earlier day", detail: `Every number is the same as on ${out.fpSince}.` };
  }
  const prior = priorCounts.filter((n) => Number.isFinite(n));
  const usual = median(prior.slice(-5));
  // Also from the second build in a row under half, for the same reason.
  const priorN = Number(priorRow?.n);
  if (!def.countOk && !EVENT_LIST_SOURCES.has(def.id) && Number.isFinite(count) && usual != null && usual >= 5 && count * 2 < usual &&
      Number.isFinite(priorN) && priorN * 2 < usual) {
    return { ...out, state: "partial", why: "fewer items than usual", detail: `Covered ${count} items; usually about ${Math.round(usual)}.` };
  }
  return out;
}

// Whether the bake's own headline counts can stand in for GDELT: at least
// OWN_NEWS_MIN_BASE_DAYS of the six day-spans before the last 24 hours had a
// bake (the rule in ownNewsRead / ownNewsCoverage, lib/policy-news/own-news.mjs,
// kept here without that import so this file stays light;
// source-health-smoke checks the two agree).
export const OWN_NEWS_MIN_BASE_DAYS = 4;
export function ownNewsReady(own, nowMs = Date.now()) {
  const runs = Array.isArray(own?.runs) ? own.runs.filter((t) => Number.isFinite(t)) : [];
  const DAY = 86400000, cut = nowMs - DAY, start = cut - 6 * DAY;
  const spans = new Set();
  for (const t of runs) {
    const ms = t * 1000;
    if (ms > start && ms <= cut) spans.add(Math.min(5, Math.floor((cut - ms) / DAY)));
  }
  const names = own?.seen && typeof own.seen === "object" ? Object.keys(own.seen).length : 0;
  return { ready: spans.size >= OWN_NEWS_MIN_BASE_DAYS && names > 0, days: spans.size, names };
}

// Whether Alpaca's story counts can stand in for GDELT: the gate is on, the
// feed was read in the last 30 hours, and one read stretch covers the seven
// days before that read (the rule in alpacaNewsRead, lib/policy-news/
// alpaca-news.mjs, kept here without that import; source-health-smoke checks
// the two agree).
export function alpacaNewsReady(alpaca, nowMs = Date.now()) {
  const spans = Array.isArray(alpaca?.spans) ? alpaca.spans.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1])) : [];
  const names = alpaca?.seen && typeof alpaca.seen === "object" ? Object.keys(alpaca.seen).length : 0;
  const through = spans.length ? Math.max(...spans.map((x) => x[1])) * 1000 : null;
  const fresh = through != null && nowMs - through <= 30 * 3600000;
  const end = fresh ? Math.min(nowMs, through) : nowMs;
  const startS = (end - 7 * 86400000) / 1000, endS = end / 1000;
  const whole = fresh && spans.some((x) => x[0] <= startS + 60 && x[1] >= endS - 60);
  return { ready: alpaca?.gate !== false && whole && names > 0, names };
}

// One source's state from its payload (null = not written, undefined entry
// error = unreadable).
export function assessSource(def, payload, nowMs = Date.now(), error = null) {
  const base = { id: def.id, label: def.label, provider: def.provider, key: def.key, cadence: def.cadence, at: null, ageHours: null, carried: 0, flagged: 0, aged: 0, failed: 0 };
  if (error) return { ...base, state: "unreadable", detail: "The payload could not be read as JSON." };
  const block = selectPath(payload, def.path);
  if (block == null) return { ...base, state: "missing", detail: def.path ? `No ${def.path} block in ${def.key}.` : `No ${def.key} was written.` };
  const scan = def.feedList && Array.isArray(block) ? scanFeedList(block, nowMs) : scanPayload(block, nowMs, { obsKeys: def.obsKeys, obsOnly: def.obsOnly });
  // The heatmap's quotes are taken when the file is written (by the bake or
  // the hourly refresh), so its build time is the observation; otherwise only
  // the previous close's date was found and every afternoon read "aged"
  // (audit 2026-11-12).
  if (def.builtAtCounts) {
    const t = dateMs(block?.refreshedAtIso) ?? dateMs(block?.builtAtIso);
    if (t != null && t <= nowMs + 6 * 3600000 && (scan.at == null || t > scan.at)) scan.at = t;
  }
  const at = scan.at != null ? new Date(scan.at).toISOString() : null;
  const ageHours = scan.at != null ? Math.max(0, Math.round((nowMs - scan.at) / 360000) / 10) : null;
  const allowance = def.maxAgeHours ?? SOURCE_AGE_HOURS[def.cadence] ?? SOURCE_AGE_HOURS.daily;
  const row = { ...base, at, ageHours, carried: scan.carried, flagged: scan.flagged, aged: scan.aged, failed: scan.failed };
  const reasons = reasonText(scan.reasons);
  if (reasons) row.why = reasons;
  const topCarried = block && typeof block === "object" && !Array.isArray(block) && (block.stale === true || block.carriedForward === true);
  // A block that says how much of its list it covered (`coverage`: { fresh,
  // of, status }) is partial when it covered too little, with the count.
  const cov = block && typeof block === "object" && !Array.isArray(block) ? block.coverage : null;
  const low = cov && typeof cov === "object" && Number(cov.of) > 0 && (cov.status === "low" || cov.status === "none");
  // GDELT turns the runners away (accepted 2026-12-04), so a build that reads
  // no stock keeps the prior block marked stale and one that reads a single
  // stock writes low coverage. Both are the same covered gap while the
  // engines' stand-in is ready; before 2026-12-11 the first read "carried"
  // and the second "ok", so the row flipped build to build, its worst-of-day
  // state never cleared and a data-health issue stayed open (#1050).
  if (def.standIn === "own-news" && (topCarried || low)) {
    const lead = low ? `Fresh reads for ${Number(cov.fresh) || 0} of ${Number(cov.of)} names.` : "No fresh read this build; the last read is kept.";
    // Alpaca's story counts come first, as in the engines' news gate
    // (GDELT, then Alpaca, then our own counts; 2026-12-10).
    const al = alpacaNewsReady(payload?.alpaca, nowMs);
    if (al.ready) return { ...row, state: "ok", standIn: "alpaca-news", detail: `${lead} The engines use Alpaca's story counts instead (${al.names} names), then Mingstreet's own headline counts.` };
    const own = ownNewsReady(payload?.own, nowMs);
    if (own.ready) {
      return { ...row, state: "ok", standIn: "own-news", detail: `${lead} The engines use Mingstreet's own headline counts instead (${own.names} names, ${own.days} base days).` };
    }
  }
  // A feed that needs the Owner's sign-in (Schwab): before the first one,
  // nothing to read is expected; near the end of one, a note to renew.
  if (def.signInGate && block && typeof block === "object") {
    const sign = block.signIn?.state || null;
    if (sign === "none" && !topCarried) return { ...row, state: "ok", standIn: "tastytrade-yahoo", detail: "Waiting for the Owner's first Schwab sign-in (/api/auth/schwab-login); readers use tastytrade and Yahoo meanwhile." };
    if (sign === "expiring" && !topCarried && !low) return { ...row, state: "ok", detail: `Fresh read. The Schwab sign-in runs out ${block.signIn?.expiresAt || "soon"}; sign in again at /api/auth/schwab-login.` };
    if (["expired", "other-app", "unreadable"].includes(sign)) return { ...row, state: "partial", why: "sign-in needed", detail: "The Schwab sign-in ran out or no longer opens; sign in again at /api/auth/schwab-login. Readers use tastytrade and Yahoo meanwhile." };
  }
  if (topCarried || (scan.carried > 0 && scan.carried * 2 >= scan.flagged)) {
    return { ...row, state: "carried", detail: topCarried ? "The whole payload is a carried last-good copy." : `${scan.carried} of ${scan.flagged} parts are carried last-good copies.` };
  }
  if (low) return { ...row, state: "partial", why: reasons || "too few names read", detail: `Fresh reads for ${Number(cov.fresh) || 0} of ${Number(cov.of)} names.` };
  const custom = customCheck(def, block);
  if (custom) return { ...row, ...custom };
  if (scan.carried > 0 || scan.aged > 0 || scan.failed > 0) {
    const bits = [];
    if (scan.carried) bits.push(`${scan.carried} of ${scan.flagged} parts carried`);
    if (scan.aged) bits.push(`${scan.aged} aged`);
    if (scan.failed) bits.push(`${scan.failed} of ${scan.statuses} source checks not ok`);
    return { ...row, state: "partial", detail: bits.join(", ") + (reasons ? ` (${reasons})` : "") + "." };
  }
  if (ageHours != null && ageHours > allowance) {
    return { ...row, state: "aged", detail: `Newest observation is ${Math.round(ageHours / 24)} days old; a ${def.cadence} source should be within ${Math.round(allowance / 24)} days.` };
  }
  if (scan.late > 0) {
    return { ...row, state: "ok", late: scan.late, detail: `${scan.late} of ${scan.statuses} feeds did not answer this build; each was read less than ${LATE_FEED_HOURS} hours ago.` };
  }
  return { ...row, state: "ok", detail: at ? "Fresh observation, nothing carried." : "Written this run; the payload carries no observation dates." };
}

export function etDateOf(iso) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) : null;
}

export function emptySourceHealth() {
  return { v: SOURCE_HEALTH_VERSION, builtAtIso: null, sources: [], days: [] };
}

export function parseSourceHealth(body) {
  if (body == null) return null;
  let parsed;
  try { parsed = typeof body === "string" ? JSON.parse(body) : body; } catch { return null; }
  if (!parsed || typeof parsed !== "object" || parsed.v !== SOURCE_HEALTH_VERSION) return null;
  return {
    v: SOURCE_HEALTH_VERSION,
    builtAtIso: typeof parsed.builtAtIso === "string" ? parsed.builtAtIso : null,
    sources: Array.isArray(parsed.sources) ? parsed.sources : [],
    days: (Array.isArray(parsed.days) ? parsed.days : []).filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date) && d.s && typeof d.s === "object"),
  };
}

// payloads: Map key -> { payload } | { error } | undefined (not written).
// prior: the previous source-health.json (for the day history).
// feedChecks: the bake's automatic engine data checks (lib/data-checks.mjs
// compactChecks), carried as `engineFeeds` for the Update Checker; null when
// the checks are off.
export function buildSourceHealth({ payloads, prior = null, builtAtIso, now = null, feedChecks = null } = {}) {
  const nowMs = Number.isFinite(now) ? now : (Date.parse(builtAtIso || "") || Date.now());
  const today = etDateOf(builtAtIso) || new Date(nowMs).toISOString().slice(0, 10);
  const priorRows = new Map((prior?.sources || []).filter((r) => r && r.id).map((r) => [r.id, r]));
  const priorDays = (prior?.days || []).filter((d) => d.date !== today);
  const sources = SOURCES.map((def) => {
    const entry = payloads instanceof Map ? payloads.get(def.key) : payloads?.[def.key];
    if (!entry) return assessSource(def, null, nowMs);
    const row = assessSource(def, entry.payload ?? null, nowMs, entry.error || null);
    if (entry.error || entry.payload == null) return row;
    const block = selectPath(entry.payload, def.path);
    if (block == null || def.feedList) return row;
    try {
      return applyValueChecks(row, def, {
        profile: numericProfile(block),
        count: listCount(block, def),
        priorRow: priorRows.get(def.id) || null,
        priorCounts: priorDays.map((d) => d.n?.[def.id]),
        today,
      });
    } catch { return row; }
  });
  const days = priorDays.slice();
  // Within a day the worst state wins, so a morning miss that the afternoon
  // bake repaired still shows as a bad day in the history.
  const earlier = (prior?.days || []).find((d) => d.date === today)?.s || {};
  const s = {};
  for (const row of sources) {
    const code = STATE_CODE[row.state] ?? 0;
    const was = Number.isInteger(earlier[row.id]) ? earlier[row.id] : -1;
    s[row.id] = Math.max(code, was);
  }
  const n = {};
  for (const row of sources) if (Number.isFinite(row.n)) n[row.id] = row.n;
  // Engine feed fails by day (lib/data-checks.mjs), for the data-health
  // alert's three-day rule. Within a day a fail sticks.
  const f = {};
  const earlierF = (prior?.days || []).find((d) => d.date === today)?.f || {};
  for (const fd of Array.isArray(feedChecks?.feeds) ? feedChecks.feeds : []) {
    if (!fd || !fd.id) continue;
    f[fd.id] = fd.state === "fail" || earlierF[fd.id] === 1 ? 1 : 0;
  }
  days.push({ date: today, s, ...(Object.keys(n).length ? { n } : {}), ...(Object.keys(f).length ? { f } : {}) });
  days.sort((a, b) => (a.date < b.date ? -1 : 1));
  const kept = days.slice(-SOURCE_HEALTH_KEEP_DAYS);
  // Streaks and 30-day bad-day counts from the history, today included.
  const last30 = kept.slice(-30);
  for (const row of sources) {
    let streak = 0;
    for (let i = kept.length - 1; i >= 0; i--) {
      const code = kept[i].s[row.id];
      if (code == null || code === 0) break;
      streak++;
    }
    row.badDays30 = last30.filter((d) => d.s[row.id] != null && d.s[row.id] !== 0).length;
    row.streak = streak;
    row.review = row.state === "missing" || row.state === "unreadable" || streak >= SOURCE_REVIEW_STREAK;
  }
  const review = sources.filter((r) => r.review).length;
  return {
    v: SOURCE_HEALTH_VERSION,
    builtAtIso: builtAtIso || new Date(nowMs).toISOString(),
    reviewStreak: SOURCE_REVIEW_STREAK,
    counts: { sources: sources.length, ok: sources.filter((r) => r.state === "ok").length, review },
    sources,
    days: kept,
    ...(feedChecks && Array.isArray(feedChecks.feeds) ? { engineFeeds: feedChecks } : {}),
  };
}

// The build log's line: every source that is not fresh right now, with the
// reason and how many build days running. Names, states, day counts and the
// fixed reason words only (the log is public).
export function sourceIssueList(health) {
  return (Array.isArray(health?.sources) ? health.sources : [])
    .filter((r) => r && r.state !== "ok")
    .sort((a, b) => (b.streak || 0) - (a.streak || 0) || a.id.localeCompare(b.id))
    .map((r) => {
      const notes = [r.why, r.streak > 1 ? `${r.streak} days` : null].filter(Boolean);
      return `${r.id}:${r.state}${notes.length ? ` (${notes.join(", ")})` : ""}`;
    });
}

export function stateName(code) {
  return CODE_STATE[code] || "ok";
}

export async function loadSourceHealth(dataDir) {
  try {
    const body = await readFile(resolve(dataDir, SOURCE_HEALTH_KEY), "utf8");
    const parsed = parseSourceHealth(body);
    return parsed ? { state: parsed, error: null } : { state: null, error: "unparseable" };
  } catch (err) {
    return { state: null, error: err?.code === "ENOENT" ? null : String(err?.message || err) };
  }
}

// Reads each source's payload from the bake's data directory.
export async function readSourcePayloads(dataDir, defs = SOURCES) {
  const out = new Map();
  for (const def of defs) {
    if (out.has(def.key)) continue;
    try {
      const body = await readFile(resolve(dataDir, def.key), "utf8");
      try { out.set(def.key, { payload: JSON.parse(body) }); } catch { out.set(def.key, { error: "invalid" }); }
    } catch { /* not written this run */ }
  }
  return out;
}

export async function writeSourceHealth(dataDir, payload) {
  const json = JSON.stringify(payload);
  await writeFile(resolve(dataDir, SOURCE_HEALTH_KEY), json, "utf8");
  return { key: SOURCE_HEALTH_KEY, bytes: json.length, sources: payload.sources.length, review: payload.counts?.review ?? 0 };
}
