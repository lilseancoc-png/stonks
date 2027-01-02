// Player width smoke (sports-model-12, probability ranges Phase 3, 2026-12-11).
// Offline: the ramp and the factor against hand-worked values, chances that
// stay in order across lines, the switch and the per-stat gate, the check on
// a made-up league (players built steadier and swingier than each other pass;
// a league where they are all alike does not), forecasts / the MCP helper /
// the Range curve / the pick reasons, the live record's tally, and the wiring.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PLAYER_WIDTH, playerWidthOn, playerWidthOf, widthAt, widenedSpread, widthFactor, playerWidthNote, lineChances, varianceOf,
  overChanceAt, forecastStat, buildModel, modelSummary, lineTable, positionGroup,
} from '../lib/sports/models.mjs';
import { frozenSeries, scoreRow, distributionSummary, playerWidthLosing, modelCdfs } from '../lib/sports/distribution-record.mjs';
import { modelCurve } from '../lib/sports/distribution.mjs';
import { pickWhy } from '../lib/sports/pick-why.mjs';
import { nbaModelLeague } from './fixtures/sports-model.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const near = (a, b, msg, tol = 1e-9) => { assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const withEnv = (value, fn) => { const was = process.env.SPORTS_PLAYER_WIDTH; process.env.SPORTS_PLAYER_WIDTH = value; try { return fn(); } finally { if (was == null) delete process.env.SPORTS_PLAYER_WIDTH; else process.env.SPORTS_PLAYER_WIDTH = was; } };

// ---- the ramp: nothing near the projection, all of it one spread out -------------
const up = { factor: 1.2, sides: ['above'] };
ok(widthAt(up, 20, 5, 22) === 1, 'within half a spread: no change');
near(widthAt(up, 20, 5, 23.75), 1.1, 'three quarters of a spread out: half the factor');
ok(widthAt(up, 20, 5, 25) === 1.2 && widthAt(up, 20, 5, 40) === 1.2, 'one spread out and beyond: the whole factor');
ok(widthAt(up, 20, 5, 10) === 1, 'below the projection: not a side this stat passed');
ok(widthAt({ factor: 0.8, sides: ['above', 'below'] }, 20, 5, 14.5) === 0.8, 'both sides: a steady player narrows below too');
ok(widthAt(null, 20, 5, 30) === 1 && widthAt({ factor: 1, sides: ['above'] }, 20, 5, 30) === 1 && widthAt(up, 20, 0, 30) === 1, 'no width, a factor of 1 or no spread: no change');

// ---- the factor: his misses over the league's, pulled toward 1 --------------------
near(widthFactor(60 * 1.44, 60, 1, 60), Math.sqrt((86.4 + 60) / 120), 'shrink: 60 misses at 1.44x the variance, 60 games of pull');
near(widthFactor(30 * 1.44 * 0.9, 30, 0.9, 25), Math.sqrt((30 * 1.44 + 25) / 55), 'relative to the league’s own average miss');
ok(widthFactor(1000, 10, 1, 25) === PLAYER_WIDTH.max && widthFactor(0, 60, 1, 25) === PLAYER_WIDTH.min, 'bounded 0.75-1.35');
ok(widthFactor(0, 0, 1, 60) === 1 && widthFactor(5, 5, 0, 60) === 1, 'no misses or no league average: 1');
near(varianceOf(widenedSpread({ a: 4, b: 1.5 }, 20, 1.1), 20), 34 * 1.21, 'widened spread: variance x factor²', 1e-9);
const S0 = { a: 4, b: 1.5 };
ok(widenedSpread(S0, 20, 1) === S0, 'a factor of 1 leaves the spread rule alone');

