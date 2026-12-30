// The five display repairs of 2026-12-29: one rule for each number, whichever
// Sports page shows it. Rest days on the NBA page, averages against the next
// opponent, places from exact averages, ties left out of every hit count, and
// the NBA Cup final out of every season average. No network, no real data.
import assert from 'node:assert/strict';
import { sportsFactory } from './render/sports-client.mjs';
import { nbaWorkspace } from '../sports/nba.mjs';
import { nbaModelLeague } from './fixtures/sports-model.mjs';
import { packRows } from '../lib/sports/rows.mjs';
import { SPORTS_STATS } from '../lib/sports/schema.mjs';
import { buildGame, buildPlayerLog, buildTeams, matchupView, teamTable, CHART_LIMIT } from '../lib/sports/read.mjs';
import { statValues } from '../lib/sports/distribution-view.mjs';
import { hitFields, hitText, tiesOut } from '../lib/sports/ties.mjs';
import { linesBoardView, hitPair } from '../lib/sports/lines-board.mjs';

let n = 0;
const ok = (v, m) => { assert.ok(v, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const r1 = (x) => Math.round(x * 10) / 10, avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const host = { localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout, location: { href: 'http://x/', search: '', pathname: '/', hash: '' }, matchMedia: () => ({ matches: false }) };
const doc = { addEventListener() {}, getElementById: () => null, documentElement: { contains: () => false }, body: {}, activeElement: null };
const statCatalog = Object.fromEntries(Object.entries(SPORTS_STATS).map(([lg, list]) => [lg, list.map(({ id, label, short, group }) => ({ id, label, short, group }))]));
const page = sportsFactory(host, doc, { owner: () => true, go() {}, hover: () => '', statCatalog, soccerLeagues: [] }).pageTest;

// One player, 14 games: the Cup final (40) on top of a 20-a-game season.
const pts = [20, 22, 40, 18, 20, 24, 16, 20, 22, 18, 30, 30, 30, 30], rest = [1, 2, 3, 1, 4, 2, 2, 1, 3, 2, 2, 2, 2, null];
const games = pts.map((v, i) => ({ game_id: 'g' + i, season: i < 10 ? 2026 : 2025, season_type: i === 2 ? 'CUP' : 'REG', date: '2026-12-' + String(28 - i), team: 'sa', opponent: i % 2 ? 'hou' : 'bos', home: i % 2 === 0, starter: true, played: true, minutes: 30, rest_days: rest[i], stats: { points: v, threes: i % 3 } }));
const P = { sport: 'nba', player: { player_id: '1', name: 'A B', team: 'sa', position: 'G' }, stats: ['points', 'threes'], context_stats: [], games, total_games: games.length, summaries: {}, upcoming: [], next_game: null };
const L = page.league('nba');
L.playerId = '1'; L.player = P;
const season = games.filter((g) => g.season === 2026 && g.season_type !== 'CUP').map((g) => g.stats.points);
eq(r1(avg(season)), 20, 'the made-up season averages 20 without the final');

// --- the NBA Cup final -----------------------------------------------------------
const seasons = page.playerTabHtml('nba', 'seasons');
ok(/2026–27 9 30\.0 20\.0/.test(text(seasons)) && /Cup final is left out/.test(seasons), 'Seasons leaves the Cup final out and says so: ' + text(seasons).slice(0, 200));
ok(!/Cup final/.test(page.playerTabHtml('nba', 'opponents')) && /BOS 7 /.test(text(page.playerTabHtml('nba', 'opponents'))), 'Vs teams keeps it: it was a real meeting');
Object.assign(L.chart, { stat: 'points', n: 'season', kind: 'bars', line: null });
let chart = text(page.playerTabHtml('nba', 'charts'));
ok(/Games 9 Average 20\.0/.test(chart) && /leaves out the NBA Cup final/.test(chart), 'the season chart leaves it out and says so');
L.chart.n = 10; chart = text(page.playerTabHtml('nba', 'charts'));
ok(/Games 10 Average 22\.0/.test(chart) && !/Cup final/.test(chart), 'the last ten games keep it');
Object.assign(L.chart, { n: 'all', kind: 'splits' }); chart = text(page.playerTabHtml('nba', 'charts'));
ok(/Season 2025–26 30\.0 4 g .*2026–27 20\.0 9 g /.test(chart) && /leaves out the NBA Cup final/.test(chart), 'so does the Season split: ' + chart.slice(0, 600));
eq(statValues(P, 'points').seasonValues, season, 'and the Range tab’s season');
eq(statValues({ ...P, sport: 'nfl' }, 'points').seasonValues.length, 10, 'an NFL season never drops a game');

// --- rest days on the NBA page ------------------------------------------------------
{
  const l = {}, nba = nbaWorkspace({ league: () => l, escape: String, label: String, time: String, season: String });
  nba.start('1'); l.player = P; l.nba.panel = 'splits';
  const T = text(nba.overview());
  const of = (f) => { const v = games.filter((g) => f(g.rest_days)).map((g) => g.stats.points); return v.length + ' ' + r1(avg(v)).toFixed(1); };
  ok(T.includes('Back-to-back ' + of((d) => d === 1)) && T.includes('2+ days off ' + of((d) => d >= 3)), 'a back-to-back is one day after the last game, two days off is three: ' + T.slice(T.indexOf('Back-to-back'), T.indexOf('Back-to-back') + 60));
}

// --- ties ---------------------------------------------------------------------------
eq([hitText({ hits: 3, games: 10, pushes: 5 }), tiesOut({ pushes: 5 }), tiesOut({ pushes: 1 }), hitText({ hits: 6, games: 10, pushes: 0 }), hitText({ hits: 6, games: 10 }), tiesOut({ hits: 6, games: 10 })],
  ['3/5', ' (5 ties left out)', ' (1 tie left out)', '6/10', '6/10', ''], 'one wording');
eq(hitFields({ last5: { hits: 2, games: 5, pushes: 0 }, last10: { hits: 3, games: 10, pushes: 5 }, last20: null }), { hit_last5: '2/5', hit_last10: '3/5', ties_last10: 5, hit_last20: null }, 'tool fields');
Object.assign(L.chart, { n: 10, kind: 'hits', line: 20 }); chart = page.playerTabHtml('nba', 'charts');
const ten = pts.slice(0, 10), over = ten.filter((v) => v > 20).length, tied = ten.filter((v) => v === 20).length;
eq([over, tied], [4, 3], 'the made-up line: 4 over, 3 on it, 3 under');
ok(/Over 20 (near avg )?4\/7 57% 3 ties/.test(text(chart)) && /Over 20 4 of 7 57% · 3 ties/.test(text(chart)), 'Hit rates and the facts leave ties out and name them: ' + text(chart).slice(0, 700));
L.chart.line = 20.5; chart = text(page.playerTabHtml('nba', 'charts'));
ok(/Over 20\.5 (near avg )?4\/10 40%/.test(chart) && !/ties/.test(chart), 'a half line has no ties');
L.chart.line = null;
const leg = (side) => text(page.legChartHtml({ recent: ten.map((value, i) => ({ value, date: games[i].date, opponent: 'bos', home: true })), threshold: 20, side, stat: 'points' }));
ok(/4 of 7 would have won \(green\), 3 ties left out/.test(leg('over')) && /3 of 7 would have won/.test(leg('under')), 'the Pick Builder’s chart counts the same way: ' + leg('over'));
// Props board: shown without ties, sorted as before (a tie still counts as a game).
eq([hitPair('7/10'), hitPair('3/5', 5), hitPair('0/0', 5), hitPair('0/0'), hitPair('x')], [[7, 10], [3, 5, 5], [0, 0, 5], null, null], 'the board carries the ties');
{
  const cand = (id, name, hits, ties, hits20 = '10/20') => ({ game_id: 'n', start_utc: '2026-12-30T00:00:00Z', player_id: id, player_name: name, team: 'sa', opponent: 'bos', stat: 'threes', side: 'over', threshold: 2, offer_type: 'standard', model_chance: null, book_chance: null, book_count: 0, hit_last5: '2/4', hit_last10: hits, ...(ties ? { ties_last10: ties } : {}), hit_last20: hits20, hit_last50: '20/50', avg_last10: 2.6 });
  const N = page.league('nba').lines;
  N.data = linesBoardView({ sources: { lines: 'ok' }, games: [{ game_id: 'n', matchup: 'bos@sa', start_utc: '2026-12-30T00:00:00Z', state: 'ok' }], candidates: [cand('1', 'Tie Heavy', '3/3', 7), cand('2', 'Nine Often', '9/10', 0), cand('3', 'Five Often', '5/10', 0)] }, { sport: 'nba' });
  Object.assign(N, { stat: 'threes', sort: 'perf', dir: -1, side: 'over', offer: 'all', game: '', q: '' });
  const B = page.linesBody('nba'), T = text(B);
  ok(/3\/3 7 ties/.test(T) && /3 of 3 games \(100%\)\. 7 landed exactly on the line, not counted/.test(B), 'the cell names its ties: ' + T.slice(0, 500));
  const at = (x) => T.indexOf(x);
  ok(Math.min(at('Nine Often'), at('Five Often')) > 0 && (N.dir < 0) === (at('Nine Often') < at('Five Often')) && (at('Five Often') < at('Tie Heavy')) === (at('Nine Often') < at('Five Often')), 'the sort still counts a tie as a game: 3 of 10 ranks below 5 of 10');
}

// --- places come from exact averages ---------------------------------------------------
{
  // Four teams, 50 games each: a allows 20.02 a game, b 20.04, c and d 21.
  const rows = [], list = [], total = { a: 1001, b: 1002, c: 1050, d: 1050 };
  for (const [team, sum] of Object.entries(total)) for (let i = 0; i < 50; i++) {
    const id = team + i, opp = 'x' + team, v = Math.floor(sum / 50) + (i < sum % 50 ? 1 : 0);
    list.push({ game_id: id, season: 2026, status: 'final', home_team: team, away_team: opp, home_score: 100, away_score: v, start_utc: '2026-11-01T00:00:00Z', local_date: '2026-11-01' });
    rows.push({ sport: 'nba', season: 2026, season_type: 'REG', game_id: id, date: '2026-11-01', player_id: opp + 'p', team: opp, opponent: team, home: false, played: true, position: 'C', minutes: 30, stats: { points: v } });
  }
  const table = teamTable({ sport: 'nba', rows, games: list, players: new Map(), stats: ['points'] });
  const by = Object.fromEntries(table.map((t) => [t.team, t]));
  eq([by.a.against.points, by.b.against.points, by.a.points_against, by.b.points_against], [20, 20, 20, 20], 'shown to one decimal the first two look level');
  ok(!JSON.stringify(table).includes('20.02'), 'the exact figures are not sent');
  const view = (h) => matchupView({ sport: 'nba', game: { away_team: 'c', home_team: h }, gameDate: '2099-01-01', allGames: list, table, stats: ['points'] });
  const V = view('a'), W = view('b');
  const ranks = (M, t) => [M.stats[t].allowed_rank.points, M.allowed_by_rank[t].C.points, M.teams[t].rank.points_against];
  eq([ranks(V, 'a'), ranks(W, 'b'), ranks(V, 'c')], [[1, 1, 1], [2, 2, 2], [3, 3, 3]], 'the exact averages part them; a true tie (c and d) shares a place');
  const recs = { 'player-games': { sport: 'nba', season: 2026, ...packRows(rows) }, games: { games: list }, players: { players: [] } };
  const T = await buildTeams({ load: async (k) => recs[k] || null, sport: 'nba', seasons: [2026] });
  const at = T.stats.indexOf('points'), placeOf = (t) => { const p = T.teams.find((x) => x.team === t).allowed_places; return [p.points, p.all[at], p.C[at]]; };
  eq(['a', 'b', 'c', 'd'].map(placeOf), [[1, 1, 1], [2, 2, 2], [3, 3, 3], [3, 3, 3]], 'Team stats sends the same places to the Card view');
}

// --- the next opponent, on the games the page shows ---------------------------------------
{
  const A = nbaModelLeague({ days: 40 }), B = nbaModelLeague({ days: 12, start: '2026-10-21', season: 2026, seed: 11 }), old = nbaModelLeague({ days: 40, start: '2024-10-21', season: 2024, seed: 5 });
  const league = { 2024: old, 2025: A, 2026: B }, last = B.games[B.games.length - 1];
  const list = B.games.map((g) => (g.local_date === last.local_date ? { ...g, status: 'scheduled', home_score: null, away_score: null } : g));
  const pack = (season, rows) => ({ sport: 'nba', season, ...packRows(rows) });
  const load = async (kind, o = {}) => (kind === 'players' ? { players: A.players.map(({ minutes, pts: _, reb, ...p }) => p) }
    : kind === 'games' && league[o.season] ? { games: o.season === 2026 ? list : league[o.season].games }
    : kind === 'player-games' && league[o.season] ? pack(o.season, league[o.season].rows.filter((r) => r.date < last.local_date)) : null);
  const pid = B.rows.find((r) => r.team === last.home_team && r.played).player_id;
  const log = await buildPlayerLog({ load, sport: 'nba', playerId: pid, seasons: [2025, 2026], history: [2024], nowMs: Date.parse(last.start_utc) - 3600e3, limit: CHART_LIMIT });
  const U = log.upcoming[0], met = log.games.filter((g) => g.played && g.opponent === U.opponent);
  ok(met.some((g) => g.season === 2024), 'the page shows a meeting from an older season');
  eq([U.vs.games, U.vs.values.points], [met.length, r1(avg(met.map((g) => g.stats.points)))], 'the header’s average covers the same games as Vs teams');
  const small = await buildPlayerLog({ load, sport: 'nba', playerId: pid, seasons: [2025, 2026], history: [2024], nowMs: Date.parse(last.start_utc) - 3600e3, limit: 10 });
  eq(small.upcoming[0].vs, U.vs, 'a shorter log does not change it');
  const G = await buildGame({ load, sport: 'nba', gameId: last.game_id, seasons: [2025, 2026] });
  ok(Object.values(G.teams).flatMap((t) => t.players).every((p) => !p.summaries.points.cup_left_out), 'no Cup final, nothing left out');
  const cup = list.filter((g) => g.status === 'final' && (g.home_team === last.home_team || g.away_team === last.home_team)).pop().game_id;
  const withCup = async (k, o) => { const r = await load(k, o); return k === 'player-games' && o.season === 2026 ? pack(2026, league[2026].rows.filter((x) => x.date < last.local_date).map((x) => (x.game_id === cup ? { ...x, season_type: 'CUP' } : x))) : r; };
  const C = await buildGame({ load: withCup, sport: 'nba', gameId: last.game_id, seasons: [2025, 2026] });
  const p = C.teams[last.home_team].players.find((x) => x.summaries.points.cup_left_out), q = G.teams[last.home_team].players.find((x) => x.player_id === p.player_id);
  eq([p.summaries.points.games, p.summaries.points.last10], [q.summaries.points.games - 1, q.summaries.points.last10], 'the game panel’s season leaves the Cup final out; the last ten keep it');
}
console.log(`Sports counts smoke passed (${n} checks).`);
