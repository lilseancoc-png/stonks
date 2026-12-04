// MLB and soccer game context (2026-12-01, owner ask: "everything similar to
// our NBA and NFL"): the probable starters, posted lineups and weather the
// MLB schedule carries, park factors, the soccer posted lineup and rest, the
// live reads the MCP makes before a game, the model inputs they become, and
// the per-pick "why". Offline: hand-made rows shaped like the real feeds.
//   node scripts/sports-context-smoke.mjs   (also run by sports-mlb-soccer-smoke)
import assert from 'node:assert/strict';
import {
  ALLOWED_FOR, starterSums, leagueStarterRates, oppStarterZ, parkFactors, parkKey, parseWeather, weatherZ,
  battingOrderZ, battingSpot, opposingStarter, mlbGameContext, soccerLineups, soccerRole, liveGameContext,
  withLiveContext, mlbInputs, LIVE_URLS, handOf, rhpShare, platoonZ, PLATOON_MIN_STARTS, gameRatesById, umpireSums,
  leagueUmpRates, umpireZ, UMPIRE_STATS,
} from '../lib/sports/game-context.mjs';
import { normalizeMlbGames, normalizeMlbPlayerGames } from '../lib/sports/mlb-statsapi.mjs';
import { GAME_FACTORS, LINEUP_SPORTS, factorInputs, SPORTS_MODEL_VERSION } from '../lib/sports/models.mjs';
import { pickWhy } from '../lib/sports/pick-why.mjs';
import { MLB_SOURCE } from '../lib/sports/mlb-statsapi.mjs';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { recordLoader } from '../lib/sports/http.mjs';
import { evaluateEntry } from '../lib/sports/journal.mjs';
import { mlbFiles } from './fixtures/sports-mlb-soccer.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// ---- the model's game inputs per league -----------------------------------------
eq(SPORTS_MODEL_VERSION, 'sports-model-11', 'model version bumped for the new inputs');
eq([...GAME_FACTORS.mlb], ['game_lines', 'opp_starter', 'park', 'weather', 'batting_order', 'platoon', 'umpire'], 'MLB reads the starter, park, weather, batting order, platoon and plate umpire');
eq([...GAME_FACTORS.soccer], ['game_lines', 'return', 'lineup', 'rest'], 'soccer reads the posted lineup and rest');
eq([...LINEUP_SPORTS], ['nba', 'soccer'], 'a starting / bench lineup input in the NBA and soccer');

// ---- the hydrated MLB schedule ----------------------------------------------------
const hydrated = {
  gamePk: 888001, gameType: 'R', gameDate: '2026-09-10T23:05:00Z', officialDate: '2026-09-10',
  status: { abstractGameState: 'Preview', codedGameState: 'S', detailedState: 'Scheduled' },
  teams: {
    home: { team: { id: 141 }, probablePitcher: { id: 554430, fullName: 'Toronto Starter' } },
    away: { team: { id: 119 }, probablePitcher: { id: 660271, fullName: 'Shohei Ohtani' } },
  },
  venue: { name: 'Rogers Centre' },
  lineups: {
    homePlayers: Array.from({ length: 9 }, (_, i) => ({ id: 600000 + i })),
    awayPlayers: [{ id: 660271 }, ...Array.from({ length: 8 }, (_, i) => ({ id: 610000 + i }))],
  },
  weather: { condition: 'Clear', temp: '84', wind: '12 mph, Out To CF' },
};
const ctx = mlbGameContext(hydrated);
eq(ctx.probables, { home: { id: '554430', name: 'Toronto Starter' }, away: { id: '660271', name: 'Shohei Ohtani' } }, 'probable starters by side');
eq([ctx.lineups.home.length, ctx.lineups.away[0]], [9, '660271'], 'posted batting orders, in order');
eq(ctx.weather, { condition: 'Clear', temp_f: 84, wind_mph: 12, wind: 'out', dome: false }, 'weather read from the text');
eq(mlbGameContext({ teams: { home: {}, away: {} } }), {}, 'nothing posted: no context fields');
eq(mlbGameContext({ lineups: { homePlayers: [{ id: 1 }, { id: 2 }] } }), {}, 'a partial lineup is not a lineup');
const g = normalizeMlbGames({ dates: [{ games: [hydrated] }] }, 2026).games[0];
eq([g.status, g.venue, g.probables.away.id, g.weather.wind], ['scheduled', 'Rogers Centre', '660271', 'out'], 'the ingest keeps the context on the game record');

