// MLB and soccer in the Owner Sports section (2026-12-01): the MLB Stats API
// and ESPN soccer adapters through the shared league ingest, the routes'
// league filter, 90-minute settlement and the sportsbook game lines.
// Offline: hand-made fixtures shaped like the real responses, fake store.
//   node scripts/sports-mlb-soccer-smoke.mjs
import assert from 'node:assert/strict';
import { MLB_SOURCE, normalizeMlbGames, normalizeMlbPlayerGames, runsCheck } from '../lib/sports/mlb-statsapi.mjs';
import { ESPN_SOCCER_URLS, SOCCER_SOURCE, normalizeSoccerGames, normalizeSoccerSummary, fillPositions, minutesOf, positionOf, soccerTeamByName } from '../lib/sports/espn-soccer.mjs';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { teamLegResult } from '../lib/sports/bets.mjs';
import { archivedGameLine } from '../lib/sports/line-archive.mjs';
import { normalizeGameLines, proplineKeys } from '../lib/sports/prop-sources.mjs';
import { REFERENCE_BOOKS } from '../lib/sports/nba-market.mjs';
import { seasonFor } from '../lib/sports/time.mjs';
import { SCHED, PEOPLE, mlbFiles, BOARDS, SUMMARIES, socFiles, sub } from './fixtures/sports-mlb-soccer.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };
const NOW = Date.parse('2026-12-01T15:00:00Z');

