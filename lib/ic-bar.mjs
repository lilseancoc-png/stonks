// One yardstick for "does this input order the stocks?" (2026-12-22), shared
// by the shadow-signal table (lib/shadow-research.mjs), the self-improving
// loop's inputs (lib/self-loop/) and the Evidence tab.
//
// Two rules, both from docs/top-picks.md "Crowd signals" as tightened on
// 2026-12-22:
//   1. The move an input is scored on is the adjusted move the grade research
//      uses (lib/grade-research.mjs): the stock's move less its own beta x
//      SPY's, less its sector peers' average. A raw move rewards an input for
//      picking high-beta names in a rising market.
//   2. A correlation is proven only with a t value of 2.5 or more either way
//      on dates whose windows do not overlap, and only if it also survives a
//      false-discovery check over every input tested beside it
//      (Benjamini-Hochberg at 10%). With 40-odd inputs a plain 0.03 average
//      passes on noise alone.
//
// Pure, no network, no AI.

import { adjustedMovesAt, prepareSeries, spearman } from "./grade-research.mjs";
import { tCdf } from "./self-loop/challengers.mjs";
import { stridedDailyMeans, tStat } from "./self-loop/scorecard.mjs";

export const IC_BAR = Object.freeze({ t: 2.5, fdr: 0.1 });

// Two-sided p value of a t statistic from `n` independent dates (Student t
// with n - 1 degrees of freedom: a dozen dates is far from the normal curve).
export function pOfT(t, n) {
  if (t == null || !Number.isFinite(Number(t)) || !(n >= 2)) return null;
  return Math.min(1, Math.max(0, 2 * (1 - tCdf(Math.abs(Number(t)), n - 1))));
}

// t of a single rank correlation over n pairs.
export function tOfRho(rho, n) {
  if (rho == null || !(n >= 4) || !(Math.abs(rho) < 1)) return null;
  return rho * Math.sqrt((n - 2) / (1 - rho * rho));
}

// Benjamini-Hochberg q values, in the order given; null stays null and is
// not counted as a test.
export function bhQ(ps) {
  const idx = ps.map((p, i) => [p, i]).filter(([p]) => p != null && Number.isFinite(p)).sort((a, b) => a[0] - b[0]);
  const out = ps.map(() => null);
  let q = 1;
  for (let k = idx.length - 1; k >= 0; k -= 1) {
    q = Math.min(q, (idx[k][0] * idx.length) / (k + 1));
    out[idx[k][1]] = q;
  }
  return out;
}

// The bar itself: a t value over the line, pointing the same way as the
// average it backs, and a q value inside the limit.
export function provenIc({ ic, t, q }, bar = IC_BAR) {
  return ic != null && t != null && Math.sign(t) === Math.sign(ic) && Math.abs(t) >= bar.t && q != null && q <= bar.fdr;
}

// Adjusted moves by date, cached: at(date, horizon, symbols) is a Map of
// SYMBOL -> { ret, residual }. null without SPY's own closes, and the caller
// then scores raw moves and says so.
export function adjustedMoveSource({ series, sectors = null, spy = "SPY" } = {}) {
  const ready = {};
  for (const [symbol, raw] of Object.entries(series || {})) {
    const next = raw?.dates && raw?.closes && raw?.index ? raw : prepareSeries(raw);
    if (next?.dates?.length >= 2) ready[symbol] = next;
  }
  const market = ready[spy];
  if (!market) return null;
  const cache = new Map();
  return {
    at(date, horizon, symbols) {
      const key = `${date}|${horizon}`;
      if (!cache.has(key)) cache.set(key, adjustedMovesAt(date, ready, market, sectors, horizon, symbols));
      return cache.get(key);
    },
  };
}

// Puts the adjusted 5- and 10-session moves on the loop's joined rows as `a5`
// and `a10` (the stock's own direction, never signed by the trade's side) and
// marks each row `adj`. Every name the day's runs scored is in that day's
// peer group, as every graded name is in the grade research. Returns whether
// it could. A row with no adjusted move yet keeps null, never the raw one.
export function attachAdjustedMoves(rows, { series, sectors = null, horizons = [5, 10] } = {}) {
  const source = rows?.length ? adjustedMoveSource({ series, sectors }) : null;
  if (!source) return false;
  const names = new Map();
  for (const r of rows) { if (!names.has(r.d)) names.set(r.d, new Set()); names.get(r.d).add(r.s); }
  for (const r of rows) {
    r.adj = true;
    for (const h of horizons) r[`a${h}`] = source.at(r.d, h, names.get(r.d)).get(r.s)?.residual ?? null;
  }
  return true;
}

// The grade's own rank skill from the run outcome rows (lib/picks-outcomes.mjs
// state): per run, the rank correlation of the grade total with the adjusted
// 10-session move, averaged, with a t value on one run day in ten. `raw` is
// the same read on the plain move from the run's spot, which is what the two
// direction-skill tests were registered on, so its t can be shown too.
export function gradeRankIc(outcomes, { series, sectors = null, horizon = 10 } = {}) {
  const keys = Array.isArray(outcomes?.keys) ? outcomes.keys : [];
  const at = Object.fromEntries(keys.map((k, i) => [k, i]));
  const rows = (outcomes?.rows || []).filter(Array.isArray).map((r) => ({ d: r[at.d], et: r[at.et], s: r[at.s], x: Number(r[at.tot] ?? 0) || 0, raw: r[at[`r${horizon}`]] ?? null }));
  const adjusted = attachAdjustedMoves(rows, { series, sectors, horizons: [horizon] });
  const read = (key, min) => {
    const runs = new Map();
    for (const r of rows) {
      if (r[key] == null) continue;
      const k = `${r.d}|${r.et}`;
      if (!runs.has(k)) runs.set(k, { d: r.d, pairs: [] });
      runs.get(k).pairs.push([r.x, Number(r[key])]);
    }
    const ics = [...runs.values()].filter((g) => g.pairs.length >= min).map((g) => ({ d: g.d, ic: spearman(g.pairs) })).filter((g) => g.ic != null);
    if (!ics.length) return null;
    const indep = stridedDailyMeans(ics, horizon), t = tStat(indep);
    return {
      runs: ics.length, days: new Set(ics.map((g) => g.d)).size,
      avg: Math.round((ics.reduce((a, g) => a + g.ic, 0) / ics.length) * 1000) / 1000,
      positiveShare: Math.round((ics.filter((g) => g.ic > 0).length / ics.length) * 100),
      t: t == null ? null : Math.round(t * 100) / 100, indep: indep.length,
    };
  };
  return { horizon, adjusted: adjusted ? read(`a${horizon}`, 5) : null, raw: read("raw", 5) };
}
