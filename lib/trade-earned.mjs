// What each trade really earned (2026-12-23): every closed trade's result
// split into the parts that made it, for the strategy engines and Top Picks.
//
//   market  the stock's beta x SPY over the hold (its own 60-session beta
//           before entry, the yardstick of lib/grade-research.mjs)
//   list    what the average stock on our list did after its own beta
//   sector  what the stock's sector group did on top of the list
//   left    the rest of the stock's move: what the pick itself added
//   curve   option only: the gain or loss from its delta changing (gamma)
//   time    option only: time decay
//   vol     option only: the change in implied volatility
//   cost    spread and trading cost
//
// The parts always add up to the trade's result, in points of its result
// (scripts/trade-earned-smoke.mjs). An option's first four parts are the same
// exposure held in shares (its entry delta), so each Top Picks option is also
// scored beside those shares. Averages come with a t value for `left`, one
// vote an entry week, and wear "worth watching" only from t 2.5 (IC_BAR).
//
// Records and display only. Nothing reads this file to open, size, close or
// grade a trade, and the two records it reads are never written here. Results
// by pick are Owner-only (trade-earned.json, lib/premium-keys.mjs). The repo
// and its build logs are public: the bake prints counts only.
// Pure: no network, no AI ($0), no file access.

import { bsPrice, greeks, yearsToExpiry } from "./greeks.mjs";
import { completedCloseCutoff } from "./historical-market-calendar.mjs";
import { indexOnOrBefore, prepareSeries, trailingBeta } from "./grade-research.mjs";
import { IC_BAR } from "./ic-bar.mjs";
import { etClock } from "./us-equity-calendar.mjs";
import { entryFillCost, legQuote, positionLegs } from "./track-record-fills.mjs";
import { pickTradeId } from "./pick-trade-text.mjs";
import { BOOK, NOT_COUNTED, isSharesTrade } from "./engines/config.mjs";

export const TRADE_EARNED_KEY = "trade-earned.json";
export const TRADE_EARNED_VERSION = 1;
export const STOCK_PARTS = Object.freeze(["market", "list", "sector", "left"]);
export const OPTION_PARTS = Object.freeze(["curve", "time", "vol", "cost"]);
export const ALL_PARTS = Object.freeze([...STOCK_PARTS, ...OPTION_PARTS]);
export const TRADE_EARNED = Object.freeze({
  keep: 2000,          // split trades kept, newest first
  runMatchMin: 45,     // a trade belongs to a run's prices within this many minutes
  middayMin: 765,      // without run prices: the open before 12:45 ET, else the close
  minList: 20,         // list stocks with a price at both ends
  giveUpDays: 10,      // days to wait for daily closes before a trade is set aside
  splitGap: 0.3,       // log gap between the trade's own move and the chart's: a stock split or bad price
  rate: 0.045,
  minTrades: 30, minWeeks: 8,   // under these an average carries no verdict
  optionVsShares: 200,          // closed options for a verdict beside shares
});

const fin = (v) => typeof v === "number" && Number.isFinite(v);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => (fin(v) ? Math.round(v * 100) / 100 + 0 : null);
const r4 = (v) => (fin(v) ? Math.round(v * 10000) / 10000 : null);
const sum = (a) => a.reduce((x, y) => x + y, 0);

// ---------------------------------------------------------------------------
// Prices
// ---------------------------------------------------------------------------

// Finished daily opens and closes for every name in the bake.
export function pricesFromChains(chains, { asOf = null } = {}) {
  const out = {};
  const cutoff = asOf ? completedCloseCutoff(asOf) : null;
  for (const [sym, data] of Object.entries(chains || {})) {
    const bars = (data?._bars || []).filter((b) => b && (!cutoff || String(b.t).slice(0, 10) <= cutoff));
    const s = prepareSeries({ t: bars.map((b) => b.t), c: bars.map((b) => b.c) });
    if (s.dates.length < 2) continue;
    const opens = new Array(s.dates.length).fill(null);
    for (const b of bars) { const i = s.index.get(String(b.t).slice(0, 10)); if (i != null && Number(b.o) > 0) opens[i] = Number(b.o); }
    out[sym] = { ...s, opens };
  }
  return out;
}

