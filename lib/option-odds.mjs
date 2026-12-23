// Odds from option prices (2026-12-22, look-ahead fix 6).
//
// What a stock's options say about where it may trade: the chance it closes
// below (or above) a price on each expiry, the chance it touches that price
// on the way, the range options cover 80% of the time, and how much of a move
// is priced for a dated event. No fetch, no AI: the option chains the build
// already holds.
//
// The maths. For one expiry the out-of-the-money puts and calls with a live
// two-sided quote are turned into volatilities (Black-76 on the forward the
// near-the-money pairs imply). The volatility between strikes is interpolated,
// so the price of a put can be read at any strike; its slope against the
// strike is the chance the stock closes below it. Slopes are taken over a
// tenth of a standard deviation and then made to rise with price (a chance can
// not fall as the price goes up), so one bad quote bends the curve instead of
// breaking it. Prices outside the quoted strikes are not read.
//
// What the number is. A market price for that outcome, not a forecast: it
// holds a premium for fear, so options put more weight on a crash than has
// happened on average, and it takes the risk-free rate as the drift. Every
// place that shows one says "option-implied". The Calibration lab grades them
// (lib/forward-calls.mjs).
//
// The chance of touching a price before the expiry is about twice the chance
// of finishing past it (exact for a random walk with no drift), capped at 100%.

import { ncdf, expiryCloseEpochSec } from "./greeks.mjs";

export const OPTION_ODDS_VERSION = 1;
export const OPTION_ODDS_TARGET_DAYS = Object.freeze([30, 90, 180, 365]);
export const OPTION_ODDS_NOTE = "Option-implied: what option prices say, not a forecast. They hold a premium for fear, so big drops look more likely than they have been on average.";
const YEAR_SEC = 365.25 * 86400;
const MIN_STRIKES = 6;
const IV_MIN = 0.03, IV_MAX = 4;

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null; };
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);
const pdf = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function optionOddsOn(env = process.env) { return !/^(?:0|false|off|no)$/i.test(String(env?.OPTION_ODDS ?? "1").trim()); }

