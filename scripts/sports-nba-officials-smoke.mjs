// NBA referees log and test (lib/sports/nba-officials.mjs). No network.
import assert from 'node:assert/strict';
import { parseNbaComOfficials, nbaComGameOf, nbaComGameId, refreshNbaOfficials, refereeTest, OFFICIALS, OFFICIALS_VERSION } from '../lib/sports/nba-officials.mjs';
import { NBA_COM_URLS, nbaComTricode } from '../lib/sports/hoopr.mjs';
import { modelSummary } from '../lib/sports/models.mjs';
import { sportsKey } from '../lib/sports/store.mjs';

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

// Parsing.
const box = (date, away, home, officials, status = 3) => ({ game: { gameCode: date.replace(/-/g, '') + '/' + away + home, gameStatus: status,
  homeTeam: { teamTricode: home, players: [] }, awayTeam: { teamTricode: away, players: [] }, officials } });
const crew = (...ids) => ids.map((id) => ({ personId: id, name: 'Ref ' + id, firstName: 'Ref', familyName: String(id) }));
eq(parseNbaComOfficials(box('2025-12-01', 'BOS', 'LAL', crew(1, 2, 3))), [{ id: '1', name: 'Ref 1' }, { id: '2', name: 'Ref 2' }, { id: '3', name: 'Ref 3' }], 'three officials');
eq(parseNbaComOfficials(box('2025-12-01', 'BOS', 'LAL', crew(1))), null, 'one official is not a crew');
eq(parseNbaComOfficials({ game: {} }), null, 'no officials list');
eq(parseNbaComOfficials(box('2025-12-01', 'BOS', 'LAL', [{ personId: 'x', name: 'Bad' }, ...crew(4, 4, 5)])), [{ id: '4', name: 'Ref 4' }, { id: '5', name: 'Ref 5' }], 'bad id and duplicate dropped');
eq(nbaComGameOf(box('2025-12-01', 'BOS', 'LAL', [])), { date: '2025-12-01', home: 'LAL', away: 'BOS', status: 3 }, 'game of a box file');
eq(nbaComGameId(2024, 7), '0022400007', 'regular season id');

// Refresh: current season from the schedule, previous season by number.
const ours = [
  { game_id: 'g1', season: 2025, status: 'final', local_date: '2025-12-01', home_team: 'lal', away_team: 'bos', home_score: 100, away_score: 98 },
  { game_id: 'g2', season: 2025, status: 'final', local_date: '2025-12-02', home_team: 'ny', away_team: 'gs', home_score: 110, away_score: 101 },
  { game_id: 'p1', season: 2024, status: 'final', local_date: '2024-10-22', home_team: 'bos', away_team: 'ny', home_score: 132, away_score: 109 },
];
const schedule = { leagueSchedule: { gameDates: [{ games: [
  { gameId: '0022500001', gameStatus: 3, gameCode: '20251201/BOSLAL', homeTeam: { teamTricode: 'LAL', score: 100 }, awayTeam: { teamTricode: 'BOS', score: 98 } },
  { gameId: '0022500002', gameStatus: 3, gameCode: '20251202/' + nbaComTricode('gs') + nbaComTricode('ny'), homeTeam: { teamTricode: nbaComTricode('ny'), score: 110 }, awayTeam: { teamTricode: nbaComTricode('gs'), score: 101 } },
] }] } };
const files = new Map([
  [NBA_COM_URLS.schedule, JSON.stringify(schedule)],
  [NBA_COM_URLS.box('0022500001'), JSON.stringify(box('2025-12-01', 'BOS', 'LAL', crew(1, 2, 3)))],
  [NBA_COM_URLS.box('0022500002'), JSON.stringify(box('2025-12-02', nbaComTricode('gs'), nbaComTricode('ny'), []))],
  [NBA_COM_URLS.box(nbaComGameId(2024, 1)), JSON.stringify(box('2024-10-22', nbaComTricode('ny'), 'BOS', crew(7, 8, 9)))],
]);
const reads = [];
const fetchText = async (url) => { reads.push(url); return files.get(url) ?? null; };
const first = await refreshNbaOfficials(fetchText, { games: ours, stored: null, season: 2025, now: Date.parse('2025-12-03T12:00:00Z'), perRun: 6 });
eq(Object.keys(first.record.games).sort(), ['g1', 'p1'], 'logged the current game with a crew and the previous season game');
eq(first.record.games.g1.officials.map((o) => o.id), ['1', '2', '3'], 'crew kept');
eq(first.counts.no_officials, 1, 'box with no officials counted');
eq(first.record.tried[2024], 4, 'previous season tried through game 4');
ok(reads.filter((u) => u === NBA_COM_URLS.schedule).length === 1, 'schedule read once');
eq(first.record.version, OFFICIALS_VERSION, 'version');
// A second run skips logged games and keeps going on the previous season.
reads.length = 0;
const second = await refreshNbaOfficials(async (u) => { reads.push(u); return files.get(u) ?? null; }, { games: ours, stored: first.record, season: 2025, perRun: 3 });
ok(!reads.includes(NBA_COM_URLS.box('0022500001')), 'logged game not read again');
ok(reads.includes(NBA_COM_URLS.box('0022500002')), 'game with no officials read again (may fill later)');
eq(second.record.tried[2024], 6, 'previous season moves on');
// A previous season with no files at all stops.
const empty = await refreshNbaOfficials(async (u) => (u === NBA_COM_URLS.schedule ? JSON.stringify({ leagueSchedule: { gameDates: [] } }) : null), { games: ours, stored: null, season: 2025, perRun: 12 });
eq(empty.record.tried[2024], 'unavailable', 'no previous-season files: marked unavailable');
const after = await refreshNbaOfficials(async (u) => { if (/boxscore/.test(u)) throw new Error('should not read'); return JSON.stringify({ leagueSchedule: { gameDates: [] } }); }, { games: ours, stored: empty.record, season: 2025 });
eq(after.counts.read, 0, 'unavailable season not tried again');
ok(after.record.backfill.done, 'backfill done');
// A bad stored record starts over; a schedule miss still backfills.
const noSched = await refreshNbaOfficials(async (u) => (u === NBA_COM_URLS.schedule ? null : files.get(u) ?? null), { games: ours, stored: { version: 'old' }, season: 2025, perRun: 2 });
eq(noSched.counts.schedule, 'unavailable', 'schedule miss counted');
eq(Object.keys(noSched.record.games), ['p1'], 'previous season still read');

