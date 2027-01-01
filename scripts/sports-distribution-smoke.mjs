// Probability ranges smoke (lib/sports/distribution*.mjs, 2026-12-11).
// Offline: the past-game spread numbers against hand-worked values, the
// model's curve and its tested ranges, the market's curve and where its width
// comes from, the game bands and moneyline moves, the freeze and grading
// record, the route op on a fitted model, and the wiring (switch, store
// kinds, MCP reader, scan, data job, page).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  percentile, spreadStats, pastWindows, ladderLines, hitLadder, swingTag, modelCurve, booksFit, marketCurve, compareCurves, postedLines,
  playerDistribution, rangeSummary, gameRanges, moneylineMoves, chartBins, distributionsOn, DIST, DISTRIBUTION_VERSION,
} from '../lib/sports/distribution.mjs';
import { frozenSeries, foldDistributions, trustedWidthStats, gradeDistributions, scoreRow, modelCdfs, distributionSummary, recordView, freezeDistributions, updateDistributionRecord, DIST_RECORD } from '../lib/sports/distribution-record.mjs';
import { statValues } from '../lib/sports/distribution-view.mjs';
import { quantileOf, quantilesOf, rangeCoverage, rangeChance, calibratedCdf, buildModel, modelSummary, RANGE_LEVELS } from '../lib/sports/models.mjs';
import { gridFromSeries } from '../lib/sports/book-grid-view.mjs';
import { buildTeamModel } from '../lib/sports/team-model.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { packRows } from '../lib/sports/rows.mjs';
import { handleSportsRequest, recordLoader } from '../lib/sports/http.mjs';
import { nbaModelLeague } from './fixtures/sports-model.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const near = (a, b, msg, tol = 1e-9) => { assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

// ---- past games: hand-worked numbers ----------------------------------------
const ten = [10, 12, 14, 16, 18, 20, 22, 24, 26, 48];
near(percentile([1, 2, 3, 4], 0.5), 2.5, 'median between the two middle values');
near(percentile([10, 20], 0.1), 11, 'linear between order statistics');
const S = spreadStats(ten);
near(S.mean, 21, 'mean'); near(S.median, 19, 'median');
near(S.sd, 10.8, 'sample sd (n - 1)', 0.005); // sqrt(1050 / 9) = 10.801
near(S.cv, 0.514, 'cv = sd / mean', 0.001);
ok(S.skew > 1, 'one big game: a long upper tail (skew above 0)');
near(S.boom, 0.1, 'one game at 125%+ of 21 (48; 26 is under 26.25)'); near(S.bust, 0.3, 'three at 75% or less (10, 12, 14)');
ok(spreadStats([5, 6, 7]).sd === undefined && spreadStats([5, 6, 7]).games === 3, 'no sd under 10 games');
ok(spreadStats([]).games === 0, 'empty');
const many = Array.from({ length: 60 }, (_, i) => 10 + (i % 11));
const W = pastWindows(many.slice(0, 15), many.slice(0, 8));
ok(W.last5 && W.last10 && W.last20 && !W.last50 && W.season.games === 8, 'last 50 only from 21 games; the season apart');
ok(W.last20.games === 15, 'a window holds what there is');
ok(pastWindows([7]).last5.games === 1 && !pastWindows([7]).last10, 'one game: last 5 only');
const lines = ladderLines(many, [12.5]);
ok(lines.includes(12.5) && lines.every((l) => l % 1 === 0.5) && lines.length <= DIST.maxLines + 1, 'half-point lines across his usual range plus the posted line');
const yards = ladderLines(Array.from({ length: 30 }, (_, i) => 20 + i * 5), []);
ok(yards.every((l) => (l + 0.5) % 10 === 0) && yards.length <= DIST.maxLines, 'yards: round steps (9.5, 19.5 ...)');
const H = hitLadder([10, 12, 15, 12, 9], [10, 12], [11.5, 12]);
near(H.rows[0].over.last10, 0.6, 'over 11.5 in 3 of 5'); ok(H.rows[1].pushes.last10 === 2, 'a whole line: ties counted apart'); near(H.rows[1].over.last10, 0.333, 'and left out of the share: over 12 in 1 of the 3 games that did not tie');
ok(hitLadder([12, 12], [], [12]).rows[0].over.last10 === null, 'only ties: no share');
ok(H.games.season === 2, 'season column');

// ---- swing tag against the model's usual spread -------------------------------
const spreadModel = { context: { spread: { points: { a: 4, b: 1.5 } } } };
const usual = Math.sqrt(4 + 1.5 * 20);
const flat = Array.from({ length: 30 }, (_, i) => 20 + (i % 2 ? 1 : -1)); // sd ~1
const wild = Array.from({ length: 30 }, (_, i) => 20 + (i % 2 ? 12 : -12));
ok(swingTag({ values: flat, sport: 'nba', stat: 'points', model: spreadModel }).tag === 'steady', 'steady');
ok(swingTag({ values: wild, sport: 'nba', stat: 'points', model: spreadModel }).tag === 'swingy', 'swingy');
near(swingTag({ values: wild, sport: 'nba', stat: 'points', model: spreadModel }).usual_sd, Math.round(usual * 100) / 100, 'usual sd at his average');
ok(swingTag({ values: flat.slice(0, 19), sport: 'nba', stat: 'points', model: spreadModel }) === null, 'no tag under 20 games');
ok(swingTag({ values: flat, sport: 'nba', stat: 'points', model: null }).tag === null, 'no model: numbers, no tag');

