// P1b — Kalshi stock perpetual futures (2026-12-22): price vs the last US
// close, daily funding, open interest. Facts and shadow keys only; nothing
// trades them and nothing reads them into a grade, gate or engine.
//
// Kalshi lists single-stock and index perpetual futures (CFTC-regulated,
// US; launched 2026-11-05, more names from 2026-11-18). Each contract is 100
// shares of the stock, quoted per share; product names are the stock's ticker
// plus "PERP" (Kalshi's 2026-11-17 CFTC filing: "ABTPERP", "TSMPERP"; the API
// example ticker is "KXBTCPERP", so a "KX" prefix is also read). They trade
// Sunday 6:00 PM ET to Friday 5:00 PM ET with an hour's pause from 5 to 6
// PM, against the consolidated-tape last sale (the official close while the
// cash market is shut), and funding is paid once a day at the scheduled US
// close, usually 4:00 PM ET, on the mean gap between the perp's trades and
// the stock over the session.
//
// Two public reads a build, no key, no account (the market data endpoints
// declare `security: []` in Kalshi's perps OpenAPI spec):
//   GET {base}/margin/markets?status=active          every listed perp
//   GET {base}/margin/funding_rates/historical?start_ts=<8 days ago>
//                                                    each market's funding
// Production is https://external-api.kalshi.com/trade-api/v2 (the margin API
// was "rolling out member by member" when the docs were read); the elections
// host the prediction reader uses is tried second.
//
// Checked live from the sandbox on 2026-12-22 (14:40 ET): 150 markets,
// tickers "KX<SYM>PERP" with `underlying_ticker` set, 61 of them on covered
// names (ANT, SPY and QQQ among them). Prices, bids, asks and the reference
// price are quoted PER CONTRACT, and a stock contract is 0.02 shares
// (`contract_size` "0.020000", `underlying_multiplier` "1.000000"), so the
// rows below divide by contract_size x underlying_multiplier to get a price
// per share; open interest is in contracts and its dollar value is Kalshi's
// own `open_interest_notional_value_dollars`. Kalshi's three index perps
// (US500, US 2000, US Tech 100) track its own index series on their own
// scale, not the S&P 500 or Nasdaq-100 level, so they are named by Kalshi's
// title and never compared with an index close. A failed read only carries
// the prior block forward.

import { fetchJson, finite, round, carried, errorText, normalizeSymbol } from "./util.mjs";
import { PERPS_INDEX_ALIASES } from "./perps.mjs";

export const KALSHI_PERPS_BASES = Object.freeze([
  "https://external-api.kalshi.com/trade-api/v2",
  "https://api.elections.kalshi.com/trade-api/v2",
]);
export const KALSHI_PERPS_HISTORY_KEEP = 60;
export const KALSHI_FUNDING_KEEP = 10;
export const KALSHI_FUNDING_LOOKBACK_DAYS = 8;

const stripPerp = (t) => {
  const s = String(t || "").toUpperCase().replace(/[-_\s]/g, "");
  return s.endsWith("PERP") ? s.slice(0, -4) : null;
};

// The covered stock a margin market is on, or an index display symbol, or
// null. Read from the product metadata when it names the underlying, else
// the ticker ("NVDAPERP" / "KXNVDAPERP"), else a "(NVDA)" in the title.
export function kalshiPerpSymbol(market, tracked) {
  const has = (s) => (s && tracked.has(s) ? s : null);
  const idx = (s) => (s && PERPS_INDEX_ALIASES[s]) || null;
  const top = typeof market?.underlying_ticker === "string" ? normalizeSymbol(market.underlying_ticker) : null;
  if (has(top)) return { symbol: top, isIndex: false };
  const meta = market?.product_metadata && typeof market.product_metadata === "object" ? market.product_metadata : {};
  for (const k of ["underlying_symbol", "underlying_ticker", "underlying", "symbol", "stock_ticker", "equity_ticker"]) {
    const v = typeof meta[k] === "string" ? normalizeSymbol(meta[k]) : null;
    if (has(v)) return { symbol: v, isIndex: false };
  }
  const core = stripPerp(market?.ticker);
  if (core) {
    if (has(core)) return { symbol: core, isIndex: false };
    if (core.startsWith("KX") && has(core.slice(2))) return { symbol: core.slice(2), isIndex: false };
    const ix = idx(core) || (core.startsWith("KX") ? idx(core.slice(2)) : null);
    if (ix) return { symbol: ix, isIndex: true };
  }
  const m = /\(([A-Z][A-Z.]{0,5})\)/.exec(String(market?.title || ""));
  if (m && has(m[1])) return { symbol: m[1], isIndex: false };
  return null;
}