// This run's price of every name as a ratio to its last finished close before
// today, so a later stock split can't break it.
export function runPrices(chains, prices, nowIso) {
  const now = etClock(Date.parse(nowIso));
  const lastBefore = (s) => { const i = s ? indexOnOrBefore(s, now.date) : null; return i == null ? null : s.dates[i] === now.date ? i - 1 : i; };
  const spyIdx = lastBefore(prices.SPY);
  if (spyIdx == null || spyIdx < 0) return null;
  const base = prices.SPY.dates[spyIdx], r = {};
  for (const [sym, s] of Object.entries(prices)) {
    const i = s.index.get(base), spot = num(chains?.[sym]?.spot);
    if (i == null || !(spot > 0)) continue;
    const ratio = spot / s.closes[i];
    if (ratio > 0.6 && ratio < 1.67) r[sym] = Math.round(ratio * 1e5) / 1e5;
  }
  return r.SPY ? { at: nowIso, base, r } : null;
}

const nearestRun = (runs, iso) => {
  const ms = Date.parse(iso);
  let best = null, gap = TRADE_EARNED.runMatchMin * 60000;
  for (const run of runs || []) { const d = Math.abs(Date.parse(run.at) - ms); if (d <= gap) { best = run; gap = d; } }
  return best;
};

// A name's price at a moment, in today's split-adjusted dollars. Null while
// the day's bar is not finished yet.
function priceAt(s, point) {
  if (!s) return null;
  if (point.run) {
    const ratio = point.run.r[point.sym], i = s.index.get(point.run.base);
    if (ratio > 0 && i != null) return s.closes[i] * ratio;
  }
  const i = s.index.get(point.date);
  if (i != null) return point.minute < TRADE_EARNED.middayMin && s.opens?.[i] > 0 ? s.opens[i] : s.closes[i];
  // Not a trading day for the name (or its bar is not in yet): the last close,
  // but only once a later bar proves the day is over.
  const j = indexOnOrBefore(s, point.date);
  return j != null && j < s.closes.length - 1 ? s.closes[j] : null;
}

const pointOf = (iso, runs) => { const c = etClock(Date.parse(iso)); return { date: c.date, minute: c.minute, run: nearestRun(runs, iso) }; };

// ---------------------------------------------------------------------------
// The stock's move
// ---------------------------------------------------------------------------

// How SPY, the list and the sector group moved between two moments, each list
// stock after its own beta. Null while a price is missing.
export function makeMover({ prices, runs = [], groupOf }) {
  const list = Object.keys(prices).filter((s) => { const g = groupOf(s); return g && g !== "ETF"; });
  const betas = new Map();
  const betaBefore = (sym, date) => {
    const s = prices[sym];
    if (!s) return 1;
    let i = indexOnOrBefore(s, date);
    if (i != null && s.dates[i] === date) i -= 1;   // finished before the trade: no look-ahead
    if (i == null || i < 1) return 1;
    const key = `${sym}:${i}`;
    if (!betas.has(key)) betas.set(key, trailingBeta(s, prices.SPY, i));
    return betas.get(key);
  };
  const cache = new Map();
  const window = (fromIso, toIso) => {
    const key = `${fromIso}|${toIso}`;
    if (cache.has(key)) return cache.get(key);
    const a = pointOf(fromIso, runs), b = pointOf(toIso, runs);
    const moveOf = (sym) => {
      const p0 = priceAt(prices[sym], { ...a, sym }), p1 = priceAt(prices[sym], { ...b, sym });
      return p0 > 0 && p1 > 0 ? (p1 / p0 - 1) * 100 : null;
    };
    const spy = moveOf("SPY");
    let out = null;
    if (spy != null) {
      const excess = {};
      for (const sym of list) { const m = moveOf(sym); if (m != null) excess[sym] = m - betaBefore(sym, a.date) * spy; }
      out = { spy, excess, moveOf, from: a.date, basis: a.run && b.run ? "run" : "daily" };
    }
    cache.set(key, out);
    return out;
  };
  // Splits a stock's own move (percent; null reads it off the chart) into the
  // four stock parts.
  return function splitMove(sym, movePct, fromIso, toIso) {
    const w = window(fromIso, toIso);
    if (!w) return { wait: "prices" };
    const beta = sym === "SPY" ? 1 : betaBefore(sym, w.from), market = beta * w.spy, group = groupOf(sym);
    const own = w.moveOf(sym);
    if (movePct == null) { if (own == null) return { wait: "prices" }; movePct = own; }
    else if (own != null && movePct > -100 && Math.abs(Math.log1p(movePct / 100) - Math.log1p(own / 100)) > TRADE_EARNED.splitGap) return { skip: "The trade's prices don't match the stock's chart (a stock split or a bad price)" };
    const base = { move: movePct, beta, spy: w.spy, basis: w.basis };
    if (!group || group === "ETF") return { ...base, etf: true, parts: { market, list: 0, sector: 0, left: movePct - market } };
    const peers = Object.keys(w.excess).filter((s) => s !== sym);
    if (peers.length < TRADE_EARNED.minList) return { wait: "list" };
    const listX = sum(peers.map((s) => w.excess[s])) / peers.length;
    const near = peers.filter((s) => groupOf(s) === group);
    const sectorX = near.length ? sum(near.map((s) => w.excess[s])) / near.length - listX : 0;
    return { ...base, parts: { market, list: listX, sector: sectorX, left: movePct - market - listX - sectorX } };
  };
}