// ---- chances stay in order across lines, for both curves and both directions -------
for (const [dist, mu, spread] of [['nb', 25, { a: 4, b: 1.6 }], ['nb', 3.2, { a: 0.2, b: 1.3 }], ['normal', 245, { a: 2500, b: 0.5 }]]) {
  const sd = Math.sqrt(varianceOf(spread, mu)), step = dist === 'normal' ? 5 : 1;
  for (const factor of [0.75, 1.35]) {
    const w = { factor, sides: ['above', 'below'] };
    let prev = 1.1, inOrder = true;
    for (let t = Math.max(0.5, Math.floor(mu - 3 * sd) + 0.5); t <= mu + 3 * sd; t += step) {
      const o = lineChances(mu, spread, 'over', t, dist, null, w).win;
      if (o > prev + 1e-12) inOrder = false;
      prev = o;
    }
    ok(inOrder, `${dist} ${mu} x${factor}: the over chance never rises as the line rises`);
    const nearLine = Math.floor(mu) + 0.5, farUp = Math.ceil(mu + 1.2 * sd) + 0.5;
    ok(lineChances(mu, spread, 'over', nearLine, dist, null, w).win === lineChances(mu, spread, 'over', nearLine, dist).win, `${dist} x${factor}: a line at the projection is unchanged`);
    const a = lineChances(mu, spread, 'over', farUp, dist, null, w).win, b = lineChances(mu, spread, 'over', farUp, dist).win;
    ok(factor > 1 ? a > b : a < b, `${dist} x${factor}: one spread above, a wider player is likelier over (a steadier one less)`);
  }
}

// ---- who gets it: the switch, the stat's gate, the player ------------------------
const toy = { context: { spread: { points: { a: 4, b: 1.5 } }, calibration: { points: { a: 0, b: 1 } },
  player_width: { points: { sides: ['above'], shrink_games: 60, players: { p1: [1.2, 60], p2: [0.9, 40] } } } } };
ok(playerWidthOf(toy, 'points', 'p1', {}).factor === 1.2 && playerWidthOf(toy, 'points', 'p1', {}).games === 60, 'his factor and games');
ok(playerWidthOf(toy, 'points', 'p1', { SPORTS_PLAYER_WIDTH: '0' }) === null && playerWidthOn({}) && !playerWidthOn({ SPORTS_PLAYER_WIDTH: '0' }), 'switch off: the league width everywhere');
ok(playerWidthOf(toy, 'rebounds', 'p1', {}) === null && playerWidthOf(toy, 'points', 'p9', {}) === null && playerWidthOf(toy, 'points', null, {}) === null, 'a stat that did not pass, or no factor stored: none');
ok(playerWidthOf({ context: { player_width: { points: { sides: [], players: { p1: [1.2, 60] } } } } }, 'points', 'p1', {}) === null, 'no side passed: none');
{
  const far = overChanceAt({ ...toy, }, 'nba', 'points', 20, 30.5, 'p1'), league = overChanceAt(toy, 'nba', 'points', 20, 30.5);
  ok(far > league && overChanceAt(toy, 'nba', 'points', 20, 20.5, 'p1') === overChanceAt(toy, 'nba', 'points', 20, 20.5), 'overChanceAt: his width one spread out, the same near the projection');
  ok(withEnv('0', () => overChanceAt(toy, 'nba', 'points', 20, 30.5, 'p1')) === league, 'overChanceAt follows the switch');
  const note = playerWidthNote(playerWidthOf(toy, 'points', 'p1', {}), 20, toy.context.spread.points, 30.5, 'nb', null);
  ok(note.here === 1.2 && note.over === far && note.league_over === league, 'the note carries both chances');
  ok(playerWidthNote(playerWidthOf(toy, 'points', 'p1', {}), 20, toy.context.spread.points, 20.5, 'nb', null).here === 1, 'near the projection the note says no change');
}

