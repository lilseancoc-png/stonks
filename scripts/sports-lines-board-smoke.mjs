// Props board smoke (2026-12-13): the server's every-line board
// (lib/sports/lines-board.mjs and the `lines` op), its book-style stat order,
// and the page's search and sorts (Props board, Games team filter, Player
// stats search). The board rows are copied from the live NBA and NFL boards
// read on 2026-12-13 (sports_get_board), trimmed. No network.
import assert from 'node:assert/strict';
import { linesBoardView, statOrder, hitPair, BOOK_STAT_ORDER } from '../lib/sports/lines-board.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { SPORTS_STATS } from '../lib/sports/schema.mjs';
import { sportsFactory } from './render/sports-client.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };
const NOW = Date.parse('2026-12-13T17:12:41Z');

// --- stat order ---------------------------------------------------------------
for (const sport of Object.keys(SPORTS_STATS)) {
  const ids = SPORTS_STATS[sport].map((s) => s.id), order = statOrder(sport);
  eq([...order].sort(), [...ids].sort(), sport + ': the tab order covers every catalog stat once');
  ok((BOOK_STAT_ORDER[sport] || []).every((id) => ids.includes(id)), sport + ': the book order names only catalog stats');
}
eq(statOrder('nba').slice(0, 4), ['points', 'rebounds', 'assists', 'pra'], 'NBA tabs open Points, Rebounds, Assists, PRA');
eq(statOrder('nfl').slice(0, 4), ['passing_yards', 'rushing_yards', 'receiving_yards', 'receptions'], 'NFL tabs open with the yardage props');
eq(hitPair('7/10'), [7, 10]); eq(hitPair('0/0'), null); eq(hitPair('11/10'), null); eq(hitPair(null), null);