// ---- weather, batting order, starters ---------------------------------------------
eq(parseWeather({ condition: 'Roof Closed', temp: '72', wind: '0 mph, None' }).dome, true, 'roof closed reads as a dome');
eq(weatherZ(parseWeather({ condition: 'Dome', temp: '72', wind: '0 mph, None' })), [0, 0], 'a dome has no weather effect');
eq(parseWeather({ condition: 'Cloudy', temp: '55', wind: '9 mph, In From LF' }).wind, 'in', 'wind blowing in');
eq(parseWeather({ condition: 'Sunny', temp: '90', wind: '7 mph, L To R' }).wind, 'cross', 'cross wind');
eq(weatherZ(parseWeather({ condition: 'Clear', temp: '90', wind: '10 mph, Out To CF' })), [1, 1], 'hot and blowing out: both inputs up');
eq(weatherZ(parseWeather({ condition: 'Clear', temp: '50', wind: '10 mph, In From CF' })), [-1, -1], 'cold and blowing in: both down');
eq(parseWeather({ condition: 'Clear', wind: '5 mph' }), null, 'no temperature outdoors: no read');
eq([battingOrderZ(1), battingOrderZ(5), battingOrderZ(9), battingOrderZ(0)], [[-1], [0], [1], null], 'the spot as a centered input');
const gameRec = { home_team: 'tor', away_team: 'lad', ...ctx };
eq([battingSpot(gameRec, 'lad', '660271'), battingSpot(gameRec, 'lad', '999'), battingSpot({ home_team: 'tor', away_team: 'lad' }, 'lad', '660271')], [1, 0, null], 'leading off; not in the posted order (0); none posted (null)');
eq([opposingStarter(gameRec, 'lad'), opposingStarter(gameRec, 'tor'), opposingStarter(gameRec, 'nyy')], ['554430', '660271', null], 'the other team’s probable starter');

const start = (date, bf, hits, hr, bb, k, id = 'p1') => ({ player_id: id, date, game_id: date, played: true, starter: true, stats: { batters_faced: bf, hits_allowed: hits, home_runs_allowed: hr, walks_allowed: bb, pitcher_strikeouts: k } });
const rows = [start('2026-08-01', 25, 9, 2, 3, 3), start('2026-08-07', 24, 8, 2, 2, 4), start('2026-08-13', 26, 9, 1, 3, 2), { ...start('2026-08-15', 4, 1, 0, 0, 1), starter: false }];
const sums = starterSums(rows, '2026-09-10');
eq([sums.starts, sums.bf], [3, 75], 'his last starts only (a relief outing is not a start)');
eq(starterSums(rows, '2026-08-08').starts, 2, 'only starts before the game date');
eq(starterSums(rows.slice(0, 1)), null, 'one start is too few');
const many = Array.from({ length: 30 }, (_, i) => start('2026-07-' + String(i + 1).padStart(2, '0'), 25, 5, 1, 2, 6, 'lg' + i));
const league = leagueStarterRates(many);
eq([league.hits_allowed, league.pitcher_strikeouts], [0.2, 0.24], 'league rates per batter faced');
eq(leagueStarterRates(many.slice(0, 5)), null, 'too few batters faced league-wide: no rate');
const zHits = oppStarterZ('hits', sums, league)[0];
ok(zHits > 0.15 && zHits < 0.6, 'a hittable starter raises hits, shrunk toward the league: ' + zHits);
ok(oppStarterZ('batter_strikeouts', sums, league)[0] < 0, 'and he strikes out fewer than the league');
eq(oppStarterZ('pitcher_strikeouts', sums, league), null, 'pitcher stats have no opposing-starter input');
eq(Object.keys(ALLOWED_FOR).sort(), ['batter_strikeouts', 'hits', 'hits_runs_rbis', 'home_runs', 'rbis', 'runs', 'total_bases', 'walks'], 'the hitter stats the starter read covers');

