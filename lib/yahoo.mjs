// Shared Yahoo Finance client + helpers used by every serverless endpoint.
// Centralized here so api/quote.js, api/chain.js, and api/portfolio-review.js
// share one client instance (one cookie/crumb handshake) and one allowlist.

import { inFlight } from "./in-flight.mjs";
import YahooFinance from "yahoo-finance2";
import { yahooClientWithBreaker } from "./yahoo-session.mjs";
import { yahooQuoteProvenance } from "./quote-provenance.mjs";

const joinLive = inFlight();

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
// A warm function instance keeps its module state, and yahoo-finance2 3.x
// caches a FAILED crumb request for the life of the process, so one 429 used
// to fail every later quote on that instance. Clear it again (no pause: a
// request must not wait) at most once every 30 s (lib/yahoo-session.mjs).
export const { client: yahooFinance } = yahooClientWithBreaker(yahooRaw, {
  label: "Yahoo", maxPauses: 0, resetGapMs: 30_000, log: () => {},
});

// Yahoo symbols: 1–6 chars, leading letter, letters/digits/dot only.
// Cheap allowlist to keep us from being used as an open Yahoo proxy.
export const SYMBOL_RE = /^[A-Z][A-Z0-9.]{0,5}$/;

const STRIKE_BAND = 0.5;

export function isValidSymbol(s) {
  return typeof s === "string" && SYMBOL_RE.test(s);
}

export function compressContract(c) {
  return {
    s: c.strike ?? null,
    b: c.bid ?? null,
    a: c.ask ?? null,
    l: c.lastPrice ?? null,
    iv: c.impliedVolatility ?? null,
    oi: c.openInterest ?? null,
    v: c.volume ?? null,
  };
}

// Per-call wall clock so a hung Yahoo connection can't starve the
// serverless function's whole maxDuration budget. yahoo-finance2
// doesn't expose a per-call AbortSignal cleanly (fetchOptions is
// constructor-scoped), so we race the SDK promise against a timer.
// clearTimeout in the .finally so the leftover timer doesn't keep
// the event loop alive past the function return.
const YAHOO_CALL_TIMEOUT_MS = 8000;
export function withYahooTimeout(promise, label, ms = YAHOO_CALL_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`yahoo ${label} timed out after ${ms}ms`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The bake's yahoo-finance2 client with a time limit on every data call
// (review 2026-11-22). The library has no per-call timeout, so one hung
// socket on a chart, quote or options call could hold the whole build until
// the job's own limit. The limit is generous (long index histories are big);
// a timed-out call throws like any other Yahoo failure, so every caller's
// existing retry / skip / last-good path handles it. Other members pass
// through unchanged.
export const YAHOO_BAKE_TIMEOUT_MS = 30000;
const TIMED_YAHOO_METHODS = new Set(["chart", "quote", "quoteSummary", "search", "options", "fundamentalsTimeSeries", "historical", "insights", "recommendationsBySymbol", "trendingSymbols", "dailyGainers", "screener"]);
export function withYahooCallTimeouts(client, ms = YAHOO_BAKE_TIMEOUT_MS) {
  return new Proxy(client, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (!TIMED_YAHOO_METHODS.has(prop)) return value.bind(target);
      return (...args) => withYahooTimeout(Promise.resolve().then(() => value.apply(target, args)), String(prop), ms);
    },
  });
}

// Yahoo normally keeps regularMarketPrice populated outside regular hours, so
// a null-coalescing `regular ?? post ?? pre` never surfaces the actual extended
// session price. Select by marketState first, then fall back defensively when a
// session-specific field is missing.
export function selectYahooQuotePrice(q) {
  const marketState = String(q?.marketState || "").toUpperCase();
  const regular = q?.regularMarketPrice ?? null;
  const pre = q?.preMarketPrice ?? null;
  const post = q?.postMarketPrice ?? null;
  if (marketState.startsWith("PRE") && pre != null) {
    return { spot: pre, extended: true };
  }
  if (marketState.startsWith("POST") && post != null) {
    return { spot: post, extended: true };
  }
  if (regular != null) return { spot: regular, extended: false };
  if (post != null) return { spot: post, extended: true };
  if (pre != null) return { spot: pre, extended: true };
  return { spot: null, extended: false };
}

// The price a quote shows and its move, one rule for /api/quote (and the MCP
// tools that call fetchQuote) and /api/quotes. In the regular session it is
// Yahoo's own day change. When the spot is a selected pre/post-market price,
// the move is re-derived so the spot and the % share one baseline: before the
// bell from the LAST close, which is still Yahoo's regularMarketPrice there
// (regularMarketPreviousClose is two closes back, so measuring from it counted
// yesterday's move twice; 2026-12-18, the same rule as
// lib/premarket-movers.mjs and the Brief), and after hours from the previous
// close (the day's move plus the after-hours move). `prevClose` is that base.
export function quoteChangeBase(q) {
  const pos = (v) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  if (String(q?.marketState || "").toUpperCase().startsWith("PRE")) {
    return pos(q?.regularMarketPrice) ?? pos(q?.regularMarketPreviousClose);
  }
  return pos(q?.regularMarketPreviousClose);
}