// ---- the model's curve and its tested ranges ---------------------------------
for (const [dist, mu, spread] of [['nb', 24.6, { a: 5, b: 1.2 }], ['nb', 1.7, { a: 0.1, b: 1.1 }], ['normal', 64, { a: 300, b: 6 }]]) {
  for (const cal of [null, { a: 0.03, b: 0.88 }]) {
    const qs = [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95];
    const one = quantilesOf(dist, mu, spread, qs, cal);
    ok(qs.every((q, i) => one[i] === quantileOf(dist, mu, spread, q, cal)), `percentiles in one pass match one at a time (${dist} ${mu}${cal ? ' recalibrated' : ''})`);
  }
}
assert.throws(() => quantileOf('normal', 10, { a: 4, b: 1 }, 1.2), /between 0 and 1/);
const tested = { ...spreadModel, context: { ...spreadModel.context, calibration: {} }, evaluation: { points: { test: { ranges: { n: 800, r50: 0.47, r80: 0.71, r90: 0.86 } } } } };
const mc = modelCurve({ sport: 'nba', stat: 'points', model: tested, mean: 20, lines: [19.5] });
ok(mc.ranges.r80.low === quantileOf('nb', 20, spreadModel.context.spread.points, 0.1) && mc.ranges.r80.high === quantileOf('nb', 20, spreadModel.context.spread.points, 0.9), 'the 80% range is the forecast’s own low and high');
ok(mc.ranges.r80.held === 0.71 && mc.ranges.r80.verdict === 'too_narrow' && mc.ranges.r50.verdict === 'about_right', 'each range says how often it held, and whether it was too narrow');
ok(mc.ranges_tested_on === 800 && !mc.recalibrated, 'tested-on count');
near(mc.ranges.r80.chance, calibratedCdf('nb', 20, spreadModel.context.spread.points, mc.ranges.r80.high, null) - calibratedCdf('nb', 20, spreadModel.context.spread.points, mc.ranges.r80.low - 1, null), 'each range carries the curve’s own chance of landing inside it', 1e-3);
ok(mc.ranges.r80.chance >= 0.8 && mc.ranges.r50.expected === null, 'whole-number ends carry at least the stated share; no expected before a refit measures it');
// A low count: the 25th-75th range of a 1.2 mean carries far more than half
// the curve, and its verdict reads held against that, not against 50%.
{
  const low = { context: { spread: { steals: { a: 0.1, b: 1.05 } }, calibration: {} }, evaluation: { steals: { test: { ranges: { n: 900, r50: 0.82, r80: 0.93, r90: 0.97, expected: { r50: 0.8, r80: 0.94, r90: 0.97 } } } } } };
  const lc = modelCurve({ sport: 'nba', stat: 'steals', model: low, mean: 1.2 });
  ok(lc.ranges.r50.chance > 0.6 && lc.ranges.r50.stated === 0.5 && lc.ranges.r50.expected === 0.8 && lc.ranges.r50.verdict === 'about_right', 'a low count: the range’s chance is well over its name, and 82% held of 80% expected is about right');
  near(rangeChance('nb', 1.2, low.context.spread.steals, 0, 2, null), calibratedCdf('nb', 1.2, low.context.spread.steals, 2, null), 'a range from 0 takes everything at or below its top', 1e-12);
  ok(rangeChance('nb', 1.2, low.context.spread.steals, 3, Infinity, null) > 0 && rangeChance('nb', 1.2, low.context.spread.steals, 3, 2, null) === 0, 'an open top; an empty range');
}
near(mc.curve.p.reduce((a, b) => a + b, 0), 1, 'the drawn curve adds to about 1', 0.02);
near(mc.over[0].over, 1 - calibratedCdf('nb', 20, spreadModel.context.spread.points, 19, null), 'Over chance at a line', 0.001);
ok(modelCurve({ sport: 'nba', stat: 'points', model: null, mean: 20 }) === null, 'no model, no curve');

// rangeCoverage: the share of results inside each range.
const recs = Array.from({ length: 400 }, (_, i) => ({ x: [12, 16, 18, 20, 20, 21, 22, 24, 28, 33][i % 10], mu: 20 }));
const cov = rangeCoverage(recs.map((r) => ({ ...r, actual: r.x })), () => ({ mu: 20, cal: null }), spreadModel.context.spread.points, 'nb');
const [lo80, hi80] = [quantileOf('nb', 20, spreadModel.context.spread.points, 0.1), quantileOf('nb', 20, spreadModel.context.spread.points, 0.9)];
near(cov.r80, [12, 16, 18, 20, 20, 21, 22, 24, 28, 33].filter((x) => x >= lo80 && x <= hi80).length / 10, 'coverage counts results inside the range (ends included)', 1e-9);
ok(cov.n === 400 && Object.keys(RANGE_LEVELS).every((k) => k in cov), 'all three ranges measured');
near(cov.expected.r80, rangeChance('nb', 20, spreadModel.context.spread.points, lo80, hi80, null), 'expected: the curve’s average chance of its own range on the same games', 1e-3);
ok(cov.expected.r50 < cov.expected.r80 && cov.expected.r80 < cov.expected.r90 && cov.expected.r80 >= 0.8, 'expected grows with the range');

