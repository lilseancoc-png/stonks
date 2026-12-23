// The move-size read for a logged test signal (2026-12-22, order flow
// research). Most keys in lib/shadow-signals.mjs are guesses about direction,
// and lib/shadow-research.mjs scores them on it. Dealer gamma is not: when
// dealers hold positive gamma they trade against the move, so the stock
// should move less, up or down alike. Scoring that on direction would fail it
// for the wrong reason, so the keys in SIZE_KEYS are scored here, on size.
//
// Each logged day gives one rank correlation, across the covered stocks,
// between the key and the size of the next five sessions' move:
//   size = |move after beta and sector are taken out| / the stock's own usual
//          five-session move (its daily standard deviation over the 20
//          sessions up to that day x the square root of 5).
// Dividing by its own usual move matters: gamma is high after quiet weeks and
// quiet weeks follow quiet weeks, so without it the key would be credited for
// that alone. `partial` is the same read with `vrp` held fixed (implied less
// realized volatility, already logged), so it asks whether gamma says more
// than the option prices do. Funds are left out: taking the market out leaves
// an index fund with almost no move whatever its gamma, and index funds carry
// the most gamma, so they would pass the test on their own.
//
// Read only. Nothing here scores a stock, sizes a trade or picks one.
import { spearman, RESEARCH_MIN_NAMES } from "./grade-research.mjs";
import { PASS_RULE } from "./pass-rule.mjs";

// The key and the sign the idea predicts (-1: more of it, smaller moves).
export const SIZE_KEYS = Object.freeze({ gxn: -1 });
export const SIZE_HORIZON = 5;
export const SIZE_VOL_SESSIONS = 20;
export const SIZE_CONTROL = "vrp";
// An average of 0.05 the predicted way in both halves, a t on days whose
// windows do not overlap, and 0.02 left with `vrp` held fixed. Judged once, at
// t 3 on 126 days (lib/pass-rule.mjs); at t 2.5 from 40 days on it is watched.
export const SIZE_PASS = Object.freeze({ days: PASS_RULE.days, ic: 0.05, t: PASS_RULE.passT, partial: 0.02 });
export const SIZE_WATCH = Object.freeze({ ...SIZE_PASS, days: 40, t: PASS_RULE.watchT });

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r4 = (v) => (Number.isFinite(v) ? Math.round(v * 10000) / 10000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function tStat(xs) {
  if (xs.length < 3) return null;
  const m = mean(xs), v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return v > 0 ? m / Math.sqrt(v / xs.length) : null;
}

// A stock's usual move over the horizon, in %, from the sessions up to `date`.
export function usualMove(stock, date, horizon = SIZE_HORIZON) {
  let i = stock?.index?.get?.(date);
  if (i == null) return null;
  const rets = [];
  for (; i > 0 && rets.length < SIZE_VOL_SESSIONS; i--) {
    const a = num(stock.closes[i - 1]), b = num(stock.closes[i]);
    if (a > 0 && b > 0) rets.push((b / a - 1) * 100);
  }
  if (rets.length < SIZE_VOL_SESSIONS) return null;
  const m = mean(rets), sd = Math.sqrt(rets.reduce((s, x) => s + (x - m) ** 2, 0) / (rets.length - 1));
  return sd > 0 ? sd * Math.sqrt(horizon) : null;
}

export function sizeStatus(r, want, pass = SIZE_PASS) {
  if (!r || r.days < pass.days || r.ic == null) return "collecting";
  const way = (v) => v != null && v * want > 0;
  if (!way(r.ic) || Math.abs(r.ic) < pass.ic || !way(r.half1) || !way(r.half2)) return "no-help";
  if (r.t != null && r.t * want >= pass.t && way(r.partial) && Math.abs(r.partial) >= pass.partial) return "helps";
  return "unclear";
}

// rows: shadowDays() output, oldest first. series: { SYM: { dates, closes,
// index } }. movesOn(day) returns a Map SYM -> { residual } for the horizon.
// isFund(symbol) is true for a fund, which is left out. nonOverlap(dates)
// returns the dates whose windows do not overlap.
// partialOf(rows of { x, y, z }) is the partial rank correlation.
export function moveSizeRead(rows, key, { series = {}, movesOn, isFund = () => false, nonOverlap, partialOf } = {}) {
  const want = SIZE_KEYS[key];
  if (!want || !movesOn) return null;
  const stats = [];
  for (const day of rows) {
    const ki = day.shadow.keys.indexOf(key), ci = day.shadow.keys.indexOf(SIZE_CONTROL);
    if (ki < 0) continue;
    const moves = movesOn(day), pts = [];
    if (!moves?.size) continue;
    for (const [sym, vals] of Object.entries(day.shadow.rows)) {
      if (isFund(sym)) continue;
      const x = Array.isArray(vals) ? num(vals[ki]) : null, residual = num(moves.get(sym)?.residual), usual = x == null ? null : usualMove(series[sym], day.date);
      if (x == null || residual == null || usual == null) continue;
      pts.push({ x, y: Math.abs(residual) / usual, z: ci < 0 ? null : num(vals[ci]) });
    }
    if (pts.length < RESEARCH_MIN_NAMES || new Set(pts.map((p) => p.x)).size < 3) continue;
    const ic = spearman(pts.map((p) => [p.x, p.y]));
    if (ic == null) continue;
    const held = pts.filter((p) => p.z != null);
    stats.push({ date: day.date, n: pts.length, ic, partial: held.length >= RESEARCH_MIN_NAMES && partialOf ? partialOf(held) : null });
  }
  const ics = stats.map((s) => s.ic), half = Math.floor(ics.length / 2), apart = new Set(nonOverlap ? nonOverlap(stats.map((s) => s.date)) : []);
  const own = stats.filter((s) => apart.has(s.date)).map((s) => s.ic), t = tStat(own);
  return {
    horizon: SIZE_HORIZON, want, days: stats.length, names: stats.length ? Math.round(mean(stats.map((s) => s.n))) : 0,
    ic: r4(mean(ics)), t: t == null ? null : Math.round(t * 100) / 100, daysApart: own.length,
    half1: half ? r4(mean(ics.slice(0, half))) : null, half2: half ? r4(mean(ics.slice(half))) : null,
    partial: r4(mean(stats.map((s) => s.partial).filter((v) => v != null))),
  };
}