export function yahooQuoteMove(q) {
  const { spot, extended } = selectYahooQuotePrice(q);
  if (!extended) {
    return { spot, extended, prevClose: q?.regularMarketPreviousClose ?? null,
      change: q?.regularMarketChange ?? null, changePct: q?.regularMarketChangePercent ?? null };
  }
  const base = quoteChangeBase(q);
  if (spot == null || base == null) return { spot, extended, prevClose: base, change: null, changePct: null };
  return { spot, extended, prevClose: base, change: spot - base, changePct: ((spot - base) / base) * 100 };
}

// Option marks freeze outside the regular session. Pairing those marks with a
// pre/post-market underlying would corrupt moneyness, Greeks, and the strike
// band, so option analytics deliberately remain regular-price-first.
export function selectYahooOptionSpot(q) {
  return q?.regularMarketPrice ?? q?.postMarketPrice ?? q?.preMarketPrice ?? null;
}

export function fetchQuote(symbol) {
  return joinLive(symbol, () => readQuote(symbol));
}

async function readQuote(symbol) {
  const q = await withYahooTimeout(
    yahooFinance.quote(symbol, {
      fields: [
        "regularMarketPrice",
        "regularMarketPreviousClose",
        "regularMarketChange",
        "regularMarketChangePercent",
        "regularMarketVolume",
        "marketState",
        "preMarketPrice",
        "postMarketPrice",
        "regularMarketTime",
        "preMarketTime",
        "postMarketTime",
        "currency",
        "exchange",
        // The inside quote: the Webull paper mirror prices share orders off it.
        "bid",
        "ask",
      ],
    }),
    `quote(${symbol})`,
  );
  // Yahoo's regularMarketChange/Percent describe the *regular session* (close
  // vs prior close). A selected pre/post-market spot gets its move re-derived
  // off one base (yahooQuoteMove: the last close before the bell).
  const { spot, prevClose, change, changePct } = yahooQuoteMove(q);
  // Cumulative regular-session volume so far today. The browser projects this
  // to a full-day estimate (U-shaped intraday curve) to compute a live relative
  // volume for the Execute-now card. Null outside RTH / when Yahoo omits it.
  const volume =
    q?.regularMarketVolume != null && isFinite(q.regularMarketVolume)
      ? q.regularMarketVolume
      : null;
  return {
    symbol,
    spot,
    prevClose,
    change,
    changePct,
    volume,
    marketState: q?.marketState ?? null,
    bid: Number.isFinite(q?.bid) ? q.bid : null,
    ask: Number.isFinite(q?.ask) ? q.ask : null,
    quoteAsOf: yahooQuoteProvenance(q).asOf,
    quoteProvenance: yahooQuoteProvenance(q),
  };
}

// Returns { symbol, spot, exp, marketState, chain: { c: [...], p: [...] } }
// or null if Yahoo returns no chain. expDate is optional — when omitted
// Yahoo returns the nearest expiration.
export async function fetchChain(symbol, expDate) {
  const r = await withYahooTimeout(
    yahooFinance.options(symbol, expDate ? { date: expDate } : {}),
    `chain(${symbol})`,
  );
  const spot = selectYahooOptionSpot(r.quote);
  if (spot == null) return null;
  const entry = r.options?.[0];
  if (!entry) return null;

  const minK = spot * (1 - STRIKE_BAND);
  const maxK = spot * (1 + STRIKE_BAND);
  const keep = (c) => c.strike != null && c.strike >= minK && c.strike <= maxK;

  const calls = (entry.calls || []).filter(keep).map(compressContract);
  const puts = (entry.puts || []).filter(keep).map(compressContract);

  const expSec = entry.expirationDate
    ? Math.round(new Date(entry.expirationDate).getTime() / 1000)
    : null;

  // Every listed expiration (epoch sec) — lets the browser's live fallback
  // for unbaked tickers (VOO, commodity proxies) build a full expiry
  // dropdown from one call and fetch the rest per-selection.
  const expirations = (r.expirationDates || [])
    .map((d) => Math.round(new Date(d).getTime() / 1000))
    .filter((n) => Number.isFinite(n) && n > 0);

  return {
    symbol,
    spot,
    exp: expSec,
    expirations,
    marketState: r.quote?.marketState ?? null,
    chain: { c: calls, p: puts },
  };
}

// Looks up a single contract row for the given (symbol, expiry-sec, side, strike).
// Returns the compressed contract or null. Used by portfolio review to price
// a position the user owns. Strike match is exact-to-2dp to handle Yahoo's
// occasional 199.99999 float drift.
//
// Hits yahoo.options directly rather than going through fetchChain, which
// bands results to ±50% of spot — that silently drops far OTM/ITM strikes
// the user actually owns (e.g. a $130 TEAM call when TEAM trades far below
// that), leaving the review with no mark or Greeks for the position.
export async function fetchContract(symbol, expirySec, side, strike) {
  const r = await withYahooTimeout(
    yahooFinance.options(symbol, { date: new Date(expirySec * 1000) }),
    `contract(${symbol} ${side} ${strike})`,
  );
  const spot = selectYahooOptionSpot(r?.quote);
  const entry = r?.options?.[0];
  if (!entry) return null;
  const list = side === "put" ? entry.puts || [] : entry.calls || [];
  const target = Number(strike);
  let best = null;
  let bestDiff = Infinity;
  for (const c of list) {
    if (c.strike == null) continue;
    const diff = Math.abs(c.strike - target);
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  // 0.01 tolerance — within a cent is the same strike.
  if (best && bestDiff <= 0.01) {
    return { ...compressContract(best), spot, marketState: r?.quote?.marketState ?? null };
  }
  return null;
}