// Undiscounted Black-76 price on forward F.
function black(type, F, K, T, v) {
  const sd = v * Math.sqrt(T), d1 = (Math.log(F / K) + sd * sd / 2) / sd, d2 = d1 - sd;
  return type === "call" ? F * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - F * ncdf(-d1);
}
// Volatility that gives `price` (undiscounted); null outside the bracket.
function volOf(type, F, K, T, price) {
  const floor = Math.max(0, type === "call" ? F - K : K - F);
  if (!(price > floor + 1e-9)) return null;
  let lo = IV_MIN, hi = IV_MAX;
  if (black(type, F, K, T, lo) > price || black(type, F, K, T, hi) < price) return null;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (black(type, F, K, T, m) < price) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
// A two-sided quote narrow enough to say something: at most half the mid
// wide, or 15 cents on a cheap option.
function midOf(c) {
  const b = num(c?.b), a = num(c?.a);
  if (!(b > 0) || !(a >= b)) return null;
  const m = (a + b) / 2;
  return a - b <= Math.max(0.5 * m, 0.15) ? m : null;
}

// One expiry's fitted curve, or null when too few strikes have a live quote.
export function expiryCurve(chain, { spot, expSec, nowSec, r = 0.045 } = {}) {
  const S = pos(spot);
  const closeSec = expiryCloseEpochSec(Number(expSec));
  if (!S || !Number.isFinite(closeSec) || !(closeSec > nowSec)) return null;
  const T = (closeSec - nowSec) / YEAR_SEC;
  const grow = Math.exp(r * T);
  const side = (rows) => { const m = new Map(); for (const c of Array.isArray(rows) ? rows : []) { const k = pos(c?.s), p = midOf(c); if (k && p) m.set(k, p); } return m; };
  const calls = side(chain?.c), puts = side(chain?.p);
  // The forward: put-call parity at the strikes nearest the price, kept near
  // the plain carry (a wide or stale pair must not move it far).
  const plain = S * grow;
  const pairs = [...calls.keys()].filter((k) => puts.has(k) && Math.abs(k / S - 1) < 0.1).sort((a, b) => Math.abs(a - S) - Math.abs(b - S)).slice(0, 5);
  const par = pairs.length ? median(pairs.map((k) => k + grow * (calls.get(k) - puts.get(k)))) : plain;
  const F = Math.abs(par / plain - 1) <= 0.03 ? par : plain;
  let pts = [];
  for (const [k, p] of puts) if (k <= F) { const v = volOf("put", F, k, T, p * grow); if (v) pts.push({ k, v }); }
  for (const [k, p] of calls) if (k > F) { const v = volOf("call", F, k, T, p * grow); if (v) pts.push({ k, v }); }
  pts.sort((a, b) => a.k - b.k);
  // A strike whose volatility stands far off both neighbours is a bad quote.
  pts = pts.filter((p, i) => {
    const near = pts.slice(Math.max(0, i - 2), i + 3).filter((q) => q !== p).map((q) => q.v);
    return near.length < 2 || Math.abs(p.v / median(near) - 1) <= 0.25;
  });
  if (pts.length < MIN_STRIKES || !pts.some((p) => p.k < F) || !pts.some((p) => p.k > F)) return null;
  const vol = (K) => {
    if (K <= pts[0].k) return pts[0].v;
    const last = pts[pts.length - 1];
    if (K >= last.k) return last.v;
    let i = 1;
    while (pts[i].k < K) i++;
    const a = pts[i - 1], b = pts[i], w = Math.log(K / a.k) / Math.log(b.k / a.k);
    return a.v + (b.v - a.v) * w;
  };
  const atm = vol(F), sd = atm * Math.sqrt(T);
  if (!(sd > 0)) return null;
  // The chance of closing below K, on a grid from the lowest quoted strike to
  // the highest.
  const put = (K) => black("put", F, K, T, vol(K));
  const lo = pts[0].k, hi = pts[pts.length - 1].k;
  const h = Math.max(0.1 * sd, 0.004);
  const N = 80, grid = [];
  for (let i = 0; i <= N; i++) {
    const K = lo * Math.pow(hi / lo, i / N), up = K * Math.exp(h), dn = K * Math.exp(-h);
    grid.push({ k: K, p: Math.min(1, Math.max(0, (put(up) - put(dn)) / (up - dn))) });
  }
  // Pool neighbours that go the wrong way (isotonic fit).
  const blocks = [];
  for (const g of grid) {
    blocks.push({ sum: g.p, n: 1 });
    while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) {
      const b = blocks.pop(); const a = blocks[blocks.length - 1]; a.sum += b.sum; a.n += b.n;
    }
  }
  let gi = 0;
  for (const b of blocks) for (let j = 0; j < b.n; j++) grid[gi++].p = b.sum / b.n;
  const below = (K) => {
    if (!(K >= lo && K <= hi)) return null;
    let i = 1;
    while (i < N && grid[i].k < K) i++;
    const a = grid[i - 1], b = grid[i], w = (K - a.k) / (b.k - a.k);
    return a.p + (b.p - a.p) * Math.min(1, Math.max(0, w));
  };
  // The price options put a share `q` of the odds below; null when it falls
  // outside the quoted strikes.
  const at = (q) => {
    if (grid[0].p > q || grid[N].p < q) return null;
    let i = 1;
    while (i < N && grid[i].p < q) i++;
    const a = grid[i - 1], b = grid[i], w = b.p > a.p ? (q - a.p) / (b.p - a.p) : 0;
    return a.k + (b.k - a.k) * Math.min(1, Math.max(0, w));
  };
  return { expSec: Number(expSec), closeSec, T, days: Math.max(1, Math.round((closeSec - nowSec) / 86400)), date: new Date(Number(expSec) * 1000).toISOString().slice(0, 10), F, atm, strikes: pts.length, lo, hi, below, at };
}

// Every expiry of a stock that can be read, soonest first.
export function oddsCurves(data, { nowSec = Date.now() / 1000, r = 0.045 } = {}) {
  const spot = pos(data?.spot);
  if (!spot) return [];
  const all = { ...(data?._leapsChains || {}), ...(data?.chains || {}) };
  return Object.keys(all).map((e) => { try { return expiryCurve(all[e], { spot, expSec: Number(e), nowSec, r }); } catch { return null; } })
    .filter(Boolean).sort((a, b) => a.closeSec - b.closeSec);
}

// The expiries shown: the one nearest each target (30, 90, 180 and 365 days),
// at least 10 days out, each used once.
export function shownCurves(curves, targets = OPTION_ODDS_TARGET_DAYS) {
  const out = [];
  for (const t of targets) {
    const c = curves.filter((x) => x.days >= 10 && Math.abs(x.days - t) <= t * 0.5).sort((a, b) => Math.abs(a.days - t) - Math.abs(b.days - t))[0];
    if (c && !out.includes(c)) out.push(c);
  }
  return out.sort((a, b) => a.closeSec - b.closeSec);
}