// ---- the market's curve -------------------------------------------------------
const t0 = '2026-12-11T15:00Z';
const series = { pp: [[t0, 24.5]], bk: { draftkings: [[t0, 25.5, -110, -110, 0.5]], fanduel: [[t0, 24.5, -120, 100, 0.56]], betmgm: [[t0, 25.5, -105, -115, 0.48]], caesars: [[t0, 26.5, 110, -130, 0.44]] }, md: [[t0, 25.2, 26]], gb: [[t0, [20.5]]], dm: [[t0, [29.5]]] };
const mModel = { context: { spread: { points: { a: 5, b: 1.2 } }, calibration: { points: { a: 0.02, b: 0.9 } } }, evaluation: { points: { status: 'validated', test: { ranges: { n: 900, r50: 0.52, r80: 0.84, r90: 0.92 } } } } };
const grid = gridFromSeries({ s: series, sport: 'nba', stat: 'points', model: mModel });
const fit = booksFit(grid.books);
ok(fit && fit.points === 4 && fit.lines === 3 && fit.sd > 0, 'books at different lines give a fitted width');
const mkBooks = marketCurve({ grid, lines: [24.5], trustWidth: true });
ok(mkBooks.source === 'books_fit' && mkBooks.center === Math.round(grid.consensus.landing * 100) / 100 && mkBooks.center_source === 'books_consensus', 'center = the books’ consensus; a trusted width from the books’ fit');
const mkLeague = marketCurve({ grid, lines: [24.5] });
ok(mkLeague.source === 'league' && mkLeague.sd === Math.round(grid.sd * 100) / 100 && mkLeague.center === mkBooks.center && mkLeague.candidate_width.source === 'books_fit' && mkLeague.candidate_width.sd === mkBooks.sd,
  'untrusted: the league width, with the books’ fit riding along as the candidate the record grades');
const ladder = { venue: 'kalshi', fit: { landing: 25.9, sd: 6.4 }, rungs: [{}, {}, {}, {}] };
ok(marketCurve({ grid, ladders: [ladder], trustWidth: true }).source === 'kalshi' && marketCurve({ grid, ladders: [ladder], trustWidth: true }).sd === 6.4 && marketCurve({ grid, ladders: [ladder] }).candidate_width.source === 'kalshi', 'a ladder’s width comes first among candidates');
ok(marketCurve({ grid, ladders: [{ ...ladder, fit: { landing: 25.9, sd: 60 } }], trustWidth: true }).source === 'books_fit', 'an implausible ladder width (over 3x the league) is left out');
const sameLine = gridFromSeries({ s: { pp: [[t0, 24.5]], bk: { draftkings: [[t0, 24.5, -110, -110, 0.5]], fanduel: [[t0, 24.5, -110, -110, 0.52]], betmgm: [[t0, 24.5, -110, -110, 0.51]] } }, sport: 'nba', stat: 'points', model: mModel });
ok(marketCurve({ grid: sameLine, trustWidth: true }).source === 'league' && !marketCurve({ grid: sameLine }).candidate_width, 'every book at one line: the league width, named; no candidate');
ok(marketCurve({ grid: null, ladders: [ladder] }).center_source === 'kalshi', 'no books: the ladder centers it');
ok(marketCurve({ grid: null }) === null, 'nothing priced: no curve');
const pl = postedLines(grid);
ok(pl.some((p) => p.kind === 'prizepicks' && p.line === 24.5) && pl.some((p) => p.kind === 'goblin' && p.line === 20.5) && pl.some((p) => p.kind === 'demon') && pl.filter((p) => p.kind === 'book').length === 4, 'posted lines: PrizePicks, Goblin, Demon and each book');
const mc2 = modelCurve({ sport: 'nba', stat: 'points', model: mModel, mean: 25.2, lines: [24.5] });
const cmp = compareCurves(mc2, mkBooks);
near(cmp.model_minus_market, Math.round((25.2 - mkBooks.center) * 100) / 100, 'model minus market');
ok(cmp.lines.length === 1 && cmp.lines[0].line === 24.5, 'both curves at the shared line');