// The test: a crew whose earlier games ran hot calls hotter games.
function league(seed, effect) {
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const teams = Array.from({ length: 30 }, (_, i) => 't' + i);
  const refs = Array.from({ length: 60 }, (_, i) => ({ id: String(100 + i), lean: (rnd() - 0.5) * 2 }));
  const games = [], rows = [], log = {};
  let day = Date.parse('2024-10-20T00:00:00Z');
  for (let k = 0; k < 1400; k++) {
    if (k % 7 === 0) day += 86400000;
    const date = new Date(day).toISOString().slice(0, 10);
    const id = 'x' + k, home = teams[Math.floor(rnd() * 30)], away = teams[(teams.indexOf(home) + 1 + Math.floor(rnd() * 29)) % 30];
    const c = [0, 1, 2].map(() => refs[Math.floor(rnd() * refs.length)]);
    const lean = c.reduce((a, r) => a + r.lean, 0) / 3;
    const fta = Math.max(10, Math.round(44 + effect * 6 * lean + (rnd() - 0.5) * 12));
    games.push({ game_id: id, season: 2024, status: 'final', local_date: date, home_team: home, away_team: away, home_score: 110, away_score: 105 });
    for (let p = 0; p < 20; p++) rows.push({ game_id: id, played: true, stats: { free_throws_attempted: p < 19 ? Math.floor(fta / 20) : fta - 19 * Math.floor(fta / 20) } });
    log[id] = { date, season: 2024, officials: c.map((r) => ({ id: r.id, name: 'R' })) };
  }
  return { games, rows, record: { version: OFFICIALS_VERSION, games: log, tried: {} } };
}
const hot = refereeTest(league(7, 1));
eq(hot.state, 'tested', 'enough games');
ok(hot.fta.pass && hot.fta.t > OFFICIALS.passT, 'a real crew lean passes on free throws');
ok(hot.fta.halves.every((h) => h.t > OFFICIALS.halfT), 'both halves');
ok(!hot.points.pass, 'flat points do not pass');
ok(hot.pass, 'test passes');
const flat = refereeTest(league(11, 0));
ok(!flat.fta.pass && !flat.pass, 'no lean: no pass');
const few = refereeTest({ games: ours, rows: [], record: first.record });
eq(few.state, 'too_few_games', 'few games');
eq(few.pass, false, 'few games never pass');

// Model check carries it; the store key exists.
const summary = modelSummary({ model_version: 'x', evaluation: {}, referee_check: hot });
eq(summary.referee_check.pass, true, 'model check shows the test');
eq(Object.keys(summary.referee_check).sort(), ['fta', 'games_logged', 'note', 'pass', 'points', 'rule', 'scored', 'state'], 'counts only');
eq(sportsKey('officials', { sport: 'nba' }), '_stonks/sports/v1/nba/officials.json', 'store key');
ok(!('referee_check' in modelSummary({ model_version: 'x', evaluation: {} })), 'no test, no block');

console.log(`sports-nba-officials-smoke: ${n} checks passed`);
