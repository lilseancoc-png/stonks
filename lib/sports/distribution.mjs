// Probability ranges (2026-12-11, Owner ask: "convert projections into
// probability distributions, so we understand how volatile a player or
// moneyline has been: deviations and other metrics"). Plan:
// https://claude.ai/artifact/NCbeuGzjVCNGZ3e5JaKzs9 (Phases 1 and 2).
//
// Pure math, no fetches, no AI. Three views of one player stat:
//   - past games: mean, median, standard deviation, CV, percentiles, skew,
//     boom / bust rates and his hit rate at every line, over his last 5, 10,
//     20 and 50 games and the season (sd and skew only from 10+ games);
//   - our model's curve: the forecast's whole distribution with its
//     25th-75th, 10th-90th and 5th-95th ranges, each with the curve's own
//     chance of landing inside it and how often it held on the model's
//     holdout against the chance it gave there;
//   - the market's curve: centered on the books' consensus landing spot with
//     the league's usual width; a Kalshi / Polymarket ladder or a fit across
//     books posting different lines is graded against it and replaces it per
//     stat only once the record shows it scoring better (named as the source).
// And for a game: margin, total and team-score bands from the team model,
// plus how the moneyline moved through the day and how far the books are apart.
//
// Display and record only: nothing here changes a pick, a chance used by a
// pick, best bets or the outlier list. Switch SPORTS_DISTRIBUTIONS=0.
import { MODEL_SPECS, varianceOf, quantilesOf, lineChances, calibratedCdf, rangeChance, RANGE_LEVELS, playerWidthOf } from './models.mjs';
import { normCdf, invNorm } from './normal.mjs';
import { fitLadder } from './venue-props.mjs';

export const DISTRIBUTION_VERSION = 'distribution-1';
export const distributionsOn = (env = process.env) => String(env?.SPORTS_DISTRIBUTIONS ?? '').trim() !== '0';
export const DIST = Object.freeze({
  windows: Object.freeze([['last5', 5], ['last10', 10], ['last20', 20], ['last50', 50]]),
  sdMin: 10,          // games before an sd or skew is shown (a 5-game sd is mostly noise)
  tagMin: 20,         // games before a steady / swingy tag
  steady: 0.85,       // his spread at most this share of the usual spread at his average
  swingy: 1.15,       // at least this share
  boom: 1.25, bust: 0.75, // share of games at 125%+ / 75%- of his average
  maxLines: 15,       // generated ladder lines (posted lines are added on top)
  // A market width outside this share of the league width is a bad fit (two
  // books one point apart with noisy prices), so the league width is kept.
  fitBand: Object.freeze([0.5, 2]),
  ladderBand: Object.freeze([0.3, 3]),
});
// Key numbers shown for NFL margins (the most common final margins).
const KEY_MARGINS = Object.freeze({ nfl: Object.freeze([3, 7, 10, 14]) });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);

// ---- Past games ------------------------------------------------------------
// The p-th quantile with linear interpolation between order statistics
// (spreadsheet PERCENTILE.INC), from an ascending list.
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const h = (sorted.length - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
  return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
}

// The numbers for one set of games (values in any order).
export function spreadStats(values) {
  const v = values.filter(isNum);
  const n = v.length;
  if (!n) return { games: 0 };
  const s = v.slice().sort((a, b) => a - b);
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const out = { games: n, mean: r2(mean), median: r2(percentile(s, 0.5)), min: s[0], max: s[n - 1] };
  if (n >= 5) { out.p25 = r2(percentile(s, 0.25)); out.p75 = r2(percentile(s, 0.75)); }
  if (n >= DIST.sdMin) {
    const m2 = v.reduce((a, x) => a + (x - mean) ** 2, 0);
    const sd = Math.sqrt(m2 / (n - 1));
    out.sd = r2(sd);
    out.cv = mean > 0 ? r3(sd / mean) : null;
    out.p10 = r2(percentile(s, 0.1)); out.p90 = r2(percentile(s, 0.9));
    // Sample skew (adjusted Fisher-Pearson): above 0 = a long upper tail
    // (rare big games), below 0 = a long lower tail.
    const pop = Math.sqrt(m2 / n);
    out.skew = pop > 0 ? r2((v.reduce((a, x) => a + (x - mean) ** 3, 0) / n) / pop ** 3 * Math.sqrt(n * (n - 1)) / (n - 2)) : 0;
  }
  if (mean > 0) {
    out.boom = r3(v.filter((x) => x >= DIST.boom * mean).length / n);
    out.bust = r3(v.filter((x) => x <= DIST.bust * mean).length / n);
  }
  return out;
}