// ---- one player, all views; the chart's bins -----------------------------------
const vals = Array.from({ length: 60 }, (_, i) => 15 + ((i * 7) % 21));
const pd = playerDistribution({ sport: 'nba', stat: 'points', values: vals, seasonValues: vals.slice(0, 25), perMinute: vals.map((v) => v * 1.1), forecast: { status: 'ok', mean: 25.2, quality: 'validated' }, model: mModel, grid });
ok(pd.version === DISTRIBUTION_VERSION && pd.past.last50 && pd.past.season.games === 25 && pd.model.quality === 'validated' && pd.market.source === 'league' && pd.market.candidate_width?.source === 'books_fit', 'past, model and market together (league width until the fit earns its place)');
ok(playerDistribution({ sport: 'nba', stat: 'points', values: vals, forecast: { status: 'ok', mean: 25.2 }, model: mModel, grid, trustWidth: true }).market.source === 'books_fit', 'a trusted stat uses the fitted width');
ok(pd.ladder.rows.find((r) => r.line === 24.5)?.posted.includes('prizepicks') && pd.ladder.rows.find((r) => r.line === 24.5).model_over > 0 && pd.ladder.rows.find((r) => r.line === 24.5).market_over > 0, 'the posted line row has both curves’ Over chances');
ok(!('over' in pd.model) && !('over' in pd.market), 'Over chances live in the ladder, not twice');
ok(pd.per36.last20.games === 20, 'per 36 minutes (NBA)');
const C = pd.chart;
ok(C.past.length === C.model.length && C.model.length === C.market.length && C.step === 1, 'one set of bins for all three');
near(C.past.reduce((a, b) => a + b, 0), 1, 'his last-50 shares add to 1', 0.01);
near(C.model.reduce((a, b) => a + b, 0), 1, 'the model inside the chart', 0.02);
near(C.market.reduce((a, b) => a + b, 0), 1, 'the market inside the chart', 0.02);
ok(chartBins({ values: [], model: null, market: null }) === null, 'nothing to draw');
const rs = rangeSummary({ sport: 'nba', stat: 'points', values: vals, forecast: { status: 'ok', low: 17, high: 34, sd: 5.9, range_tested: 0.84 }, model: mModel });
ok(rs.last20.games === 20 && rs.model_range.held === 0.84 && rs.model_range.stated === 0.8 && rs.swing, 'short read: last 20, the 80% range with its record, the tag');
const sv = statValues({ next_game: { season: 2026 }, games: [{ played: true, season: 2026, minutes: 30, stats: { points: 20 } }, { played: false, season: 2026, stats: { points: null } }, { played: true, season: 2025, minutes: 8, stats: { points: 4 } }] }, 'points');
ok(sv.values.join() === '20,4' && sv.seasonValues.join() === '20' && sv.perMinute.join() === '24', 'values: played only, this season apart, per 36 from 10+ minutes');

// ---- games ----------------------------------------------------------------------
const pmf = (start, p) => ({ start, p });
const fc = { pmf: { margin: pmf(-3, [0.1, 0.1, 0.1, 0.2, 0.2, 0.1, 0.1, 0.1]), total: pmf(40, [0.25, 0.5, 0.25]), home: pmf(20, [0.5, 0.5]), away: pmf(18, [1]) } };
const gr = gameRanges(fc, 'nfl');
near(gr.total.mean, 41, 'total mean'); near(gr.total.sd, Math.sqrt(0.5), 'total sd', 0.01);
ok(gr.margin.p10 === -3 && gr.margin.p90 === 3 && gr.total.p25 === 40 && gr.total.p75 === 41 && gr.total.p90 === 42, 'percentiles of the margin and total');
ok(gr.key_margins.find((k) => k.margin === 3).either_team === 0.2, 'NFL key margins: either team by exactly 3');
ok(!gameRanges(fc, 'nba').key_margins && gameRanges(null, 'nba') === null, 'key margins NFL only; no forecast, none');
const mv = moneylineMoves([['a', 220.5, -4.5, 0.6], ['b', 221.5, -5, 0.66], ['c', 221, -5.5, 0.63]],
  { draftkings: [['a', 220.5, 0.5, -4.5, 0.5, 0.61], ['c', 221, 0.5, -5.5, 0.5, 0.64]], fanduel: [['c', 221, 0.5, -5.5, 0.5, 0.62]] });
ok(mv.home_win.open === 0.6 && mv.home_win.now === 0.63 && mv.home_win.high === 0.66 && mv.home_win.range === 0.06 && mv.home_win.steps === 3, 'moneyline: open, now, high, range');
ok(mv.books.count === 2 && mv.books.apart === 0.02 && mv.books.lowest === 'fanduel' && mv.books.price_changes === 1, 'books apart now, price changes so far');
ok(mv.total.open === 220.5 && mv.total.high === 221.5, 'total moves');
ok(moneylineMoves(null, null) === null, 'no lines: none');