// --- live rows (trimmed) ------------------------------------------------------
const c = (o) => ({ league: undefined, ...o });
const NBA = {
  sources: { lines: 'ok', injuries: 'ok', books: 'ok' },
  games: [
    { game_id: '401910098', matchup: 'bos@bkn', start_utc: '2026-12-13T20:00:00.000Z', state: 'ready' },
    { game_id: '401910099', matchup: 'tor@okc', start_utc: '2026-12-13T20:30:00.000Z', state: 'ready' },
    { game_id: '401910102', matchup: 'lac@sa', start_utc: '2026-12-14T00:00:00.000Z', state: 'ready' },
    { game_id: '401910104', matchup: 'tor@cha', start_utc: '2026-12-15T00:00:00.000Z', state: 'limited', message: 'No current PrizePicks lines are posted for this game in the feed.' },
  ],
  candidates: [
    c({ game_id: '401910098', start_utc: '2026-12-13T20:00:00.000Z', player_id: '5107173', player_name: 'Danny Wolf', team: 'bkn', opponent: 'bos', stat: 'threes', side: 'over', threshold: 0.5, offer_type: 'goblin', model_chance: 0.858, book_chance: null, book_count: 10, hit_last5: '5/5', hit_last10: '10/10', hit_last20: '20/20', hit_last50: '43/50', rank_score: 87.66, avg_last10: 2.4 }),
    c({ game_id: '401910099', start_utc: '2026-12-13T20:30:00.000Z', player_id: '4395625', player_name: 'RJ Barrett', team: 'tor', opponent: 'okc', stat: 'pra', side: 'over', threshold: 17.5, offer_type: 'goblin', model_chance: 0.9439, book_chance: null, book_count: 8, hit_last5: '5/5', hit_last10: '10/10', hit_last20: '19/20', hit_last50: '48/50', rank_score: 83.68, avg_last10: 29.1 }),
    c({ game_id: '401910099', start_utc: '2026-12-13T20:30:00.000Z', player_id: '4395625', player_name: 'RJ Barrett', team: 'tor', opponent: 'okc', stat: 'points', side: 'over', threshold: 10.5, offer_type: 'goblin', model_chance: 0.93, book_count: 9, hit_last5: '5/5', hit_last10: '10/10', hit_last20: '19/20', rank_score: 83.3, avg_last10: 19.6 }),
    c({ game_id: '401910099', start_utc: '2026-12-13T20:30:00.000Z', player_id: '4395625', player_name: 'RJ Barrett', team: 'tor', opponent: 'okc', stat: 'points', side: 'over', threshold: 19.5, offer_type: 'standard', model_chance: 0.52, book_chance: 0.49, book_count: 9, hit_last5: '3/5', hit_last10: '6/10', hit_last20: '11/20', rank_score: 51, avg_last10: 19.6 }),
    c({ game_id: '401910099', start_utc: '2026-12-13T20:30:00.000Z', player_id: '4395625', player_name: 'RJ Barrett', team: 'tor', opponent: 'okc', stat: 'points', side: 'under', threshold: 19.5, offer_type: 'standard', model_chance: 0.48, book_chance: 0.51, book_count: 9, hit_last5: '2/5', hit_last10: '4/10', hit_last20: '9/20', rank_score: 47, avg_last10: 19.6 }),
    c({ game_id: '401910099', start_utc: '2026-12-13T20:30:00.000Z', player_id: '2991350', player_name: 'Alex Caruso', team: 'okc', opponent: 'tor', stat: 'points', side: 'over', threshold: 3.5, offer_type: 'goblin', model_chance: 0.8917, book_count: 9, hit_last5: '5/5', hit_last10: '10/10', hit_last20: '19/20', rank_score: 83.33, avg_last10: 9.8 }),
    c({ game_id: '401910102', start_utc: '2026-12-14T00:00:00.000Z', player_id: '3064560', player_name: 'Luke Kornet', team: 'sa', opponent: 'lac', stat: 'pra', side: 'under', threshold: 16.5, offer_type: 'standard', model_chance: 0.8982, book_chance: 0.50598, book_count: 6, hit_last5: '5/5', hit_last10: '9/10', hit_last20: '19/20', rank_score: 82.92, avg_last10: 9.1 }),
    c({ game_id: '401910102', start_utc: '2026-12-14T00:00:00.000Z', player_id: '5104157', player_name: 'Victor Wembanyama', team: 'sa', opponent: 'lac', stat: 'points', side: 'over', threshold: 24.5, offer_type: 'standard', model_chance: 0.55, book_chance: 0.5, book_count: 9, hit_last5: '3/5', hit_last10: '7/10', hit_last20: '12/20', rank_score: 60, avg_last10: 26.2, availability: { state: 'questionable', status: 'Questionable', detail: 'ankle' } }),
    c({ game_id: '401910102', start_utc: '2026-12-14T00:00:00.000Z', player_id: '5104157', player_name: 'Victor Wembanyama', team: 'sa', opponent: 'lac', stat: 'rebounds', side: 'over', threshold: 11.5, offer_type: 'demon', model_chance: 0.3, book_count: 0, hit_last5: '1/5', hit_last10: '3/10', rank_score: 30, avg_last10: 10.4, availability: { state: 'questionable', status: 'Questionable' } }),
    { game_id: '401910102', player_id: 'x', stat: 'points', side: 'sideways', threshold: 3 },
  ],
  stars_missing: [{ game_id: '401910098', player_id: '4251', name: 'Paul George', team: 'bos', reason: 'no_line', why: 'PrizePicks has no line for him in the feed (not posted yet, or pulled)' }],
};
const NFL = {
  sources: { lines: 'ok', injuries: 'ok', books: 'ok' },
  games: [
    { game_id: '2026_14_ten_det', matchup: 'ten@det', start_utc: '2026-12-13T18:00:00.000Z', state: 'ready' },
    { game_id: '2026_14_atl_cle', matchup: 'atl@cle', start_utc: '2026-12-13T18:00:00.000Z', state: 'ready' },
    { game_id: '2026_14_pit_jax', matchup: 'pit@jax', start_utc: '2026-12-15T01:15:00.000Z', state: 'ready' },
  ],
  candidates: [
    { game_id: '2026_14_ten_det', start_utc: '2026-12-13T18:00:00.000Z', player_id: '00-0039364', player_name: 'Sione Vaki', team: 'det', opponent: 'ten', stat: 'rush_rec_yards', side: 'under', threshold: 98.5, offer_type: 'standard', model_chance: 0.9573, book_count: 6, hit_last5: '5/5', hit_last10: '10/10', hit_last20: '20/20', rank_score: 92.48, avg_last10: 31.5 },
    { game_id: '2026_14_ten_det', start_utc: '2026-12-13T18:00:00.000Z', player_id: '00-0039364', player_name: 'Sione Vaki', team: 'det', opponent: 'ten', stat: 'carries', side: 'under', threshold: 15.5, offer_type: 'standard', model_chance: 0.9328, book_chance: 0.50441, book_count: 5, hit_last5: '5/5', hit_last10: '10/10', hit_last20: '20/20', rank_score: 90.62, avg_last10: 6.2 },
    { game_id: '2026_14_atl_cle', start_utc: '2026-12-13T18:00:00.000Z', player_id: '00-0040162', player_name: 'Dylan Sampson', team: 'cle', opponent: 'atl', stat: 'rushing_yards', side: 'under', threshold: 43.5, offer_type: 'standard', model_chance: 0.8954, book_count: 7, hit_last5: '5/5', hit_last10: '9/10', hit_last20: '19/20', rank_score: 85.49, avg_last10: 19.0 },
    { game_id: '2026_14_atl_cle', start_utc: '2026-12-13T18:00:00.000Z', player_id: '00-0040668', player_name: 'Shedeur Sanders', team: 'cle', opponent: 'atl', stat: 'pass_rush_yards', side: 'under', threshold: 217.5, offer_type: 'standard', model_chance: 0.8047, book_count: 1, hit_last5: '3/5', hit_last10: '7/10', hit_last20: '10/13', rank_score: 70.81, avg_last10: 176.4 },
    { game_id: '2026_14_pit_jax', start_utc: '2026-12-15T01:15:00.000Z', player_id: '00-0034771', player_name: 'Mason Rudolph', team: 'pit', opponent: 'jax', stat: 'passing_yards', side: 'over', threshold: 179.5, offer_type: 'standard', model_chance: 0.2, book_chance: 0.47, book_count: 5, hit_last5: '1/5', hit_last10: '1/10', hit_last20: '1/12', rank_score: 20, avg_last10: 70 },
  ],
  stars_missing: [],
};

