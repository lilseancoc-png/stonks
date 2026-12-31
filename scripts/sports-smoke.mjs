// Sports section smoke: Owner-only access, the private storage namespace,
// the Today/Tomorrow window across DST and midnight, the record contracts,
// and the page wiring. No network, no store credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sportsEnabled } from '../lib/sports/access.mjs';
import { handleSportsRequest, sportsStatus, sameOrigin, linesScanStatus } from '../lib/sports/http.mjs';
import { sportsDayWindow, activeDayOf, zonedMidnightUtc, localDate, resolveTimeZone, SPORTS_DEFAULT_TIME_ZONE } from '../lib/sports/time.mjs';
import { MODEL_SPECS } from '../lib/sports/models.mjs';
import { validateGame, validatePlayer, validatePlayerGame, validateMarketObservation, marketSeriesKey, statIds, statValue, SPORTS_STATS, STAT_GROUPS } from '../lib/sports/schema.mjs';
import { sportsKey, isSportsKey, readSportsJson, writeSportsJson, SPORTS_PREFIX } from '../lib/sports/store.mjs';
import { OWNER_PAGE_IDS, SPORTS_PAGE_IDS } from '../lib/owner-access-policy.mjs';
import { SITE_SECTIONS } from './render/site-map.mjs';
import { renderAppJs } from './render/app-js.mjs';
import { renderSports } from '../sports/render.mjs';
import { nbaWorkspace } from '../sports/nba.mjs';
import { nbaRankedPlayers } from '../lib/sports/best-bets.mjs';
import { nbaRankings } from '../sports/nba-rankings.mjs';
import { sportsFactory } from './render/sports-client.mjs';
import { UPDATE_FEATURES } from '../lib/update-checker-catalog.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// --- access -----------------------------------------------------------------
const owner = { sub: 'discord-1', tr: true, tp: true };
const on = { PRIVATE_DATA_ENABLED: '1' };
ok(sportsEnabled(owner, on), 'signed Owner opens Sports');
ok(!sportsEnabled(owner, {}), 'private data off closes Sports');
ok(!sportsEnabled(owner, { ...on, SPORTS_ENABLED: '0' }), 'kill switch closes Sports');
ok(!sportsEnabled({ ...owner, tp: false }, on), 'missing tp claim closes Sports');
ok(!sportsEnabled({ ...owner, tr: false }, on), 'missing tr claim closes Sports');
ok(!sportsEnabled({ tr: true, tp: true, sub: ' ' }, on), 'blank subject closes Sports');
ok(!sportsEnabled(null, on), 'no session closes Sports');

function fakeRes() {
  const r = { statusCode: 0, headers: {}, body: null };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}
