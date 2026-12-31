// Who is on which team, who is off it, and which games a player missed
// (lib/sports/rosters.mjs, 2026-12-29), and the two soccer name repairs of the
// same day. Made-up players on real team codes. No network.
import assert from 'node:assert/strict';
import { sportsFactory } from './render/sports-client.mjs';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { NBA_SOURCE, NBA_TEAMS } from '../lib/sports/hoopr.mjs';
import { ESPN_SOCCER_URLS, SOCCER_SOURCE, normalizeSoccerGames } from '../lib/sports/espn-soccer.mjs';
import { packRows, unpackRows } from '../lib/sports/rows.mjs';
import { buildGame, buildLeaders, buildPlayerLog, foldName, searchPlayers } from '../lib/sports/read.mjs';
import { absentFrom, boxedGames, currentTeam, espnNbaRosterUrl, finalsByTeam, missedGames, nflRosterAbsence, parseEspnRoster, readMlbTeams, readNbaRosters, rosterTeam, withRosterTeams } from '../lib/sports/rosters.mjs';
import { teamAbsence } from '../lib/sports/props.mjs';

let n = 0;
const ok = (v, m) => { assert.ok(v, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const off = { SPORTS_ROSTERS: '0' };
const switchedOff = async (run) => { const was = process.env.SPORTS_ROSTERS; process.env.SPORTS_ROSTERS = '0'; try { return await run(); } finally { if (was === undefined) delete process.env.SPORTS_ROSTERS; else process.env.SPORTS_ROSTERS = was; } };
const text = (html) => html.replace(/<[^>]+>/g, '').trim();
const host = { localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout, location: { href: 'http://x/', search: '', pathname: '/', hash: '' }, matchMedia: () => ({ matches: false }) };
const doc = { addEventListener() {}, getElementById: () => null, documentElement: { contains: () => false }, body: {}, activeElement: null };
const page = sportsFactory(host, doc, { owner: () => true, go() {}, hover: () => '', statCatalog: {}, soccerLeagues: [] }).pageTest;

// --- names ------------------------------------------------------------------------
eq(['Martin Ødegaard', 'Rasmus Højlund', 'Mitchell Weiß', 'Kristian Hlynsson Þór', 'Ramil Şeydayev Əliyev', 'Łukasz Fabiański', 'Kylian Mbappé'].map(foldName),
  ['martin odegaard', 'rasmus hojlund', 'mitchell weiss', 'kristian hlynsson thor', 'ramil seydayev eliyev', 'lukasz fabianski', 'kylian mbappe'], 'letters with no plain twin read as people type them');
eq(page.tokens('Ødegaard Weiß Mbappé'), ['odegaard', 'weiss', 'mbappe'], 'the page folds a typed name the same way');
{
  const load = async () => ({ players: [{ player_id: '1', name: 'Martin Ødegaard', team: 'ars' }, { player_id: '2', name: "De'Aaron Fox", team: 'sa' }, { player_id: '3', name: 'C.J. Stroud', team: 'hou' }, { player_id: '4', name: 'Tyler O’Neill', team: 'bal' }, { player_id: '5', name: 'Cody Jones', team: 'kc' }] });
  const find = async (query) => (await searchPlayers({ load, sport: 'soccer', query })).players.map((p) => p.player_id);
  eq([await find('odegaard'), await find('Ødegaard'), await find('deaaron'), await find("de'aaron fox"), await find('cj stroud'), await find('c.j. stroud'), await find('oneill'), await find('fox')],
    [['1'], ['1'], ['2'], ['2'], ['3'], ['3'], ['4'], ['2']], 'plain, accented and joined spellings all find him');
}

// --- the MLS All-Star games ---------------------------------------------------------
{
  const club = (id, abbreviation, displayName, homeAway, score) => ({ homeAway, score: String(score), team: { id, abbreviation, displayName } });
  const ev = (id, date, slug, home, away) => ({ id, date, season: { slug }, competitions: [{ status: { type: { name: 'STATUS_FULL_TIME', state: 'post', completed: true } }, competitors: [home, away] }], status: { type: { name: 'STATUS_FULL_TIME', state: 'post', completed: true } } });
  const board = { events: [
    ev('1', '2025-07-20T23:30Z', 'regular-season', club('9723', 'POR', 'Portland Timbers', 'home', 1), club('9726', 'SEA', 'Seattle Sounders FC', 'away', 0)),
    ev('2', '2025-07-24T01:30Z', 'regular-season', club('9817', 'MLS', 'MLS All-Stars', 'home', 3), club('20279', 'LMX', 'Liga MX All-Stars', 'away', 1)),
    ev('3', '2025-07-26T23:30Z', 'all-star-game', club('9723', 'POR', 'Portland Timbers', 'home', 1), club('9726', 'SEA', 'Seattle Sounders FC', 'away', 0)),
  ] };
  const registry = {}, out = normalizeSoccerGames(board, 'usa.1', registry, [2025]);
  eq([out.games.map((g) => g.game_id), out.leftOut, out.rejected], [['1'], ['2', '3'], []], 'the All-Star game is left out, by its sides or its label');
  eq(Object.keys(registry).length, 2, 'and makes no clubs up');
}
// A finished season that still holds one is read again; then it is left alone.
{
  const objects = new Map(), store = { backend: 'mem', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
  const team = (home) => ({ sport: 'nba', season_type: 'REG', status: 'final', home_team: home, away_team: 'bos', home_score: 100, away_score: 90, time_tbd: false });
  const g = (id, season, day) => ({ ...team('sa'), game_id: id, season, game_date: day, local_date: day, start_utc: day + 'T23:00:00Z', week: null });
  const row = (x, pid) => ({ sport: 'nba', player_id: pid, game_id: x.game_id, season: x.season, season_type: 'REG', week: null, date: x.local_date, team: 'sa', opponent: 'bos', home: true, played: true, position: 'G', minutes: 30, starter: true, stats: { points: 10 } });
  let games = { 2024: [g('a1', 2024, '2024-12-01')], 2025: [g('b1', 2025, '2025-12-01'), g('b2', 2025, '2025-12-03')], 2026: [g('c1', 2026, '2026-12-01')] }, leftOut = [], read = [];
  const adapter = { ...NBA_SOURCE, version: 99, seasonsFor: undefined, modelHistory: 0, archiveSeasons: 0, crossCheck: undefined, extras: undefined,
    async games(f, seasons, notes, ctx) { ctx.leftOut = new Set(leftOut); return new Map(seasons.map((s) => [s, games[s] || []])); },
    async rows(f, season, list) { read.push(season); return { rows: list.map((x) => row(x, '7')), rejected: [], people: new Map([['7', { sport: 'nba', player_id: '7', name: 'A Guard', position: 'G', team: 'sa', last_season: season, provider_ids: { espn: '7' } }]]) }; } };
  const go = async () => { read = []; await ingestLeague({ adapter, store, fetchText: async () => null, now: Date.parse('2026-12-10T15:00:00Z') }); return [...new Set(read)].sort(); };
  const first = await go(), second = await go();
  ok(first.includes(2025) && !second.includes(2025), 'a finished season is read once');
  leftOut = ['b2']; games = { ...games, 2025: games[2025].slice(0, 1) };
  const third = await go(), kept = JSON.parse(objects.get([...objects.keys()].find((k) => k.endsWith('nba/player-games/2025.json'))));
  ok(third.includes(2025) && unpackRows(kept).every((r) => r.game_id !== 'b2'), 'it is read again when it holds a game now left out, and that game goes');
  ok(!(await go()).includes(2025), 'then never again');
}

// --- reading the rosters --------------------------------------------------------------
const rosterFile = (code, ids) => JSON.stringify({ team: { abbreviation: code.toUpperCase() }, athletes: ids.map((id) => ({ id: String(id) })) });
const squad = (i) => Array.from({ length: 15 }, (_, k) => 1000 + i * 20 + k);
const files = new Map(NBA_TEAMS.map((c, i) => [espnNbaRosterUrl(c), rosterFile(c, squad(i))]));
{
  eq(NBA_TEAMS.length, 30);
  const all = await readNbaRosters(async (u) => files.get(u), NBA_TEAMS);
  eq([all.read, all.complete, all.by.size, all.unclear.size, all.by.get('1000')], [30, true, 450, 0, NBA_TEAMS[0]], 'thirty rosters, one request each');
  const two = new Map(files); two.set(espnNbaRosterUrl(NBA_TEAMS[1]), rosterFile(NBA_TEAMS[1], [1000, ...squad(1)]));
  const trade = await readNbaRosters(async (u) => two.get(u), NBA_TEAMS);
  ok(trade.unclear.has('1000') && !trade.by.has('1000'), 'named on two teams: neither is believed');
  const one = await readNbaRosters(async (u) => (u === espnNbaRosterUrl(NBA_TEAMS[4]) ? null : files.get(u)), NBA_TEAMS);
  eq([one.read, one.complete], [29, false], 'one missing: not complete');
  let asked = 0;
  const down = await readNbaRosters(async () => { asked++; throw new Error('HTTP 503'); }, NBA_TEAMS);
  ok(down.read === 0 && !down.complete && asked <= 9, 'a source that is down is left after three misses: ' + asked + ' requests');
  const slow = await readNbaRosters(() => new Promise(() => {}), NBA_TEAMS, 30);
  eq([slow.read, slow.complete], [0, false], 'a source that never answers does not hold the job up');
  eq([parseEspnRoster(JSON.parse(rosterFile('bos', squad(1))), 'atl'), parseEspnRoster(JSON.parse(rosterFile('atl', [1, 2, 3])), 'atl'), parseEspnRoster({}, 'atl')], [null, null, null], 'another team, a stub or an empty file is not a roster');
}
{
  const people = [{ id: 1, currentTeam: { id: 119 } }, { id: 2, currentTeam: { id: 5000, parentOrgId: 119 } }, { id: 3, currentTeam: { id: 6000 } }, { id: 4 }];
  const teamOf = (id) => (id === 119 ? 'lad' : undefined);
  const R = await readMlbTeams(async () => JSON.stringify({ people }), ['1', '2', '3', '4'], { url: (ids) => ids.join(), teamOf });
  eq([[...R.by], R.complete], [[['1', 'lad'], ['2', 'lad'], ['3', null]], true], 'a farm club counts for its big-league club; a club outside MLB is none; no answer is no answer');
  eq((await readMlbTeams(async () => null, ['1'], { url: String, teamOf })).by.size, 0, 'MLB down: nothing read');
}

// --- a player's team -------------------------------------------------------------------
const played = (id, date, team) => ({ player_id: id, date, team });
{
  const P = (id, more = {}) => ({ player_id: id, name: 'P' + id, team: 'sa', ...more });
  const rowsBySeason = new Map([[2026, [played('1', '2026-12-20', 'sa'), played('2', '2026-12-20', 'sa'), played('3', '2026-12-20', 'sa'), played('4', '2026-12-20', 'sa')]]]);
  const { players, counts } = withRosterTeams([P('1'), P('2'), P('3'), P('4')], (p) => ({ 1: 'sa', 2: 'dal', 3: null })[p.player_id], { stored: new Map(), rowsBySeason, date: '2026-12-21' });
  eq(players.map((p) => [p.team, p.roster_team, p.roster_date]), [['sa', 'sa', '2026-12-21'], ['dal', 'dal', '2026-12-21'], ['sa', null, '2026-12-21'], ['sa', undefined, undefined]], 'same team, traded, waived, not read');
  eq(counts, { listed: 2, moved: 1, no_team: 1, kept: 0 });
  const [, traded, waived] = players, rows = [played('x', '2026-12-20', 'sa')];
  eq([currentTeam(traded, rows, 'nba'), currentTeam(waived, rows, 'nba'), rosterTeam(waived, '2026-12-20')], ['dal', 'sa', null], 'a trade moves him; a waiver never drops his name from the lines');
  eq(currentTeam(traded, [played('x', '2026-12-21', 'sa')], 'nba'), 'sa', 'a game on the roster day or later wins over the roster');
  eq([currentTeam(traded, rows, 'mlb'), currentTeam({ ...traded, team: 'sa' }, rows, 'soccer')], ['dal', 'dal']);
  await switchedOff(() => eq(currentTeam(traded, rows, 'nba'), 'sa', 'switched off: his last game decides'));
  // The next day the source is down.
  const stored = new Map(players.map((p) => [p.player_id, p])), again = withRosterTeams([P('1'), P('2'), P('3'), P('4')], () => undefined, { stored, rowsBySeason, date: '2026-12-22' });
  eq([again.players.map((p) => [p.team, p.roster_team, p.roster_date]), again.counts.kept, again.counts.no_team], [players.map((p) => [p.team, p.roster_team, p.roster_date]), 3, 0], 'not read: the last good roster stays, with its own date, and nobody new is on no team');
  const since = new Map([[2026, [played('2', '2026-12-23', 'dal'), played('3', '2026-12-23', 'sa')]]]);
  eq(withRosterTeams([P('2', { team: 'dal' }), P('3')], () => undefined, { stored, rowsBySeason: since, date: '2026-12-24' }).players, [P('2', { team: 'dal' }), P('3')], 'an old roster is dropped once he has played');
}

// --- NBA missed games --------------------------------------------------------------------
// San Antonio plays every other day; guard 1 misses games 3 and 4, guard 2 is
// out from game 6 on, guard 3 comes over from Dallas for game 7.
const day = (i) => '2026-12-' + String(i).padStart(2, '0');
const game = (i, home = 'sa', away = 'bos', more = {}) => ({ sport: 'nba', game_id: 'g' + i + home, season: 2026, season_type: 'REG', status: 'final', game_date: day(i * 2), local_date: day(i * 2), start_utc: day(i * 2) + 'T23:00:00Z', time_tbd: false, home_team: home, away_team: away, home_score: 110, away_score: 100, week: null, ...more });
const saGames = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => game(i)), dalGames = [1, 2, 3, 4, 5].map((i) => game(i, 'dal', 'hou'));
const next = game(10, 'sa', 'dal', { status: 'scheduled', home_score: null, away_score: null });
const games = [...saGames, ...dalGames, next];
const line = (g, pid, team, points = 20) => ({ sport: 'nba', player_id: pid, game_id: g.game_id, season: 2026, season_type: 'REG', week: null, date: g.local_date, team, opponent: 'bos', home: true, played: true, position: 'G', minutes: 34, starter: true, dnp_reason: null, stats: { points, rebounds: 5, assists: 5 } });
const rows = [
  ...saGames.slice(0, 7).filter((g, i) => ![2, 3].includes(i)).map((g) => line(g, '1', 'sa')),
  ...saGames.slice(0, 5).map((g) => line(g, '2', 'sa')),
  ...dalGames.map((g) => line(g, '3', 'dal')), line(saGames[6], '3', 'sa'),
  ...saGames.slice(0, 7).map((g, i) => line(g, '4', 'sa', [2, 3].includes(i) ? 30 : 10)),
];
const on = (id, name, team, more = {}) => ({ sport: 'nba', player_id: id, name, position: 'G', team, last_season: 2026, provider_ids: { espn: id }, roster_team: team, roster_date: '2026-12-17', ...more });
const players = [on('1', 'One Guard', 'sa'), on('2', 'Two Guard', 'sa'), on('3', 'Three Guard', 'sa'), on('4', 'Four Guard', 'sa')];
const finals = finalsByTeam(games), boxed = boxedGames(rows), of = (id) => rows.filter((r) => r.player_id === id);
const missed = (id, now) => missedGames(of(id), { finals, boxed, now }).map((m) => m.game.game_id);
eq([missed('1', 'sa'), missed('2', 'sa'), missed('2', undefined), missed('2', null), missed('3', 'sa')], [['g3sa', 'g4sa'], ['g6sa', 'g7sa'], [], [], []],
  'between two games, and after the last one only while the roster has him there; game 8 has no box score yet; a trade is no missed game');
eq([...absentFrom(players[0], of('1'), 'sa', { finals, rows })], ['g3sa', 'g4sa']);
eq([...absentFrom(players[0], of('1').concat({ ...line(saGames[7], '1', 'sa'), played: false }), 'sa', { finals, rows, env: off })], ['g8sa'], 'switched off: the box scores’ own lines only');
{
  const load = async (kind) => (kind === 'games' ? { games } : kind === 'player-games' ? { sport: 'nba', season: 2026, ...packRows(rows) } : kind === 'players' ? { players } : null);
  const now = Date.parse('2026-12-18T15:00:00Z'), log = (id, more = {}) => buildPlayerLog({ load, sport: 'nba', playerId: id, seasons: [2026], nowMs: now, ...more });
  const full = await log('1', { includeChartLines: true, limit: 100 }), plain = await log('1');
  eq(full.games.filter((g) => !g.played).map((g) => [g.game_id, g.opponent]), [['g4sa', 'bos'], ['g3sa', 'bos']], 'the page’s log shows the games he missed');
  eq([plain.games.length, plain.games_missed], [5, { season: 2026, games: 2, since_last_game: 0 }], 'elsewhere the log is as stored, with the count beside it');
  eq([full.summaries, full.forecast], [plain.summaries, plain.forecast], 'averages and the forecast do not read them');
  const hurt = await log('2');
  eq([hurt.games_missed.since_last_game, hurt.next_game?.game_id], [2, next.game_id], 'out since his last game');
  await switchedOff(async () => { const x = await log('1', { includeChartLines: true, limit: 100 }); eq([x.games.length, x.games_missed], [5, undefined], 'switched off: as before'); });
  const lead = await buildLeaders({ load, sport: 'nba', seasons: [2026] });
  eq(lead.players.map((p) => [p.player_id, p.games, p.missed]).sort(), [['1', 5, 2], ['2', 5, 2], ['3', 6, 0], ['4', 7, 0]], 'the season table counts them');

  // Two Guard is traded to Dallas and Four Guard is waived: neither has played since.
  const moved = players.map((p) => (p.player_id === '2' ? { ...p, team: 'dal', roster_team: 'dal' } : p.player_id === '4' ? { ...p, roster_team: null } : p));
  const load2 = async (kind) => (kind === 'players' ? { players: moved } : load(kind));
  const at = (l) => buildGame({ load: l, sport: 'nba', gameId: next.game_id, seasons: [2026], nowMs: now });
  const list = (v, t) => v.teams[t].players.map((p) => p.player_id).sort();
  const before = await at(load), after = await at(load2);
  ok(list(before, 'sa').includes('4') && !list(after, 'sa').includes('4') && !list(after, 'sa').includes('2'), 'a waived or traded player leaves his old team’s list');
  eq([list(after, 'dal').includes('2'), after.teams.dal.players.find((p) => p.player_id === '2')?.new_team], [true, true], 'and joins the new team’s before his first game');
  const p4 = await buildPlayerLog({ load: load2, sport: 'nba', playerId: '4', seasons: [2026], nowMs: now }), p2 = await buildPlayerLog({ load: load2, sport: 'nba', playerId: '2', seasons: [2026], nowMs: now });
  eq([p4.player.on_roster, p4.player.team, p4.next_game], [false, 'sa', null], 'waived: on no roster, no next game, his last team kept');
  eq([p2.player.team, p2.player.on_roster, p2.next_game?.game_id], ['dal', undefined, next.game_id], 'traded: the new team and its next game');
}

// --- NFL: off the active roster -------------------------------------------------------------
{
  const P = (status, team = 'phi') => ({ player_id: 'rb1', name: 'Lead Back', position: 'RB', team, status, provider_ids: { espn: '9' } });
  eq(['ACT', 'DEV', 'INA', '', 'RES', 'PUP', 'SUS', 'CUT'].map((s) => nflRosterAbsence(P(s), 'phi', {})?.status ?? null), [null, null, null, null, 'Injured Reserve', 'PUP', 'Suspended', 'Out'], 'only a player who cannot play counts');
  eq([nflRosterAbsence(P('ACT', 'dal'), 'phi', {})?.status, nflRosterAbsence(P('RES'), 'phi', off), nflRosterAbsence(null, 'phi', {})], ['Out', null, null], 'gone to another team: out for the old one; switched off: never');
  const weeks = [1, 2, 3, 4, 5].map((w) => '2026-11-' + String(w * 5).padStart(2, '0'));
  const run = (pid, carries, d, i) => ({ sport: 'nfl', player_id: pid, game_id: 'n' + i, season: 2026, week: i + 1, date: d, team: 'phi', opponent: 'dal', home: true, played: true, position: 'RB', stats: { carries, targets: 2, rushing_yards: carries * 4, receptions: 1, passing_attempts: 0 } });
  const rowsN = weeks.flatMap((d, i) => [run('rb1', 18, d, i), run('rb2', 6, d, i)]);
  const absence = (status, reports) => teamAbsence({ sport: 'nfl', team: 'phi', date: '2026-12-01', reports, players: [P(status), { ...P('ACT'), player_id: 'rb2', name: 'Second Back', provider_ids: { espn: '10' } }], rows: rowsN });
  const ir = absence('RES', []), said = absence('RES', [{ name: 'Lead Back', espn_id: '9', team: 'phi', status: 'Injured Reserve', detail: '' }]);
  eq([ir.players.map((p) => [p.name, p.status, p.from_roster]), ir.redistributed], [[['Lead Back', 'Injured Reserve', true]], said.redistributed], 'on injured reserve and on no report: his carries go to the same teammates as when ESPN lists him');
  ok(ir.redistributed.rb2.carries > 0, 'the second back gets some of them');
  eq([absence('ACT', []).players, absence('RES', [{ name: 'Lead Back', espn_id: '9', team: 'phi', status: 'Questionable', detail: '' }]).players], [[], []], 'an active player is not out, and a report wins over the roster file');
  const gone = (reports) => teamAbsence({ sport: 'nfl', team: 'phi', date: '2026-12-01', reports, players: [P('ACT', 'dal'), { ...P('ACT'), player_id: 'rb2', name: 'Second Back', provider_ids: { espn: '10' } }], rows: rowsN }).players.map((p) => p.status);
  eq([gone([]), gone([{ name: 'Lead Back', espn_id: '9', team: 'dal', status: 'Active', detail: '' }]), gone([{ name: 'Lead Back', espn_id: '9', team: 'phi', status: 'Active', detail: '' }])], [['Out'], ['Out'], []], 'traded away: out for the old team, also when the new team lists him as active; still on the old team’s report: that report wins');
  await switchedOff(() => eq(absence('RES', []).players, [], 'switched off: only the report counts'));
}

// --- the word beside the name -----------------------------------------------------------------
{
  const word = (availability, player = {}) => text(page.listedHtml({ availability, player }));
  const ir = { code: 'RES', label: 'injured reserve' };
  eq([word({ state: 'ok', status: 'Out' }), word({ state: 'ok', status: 'Questionable' }), word({ state: 'ok', status: 'not listed' }), word({ state: 'ok', status: 'Active' }), word(null)], ['Out', 'Questionable', '', '', ''], 'a listing shows; "Active" is no warning');
  eq([word({ state: 'ok', status: 'not listed', roster_status: ir }), word({ state: 'stale', status: null, roster_status: ir }), word({ state: 'ok', status: 'Out', roster_status: ir }), word({ state: 'ok', status: 'not listed', roster_status: { code: 'ACT', label: 'active roster' } })],
    ['Injured reserve', 'Injured reserve', 'Out', ''], 'injured reserve shows even when the report leaves him out');
  eq([word(null, { on_roster: false }), word({ state: 'ok', status: 'not listed' }, { on_roster: false })], ['Not on a roster now', 'Not on a roster now'], 'on no team');
}

// --- the public job log --------------------------------------------------------------
{
  const { integrityLine } = await import('../lib/sports/ingest.mjs');
  eq(integrityLine({ rosters: { source: 'ESPN', read: 30, of: 30, unclear: 2, listed: 410, moved: 12, no_team: 80, kept: 1 } }), 'rosters from ESPN: read 30 of 30, 410 listed, 12 moved, 80 on no team, 1 kept from before, 2 unclear', 'the log counts the NBA rosters');
  eq(integrityLine({ rosters: { source: 'MLB', players_read: 900, of: 1200, listed: 700, moved: 5, no_team: 200, kept: 300 } }), 'rosters from MLB: read 900 of 1200, 700 listed, 5 moved, 200 on no team, 300 kept from before', 'and the MLB clubs');
}

console.log(`sports-rosters-smoke: ${n} checks passed`);