// ---- the check on a made-up league --------------------------------------------------
const NOW = Date.parse('2026-03-01T00:00:00Z');
const L = nbaModelLeague({ days: 80, playerSpread: true });
const m = buildModel({ sport: 'nba', rows: L.rows, games: L.games, now: NOW, includeJoint: false });
const w = m.evaluation.points.player_width;
ok(w.applied && w.sides.join() === 'above,below' && m.context.player_width.points.sides.join() === 'above,below', 'players built swingier / steadier than each other: points pass on both sides');
ok(['above', 'below'].every((k) => w[k].lines >= PLAYER_WIDTH.lines && w[k].gain.brier > PLAYER_WIDTH.se * w[k].gain.se && w[k].with.brier < w[k].without.brier && w[k].with.log_loss < w[k].without.log_loss), 'each side: 300+ lines, better Brier and log loss, a gain over two standard errors');
ok(PLAYER_WIDTH.shrinks.includes(w.shrink_games) && w.posted && w.posted.stand_in.lines > 0 && w.posted.stand_in.loses === false, 'the shrink chosen on training days; no loss at the stand-in lines');
{
  const byShape = {};
  for (const p of L.truth) { const e = m.context.player_width.points.players[p.player_id]; (byShape[p.shape] ||= []).push(e ? e[0] : 1); }
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  ok(avg(byShape[2]) > 1.05 && avg(byShape[40]) < 0.95 && avg(byShape[2]) > avg(byShape[6]) && avg(byShape[6]) > avg(byShape[40]), 'the stored factors find who was built swingy and who steady');
  ok(Object.values(m.context.player_width.points.players).every(([f, n]) => f >= PLAYER_WIDTH.min && f <= PLAYER_WIDTH.max && n > 0 && n <= PLAYER_WIDTH.games), 'factors bounded, from his last 60 games at most');
}
ok(!m.evaluation.rebounds.player_width.applied && !m.context.player_width.rebounds, 'rebounds (no player differences built in): not used');
{
  const flat = buildModel({ sport: 'nba', rows: nbaModelLeague({ days: 80 }).rows, games: nbaModelLeague({ days: 80 }).games, now: NOW, includeJoint: false });
  // Points and rebounds are built with the same swing for every player, so neither may
  // pass. (Points + rebounds can: two players with the same total but a different mix of
  // the two really do swing differently, and the check is allowed to find that.)
  ok(!flat.evaluation.points.player_width.applied && !flat.evaluation.rebounds.player_width.applied && !flat.context.player_width.points && !flat.context.player_width.rebounds, 'a league where every player swings alike: points and rebounds do not pass');
  const blocked = buildModel({ sport: 'nba', rows: L.rows, games: L.games, now: NOW, includeJoint: false, playerWidthBlocked: { points: 'the live record scored it worse' } });
  ok(!blocked.evaluation.points.player_width.applied && /^off: the live record/.test(blocked.evaluation.points.player_width.why) && !blocked.context.player_width.points, 'the live record can stop it for a stat');
  ok(JSON.stringify(blocked.context.spread) === JSON.stringify(m.context.spread) && JSON.stringify(blocked.evaluation.points.test) === JSON.stringify(m.evaluation.points.test), 'it changes nothing else in the model');
}
{
  const s = modelSummary(m).stats.points.player_width;
  ok(s.applied && s.sides.length === 2 && s.players > 0 && s.above.pass && s.above.lines >= 300 && s.below.brier_with < s.below.brier_without, 'the model check card / MCP carry it');
}