const priceOf = (p) => finite(p && typeof p === "object" ? p.price : p);

// Shares (or index units) one contract holds: contract_size x
// underlying_multiplier, 1 when Kalshi sends neither.
export function kalshiPerpUnit(market) {
  const size = finite(market?.contract_size);
  const mult = finite(market?.underlying_multiplier);
  return size > 0 ? size * (mult > 0 ? mult : 1) : 1;
}

// One margin market as a flat row, prices per share (Kalshi quotes them per
// contract; see kalshiPerpUnit).
export function kalshiPerpRow(market) {
  const unit = kalshiPerpUnit(market);
  const per = (v) => (v > 0 ? round(v / unit, 4) : v);
  const last = per(finite(market?.price));
  const bid = per(finite(market?.bid)), ask = per(finite(market?.ask));
  const mid = bid > 0 && ask > 0 && ask >= bid ? (bid + ask) / 2 : null;
  const settle = per(priceOf(market?.settlement_mark_price));
  const mark = settle > 0 ? settle : last > 0 ? last : mid;
  if (!(mark > 0)) return null;
  const ref = per(priceOf(market?.reference_price));
  return {
    ticker: String(market.ticker),
    title: market.title || null,
    contractShares: unit === 1 && finite(market?.contract_size) == null ? null : unit,
    markPx: mark,
    lastPx: last > 0 ? last : null,
    bid: bid > 0 ? bid : null,
    ask: ask > 0 ? ask : null,
    spreadPct: mid > 0 ? round(((ask - bid) / mid) * 100, 3) : null,
    referencePx: ref > 0 ? ref : null,
    // Perp against the stock price Kalshi marks it to (same scale), %.
    premiumPct: ref > 0 && Math.abs(mark / ref - 1) < 0.5 ? round((mark / ref - 1) * 100, 3) : null,
    openInterest: finite(market?.open_interest_fp ?? market?.open_interest),
    oiUsd: finite(market?.open_interest_notional_value_dollars) != null ? Math.round(finite(market.open_interest_notional_value_dollars)) : null,
    dayVolumeUsd: finite(market?.volume_24h_notional_value_dollars) != null ? Math.round(finite(market.volume_24h_notional_value_dollars)) : null,
    leverage: finite(market?.leverage_estimate),
    fundingUnit: market?.funding_limit_unit || null,
    open: market?.schedule && typeof market.schedule === "object" ? !!market.schedule.is_open : null,
    halted: Array.isArray(market?.halt_sources) && market.halt_sources.length > 0,
  };
}

// Funding rows by market ticker, newest last: [isoTime, rate, markPrice].
export function fundingByTicker(list) {
  const out = {};
  for (const r of Array.isArray(list) ? list : []) {
    const t = r?.market_ticker;
    const rate = finite(r?.funding_rate);
    const at = Date.parse(r?.funding_time || "");
    if (!t || rate == null || !Number.isFinite(at)) continue;
    (out[t] ||= []).push([new Date(at).toISOString(), rate, finite(r?.mark_price)]);
  }
  for (const t of Object.keys(out)) out[t] = out[t].sort((a, b) => a[0].localeCompare(b[0])).slice(-KALSHI_FUNDING_KEEP);
  return out;
}