// Every window, newest first: last 5 / 10 / 20 / 50 and the season.
// A longer window is shown only once he has more games than the shorter one
// (the Pick Builder's rule): last 10 from 6 games, 20 from 11, 50 from 21.
const SHOW_FROM = Object.freeze({ last5: 1, last10: 6, last20: 11, last50: 21 });
export function pastWindows(values, seasonValues = null) {
  const out = {};
  for (const [k, n] of DIST.windows) if (values.length >= SHOW_FROM[k]) out[k] = spreadStats(values.slice(0, n));
  if (seasonValues && seasonValues.length) out.season = spreadStats(seasonValues);
  return out;
}

// Half-point lines across his usual range (10th to 90th percentile of the
// values), on a round step so at most DIST.maxLines come back: 0.5, 1.5 ...
// for counts; 9.5, 19.5 ... (that is 10+, 20+) for yards.
export function ladderLines(values, posted = []) {
  const s = values.filter(isNum).sort((a, b) => a - b);
  const lines = new Set(posted.filter(isNum));
  if (s.length >= 5) {
    const lo = percentile(s, 0.1), hi = percentile(s, 0.9);
    const step = [1, 2, 5, 10, 25, 50].find((st) => (hi - lo) / st <= DIST.maxLines - 1) || 50;
    for (let k = Math.max(1, Math.ceil((lo + 0.5) / step)); k * step - 0.5 <= hi + 1e-9; k++) lines.add(k * step - 0.5);
    if (![...lines].some((l) => l >= lo && l <= hi)) lines.add(Math.floor(percentile(s, 0.5)) + 0.5);
  }
  return [...lines].sort((a, b) => a - b);
}

// How often he went over each line in each window. Games that landed exactly
// on a whole line are left out and counted apart (null when all of them did).
export function hitLadder(values, seasonValues, lines) {
  const wins = [['last10', values.slice(0, 10)], ['last20', values.slice(0, 20)], ['last50', values.slice(0, 50)], ['season', seasonValues || []]].filter(([, v]) => v.length);
  return {
    games: Object.fromEntries(wins.map(([k, v]) => [k, v.length])),
    rows: lines.map((line) => {
      const over = {}, push = {};
      for (const [k, v] of wins) {
        const p = v.filter((x) => x === line).length;
        over[k] = v.length > p ? r3(v.filter((x) => x > line).length / (v.length - p)) : null;
        if (p) push[k] = p;
      }
      return { line, over, ...(Object.keys(push).length ? { pushes: push } : {}) };
    }),
  };
}

// Steady or swingy: his spread over his last 20-50 games against the usual
// spread for a player with his average (the model's league-wide rule).
export function swingTag({ values, sport, stat, model }) {
  const v = values.slice(0, 50).filter(isNum);
  if (v.length < DIST.tagMin) return null;
  const st = spreadStats(v);
  const spread = model?.context?.spread?.[stat];
  if (!spread || !MODEL_SPECS[sport]?.[stat] || !(st.mean > 0)) return { games: st.games, sd: st.sd, cv: st.cv, ratio: null, tag: null };
  const usual = Math.sqrt(varianceOf(spread, st.mean));
  const ratio = usual > 0 ? st.sd / usual : null;
  return { games: st.games, sd: st.sd, cv: st.cv, usual_sd: r2(usual), ratio: r2(ratio),
    tag: ratio == null ? null : ratio >= DIST.swingy ? 'swingy' : ratio <= DIST.steady ? 'steady' : 'usual' };
}