// ---------------------------------------------------------------------------
// The option
// ---------------------------------------------------------------------------

const EXPIRED = 2 / (365.25 * 24 * 60);   // yearsToExpiry never goes under a minute
const intrinsic = (type, S, K) => (type === "put" ? Math.max(0, K - S) : Math.max(0, S - K));
const legValue = (l, S, T, iv, rate) => (T <= EXPIRED ? intrinsic(l.type, S, l.strike) : bsPrice(l.type, S, l.strike, T, iv, rate));

// The volatility that prices one leg at `mid`, or null when none does.
export function solveIv(type, S, K, T, mid, rate = TRADE_EARNED.rate) {
  if (!(mid > 0) || !(S > 0) || !(K > 0) || !(T > 0)) return null;
  let lo = 0.01, hi = 6;
  if (!(bsPrice(type, S, K, T, lo, rate) < mid) || !(bsPrice(type, S, K, T, hi, rate) > mid)) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (bsPrice(type, S, K, T, m, rate) < mid) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

// Splits a position's change in mid value (dollars a share) into the stock,
// time and volatility. Each takes its average step over every order the three
// could have moved in, so nothing is left over and no order is favored. What
// the pricing model can't reach (no solvable volatility) stays in `vol`.
export function splitOption({ legs, s0, s1, t0Sec, t1Sec, mid0, mid1, legMids0 = null, legMids1 = null, rate = TRADE_EARNED.rate }) {
  if (!Array.isArray(legs) || !legs.length || !(s0 > 0) || !(s1 > 0) || !fin(mid0) || !fin(mid1)) return null;
  const single = legs.length === 1 && Math.abs(legs[0].qty) === 1;
  const rows = [];
  let solved = true;
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    if (!l.qty || !(l.strike > 0) || !(l.expiry > 0)) return null;
    const T0 = yearsToExpiry(l.expiry, t0Sec), T1 = yearsToExpiry(l.expiry, t1Sec);
    const iv0 = solveIv(l.type, s0, l.strike, T0, legMids0?.[i] ?? (single ? mid0 / l.qty : null), rate) ?? l.iv;
    if (!(iv0 > 0)) return null;
    const iv1 = solveIv(l.type, s1, l.strike, T1, legMids1?.[i] ?? (single ? mid1 / l.qty : null), rate);
    if (iv1 == null) solved = false;
    rows.push({ l, T0, T1, iv0, iv1: iv1 ?? iv0 });
  }
  const val = (s, t, v) => sum(rows.map((r) => r.l.qty * legValue(r.l, s ? s1 : s0, t ? r.T1 : r.T0, v ? r.iv1 : r.iv0, rate)));
  const c = {};
  for (const k of ["000", "100", "010", "001", "110", "101", "011", "111"]) c[k] = val(+k[0], +k[1], +k[2]);
  if (!Object.values(c).every(fin)) return null;
  const stock = (c["100"] - c["000"]) / 3 + (c["110"] - c["010"]) / 6 + (c["101"] - c["001"]) / 6 + (c["111"] - c["011"]) / 3;
  const time = (c["010"] - c["000"]) / 3 + (c["110"] - c["100"]) / 6 + (c["011"] - c["001"]) / 6 + (c["111"] - c["101"]) / 3;
  const delta = sum(rows.map((r) => r.l.qty * (greeks(r.l.type, s0, r.l.strike, r.T0, r.iv0, rate)?.delta ?? 0)));
  return { stock, time, vol: mid1 - mid0 - stock - time, delta, iv0: rows[0].iv0, iv1: rows[0].iv1, solved };
}