async function getFirst(path, fetchImpl, bases) {
  let lastErr = null;
  for (const base of bases) {
    try {
      return { body: await fetchImpl(`${base}${path}`), base };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("no Kalshi host answered");
}

export async function fetchKalshiPerps({ prior, symbols, refCloses = {}, nowIso = new Date().toISOString(), fetchImpl = fetchJson, bases = KALSHI_PERPS_BASES, enabled = true } = {}) {
  const base = prior && typeof prior === "object" ? prior : {};
  if (!enabled) return { ...base, ok: false, disabled: true, fetchedAt: nowIso };
  const tracked = new Set((symbols || []).map(normalizeSymbol));
  try {
    const got = await getFirst("/margin/markets?status=active", fetchImpl, bases);
    const markets = Array.isArray(got.body?.markets) ? got.body.markets : [];
    if (!markets.length) throw new Error("no active Kalshi perps listed");
    // Funding is a separate read; a failure leaves funding blank, not the block.
    let funding = {};
    let fundingError = null;
    try {
      const startTs = Math.floor(Date.parse(nowIso) / 1000) - KALSHI_FUNDING_LOOKBACK_DAYS * 86400;
      const f = await getFirst(`/margin/funding_rates/historical?start_ts=${startTs}`, fetchImpl, [got.base]);
      funding = fundingByTicker(f.body?.funding_rates);
    } catch (err) {
      fundingError = errorText(err);
    }
    const bySymbol = {};
    let listed = 0;
    for (const m of markets) {
      const hit = kalshiPerpSymbol(m, tracked);
      if (!hit) continue;
      const row = kalshiPerpRow(m);
      if (!row) continue;
      listed += 1;
      const cur = bySymbol[hit.symbol];
      // The deepest market wins when two list the same stock.
      if (cur && (cur.oiUsd || 0) >= (row.oiUsd || 0)) continue;
      // An index perp tracks Kalshi's own index series: named by its title.
      bySymbol[hit.symbol] = { ...row, symbol: hit.symbol, isIndex: hit.isIndex, ...(hit.isIndex ? { label: row.title || hit.symbol } : {}) };
    }
    if (!Object.keys(bySymbol).length) throw new Error(`no covered stock perps among ${markets.length} Kalshi market(s)`);
    for (const [sym, r] of Object.entries(bySymbol)) {
      const ref = r.isIndex ? null : refCloses[sym];
      const refClose = finite(ref?.close);
      const ratio = refClose > 0 ? r.markPx / refClose : null;
      const f = funding[r.ticker] || [];
      const lastF = f.length ? f[f.length - 1] : null;
      const hist = Array.isArray(base.bySymbol?.[sym]?.history) ? base.bySymbol[sym].history : [];
      const fundingRate = lastF ? lastF[1] : null;
      bySymbol[sym] = {
        ...r,
        refClose,
        refDate: ref?.date || null,
        refSessionOpen: ref ? !!ref.sessionOpen : null,
        // A mark more than 2x off the close is a scale mismatch, not a move.
        vsRefClosePct: ratio != null && ratio > 0.5 && ratio < 2 ? round((ratio - 1) * 100, 2) : null,
        // Kalshi's funding rate for the latest daily transfer, as a fraction
        // of the mark (+ = longs pay shorts), and the same in % a day.
        fundingRate,
        fundingPct: fundingRate != null ? round(fundingRate * 100, 4) : null,
        fundingAt: lastF ? lastF[0] : null,
        fundingAvg5Pct: f.length ? round((f.slice(-5).reduce((a, x) => a + x[1], 0) / Math.min(5, f.length)) * 100, 4) : null,
        fundingHistory: f,
        history: [...hist.filter((h) => h[0] !== nowIso), [nowIso, r.markPx, fundingRate, r.oiUsd]].slice(-KALSHI_PERPS_HISTORY_KEEP),
      };
    }
    const rows = Object.values(bySymbol);
    return {
      ok: true, stale: false, carriedForward: false, untested: false,
      error: fundingError ? `funding read failed: ${fundingError}` : null,
      fetchedAt: nowIso, asOf: nowIso,
      markets: markets.length, matched: listed,
      covered: rows.filter((r) => !r.isIndex).length,
      totalOiUsd: Math.round(rows.reduce((a, r) => a + (r.oiUsd || 0), 0)),
      bySymbol,
      note: "Kalshi's stock perpetual futures (CFTC-regulated, US) trade from Sunday 6 PM to Friday 5 PM ET against the stock's last sale. Price vs the last US close shows where Kalshi traders have the stock between sessions; funding is paid once a day at the US close by the side the perp leans to (+ = longs pay shorts). Facts only; nothing on the site trades these.",
    };
  } catch (err) {
    return { ...carried(base, errorText(err), nowIso), untested: false };
  }
}