// --- server board -------------------------------------------------------------
const nba = linesBoardView(NBA, { sport: 'nba', now: NOW });
eq(nba.state, 'ok', 'NBA board reads');
eq(nba.rows.length, 8, 'both sides of a line share one row; a malformed side is dropped');
const barrett = nba.rows.find((r) => r.p === '4395625' && r.s === 'points' && r.l === 19.5);
ok(barrett.over && barrett.under && barrett.over.h10[0] === 6 && barrett.under.h10[0] === 4, 'the merged row keeps each side’s hit counts');
eq(barrett.av[10], 19.6, 'the last-10 average rides along');
eq(nba.stats, ['points', 'rebounds', 'pra', 'threes'], 'stats present, in the book tab order');
eq(nba.games.find((g) => g.game_id === '401910099').lines, 4, 'each game counts its lines');
eq(nba.games.find((g) => g.game_id === '401910104').lines, 0, 'a game with no lines posted stays listed with zero');
eq(nba.team_names.bos, 'Boston Celtics', 'team names come along for the search');
ok(nba.rows.find((r) => r.n === 'Victor Wembanyama').q.status === 'Questionable', 'a questionable player’s line is tagged');
eq(nba.stars_missing[0].name, 'Paul George', 'regular players with no line are listed');
const nfl = linesBoardView(NFL, { sport: 'nfl', now: NOW });
eq(nfl.rows.length, 5, 'NFL board reads'); eq(nfl.stats, ['passing_yards', 'rushing_yards', 'pass_rush_yards', 'rush_rec_yards', 'carries'].sort((a, b) => statOrder('nfl').indexOf(a) - statOrder('nfl').indexOf(b)), 'NFL stats in book order');
eq(nfl.team_names.det, 'Detroit Lions');
eq(linesBoardView(null, { sport: 'nba', now: NOW }).state, 'unavailable', 'a failed read says so');
eq(linesBoardView({ sources: { lines: 'no_games' }, games: [], candidates: [] }, { sport: 'nfl', now: NOW, hours: 36 }).message, 'No games in the next 36 hours.');