function memStore() {
  const objects = new Map();
  return { objects, backend: 'mem', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
}
const fetcher = (files) => async (url) => (files.has(url) ? files.get(url) : null);
async function route(st, query) {
  const res = { statusCode: 0, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, end(b) { if (b) this.body = JSON.parse(b); return this; } };
  await handleSportsRequest({ method: 'GET', headers: {}, query }, res, { env: { PRIVATE_DATA_ENABLED: '1' }, getSession: async () => ({ sub: 'o', tr: true, tp: true }), store: st, now: () => NOW });
  return res;
}

// ---- seasons ---------------------------------------------------------------------
eq([seasonFor('mlb', '2026-03-26'), seasonFor('mlb', '2026-11-01')], [2026, 2026], 'an MLB season is one calendar year');
eq([seasonFor('soccer', '2026-06-30'), seasonFor('soccer', '2026-07-01')], [2025, 2026], 'a soccer season runs July to June');

// ---- MLB ---------------------------------------------------------------------------

const g26 = normalizeMlbGames(SCHED[2026], 2026).games;
eq(g26.map((g) => [g.game_id, g.season_type, g.status]), [['777001', 'REG', 'final'], ['777003', 'REG', 'postponed'], ['777002', 'POST', 'final']], 'spring training left out, World Series is POST, postponed kept as postponed');
eq(g26[0].home_team + '|' + g26[0].away_team + '|' + g26[0].home_score + '-' + g26[0].away_score, 'tor|lad|4-5', 'teams by MLB id, scores only when final');
const byId = new Map(g26.map((g) => [g.game_id, g]));
const pg = normalizeMlbPlayerGames(PEOPLE[2026], byId);
eq(pg.rejected, [], 'every MLB row is valid');
const two = pg.rows.find((r) => r.player_id === '660271' && r.game_id === '777001');
ok(two.stats.home_runs === 1 && two.stats.plate_appearances === 5 && two.stats.pitcher_strikeouts === 8 && two.stats.pitching_outs === 18, 'a two-way player keeps his batting and pitching line in one row');
ok(two.stats.quality_starts === 1 && two.stats.pitcher_wins === 1 && two.starter === true, 'six innings, two earned runs: a quality start and the win');
const tor = pg.rows.find((r) => r.player_id === '554430' && r.game_id === '777001');
ok(tor.stats.quality_starts === 0 && tor.stats.plate_appearances === null && tor.stats.hits_allowed === 7, 'five innings is no quality start; a pitcher-only row has no plate appearances');
const relief = pg.rows.find((r) => r.player_id === '554430' && r.game_id === '777002');
ok(relief.stats.quality_starts === 0 && relief.starter !== true, 'a relief outing is not a start');
ok(!pg.rows.some((r) => r.game_id === '777777'), 'a log game missing from the schedule is skipped');
ok(pg.people.find((p) => p.player_id === '554430').pitcher === true && pg.people.find((p) => p.player_id === '660271').team === 'lad', 'pitchers are marked; team from the newest game');
eq(runsCheck(g26, pg.rows).mismatched, 0, "hitters' runs add up to each final");
eq(runsCheck(g26, pg.rows.filter((r) => r.player_id !== '665489')).mismatched, 2, 'a lost hitter line shows as a runs mismatch');

const mlbStore = memStore();
const mlbRun = await ingestLeague({ adapter: MLB_SOURCE, store: mlbStore, fetchText: fetcher(mlbFiles), now: NOW });
ok(mlbRun.ok !== false, 'MLB ingest runs');
const mlbStatus = (await route(mlbStore, { sports: 'status', sport: 'mlb' })).body;
ok(mlbStatus && JSON.stringify(mlbStatus).includes('MLB Stats API'), 'MLB status names its source');
const mlbGameView = await route(mlbStore, { sports: 'game', sport: 'mlb', id: '777001' });
eq(mlbGameView.statusCode, 200, 'MLB game through the route');
const ohtani = await route(mlbStore, { sports: 'player', sport: 'mlb', id: '660271' });
eq(ohtani.statusCode, 200, 'MLB player through the route');
const mlbPlayers = (await route(mlbStore, { sports: 'players', sport: 'mlb', q: 'ohtani' })).body;
eq(mlbPlayers.players?.[0]?.player_id, '660271', 'MLB player search');
const mlbLeaders = await route(mlbStore, { sports: 'leaders', sport: 'mlb' });
eq(mlbLeaders.statusCode, 200, 'MLB leaders through the route');
const mlbTeams = (await route(mlbStore, { sports: 'teams', sport: 'mlb' })).body;
ok(mlbTeams.teams.some((t) => t.team === 'lad'), 'MLB team table');

// ---- soccer ------------------------------------------------------------------------

const registry = {};
const epl = normalizeSoccerGames(BOARDS.get(ESPN_SOCCER_URLS.scoreboard('eng.1', 2026)), 'eng.1', registry, [2025, 2026]).games;
eq(epl.map((g) => [g.game_id, g.season, g.status]), [['700100', 2025, 'final'], ['700200', 2026, 'final'], ['700300', 2026, 'scheduled']], 'March is last season, November this one');
eq([epl[0].home_team, epl[0].away_team, epl[0].season_type, epl[0].league], ['ars', 'che', 'REG', 'eng.1'], 'team codes from ESPN abbreviations; a league match is REG');
const ucl = normalizeSoccerGames(BOARDS.get(ESPN_SOCCER_URLS.scoreboard('uefa.champions', 2026)), 'uefa.champions', registry, [2026]).games[0];
ok(ucl.extra_time === true && ucl.season_type === 'CUP' && !ucl.penalties, 'a match decided after extra time is marked; Champions League is CUP');
eq(soccerTeamByName(registry, 'Arsenal FC'), 'ars', 'a book club name matches the registry');
eq(soccerTeamByName(registry, 'Bayern'), 'bay', 'a short book name matches through the alias list');
eq(soccerTeamByName({ mun: { code: 'mun', name: 'Bayern Munich', league: 'ger.1' } }, 'FC Bayern München'), 'mun', 'an alias also matches once club words are dropped');
eq([positionOf('Goalkeeper'), positionOf('Center Left Defender'), positionOf('Attacking Midfielder'), positionOf('Right Winger'), positionOf('Substitute')], ['G', 'D', 'M', 'F', null], 'positions from ESPN names');

const sum = normalizeSoccerSummary(SUMMARIES.get('700200'), epl[1]);
const rowOf = (id) => sum.rows.find((r) => r.player_id === id);
eq([rowOf('1001').minutes, rowOf('1002').minutes, rowOf('1003').minutes, rowOf('1005').minutes], [90, 70, 20, 50], 'minutes from the line-up, substitutions and a red card');
ok(rowOf('1003').sub_for === 'F' && rowOf('1003').position === null && rowOf('1003').stats.assists === 1, 'a substitute carries the position of the player he replaced');
ok(rowOf('1004').played === false && rowOf('1004').dnp_reason === 'unused substitute' && rowOf('1004').stats.shots === null, 'an unused substitute is a did-not-play row');
ok(rowOf('1001').stats.saves === 3 && rowOf('1002').stats.saves === null, 'saves only for keepers');
ok(rowOf('2002').sub_for === 'G' && rowOf('2002').stats.saves === 2 && rowOf('2002').stats.goals_conceded === 1, 'a substitute keeper keeps his saves');
const filled = fillPositions([...normalizeSoccerSummary(SUMMARIES.get('700100'), epl[0]).rows, ...sum.rows]);
eq(filled.find((r) => r.player_id === '1003' && r.game_id === '700200').position, 'M', 'a substitute takes the position he last started in');
eq(filled.find((r) => r.player_id === '2002').position, 'G', 'else the position of the player he replaced');
const et = normalizeSoccerSummary(SUMMARIES.get('700400'), ucl);
eq(et.rows[0].minutes, 120, 'a full match after extra time is 120 minutes');
eq([minutesOf({ starter: false, subbedIn: true, plays: [{ substitution: true, clock: { displayValue: "90'+3'" } }] }, 90), minutesOf({ starter: false, subbedIn: true, plays: [sub('90+3')] }, 90)], [1, 1], 'a stoppage-time substitute plays at least a minute');

const socStore = memStore();
await ingestLeague({ adapter: SOCCER_SOURCE, store: socStore, fetchText: fetcher(socFiles), now: NOW });
const socLeaders = (await route(socStore, { sports: 'leaders', sport: 'soccer' })).body;
const uclLeaders = (await route(socStore, { sports: 'leaders', sport: 'soccer', league: 'uefa.champions' })).body;
const ids = (b) => JSON.stringify(b).match(/"player_id":"(\d+)"/g)?.map((x) => x.slice(13, -1)) || [];
ok(ids(socLeaders).includes('1002') && ids(socLeaders).includes('3001'), 'soccer leaders cover every competition');
ok(ids(uclLeaders).includes('3001') && !ids(uclLeaders).includes('1002'), 'the competition filter keeps one competition');
const eplTable = (await route(socStore, { sports: 'teams', sport: 'soccer', league: 'eng.1' })).body;
ok(eplTable.league === 'eng.1' && eplTable.teams.every((t) => ['ars', 'che'].includes(t.team)), 'a league table holds that league only');
const ars = eplTable.teams.find((t) => t.team === 'ars');
ok(ars && ars.wins === 1 && ars.losses === 0, 'the table counts this season only');
eq((await route(socStore, { sports: 'game', sport: 'soccer', id: '700400' })).statusCode, 200, 'soccer game through the route');
eq((await route(socStore, { sports: 'player', sport: 'soccer', id: '1003' })).statusCode, 200, 'soccer player through the route');
eq((await route(socStore, { sports: 'teams', sport: 'soccer', league: 'nope' })).body.league, undefined, 'an unknown competition is ignored');

// ---- 90-minute settlement ----------------------------------------------------------
const etGame = { sport: 'soccer', game_id: 'x', home_team: 'rma', away_team: 'bay', home_score: 3, away_score: 2, extra_time: true };
eq(teamLegResult({ kind: 'team', market: 'moneyline', team: 'rma' }, etGame), 'loss', 'a win in extra time loses the 90-minute moneyline');
eq(teamLegResult({ kind: 'team', market: 'moneyline', team: 'draw' }, etGame), 'win', 'extra time means a draw after 90 minutes');
eq(teamLegResult({ kind: 'team', market: 'total', line: 2.5, side: 'over' }, etGame), null, 'a total cannot be read from an extra-time score');
eq(teamLegResult({ kind: 'team', market: 'spread', team: 'bay', line: 0.5 }, etGame), 'win', 'margin bets settle on a level score');
const ft = { ...etGame, extra_time: undefined, home_score: 1, away_score: 1 };
eq([teamLegResult({ kind: 'team', market: 'moneyline', team: 'rma' }, ft), teamLegResult({ kind: 'team', market: 'total', line: 1.5, side: 'over' }, ft)], ['loss', 'win'], 'a 1-1 draw loses both moneylines; totals settle as usual');
eq(teamLegResult({ kind: 'team', market: 'moneyline', team: 'draw' }, { ...ft, sport: 'nba' }), null, 'no draw bet outside soccer');
eq(teamLegResult({ kind: 'team', market: 'moneyline', team: 'lad' }, { sport: 'mlb', home_team: 'tor', away_team: 'lad', home_score: 4, away_score: 5 }), 'win', 'MLB moneyline');

// ---- sportsbook game lines -----------------------------------------------------------
const at = new Date(NOW - 600000).toISOString(), soon = new Date(NOW + 86400000).toISOString();
const book = (markets) => ({ key: REFERENCE_BOOKS.soccer[0], last_update: at, markets });
const [soc] = normalizeGameLines([{ id: 'e1', sport_key: 'soccer_epl', commence_time: soon, home_team: 'Arsenal', away_team: 'Chelsea', bookmakers: [book([
  { key: 'h2h', outcomes: [{ name: 'Arsenal', price: -110 }, { name: 'Chelsea', price: 300 }, { name: 'Draw', price: 260 }] },
  { key: 'totals', outcomes: [{ name: 'Over', point: 2.5, price: -120 }, { name: 'Under', point: 2.5, price: 100 }] },
])] }], 'soccer', NOW, REFERENCE_BOOKS.soccer);
ok(soc && soc.league === 'eng.1' && soc.margin_from === 'moneyline' && soc.home_margin > 0 && soc.total === 2.5, 'soccer: league from the book key, goal difference from the three-way price');
ok(Math.abs(soc.book.home_win + soc.book.draw + soc.book.away_win - 1) < 0.001 && soc.book.draw > 0.2, 'the draw is priced and the three chances add to one');
const [mlb] = normalizeGameLines([{ id: 'e2', sport_key: 'baseball_mlb', commence_time: soon, home_team: 'Toronto Blue Jays', away_team: 'Los Angeles Dodgers', bookmakers: [book([
  { key: 'h2h', outcomes: [{ name: 'Toronto Blue Jays', price: 120 }, { name: 'Los Angeles Dodgers', price: -140 }] },
  { key: 'spreads', outcomes: [{ name: 'Toronto Blue Jays', point: 1.5, price: -150 }, { name: 'Los Angeles Dodgers', point: -1.5, price: 130 }] },
])] }], 'mlb', NOW, REFERENCE_BOOKS.mlb);
ok(mlb && mlb.margin_from === 'moneyline' && mlb.run_line === -1.5 && mlb.home_margin < 0 && mlb.home_margin > -1.5, 'MLB: margin from the moneyline, the run line kept apart');
const arch = archivedGameLine({ sport: 'soccer', games: { g1: [2.5, 0.3, at, 0.45, 0.27] } }, 'g1');
eq(arch.book, { home_win: 0.45, draw: 0.27, away_win: 0.28 }, 'the archived three-way price comes back with the draw');
eq(archivedGameLine({ sport: 'mlb', games: { g2: [8.5, -0.4, at, 0.46] } }, 'g2').margin_from, 'moneyline', 'an archived MLB margin is marked as the moneyline');

// 2026-12-08: a window with only Champions League games (no line-feed key)
// is "nothing to read", not a feed outage; a covered league still reads.
eq(proplineKeys('soccer', ['uefa.champions']), [], 'UCL alone has no line-feed key');
eq(proplineKeys('soccer', ['esp.1', 'uefa.champions']), ['soccer_la_liga'], 'a covered league still reads');
{
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8');
  ok(/none on the line feed[^\n]*continue;/.test(src), 'the hourly scan skips a window with no line-feed league');
}

console.log(`sports-mlb-soccer-smoke: ${checks} checks passed`);
await import('./sports-context-smoke.mjs');
await import('./sports-mlb-statcast-smoke.mjs');
await import('./sports-soccer-market-check-smoke.mjs');
