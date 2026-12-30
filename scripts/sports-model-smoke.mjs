#!/usr/bin/env node
// Owner Sports stat models (lib/sports/models.mjs): the curve math, the
// fitted corrections, the day-by-day check on a made-up league with known
// effects, forecasts with and without a line, and the forecasts the player
// page and Pick Builder routes return. Offline, fake store.
import assert from 'node:assert/strict';
import {
  nbCdf, nbPmf, nbQuantile, normCdf, cdfAt, quantileOf, lineChances, fitSpread, fitCorrection, varianceOf, nbSizeOf,
  forecastStat, buildModel, modelSummary, positionGroup, MODEL_SPECS, SPORTS_MODEL_VERSION, MIN_GAMES,
  regularMinutes, absentMinutes, absenceFactor, ABSENCE, gameEnvironment, snapTrend, startShare, startingOf, factorInputs, GAME_FACTORS, curveMiss,
  gamesMissed, teamFinalDates, regularVolume, teamRecentGames, teamVolume, vacatedShares, RETURN, VACATED, REST, teamRestDays,
  liveRecordCheck, liveRecordChecks, LIVE_RECORD_RULE, overChanceAt, realLinesCheck, extraOpportunity,
} from '../lib/sports/models.mjs';
import { modelChance } from '../lib/sports/prop-record.mjs';
import { SPORTS_STATS } from '../lib/sports/schema.mjs';
import { teamAbsence, fillInShare, PROP_RANK_VERSION } from '../lib/sports/props.mjs';
import { packRows } from '../lib/sports/rows.mjs';
import { sportsKey, SPORTS_PREFIX } from '../lib/sports/store.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { chanceCheck, PROB_SOURCES } from '../lib/sports/journal.mjs';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { NFL_SOURCE, NFLVERSE_URLS } from '../lib/sports/nflverse.mjs';
import { NBA_SOURCE, HOOPR_URLS } from '../lib/sports/hoopr.mjs';
import { GAMES, PLAYERS, WEEK_2025, WEEK_2026 } from './fixtures/sports-nfl.mjs';
import { SCHEDULE_2026, SCHEDULE_2027, BOX_2026, BOX_2027 } from './fixtures/sports-nba.mjs';
import { nbaModelLeague, rng, SOFT_DEFENSE, TOUGH_DEFENSE } from './fixtures/sports-model.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };
const near = (a, b, msg, tol = 1e-6) => { assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); checks++; };

// --- curve math ------------------------------------------------------------------
near(nbCdf(3, Infinity, 2), Math.exp(-3) * (1 + 3 + 4.5), 'Poisson CDF');
near(nbCdf(10, 4, 400), 1, 'a negative binomial adds up to one', 1e-9);
let total = 0;
for (let k = 0; k <= 200; k++) total += nbPmf(12, 5, k);
near(total, 1, 'the probabilities sum to one', 1e-9);
// NB(mean 12, size 5): variance 12 + 144/5 = 40.8.
let m1 = 0, m2 = 0;
for (let k = 0; k <= 400; k++) { const p = nbPmf(12, 5, k); m1 += k * p; m2 += k * k * p; }
near(m1, 12, 'negative binomial mean', 1e-6);
near(m2 - m1 * m1, 40.8, 'negative binomial variance', 1e-4);
ok(nbQuantile(12, 5, 0.1) < 12 && nbQuantile(12, 5, 0.9) > 12, 'the 80% range brackets the mean');
ok(nbCdf(12, 5, nbQuantile(12, 5, 0.9)) >= 0.9 && nbCdf(12, 5, nbQuantile(12, 5, 0.9) - 1) < 0.9, 'the 90th percentile is the first whole number past 90%');
near(normCdf(0), 0.5, 'normal CDF at zero', 1e-7);
near(normCdf(1.959964), 0.975, 'normal CDF at 1.96', 1e-6);
near(normCdf(-1) + normCdf(1), 1, 'normal CDF is symmetric', 1e-7);
eq(varianceOf({ a: 2, b: 1.5 }, 10), 17, 'variance = a + b × mean');
eq(varianceOf({ a: -50, b: 1 }, 10), 3, 'the spread never drops below 30% of the mean');
eq(nbSizeOf({ a: 0, b: 1 }, 10), Infinity, 'variance equal to the mean is a Poisson');
near(nbSizeOf({ a: 0, b: 2 }, 10), 10, 'size = mean² / (variance − mean)');

// Half lines never push; whole lines do; the three chances add to one.
const half = lineChances(24.6, { a: 5, b: 2 }, 'over', 24.5);
eq(half.push, 0, 'a half line cannot push');
near(half.win + half.loss, 1, 'over and under cover a half line');
const whole = lineChances(24.6, { a: 5, b: 2 }, 'over', 24);
ok(whole.push > 0.02 && whole.push < 0.2, 'a whole line can push');
near(whole.win + whole.loss + whole.push, 1, 'win, loss and push add to one');
near(whole.push, nbPmf(24.6, nbSizeOf({ a: 5, b: 2 }, 24.6), 24), 'push = chance of exactly the line');
const under = lineChances(24.6, { a: 5, b: 2 }, 'under', 24);
near(under.win, whole.loss, 'the under wins when the over loses');
eq(under.push, whole.push);
// Passing yards use the normal curve: symmetric around the mean.
const py = lineChances(250, { a: 6400, b: 0 }, 'over', 249.5, 'normal');
near(py.win, normCdf(0.5 / 80), 'normal curve: over 249.5 is everything from 250 up', 1e-9);
near(lineChances(250, { a: 6400, b: 0 }, 'over', 249.5, 'normal').win + lineChances(250, { a: 6400, b: 0 }, 'over', 250.5, 'normal').win, 1, 'symmetric around the mean', 1e-9);
const pyWhole = lineChances(250, { a: 6400, b: 0 }, 'over', 250, 'normal');
near(pyWhole.push, normCdf(0.5 / 80) - normCdf(-0.5 / 80), 'a whole yard line pushes on the one-yard band');
near(cdfAt('normal', 250, { a: 6400, b: 0 }, 249), normCdf(-0.5 / 80), 'normal CDF uses the half-point band');
eq([quantileOf('normal', 250, { a: 6400, b: 0 }, 0.1), quantileOf('normal', 250, { a: 6400, b: 0 }, 0.9)], [147, 353], 'normal 80% range');

// --- fitted corrections -----------------------------------------------------------
const rand = rng(11);
const pairs = Array.from({ length: 6000 }, () => {
  const mu = 2 + rand() * 20;
  const sd = Math.sqrt(3 + 1.5 * mu);
  return [mu, mu + sd * Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand())];
});
const sp = fitSpread(pairs);
near(sp.b, 1.5, 'spread slope recovered', 0.2);
near(sp.a, 3, 'spread intercept recovered', 2);
eq(fitSpread(pairs.slice(0, 10)), { a: 0, b: 1 }, 'too few pairs keep a Poisson-like spread');
const lin = fitCorrection(pairs.map(([m, x]) => [m, 1 + 0.8 * x]));
near(lin.b, 0.8, 'correction slope recovered', 0.03);
eq(fitCorrection(pairs.map(([m]) => [m, 100 - 3 * m])).b, 0.6, 'the correction slope is held at 0.6 or more');
eq(fitCorrection(pairs.slice(0, 5)), { a: 0, b: 1 }, 'too few pairs: no correction');