// ---------------------------------------------------------------------------
// One trade
// ---------------------------------------------------------------------------

// A closed trade as sales of parts of it: [{ frac, at, spot, mid, pnl }] in
// dollars a share, plus what the position cost (`basis`) and its mid.
function engineTrade(t) {
  const c = t.contract || {}, shares = isSharesTrade(t), mid0 = num(c.mid), pnl = num(t.optionPnlPct);
  if (!(mid0 > 0) || pnl == null) return null;
  const costPct = num(c.costPct) || 0;
  const basis = !shares && num(t.fill?.entry) > 0 ? num(t.fill.entry) : mid0;
  const sales = [];
  const rest = t.scale && fin(num(t.restPnlPct));
  if (rest) {
    const sc = t.scale, of = num(sc.of);
    if (Array.isArray(sc.parts) && sc.parts.length && of > 0) for (const p of sc.parts) sales.push({ frac: num(p.qty) / of, at: p.at, spot: num(p.px), mid: num(p.px), pnl: num(p.pnlPct) });
    else sales.push({ frac: num(sc.frac), at: sc.at, spot: num(sc.spot), mid: num(sc.mid), pnl: num(sc.pnlPct) });
  }
  sales.push({ frac: 1 - sum(sales.map((s) => s.frac || 0)), at: t.exitDate, spot: num(t.exitSpot), mid: num(t.exitMid), pnl: rest ? num(t.restPnlPct) : pnl, fill: shares || !(num(t.fill?.entry) > 0) ? null : num(t.fill?.exit) });
  return {
    id: t.tradeId, book: "engine", engine: t.engine || null, setup: t.setup || null, trial: !!t.trial, symbol: t.symbol, side: t.side === "put" ? "put" : "call", kind: shares ? "shares" : "option",
    entryDate: t.entryDate, exitDate: t.exitDate, s0: shares ? mid0 : num(t.entrySpot), pnl, basis, mid0, costPct, sales,
    legs: shares ? null : [{ qty: 1, type: t.side === "put" ? "put" : "call", strike: num(c.strike), expiry: num(c.expiry), iv: num(c.iv) }],
    px: shares ? null : t.markSource === "model" ? "model" : "quote",
  };
}

// Top Picks marks hold the entry volatility still. The split reads the result
// at real bid and ask (`realFillPnlPct`) when the trade has one, else the
// record's own mark. A pick closed on this run also reads the chain's quote.
function pickTrade(e, chain, nowIso) {
  const c = e.contract || {}, record = num(e.optionPnlPct), legs = positionLegs(c, e.side);
  if (!legs || record == null) return null;
  const credit = c.structure === "credit_vertical";
  const mid0 = c.structure === "debit_vertical" ? num(c.netDebit) ?? num(c.mid) : credit ? -(num(c.netCredit) ?? num(c.mid)) : num(c.mid);
  if (!mid0) return null;
  const touch = entryFillCost(legs);
  // A pick that sold half on the way up blends two marks: only the record's
  // own number covers both halves, so that one is split.
  const half = e.scaleOut && fin(num(e.scaleOut.pnlPct));
  const real = !half && touch && fin(num(e.realFillPnlPct)) ? num(e.realFillPnlPct) : null;
  const basis = real != null ? touch : mid0, pnl = real ?? record;
  const quotes = real != null && e.exitDate === nowIso && e.realFillBasis === "quote" ? legs.map((l) => legQuote(chain, l)) : [];
  const legMids1 = quotes.length && quotes.every(Boolean) ? quotes.map((q) => (q.bid + q.ask) / 2) : null;
  const valueAt = (p) => basis + (p / 100) * Math.abs(basis);
  // With no closing quote on file, half the entry spread stands in for the
  // cost of selling (what lib/track-record-fills.mjs does without a quote).
  // An option held to expiry pays no spread on the way out.
  const expired = legs.every((l) => yearsToExpiry(l.expiry, Date.parse(e.exitDate) / 1000) <= EXPIRED);
  const spread = real != null && !expired ? touch - mid0 : 0;
  const midAt = (p) => (legMids1 ? sum(legs.map((l, i) => l.qty * legMids1[i])) : valueAt(p) + spread);
  const entryMids = legs.every((l) => l.bid != null && l.ask > 0) && legs.length > 1 ? legs.map((l) => (l.bid + l.ask) / 2) : null;
  const sales = [];
  if (half) sales.push({ frac: 0.5, at: e.scaleOut.date, spot: null, chart: true, mid: valueAt(num(e.scaleOut.pnlPct)), pnl: num(e.scaleOut.pnlPct) });
  const last = half ? 2 * record - num(e.scaleOut.pnlPct) : pnl;
  sales.push({ frac: half ? 0.5 : 1, at: e.exitDate, spot: num(e.exitSpot), mid: midAt(last), pnl: last, legMids1 });
  return {
    id: pickTradeId(e), book: "picks", engine: null, setup: null, trial: false, symbol: e.symbol, side: e.side === "put" ? "put" : "call", kind: "option",
    entryDate: e.entryDate, exitDate: e.exitDate, s0: num(e.entrySpot), pnl, record, basis, mid0, costPct: 0, sales, legs, legMids0: entryMids,
    px: real == null ? "model" : legMids1 ? "quote" : "est",
  };
}