const memStore = (objects = {}) => ({
  backend: 'r2',
  rawGet: async (k) => (k in objects ? Buffer.from(typeof objects[k] === 'string' ? objects[k] : JSON.stringify(objects[k])) : null),
  rawPut: async (k, v) => { objects[k] = String(v); },
  objects,
});
async function call({ method = 'GET', query = { sports: 'status' }, session = owner, env = on, headers = {}, store = memStore() } = {}) {
  const res = fakeRes();
  await handleSportsRequest({ method, query, headers }, res, { env, getSession: async () => session, store, now: () => Date.parse('2026-11-02T18:00:00Z') });
  return res;
}
{
  const r = await call();
  eq(r.statusCode, 200, 'Owner status is 200');
  eq(r.headers['cache-control'], 'private, no-store', 'Sports responses are never cached');
  eq(r.body.window.time_zone, SPORTS_DEFAULT_TIME_ZONE, 'Los Angeles is the default day boundary');
  eq(r.body.window.today, '2026-11-02');
  eq(r.body.sources.nfl.state, 'not_connected', 'no job yet means not connected');
  eq(r.body.ai_requests, 0); eq(r.body.sportsbook_requests, 0);
}
eq((await call({ session: null })).statusCode, 403, 'signed-out visitor gets 403 when Sports is on');
eq((await call({ session: { ...owner, tp: false } })).statusCode, 403, 'non-Owner gets 403');
eq((await call({ env: {} })).statusCode, 404, 'private data off hides Sports');
eq((await call({ env: { ...on, SPORTS_ENABLED: '0' } })).statusCode, 404, 'kill switch hides Sports');
eq((await call({ query: { sports: 'bets' } })).statusCode, 405, 'unknown op is refused');
eq((await call({ query: { sports: 'save-entry' } })).statusCode, 405, 'writes are POST only');
eq((await call({ query: { sports: 'status', data: 'picks.json' } })).statusCode, 400, 'ambiguous request is refused');
eq((await call({ method: 'POST', headers: { origin: 'https://evil.example', host: 'mingstreet.app' } })).statusCode, 403, 'cross-site POST is refused');
eq((await call({ method: 'POST', headers: { origin: 'https://mingstreet.app', host: 'mingstreet.app' } })).statusCode, 405, 'status is GET-only');
eq((await call({ method: 'DELETE' })).statusCode, 405, 'other methods are refused');
ok(sameOrigin({ headers: { 'sec-fetch-site': 'same-origin' } }) && !sameOrigin({ headers: {} }), 'same-origin check');
{
  const r = await call({ query: { sports: 'status', tz: 'America/New_York' } });
  eq(r.body.window.time_zone, 'America/New_York', 'a valid zone is honored');
  const bad = await call({ query: { sports: 'status', tz: 'Mars/Olympus' } });
  eq(bad.body.window.time_zone, SPORTS_DEFAULT_TIME_ZONE, 'an invalid zone falls back');
}
{
  const store = memStore({ [sportsKey('status', { sport: 'nfl' })]: { state: 'ok', last_success_utc: '2026-11-02T10:00:00Z', seasons: [2025, 2026, 'x'], counts: { player_games: 41000 }, message: 'x'.repeat(900) } });
  const s = await sportsStatus({ store, now: Date.parse('2026-11-02T18:00:00Z') });
  eq(s.sources.nfl.state, 'ok'); eq(s.sources.nfl.seasons, [2025, 2026], 'non-year seasons are dropped');
  eq(s.sources.nfl.message.length, 300, 'long job messages are cut');
  eq(s.sources.nba.state, 'not_connected');
  const broken = await sportsStatus({ store: { backend: 'r2', rawGet: async () => { throw new Error('down'); } } });
  eq(broken.sources.nfl.state, 'not_connected', 'a store outage degrades to not connected, not a crash');
  const garbage = await sportsStatus({ store: memStore({ [sportsKey('status', { sport: 'nba' })]: { state: 'pwned' } }) });
  eq(garbage.sources.nba.state, 'unknown', 'unrecognized job states are not trusted');
}
{
  // The data chip reads the props scan too (Dec 16 check, 2026-12-23): a
  // games feed that is fine no longer hides a scan whose lines did not load.
  const now = Date.parse('2026-12-21T18:00:00Z');
  const health = { schema_version: 1, sports: {
    nba: { scanned_utc: '2026-12-21T17:05:00Z', states: { lines: 'failed' }, last_ok_utc: { lines: '2026-12-20T23:05:00Z' } },
    nfl: { scanned_utc: '2026-12-19T12:00:00Z', states: { lines: 'ok' }, last_ok_utc: { lines: '2026-12-19T12:00:00Z' } } } };
  const store = memStore({ [sportsKey('feed-health')]: health, [sportsKey('status', { sport: 'nba' })]: { state: 'ok', last_success_utc: '2026-12-21T13:20:00Z' } });
  const s = await sportsStatus({ store, now });
  eq(s.sources.nba.lines_scan, { scanned_utc: '2026-12-21T17:05:00Z', lines: 'failed', lines_ok_utc: '2026-12-20T23:05:00Z', stale: false }, 'the status names a scan whose lines failed');
  eq(s.sources.nfl.lines_scan.stale, true, 'a scan over 20 hours old reads stale');
  eq(s.sources.mlb.lines_scan, null, 'a sport with no scan record carries none');
  eq(linesScanStatus(health.sports.nfl, now, 'soccer').stale, false, 'soccer and MLB skip idle scans, so age alone is not stale');
  eq(linesScanStatus({ scanned_utc: 'soon', states: { lines: 'ok' } }, now), null, 'a bad scan time is not trusted');
  eq(linesScanStatus({ scanned_utc: '2026-12-21T17:05:00Z', states: { lines: '<b>x</b>' } }, now).lines, null, 'an odd state word is dropped');
}