// --- the model on a made-up league ------------------------------------------------
const NOW = Date.parse('2026-01-15T18:00:00Z');
const L = nbaModelLeague({});
const model = buildModel({ sport: 'nba', rows: L.rows, now: NOW });
eq(model.model_version, SPORTS_MODEL_VERSION);
eq([model.sport, model.as_of_date, model.generated_utc], ['nba', '2026-01-08', '2026-01-15T18:00:00.000Z']);
ok(JSON.stringify(model) === JSON.stringify(buildModel({ sport: 'nba', rows: L.rows.slice().reverse(), now: NOW })), 'the same games always give the same model, in any order');
ok(Buffer.byteLength(JSON.stringify(model)) < 64 * 1024, 'the model record stays small');
const P = model.evaluation.points, R = model.evaluation.rebounds;
eq(P.status, 'validated', 'points pass the check when the league has real opponent effects');
ok(P.test.n >= 300 && P.test.brier.model < P.test.brier.last10_hit_rate && P.test.brier.model < P.test.brier.plain_average && P.test.ece <= 0.03, 'the validation bar');
ok(P.split_date > P.train.from && P.test.to >= P.split_date, 'holdout days come after the fitting days');
ok(P.train.n > P.test.n, 'about 60% of days fit, 40% check');
eq([R.status, R.reason], ['experimental', 'did not beat both simple baselines'], 'rebounds have no opponent effect here, so the plain average is as good');
ok(model.context.teams.points[SOFT_DEFENSE].factor > 1.05, 'finds the soft defense');
ok(model.context.teams.points[TOUGH_DEFENSE].factor < 0.95, 'finds the tough defense');
ok(model.context.location.points.home > 1, 'finds the home edge');
ok(P.test.reliability.every((b) => b.n > 0 && b.lo >= 0 && b.hi <= 1), 'reliability bins');
ok(/regular-role games only \(20\+ expected minutes\)/.test(model.scored), 'says which games were scored');
const summary = modelSummary({ ...model, seasons: [2025] });
eq(Object.keys(summary.stats), Object.keys(MODEL_SPECS.nba), 'every modeled stat has a check');
eq([summary.stats.points.status, summary.stats.rebounds.reason, summary.seasons], ['validated', 'did not beat both simple baselines', [2025]]);
eq(summary.stats.assists.reason, 'not enough past games to check yet', 'a stat the league has no numbers for is never validated');
eq(model.evaluation.pts_reb.forecasts > 0, true, 'combos are summed from the stored stats and modeled');
// Every stat the catalog marks as modeled has a spec, in catalog order.
for (const sp of ['nba', 'nfl']) eq(SPORTS_STATS[sp].filter((x) => x.model).map((x) => x.id), Object.keys(MODEL_SPECS[sp]), sp + ' catalog and model specs agree');
eq(SPORTS_MODEL_VERSION, 'sports-model-13');
eq(PROP_RANK_VERSION, 'props-rank-4');
const empty = buildModel({ sport: 'nfl', rows: [], now: NOW });
eq([empty.evaluation.passing_yards.status, empty.evaluation.receptions.reason], ['experimental', 'not enough past games to check yet'], 'no data: experimental, never validated');

// --- one forecast ------------------------------------------------------------------
const hist = (id, before = '9999') => L.rows.filter((r) => r.player_id === id && r.date < before).sort((a, b) => b.date.localeCompare(a.date));
const star = L.truth.find((p) => p.team === 'gs' && p.minutes === 34);
const fc = forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id), home: true, opponent: SOFT_DEFENSE, group: 'G', model, side: 'over', threshold: 20.5, lines: true });
eq([fc.status, fc.quality, fc.regular_role, fc.unit], ['ok', 'validated', true, 'minutes']);
ok(fc.probability > 0 && fc.probability < 1 && fc.push === 0, 'a chance for the line, no push on a half line');
ok(fc.sensitivity.opportunity_down_10 < fc.probability && fc.probability < fc.sensitivity.opportunity_up_10, 'more minutes, better over');
ok(fc.low < fc.mean && fc.mean < fc.high, 'the range brackets the forecast');
eq(fc.lines.length, 5);
ok(fc.lines.every((x, i) => i === 0 || (x.threshold === fc.lines[i - 1].threshold + 1 && x.over < fc.lines[i - 1].over)), 'higher lines, lower chance of the over');
const vsTough = forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id), home: true, opponent: TOUGH_DEFENSE, group: 'G', model });
ok(vsTough.mean < fc.mean, 'a tough defense lowers the forecast');
const away = forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id), home: false, opponent: SOFT_DEFENSE, group: 'G', model });
ok(away.mean < fc.mean, 'away lowers it a little');
const bench = L.truth.find((p) => p.team === 'gs' && p.minutes === 11);
const fcBench = forecastStat({ sport: 'nba', stat: 'points', history: hist(bench.player_id), home: true, opponent: 'bos', group: 'C', model });
eq([fcBench.status, fcBench.regular_role, fcBench.quality], ['ok', false, 'experimental'], 'a bench role is outside the check, so never shown as validated');
eq(forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id).slice(-(MIN_GAMES - 1)), home: true, opponent: 'bos', group: 'G', model }).reason, 'too_few_games');
eq(forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id), home: true, opponent: 'bos', group: 'G', model: null }).reason, 'no_model');
eq(forecastStat({ sport: 'nba', stat: 'field_goals_made', history: hist(star.player_id), home: true, opponent: 'bos', group: 'G', model }).reason, 'stat', 'only enabled stats are modeled');
eq(forecastStat({ sport: 'nba', stat: 'assists', history: hist(star.player_id), home: true, opponent: 'bos', group: 'G', model }).reason, 'too_few_games', 'no stored assists: no forecast');
// The forecast reads the games it is given and nothing later.
const early = forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id, '2025-12-01'), home: true, opponent: 'bos', group: 'G', model });
const tampered = L.rows.map((r) => (r.date >= '2025-12-01' && r.player_id === star.player_id ? { ...r, stats: { ...r.stats, points: 90 } } : r));
eq(forecastStat({ sport: 'nba', stat: 'points', history: tampered.filter((r) => r.player_id === star.player_id && r.date < '2025-12-01').sort((a, b) => b.date.localeCompare(a.date)), home: true, opponent: 'bos', group: 'G', model }).mean, early.mean, 'later games never leak in');

// NFL: positions decide which stats are modeled; passing yards use the normal curve.
eq([positionGroup('nfl', 'QB'), positionGroup('nfl', 'FB'), positionGroup('nfl', 'K'), positionGroup('nba', 'PF'), positionGroup('nba', 'C'), positionGroup('nba', 'SG')], ['QB', 'RB', 'other', 'F', 'C', 'G']);
eq([MODEL_SPECS.nfl.passing_yards.dist, MODEL_SPECS.nfl.receptions.dist, MODEL_SPECS.nba.points.dist], ['normal', 'nb', 'nb']);
eq([MODEL_SPECS.nfl.receiving_yards.dist, MODEL_SPECS.nfl.rushing_yards.dist, MODEL_SPECS.nfl.rush_rec_yards.dist, MODEL_SPECS.nfl.pass_rush_yards.dist], ['nb', 'nb', 'nb', 'normal'], 'measured on real seasons: NB for rushing/receiving yards, normal for passing');
eq([MODEL_SPECS.nfl.rush_rec_yards.opportunity, MODEL_SPECS.nfl.pass_rush_yards.opportunity], [['carries', 'targets'], ['attempts', 'carries']], 'combo yards use the summed opportunity');
const nflContext = { context: {
  groups: { passing_yards: { QB: { opp_mean: 33, rate: 7, n: 500 } }, receptions: { WR: { opp_mean: 6, rate: 0.62, n: 900 } } },
  teams: { passing_yards: { kc: { factor: 1.04, games: 12 } }, receptions: {} },
  location: { passing_yards: { home: 1.02, away: 0.98 }, receptions: { home: 1, away: 1 } },
  spread: { passing_yards: { a: 6400, b: 0 }, receptions: { a: 0.2, b: 1.25 } },
  correction: { passing_yards: { a: 0, b: 1 }, receptions: { a: 0, b: 1 } },
}, model_version: SPORTS_MODEL_VERSION, as_of_date: '2026-11-01', evaluation: { passing_yards: { status: 'validated' }, receptions: { status: 'experimental' } } };
const qbRows = Array.from({ length: 8 }, (_, i) => ({ date: '2026-10-' + String(25 - i).padStart(2, '0'), game_id: 'g' + i, played: true, position: 'QB', stats: { attempts: 35, passing_yards: 250 } }));
const qb = forecastStat({ sport: 'nfl', stat: 'passing_yards', history: qbRows, home: true, opponent: 'kc', group: 'QB', model: nflContext, side: 'over', threshold: 260 });
near(qb.mean, 35 * 7.0 * 1.04 * 1.02, 'attempts × yards per attempt × opponent × home', 30);
ok(qb.push > 0 && qb.push < 0.01, 'a whole-yard line can push, rarely');
eq([qb.quality, qb.unit], ['validated', 'pass attempts']);
eq(forecastStat({ sport: 'nfl', stat: 'receptions', history: qbRows, home: true, opponent: 'kc', group: 'QB', model: nflContext }).reason, 'position', 'receptions are not modeled for quarterbacks');
eq(forecastStat({ sport: 'nfl', stat: 'passing_yards', history: qbRows, home: true, opponent: 'kc', group: 'QB', model: { ...nflContext, context: { ...nflContext.context, spread: {} } } }).reason, 'no_model', 'no fitted spread: no forecast');