// ---- park factors --------------------------------------------------------------------
const games = [];
for (let i = 0; i < 24; i++) {
  const d = '2026-05-' + String(i + 1).padStart(2, '0');
  games.push({ game_id: 'c' + i, status: 'final', local_date: d, venue: 'Coors Field', home_team: 'col', away_team: i % 2 ? 'lad' : 'sd', home_score: 7, away_score: 6 });
  games.push({ game_id: 'r' + i, status: 'final', local_date: d, venue: 'Petco Park', home_team: 'sd', away_team: 'col', home_score: 3, away_score: 3 });
  games.push({ game_id: 'l' + i, status: 'final', local_date: d, venue: 'Dodger Stadium', home_team: 'lad', away_team: i % 2 ? 'col' : 'sd', home_score: 4, away_score: 4 });
}
const pf = parkFactors(games);
const coors = pf.now.get('Coors Field|col'), petco = pf.now.get('Petco Park|sd');
ok(coors > 1.1 && petco < 1, 'Coors plays high, Petco low: ' + coors + ' / ' + petco);
ok(!pf.byGame.has('c0') && pf.byGame.has('c23'), 'each game reads only the games before it');
eq(parkKey({ venue: 'Coors Field', home_team: 'col' }), 'Coors Field|col');

// ---- one hitter's MLB inputs and the factor inputs ---------------------------------------
const next = { game_id: '888001', local_date: '2026-09-10', home_team: 'col', away_team: 'lad', venue: 'Coors Field', status: 'scheduled',
  probables: { home: { id: 'p1', name: 'Col Starter' } }, lineups: { away: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9'] }, weather: { temp_f: 88, wind_mph: 10, wind: 'out', dome: false } };
const mi = mlbInputs({ game: next, team: 'lad', playerId: 'h2', games, pitcherRows: rows });
eq([mi.opp_starter_id, mi.opp_starter_name, mi.opp_starter.starts, mi.batting_spot, mi.park], ['p1', 'Col Starter', 3, 2, coors], 'starter, spot and park for this hitter');
eq(mlbInputs({ game: next, team: 'col', playerId: 'x', games, pitcherRows: rows }).opp_starter, null, 'no probable posted for the other side: no starter read');
const scale = { league_per_bf: league };
ok(factorInputs('opp_starter', 'mlb', { stat: 'hits', mlb: mi }, scale)[0] > 0, 'the starter input for hits');
eq(factorInputs('park', 'mlb', { stat: 'hits', mlb: mi }, {}), [Math.round((coors - 1) * 1000) / 1000], 'the park input');
eq(factorInputs('weather', 'mlb', { stat: 'hits', mlb: mi }, {}), [0.9, 1], 'the weather input');
eq(factorInputs('batting_order', 'mlb', { stat: 'hits', mlb: mi }, {}), [-0.75], 'the batting-order input');
eq(factorInputs('park', 'nba', { mlb: mi }, {}), null, 'MLB inputs stay in MLB');
eq(factorInputs('rest', 'soccer', { restDays: 3 }, {}), [1, 0], 'soccer: a short turnaround');
eq(factorInputs('rest', 'soccer', { restDays: 14 }, {}), [0, 1], 'soccer: an international break');
eq(factorInputs('rest', 'soccer', { restDays: 7 }, {}), [0, 0], 'soccer: a normal week');
const startHist = Array.from({ length: 10 }, (_, i) => ({ played: true, starter: i < 8, date: '2026-0' + (i < 9 ? i + 1 : 9) + '-01' }));
eq(factorInputs('lineup', 'soccer', { starting: false, history: startHist }, {}), [0.8], 'soccer: benched after starting 8 of 10');
eq(factorInputs('lineup', 'mlb', { starting: false, history: startHist }, {}), null, 'no starting input in MLB (the batting order covers it)');

// ---- soccer posted lineups ----------------------------------------------------------------
const roster = (side, base) => ({ homeAway: side, roster: Array.from({ length: 18 }, (_, i) => ({ starter: i < 11, athlete: { id: String(base + i) } })) });
const summary = { rosters: [roster('home', 1000), roster('away', 2000)] };
const lu = soccerLineups(summary);
eq([lu.home.starters.length, lu.home.subs.length, lu.away.starters[0]], [11, 7, '2000'], 'eleven starters and the bench per side');
eq(soccerLineups({ rosters: [roster('home', 1000)] }), null, 'one side only: not posted');
eq(soccerLineups({ rosters: [{ ...roster('home', 1000), roster: roster('home', 1000).roster.map((p) => ({ ...p, starter: false })) }, roster('away', 2000)] }), null, 'no starters yet: not posted');
const sg = { home_team: 'ars', away_team: 'che' };
eq([soccerRole(lu, 'ars', sg, 1000), soccerRole(lu, 'ars', sg, 1015), soccerRole(lu, 'ars', sg, 9999), soccerRole(null, 'ars', sg, 1000)], [true, false, 'out', null], 'starting, bench, not in the squad, unknown');

// ---- live reads --------------------------------------------------------------------------------
const NOW = Date.parse('2026-06-01T20:00:00Z');
const calls = [];
const fakeFetch = (map) => async (url) => { calls.push(url); const body = map(url); return body == null ? { ok: false, status: 503, text: async () => '' } : { ok: true, status: 200, text: async () => JSON.stringify(body) }; };
const sched = [{ game_id: '888001', status: 'scheduled', start_utc: '2026-06-01T23:05:00Z', local_date: '2026-06-01' }, { game_id: '888002', status: 'final', start_utc: '2026-05-30T23:05:00Z', local_date: '2026-05-30' }];
const liveM = await liveGameContext({ sport: 'mlb', games: sched, now: NOW, fetchImpl: fakeFetch(() => ({ dates: [{ games: [{ ...hydrated, gamePk: 888001 }, { ...hydrated, gamePk: 999999 }] }] })) });
eq([liveM.state, Object.keys(liveM.games), calls.length], ['ok', ['888001'], 1], 'one MLB request; only the asked game is kept');
ok(calls[0] === LIVE_URLS.mlb('2026-06-01', '2026-06-01') && /hydrate=probablePitcher,lineups,weather/.test(calls[0]), 'the schedule with probables, lineups and weather');
const merged = withLiveContext({ game_id: '888001', venue: 'Rogers Centre', weather: null }, liveM);
eq([merged.probables.home.id, merged.weather.temp_f, merged.venue], ['554430', 84, 'Rogers Centre'], 'live context laid over the stored game');
eq(withLiveContext({ game_id: 'other' }, liveM), { game_id: 'other' }, 'other games unchanged');
const down = await liveGameContext({ sport: 'mlb', games: sched, now: NOW, fetchImpl: fakeFetch(() => null) });
eq([down.state, down.http_status, down.games], ['unavailable', 503, {}], 'a failed read says unavailable; stored context still stands');
eq((await liveGameContext({ sport: 'mlb', games: [sched[1]], now: NOW, fetchImpl: fakeFetch(() => ({})) })).state, 'skipped', 'no upcoming game: no request');
eq((await liveGameContext({ sport: 'nba', games: sched, now: NOW, fetchImpl: fakeFetch(() => ({})) })).state, 'skipped', 'other leagues: no request');
calls.length = 0;
const matches = [
  { game_id: '700300', league: 'eng.1', status: 'scheduled', start_utc: '2026-06-01T21:00:00Z' },
  { game_id: '700301', league: 'eng.1', status: 'scheduled', start_utc: '2026-06-03T21:00:00Z' },
];
const liveS = await liveGameContext({ sport: 'soccer', games: matches, now: NOW, fetchImpl: fakeFetch((u) => (u.includes('700300') ? summary : null)) });
eq([liveS.state, calls.length, liveS.games['700300'].lineups.home.starters.length, liveS.games['700301']], ['ok', 1, 11, undefined], 'only the match within three hours is read');
ok(calls[0] === LIVE_URLS.soccer('eng.1', '700300'), 'the ESPN match summary');
eq((await liveGameContext({ sport: 'soccer', games: [matches[1]], now: NOW, fetchImpl: fakeFetch(() => summary) })).state, 'not_yet', 'lineups come about an hour before kickoff: too early');

// ---- why a pick is good or bad ------------------------------------------------------------------
const hitter = {
  sport: 'mlb', kind: 'player', player_name: 'H Two', team: 'lad', opponent: 'col', matchup: 'lad@col', stat: 'hits', side: 'over', threshold: 0.5,
  model: { status: 'ok', mean: 1.3, low: 0, high: 3, probability: 0.68, quality: 'tested', regular_role: true, expected_opportunity: 4.6, unit: 'plate appearances', opponent_factor: 1.08, location_factor: 1.01,
    mlb_context: { opp_starter: { z: [0.3], factor: 1.06, applied: true, name: 'Col Starter', starts: 3 }, park: { z: [0.2], factor: 1, applied: false, park_factor: 1.2, venue: 'Coors Field' }, weather: { z: [0.9, 1], factor: 1, applied: false, temp_f: 88, wind_mph: 10, wind: 'out' } } },
  history: { last10: { games: 10, hits: 7, pushes: 0 } },
  mlb_inputs: mi,
};
const W = pickWhy(hitter, { needs: 0.577 });
eq(W.lean, 'good', 'a 68% pick against 57.7% needed with the inputs behind it: good');
const f = (factor) => W.reasons.find((r) => r.factor === factor);
eq([f('forecast').effect, f('recent_form').effect, f('opponent').effect, f('opposing_starter').effect, f('park').effect, f('batting_order').effect], ['helps', 'helps', 'helps', 'helps', 'helps', 'helps'], 'each input says which way it pushes the over');
ok(f('opposing_starter').in_forecast === true && f('park').in_forecast === false, 'and whether the forecast already counts it');
ok(/Coors Field/.test(f('park').read) && /blowing out/.test(f('weather').read) && /Bats 2nd/.test(f('batting_order').read), 'plain words: ' + W.summary);
const under = pickWhy({ ...hitter, side: 'under', model: { ...hitter.model, probability: 0.32 } }, { needs: 0.577 });
eq([under.lean, under.reasons.find((r) => r.factor === 'batting_order').effect], ['bad', 'hurts'], 'the same inputs hurt the under');
const benched = pickWhy({ ...hitter, mlb_inputs: { ...mi, batting_spot: 0 } }, { needs: 0.577 });
eq(benched.lean, 'avoid', 'not in the posted order: avoid');
const pitcher = pickWhy({ ...hitter, stat: 'pitcher_strikeouts', threshold: 5.5, model: { ...hitter.model, mlb_context: { park: hitter.model.mlb_context.park } }, mlb_inputs: { ...mi, batting_spot: null } }, {});
ok(!pitcher.reasons.some((r) => r.factor === 'opposing_starter') && pitcher.reasons.find((r) => r.factor === 'park').effect === 'neutral', 'a pitcher pick has no opposing-starter line, and the park run level stays neutral for strikeouts');
const soccerOut = pickWhy({ sport: 'soccer', kind: 'player', player_name: 'S', team: 'ars', stat: 'shots', side: 'over', threshold: 1.5, posted_lineup: 'not_in_squad', model: { ...hitter.model, mlb_context: undefined } }, { availability: { state: 'unavailable', none: true } });
eq(soccerOut.lean, 'avoid', 'soccer: not in the posted squad is a red flag');
ok(soccerOut.reasons.some((r) => r.factor === 'availability' && /No free injury report/.test(r.read)), 'and it says there is no free soccer injury report');
eq(pickWhy({ sport: 'nba', kind: 'player', stat: 'points', side: 'over', threshold: 20.5, model: { status: 'not_calculated', reason: 'games' } }).lean, 'unknown', 'no chance: unknown');

// ---- an MLB pick through the Pick Builder's check, with live context --------------------
{
  const objects = new Map();
  const st = { backend: 'mem', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
  await ingestLeague({ adapter: MLB_SOURCE, store: st, fetchText: async (u) => (mlbFiles.has(u) ? mlbFiles.get(u) : null), now: Date.parse('2026-12-01T15:00:00Z') });
  // Game 777002: Ohtani's Dodgers at home to Toronto; the live read names
  // Toronto's starter, posts the Dodgers' order with Ohtani 2nd, and a dome.
  const live = { mlb: { state: 'ok', games: { '777002': { probables: { away: { id: '554430', name: 'Toronto Starter' } }, lineups: { home: ['1', '660271', '3', '4', '5', '6', '7', '8', '9'] }, weather: { condition: 'Roof Closed', temp_f: 72, wind_mph: 0, wind: 'none', dome: true } } } } };
  const leg = { sport: 'mlb', player_id: '660271', game_id: '777002', stat: 'hits', side: 'over', threshold: 0.5, probability: 0.7 };
  const ev = await evaluateEntry({ load: recordLoader(st), body: { legs: [leg, { ...leg, stat: 'total_bases', threshold: 1.5, probability: 0.6 }], format: 'power', stake: 5, payouts: { 2: 3 } }, now: Date.parse('2026-12-01T15:00:00Z'), gameContext: live });
  const L = ev.legs[0];
  eq([L.mlb_inputs.opp_starter_id, L.mlb_inputs.opp_starter_name, L.mlb_inputs.batting_spot, L.mlb_inputs.weather.dome], ['554430', 'Toronto Starter', 2, true], 'the live starter, spot and roof reach the pick');
  const B = ev.evaluation.breakeven_multiplier;
  ok(B && B.chance_all_hit > 0 && B.breakeven_multiplier >= 1, 'same-player picks still get a multiplier: ' + JSON.stringify(B && [B.status, B.chance_all_hit, B.breakeven_multiplier]));
  const plain = await evaluateEntry({ load: recordLoader(st), body: { legs: [leg], format: 'power', stake: 5, payouts: { 1: 1.3 } }, now: Date.parse('2026-12-01T15:00:00Z') });
  eq([plain.legs[0].mlb_inputs.opp_starter_id, plain.legs[0].mlb_inputs.batting_spot], [null, null], 'without the live read: no probable or order stored for a finished fixture game');
  eq([plain.evaluation.breakeven_multiplier.chance_all_hit, plain.evaluation.breakeven_multiplier.breakeven_multiplier, plain.evaluation.breakeven_multiplier.verdict], [0.7, 1.43, 'below_breakeven'], 'one pick at 70%: 1.43x breakeven, so 1.3x loses');
}

// ---- platoon (sports-model-11) -------------------------------------------------------------
eq([handOf('l'), handOf('R'), handOf('S'), handOf('x'), handOf(null)], ['L', 'R', 'S', null, null], 'hand codes');
{
  const gm = new Map([['5001', { game_id: '5001', season: 2026, season_type: 'regular', local_date: '2026-06-01' }]]);
  const people = { people: [
    { id: 1, fullName: 'Lefty Bat', primaryPosition: { abbreviation: 'LF' }, batSide: { code: 'L' }, pitchHand: { code: 'R' }, stats: [{ group: { displayName: 'hitting' }, splits: [{ game: { gamePk: 5001 }, team: { id: 119 }, opponent: { id: 141 }, isHome: true, stat: { plateAppearances: 4, atBats: 4, hits: 1, totalBases: 1 } }] }] },
    { id: 2, fullName: 'No Hand', primaryPosition: { abbreviation: 'C' }, batSide: { code: '?' }, stats: [{ group: { displayName: 'hitting' }, splits: [{ game: { gamePk: 5001 }, team: { id: 119 }, opponent: { id: 141 }, isHome: true, stat: { plateAppearances: 3 } }] }] },
  ] };
  const out = normalizeMlbPlayerGames(people, gm);
  const r1 = out.rows.find((r) => r.player_id === '1'), r2 = out.rows.find((r) => r.player_id === '2');
  eq([r1.bats, r1.throws, 'bats' in r2, 'throws' in r2], ['L', 'R', false, false], 'rows carry bats / throws; an unknown code is left off');
  const pl = out.people.find((p) => p.player_id === '1');
  eq([pl.bats, pl.throws], ['L', 'R'], 'the players record keeps both hands');
}
const handStarts = (n, rShare) => Array.from({ length: n }, (_, i) => ({ player_id: 'sp' + i, starter: true, stats: { batters_faced: 25 }, throws: i < n * rShare ? 'R' : 'L' }));
eq(rhpShare(handStarts(PLATOON_MIN_STARTS - 1, 0.7)), null, 'too few starts with a known hand: no share');
eq(rhpShare(handStarts(300, 0.7)), 0.7, 'the league share of right-handed starts');
eq(platoonZ({ bats: 'L', vs: 'R' }, 0.7), [0.3], 'a lefty against a righty: the edge is his, less what he usually gets');
eq(platoonZ({ bats: 'L', vs: 'L' }, 0.7), [-0.7], 'a lefty against a lefty: no edge');
eq(platoonZ({ bats: 'R', vs: 'L' }, 0.7), [0.7], 'a righty against a lefty: a rare edge');
eq([platoonZ({ bats: 'S', vs: 'R' }, 0.7), platoonZ({ bats: 'L', vs: null }, 0.7), platoonZ({ bats: 'L', vs: 'R' }, null)], [null, null, null], 'switch hitter, unknown starter hand or no league share: no read');

// ---- plate umpire (sports-model-11) --------------------------------------------------------
const ctxUmp = mlbGameContext({ ...hydrated, officials: [{ official: { id: 427000, fullName: 'Plate Ump' }, officialType: 'Home Plate' }, { official: { id: 427001, fullName: 'First Base Ump' }, officialType: 'First Base' }] });
eq(ctxUmp.plate_umpire, { id: '427000', name: 'Plate Ump' }, 'the plate umpire from the hydrated officials');
eq(mlbGameContext({ ...hydrated, officials: [{ official: { id: 427001 }, officialType: 'First Base' }] }).plate_umpire, undefined, 'no plate umpire listed: none kept');
ok(/hydrate=[^&]*officials/.test(LIVE_URLS.mlb('2026-06-01', '2026-06-01')), 'the live read asks for officials');
eq(withLiveContext({ game_id: '9' }, { games: { 9: { plate_umpire: { id: '427000' } } } }).plate_umpire, { id: '427000' }, 'the live plate umpire is laid over the stored game');
const pline = (gid, bf, k, bb) => ({ game_id: gid, played: true, stats: { batters_faced: bf, pitcher_strikeouts: k, walks_allowed: bb } });
const umpRows = [];
const umpGames = [];
for (let i = 0; i < 60; i++) {
  const gid = 'u' + i, d = '2026-07-' + String((i % 28) + 1).padStart(2, '0');
  // Umpire A calls a big zone (more strikeouts); the others are average.
  const big = i < 20;
  umpRows.push(pline(gid, 38, big ? 12 : 8, 3), pline(gid, 38, big ? 12 : 8, 3));
  umpGames.push({ game_id: gid, status: 'final', local_date: d, plate_umpire: { id: big ? 'A' : 'B' + (i % 4) } });
}
const gr = gameRatesById(umpRows);
eq(gr.get('u0'), { bf: 76, k: 24, bb: 6 }, 'one game’s strikeouts and walks per batter faced, both teams');
const lgUmp = leagueUmpRates(gr);
ok(lgUmp && Math.abs(lgUmp.k - (20 * 24 + 40 * 16) / (60 * 76)) < 1e-9, 'the league rates');
eq(leagueUmpRates(new Map([...gr].slice(0, 5))), null, 'too few batters faced: no league rate');
const sA = umpireSums('A', umpGames, gr);
eq([sA.games, sA.bf, sA.k], [20, 1520, 480], 'umpire A’s totals');
eq(umpireSums('A', umpGames, gr, '2026-07-02').games, 1, 'only games before the date');
const zA = umpireZ('pitcher_strikeouts', sA, lgUmp)[0];
ok(zA > 0.05 && zA < Math.log((480 / 1520) / lgUmp.k), 'a big zone raises strikeouts, shrunk toward the league: ' + zA);
ok(umpireZ('batter_strikeouts', sA, lgUmp)[0] === zA, 'hitter strikeouts read the same rate');
eq(umpireZ('hits', sA, lgUmp), null, 'hits have no umpire input');
eq(umpireZ('walks', { games: 0, bf: 0, k: 0, bb: 0 }, lgUmp), null, 'an umpire with no stored games: no read');
eq(Object.keys(UMPIRE_STATS).sort(), ['batter_strikeouts', 'pitcher_strikeouts', 'walks', 'walks_allowed'], 'the stats the umpire read covers');
ok(Math.abs(umpireZ('walks', { games: 1000, bf: 1, k: 0, bb: 100 }, lgUmp)[0]) === 0.5, 'clamped at ±0.5');
// factor inputs: walk-forward sums in the check, the fitted table live.
eq(factorInputs('umpire', 'mlb', { stat: 'pitcher_strikeouts', mlb: { umpire: sA } }, { league_ump: lgUmp }), [zA], 'the check reads the sums carried with the inputs');
eq(factorInputs('umpire', 'mlb', { stat: 'pitcher_strikeouts', mlb: { umpire: { id: 'A', name: 'A' } } }, { league_ump: lgUmp, umps: { A: sA } }), [zA], 'live reads the fitted table');
eq(factorInputs('umpire', 'mlb', { stat: 'pitcher_strikeouts', mlb: { umpire: { id: 'Z' } } }, { league_ump: lgUmp, umps: { A: sA } }), null, 'an umpire not in the table: no read');
eq(factorInputs('platoon', 'mlb', { stat: 'hits', mlb: { platoon: { bats: 'L', vs: 'R' } } }, { rhp_share: 0.7 }), [0.3], 'the platoon factor input');
{
  const players = [{ player_id: 'h2', bats: 'L' }, { player_id: 'p1', throws: 'R' }];
  const mi2 = mlbInputs({ game: { ...next, plate_umpire: { id: 'A', name: 'Ump A' } }, team: 'lad', playerId: 'h2', games, pitcherRows: rows, players });
  eq([mi2.platoon, mi2.umpire], [{ bats: 'L', vs: 'R' }, { id: 'A', name: 'Ump A' }], 'one hitter’s platoon and plate umpire');
  const why = pickWhy({ sport: 'mlb', kind: 'player', player_name: 'H', team: 'lad', stat: 'batter_strikeouts', side: 'over', threshold: 0.5,
    model: { status: 'ok', mean: 0.9, low: 0, high: 3, probability: 0.6, mlb_context: { platoon: { z: [0.3], factor: 0.97, applied: true, bats: 'L', vs: 'R', edge: true }, umpire: { z: [0.12], factor: 1.04, applied: true, id: 'A', name: 'Ump A', games: 20 } } },
    mlb_inputs: mi2 }, { needs: 0.55 });
  const pr = why.reasons.find((r) => r.factor === 'platoon'), ur = why.reasons.find((r) => r.factor === 'umpire');
  ok(pr && /left against a right-handed starter/.test(pr.read) && pr.effect === 'hurts', 'the platoon reason (fewer strikeouts hurts an over): ' + JSON.stringify(pr));
  ok(ur && /Ump A \(20 stored games\)/.test(ur.read) && ur.effect === 'helps', 'the umpire reason: ' + JSON.stringify(ur));
  const whyS = pickWhy({ sport: 'mlb', kind: 'player', player_name: 'S', team: 'lad', stat: 'hits', side: 'over', threshold: 0.5,
    model: { status: 'ok', mean: 1, low: 0, high: 3, probability: 0.6, mlb_context: { platoon: { z: null, factor: 1, applied: false, bats: 'S', vs: 'R', edge: true } } }, mlb_inputs: {} }, { needs: 0.55 });
  const ps = whyS.reasons.find((r) => r.factor === 'platoon');
  ok(ps && /Switch hitter/.test(ps.read) && ps.effect === 'neutral', 'a switch hitter is shown, never moved: ' + JSON.stringify(ps));
}

// Hands survive storage: finished seasons are read back from packed rows.
{
  const { packRows, unpackRows } = await import('../lib/sports/rows.mjs');
  const back = unpackRows({ sport: 'mlb', season: 2025, ...packRows([{ player_id: '1', game_id: 'g', date: '2025-05-01', team: 'lad', opponent: 'sd', home: true, played: true, bats: 'S', throws: 'R', stats: { hits: 1 } }]) });
  eq([back[0].bats, back[0].throws], ['S', 'R'], 'bats and throws are packed and unpacked');
}

console.log(`sports-context-smoke: ${checks} checks passed`);