// ---- Our model's curve -----------------------------------------------------
const QS = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95];
// The model's whole curve at one mean: percentiles, the three ranges with how
// often each held on the holdout, the distribution for a chart and the Over
// chance at each line. `mean` is the forecast's (forecastStat) mean.
export function modelCurve({ sport, stat, model, mean, lines = [], playerId = null }) {
  const spec = MODEL_SPECS[sport]?.[stat], spread = model?.context?.spread?.[stat];
  if (!spec || !spread || !isNum(spread.a) || !isNum(spread.b) || !(mean > 0)) return null;
  const dist = spec.dist, cal = model.context.calibration?.[stat] || null, pw = playerWidthOf(model, stat, playerId);
  const q = quantilesOf(dist, mean, spread, QS, cal);
  const at = (p) => q[QS.indexOf(p)];
  const tested = model.evaluation?.[stat]?.test?.ranges || null;
  const ranges = {};
  for (const [k, [lo, hi]] of Object.entries(RANGE_LEVELS)) {
    // stated: the percentiles' gap (50 / 80 / 90%); chance: this curve's own
    // chance of landing on or between the whole-number ends (more than stated
    // on a low count); held / expected: on the holdout, how often the range
    // held and how often the curve said it would. The verdict reads held
    // against expected (against stated before a refit measures expected).
    const stated = Math.round((hi - lo) * 100) / 100, low = at(lo), high = at(hi);
    const held = tested && isNum(tested[k]) ? tested[k] : null, expected = isNum(tested?.expected?.[k]) ? tested.expected[k] : null;
    const base = expected ?? stated;
    ranges[k] = { low, high, stated, chance: r3(rangeChance(dist, mean, spread, low, high, cal)), held, expected,
      ...(held != null ? { verdict: held - base >= 0.05 ? 'too_wide' : base - held >= 0.05 ? 'too_narrow' : 'about_right' } : {}) };
  }
  // The distribution for a chart: each whole number's chance (counts), or
  // bands of a round width (yards), from the 1st to the 99th percentile.
  const ends = quantilesOf(dist, mean, spread, [0.005, 0.995], cal);
  const width = Math.max(1, [1, 2, 5, 10, 20, 25, 50].find((w) => (ends[1] - ends[0]) / w <= 40) || 50);
  const start = Math.floor(ends[0] / width) * width;
  const cdf = (k) => (k < 0 ? 0 : calibratedCdf(dist, mean, spread, k, cal));
  const p = [];
  for (let x = start; x <= ends[1]; x += width) p.push(Math.round((cdf(x + width - 1) - cdf(x - 1)) * 1e5) / 1e5);
  // Mean and spread of the curve as drawn (recalibration can move both).
  let m = 0, m2 = 0, m3 = 0, tot = 0;
  p.forEach((w, i) => { const x = start + i * width + (width - 1) / 2; tot += w; m += w * x; });
  m = tot > 0 ? m / tot : mean;
  p.forEach((w, i) => { const x = start + i * width + (width - 1) / 2; m2 += w * (x - m) ** 2; m3 += w * (x - m) ** 3; });
  const sdDrawn = tot > 0 ? Math.sqrt(m2 / tot) : null;
  return {
    dist, mean: r2(mean), sd: r2(Math.sqrt(varianceOf(spread, mean))), skew: sdDrawn > 0 ? r2((m3 / tot) / sdDrawn ** 3) : null,
    median: at(0.5), percentiles: { p5: at(0.05), p10: at(0.1), p25: at(0.25), p50: at(0.5), p75: at(0.75), p90: at(0.9), p95: at(0.95) },
    ranges, ranges_tested_on: tested?.n ?? null, recalibrated: Boolean(cal && !(cal.a === 0 && cal.b === 1)),
    curve: { start, step: width, p },
    // The chance at each line, with his own width where the stat passed
    // (sports-model-12: lines away from the projection only); league_over
    // beside it wherever that moved it. The curve and ranges above keep the
    // league width, which is what the range record tests.
    over: lines.map((line) => {
      const o = r3(lineChances(mean, spread, 'over', line, dist, cal, pw).win), l = pw ? r3(lineChances(mean, spread, 'over', line, dist, cal).win) : o;
      return l !== o ? { line, over: o, league_over: l } : { line, over: o };
    }),
    player_width: pw ? { factor: pw.factor, games: pw.games, sides: pw.sides } : null,
  };
}

// ---- The market's curve ----------------------------------------------------
// A normal curve through the books' prices when 3+ books post at least two
// different lines: each book's line and no-vig Over chance is one point.
export function booksFit(books) {
  const pts = (books || []).filter((b) => isNum(b.line) && isNum(b.over_no_vig) && b.over_no_vig > 0 && b.over_no_vig < 1).map((b) => ({ line: b.line, p: b.over_no_vig }));
  if (pts.length < 3 || new Set(pts.map((x) => x.line)).size < 2) return null;
  const fit = fitLadder(pts);
  return fit ? { ...fit, points: pts.length, lines: new Set(pts.map((x) => x.line)).size } : null;
}