// --- storage namespace --------------------------------------------------------
eq(sportsKey('games', { sport: 'nfl', season: 2026 }), '_stonks/sports/v1/nfl/games/2026.json');
eq(sportsKey('player-games', { sport: 'nba', season: 2025 }), '_stonks/sports/v1/nba/player-games/2025.json');
eq(sportsKey('journal'), '_stonks/sports/v1/journal/entries.json');
for (const kind of ['status', 'players', 'games', 'player-games', 'model', 'observations', 'journal']) {
  ok(sportsKey(kind, { sport: 'nba', season: 2026 }).startsWith(SPORTS_PREFIX), kind + ' stays in the private Sports namespace');
}
assert.throws(() => sportsKey('games', { sport: 'nhl', season: 2026 })); checks++;
assert.throws(() => sportsKey('games', { sport: 'nfl', season: 26 })); checks++;
assert.throws(() => sportsKey('secrets')); checks++;
ok(!isSportsKey('_stonks/sports/v1/../published.json') && !isSportsKey('picks.json'), 'only Sports keys pass');
await assert.rejects(() => readSportsJson(memStore(), 'picks.json')); checks++;
{
  const store = memStore();
  await writeSportsJson(store, sportsKey('players', { sport: 'nfl' }), { players: [] });
  eq(await readSportsJson(store, sportsKey('players', { sport: 'nfl' })), { players: [] });
  eq(await readSportsJson(store, sportsKey('players', { sport: 'nba' })), null, 'a missing record reads as null');
}
// The public /data reader refuses the whole internal prefix before any store access.
{
  process.env.PRIVATE_DATA_ENABLED = '1';
  const { serveDataKey } = await import('../lib/data-response.mjs');
  const res = fakeRes();
  await serveDataKey({ headers: {}, query: {} }, res, '_stonks/sports/v1/journal/entries.json');
  eq(res.statusCode, 400, 'Sports records are never served by /data');
  delete process.env.PRIVATE_DATA_ENABLED;
}

// --- Today / Tomorrow -----------------------------------------------------------
const LA = 'America/Los_Angeles';
eq(new Date(zonedMidnightUtc('2026-03-08', LA)).toISOString(), '2026-03-08T08:00:00.000Z', 'midnight before spring-forward is PST');
eq(new Date(zonedMidnightUtc('2026-03-09', LA)).toISOString(), '2026-03-09T07:00:00.000Z', 'midnight after spring-forward is PDT');
eq(new Date(zonedMidnightUtc('2026-11-01', LA)).toISOString(), '2026-11-01T07:00:00.000Z', 'midnight before fall-back is PDT');
eq(new Date(zonedMidnightUtc('2026-11-02', LA)).toISOString(), '2026-11-02T08:00:00.000Z', 'midnight after fall-back is PST');
{
  const w = sportsDayWindow(Date.parse('2026-11-01T12:00:00Z'), LA);
  eq([w.today, w.tomorrow, w.start_utc, w.end_utc], ['2026-11-01', '2026-11-02', '2026-11-01T07:00:00.000Z', '2026-11-03T08:00:00.000Z'], 'the window spans a 25-hour DST day');
}
eq(localDate(Date.parse('2026-11-03T07:59:59Z'), LA), '2026-11-02', 'one second before LA midnight');
eq(localDate(Date.parse('2026-11-03T08:00:00Z'), LA), '2026-11-03', 'LA midnight');
{
  const now = Date.parse('2026-11-02T18:00:00Z');
  const lateTip = '2026-11-03T06:30:00Z'; // 10:30 pm Pacific on Nov 2, already Nov 3 in New York
  eq(activeDayOf(lateTip, now, LA), 'today', 'a late Pacific tip-off is today in LA');
  eq(activeDayOf(lateTip, now, 'America/New_York'), 'tomorrow', 'and tomorrow in New York');
  eq(activeDayOf('2026-11-03T20:00:00Z', now, LA), 'tomorrow');
  eq(activeDayOf('2026-11-04T20:00:00Z', now, LA), null, 'two days out is not on the board');
  eq(activeDayOf('2026-11-01T20:00:00Z', now, LA), null, 'yesterday is not on the board');
  eq(activeDayOf('TBD', now, LA), null, 'a missing start is never active');
}
eq(resolveTimeZone('../../etc'), SPORTS_DEFAULT_TIME_ZONE); eq(resolveTimeZone('Europe/London'), 'Europe/London');