// ---- freeze and grade -----------------------------------------------------------------
const row = frozenSeries({ s: series, sport: 'nba', stat: 'points', model: mModel });
ok(row[0] === 25.2 && row[1] > 0 && row[2] === 0.02 && row[3] === 0.9 && row[6] === 'books_fit' && row[8].length === 7, 'frozen: model mean / variance / recalibration, market center / width / source, every posted line');
ok(frozenSeries({ s: { md: [[t0, 25, 24]] }, sport: 'nba', stat: 'points', model: mModel }) === null, 'no posted line: nothing to grade');
const NOW = Date.parse('2026-12-11T18:00:00Z');
const games = [{ game_id: 'g1', start_utc: '2026-12-12T00:00:00Z', status: 'scheduled', home_team: 'a', away_team: 'b' }, { game_id: 'g2', start_utc: '2026-12-11T17:00:00Z', status: 'in_progress', home_team: 'c', away_team: 'd' }];
const file = { series: { 'g1|p1|points': series, 'g1|p2|points': series, 'g2|p3|points': series } };
const f1 = foldDistributions(null, { sport: 'nba', date: '2026-12-11', now: NOW, file, games, model: mModel });
ok(f1.changed === 1 && Object.keys(f1.rec.days['2026-12-11']).join() === 'g1' && Object.keys(f1.rec.days['2026-12-11'].g1.series).length === 2, 'only games not started are frozen');
ok(foldDistributions(f1.rec, { sport: 'nba', date: '2026-12-11', now: NOW + 3600000, file, games, model: mModel }).changed === 0, 'nothing new: no change');
const moved = { series: { ...file.series, 'g1|p1|points': { ...series, pp: [[t0, 24.5], ['2026-12-11T19:00Z', 25.5]] } } };
const f2 = foldDistributions(f1.rec, { sport: 'nba', date: '2026-12-11', now: NOW + 3600000, file: moved, games, model: mModel });
ok(f2.changed === 1 && f2.rec.days['2026-12-11'].g1.series['p1|points'][8][0][0] === 25.5, 'a moved line replaces the copy (the last before the game is graded)');
ok(!foldDistributions({ days: { '2026-11-01': {} } }, { sport: 'nba', date: '2026-12-11', now: NOW, file, games, model: mModel }).rec.days['2026-11-01'], 'old frozen days are dropped');
// grading
const past = Array.from({ length: 25 }, (_, i) => ({ game_id: 'o' + i, player_id: 'p1', team: 'a', date: '2026-11-' + String(1 + i).padStart(2, '0'), played: true, stats: { points: 15 + (i % 10) } }));
const final = [{ ...games[0], status: 'final' }];
const boxed = [{ game_id: 'g1', player_id: 'p1', team: 'a', date: '2026-12-11', played: true, stats: { points: 31 } }, { game_id: 'g1', player_id: 'p2', team: 'a', date: '2026-12-11', played: false, stats: {} }, ...past];
const wait1 = gradeDistributions({ frozen: f2.rec, sport: 'nba', games, rows: boxed, now: NOW + 86400000 });
ok(wait1.added === 0 && wait1.waiting === 1, 'not final: waits');
const wait2 = gradeDistributions({ frozen: f2.rec, sport: 'nba', games: final, rows: past, now: NOW + 86400000 });
ok(wait2.added === 0 && wait2.waiting === 1, 'final but no box rows stored yet: waits');
const snapsOnly = gradeDistributions({ frozen: f2.rec, sport: 'nfl', games: final, rows: [{ game_id: 'g1', player_id: 'p1', team: 'a', date: '2026-12-11', played: true, source: 'snaps', snaps: 40, stats: { points: 0 } }, ...past], now: NOW + 86400000 });
ok(snapsOnly.added === 0 && snapsOnly.waiting === 1, 'NFL snap counts in before the stats: waits, never graded as 0');
const G1 = gradeDistributions({ frozen: f2.rec, sport: 'nba', games: final, rows: boxed, now: NOW + 86400000 });
ok(G1.added === 1 && G1.voided === 1 && G1.changed === 1, 'graded; a player who did not play is voided');
const e = G1.record.rows[0];
ok(e[4] === 31 && e[5] === 25.2 && e[11] === 'books_fit' && e[14] > 0, 'the row keeps the result, both curves and his width ratio (20+ past games)');
ok(gradeDistributions({ frozen: f2.rec, prior: G1.record, sport: 'nba', games: final, rows: boxed, now: NOW + 86400000 }).added === 0, 'grading twice adds nothing');
ok(gradeDistributions({ frozen: f2.rec, sport: 'nba', games: [{ ...games[0], status: 'postponed' }], rows: boxed, now: NOW + 86400000 }).record.graded.length === 1, 'a postponed game is dropped, not waited on');
// scoring: the model's chances match the forecast's own curve
const F = modelCdfs({ dist: 'nb', mu: 25.2, v: e[6], cal: { a: 0.02, b: 0.9 }, K: 80 });
ok(F.every((p, k) => Math.abs(p - calibratedCdf('nb', 25.2, { a: e[6], b: 0 }, k, { a: 0.02, b: 0.9 })) < 1e-12), 'graded chances = the recalibrated curve the page showed');
const sc = scoreRow(e, 'nba');
ok(sc.lines.length === 7 && sc.lines.every((l) => l.y === 1) && sc.model.ranges.r90 === 1, 'every posted line scored (31 beat them all)');
{
  const qOf = (p) => F.findIndex((c) => c >= p);
  near(sc.model.said.r80, F[qOf(0.9)] - F[qOf(0.1) - 1], 'graded: the model range’s own chance read off the frozen curve', 1e-9);
  ok(['model', 'market', 'league'].every((k) => !sc[k] || ['r50', 'r80', 'r90'].every((r) => sc[k].said[r] > 0 && sc[k].said[r] <= 1)) && sc.market.said.r50 < sc.market.said.r90, 'every curve’s range chances are shares');
}
ok(scoreRow([...e.slice(0, 4), 25, ...e.slice(5, 13), [[25, 'pp'], [24.5, 'fanduel']], null], 'nba').lines.length === 1, 'a push on a whole line is left out');
const sm = G1.record.summary.points;
ok(sm.lines.model.lines === 5 && sm.lines.by_kind.pp.model.lines === 1 && sm.lines.by_kind.book.model.lines === 4, 'the same number at two books counts once in the totals, once each in its kind');
ok(/Too few graded lines \(5 of 300\)/.test(sm.verdict) && !sm.by_width, 'no verdict under 300 lines; no width thirds under 30 rows');
ok(sm.curve.model.n === 1 && isFinite(sm.curve.model.expected.r80) && sm.curve.market.expected.r50 > 0, 'the summary reads coverage with the chance each curve gave its ranges');
const bulk = Array.from({ length: 330 }, (_, i) => ['2026-12-1' + (i % 9), 'g' + i, 'p' + i, 'points', 18 + (i % 15), 25, 30, 0, 1, 24.5, 6, 'league', 6, [[24.5, 'pp']], 0.7 + (i % 10) / 10]);
const big = distributionSummary(bulk, 'nba');
ok(/posted lines/.test(big.points.verdict) && big.points.by_width.length === 3 && big.points.by_width[0].third === 'steady', 'a verdict from 300 lines; players in thirds by width');
ok(big.points.width_check.rows === 0 && !big.points.width_check.trusted && /Too few graded rows with a fitted width/.test(big.points.width_check.verdict) && trustedWidthStats(big).length === 0, 'league-width rows never count toward the width check');
// The width check: 330 rows with a fitted width. Results spread like sd 4
// around the center: a fitted sd of 4 beats the league's 9 and is trusted;
// the other way round it is not.
{
  const z = [-1.5, -1, -0.6, -0.3, 0, 0.3, 0.6, 1, 1.5, 0.1, -0.1];
  const rowsW = (fitSd, leagueSd) => Array.from({ length: 330 }, (_, i) => ['2026-12-1' + (i % 9), 'w' + i, 'q' + i, 'points', Math.round(24 + 4 * z[i % z.length]), null, null, 0, 1, 24, fitSd, 'books_fit', leagueSd, [[23.5, 'pp']], null]);
  const good = distributionSummary(rowsW(4, 9), 'nba'), bad = distributionSummary(rowsW(9, 4), 'nba');
  ok(good.points.width_check.rows === 330 && good.points.width_check.trusted && good.points.width_check.fitted.rps < good.points.width_check.league.rps && trustedWidthStats(good).join() === 'points', 'a fitted width that scores better on 300+ rows is trusted for its stat');
  ok(!bad.points.width_check.trusted && /league width scored better/.test(bad.points.width_check.verdict) && trustedWidthStats(bad).length === 0, 'one that scores worse is not');
}
const rv = recordView(G1.record, { stat: 'points', limit: 5 });
ok(rv.state === 'ok' && rv.rows_graded === 1 && rv.recent[0].actual === 31 && rv.summary.points && rv.summary.all, 'record read: summary and named rows');
ok(recordView(null).state === 'empty', 'empty record');