// --- teammates out (NBA) -------------------------------------------------------------
const r10 = (team, mins, lastDate = '2026-01-10', played = 10) => Array.from({ length: 10 }, (_, i) => ({
  date: new Date(Date.parse(lastDate + 'T12:00:00Z') - i * 2 * 86400000).toISOString().slice(0, 10), team, played: i < played, minutes: i < played ? mins : 0,
}));
near(regularMinutes(r10('gs', 30), 'gs', '2026-01-12'), 30, 'a regular: his average minutes');
eq(regularMinutes(r10('gs', 12), 'gs', '2026-01-12'), 0, 'under 15 minutes is not a regular');
eq(regularMinutes(r10('bos', 30), 'gs', '2026-01-12'), 0, 'a player now on another team does not count');
eq(regularMinutes(r10('gs', 30, '2025-12-20'), 'gs', '2026-01-12'), 0, 'gone more than 12 days: already priced into the team');
eq(regularMinutes(r10('gs', 30).map((r, i) => (i < 3 ? { ...r, played: false } : r)), 'gs', '2026-01-12'), 0, 'out of the rotation lately: not a regular');
eq(absentMinutes([r10('gs', 30), r10('gs', 20), r10('gs', 8)], 'gs', '2026-01-12'), 50, 'minutes lost add up over the regulars out');
eq(absenceFactor({ absence: { points: { beta: 0.5 } } }, 'points', 60), 1.125, 'lift = beta × minutes out / 240');
eq(absenceFactor({ absence: { points: { beta: 0.5 } } }, 'points', 400), 1.25, 'held at 120 minutes out');
eq([absenceFactor({ absence: { points: { beta: 0 } } }, 'points', 60), absenceFactor({}, 'points', 60)], [1, 1], 'no measured lift: no change');
eq(ABSENCE.teamMinutes, 240);
const tPts = model.evaluation.points.teammates_out;
eq(typeof tPts.applied, 'boolean', 'the check reports whether teammates out is used');
ok(tPts.without && tPts.with && typeof tPts.why === 'string', 'with and without scores');
// A league where regulars sit and their teammates score more: the fit finds
// the lift and uses it; the plain league has none to use.
const LA = nbaModelLeague({ absenceLift: 1.2 });
const modelA = buildModel({ sport: 'nba', rows: LA.rows, now: NOW, includeJoint: false });
const tA = modelA.evaluation.points.teammates_out;
ok(tA.applied && modelA.context.absence.points.beta > 0.3 && tA.with.brier < tA.without.brier, 'finds the teammates-out lift and beats no adjustment');
eq(model.context.absence.points.beta, 0, 'the plain league shows no lift, so none is used');
eq(model.evaluation.rebounds.teammates_out.applied, false);
const starA = LA.truth.find((p) => p.team === 'gs' && p.minutes === 34);
const histA = LA.rows.filter((r) => r.player_id === starA.player_id).sort((a, b) => b.date.localeCompare(a.date));
const noneOut = forecastStat({ sport: 'nba', stat: 'points', history: histA, home: true, opponent: 'bos', group: 'G', model: modelA, side: 'over', threshold: 20.5 });
const twoOut = forecastStat({ sport: 'nba', stat: 'points', history: histA, home: true, opponent: 'bos', group: 'G', model: modelA, side: 'over', threshold: 20.5, absent: 60 });
near(twoOut.mean, noneOut.mean * absenceFactor(modelA.context, 'points', 60), 'the forecast rises by the fitted lift', 0.01);
ok(twoOut.probability > noneOut.probability, 'and the over gets likelier');
eq([twoOut.teammates_out.minutes, twoOut.teammates_out.applied, noneOut.teammates_out], [60, true, undefined], 'the forecast says who is out only when someone is');
ok(twoOut.sensitivity.opportunity_down_10 < twoOut.probability, 'the minutes check keeps the lift');
eq(forecastStat({ sport: 'nfl', stat: 'passing_yards', history: qbRows, home: true, opponent: 'kc', group: 'QB', model: nflContext, absent: 60 }).teammates_out, undefined, 'NFL: not used');
// Game spreads and totals (2026-11-11): a market total that carries the
// game's pace is found and used; one that knows nothing is left out.
const LP = nbaModelLeague({ pace: 0.15, lines: 'pace' });
const modelP = buildModel({ sport: 'nba', rows: LP.rows, now: NOW, games: LP.games, includeJoint: false });
const fP = modelP.evaluation.points.factors.game_lines;
ok(fP.applied && fP.with.brier < fP.without.brier && fP.gain.brier > fP.gain.se, 'a total that carries the pace beats no adjustment by more than the noise: ' + JSON.stringify({ with: fP.with, without: fP.without, gain: fP.gain }));
ok(modelP.context.factors.points.game_lines.betas?.[0] > 0.5, 'the implied team total lifts points');
const LN = nbaModelLeague({ pace: 0.15, lines: 'noise' });
const modelN = buildModel({ sport: 'nba', rows: LN.rows, now: NOW, games: LN.games, includeJoint: false });
eq(modelN.evaluation.points.factors.game_lines.applied, false, 'a total that knows nothing is not used');
eq(modelN.context.factors.points.game_lines.betas, null);
eq(model.evaluation.points.factors.game_lines.applied, false, 'no lines stored: nothing to use');
ok(/fewer than/.test(model.evaluation.points.factors.game_lines.why), 'and it says why');
const starP = LP.truth.find((p) => p.team === 'gs' && p.minutes === 34);
const histP = LP.rows.filter((r) => r.player_id === starP.player_id).sort((a, b) => b.date.localeCompare(a.date));
const envOf = (total) => gameEnvironment({ home_team: 'gs', away_team: 'bos', lines: { total, home_margin: 0 } }, 'gs');
const fast = forecastStat({ sport: 'nba', stat: 'points', history: histP, home: true, opponent: 'bos', group: 'G', model: modelP, side: 'over', threshold: 20.5, env: envOf(250) });
const slow = forecastStat({ sport: 'nba', stat: 'points', history: histP, home: true, opponent: 'bos', group: 'G', model: modelP, side: 'over', threshold: 20.5, env: envOf(195) });
const noLine = forecastStat({ sport: 'nba', stat: 'points', history: histP, home: true, opponent: 'bos', group: 'G', model: modelP, side: 'over', threshold: 20.5 });
ok(fast.mean > noLine.mean && slow.mean < noLine.mean, `a higher total raises the forecast, a lower one cuts it (${slow.mean} / ${noLine.mean} / ${fast.mean})`);
ok(fast.game_lines.applied && fast.game_lines.team_total === 125 && noLine.game_lines == null, 'the forecast shows the line it used');
const fastN = forecastStat({ sport: 'nba', stat: 'points', history: histP, home: true, opponent: 'bos', group: 'G', model: modelN, side: 'over', threshold: 20.5, env: envOf(250) });
ok(fastN.game_lines && fastN.game_lines.applied === false, 'an unused input is shown, not applied');
eq(snapTrend([{ played: true, snap_pct: 0.9 }, { played: true, snap_pct: 0.8 }, { played: true, snap_pct: 0.5 }]), null, 'fewer than four snap shares: no trend');
eq(snapTrend([0.9, 0.9, 0.5, 0.5, 0.5, 0.5].map((x) => ({ played: true, snap_pct: x }))), { recent: 0.9, long: 0.633, change: 0.421 }, 'recent two against the last eight');
// Lineup (sports-model-5): starting tonight against the usual role.
ok(GAME_FACTORS.nba.includes('lineup') && !GAME_FACTORS.nfl.includes('lineup'), 'lineup is an NBA game factor only');
const roleRows = (flags) => flags.map((f) => (f === null ? { played: false } : { played: true, starter: f }));
eq(startShare(roleRows([true, true, true, true])), null, 'fewer than five flagged games: no start share');
eq(startShare(roleRows([true, null, true, false, true, true, true, true, true, true, true, false, false])), 0.9, 'the last 10 played games; a missed game is skipped');
eq([true, 'yes', 'no', false, '', undefined, 'maybe'].map(startingOf), [true, true, false, false, null, null, null], 'yes / no or true / false; anything else is unknown');
const usualStarter = roleRows(Array(10).fill(true)), usualBench = roleRows(Array(10).fill(false));
eq(factorInputs('lineup', 'nba', { history: usualStarter, starting: false }), [1], 'a usual starter off the bench reads +1');
eq(factorInputs('lineup', 'nba', { history: usualBench, starting: true }), [-1], 'a bench player who starts reads -1');
eq(factorInputs('lineup', 'nba', { history: usualStarter, starting: true }), [0], 'the usual role reads 0');
eq(factorInputs('lineup', 'nba', { history: usualStarter, starting: null }), null, 'unknown lineup: no input');
eq(factorInputs('lineup', 'nfl', { history: usualStarter, starting: false }), null, 'NFL: not used');
ok(/fewer than|no lift|did not beat|within the noise/.test(model.evaluation.points.factors.lineup.why) && !model.evaluation.points.factors.lineup.applied, 'a league where the lineup never surprises keeps no lineup factor');
const modelL = { ...modelP, context: { ...modelP.context, factors: { ...modelP.context.factors, points: { ...modelP.context.factors.points, lineup: { betas: [-0.27] } } } } };
const histS = histP.map((r) => ({ ...r, starter: true }));
const base = forecastStat({ sport: 'nba', stat: 'points', history: histS, home: true, opponent: 'bos', group: 'G', model: modelL, side: 'over', threshold: 20.5 });
const benched = forecastStat({ sport: 'nba', stat: 'points', history: histS, home: true, opponent: 'bos', group: 'G', model: modelL, side: 'over', threshold: 20.5, starting: false });
const starts = forecastStat({ sport: 'nba', stat: 'points', history: histS, home: true, opponent: 'bos', group: 'G', model: modelL, side: 'over', threshold: 20.5, starting: true });
near(benched.mean, base.mean * 0.73, 'a usual starter off the bench: the forecast drops by the kept beta', 0.02);
eq(starts.mean, base.mean, 'starting as usual: unchanged');
ok(benched.probability < base.probability && benched.sensitivity.opportunity_up_10 < base.sensitivity.opportunity_up_10, 'the chance and the sensitivity follow the lineup');
eq(base.lineup, { starting: null, usual_start_share: 1, factor: 1, applied: false }, 'unknown lineup is shown with the usual role and not applied');
eq(benched.lineup, { starting: false, usual_start_share: 1, factor: 0.73, applied: true }, 'a given lineup is shown and applied');
// Return from absence and vacated volume (sports-model-7, 2026-11-20).
ok(GAME_FACTORS.nba.includes('return') && GAME_FACTORS.nfl.includes('return') && GAME_FACTORS.nfl.includes('vacated') && !GAME_FACTORS.nba.includes('vacated'), 'return in both leagues, vacated NFL only');
{
  const sched = [['2026-01-01', 'gs', 'bos'], ['2026-01-03', 'lal', 'gs'], ['2026-01-05', 'gs', 'mia'], ['2026-01-07', 'gs', 'den'], ['2026-01-09', 'phx', 'gs', 'scheduled']]
    .map(([d, h, a, st]) => ({ local_date: d, home_team: h, away_team: a, status: st || 'final' }));
  const fd = teamFinalDates(sched, 'gs');
  eq(fd, ['2026-01-01', '2026-01-03', '2026-01-05', '2026-01-07'], 'a team\u2019s finished games, sorted; a scheduled game is not counted');
  const h = [{ date: '2026-01-05', team: 'gs', played: false }, { date: '2026-01-03', team: 'gs', played: true }];
  eq(gamesMissed(h, 'gs', '2026-01-09', fd), 2, 'two finished games since his last played game (a DNP row is not a played game)');
  eq(gamesMissed([{ date: '2026-01-07', team: 'gs', played: true }], 'gs', '2026-01-09', fd), 0, 'played the last game: none missed');
  eq(gamesMissed([{ date: '2026-01-03', team: 'lal', played: true }], 'gs', '2026-01-09', fd), null, 'a new team: unknown');
  eq(gamesMissed([{ date: '2025-10-01', team: 'gs', played: true }], 'gs', '2026-01-09', fd), null, 'more than ' + RETURN.windowDays + ' days back: unknown');
  eq([factorInputs('return', 'nba', { missed: 2 }), factorInputs('return', 'nfl', { missed: 1 }), factorInputs('return', 'nba', { missed: null })], [[1], [0], null], 'first game back after 2+ missed reads 1, else 0, unknown none');
  const kept = { ...modelP, context: { ...modelP.context, factors: { ...modelP.context.factors, points: { ...modelP.context.factors.points, return: { betas: [-0.08] } } } } };
  const usual = forecastStat({ sport: 'nba', stat: 'points', history: histP, home: true, opponent: 'bos', group: 'G', model: kept, side: 'over', threshold: 20.5, missed: 0 });
  const back = forecastStat({ sport: 'nba', stat: 'points', history: histP, home: true, opponent: 'bos', group: 'G', model: kept, side: 'over', threshold: 20.5, missed: 3 });
  near(back.mean, usual.mean * 0.92, 'the first game back drops by the kept beta', 0.02);
  ok(!usual.return_from_absence && back.return_from_absence.games_missed === 3 && back.return_from_absence.applied, 'shown only on the first game back: ' + JSON.stringify(back.return_from_absence));
  // NFL vacated: regulars by targets or carries over the team's last 4 games.
  const g = (i) => 'g' + i, d = (i) => '2026-10-0' + i;
  const rowsV = [];
  for (let i = 1; i <= 4; i++) {
    rowsV.push({ player_id: 'wr1', team: 'kc', game_id: g(i), date: d(i), played: true, stats: { targets: 8, carries: 0 } });
    rowsV.push({ player_id: 'rb1', team: 'kc', game_id: g(i), date: d(i), played: true, stats: { targets: 2, carries: 15 } });
    rowsV.push({ player_id: 'wr2', team: 'kc', game_id: g(i), date: d(i), played: true, stats: { targets: 6, carries: 1 } });
    if (i > 2) rowsV.push({ player_id: 'te1', team: 'kc', game_id: g(i), date: d(i), played: true, stats: { targets: 4, carries: 0 } });
  }
  const ids = teamRecentGames(rowsV, 'kc', '2026-10-09');
  eq(ids, ['g4', 'g3', 'g2', 'g1'], 'the team\u2019s last 4 games, newest first');
  const vol = teamVolume(rowsV, 'kc', ids);
  eq(vol, { targets: 18, carries: 16 }, 'targets and carries per game');
  const own = (pid) => rowsV.filter((r) => r.player_id === pid).sort((a, b) => b.date.localeCompare(a.date));
  eq(regularVolume(own('wr1'), 'kc', '2026-10-09', ids), { targets: 8, carries: 0 }, 'a regular: his targets and carries');
  eq(regularVolume(own('te1'), 'kc', '2026-10-09', ids), null, 'two of the last four games: not a regular yet');
  eq(regularVolume(own('wr1'), 'kc', '2026-11-20', ids), null, 'more than ' + VACATED.windowDays + ' days back: not counted');
  eq(vacatedShares([{ targets: 8, carries: 0 }], vol), [0.4444, 0], 'the share of the team\u2019s targets out');
  eq(vacatedShares([{ targets: 8, carries: 0 }, { targets: 6, carries: 1 }], vol)[0], VACATED.cap, 'held to ' + VACATED.cap);
  const nflPlayers = [{ player_id: 'wr1', name: 'Wide One', team: 'kc' }, { player_id: 'rb1', name: 'Back One', team: 'kc' }, { player_id: 'wr2', name: 'Wide Two', team: 'kc' }];
  const outRep = [{ name: 'Wide One', team: 'kc', status: 'Out', detail: '' }, { name: 'Back One', team: 'kc', status: 'Questionable', detail: '' }];
  const nflAbs = teamAbsence({ sport: 'nfl', team: 'kc', date: '2026-10-09', reports: outRep, players: nflPlayers, rows: rowsV });
  ok(nflAbs.players.length === 1 && nflAbs.players[0].player_id === 'wr1' && nflAbs.vacated[0] === 0.4444 && nflAbs.minutes === 0, 'NFL: an Out regular\u2019s share of targets is vacated; Questionable is not: ' + JSON.stringify(nflAbs));
  eq(teamAbsence({ sport: 'nfl', team: 'kc', date: '2026-10-09', reports: outRep, players: nflPlayers, rows: rowsV, exclude: 'wr1' }).vacated, [0, 0], 'the player being forecast is never his own vacated volume');
  eq([factorInputs('vacated', 'nfl', { vacated: [0.2, 0] }), factorInputs('vacated', 'nba', { vacated: [0.2, 0] })], [[0.2, 0], null], 'vacated is an NFL input only');
  // Vacated opportunity (2026-12-13 audit, Judkins out / Sampson 8.5%): an
  // Out back's carries go to the backs behind him, by their own carries.
  {
    const rowsR = [];
    for (let i = 1; i <= 4; i++) {
      rowsR.push({ player_id: 'rbA', team: 'cle', game_id: g(i), date: d(i), played: true, position: 'RB', stats: { targets: 3, carries: 16 } });
      rowsR.push({ player_id: 'rbB', team: 'cle', game_id: g(i), date: d(i), played: true, position: 'RB', stats: { targets: 1, carries: 6 } });
      rowsR.push({ player_id: 'rbC', team: 'cle', game_id: g(i), date: d(i), played: true, position: 'RB', stats: { targets: 1, carries: 2 } });
      rowsR.push({ player_id: 'wrA', team: 'cle', game_id: g(i), date: d(i), played: true, position: 'WR', stats: { targets: 7, carries: 0 } });
    }
    const pl = [['rbA', 'Back A'], ['rbB', 'Back B'], ['rbC', 'Back C'], ['wrA', 'Wide A']].map(([player_id, name]) => ({ player_id, name, team: 'cle' }));
    const abs = teamAbsence({ sport: 'nfl', team: 'cle', date: '2026-10-09', reports: [{ name: 'Back A', team: 'cle', status: 'Out', detail: '' }], players: pl, rows: rowsR, exclude: 'rbB' });
    eq(abs.redistributed.rbB, { carries: 4.8, targets: 0.6, from: ['Back A'] }, '0.4 of 16 carries split 6:2, 3 targets split 1:1');
    eq(abs.redistributed.rbC.carries, 1.6);
    // One number on every page (2026-12-29): the board (nobody excluded), and
    // the player page, Pick Builder and MCP (the player himself excluded),
    // whatever order the stored games come in.
    const same = { sport: 'nfl', team: 'cle', date: '2026-10-09', reports: [{ name: 'Back A', team: 'cle', status: 'Out', detail: '' }], players: pl };
    for (const rows of [rowsR, rowsR.slice().reverse()]) {
      eq(teamAbsence({ ...same, rows }).redistributed.rbB, abs.redistributed.rbB, 'the board hands him the same work');
      eq(teamAbsence({ ...same, rows, exclude: 'rbB' }).redistributed.rbB, abs.redistributed.rbB, 'and so does his own page');
    }
    // He moved here mid-season: games for his old team come first in the file.
    const moved = [1, 2].map((i) => ({ player_id: 'rbB', team: 'nyj', game_id: 'old' + i, date: '2026-08-0' + i, played: true, position: 'RB', stats: { targets: 2, carries: 9 } })).concat(rowsR);
    eq(teamAbsence({ ...same, rows: moved, exclude: 'rbB' }).redistributed.rbB, abs.redistributed.rbB, 'his last game decides his team, not his first');
    // The switch (SPORTS_NFL_FILL_IN=0) brings the old 80% back.
    eq([fillInShare({}), fillInShare({ SPORTS_NFL_FILL_IN: '0' })], [0.4, 0.8], 'the share and its switch');
    { const was = process.env.SPORTS_NFL_FILL_IN; process.env.SPORTS_NFL_FILL_IN = '0';
      try { eq(teamAbsence({ ...same, rows: rowsR, exclude: 'rbB' }).redistributed.rbB, { carries: 9.6, targets: 1.2, from: ['Back A'] }, 'switch off: 0.8 of it'); }
      finally { if (was === undefined) delete process.env.SPORTS_NFL_FILL_IN; else process.env.SPORTS_NFL_FILL_IN = was; } }
    ok(!abs.redistributed.wrA, 'another position group gets none');
    const doubtful = teamAbsence({ sport: 'nfl', team: 'cle', date: '2026-10-09', reports: [{ name: 'Back A', team: 'cle', status: 'Doubtful', detail: '' }], players: pl, rows: rowsR });
    eq(doubtful.redistributed, {}, 'Doubtful is not ruled out: nothing handed on');
    eq(extraOpportunity('nfl', 'carries', abs.redistributed.rbB), 4.8);
    near(extraOpportunity('nfl', 'rush_rec_yards', abs.redistributed.rbB), 5.4, 'carries + targets');
    eq(extraOpportunity('nfl', 'receptions', null), 0);
    eq(extraOpportunity('nba', 'points', abs.redistributed.rbB), 0, 'NFL only');
    // In the forecast: his expected carries rise by the handed-on carries, and
    // the team-level vacated factor is left out for him (not counted twice).
    const histB = rowsR.filter((r) => r.player_id === 'rbB').concat([5, 6, 7, 8].map((i) => ({ player_id: 'rbB', team: 'cle', game_id: 'h' + i, date: '2026-09-0' + i, played: true, position: 'RB', stats: { targets: 1, carries: 6 } })))
      .map((r) => ({ ...r, stats: { ...r.stats, rushing_yards: r.stats.carries * 4 } })).sort((a, b) => b.date.localeCompare(a.date));
    const nflModel = { model_version: 'x', context: { groups: { carries: { RB: { rate: 1 } } }, spread: { carries: { a: 0, b: 1.2 } }, factors: { carries: { vacated: { betas: [0, 0.5] } } } }, evaluation: {} };
    const base = forecastStat({ sport: 'nfl', stat: 'carries', history: histB, home: true, opponent: 'pit', group: 'RB', model: nflModel, side: 'over', threshold: 12.5, vacated: [0, 0.6] });
    const handed = forecastStat({ sport: 'nfl', stat: 'carries', history: histB, home: true, opponent: 'pit', group: 'RB', model: nflModel, side: 'over', threshold: 12.5, vacated: [0, 0.6], redistributed: abs.redistributed.rbB });
    near(handed.expected_opportunity, base.expected_opportunity + 4.8, 'expected carries +4.8', 0.051);
    ok(handed.redistributed?.added === 4.8 && handed.redistributed.from[0] === 'Back A' && !handed.vacated, 'shown, and the vacated factor is not applied on top: ' + JSON.stringify(handed.redistributed));
    ok(base.probability < 0.3 && handed.probability > base.probability + 0.1, 'the over 12.5 carries is no longer a long shot: ' + base.probability + ' -> ' + handed.probability);
  }
  // NFL rest: days since the team's last finished game (sports-model-7).
  ok(GAME_FACTORS.nfl.includes('rest') && !GAME_FACTORS.nba.includes('rest'), 'rest is served for NFL only (NBA rest stays a research input)');
  eq([teamRestDays(fd, '2026-01-09'), teamRestDays(fd, '2026-01-07'), teamRestDays(fd, '2026-01-01'), teamRestDays(fd, '2026-03-01')], [2, 2, null, null], 'days since the last finished game before the date; none, or past ' + REST.maxDays + ' days, is unknown');
  eq([4, 5, 6, 7, 11, 12, 14].map((n) => factorInputs('rest', 'nfl', { restDays: n })), [[1, 0], [1, 0], [0, 0], [0, 0], [0, 0], [0, 1], [0, 1]], 'short week at ' + REST.short + ' days or less, off a bye at ' + REST.bye + '+');
  eq([factorInputs('rest', 'nfl', { restDays: null }), factorInputs('rest', 'nba', { restDays: 1 }), factorInputs('rest', 'nba', { restDays: 1, extra: { rest: [1, 0] } })], [null, null, [1, 0]], 'no rest days: no input; NBA reads only the research input');
}
// Live: teammates listed Out or Doubtful on the injury report, regulars only.
const lastDay = LA.rows.reduce((a, r) => (r.date > a ? r.date : a), '');
const nextDay = new Date(Date.parse(lastDay + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
const gsReg = LA.truth.filter((p) => p.team === 'gs');
const reports = [
  { name: gsReg[1].name, espn_id: gsReg[1].player_id, team: 'gs', status: 'Out', detail: '' },
  { name: gsReg[2].name, espn_id: gsReg[2].player_id, team: 'gs', status: 'Doubtful', detail: '' },
  { name: gsReg[3].name, espn_id: gsReg[3].player_id, team: 'gs', status: 'Questionable', detail: '' },
  { name: gsReg[7].name, espn_id: gsReg[7].player_id, team: 'gs', status: 'Out', detail: '' },
];
const ta = teamAbsence({ sport: 'nba', team: 'gs', date: nextDay, reports, players: LA.players, rows: LA.rows });
eq(ta.players.map((x) => x.player_id).sort(), [gsReg[1].player_id, gsReg[2].player_id].sort(), 'Out and Doubtful regulars count; Questionable and a bench player do not');
near(ta.minutes, ta.players.reduce((a, b) => a + b.minutes, 0), 'minutes add up', 0.01);
eq(teamAbsence({ sport: 'nba', team: 'gs', date: nextDay, reports: [], players: LA.players, rows: LA.rows }), { minutes: 0, players: [] }, 'no report: nobody out');
eq(teamAbsence({ sport: 'nfl', team: 'gs', date: nextDay, reports, players: LA.players, rows: LA.rows }).minutes, 0, 'NFL: no minutes (it counts targets and carries instead)');
eq(teamAbsence({ sport: 'nba', team: 'gs', date: nextDay, reports, players: LA.players, rows: LA.rows, exclude: gsReg[1].player_id }).players.map((x) => x.player_id), [gsReg[2].player_id], 'the player being forecast is never their own teammate out');

// --- real PrizePicks lines in the check (fix 4) -----------------------------------------
eq([model.evaluation.points.real_lines.n, model.evaluation.points.real_lines.note], [0, 'no real lines stored yet'], 'no stored lines: says so');
const split = model.evaluation.points.split_date;
const heldOut = L.rows.filter((r) => r.played && r.date >= split && r.minutes >= 20);
const realLines = heldOut.map((r, i) => ({ game_id: r.game_id, player_id: r.player_id, stat: 'points', threshold: 12.5 + (i % 9), source: i % 2 ? 'archive' : 'issued' }));
// The same game twice: the archived line wins over the issued one.
realLines.push({ ...realLines[0], threshold: 99.5, source: 'archive' });
realLines.push({ game_id: 'nope', player_id: 'nope', stat: 'points', threshold: 10.5, source: 'issued' });
realLines.push({ game_id: heldOut[0].game_id, player_id: heldOut[0].player_id, stat: 'field_goals_made', threshold: 5.5, source: 'issued' });
const modelR = buildModel({ sport: 'nba', rows: L.rows, now: NOW, includeJoint: false, lines: realLines });
const rl = modelR.evaluation.points.real_lines;
ok(rl.n >= 300 && rl.enough, 'held-out games are scored at the stored line');
eq(rl.provided, heldOut.length + 1, 'one line per game, player and stat; stats the model skips are ignored');
ok(rl.not_scored >= 1 && rl.n + rl.not_scored === rl.provided, 'lines with no scored game are counted, not scored');
ok(rl.sources.archive > 0 && rl.sources.issued > 0, 'issued and archived lines both count');
ok(rl.brier.model < rl.brier.last10_hit_rate && rl.brier.model < rl.brier.even, 'the model beats the last-10 hit rate and a coin flip at the real lines');
eq(modelR.evaluation.points.status, 'validated', 'beating both on real lines keeps it validated');
eq(modelR.context, buildModel({ sport: 'nba', rows: L.rows, now: NOW, includeJoint: false }).context, 'real lines are only scored: the forecasts are the same');
ok(rl.reliability.every((b) => b.n > 0), 'with its own reliability bins');
const rsum = modelSummary(modelR).stats.points;
eq([rsum.real_lines.n, rsum.real_lines.enough, rsum.teammates_out.applied], [rl.n, true, false], 'the status card carries real lines and teammates out');

// --- routes: player page and Pick Builder -------------------------------------------
function fakeR2() {
  const objects = new Map();
  return {
    objects, backend: 'r2',
    rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null),
    rawPut: async (k, v) => { objects.set(k, String(v)); },
    async withLease(name, fn) { return { busy: false, result: await fn(() => {}) }; },
  };
}
const st = fakeR2();
const put = (kind, opts, value) => st.objects.set(sportsKey(kind, opts), JSON.stringify(value));
const next = { sport: 'nba', game_id: 'mnext1', season: 2025, season_type: 'REG', week: null, start_utc: '2026-01-16T03:00:00Z', local_date: '2026-01-15', time_tbd: false, home_team: 'gs', away_team: SOFT_DEFENSE, status: 'scheduled', home_score: null, away_score: null, venue: null };
put('games', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, games: [...L.games, next] });
put('player-games', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, ...packRows(L.rows) });
put('players', { sport: 'nba' }, { schema_version: 1, players: L.players });
put('model', { sport: 'nba' }, { schema_version: 1, ...model, seasons: [2025] });
put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', state: 'ok', last_success_utc: '2026-01-15T10:00:00Z', seasons: [2024, 2025], counts: { games: 481, player_games: L.rows.length, players: 96 }, model: modelSummary({ ...model, seasons: [2025] }) });
function fakeRes() {
  return { statusCode: 200, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}
const SAME = { origin: 'https://mingstreet.app', host: 'mingstreet.app', 'x-forwarded-proto': 'https' };
// The site reads the free ESPN injury report for the player page and NBA
// Pick Builder checks; tests pass a fake feed (default: unreachable).
const noFeed = async () => ({ injuries: { state: 'unavailable', reports: [] } });
async function call(method, query, body, feed = noFeed) {
  const res = fakeRes();
  await handleSportsRequest({ method, headers: SAME, query, body }, res, { env: { PRIVATE_DATA_ENABLED: '1' }, getSession: async () => ({ sub: 'owner-1', tr: true, tp: true }), store: st, now: () => NOW, loadPropSources: feed });
  return res;
}
const page = await call('GET', { sports: 'player', sport: 'nba', id: star.player_id });
eq(page.statusCode, 200);
eq([page.body.next_game.game_id, page.body.forecast.game_id, page.body.forecast.home, page.body.forecast.opponent], ['mnext1', 'mnext1', true, SOFT_DEFENSE], 'the forecast is for the next scheduled game');
const pf = page.body.forecast.forecasts;
eq([pf.points.status, pf.points.quality, pf.rebounds.quality], ['ok', 'validated', 'experimental'], 'each stat carries its own check');
eq(pf.points.lines.length, 5, 'chance of the over at five lines');
near(pf.points.mean, fc.mean, 'the page shows the same forecast as the model', 0.01);
const status = await call('GET', { sports: 'status' });
const sm = status.body.sources.nba.model;
eq([sm.model_version, sm.seasons, sm.stats.points.status, sm.stats.rebounds.status], [SPORTS_MODEL_VERSION, [2025], 'validated', 'experimental'], 'status carries the model check');
ok(sm.stats.points.test_n >= 300 && sm.stats.points.brier.model < sm.stats.points.brier.plain_average, 'status carries the scores');
eq(status.body.sources.nfl.model, null, 'a league with no model says so');
// The per-stat checks the Model check card explains reach the page (dropped
// by the status sanitizer until 2026-11-11).
{
  const stored = JSON.parse(st.objects.get(sportsKey('status', { sport: 'nba' }))).model.stats.points;
  ok(stored.factors && stored.teammates_out && stored.recalibration, 'the stored summary has the checks to pass');
  const shown = sm.stats.points;
  for (const k of ['recalibration', 'teammates_out', 'early_season', 'factors', 'real_lines']) ok(k in shown, 'status passes ' + k);
  ok(stored.recalibration == null || shown.recalibration.applied === (stored.recalibration.applied === true), 'recalibration state passes through');
  ok(stored.teammates_out == null || shown.teammates_out.applied === (stored.teammates_out.applied === true), 'teammates-out state passes through');
  ok(stored.factors == null || Object.keys(shown.factors).every((f) => typeof shown.factors[f].applied === 'boolean' && Number.isInteger(shown.factors[f].games)), 'game factors pass through with their tests');
}
eq([page.body.availability.state, page.body.forecast.teammates_out], ['unavailable', undefined], 'no injury report: the page says so and assumes the usual lineup');
// The same injury context as the MCP: the player's own listing, and regular
// teammates listed out raise the NBA forecast; the player is never their own teammate out.
const gsMates = L.truth.filter((p) => p.team === 'gs' && p.player_id !== star.player_id && p.minutes >= 24);
const listing = (p, status) => ({ name: p.name, espn_id: p.player_id, team: 'gs', status, detail: 'Ankle' });
const feedOf = (reports) => async ({ parts }) => { eq(parts, ['injuries'], 'only the free injury feed is read'); return { injuries: { state: 'ok', observed_utc: new Date(NOW).toISOString(), reports } }; };
const hurt = await call('GET', { sports: 'player', sport: 'nba', id: star.player_id }, undefined, feedOf([listing(star, 'Questionable'), listing(gsMates[0], 'Out')]));
eq([hurt.body.availability.status, hurt.body.availability.unsure, hurt.body.availability.out], ['Questionable', true, false], 'the page shows the player’s own listing');
eq(hurt.body.forecast.teammates_out.map((x) => x.player_id), [gsMates[0].player_id], 'a regular teammate listed out reaches the forecast');
ok(hurt.body.forecast.forecasts.points.teammates_out.minutes > 0, 'each stat says how many minutes are out');
const selfOut = await call('GET', { sports: 'player', sport: 'nba', id: star.player_id }, undefined, feedOf([listing(star, 'Out')]));
eq([selfOut.body.availability.out, selfOut.body.forecast.teammates_out], [true, undefined], 'the player’s own Out listing never raises their forecast');
near(selfOut.body.forecast.forecasts.points.mean, pf.points.mean, 'and the forecast is unchanged', 1e-9);

const leg = (extra = {}) => ({ sport: 'nba', player_id: star.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 20.5, ...extra });
const ev = await call('POST', { sports: 'evaluate' }, { legs: [leg()] });
eq(ev.statusCode, 200);
const lm = ev.body.legs[0].model;
eq([lm.status, lm.quality], ['ok', 'validated']);
near(lm.probability, fc.probability, 'the Pick Builder shows the model’s chance for the typed line', 1e-4);
ok(lm.sensitivity && lm.mean > 0 && lm.low <= lm.high, 'with its range and minutes check');
ok(!('lines' in lm) && !('rate' in lm), 'saved legs carry a small model snapshot');
const kept = await call('POST', { sports: 'evaluate' }, { legs: [leg({ probability: lm.probability, probability_source: 'model' })] });
eq(kept.body.legs[0].probability_source, 'model', 'the model’s own number keeps its label');
const relabeled = await call('POST', { sports: 'evaluate' }, { legs: [leg({ probability: 0.5, probability_source: 'model' })] });
eq(relabeled.body.legs[0].probability_source, 'owner', 'any other number is the owner’s');
ok(PROB_SOURCES.includes('model'));
const benchLeg = await call('POST', { sports: 'evaluate' }, { legs: [leg({ player_id: bench.player_id })] });
eq(benchLeg.body.legs[0].model.quality, 'experimental');
const otherGame = await call('POST', { sports: 'evaluate' }, { legs: [leg({ player_id: L.truth.find((p) => p.team === 'bos').player_id })] });
eq(otherGame.body.legs[0].model, { status: 'not_calculated', reason: 'team' }, 'no forecast for a player not in the game');
const evOut = await call('POST', { sports: 'evaluate' }, { legs: [leg()] }, feedOf([listing(star, 'Out'), listing(gsMates[0], 'Out')]));
eq([evOut.body.legs[0].availability.status, evOut.body.legs[0].availability.out], ['Out', true], 'the Pick Builder shows the player’s listing');
eq(evOut.body.legs[0].model.teammates_out.minutes, hurt.body.forecast.forecasts.points.teammates_out.minutes, 'and counts the same teammates out as the player page, never the player');
const savedOut = await call('POST', { sports: 'save-entry' }, { legs: [leg({ probability: evOut.body.legs[0].model.probability, probability_source: 'model' })], operator: 'prizepicks', format: 'power', stake: 5, payouts: { 1: 1.5 } }, feedOf([listing(star, 'Out'), listing(gsMates[0], 'Out')]));
eq([savedOut.body.entry.legs[0].probability_source, 'availability' in savedOut.body.entry.legs[0]], ['model', false], 'saving reads the same report, so the model’s chance keeps its label; the listing is not saved');
const saved = await call('POST', { sports: 'save-entry' }, { legs: [leg({ probability: lm.probability, probability_source: 'model' })], operator: 'prizepicks', format: 'power', stake: 5, payouts: { 1: 1.5 } });
eq(saved.statusCode, 200);
eq([saved.body.entry.legs[0].probability_source, saved.body.entry.legs[0].model.probability], ['model', lm.probability], 'the saved entry keeps the model’s chance as it was');
const journal = await call('GET', { sports: 'journal' });
eq(journal.body.calibration, { model: { picks: 0, mean_chance: null, hit_rate: null, brier: null }, used: { picks: 0, mean_chance: null, hit_rate: null, brier: null }, promo_lines: { picks: 0, mean_chance: null, hit_rate: null, brier: null } }, 'nothing settled: no calibration yet');

// --- calibration of settled picks ---------------------------------------------------
const settledLegs = [
  { result: 'win', probability: 0.6, model: { status: 'ok', probability: 0.7 } },
  { result: 'loss', probability: 0.6, model: { status: 'ok', probability: 0.4 } },
  { result: 'win', probability: null, model: { status: 'not_calculated' } },
];
eq(chanceCheck(settledLegs, (l) => (l.model.status === 'ok' ? l.model.probability : null)), { picks: 2, mean_chance: 0.55, hit_rate: 0.5, brier: 0.125 });
eq(chanceCheck(settledLegs, (l) => l.probability), { picks: 2, mean_chance: 0.6, hit_rate: 0.5, brier: 0.26 });

// --- the daily job fits and stores the model ------------------------------------------
const files = new Map([
  [HOOPR_URLS.schedule(2025), SCHEDULE_2026], [HOOPR_URLS.schedule(2026), SCHEDULE_2027], [HOOPR_URLS.box(2025), BOX_2026], [HOOPR_URLS.box(2026), BOX_2027],
  [NFLVERSE_URLS.games, GAMES], [NFLVERSE_URLS.players, PLAYERS], [NFLVERSE_URLS.weekly(2025), WEEK_2025], [NFLVERSE_URLS.weekly(2026), WEEK_2026],
]);
const fetchText = async (url) => files.get(url) ?? null;
const job = fakeR2();
const INGEST_NOW = Date.parse('2026-11-02T18:00:00Z');
const nba = await ingestLeague({ adapter: NBA_SOURCE, store: job, fetchText, now: INGEST_NOW });
ok(job.objects.has(SPORTS_PREFIX + 'nba/model.json'), 'the NBA job writes the model');
eq([nba.status.state, nba.status.model.model_version, nba.status.model.stats.points.status], ['ok', SPORTS_MODEL_VERSION, 'experimental'], 'a few fixture games: experimental');
const nfl = await ingestLeague({ adapter: NFL_SOURCE, store: job, fetchText, now: INGEST_NOW });
eq(NFL_SOURCE.modelHistory, 3, 'NFL keeps three older seasons for the model');
const noHistory = await ingestLeague({ adapter: { ...NFL_SOURCE, modelHistory: 0 }, store: fakeR2(), fetchText, now: INGEST_NOW });
eq([nfl.status.state, nfl.status.seasons, nfl.status.counts], [noHistory.status.state, [2025, 2026], noHistory.status.counts], 'missing older seasons never fail the run or change the pages');
ok(/older seasons for the model are unavailable: 2022, 2023, 2024(;|$)/.test(nfl.status.message), 'and are noted in one line');
// The live record check (2026-12-13): the next run copies each stat's Brier
// on the prop record's graded picks onto the model.
{
  const { unpackRows } = await import('../lib/sports/rows.mjs');
  const finals = new Set(JSON.parse(job.objects.get(SPORTS_PREFIX + 'nfl/games/2026.json')).games.filter((g) => g.status === 'final').map((g) => g.game_id));
  const rows = unpackRows(JSON.parse(job.objects.get(SPORTS_PREFIX + 'nfl/player-games/2026.json'))).filter((r) => finals.has(r.game_id) && r.played && r.stats?.receiving_yards != null);
  // The fixture is small: the same graded lines repeat (each pick is graded on its own).
  const picks = Array.from({ length: 30 }, (_, i) => rows[i % rows.length]).map((r, i) => ({ prop_id: 'p' + i, issued_utc: '2026-10-01T00:00:00Z', game_id: r.game_id, player_id: r.player_id, team: r.team, stat: 'receiving_yards',
    side: 'over', threshold: r.stats.receiving_yards + 0.5, rank_score: 60, slot: 1, model: { status: 'ok', probability: 0.9 } }));
  ok(rows.length > 0, 'the fixture has graded receiving lines');
  job.objects.set(SPORTS_PREFIX + 'nfl/prop-record/2026.json', JSON.stringify({ schema_version: 1, sport: 'nfl', season: 2026, policy: 'first_pair_per_game', updated_utc: '2026-10-01T00:00:00Z', picks }));
  await ingestLeague({ adapter: NFL_SOURCE, store: job, fetchText, now: INGEST_NOW });
  const saved = JSON.parse(job.objects.get(SPORTS_PREFIX + 'nfl/model.json'));
  eq(saved.evaluation.receiving_yards.live_record.n, 30, 'the model carries the live record');
  near(saved.evaluation.receiving_yards.live_record.brier, 0.81, 'every 90% over lost', 1e-4);
  ok(liveRecordCheck(saved.evaluation.receiving_yards), 'so its chance is hidden');
  job.objects.delete(SPORTS_PREFIX + 'nfl/prop-record/2026.json');
}
const keys = [...job.objects.keys()].map((k) => k.slice(SPORTS_PREFIX.length));
ok(keys.includes('nfl/model.json') && !keys.some((k) => /\/(2022|2023|2024)\.json$/.test(k)), 'nothing is stored for a missing older season');
// A finished older season already in the store is used as is: no download.
const job2 = fakeR2();
const oldRows = JSON.parse(job.objects.get(SPORTS_PREFIX + 'nfl/player-games/2025.json'));
const oldGames = JSON.parse(job.objects.get(SPORTS_PREFIX + 'nfl/games/2025.json'));
job2.objects.set(SPORTS_PREFIX + 'nfl/player-games/2024.json', JSON.stringify({ ...oldRows, season: 2024, complete: true }));
job2.objects.set(SPORTS_PREFIX + 'nfl/games/2024.json', JSON.stringify({ ...oldGames, season: 2024, complete: true }));
const asked = [];
const withHistory = await ingestLeague({ adapter: NFL_SOURCE, store: job2, fetchText: async (url) => { asked.push(url); return files.get(url) ?? null; }, now: INGEST_NOW });
eq(withHistory.status.seasons, [2025, 2026], 'pages still read two seasons');
eq(withHistory.status.model.seasons, [2024, 2025, 2026], 'the model also reads the stored older season');
ok(!asked.includes(NFLVERSE_URLS.weekly(2024)), 'a stored finished season is not downloaded again');
ok(/older seasons for the model are unavailable: 2022, 2023(;|$)/.test(withHistory.status.message), 'only the missing ones are noted (no 2023 schedule in the fixture, so its stats are not even asked for)');
ok(!asked.includes(NFLVERSE_URLS.weekly(2023)));
// History-only seasons (2026-12-07): fetched once each (one a run), checked
// like any season, listed for the pages, never read by the model.
{
  const arch = fakeR2(), seen = [];
  const archFiles = new Map([...files, [NFLVERSE_URLS.weekly(2024), WEEK_2025]]);
  const adapter = { ...NFL_SOURCE, modelHistory: 0, archiveHistory: 2 };
  const ARCH_NOW = Date.parse('2027-11-02T18:00:00Z');
  const run1 = await ingestLeague({ adapter, store: arch, fetchText: async (url) => { seen.push(url); return archFiles.get(url) ?? null; }, now: ARCH_NOW });
  eq(run1.status.seasons, [2026, 2027], 'pages still read the two current seasons');
  eq(run1.status.history_seasons, [2025], 'one history season stored this run');
  eq(run1.status.model.seasons, [2026, 2027], 'the model never reads a history-only season');
  ok(/older history seasons still to read: 2024/.test(run1.status.message), 'the next season waits for the next run');
  ok(run1.status.integrity.archive?.['2025']?.player_games > 0, 'the history season carries its own integrity counts');
  const hist = JSON.parse(arch.objects.get(SPORTS_PREFIX + 'nfl/player-games/2025.json'));
  ok(hist.history_only === true && hist.complete === true, 'history season stored complete and marked history_only');
  ok(hist.names && Object.keys(hist.names).length > 0 && Object.values(hist.names).every((n) => typeof n === 'string' && n), 'it carries its own players\' names (retired players are not in the players file)');
  const histGames = JSON.parse(arch.objects.get(SPORTS_PREFIX + 'nfl/games/2025.json'));
  ok(histGames.history_only === true, 'its games record too');
  const seen2 = [];
  const run2 = await ingestLeague({ adapter, store: arch, fetchText: async (url) => { seen2.push(url); return archFiles.get(url) ?? null; }, now: ARCH_NOW });
  ok(seen.includes(NFLVERSE_URLS.weekly(2025)) && !seen2.includes(NFLVERSE_URLS.weekly(2025)), 'a stored history season is not downloaded again for history');
  ok(run2.status.history_seasons.includes(2025), 'the stored season stays listed');
  ok(/older history seasons still to read: 2024/.test(run2.status.message) && !run2.status.history_seasons.includes(2024), 'the next older season is tried (the fixture has no 2024 schedule, so it waits, unlisted)');
  eq(run2.status.model.seasons, [2026, 2027], 'still not in the model');
}

// The tested-rate miss read off the reliability curve (the Pick Builder's
// ev_check, 2026-11-13). NBA blocks bins from the 2026-11-11 holdout.
{
  const bins = [
    { lo: 0, hi: 0.1, n: 280, mean_p: 0.0829, hit_rate: 0.125 }, { lo: 0.1, hi: 0.2, n: 2828, mean_p: 0.1587, hit_rate: 0.1602 },
    { lo: 0.5, hi: 0.6, n: 994, mean_p: 0.5391, hit_rate: 0.5573 }, { lo: 0.6, hi: 0.7, n: 186, mean_p: 0.6377, hit_rate: 0.586 },
    { lo: 0.7, hi: 0.8, n: 11, mean_p: 0.72, hit_rate: 0.6364 },
  ];
  near(curveMiss(bins, 0.5391), 0.5573 - 0.5391, 'at a bin centre: that bin’s miss');
  near(curveMiss(bins, 0.6002), 0.5573 + ((0.6002 - 0.5391) / (0.6377 - 0.5391)) * (0.586 - 0.5573) - 0.6002, 'between centres: a straight line');
  ok(Math.abs(curveMiss(bins, 0.6001) - curveMiss(bins, 0.5999)) < 0.001, 'no jump at a bin edge (the bins alone jump 7 points there)');
  near(curveMiss(bins, 0.03), 0.125 - 0.0829, 'below the first centre: the first bin’s miss');
  near(curveMiss(bins, 0.75), 0.586 - 0.6377, 'above the last 30+ game bin: its miss (the 11-game bin is left out)');
  eq([curveMiss([], 0.5), curveMiss(bins, NaN), curveMiss([{ n: 29, mean_p: 0.5, hit_rate: 0.4 }], 0.5)], [null, null, null], 'nothing to read: null');
}

// The live record check (2026-12-13 audit: NFL props model Brier 0.290 on
// 110 graded picks, rushing yards 0.377): past 0.25 on 30+ graded picks the
// stat's chance is hidden everywhere, kept only for the record's scoring.
{
  eq(LIVE_RECORD_RULE, { min: 30, brier: 0.25 });
  eq(liveRecordChecks({ points: { model_check: { samples: 40, brier: 0.3061 } }, rebounds: { model_check: { samples: 0, brier: null } } }, 'T'), { points: { n: 40, brier: 0.3061, as_of: 'T' } });
  eq(liveRecordCheck({ live_record: { n: 29, brier: 0.4 } }), null, 'under 30 picks: not judged');
  eq(liveRecordCheck({ live_record: { n: 40, brier: 0.25 } }), null, 'a coin flip itself is not hidden');
  eq(realLinesCheck({ live_record: { n: 40, brier: 0.306 } })?.source, 'prop_record', 'the real-lines consumers read it as trailing');
  const hiddenModel = { ...model, evaluation: { ...model.evaluation, points: { ...model.evaluation.points, live_record: { n: 40, brier: 0.306 } } } };
  // Failing both checks (2026-12-29): the live record still hides the chance
  // (the real-lines check used to answer first, and nothing was hidden).
  const both = { live_record: { n: 40, brier: 0.306 }, real_lines: { n: 1200, brier: { model: 0.262, even: 0.25, last10_hit_rate: 0.27 } } };
  eq([realLinesCheck(both)?.source, realLinesCheck({ real_lines: both.real_lines })?.source, realLinesCheck({ ...both, live_record: { n: 29, brier: 0.4 } })?.source], ['prop_record', 'real_lines', 'real_lines'], 'the live record is named first, and only once it has 30 picks');
  const bothModel = { ...model, evaluation: { ...model.evaluation, points: { ...model.evaluation.points, ...both } } };
  const hb = forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id), home: true, opponent: SOFT_DEFENSE, group: 'G', model: bothModel, side: 'over', threshold: 20.5, lines: true });
  ok(hb.probability === null && hb.lines === null && hb.chance_hidden && hb.mean === fc.mean && overChanceAt(bothModel, 'nba', 'points', fc.mean, 20.5) === null, 'failing both checks: no chance shown, the forecast stays');
  const h = forecastStat({ sport: 'nba', stat: 'points', history: hist(star.player_id), home: true, opponent: SOFT_DEFENSE, group: 'G', model: hiddenModel, side: 'over', threshold: 20.5, lines: true });
  eq([h.status, h.probability, h.push, h.sensitivity, h.lines], ['ok', null, null, null, null], 'no chance, push, workload check or line table');
  eq(h.mean, fc.mean, 'the forecast itself stays');
  eq(h.hidden_probability, fc.probability, 'kept for the record only');
  ok(h.chance_hidden?.n === 40 && /coin flip/.test(h.chance_hidden.note), 'and says why');
  eq(h.real_lines_check.trailing, true);
  eq(overChanceAt(hiddenModel, 'nba', 'points', fc.mean, 20.5), null, 'overChanceAt gives none either');
  ok(overChanceAt(model, 'nba', 'points', fc.mean, 20.5) > 0, 'other models still give a chance');
  eq(modelChance({ model: { probability: null, hidden_probability: 0.3 } }), 0.3, 'the record still scores a hidden chance');
  eq(modelSummary(hiddenModel).stats.points.live_record.chance_hidden, true, 'the model status card names it');
}

console.log(`Sports model smoke passed (${checks} checks).`);