// The split of one normalized trade: { row } | { wait } | { skip }.
export function splitTrade(t, splitMove) {
  if (!t) return { skip: "The record lacks the trade's contract or result" };
  const parts = Object.fromEntries(ALL_PARTS.map((k) => [k, 0]));
  const span = Math.abs(t.basis);
  let move = 0, beta = null, spy = 0, basis = "run", lev = 1, ivs = null, solved = true, gap = 0, etf = false;
  for (const s of t.sales) {
    if (!(s.frac > 0) || !(s.spot > 0 || s.chart) || !(t.s0 > 0) || !fin(s.pnl) || !s.at) return { skip: "The record lacks a price for the entry or the exit" };
    // A share trade's move comes from its own result, so its cost stays exact.
    const sm = splitMove(t.symbol, t.kind === "shares" ? s.pnl + t.costPct : s.spot > 0 ? (s.spot / t.s0 - 1) * 100 : null, t.entryDate, s.at);
    if (!sm.parts) return sm;
    const m = sm.move;
    if (t.kind === "shares") {
      for (const k of STOCK_PARTS) parts[k] += s.frac * sm.parts[k];
      parts.cost -= s.frac * t.costPct;
      if (s.mid > 0) gap = Math.max(gap, Math.abs((s.mid / t.mid0 - 1) * 100 - m));
    } else {
      const o = splitOption({ legs: t.legs, s0: t.s0, s1: t.s0 * (1 + m / 100), t0Sec: Date.parse(t.entryDate) / 1000, t1Sec: Date.parse(s.at) / 1000, mid0: t.mid0, mid1: s.mid, legMids0: t.legMids0, legMids1: s.legMids1 });
      if (!o) return { skip: "The option can't be priced from the record" };
      const pct = (v) => (v / span) * 100;
      lev = pct(o.delta * t.s0) / 100;
      for (const k of STOCK_PARTS) parts[k] += s.frac * lev * sm.parts[k];
      parts.curve += s.frac * (pct(o.stock) - lev * m);
      parts.time += s.frac * pct(o.time);
      parts.vol += s.frac * pct(o.vol);
      parts.cost += s.frac * (s.pnl - pct(s.mid - t.mid0));
      // The sale price on file against the one the result implies (half a cent
      // is the record's own rounding).
      if (s.fill != null) gap = Math.max(gap, pct(Math.max(0, Math.abs(s.fill - t.basis * (1 + s.pnl / 100)) - 0.006)));
      ivs = [o.iv0, o.iv1]; solved &&= o.solved;
    }
    move += s.frac * m; spy += s.frac * sm.spy; beta = sm.beta; etf = !!sm.etf;
    if (sm.basis === "daily") basis = "daily";
  }
  // Two decimals, with the rounding put on `left`, so the stored parts add up
  // to the stored result exactly.
  const keys = t.kind === "shares" ? [...STOCK_PARTS, "cost"] : ALL_PARTS;
  const out = Object.fromEntries(keys.map((k) => [k, r2(parts[k])]));
  const off = t.pnl - sum(keys.map((k) => out[k]));
  out.left = r2(out.left + off);
  const row = {
    id: t.id, book: t.book, ...(t.engine ? { engine: t.engine, setup: t.setup } : {}), ...(t.trial ? { trial: true } : {}),
    symbol: t.symbol, side: t.side, kind: t.kind, entryDate: t.entryDate, exitDate: t.exitDate,
    pnl: r2(t.pnl), ...(t.record != null && t.record !== t.pnl ? { record: r2(t.record) } : {}), parts: out,
    move: r2(move), spy: r2(spy), beta: r2(beta), basis, ...(etf ? { etf: true } : {}), ...(t.sales.length > 1 ? { sales: t.sales.length } : {}),
  };
  if (t.kind === "option") {
    row.lev = r2(lev);
    // The same exposure held in shares: the entry delta x the stock's move,
    // less what share trades cost (0.1% a round trip on those shares).
    row.shares = r2(lev * move - Math.abs(lev) * 2 * BOOK.sharesCostPct);
    row.iv = ivs.map(r4); row.px = t.px;
    if (!solved) row.ivRest = true;
  }
  // How far the record's own numbers were from adding up before rounding.
  const miss = Math.max(Math.abs(off), gap);
  if (miss > 0.15) row.gap = r2(miss);
  return { row };
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

export function emptyTradeEarned() { return { version: TRADE_EARNED_VERSION, builtAtIso: null, rows: [], skipped: [], runs: [], waiting: 0, summary: summarizeEarned([]) }; }

// A paper trial and the engine's own trade can share an id: the same stock
// bought by two setups in one run.
const rowKey = (r) => [r.book, r.id, r.setup || "", r.trial ? "trial" : ""].join("|");
const counted = (t) => t && fin(num(t.optionPnlPct)) && !NOT_COUNTED.has(t.status) && t.outcome !== "void";

// One bake: splits every closed trade not split yet and keeps this run's
// prices while an open trade was bought on them.
export function updateTradeEarned(prev, { engines = null, picks = null, chains = {}, groupOf, nowIso, keep = TRADE_EARNED.keep }) {
  const keepPrev = prev?.version === TRADE_EARNED_VERSION;
  const all = [
    ...(engines?.closed || []).map((t) => ({ book: "engine", id: t.tradeId, setup: t.setup, trial: t.trial, t, normal: () => engineTrade(t) })),
    ...[...(picks?.closed || []), ...(picks?.archive || [])].map((e) => ({ book: "picks", id: pickTradeId(e), t: e, normal: () => pickTrade(e, chains?.[e.symbol], nowIso) })),
  ];
  const jobs = all.filter((j) => counted(j.t)), live = new Set(jobs.map(rowKey));
  // A trade the record stopped counting after it closed leaves this file too.
  const out = new Set(all.map(rowKey).filter((k) => !live.has(k)));
  const rows = keepPrev ? (prev.rows || []).filter((r) => !out.has(rowKey(r))) : [];
  const skipped = keepPrev ? (prev.skipped || []).slice() : [];
  const prices = pricesFromChains(chains, { asOf: nowIso });
  const here = runPrices(chains, prices, nowIso);
  const runs = [...(prev?.runs || []).filter((r) => r?.at !== nowIso), ...(here ? [here] : [])];
  const splitMove = makeMover({ prices, runs, groupOf });
  // A result the record corrected later is split again.
  const done = new Map(rows.map((r) => [rowKey(r), r.record ?? r.pnl]));
  const aside = new Set(skipped.map(rowKey));
  // Trades older than a full file's oldest row were split and let go already.
  const oldest = rows.length >= keep ? Math.min(...rows.map((r) => Date.parse(r.exitDate))) : -Infinity;
  let added = 0, waiting = 0;
  for (const job of jobs) {
    const { book, id, t, normal } = job, key = rowKey(job);
    if (!id || aside.has(key) || (done.has(key) ? Math.abs(done.get(key) - num(t.optionPnlPct)) <= 0.0051 : Date.parse(t.exitDate) < oldest)) continue;
    let res;
    try { res = splitTrade(normal(), splitMove); } catch { res = { skip: "The split failed on this trade" }; }
    if (res.wait && Date.parse(nowIso) - Date.parse(t.exitDate) > TRADE_EARNED.giveUpDays * 86400000) res = { skip: "No daily prices for the days it was held" };
    if (res.wait) { waiting++; continue; }
    if (res.row) {
      const at = done.has(key) ? rows.findIndex((r) => rowKey(r) === key) : -1;
      if (at >= 0) rows[at] = res.row; else rows.push(res.row);
      done.set(key, num(t.optionPnlPct)); added++;
    } else { skipped.push({ book, id, ...(t.setup && book === "engine" ? { setup: t.setup } : {}), ...(t.trial ? { trial: true } : {}), symbol: t.symbol, exitDate: t.exitDate, why: res.skip }); aside.add(key); }
  }
  rows.sort((a, b) => Date.parse(b.exitDate) - Date.parse(a.exitDate));
  const kept = rows.slice(0, keep);
  const used = new Set();
  for (const t of [...(engines?.open || []), ...(picks?.open || [])]) { const r = nearestRun(runs, t?.entryDate); if (r) used.add(r.at); }
  return {
    file: { version: TRADE_EARNED_VERSION, builtAtIso: nowIso, rows: kept, skipped: skipped.slice(-200), runs: runs.filter((r) => used.has(r.at)), waiting, summary: summarizeEarned(kept) },
    added, waiting,
  };
}

// ---------------------------------------------------------------------------
// Averages
// ---------------------------------------------------------------------------

const weekOf = (iso) => { const d = new Date(`${etClock(Date.parse(iso)).date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

// Mean and t value with one vote an entry week: trades opened in the same
// week share a market, so they are not separate evidence.
export function weeklyT(rows, valueOf) {
  const v = rows.map((r) => ({ w: weekOf(r.entryDate), x: valueOf(r) })).filter((r) => fin(r.x));
  if (!v.length) return { n: 0, weeks: 0, mean: null, t: null };
  const mean = sum(v.map((r) => r.x)) / v.length, by = new Map();
  for (const r of v) by.set(r.w, (by.get(r.w) || 0) + r.x - mean);
  const G = by.size, se = G > 1 ? Math.sqrt((sum([...by.values()].map((x) => x * x)) * G) / (G - 1)) / v.length : 0;
  return { n: v.length, weeks: G, mean: r2(mean), t: se > 1e-9 ? r2(mean / se) : null };
}

export function verdictOf({ n, weeks, t }, minTrades = TRADE_EARNED.minTrades) {
  if (n < minTrades || weeks < TRADE_EARNED.minWeeks || t == null) return "early";
  return t >= IC_BAR.t ? "watch" : t <= -IC_BAR.t ? "behind" : "unproven";
}

function groupRow(rows) {
  const avg = (f) => r2(sum(rows.map(f)) / rows.length);
  const left = weeklyT(rows, (r) => r.parts.left);
  const out = { n: rows.length, weeks: left.weeks, pnl: avg((r) => r.pnl), parts: Object.fromEntries(ALL_PARTS.filter((k) => rows.some((r) => r.parts[k] != null)).map((k) => [k, avg((r) => r.parts[k] ?? 0)])), leftT: left.t, verdict: verdictOf(left) };
  const opt = rows.filter((r) => r.kind === "option" && fin(r.shares));
  if (opt.length === rows.length) {
    const gap = weeklyT(opt, (r) => r.pnl - r.shares);
    out.shares = avg((r) => r.shares);
    out.vsShares = { mean: gap.mean, t: gap.t, better: opt.filter((r) => r.pnl > r.shares).length, verdict: verdictOf(gap, TRADE_EARNED.optionVsShares) };
  }
  return out;
}

// Calls, puts and shares are never averaged together: a put earns from the
// other side of the same market.
export function summarizeEarned(rows) {
  const by = new Map();
  for (const r of rows) {
    const group = r.kind === "shares" ? "shares" : r.side;
    const key = [r.book, r.engine || "", r.trial ? "trial" : "own", group].join("|");
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(r);
  }
  const groups = [...by.entries()].map(([key, list]) => { const [book, engine, own, group] = key.split("|"); return { book, ...(engine ? { engine } : {}), ...(own === "trial" ? { trial: true } : {}), group, ...groupRow(list) }; })
    .sort((a, b) => b.n - a.n);
  return { bar: { t: IC_BAR.t, minTrades: TRADE_EARNED.minTrades, minWeeks: TRADE_EARNED.minWeeks, optionVsShares: TRADE_EARNED.optionVsShares }, n: rows.length, groups };
}