// --- record contracts ------------------------------------------------------------
const game = { sport: 'nfl', game_id: 'nfl.2026_09_kc_buf', season: 2026, week: 9, start_utc: '2026-11-02T18:00:00Z', home_team: 'buf', away_team: 'kc', status: 'scheduled' };
ok(validateGame(game).ok, 'a scheduled game validates');
ok(!validateGame({ ...game, status: 'final' }).ok, 'a final game needs scores');
ok(validateGame({ ...game, status: 'final', home_score: 24, away_score: 21 }).ok);
ok(!validateGame({ ...game, home_team: 'kc' }).ok, 'a team cannot play itself');
ok(!validateGame({ ...game, start_utc: 'tomorrow' }).ok);
ok(validatePlayer({ sport: 'nba', player_id: 'nba.p.1', name: 'Example Player', provider_ids: { espn: '123' }, teams: [{ team: 'lal', from: '2025-10-01' }] }).ok);
ok(!validatePlayer({ sport: 'nba', player_id: 'nba.p.1', name: '', provider_ids: {} }).ok, 'players need a name');
const nbaRow = { sport: 'nba', player_id: 'nba.p.1', game_id: 'nba.401', team: 'lal', opponent: 'bos', home: true, played: true, minutes: 34.5, stats: { points: 27, rebounds: 9 } };
ok(validatePlayerGame(nbaRow).ok, 'an NBA row validates');
ok(validatePlayerGame({ ...nbaRow, played: false, minutes: 0, stats: { points: null, rebounds: null } }).ok, 'a DNP is a valid row, not a dropped one');
ok(!validatePlayerGame({ ...nbaRow, minutes: undefined }).ok, 'played NBA rows need minutes');
ok(!validatePlayerGame({ ...nbaRow, sport: 'nfl', stats: { receptions: 7, targets: 5 } }).ok, 'receptions cannot exceed targets');
ok(validatePlayerGame({ ...nbaRow, sport: 'nfl', minutes: undefined, stats: { passing_yards: -4, receptions: 0, targets: 0 } }).ok, 'negative yards are real');
const obs = { sport: 'nba', operator: 'prizepicks', game_id: 'nba.401', player_id: 'nba.p.1', stat: 'points', side: 'over', threshold: 24.5, observed_at: '2026-11-02T17:00:00Z', source: 'manual' };
ok(validateMarketObservation(obs).ok, 'a captured line validates');
ok(!validateMarketObservation({ ...obs, threshold: 24.3 }).ok, 'lines are whole or half numbers');
ok(!validateMarketObservation({ ...obs, stat: 'passing_yards' }).ok, 'stats must belong to the sport');
ok(!validateMarketObservation({ ...obs, operator: 'draftkings' }).ok, 'operators are a fixed list');
eq(marketSeriesKey(obs), marketSeriesKey({ ...obs, threshold: 21.5, side: 'under' }), 'a market keeps its id as the line moves');
ok(marketSeriesKey(obs) !== marketSeriesKey({ ...obs, operator: 'betr' }), 'each operator is its own market');
ok(/^ms_[a-f0-9]{24}$/.test(marketSeriesKey(obs)));
eq(statIds('nba', { modeledOnly: true }), ['points', 'rebounds', 'assists', 'threes', 'steals', 'blocks', 'turnovers', 'pra', 'pts_reb', 'pts_ast', 'reb_ast', 'blk_stl'], 'NBA stats with a forecast');
eq(statIds('nfl', { modeledOnly: true }), ['passing_yards', 'receptions', 'rushing_yards', 'receiving_yards', 'rush_rec_yards', 'pass_rush_yards', 'completions', 'attempts', 'carries'], 'NFL stats with a forecast');
ok(Object.keys(SPORTS_STATS).join() === 'nba,nfl,mlb,soccer');
// The catalog: every stat the pages and Pick Builder take. Forecast flags
// must match the fitted model list, ids must pass the prefill link check,
// and every combo part must be a stored stat of the same league.
for (const sp of ['nba', 'nfl', 'mlb', 'soccer']) {
  eq(statIds(sp, { modeledOnly: true }), Object.keys(MODEL_SPECS[sp]), sp + ': forecast flags match MODEL_SPECS');
  const list = SPORTS_STATS[sp], ids = list.map((s) => s.id);
  eq(new Set(ids).size, ids.length, sp + ': stat ids are unique');
  ok(list.every((s) => /^[a-z_]{1,40}$/.test(s.id) && s.label && s.short && STAT_GROUPS.some(([g]) => g === s.group)), sp + ': ids, labels, short names and groups');
  ok(list.filter((s) => s.parts).every((s) => s.parts.every(([part, w]) => ids.includes(part) && !list.find((x) => x.id === part).parts && Number.isFinite(w))), sp + ': combo parts are stored stats');
  ok(!ids.includes('minutes'), sp + ': minutes is not a pick stat');
}
ok(['pra', 'pts_reb', 'pts_ast', 'reb_ast', 'blk_stl', 'fantasy'].every((id) => statIds('nba').includes(id)), 'NBA combos');
ok(['rush_rec_yards', 'pass_rush_yards'].every((id) => statIds('nfl').includes(id)), 'NFL combos');
// statValue: stored stats, combos summed from parts, minutes.
const nbaStats = { points: 21, rebounds: 9, assists: 6, steals: 2, blocks: 1, turnovers: 3, offensive_rebounds: 4, threes: 3 };
const nbaPlayed = { played: true, minutes: 33.5, stats: nbaStats };
eq(statValue(nbaPlayed, 'points'), 21);
eq(statValue(nbaPlayed, 'minutes'), 33.5);
eq(statValue(nbaPlayed, 'pra'), 36, 'PRA sums points, rebounds and assists');
eq(statValue(nbaPlayed, 'pts_reb'), 30);
eq(statValue(nbaPlayed, 'pts_ast'), 27);
eq(statValue(nbaPlayed, 'reb_ast'), 15);
eq(statValue(nbaPlayed, 'blk_stl'), 3);
eq(statValue(nbaPlayed, 'defensive_rebounds'), 5, 'defensive rebounds are rebounds minus offensive');
eq(statValue(nbaPlayed, 'fantasy'), 21 + 9 * 1.2 + 6 * 1.5 + 2 * 3 + 1 * 3 - 3, 'fantasy score uses the published weights');
eq(statValue({ played: true, stats: { ...nbaStats, assists: null } }, 'pra'), null, 'an NBA combo needs every part');
eq(statValue({ played: true, stats: { ...nbaStats, assists: null } }, 'pts_reb'), 30, 'a combo without the missing part still works');
eq(statValue({ played: false, minutes: 0, stats: {} }, 'points'), null, 'a DNP row has no value');
eq(statValue({ stats: { rushing_yards: 41, receiving_yards: null } }, 'rush_rec_yards'), 41, 'NFL combos count a blank part as zero');
eq(statValue({ stats: { rushing_yards: null, receiving_yards: null } }, 'rush_rec_yards'), null, 'but not when every part is blank');
eq(statValue({ stats: { passing_yards: 251, rushing_yards: 18 } }, 'pass_rush_yards'), 269);
eq(statValue({ stats: { passing_yards: 'x' } }, 'passing_yards'), null, 'non-numbers are not values');
eq(statValue(null, 'points'), null);
ok(validateMarketObservation({ ...obs, stat: 'pra' }).ok, 'a combo line can be captured');