// grid: gridFromSeries / buildBookGrid output (its consensus landing spot and
// the league width at it); ladders: this player's Kalshi / Polymarket ladders
// (venue-props.mjs, with `fit`). The center is always the books' consensus
// when one is priced. The width is the league's usual width at that number
// unless trustWidth: a ladder's width or a fit across books posting different
// lines (the first that fits) rides along as `candidate_width`, and the graded
// record compares the two (on Dec 3-8 NBA results the books' fit scored worse
// than the league width). trustWidth comes from that record, per stat
// (widthTrusted, distribution-record.mjs); the freeze always passes it so the
// candidate is what gets graded.
export function marketCurve({ grid = null, ladders = [], lines = [], trustWidth = false }) {
  const leagueSd = isNum(grid?.sd) && grid.sd > 0 ? grid.sd : null;
  const ladder = (ladders || []).filter((l) => l?.fit && isNum(l.fit.sd) && l.fit.sd > 0)
    .sort((a, b) => (b.rungs?.length || 0) - (a.rungs?.length || 0) || (a.venue === 'kalshi' ? -1 : 1))[0] || null;
  let center = isNum(grid?.consensus?.landing) ? grid.consensus.landing : null, centerSource = center != null ? 'books_consensus' : null;
  if (center == null && ladder) { center = ladder.fit.landing; centerSource = ladder.venue; }
  if (center == null) return null;
  const inBand = (sd, [lo, hi]) => leagueSd == null || (sd >= lo * leagueSd && sd <= hi * leagueSd);
  let sd = null, source = null, detail = null;
  if (ladder && inBand(ladder.fit.sd, DIST.ladderBand)) { sd = ladder.fit.sd; source = ladder.venue; detail = { rungs: ladder.rungs?.length || 0, ladder_landing: ladder.fit.landing }; }
  if (sd == null) {
    const fit = booksFit(grid?.books);
    if (fit && inBand(fit.sd, DIST.fitBand)) { sd = fit.sd; source = 'books_fit'; detail = { points: fit.points, lines: fit.lines, fit_landing: fit.landing }; }
    else if (fit) detail = { rejected_fit_sd: fit.sd, points: fit.points };
  }
  let candidate = null;
  if (sd != null && leagueSd != null && !trustWidth) { candidate = { source, sd: r2(sd), ...detail }; sd = leagueSd; source = 'league'; detail = null; }
  if (sd == null && leagueSd != null) { sd = leagueSd; source = 'league'; }
  if (sd == null) return null;
  const z = (p) => center + sd * invNorm(p);
  return {
    center: r2(center), center_source: centerSource, sd: r2(sd), source, ...(detail ? { detail } : {}), ...(candidate ? { candidate_width: candidate } : {}),
    books: grid?.consensus?.books ?? 0, league_sd: r2(leagueSd),
    percentiles: { p5: r1(Math.max(0, z(0.05))), p10: r1(Math.max(0, z(0.1))), p25: r1(Math.max(0, z(0.25))), p50: r1(Math.max(0, center)), p75: r1(z(0.75)), p90: r1(z(0.9)), p95: r1(z(0.95)) },
    over: lines.map((line) => ({ line, over: r3(1 - normCdf((line - center) / sd)) })),
  };
}

// The model and the market at each line, side by side.
export function compareCurves(model, market) {
  if (!model || !market) return null;
  const mk = new Map((market.over || []).map((x) => [x.line, x.over]));
  return {
    model_minus_market: r2(model.mean - market.center),
    width_ratio: model.sd > 0 ? r2(market.sd / model.sd) : null,
    lines: (model.over || []).filter((x) => mk.has(x.line)).map((x) => ({ line: x.line, model: x.over, market: mk.get(x.line), gap: r3(x.over - mk.get(x.line)) })),
  };
}

// Every posted line for one series of the line history at its newest step:
// PrizePicks standard / Goblin / Demon and each book's main line.
export function postedLines(grid) {
  const out = [];
  if (isNum(grid?.prizepicks?.line)) out.push({ line: grid.prizepicks.line, kind: 'prizepicks' });
  for (const l of grid?.prizepicks?.goblin || []) if (isNum(l)) out.push({ line: l, kind: 'goblin' });
  for (const l of grid?.prizepicks?.demon || []) if (isNum(l)) out.push({ line: l, kind: 'demon' });
  for (const b of grid?.books || []) if (isNum(b.line)) out.push({ line: b.line, kind: 'book', book: b.book });
  return out;
}