// ---- store: the scan's freeze and the data job's grading ----------------------------
{
  const objects = new Map(), leases = [];
  const mem = { backend: 'r2', rawGet: async (k) => objects.get(k) ?? null, rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); },
    withLease: async (name, fn) => { leases.push(name); await fn(() => {}); return {}; } };
  const put = (kind, opts, v) => objects.set(sportsKey(kind, opts), Buffer.from(JSON.stringify(v)));
  put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', seasons: [2026] });
  put('games', { sport: 'nba', season: 2026 }, { schema_version: 1, games: games.map((g) => ({ ...g, local_date: '2026-12-11' })) });
  put('model', { sport: 'nba' }, { schema_version: 1, ...mModel });
  put('players', { sport: 'nba' }, { schema_version: 1, players: [{ player_id: 'p1', name: 'Alpha One' }] });
  objects.set(sportsKey('line-history', { sport: 'nba', date: '2026-12-11' }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: '2026-12-11', ...file })));
  const load = recordLoader(mem);
  const fz = await freezeDistributions({ store: mem, load, sport: 'nba', now: NOW, env: {} });
  ok(fz.state === 'ok' && fz.changed === 1 && leases.includes('sports-distributions-nba') && objects.has(sportsKey('distributions', { sport: 'nba' })), 'the scan freezes under its lease');
  const n = leases.length;
  const again = await freezeDistributions({ store: mem, load: recordLoader(mem), sport: 'nba', now: NOW + 60000, env: {} });
  ok(again.state === 'ok' && again.changed === 0 && objects.size === 6 && leases.length === n + 1, 'nothing changed: no write');
  ok((await freezeDistributions({ store: mem, load, sport: 'nba', now: NOW, env: { SPORTS_DISTRIBUTIONS: '0' } })).state === 'off', 'switch off');
  ok((await freezeDistributions({ store: { ...mem, backend: 'dry-run' }, load, sport: 'nba', now: NOW, env: {} })).state === 'skipped', 'not R2: skipped');
  const up = await updateDistributionRecord({ store: mem, sport: 'nba', games: final, rows: boxed, now: NOW + 86400000 });
  ok(up.state === 'ok' && up.added === 1 && up.record.schema_version === 1 && up.record.summary.points, 'the data job grades the frozen copy');
  ok((await updateDistributionRecord({ store: { ...mem, rawGet: async () => null }, sport: 'nba', games: final, rows: boxed })).state === 'nothing_frozen', 'nothing frozen: nothing graded');
}