// --- pages and isolation -------------------------------------------------------------
const { html, app } = renderSports();
ok(!SITE_SECTIONS.some(s => s.id === 'sports'), 'no Sports group in Stocks');
ok(!SPORTS_PAGE_IDS.some(id => OWNER_PAGE_IDS.includes(id)), 'no Sports page in the Stocks owner tabs');
const stockApp = renderAppJs();
ok(!stockApp.includes('sportsFactory') && !stockApp.includes('sports-nba'), 'Stocks does not ship the Sports client');
ok(app.includes("sports.load(page)") && app.includes("'/api/auth/me?sports=' + encodeURIComponent(op)"), 'pages load through the Sports API');
ok((sportsFactory.toString().match(/host\.fetch\(/g) || []).length === 1, 'the Sports pages have exactly one network call site');
ok(!/localStorage\.setItem\(TZ_KEY, (?!tz\))/.test(app), 'only the chosen time zone is stored in localStorage');
const storageWrites = sportsFactory.toString().match(/(local|session)Storage\.setItem\([A-Z_]+/g) || [];
eq(storageWrites, ['localStorage.setItem(TZ_KEY', 'sessionStorage.setItem(DRAFT_KEY'], 'the browser keeps only the zone and the unsaved draft');
{
  // Dec 16 check leftovers (2026-12-23): the data chip names a failed line
  // scan, an empty Best bets day links the next one, and MLB / soccer team
  // stats say runs and goals.
  const T = sportsFactory({}, { addEventListener() {}, getElementById() { return null; } }, {}).pageTest;
  const src = { sport: 'nba', state: 'ok', last_success_utc: '2026-12-21T13:20:00Z', seasons: [2026] };
  const failed = T.dataChip({ ...src, lines_scan: { scanned_utc: '2026-12-21T17:05:00Z', lines: 'failed', lines_ok_utc: '2026-12-20T23:05:00Z', stale: false } }, 'America/New_York');
  ok(failed.includes('sp-state-degraded') && failed.includes('PrizePicks lines did not load in the last scan') && failed.includes('last good lines Dec 20'), 'the chip names a line scan that failed');
  const old = T.dataChip({ ...src, lines_scan: { scanned_utc: '2026-12-19T12:00:00Z', lines: 'ok', stale: true } }, 'America/New_York');
  ok(old.includes('sp-state-degraded') && old.includes('PrizePicks lines last read Dec 19'), 'and one that is old');
  const fine = T.dataChip({ ...src, lines_scan: { scanned_utc: '2026-12-21T17:05:00Z', lines: 'ok', stale: false } }, 'America/New_York');
  ok(fine.includes('sp-state-ok') && !fine.includes('PrizePicks lines'), 'a good scan adds nothing but the hover line');
  ok(T.dataChip({ ...src, lines_scan: { scanned_utc: '2026-12-21T17:05:00Z', lines: 'skipped', stale: false } }, 'America/New_York').includes('sp-state-ok'), 'a skipped read is quiet');
  // The NBA view grades only standard lines against the Power threshold.
  const nba = sportsFactory({}, { addEventListener() {}, getElementById() { return null; } }, { nbaWorkspace, nbaRankings }).pageTest;
  const ranked = nba.league('nba');
  const example = { list: 'player', tier: 'clears', chance: 0.61, player_id: 'nbacom:123', player_name: 'A & B',
    book_count: 4, team: 'ny', side: 'under', stat: 'points', line: 20.5, label: 'A & B Under 20.5 Pts' };
  ranked.best = { games: 1, lists: { player: [example] } };
  const qualified = nba.bestBetsHtml('nba');
  ok(qualified.includes('1 qualifies') && qualified.includes('61.0%') && qualified.includes('Under 20.5') &&
    qualified.includes('A &amp; B') && qualified.includes('260x190/123.png') && !qualified.includes('Pass'), 'NBA qualification and alternate portrait');
  ranked.best.lists.player = [{ ...example, tier: 'best_of_today', book_count: 2 }];
  ok(nba.bestBetsHtml('nba').includes('Need prices from at least 3 books'), 'a high two-book estimate cannot qualify');
  ranked.best.lists.player = [{ ...example, tier: 'best_of_today', chance: 0.5769 }];
  ok(nba.bestBetsHtml('nba').includes('Best 57.69%') && nba.bestBetsHtml('nba').includes('Pass'), 'a near miss never rounds up to break-even');
  ranked.best.lists.player = [];
  const missing = nba.bestBetsHtml('nba');
  ok(missing.includes('No standard lines') && !missing.includes('Pass'), 'no rankings and a pass are distinct');
  // The Games strip uses only the ranked player market, in its original order.
  const today = '2026-12-31', start_utc = '2099-12-31T23:00Z';
  const games = ['a', 'b'].map(game_id => ({ game_id, home_team:'ny', away_team:'phx', status:'scheduled', start_utc }));
  const rows = ['First', 'Second', 'Third', 'Fourth'].map((player_name,i) => ({ ...example, start_utc, player_name, player_id:String(i+1),
    game_id:i%2 ? 'a':'b', tier:i ? 'best_of_today':'clears', stat:i===2 ? 'rebounds':'points', line:i + 1.5, chance:0.60 + i/100 }));
  const summary = { sport:'nba', state:'ok', date:today, generated_utc:'2026-12-31T20:00Z', lists:{player:rows, goblin:[{...rows[0],player_name:'Other market'}]} };
  const l = { props:{rankings:nbaRankedPlayers(summary),games:[{game_id:'a',picks:[{...example,threshold:30}]}]} };
  const strip = nbaWorkspace({league:()=>l,escape:String,label:String,time:String}).board;
  const html = strip(games, today);
  ok(/First.*Second.*Third/.test(html) && !/Fourth|Other market|A & B/.test(html) && html.includes('First pick qualifies'), 'top three follow Rankings rather than schedule, raw chance, or fallback picks');
  ok(html.includes('NY vs PHX') && html.includes('Under 1.5 Points') && html.includes('data-nb-quote="1.5"'), 'ranked opponent, side and line open the same player history');
  ok(!strip(games,'2027-01-01') && !strip(games.map(g=>({...g,status:'final'})),today), 'no yesterday or completed games');
  ok(!strip([games[0]],today).includes('First') && strip([games[0]],today).includes('Fourth'), 'team search filters before the cap');
  l.nbaStatPicker = 'opportunity';
  ok(strip(games,today).includes('Third') && !strip(games,today).includes('Second'), 'focused picker limits ranked props to rebounds and assists');
  l.nbaStatPicker = 'all';
  l.best = { ...summary, generated_utc:'2026-12-31T20:10Z', lists:{player:[rows[3]]} };
  ok(strip(games,today).includes('Fourth') && strip(games,today).includes('Pass') && !strip(games,today).includes('First'), 'a newer Rankings visit replaces the preview, including a pass');
  l.best.lists.player = [];
  ok(!strip(games,today), 'no filler picks when Rankings is empty');
  l.best.date = '2027-01-01';
  ok(strip(games,today) === html, 'a next-day Rankings visit does not replace today');
  l.props.rankings = { state:'off' };
  ok(!strip(games,today), 'the Rankings switch also hides the compact cards');
  const L = T.league('nfl');
  L.best = { state: 'ok', games: 0, next_day: '2026-12-25' };
  const empty = T.bestBetsHtml('nfl');
  ok(empty.includes('No game left today.') && empty.includes('data-sp-bb-day="2026-12-25"') && empty.includes('Dec 25’s list') && !empty.includes('Back to today'), 'an empty day offers the next day with games');
  L.bestDate = '2026-12-25'; L.best = { state: 'ok', games: 0 };
  const later = T.bestBetsHtml('nfl');
  ok(later.includes('No game left on ') && later.includes('data-sp-bb-day=""') && later.includes('Back to today'), 'a later day offers the way back');
  const teams = [{ team: 'lad', wins: 1, losses: 0, ties: 0, games: 1, home: '1-0', away: '0-0', points_for: 5, points_against: 3, last10: '1-0', streak: 'W1', for: {}, against: {}, against_by: {} }];
  for (const [lg, word, short] of [['mlb', 'Runs', 'Runs/g'], ['soccer', 'Goals', 'Goals/g'], ['nba', 'Points', 'Pts/g']]) {
    const Q = T.league(lg).teams;
    Q.data = { teams, groups: [] }; Q.mode = 'table';
    const html = T.teamsBody(lg);
    ok(html.includes('>' + short + '<') && html.includes(word + ' scored per game') && html.includes('Records and ' + word.toLowerCase() + ' from final scores'), lg + ' team stats name the score as ' + word.toLowerCase());
  }
  ok(!/O\.wins \+ ' wins|LP\.wins \+ ' wins|R\.wins \+ ' wins/.test(sportsFactory.toString()), 'one win is not "1 wins"');
}
ok(html.includes('<template id="boards">') && app.includes('!me.trackRecord || !me.topPicks'), 'the Owner check precedes mounting the boards');
for (const id of SPORTS_PAGE_IDS) ok(html.includes('id="page-pane-' + id + '"') && html.includes('id="' + id + '-root"'), id + ' pane ships');
ok(!UPDATE_FEATURES.some(f => SPORTS_PAGE_IDS.includes(f.id)), 'the Stocks checker does not claim Sports pages');
const route = readFileSync(new URL('../sports/api/auth/[action].js', import.meta.url), 'utf8');
ok(route.includes('handleSportsRequest(req, res'), 'Sports has a separate API');

// --- chart hover / tap readouts ----------------------------------------------
// Every Sports chart answers a hover or tap with exact values: SVG charts use
// data-ch, the HTML bar rows use data-ch-tip on the same delegated engine.
const sportsSrc = sportsFactory.toString();
ok(app.includes('[data-ch-tip]') && app.includes("'focusin'") && app.includes('function chShowEl('), 'the hover engine reads data-ch-tip rows, by pointer, tap and keyboard');
ok(/function marginSpark\([^)]*\)[\s\S]{0,1400}hoverAttr\(/.test(sportsSrc), 'the team margin sparkline has hover points');
for (const [name, re] of [
  ['hit-rate rows', /Over in ' \+/],
  ['split blocks', /splitTip = \(name, x\)/],
  ['leaders bars', /against the average of /],
  ['team bars', /against the league average/],
  ['CLV win rate by line move', /'\\nWon ' \+/],
  ['break-even meter', /Chance all hit/],
]) ok(re.test(sportsSrc) && sportsSrc.includes('tipAttr('), name + ' show exact values on hover or tap');
ok(sportsSrc.includes("name: 'Books’ range'") && sportsSrc.includes("'All books at '"), 'the books\' range band on the line chart has hover points');

console.log(`Sports smoke passed (${checks} checks).`);