// ---- a forecast: his width at a far line, the league's near the projection ----------
{
  const pid = Object.entries(m.context.player_width.points.players).sort((a, b) => b[1][0] - a[1][0])[0][0];
  const factor = m.context.player_width.points.players[pid][0];
  const history = L.rows.filter((r) => r.player_id === pid && r.played).sort((a, b) => b.date.localeCompare(a.date));
  const opponent = history[0].opponent, group = positionGroup('nba', history[0].position);
  const base = forecastStat({ sport: 'nba', stat: 'points', history, home: true, opponent, group, model: m, lines: true });
  const far = Math.ceil(base.mean + 1.2 * base.sd) + 0.5, at = Math.floor(base.mean) + 0.5;
  const fFar = forecastStat({ sport: 'nba', stat: 'points', history, home: true, opponent, group, model: m, side: 'over', threshold: far });
  const fNear = forecastStat({ sport: 'nba', stat: 'points', history, home: true, opponent, group, model: m, side: 'over', threshold: at });
  const cal = m.context.calibration.points, spread = m.context.spread.points;
  ok(factor > 1 && fFar.player_width.here === factor && fFar.player_width.over === fFar.probability && fFar.player_width.league_over < fFar.probability, 'one spread above: his wider width, the league chance beside it');
  near(fFar.player_width.league_over, Math.round(lineChances(fFar.mean, spread, 'over', far, 'nb', cal).win * 1e4) / 1e4, 'league_over is the plain model chance', 1e-9);
  ok(fNear.player_width.here === 1 && fNear.player_width.league_over === undefined && fNear.probability === Math.round(lineChances(fNear.mean, spread, 'over', at, 'nb', cal).win * 1e4) / 1e4, 'at the projection: unchanged');
  ok(base.player_width && base.player_width.factor === factor && !('here' in base.player_width), 'no line typed: the factor and sides only');
  {
    // base.mean is rounded for display, so compare the table within a rounding step.
    const t = lineTable(base.mean, spread, 'nb', 5, cal, playerWidthOf(m, 'points', pid));
    ok(base.lines.length === 5 && base.lines.every((r, i) => r.threshold === t[i].threshold && Math.abs(r.over - t[i].over) <= 0.002), 'the five-line table uses it too');
  }
  const off = withEnv('0', () => forecastStat({ sport: 'nba', stat: 'points', history, home: true, opponent, group, model: m, side: 'over', threshold: far }));
  ok(!off.player_width && off.probability === fFar.player_width.league_over, 'switch off: the league chance, no note');
  near(overChanceAt(m, 'nba', 'points', fFar.mean, far, pid), fFar.probability, 'the MCP helper agrees with the forecast', 1e-9);
  const mc = modelCurve({ sport: 'nba', stat: 'points', model: m, mean: fFar.mean, lines: [at, far], playerId: pid });
  ok(mc.over[1].over === Math.round(fFar.probability * 1000) / 1000 && mc.over[1].league_over != null && mc.over[0].league_over === undefined && mc.player_width.factor === factor, 'the Range tab: his chance with the league one beside it');
  ok(modelCurve({ sport: 'nba', stat: 'points', model: m, mean: fFar.mean, lines: [far] }).player_width === null, 'no player: the league curve');
  const why = pickWhy({ side: 'over', threshold: far, stat: 'points', model: { status: 'ok', ...fFar } });
  const r = why.reasons.find((x) => x.factor === 'player_width');
  ok(r && r.effect === 'helps' && r.in_forecast === true && /wider/.test(r.read), 'the pick reasons say his width moved the chance');
  ok(!pickWhy({ side: 'over', threshold: at, stat: 'points', model: { status: 'ok', ...fNear } }).reasons.some((x) => x.factor === 'player_width'), 'no reason when it changed nothing');
  const under = pickWhy({ side: 'under', threshold: far, stat: 'points', model: { status: 'ok', ...fFar, probability: 1 - fFar.probability } }).reasons.find((x) => x.factor === 'player_width');
  ok(under && under.effect === 'hurts', 'the Under on the same far line: it hurts');

  // ---- the live record: frozen with his width, graded with and without ----------------
  const series = { md: [['2026-12-11T15:00Z', fFar.mean, 20]], pp: [['2026-12-11T15:00Z', at]], dm: [['2026-12-11T15:00Z', [far]]] };
  const row = frozenSeries({ s: series, sport: 'nba', stat: 'points', model: m, playerId: pid });
  ok(Array.isArray(row[9]) && row[9][0] === factor && row[9][1] === 'above+below', 'frozen: his factor and the stat’s sides');
  ok(frozenSeries({ s: series, sport: 'nba', stat: 'points', model: m }).length === 9, 'no player id: nothing extra');
  const e = ['2026-12-11', 'g1', pid, 'points', 40, row[0], row[1], row[2], row[3], null, null, null, null, row[8], null, row[9]];
  const sc = scoreRow(e, 'nba');
  const lf = sc.lines.find((l) => l.line === far), ln = sc.lines.find((l) => l.line === at);
  near(lf.model_width, lineChances(row[0], { a: row[1], b: 0 }, 'over', far, 'nb', { a: row[2], b: row[3] }, { factor, sides: ['above', 'below'] }).win, 'graded with his width = the chance the page showed', 1e-12);
  ok(ln.model_width === undefined && isFinite(lf.model), 'near line: one chance only');
  near(modelCdfs({ dist: 'nb', mu: row[0], v: row[1], cal: { a: row[2], b: row[3] }, K: 60 })[Math.floor(far)], 1 - lf.model, 'the league chance is the frozen curve', 1e-12);
}
{
  // 330 rows at a far line: results that clear it a third of the time favour
  // a wider curve; results that never do make the wider one lose.
  const mk = (clears) => Array.from({ length: 330 }, (_, i) => ['2026-12-1' + (i % 9), 'w' + i, 'q' + i, 'points', clears && i % 3 === 0 ? 33 : 18, 20, 36, 0, 1, null, null, null, null, [[30.5, 'demon']], null, [1.3, 'above']]);
  const good = distributionSummary(mk(true), 'nba').points.player_width_check, bad = distributionSummary(mk(false), 'nba').points.player_width_check;
  ok(good.lines === 330 && !good.losing && good.with.brier < good.without.brier && /held up/.test(good.verdict), 'a width that scores better: kept');
  ok(bad.losing && bad.with.brier > bad.without.brier && /stops using it/.test(bad.verdict), 'one that scores worse on 300+ lines: losing');
  ok(Object.keys(playerWidthLosing(distributionSummary(mk(false), 'nba'))).join() === 'points' && !Object.keys(playerWidthLosing(distributionSummary(mk(true), 'nba'))).length, 'the data job reads the losing stats');
  ok(!distributionSummary(mk(false).slice(0, 100), 'nba').points.player_width_check.losing, 'under 300 lines: never losing yet');
  ok(distributionSummary([['2026-12-11', 'g', 'p', 'points', 18, 20, 36, 0, 1, null, null, null, null, [[30.5, 'demon']], null]], 'nba').points.player_width_check.lines === 0, 'rows frozen without a width: not counted');
}