// The Range tab's chart: one set of bins for his last 50 games (share in each
// bin), the model's curve and the market's, on the model's own step when it
// has one (each whole number for counts, round bands for yards).
export function chartBins({ values, model = null, market = null }) {
  const v = values.slice(0, 50).filter(isNum);
  if (!v.length && !model && !market) return null;
  const pts = [...v];
  if (model) pts.push(model.percentiles.p5, model.percentiles.p95);
  if (market) pts.push(market.center - 2.33 * market.sd, market.center + 2.33 * market.sd);
  const lo = Math.max(0, Math.min(...pts)), hi = Math.max(...pts);
  let step = model?.curve?.step || [1, 2, 5, 10, 20, 25, 50].find((w) => (hi - lo) / w <= 40) || 50;
  let start = Math.floor(lo / step) * step;
  if (model?.curve) start = Math.min(model.curve.start, model.curve.start - Math.ceil((model.curve.start - lo) / step) * step);
  const n = Math.min(80, Math.max(1, Math.floor((Math.max(hi, model?.curve ? model.curve.start + (model.curve.p.length - 1) * step : hi) - start) / step) + 1));
  const past = new Array(n).fill(0);
  for (const x of v) { const i = Math.floor((x - start) / step); if (i >= 0 && i < n) past[i]++; }
  const out = { start, step, games: v.length, past: past.map((c) => (v.length ? r3(c / v.length) : 0)) };
  if (model?.curve) {
    const off = Math.round((model.curve.start - start) / step);
    out.model = Array.from({ length: n }, (_, i) => r3(model.curve.p[i - off] ?? 0));
  }
  if (market) {
    const F = (x) => normCdf((x - market.center) / market.sd);
    // The same whole-number bands as the model (x - 0.5 to x + step - 0.5).
    out.market = Array.from({ length: n }, (_, i) => { const a = start + i * step; return r3(F(a + step - 0.5) - F(a - 0.5)); });
  }
  return out;
}

const withoutOver = ({ over, ...rest }) => rest;
// One player stat, all three views. values: his played values newest first
// (any season); seasonValues: this season's. forecast: forecastStat output.
export function playerDistribution({ sport, stat, values, seasonValues = null, perMinute = null, forecast = null, model = null, grid = null, ladders = [], trustWidth = false, playerId = null }) {
  const posted = postedLines(grid);
  const lines = ladderLines(values.slice(0, 50), posted.map((p) => p.line));
  const mc = forecast?.status === 'ok' ? modelCurve({ sport, stat, model, mean: forecast.mean, lines, playerId }) : null;
  const mk = marketCurve({ grid, ladders, lines, trustWidth });
  const ladder = hitLadder(values, seasonValues, lines);
  const mOver = new Map((mc?.over || []).map((x) => [x.line, x])), kOver = new Map((mk?.over || []).map((x) => [x.line, x.over]));
  for (const row of ladder.rows) {
    const p = posted.filter((x) => x.line === row.line);
    if (p.length) row.posted = p.map((x) => (x.kind === 'book' ? x.book : x.kind));
    if (mOver.has(row.line)) { const x = mOver.get(row.line); row.model_over = x.over; if (x.league_over != null) row.model_league_over = x.league_over; }
    if (kOver.has(row.line)) row.market_over = kOver.get(row.line);
  }
  const out = {
    version: DISTRIBUTION_VERSION, sport, stat,
    past: pastWindows(values, seasonValues),
    swing: swingTag({ values, sport, stat, model }),
    ladder,
    model: mc ? { ...withoutOver(mc), quality: forecast.quality || null } : null,
    market: mk ? withoutOver(mk) : null,
    compare: compareCurves(mc, mk),
    posted,
    chart: chartBins({ values, model: mc, market: mk }),
  };
  if (perMinute && perMinute.length) out.per36 = { last20: spreadStats(perMinute.slice(0, 20)), season: spreadStats(perMinute) };
  return out;
}

// The short read for the player page tiles and sports_get_player: per stat
// his last-20 spread, the swing tag and the model's 80% range with its record.
export function rangeSummary({ sport, stat, values, forecast = null, model = null }) {
  const last20 = spreadStats(values.slice(0, 20));
  const sw = swingTag({ values, sport, stat, model });
  const fc = forecast?.status === 'ok' ? forecast : null;
  return {
    last20: { games: last20.games, mean: last20.mean, sd: last20.sd ?? null, cv: last20.cv ?? null, p10: last20.p10 ?? null, median: last20.median ?? null, p90: last20.p90 ?? null },
    swing: sw ? { tag: sw.tag, ratio: sw.ratio, games: sw.games } : null,
    model_range: fc ? { low: fc.low, high: fc.high, stated: 0.8, held: isNum(fc.range_tested) ? fc.range_tested : null, expected: isNum(fc.range_expected) ? fc.range_expected : null, sd: fc.sd ?? null } : null,
  };
}