// ---- the route op on a fitted model ------------------------------------------------
{
  const RNOW = Date.parse('2026-01-15T12:00:00Z');
  const L = nbaModelLeague({ pace: 0.2 });
  const model = buildModel({ sport: 'nba', rows: L.rows, now: RNOW });
  const ev = model.evaluation.points;
  ok(ev.test.ranges && ev.test.ranges.n === ev.test.n && ev.test.ranges.r50 < ev.test.ranges.r80 && ev.test.ranges.r80 < ev.test.ranges.r90, 'the model check measures how often each range held on its holdout');
  const objects = {};
  const mem = { backend: 'r2', rawGet: async (k) => (k in objects ? objects[k] : null), rawPut: async () => {}, objects };
  const put = (kind, opts, v) => { objects[sportsKey(kind, opts)] = Buffer.from(JSON.stringify(v)); };
  const next = { sport: 'nba', game_id: 'mnext1', season: 2025, start_utc: '2026-01-16T03:00:00Z', local_date: '2026-01-15', home_team: 'gs', away_team: 'bos', status: 'scheduled' };
  put('games', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, games: [...L.games, next] });
  put('player-games', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, ...packRows(L.rows) });
  put('players', { sport: 'nba' }, { schema_version: 1, players: L.players });
  put('model', { sport: 'nba' }, { schema_version: 1, ...model, seasons: [2025] });
  // A season before, so the team model has a held-out season (as in the MCP smoke).
  const prev = L.games.map((x) => ({ ...x, game_id: 'p' + x.game_id, season: 2024, start_utc: new Date(Date.parse(x.start_utc) - 365 * 86400000).toISOString(), local_date: undefined }));
  put('team-model', { sport: 'nba' }, { schema_version: 1, ...buildTeamModel({ sport: 'nba', games: [...prev, ...L.games], now: RNOW }) });
  put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', state: 'ok', last_success_utc: '2026-01-15T10:00:00Z', seasons: [2025], model: modelSummary({ ...model, seasons: [2025] }) });
  const star = L.truth.find((p) => p.team === 'gs' && p.minutes === 34);
  objects[sportsKey('line-history', { sport: 'nba', date: '2026-01-15' })] = gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: '2026-01-15',
    series: { ['mnext1|' + star.player_id + '|points']: { pp: [['2026-01-15T10:37Z', 15.5]], bk: { draftkings: [['2026-01-15T10:37Z', 15.5, -150, 120, 0.6]], fanduel: [['2026-01-15T10:37Z', 16.5, -122, 100, 0.55]], betmgm: [['2026-01-15T10:37Z', 15.5, -145, 118, 0.59]] } } },
    games: { mnext1: [['2026-01-15T09:37Z', 228.5, 4.5, 0.61], ['2026-01-15T10:37Z', 229.5, 5, 0.64]] },
    game_books: { mnext1: { draftkings: [['2026-01-15T10:37Z', 229.5, 0.5, 5, 0.5, 0.65, -190, 160, null]], fanduel: [['2026-01-15T10:37Z', 229.5, 0.52, 5, 0.49, 0.63, -180, 155, null]] } } }));
  const res = () => { const r = { statusCode: 0, headers: {}, body: null }; r.setHeader = (k, v) => { r.headers[k] = v; }; r.status = (c) => { r.statusCode = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
  const owner = { sub: 'discord-1', tr: true, tp: true };
  const noFeeds = async () => ({ injuries: { state: 'unavailable' } });
  const call = async (query, env = {}) => { const r = res(); await handleSportsRequest({ method: 'GET', query: { sports: 'distribution', sport: 'nba', ...query }, headers: {} }, r, { env: { PRIVATE_DATA_ENABLED: '1', ...env }, getSession: async () => owner, store: mem, now: () => RNOW, loadPropSources: noFeeds }); return r; };
  const P = await call({ player: star.player_id, stat: 'points' });
  ok(P.statusCode === 200 && P.body.state === 'ok' && P.body.player.player_id === star.player_id && P.body.next_game.game_id === 'mnext1' && P.body.lines_stored, 'player op: his next game with its stored lines');
  ok(P.body.past.last50.games === 50 && P.body.past.season.games > 0 && P.body.model && P.body.market, 'all three views from stored records');
  ok(P.body.model.ranges.r80.held === ev.test.ranges.r80 && P.body.model.ranges.r80.expected === ev.test.ranges.expected.r80 && P.body.model.ranges_tested_on === ev.test.ranges.n, 'the range carries its holdout record, held and expected');
  ok(Math.abs(ev.test.ranges.r80 - ev.test.ranges.expected.r80) < 0.06, 'on the fitted league the 80% range holds about as often as the curve says: ' + ev.test.ranges.r80 + ' vs ' + ev.test.ranges.expected.r80);
  ok(P.body.market.center_source === 'books_consensus' && P.body.ladder.rows.some((r) => r.line === 15.5 && r.posted.includes('prizepicks')), 'the market from the stored books; the posted line in the ladder');
  ok(P.body.chart && P.body.chart.past.length > 0, 'the chart bins');
  ok(P.body.market.source === 'league' && P.body.market.candidate_width?.source === 'books_fit', 'no graded width check yet: the league width, the books’ fit as the candidate');
  {
    const st = JSON.parse(objects[sportsKey('status', { sport: 'nba' })]);
    put('status', { sport: 'nba' }, { ...st, integrity: { distributions: { width_trusted: ['points'] } } });
    const T = await call({ player: star.player_id, stat: 'points' });
    ok(T.body.market.source === 'books_fit' && !T.body.market.candidate_width, 'once the record trusts the fitted width for points (status.integrity.distributions.width_trusted), the page uses it');
    put('status', { sport: 'nba' }, st);
  }
  const G = await call({ game: 'mnext1' });
  ok(G.statusCode === 200 && G.body.state === 'ok' && G.body.ranges.total && G.body.ranges.margin && G.body.moneyline.home_win.open === 0.61 && G.body.moneyline.home_win.now === 0.64 && G.body.moneyline.books.count === 2, 'game op: score ranges and the moneyline’s moves');
  const Rec = await call({ record: '1' });
  ok(Rec.statusCode === 200 && Rec.body.state === 'empty', 'record op: empty before any grading');
  ok((await call({ player: star.player_id })).statusCode === 400 && (await call({ player: star.player_id, stat: 'nope' })).statusCode === 400 && (await call({ player: star.player_id, game: 'mnext1', stat: 'points' })).statusCode === 400, 'bad requests: no stat, unknown stat, two targets');
  ok((await call({ record: '1', limit: '500' })).statusCode === 400, 'limit capped');
  const off = await call({ game: 'mnext1' }, { SPORTS_DISTRIBUTIONS: '0' });
  ok(off.statusCode === 200 && off.body.state === 'off', 'switch off');
  const pv = res();
  await handleSportsRequest({ method: 'GET', query: { sports: 'player', sport: 'nba', id: star.player_id }, headers: {} }, pv, { env: { PRIVATE_DATA_ENABLED: '1' }, getSession: async () => owner, store: mem, now: () => RNOW, loadPropSources: noFeeds });
  ok(pv.body.ranges && pv.body.ranges.points.last20.games === 20 && pv.body.forecast.forecasts.points.range_tested === ev.test.ranges.r80 && pv.body.forecast.forecasts.points.range_expected === ev.test.ranges.expected.r80 && pv.body.ranges.points.model_range.expected === ev.test.ranges.expected.r80 && isFinite(pv.body.forecast.forecasts.points.sd), 'the player read carries the short range read and the tested 80% range');
}

// ---- switch and wiring ------------------------------------------------------------
ok(distributionsOn({}) && !distributionsOn({ SPORTS_DISTRIBUTIONS: '0' }), 'switch');
ok(sportsKey('distributions', { sport: 'nba' }).endsWith('nba/distributions.json') && sportsKey('distribution-record', { sport: 'nfl' }).endsWith('nfl/distribution-record.json'), 'store kinds');
assert.throws(() => sportsKey('distributions', { sport: 'nhl' }));
const http = read('../lib/sports/http.mjs');
ok(/'distribution'/.test(http.match(/const GET_OPS = [^\n]+/)[0]) && /'distribution'/.test(http.match(/const LEAGUE_OPS = [^\n]+/)[0]) && /op === 'distribution'/.test(http), 'route op');
ok(/name: "sports_distribution"/.test(read('../lib/mcp/sports-books-tools.mjs')) && /sports_distribution/.test(read('../docs/mcp.md')), 'MCP tool and its docs row');
ok(/distributions\|distribution-record/.test(read('../lib/mcp/read-only-store.mjs')), 'the MCP reader may read both records');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_DISTRIBUTIONS", scope: "site"/.test(settings) && /SPORTS_DISTRIBUTIONS: "0"/.test(settings) && /"SPORTS_DISTRIBUTIONS"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch');
const scan = read('./refresh-sports-props.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_DISTRIBUTIONS'/.test(scan) && /freezeDistributions\(/.test(scan), 'the props scan freezes the curves');
ok(/updateDistributionRecord\(/.test(read('../lib/sports/ingest.mjs')) && /SITE_KEYS = \[[^\]]*'SPORTS_DISTRIBUTIONS'/.test(read('./sports-ingest.mjs')), 'the data job grades them');
const client = read('../scripts/render/sports-client.mjs');
ok(/\['range', 'Range'\]/.test(client) && /api\('distribution'/.test(client) && /swingBadge/.test(client) && /tbRangesHtml/.test(client) && /\.sp-swing/.test(read('../scripts/render/sports-css.mjs')), 'the page: Range tab, swing tags, score ranges');
ok(/range_tested/.test(read('../lib/sports/pick-why.mjs')), 'the pick explanation says how often the 80% range held');
ok(!/generateContent|anthropic|fetch\(/i.test(read('../lib/sports/distribution.mjs') + read('../lib/sports/distribution-view.mjs') + read('../lib/sports/distribution-record.mjs')), 'no AI and no request in the range code');
ok(DIST_RECORD.verdictLines === 300, 'the 300-line rule');

console.log(`sports-distribution smoke: ${passed} checks passed`);

// Phase 3 (sports-model-12): each player's own width at far lines.
await import('./sports-player-width-smoke.mjs');