// ---- wiring -------------------------------------------------------------------------
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_PLAYER_WIDTH", scope: "site"/.test(settings) && /SPORTS_PLAYER_WIDTH: "0"/.test(settings) && /"SPORTS_PLAYER_WIDTH"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_PLAYER_WIDTH'/.test(read('./refresh-sports-props.mjs')), 'the props scan reads the switch');
const ingest = read('../lib/sports/ingest.mjs');
ok(/playerWidthLosing\(/.test(ingest) && /buildModel\(\{[^)]*playerWidthBlocked/.test(ingest) && /player_width_losing/.test(ingest), 'the data job refits without a losing stat and logs it');
ok(/overChanceAt\(model, sport, stat, md\[1\], line, playerId\)/.test(read('../lib/sports/best-bets.mjs')) && /playerId: pid/.test(read('../lib/sports/best-bets.mjs')), 'best bets price the model at his width');
ok(/overChanceAt\(model, sport, stat, mean, line, playerId\)/.test(read('../lib/sports/outlier-book.mjs')) && /playerId: p\.player_id/.test(read('../lib/sports/outlier-book.mjs')), 'the outlier list too');
const mcp = read('../lib/mcp/sports-tools.mjs') + read('../lib/mcp/sports-more-tools.mjs');
ok((mcp.match(/overChanceAt\([^)]*\)/g) || []).every((c) => c.split(',').length >= 6), 'every MCP model chance passes the player');
ok(/`player_width`/.test(read('../lib/mcp/sports-tools.mjs')) && /model_league_over/.test(read('../lib/mcp/sports-books-tools.mjs')), 'the MCP describes it');
ok(/playerId: view\.player\?\.player_id/.test(read('../lib/sports/distribution-view.mjs')), 'the Range route passes the player');
ok(/player_width/.test(read('../lib/sports/journal.mjs')) && /'player_width'/.test(read('../lib/sports/pick-why.mjs')) && /label: 'Player width'/.test(read('../lib/sports/props.mjs')), 'Pick Builder, reasons and the board evidence');
ok(/player_width: obj\(v\.player_width\)/.test(read('../lib/sports/http.mjs')), 'the status route passes the per-stat check to the model check card');
const client = read('./render/sports-client.mjs');
ok(/playerWidthHtml\(v\.player_width\)/.test(client) && /data-sp-own-width/.test(client) && /data-sp-leg-width/.test(client) && /model_league_over/.test(client), 'the pages: model check, forecast table, Pick Builder, Range ladder');
ok(!/fetch\(|anthropic|generateContent/i.test(read('../lib/sports/models.mjs')), 'no request, no AI in the model');

console.log(`sports-player-width smoke: ${passed} checks passed`);