// The chance of a price on one expiry: closing past it (below when the price
// is under today's, above when over) and touching it on the way.
export function priceOdds(curve, price, spot) {
  const K = pos(price), S = pos(spot);
  if (!curve || !K || !S) return null;
  const b = curve.below(K);
  if (b == null) return null;
  const past = K < S ? b : 1 - b;
  return { date: curve.date, days: curve.days, past: r2(past), touch: r2(Math.min(1, 2 * past)) };
}

// The prices worth asking about, from what the site already holds. A level
// within 1% of an earlier one, or of today's price, is left out.
export function keyLevels(data, extra = []) {
  const f = data?.fundamentals || {}, spot = pos(data?.spot);
  const list = [
    { id: "target-low", label: "Lowest analyst target", price: f.targetLowPrice },
    { id: "target-mean", label: "Average analyst target", price: f.targetMeanPrice },
    { id: "target-high", label: "Highest analyst target", price: f.targetHighPrice },
    { id: "low-52w", label: "52-week low", price: f.fiftyTwoWeekLow },
    { id: "high-52w", label: "52-week high", price: f.fiftyTwoWeekHigh },
    ...extra,
  ];
  const out = [];
  for (const l of list) {
    const p = pos(l.price);
    if (!p || !spot || Math.abs(p / spot - 1) < 0.01) continue;
    if (out.some((o) => Math.abs(o.price / p - 1) < 0.01)) continue;
    out.push({ ...l, price: r2(p) });
  }
  return out.sort((a, b) => a.price - b.price);
}

// The block a stock carries: each shown expiry's 80% range, middle and usual
// move, and the odds at each level. Null with no readable expiry.
export function optionOdds(data, { nowSec = Date.now() / 1000, r = 0.045, levels = null, curves = null } = {}) {
  const spot = pos(data?.spot);
  if (!spot) return null;
  const shown = shownCurves(curves || oddsCurves(data, { nowSec, r }));
  if (!shown.length) return null;
  const lv = (levels || keyLevels(data)).map((l) => {
    const odds = shown.map((c) => priceOdds(c, l.price, spot));
    return { id: l.id, label: l.label, price: l.price, side: l.price < spot ? "below" : "above", awayPct: r1((l.price / spot - 1) * 100), odds: odds.map((o) => (o ? { past: o.past, touch: o.touch } : null)) };
  }).filter((l) => l.odds.some(Boolean));
  return {
    v: OPTION_ODDS_VERSION, spot: r2(spot),
    expiries: shown.map((c) => ({
      date: c.date, days: c.days, ivPct: r1(c.atm * 100), strikes: c.strikes,
      // The average move, up or down, that this volatility stands for.
      movePct: r1(c.atm * Math.sqrt(c.T) * Math.sqrt(2 / Math.PI) * 100),
      lo: r2(c.at(0.1)), mid: r2(c.at(0.5)), hi: r2(c.at(0.9)),
    })),
    levels: lv,
  };
}

// How big a move options price through a dated event. `toDatePct`: the average
// move, either way, from now to the first expiry at or after it. `eventPct`:
// the part above an ordinary stretch of days, read from the expiries on either
// side of the date when they sit within `gapDays` of each other: the variance
// between them, less what the same days would hold at the calmer of the
// neighbouring rates. Null parts mean the options can not say.
export function eventMove(curves, dateIso, { nowSec = Date.now() / 1000, gapDays = 10, atSec = null } = {}) {
  const d = String(dateIso || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Array.isArray(curves) || !curves.length) return null;
  const cs = [...curves].sort((a, b) => a.closeSec - b.closeSec);
  // An expiry on the day itself closes before an event at or after the bell.
  const i = cs.findIndex((c) => c.date >= d && !(atSec > 0 && c.closeSec <= atSec));
  if (i < 0) return null;
  const after = cs[i], before = cs[i - 1] || null, next = cs[i + 1] || null;
  const avg = (varr) => Math.sqrt(varr) * Math.sqrt(2 / Math.PI) * 100;
  const w = (c) => c.atm * c.atm * c.T;
  const out = { through: after.date, days: after.days, toDatePct: r1(avg(w(after))), eventPct: null };
  const span = before ? after.T - before.T : after.T;
  if (span * 365.25 <= gapDays) {
    const inside = w(after) - (before ? w(before) : 0);
    const rates = [];
    if (before) rates.push(w(before) / before.T);
    if (next && next.T > after.T) { const v = (w(next) - w(after)) / (next.T - after.T); if (v > 0) rates.push(v); }
    if (rates.length && inside > 0) {
      const extra = inside - Math.min(...rates) * span;
      // Under half a percent is inside the noise of the quotes.
      if (extra > 0 && avg(extra) >= 0.5) out.eventPct = r1(avg(extra));
    }
  }
  return out;
}