// --- the `lines` op -----------------------------------------------------------
function fakeRes() {
  const r = { statusCode: 0, headers: {}, body: null };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (code) => { r.statusCode = code; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}
const owner = { sub: 'discord-1', tr: true, tp: true }, on = { PRIVATE_DATA_ENABLED: '1' };
const store = { backend: 'r2', rawGet: async () => null, rawPut: async () => {} };
async function call(query, session = owner) {
  const res = fakeRes();
  await handleSportsRequest({ method: 'GET', query, headers: {} }, res, { env: on, getSession: async () => session, store, now: () => NOW,
    loadPropSources: async () => ({ lines: { state: 'ok', lines: [] }, injuries: { state: 'ok', reports: [] }, reference: { state: 'ok' } }) });
  return res;
}
for (const hours of ['0', '73', '2.5', 'x']) eq((await call({ sports: 'lines', sport: 'nba', hours })).statusCode, 400, 'hours ' + hours + ' is refused');
eq((await call({ sports: 'lines', sport: 'golf' })).statusCode, 400, 'an unknown league is refused');
ok([401, 403].includes((await call({ sports: 'lines', sport: 'nba' }, null)).statusCode), 'the board is Owner-only');
{
  // Opening the tab never builds the slate (2026-12-24): no copy, ask for Refresh.
  const w = await call({ sports: 'lines', sport: 'nba' });
  eq([w.statusCode, w.body.state, w.body.rows.length], [200, 'needs_refresh', 0], 'with no saved copy a plain open asks for Refresh lines');
  ok(/press Refresh lines/.test(w.body.message), 'and says so');
  const r = await call({ sports: 'lines', sport: 'nba', refresh: '1' });
  eq(r.statusCode, 200, 'an empty store still answers');
  ok(Array.isArray(r.body.rows) && r.body.rows.length === 0 && ['ok', 'no_games', 'unavailable'].includes(r.body.state), 'with no rows and a state: ' + r.body.state);
  eq(r.headers['cache-control'], 'private, no-store', 'never cached');
}

// --- the page -----------------------------------------------------------------
const page = sportsFactory({ setTimeout() {}, clearTimeout() {} }, { addEventListener() {}, getElementById() { return null; } }, { statCatalog: Object.fromEntries(Object.entries(SPORTS_STATS).map(([k, v]) => [k, v.map((s) => ({ ...s }))])) });
const T = page.linesTest;
const rowsOf = (html) => [...html.matchAll(/data-sp-player="([^"]+)">([^<]+)<\/button>/g)].map((m) => m[2]);
{
  // Book layout on the Points tab: game by start time, then highest line first.
  const html = T.body('nba', nba, { stat: 'points', sort: 'book', side: 'over', q: '' });
  eq(rowsOf(html), ['RJ Barrett', 'RJ Barrett', 'Alex Caruso', 'Victor Wembanyama'], 'Points tab in book order: ' + rowsOf(html).join(', '));
  ok(/All \(8\)/.test(html) && /Pts \(4\)/.test(html) && /PRA \(2\)/.test(html), 'stat tabs carry their counts');
  ok(html.indexOf('Pts (4)') < html.indexOf('Reb (1)') && html.indexOf('Reb (1)') < html.indexOf('PRA (2)'), 'tabs follow the book order');
  ok(/Goblin/.test(html) && /sp-out[^>]*>Questionable/.test(html), 'Goblin lines and questionable players are marked');
  ok(/Regular players with no line yet \(1\)/.test(html), 'missing regulars are listed');
}
{
  // Performance: last-10 rate on the chosen side, then last 20, then margin.
  const perf = rowsOf(T.body('nba', nba, { stat: 'all', sort: 'perf', dir: 'desc', side: 'over', q: '' }));
  eq(perf.slice(0, 4), ['Danny Wolf', 'RJ Barrett', 'RJ Barrett', 'Alex Caruso'], 'performance ties at 10/10 break on the last 20, then the margin: ' + perf.join(', '));
  ok(perf.indexOf('Luke Kornet') === perf.length - 1, 'a line with no More history sorts last on the More side');
  const under = rowsOf(T.body('nba', nba, { stat: 'all', sort: 'perf', dir: 'desc', side: 'under', q: '' }));
  eq(under[0], 'Luke Kornet', 'the Less side ranks Less hit rates');
  const asc = rowsOf(T.body('nba', nba, { stat: 'all', sort: 'perf', dir: 'asc', side: 'over', q: '' }));
  eq(asc[0], 'Victor Wembanyama', 'ascending puts the worst first'); eq(asc[asc.length - 1], 'Luke Kornet', 'and still puts no history last');
  const books = rowsOf(T.body('nba', nba, { stat: 'all', sort: 'books', dir: 'desc', side: 'over', q: '' }));
  eq(books[0], 'Victor Wembanyama', 'books’ chance sort'); 
  const margin = T.sorted(nba.rows, { sort: 'margin', side: 'over' }).map((r) => r.n + ' ' + r.l);
  eq(margin[0], 'RJ Barrett 17.5', 'L10 average past the line: 29.1 vs 17.5 leads');
}
{
  // Search: player, team code, team name, stat short name, several words.
  const s = (q) => rowsOf(T.body('nba', nba, { stat: 'all', sort: 'book', q }));
  eq([...new Set(s('barrett'))], ['RJ Barrett'], 'by player');
  eq([...new Set(s('wembanyama'))], ['Victor Wembanyama'], 'by player again');
  eq([...new Set(s('celtics'))], ['Danny Wolf'], 'by team name (Boston plays Brooklyn)');
  eq(s('okc pra'), ['RJ Barrett'], 'words combine: a team and a stat');
  eq([...new Set(s('Barrétt'))], ['RJ Barrett'], 'accents are ignored');
  ok(/No lines match/.test(T.body('nba', nba, { stat: 'all', q: 'zzzz' })), 'a miss says so');
  const fallback = T.body('nba', nba, { stat: 'rebounds', q: 'kornet' });
  ok(/every stat is shown/.test(fallback) && rowsOf(fallback).includes('Luke Kornet'), 'a search with no hit on the open tab falls back to every stat');
  eq(rowsOf(T.body('nba', nba, { stat: 'all', q: '', offer: 'goblin' })).length, 4, 'line type filter');
  eq(rowsOf(T.body('nba', nba, { stat: 'all', q: '', offer: 'all', game: '401910102' })).length, 3, 'game filter');
  const n = T.body('nfl', nfl, { stat: 'all', sort: 'perf', side: 'under', q: 'lions', game: '', offer: 'all' });
  eq([...new Set(rowsOf(n))], ['Sione Vaki'], 'NFL search by team name');
}
{
  // Games view: a team code narrows the board; a name never hides games.
  const board = { games: [{ away_team: 'bos', home_team: 'bkn' }, { away_team: 'tor', home_team: 'okc' }] };
  eq(T.boardTeams('nba', board, 'BOS'), ['bos'], 'a team code filters');
  eq(T.boardTeams('nba', board, 'bos @ bkn'), ['bos', 'bkn'], 'a matchup filters');
  eq(T.boardTeams('nba', board, 'tor at okc'), ['tor', 'okc']);
  eq(T.boardTeams('nba', board, 'bo'), null, 'part of a code is a player search');
  eq(T.boardTeams('nba', board, 'jalen'), null, 'a name is a player search');
}
{
  // Player stats search keeps each player's rank in the full table.
  const data = { season: 2026, window: 'season', stats: ['points'], players: [
    { player_id: 'a', name: 'Luka Dončić', team: 'lal', position: 'G', group: 'G', games: 20, values: { points: 33 } },
    { player_id: 'b', name: 'Shai Gilgeous-Alexander', team: 'okc', position: 'G', group: 'G', games: 20, values: { points: 31 } },
    { player_id: 'c', name: 'Jalen Brunson', team: 'ny', position: 'G', group: 'G', games: 20, values: { points: 27 } },
  ] };
  const html = T.leaders('nba', data, { q: 'doncic', sort: 'points', dir: 'desc', min: 1, team: '', group: '', mode: 'table', set: 'main' });
  ok(/Luka Dončić/.test(html) && !/Brunson/.test(html), 'name search with accents ignored');
  const ny = T.leaders('nba', data, { q: 'ny', sort: 'points', dir: 'desc', min: 1 });
  ok(/<td class="sp-n sp-muted">3<\/td>/.test(ny) && /Brunson/.test(ny), 'a match keeps rank 3 from the full table');
  ok(/No players match/.test(T.leaders('nba', data, { q: 'zzz' })), 'a miss says so');
}

console.log(`Sports props board smoke passed (${checks} checks)`);