// ---- Games -----------------------------------------------------------------
function pmfStats(pmf) {
  if (!pmf?.p?.length) return null;
  const tot = pmf.p.reduce((a, b) => a + b, 0) || 1;
  let mean = 0;
  pmf.p.forEach((w, i) => { mean += (pmf.start + i) * w / tot; });
  let v = 0;
  pmf.p.forEach((w, i) => { v += ((pmf.start + i - mean) ** 2) * w / tot; });
  const q = (p) => { let c = 0; for (let i = 0; i < pmf.p.length; i++) { c += pmf.p[i] / tot; if (c >= p - 1e-9) return pmf.start + i; } return pmf.start + pmf.p.length - 1; };
  return { mean: r2(mean), sd: r2(Math.sqrt(v)), p10: q(0.1), p25: q(0.25), p50: q(0.5), p75: q(0.75), p90: q(0.9) };
}
// fc: team-model forecastGame output (its whole-number distributions).
export function gameRanges(fc, sport) {
  if (!fc?.pmf) return null;
  const out = { margin: pmfStats(fc.pmf.margin), total: pmfStats(fc.pmf.total), home: pmfStats(fc.pmf.home), away: pmfStats(fc.pmf.away) };
  const keys = KEY_MARGINS[sport];
  if (keys && fc.pmf.margin) {
    const at = (k) => { const i = k - fc.pmf.margin.start; return i >= 0 && i < fc.pmf.margin.p.length ? fc.pmf.margin.p[i] : 0; };
    out.key_margins = keys.map((k) => ({ margin: k, either_team: r3(at(k) + at(-k)), home_by: r3(at(k)), away_by: r3(at(-k)) }));
  }
  out.note = 'From the team model’s curves: the middle 50% and 80% of outcomes. Each game uses one league-wide width (a team’s own swing did not carry over from one half-season to the next).';
  return out;
}

// How the moneyline moved through the day (line history): the books' median
// no-vig home win chance at each step, and how far apart the books are now.
// steps: the file's games[gameId] ([time, total, home_margin, home_win, draw]);
// gameBooks: file.game_books[gameId] ({book: [[time, total, over, margin, cover, home_win, ml...]]}).
export function moneylineMoves(steps, gameBooks) {
  const path = (steps || []).filter((s) => isNum(s[3]));
  const out = {};
  if (path.length) {
    const ws = path.map((s) => s[3]);
    out.home_win = { open: r3(ws[0]), now: r3(ws[ws.length - 1]), high: r3(Math.max(...ws)), low: r3(Math.min(...ws)), range: r3(Math.max(...ws) - Math.min(...ws)),
      moved: r3(ws[ws.length - 1] - ws[0]), steps: ws.length, first_utc: path[0][0], last_utc: path[path.length - 1][0] };
    const tl = (steps || []).filter((s) => isNum(s[1])).map((s) => s[1]), mg = (steps || []).filter((s) => isNum(s[2])).map((s) => s[2]);
    if (tl.length) out.total = { open: tl[0], now: tl[tl.length - 1], high: Math.max(...tl), low: Math.min(...tl) };
    if (mg.length) out.home_margin = { open: mg[0], now: mg[mg.length - 1], high: Math.max(...mg), low: Math.min(...mg) };
  }
  const latest = Object.entries(gameBooks || {}).map(([book, pts]) => [book, Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null]).filter(([, p]) => p && isNum(p[5]));
  if (latest.length) {
    const ws = latest.map(([, p]) => p[5]);
    const changes = Object.values(gameBooks || {}).reduce((a, pts) => a + Math.max(0, (pts?.length || 0) - 1), 0);
    out.books = { count: latest.length, home_win_low: r3(Math.min(...ws)), home_win_high: r3(Math.max(...ws)), apart: r3(Math.max(...ws) - Math.min(...ws)), price_changes: changes,
      lowest: latest.find(([, p]) => p[5] === Math.min(...ws))[0], highest: latest.find(([, p]) => p[5] === Math.max(...ws))[0] };
  }
  return Object.keys(out).length ? out : null;
}
