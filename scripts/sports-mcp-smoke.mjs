#!/usr/bin/env node
// Owner Sports tools on the Mingstreet MCP (lib/mcp/sports-tools.mjs): who
// sees them, the kill switch, each tool's answer, parity with the Pick
// Builder route (same chance, same seed), the prefill link (no chances), the
// next-game fallback, argument checks, and that the store they hold can only
// read Sports records and never writes. Offline, fake store, signed token.
import assert from 'node:assert/strict';
import { linesBoardView } from '../lib/sports/lines-board.mjs';

const ENV = { PRIVATE_DATA_ENABLED: '1', SESSION_SECRET: 'test-session-secret-0123456789abcdef' };
const { handleMcpRequest } = await import('../lib/mcp/server.mjs');
const { tokens, OWNER_SCOPE } = await import('../lib/mcp/tokens.mjs');
const { sportsReadOnlyStore } = await import('../lib/mcp/read-only-store.mjs');
const { validateArgs, TOOLS } = await import('../lib/mcp/tools.mjs');
const { buildModel, modelSummary } = await import('../lib/sports/models.mjs');
const { packRows } = await import('../lib/sports/rows.mjs');
const { sportsKey, SPORTS_PREFIX } = await import('../lib/sports/store.mjs');
const { handleSportsRequest } = await import('../lib/sports/http.mjs');
const { decodePrefill } = await import('../lib/sports/prefill.mjs');
const { nbaModelLeague } = await import('./fixtures/sports-model.mjs');
const { nbaName } = await import('../lib/sports/nba-market.mjs');
const { buildTeamModel } = await import('../lib/sports/team-model.mjs');

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };
const near = (a, b, msg, tol = 1e-9) => { assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); checks++; };

const HOST = 'mingstreet.test', ORIGIN = 'https://' + HOST;
const NOW = Date.parse('2026-01-15T12:00:00Z');
const L = nbaModelLeague({ pace: 0.2 });
const model = buildModel({ sport: 'nba', rows: L.rows, now: NOW });
const objects = new Map();
const writes = [];
const store = {
  backend: 'r2',
  get: async () => null,
  rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null),
};
for (const m of ['put', 'del', 'list', 'withLease', 'publishGeneration', 'gcGenerations', 'rawPut', 'rawDel', 'rawList']) store[m] = async (k) => { writes.push([m, k]); };
// The payout log is the one write a Sports tool makes (2026-12-02): a real lease and put, recorded.
store.withLease = async (k, fn) => { writes.push(['withLease', k]); return { busy: false, result: await fn(() => {}) }; };
store.rawPut = async (k, v) => { writes.push(['rawPut', k]); objects.set(k, String(v)); };
const put = (kind, opts, value) => objects.set(sportsKey(kind, opts), JSON.stringify(value));
const next = { sport: 'nba', game_id: 'mnext1', season: 2025, season_type: 'REG', week: null, start_utc: '2026-01-16T03:00:00Z', local_date: '2026-01-15', time_tbd: false, home_team: 'gs', away_team: 'bos', status: 'scheduled', home_score: null, away_score: null, venue: null };
put('games', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, games: [...L.games, next] });
put('player-games', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, ...packRows(L.rows) });
put('players', { sport: 'nba' }, { schema_version: 1, players: L.players });
put('model', { sport: 'nba' }, { schema_version: 1, ...model, seasons: [2025] });
put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', state: 'ok', last_success_utc: '2026-01-15T10:00:00Z', seasons: [2025], counts: { games: 481, player_games: L.rows.length, players: 96 }, model: modelSummary({ ...model, seasons: [2025] }) });
{
  const r0 = L.rows.find((r) => r.played && r.stats.points != null);
  const r1 = L.rows.find((r) => r.played && r.stats.points != null && r.game_id !== r0.game_id);
  const pick = (r, threshold, issued, slot) => ({ prop_id: 'p-' + r.game_id + '-' + r.player_id, game_id: r.game_id, player_id: r.player_id, team: r.team, stat: 'points', side: 'over', threshold, slot,
    rank_score: 64, rank_version: 'nba-test-1', basis: 'model', issued_utc: issued, model: { probability: 0.6 },
    evidence: [{ label: 'History', text: 'cleared 7 of 10' }], features: { home: true }, availability: [{ name: 'X', team: r.team, status: 'out' }] });
  put('prop-record', { sport: 'nba', season: 2025 }, { schema_version: 1, sport: 'nba', season: 2025, updated_utc: '2026-01-15T11:30:00Z', picks: [
    pick(r0, r0.stats.points - 0.5, '2025-10-21T20:00:00Z', 1), pick(r1, r1.stats.points + 0.5, '2025-10-22T20:00:00Z', 1),
    { ...pick({ ...r0, game_id: 'mnext1' }, 15.5, '2026-01-15T11:00:00Z', 1), prop_id: 'p-next' },
  ] });
}
objects.set(SPORTS_PREFIX + 'markets/observations.json', JSON.stringify({ observations: [{ secret: 'line' }] }));
objects.set('_stonks/contact/v1/messages.json', '{}');

function mkRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(v) { this.body = v; return this; },
    end(v) { if (v !== undefined) this.body = v; return this; },
  };
}
const ownerToken = await tokens.signAccess(ENV, ORIGIN, ORIGIN + '/mcp', { sub: 'owner-sub', nm: 'owner', cid: 'client-1', scope: OWNER_SCOPE });
const guestToken = await tokens.signAccess(ENV, ORIGIN, ORIGIN + '/mcp', { sub: 'guest-sub', nm: 'guest', cid: 'client-1', scope: '' });
// The live feeds (injuries, NBA sportsbook prices) are faked: the tools read
// them through ctx.loadPropSources, never the network here.
let feedCalls = [];
let feedState = 'ok';
const QUOTE_AT = new Date(NOW).toISOString();
const bookQuote = (book, name, threshold, over) => ({ event_id: 'pl-1', home_team: 'Golden State Warriors', away_team: 'Boston Celtics', start_utc: '2026-01-16T03:00:00Z', book, stat: 'points',
  player_name: name, player_key: nbaName(name), threshold, sides: { over: { observed_utc: QUOTE_AT, book_updated_at: null }, under: { observed_utc: QUOTE_AT, book_updated_at: null } },
  over_probability: over, under_probability: 1 - over, vig_method: 'shin', margin: 0.05, observed_utc: QUOTE_AT });
let feedLines = false;
let feedLineups = false; // the NBA lineup read (the saved-slate section)
const ppLine = (name, side, threshold) => ({ event_id: 'pl-1', home_team: 'Golden State Warriors', away_team: 'Boston Celtics', start_utc: '2026-01-16T03:00:00Z', player_name: name, provider_player_id: null, stat: 'points', side, threshold, observed_utc: QUOTE_AT, projection_id: null });
async function fakeSources({ sport, parts }) {
  feedCalls.push([sport, parts.join(',')]);
  const lines = feedLines && parts.includes('lines') ? { lines: { state: 'ok', lines: [ppLine(gsStar.name, 'over', 15.5), ppLine(gsStar.name, 'under', 15.5), ...['BOS Player 1', 'BOS Player 2', 'GS Player 3', 'GS Player 4'].flatMap((n) => [ppLine(n, 'over', 12.5), ppLine(n, 'under', 12.5)])],
    goblin_lines: [{ ...ppLine('BOS Player 2', 'over', 9.5), offer_type: 'goblin' }], demon_lines: [{ ...ppLine('GS Player 4', 'over', 17.5), offer_type: 'demon' }] } } : {};
  if (feedState !== 'ok') return { injuries: { state: 'unavailable', reports: [] }, ...(sport === 'nba' ? { reference: { state: 'unavailable', quotes: [] } } : {}) };
  return {
    ...lines,
    ...(feedLineups && sport === 'nba' && parts.includes('lineups') ? { lineups: { state: 'ok', observed_utc: QUOTE_AT, teams: {} } } : {}),
    injuries: { state: 'ok', observed_utc: QUOTE_AT, reports: [
      { name: gsStar.name, espn_id: '', team: 'gs', team_name: 'Golden State Warriors', status: 'Questionable', detail: 'Ankle', report_utc: QUOTE_AT },
      { name: 'Some Teammate', espn_id: '', team: 'gs', team_name: 'Golden State Warriors', status: 'Out', detail: 'Knee', report_utc: QUOTE_AT },
      { name: gsSecond.name, espn_id: gsSecond.player_id, team: 'gs', team_name: 'Golden State Warriors', status: 'Doubtful', detail: 'Back', report_utc: QUOTE_AT },
    ] },
    ...(sport === 'nba' ? { reference: { state: 'ok', quotes: ['draftkings', 'fanduel', 'betmgm'].flatMap((b, i) => [bookQuote(b, gsStar.name, 15.5, 0.69 + i * 0.01), bookQuote(b, gsStar.name, 17.5, 0.5), ...(feedLines ? [bookQuote(b, 'BOS Player 1', 12.5, 0.62), bookQuote(b, 'GS Player 3', 12.5, 0.58)] : [])]),
      // Pick'em apps (2026-12-11): a Sleeper line beside PrizePicks, display only.
      ...(feedLines ? { pickem_apps: ['sleeper', 'dabble', 'parlayplay', 'pick6'], pickem_state: 'ok', pickem_lines: [{ book: 'sleeper', event_id: 'pl-1', start_utc: '2026-01-16T03:00:00Z', player_name: 'BOS Player 1', player_key: nbaName('BOS Player 1'), stat: 'points', line: 13.5, over_price: -125, under_price: 100, alt: [] }] } : {}) } } : {}),
  };
}
// The kickoff forecast for outdoor NFL games is faked too (sports_game_day).
let weatherCalls = 0;
const fakeWeather = async (games) => { weatherCalls++; return { state: 'ok', source: 'open-meteo', games: Object.fromEntries(games.filter((g) => g.roof === 'outdoors').map((g) => [g.game_id, { temp_f: 28, feels_f: 18, wind_mph: 17, gust_mph: 30, precip_chance: 70, precip_in: 0.2, snow_in: 1.2, condition: 'snow' }])) }; };
async function rpc(method, params, { token = ownerToken, env = {}, now = NOW } = {}) {
  const res = mkRes();
  await handleMcpRequest({ method: 'POST', url: '/mcp', query: {}, headers: { host: HOST, 'x-forwarded-proto': 'https', 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: { jsonrpc: '2.0', id: 1, method, params } }, res, { scope: 'sports', env: { ...ENV, ...env }, store, now: () => now, loadPropSources: fakeSources, nflWeather: fakeWeather });
  return res.body;
}
const ro0 = sportsReadOnlyStore(store);
const tool = async (name, args, opts) => (await rpc('tools/call', { name, arguments: args }, opts)).result;
const SPORTS_TOOLS = ['sports_get_board', 'sports_build_entry', 'sports_size_entry', 'sports_get_entries', 'sports_scan_team_odds', 'sports_get_slate_news', 'sports_line_moves', 'sports_compare_players', 'sports_get_payout_log', 'sports_safe_overs', 'sports_game_day', 'sports_list_games', 'sports_find_players', 'sports_get_game', 'sports_team_odds', 'sports_get_player', 'sports_evaluate_entry', 'sports_get_model_check', 'sports_get_prop_record', 'sports_get_league_stats', 'sports_weather'];

// --- who sees the tools ------------------------------------------------------------
const names = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
ok(SPORTS_TOOLS.every((n) => names.includes(n)), 'the Owner sees the Sports tools');
ok(names.every(n => n.startsWith('sports_')), 'no stock tools on Sports');
ok(Array.isArray((await tool('sports_get_data_health', {})).structuredContent.results.rows), 'Sports has its own feed health');
ok((await rpc('tools/list', {})).result.tools.filter((t) => t.name.startsWith('sports_') && t.name !== 'sports_evaluate_entry').every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint), 'all marked read-only but the entry check');
ok((await rpc('tools/list', {})).result.tools.filter((t) => t.name === 'sports_evaluate_entry').every((t) => !t.annotations.readOnlyHint && !t.annotations.destructiveHint), 'the entry check writes the payout log (not destructive)');
eq((await rpc('tools/list', {}, { token: guestToken })).result.tools.filter((t) => t.name.startsWith('sports_')), [], 'a non-owner token sees none');
eq((await rpc('tools/list', {}, { env: { SPORTS_ENABLED: '0' } })).result.tools.filter((t) => t.name.startsWith('sports_')), [], 'SPORTS_ENABLED=0 hides them');
ok(/Unknown tool/.test((await rpc('tools/call', { name: 'sports_list_games', arguments: { sport: 'nba' } }, { env: { SPORTS_ENABLED: '0' } })).error.message), 'and they cannot be called');
ok(/Unknown tool/.test((await rpc('tools/call', { name: 'sports_list_games', arguments: { sport: 'nba' } }, { token: guestToken })).error.message), 'a non-owner cannot call them');
// sports_best_bets (2026-12-10) is a read-only summary named after what it
// ranks; it is the one name allowed to say "bet", and it must stay read-only.
ok(!TOOLS.some((t) => /save|write|place/i.test(t.name) || (/bet/i.test(t.name) && t.name !== 'sports_best_bets')), 'there is no save tool');
ok(/Read-only\.$/.test(TOOLS.find((t) => t.name === 'sports_best_bets')?.description || ''), 'sports_best_bets says it is read-only');

// --- reads -----------------------------------------------------------------------
const board = await tool('sports_list_games', { sport: 'nba', time_zone: 'America/New_York' });
eq([board.isError, board.structuredContent.access, board.structuredContent.ai_calls], [false, 'owner', 0]);
const B = board.structuredContent.results;
ok(B.window.time_zone === 'America/New_York' && B.games.some((g) => g.game_id === 'mnext1'), 'today’s games in the chosen zone, with ids');
eq(board.structuredContent.as_of, '2026-01-15T10:00:00Z', 'as_of is the league’s last data run');
const gsStar = L.truth.find((p) => p.team === 'gs' && p.minutes === 34), bosStar = L.truth.find((p) => p.team === 'bos' && p.minutes === 34);
const gsSecond = L.truth.find((p) => p.team === 'gs' && p.minutes === 31);
const found = await tool('sports_find_players', { sport: 'nba', name: gsStar.name.split(' ').slice(0, 2).join(' ').toLowerCase() });
ok(found.structuredContent.results.players.some((p) => p.player_id === gsStar.player_id), 'finds a player by name');
ok((await tool('sports_find_players', { sport: 'nba', name: 'zzzz' })).structuredContent.warnings.some((w) => /NO_MATCH/.test(w)), 'no match is said');
const game = await tool('sports_get_game', { sport: 'nba', game_id: 'mnext1' });
ok(game.structuredContent.results.game.game_id === 'mnext1' && game.structuredContent.results.teams, 'one game with its teams');
const gamePlayers = Object.values(game.structuredContent.results.teams).flatMap((t) => t.players);
ok(gamePlayers.length > 0 && gamePlayers.every((p) => !('recent' in p) && !('recent_games' in p) && !('summaries' in p) && typeof p.average.points === 'number' && typeof p.last5.points === 'number' && p.stat_games.points > 0), 'the page’s chart values stay off the MCP; averages stay as numbers');
eq(JSON.parse((await tool('sports_get_game', { sport: 'nba', game_id: 'nope' })).content[0].text).error.code, 'NOT_FOUND');
eq(game.structuredContent.results.shown_stats, ['minutes', 'points', 'rebounds', 'assists', 'threes', 'steals', 'blocks', 'turnovers'], 'averages of the main stats by default');
ok(gamePlayers.every((p) => Object.keys(p.average).every((st) => game.structuredContent.results.shown_stats.includes(st))), 'and nothing else');
const comboGame = (await tool('sports_get_game', { sport: 'nba', game_id: 'mnext1', stats: ['pts_reb', 'fantasy'] })).structuredContent.results;
const comboPlayer = Object.values(comboGame.teams).flatMap((t) => t.players)[0];
eq(Object.keys(comboPlayer.average), ['pts_reb', 'fantasy'], 'or the stats asked for, combos included');
ok(comboPlayer.stat_games.pts_reb > 0 && typeof comboPlayer.average.pts_reb === 'number', 'combo averages come from the stored rows');
ok(!JSON.stringify(comboGame).includes('object with'), 'nothing is cut by the size limit');
const GM = game.structuredContent.results.matchup, gTeams = Object.keys(GM.teams);
ok(GM.teams_ranked > 0 && gTeams.length === 2 && gTeams.every((t) => GM.teams[t] && typeof GM.teams[t].rank.win_pct === 'number'), 'the matchup: both teams with league ranks');
ok(gTeams.every((t) => typeof GM.stats[t].allowed.points === 'number' && Number.isInteger(GM.allowed_by_rank[t].G.points)), 'what each defense allows, with ranks by position');
ok(Object.keys(GM.stats[gTeams[0]].for).every((st) => game.structuredContent.results.shown_stats.includes(st)), 'matchup stats follow the shown stats');
ok(Array.isArray(GM.meetings) && GM.meeting_summary.games === GM.meetings.length, 'and the stored meetings');
ok(gamePlayers.every((p) => Number.isInteger(p.vs_opp_games) && typeof p.vs_opp_avg === 'object'), 'each player’s games against this opponent');
ok(!JSON.stringify(game.structuredContent).includes('object with'), 'the default game view is not cut either');
eq(JSON.parse((await tool('sports_get_game', { sport: 'nba', game_id: 'mnext1', stats: ['passing_yards'] })).content[0].text).error.code, 'INVALID_INPUT', 'stats from the other league are refused');
const player = await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, games: 5 });
const P = player.structuredContent.results;
eq([P.next_game.game_id, P.games.length, P.forecast.forecasts.points.status], ['mnext1', 5, 'ok'], 'log, next game and its forecast');
ok(!/\[omitted|object with|more keys/.test(JSON.stringify(P)), 'the player view is not cut by the size limit');
{
  // 20 / 50-game windows (2026-12-07): the averages carry them, and a log
  // longer than the 40-game default comes back in one call.
  ok(['last5', 'last10', 'last20', 'last50'].every((k) => k in P.summaries.points), 'the averages carry last 20 and last 50');
  const deepLog = (await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, games: 100 })).structuredContent.results;
  const played = deepLog.games.filter((x) => x.played && typeof x.stats.points === 'number').map((x) => x.stats.points);
  ok(deepLog.games.length > 5 && played.length === P.summaries.points.games, 'games: 100 returns every stored game here: ' + deepLog.games.length);
  ok(deepLog.games.every((x) => !('season_type' in x) && Object.values(x.stats).every((v) => v != null)), 'a long log leaves out empty fields');
  const two = (await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, games: 60, stats: ['points'] })).structuredContent;
  ok(two.results.games.length === 60 && two.results.games.every((x) => Object.keys(x.stats).join() === 'points' || (!x.played && !Object.keys(x.stats).length)) && !two.warnings.some((w) => /TRIMMED|LONG_LOG/.test(w)), 'stats: keeps only the named stats in each game, 60 games, not trimmed');
  eq(P.summaries.points.last20, Math.round(played.slice(0, 20).reduce((a, b) => a + b, 0) / Math.min(20, played.length) * 10) / 10, 'last20 is the mean of the 20 latest played games');
}
ok(typeof P.games[0].stats.pts_reb === 'number' && typeof P.summaries.pts_reb.average === 'number' && P.summaries.fantasy.average === null, 'the log carries combos (fantasy needs assists, which this made-up league has none of)');
// Live context on the player: the injury report and every book line with the model beside it.
eq([P.availability.status, P.availability.unsure, P.availability.teammates_out], ['Questionable', true, ['Some Teammate', gsSecond.name]], 'the player carries the injury report');
// Teammates out: only the stored regular counts (Some Teammate is not in the store).
const tPts = P.forecast?.forecasts?.points?.teammates_out;
ok(tPts && tPts.minutes > 25 && tPts.minutes < 40, 'the player forecast counts the doubtful regular’s minutes: ' + JSON.stringify(tPts));
eq(tPts.applied, (model.context.absence?.points?.beta || 0) > 0, 'and raises it only when the check found a lift');
eq(P.book_lines.map((b) => [b.stat, b.threshold, b.book_over, b.books]), [['points', 15.5, 0.7, 3], ['points', 17.5, 0.5, 3]], 'every book line for the next game, median no-vig over chance');
ok(P.book_lines.every((b) => typeof b.model_over === 'number' && b.model_over > 0 && b.model_over < 1 && Math.abs(b.gap - (b.model_over - b.book_over)) < 1e-4), 'the model’s over chance sits beside each book line');
ok(player.structuredContent.warnings.some((w) => /INJURY: listed Questionable/.test(w)), 'an injury listing is a warning');
// Splits: the player page's Vs teams, Seasons and Splits views as numbers.
const SP = P.splits;
ok(SP && SP.games_used > 5 && SP.all.games === SP.games_used && SP.home.games + SP.away.games === SP.games_used, 'splits: overall, home and away add up');
ok(SP.stats.includes('points') && typeof SP.all.avg.points === 'number' && SP.by_season.length >= 1 && SP.by_season.reduce((a, x) => a + x.games, 0) === SP.games_used, 'by season covers every played game');
ok(SP.by_opponent.length >= 1 && SP.by_opponent.every((o) => o.games >= 1 && typeof o.avg.points === 'number' && /^\d{4}-\d{2}-\d{2}$/.test(o.last_date)), 'by opponent, with the last meeting');
ok(SP.team_won.games + SP.team_lost.games <= SP.games_used && 'back_to_back' in SP.rest && 'favored' in SP, 'by result, rest and the spread');
ok(SP.games_used <= P.total_games && /the newest \d+/.test(SP.note) && !/object with|more keys/.test(JSON.stringify(SP)), 'splits say how many games they cover, uncut by the size limit');

// --- evaluate: the same answer as the Pick Builder ---------------------------------
const legs = [
  { sport: 'nba', player_id: gsStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 15.5, chance: 0.55 },
  { sport: 'nba', player_id: bosStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 15.5, chance: 0.5 },
];
const ev = await tool('sports_evaluate_entry', { legs, operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } });
const E = ev.structuredContent.results;
{ // A lineup the client knows rides the pick into the model and the Pick Builder link.
  const evS = (await tool('sports_evaluate_entry', { legs: [{ ...legs[0], starting: false }, legs[1]], operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } })).structuredContent;
  eq(evS.results.legs[0].model.lineup?.starting ?? null, evS.results.legs[0].model.status === 'ok' ? false : null, 'the model read shows the given lineup');
  ok(/entry=/.test(evS.results.pick_builder_link), 'still returns the link');
  const evStr = (await tool('sports_evaluate_entry', { legs: [{ ...legs[0], starting: 'false' }, legs[1]], operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } })).structuredContent;
  eq(evStr.results?.legs?.[0]?.model?.lineup?.starting ?? 'refused', evStr.results ? false : 'refused', 'a loosely typed "false" means off the bench (or is refused, never read as starting)');
  const pl = (await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, starting: true })).structuredContent;
  ok(pl.results.forecast == null || Object.values(pl.results.forecast.forecasts).every((f) => f.status !== 'ok' || f.lineup?.starting === true), 'sports_get_player passes starting to the forecast');
}
const siteRes = mkRes();
await handleSportsRequest({ method: 'POST', headers: { origin: ORIGIN, host: HOST, 'x-forwarded-proto': 'https' }, query: { sports: 'evaluate' }, body: { legs: legs.map(({ chance, ...l }) => ({ ...l, probability: chance })), operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } } }, siteRes,
  { env: ENV, getSession: async () => ({ sub: 'owner-sub', tr: true, tp: true }), store: { ...store, withLease: undefined }, now: () => NOW, loadPropSources: fakeSources });
const S = siteRes.body.evaluation;
eq(siteRes.body.legs.map((l) => l.model.probability), E.legs.map((l) => l.model.probability), 'the site and the MCP read the same injury report, so the model chances match');
eq(siteRes.body.legs.map((l) => l.availability.status), E.legs.map((l) => l.availability.status), 'and show the same listings');
eq([E.evaluation.status, E.evaluation.joint_probability, E.evaluation.simulation.seed, E.evaluation.expected_net], [S.status, S.joint_probability, S.simulation.seed, S.expected_net], 'the MCP and the Pick Builder give the same same-game number and seed');
eq(E.evaluation.status, 'joint_estimate');
// Good or bad at these chances: the same read as the Pick Builder, repeated as a warning.
const evKey = (c) => [c.verdict, c.reason, c.expected_roi, c.roi_range, c.weak_picks.map((w) => w.pick)];
eq(evKey(E.evaluation.ev_check), evKey(S.ev_check), 'the MCP and the Pick Builder give the same expected-value read (the MCP rounds the long decimals)');
eq([E.evaluation.ev_check.verdict, E.evaluation.ev_check.expected_roi, E.evaluation.ev_check.chances_from], ['negative_ev', E.evaluation.expected_roi, { owner: 2 }], 'a 55% and a 50% pick on a 3x power play lose money');
ok(E.evaluation.expected_roi < 0 && E.evaluation.ev_check.roi_range.high < 0, 'below 0 across the whole same-game range too');
ok(ev.structuredContent.warnings.some((w) => w === 'NEGATIVE_EV: ' + E.evaluation.ev_check.reason) && /loses about \d+\.\d% of the stake/.test(E.evaluation.ev_check.reason), 'and the warning says so: ' + E.evaluation.ev_check.reason);
eq(E.evaluation.ev_check.weak_picks.map((w) => w.pick), [1, 2], 'both picks sit under the square root of 1/3 each pick needs');
eq(E.legs.map((l) => [l.chance, l.chance_source]), [[0.55, 'owner'], [0.5, 'owner']], 'chances given are the owner’s');
ok(E.pick_builder_link.startsWith(ORIGIN + '/?tab=sports-pick-builder&entry='), 'returns a Pick Builder link: ' + E.pick_builder_link.slice(0, 80));
const pre = decodePrefill(E.pick_builder_link.split('entry=')[1]);
eq([pre.operator, pre.format, pre.stake, pre.payouts, pre.legs.map((l) => [l.player_id, l.game_id, l.stat, l.side, l.threshold])],
  ['prizepicks', 'power', 10, { 2: 3 }, legs.map((l) => [l.player_id, l.game_id, l.stat, l.side, l.threshold])], 'the link fills the same entry');
ok(!JSON.stringify(pre).includes('0.55') && pre.legs.every((l) => !('probability' in l)), 'the link carries no chances');
eq(ev.structuredContent.source.saves, false, 'says it saves nothing');
// The books' price, the injury report and the per-pick breakeven ride along.
const B0 = E.legs[0].book, B1 = E.legs[1].book;
eq([B0.state, B0.chance, B0.book_count, B0.method, B0.vig_method], ['supported', 0.7, 3, 'exact', 'shin'], 'the books’ no-vig price for the same line (median of three)');
eq([B1.state, B1.chance], ['unavailable', null], 'no line posted: no price');
const gap0 = E.legs[0].model.probability - 0.7;
eq(E.legs[0].book_vs_model, { gap: Math.round(gap0 * 10000) / 10000, disagrees: Math.abs(gap0) >= 0.05, leans: gap0 > 0 ? 'model_higher' : 'book_higher' }, 'model against the books');
eq(ev.structuredContent.warnings.some((w) => /BOOK_DISAGREES: Pick 1/.test(w)), Math.abs(gap0) >= 0.05, 'a 5+ point gap is flagged');
ok(ev.structuredContent.warnings.some((w) => /INJURY: Pick 1 .*Questionable/.test(w)) && ev.structuredContent.warnings.some((w) => /TEAMMATES_OUT: Pick 1 .*Some Teammate/.test(w)), 'injury and teammate absences are flagged');
const tNote = ev.structuredContent.warnings.find((w) => /TEAMMATES_OUT: Pick 1/.test(w));
ok(E.legs[0].model.teammates_out?.minutes > 25 && (E.legs[0].model.teammates_out.applied ? /raised its forecast/ : /no reliable lift/).test(tNote), 'the note says what the model did with them: ' + tNote);
ok(!E.legs[1].model.teammates_out, 'the other team has nobody out');
eq(E.legs[1].availability.status, 'not listed');
ok(Math.abs(E.evaluation.breakeven_per_pick - Math.sqrt(1 / 3)) < 1e-6, 'each pick needs the square root of 1/3 on a 2-pick 3x power play');
ok(E.legs[0].hit_history.all.range && E.legs[0].hit_history.all.range.low <= E.legs[0].hit_history.all.range.high, 'hit counts carry a 95% range');
ok(feedCalls.some(([sport, parts]) => sport === 'nba' && parts === 'injuries,reference'), 'the PrizePicks board is not read for this');
// The breakeven multiplier and the per-pick why (owner ask 2026-12-01).
{
  const BM = E.evaluation.breakeven_multiplier;
  ok(BM && BM.status === 'linked' && Math.abs(BM.chance_all_hit - E.evaluation.joint_probability) < 1e-3, 'the breakeven reads the same-game number: ' + JSON.stringify(BM && [BM.status, BM.chance_all_hit]));
  eq(BM.breakeven_multiplier, Math.round(100 / BM.chance_all_hit) / 100, 'breakeven = 1 / chance all hit');
  ok(BM.if_unrelated && BM.if_unrelated.chance_all_hit === 0.275 && BM.worth_it_multiplier > BM.breakeven_multiplier, 'with the unrelated product beside it (55% x 50% = 27.5%) and a margin of safety above');
  eq([BM.offered_multiplier, BM.verdict], [3, BM.breakeven_multiplier > 3 ? 'below_breakeven' : BM.worth_it_multiplier > 3 ? 'thin_edge' : 'worth_it'], 'the 3x payout is judged against both');
  ok(ev.structuredContent.warnings.some((w) => w.startsWith('BREAKEVEN: ') && /Breakeven multiplier: 1 ÷/.test(w)), 'and the warning writes the math out');
  for (const l of E.legs) ok(l.why && ['good', 'thin', 'bad', 'avoid', 'unknown'].includes(l.why.lean) && Array.isArray(l.why.reasons) && l.why.reasons.length >= 1 && typeof l.why.summary === 'string', 'every pick says why it is good or bad: ' + (l.why && l.why.summary));
  ok(E.legs[0].why.reasons.some((r) => r.factor === 'availability') && E.legs[0].why.reasons.some((r) => r.factor === 'books'), 'the injury listing and the books are among the reasons');
}
// Book chances only on request, labeled.
const withBook = (await tool('sports_evaluate_entry', { legs: legs.map(({ chance, ...l }) => l), operator: 'betr', format: 'power', stake: 5, payouts: { 2: 3 }, use_book_chances: true })).structuredContent;
eq(withBook.results.legs.map((l) => [l.chance, l.chance_source]), [[0.7, 'book'], [null, null]], 'use_book_chances copies the exact book price, labeled');
ok(withBook.warnings.some((w) => /NO_CHANCE: 1 pick/.test(w)), 'a pick with no book price is said');
// A feed outage only leaves the live parts out.
feedState = 'down';
const quiet = (await tool('sports_evaluate_entry', { legs, operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } })).structuredContent;
eq([quiet.results.legs[0].book.state, quiet.results.legs[0].availability.state, quiet.results.evaluation.status], ['unavailable', 'unavailable', 'joint_estimate'], 'the entry is still checked');
ok(quiet.warnings.some((w) => /NO_BOOK_PRICES/.test(w)), 'and the missing prices are said');
feedState = 'ok';

// Model chances only on request; the next game when no game id is given.
const bare = await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: gsStar.player_id, stat: 'points', side: 'over', threshold: 15.5 }], operator: 'betr', format: 'power', stake: 5, payouts: { 1: 1.8 } });
const BR = bare.structuredContent;
eq([BR.results.legs[0].game_id, BR.results.legs[0].chance, BR.results.evaluation.status], ['mnext1', null, 'needs_probabilities'], 'no chance is filled in by itself; the next game is used');
ok(BR.warnings.some((w) => /GAME_FROM_SCHEDULE/.test(w)), 'and the fallback game is flagged');
{
  const BB = BR.results.evaluation.breakeven_multiplier;
  const m0 = BR.results.legs[0].model;
  const bk = BR.results.legs[0].book?.chance;
  if (bk > 0 || m0.status === 'ok') {
    const want = bk > 0 ? ['book', bk] : ['model', m0.probability];
    eq([BB.picks[0].source, BB.picks[0].chance, BB.breakeven_multiplier], [...want, Math.round(100 / want[1]) / 100], 'no chance typed: the breakeven still works, from the books’ no-vig chance first, then the model, labeled');
    if (bk > 0 && m0.status === 'ok') eq(BB.picks[0].cautious, Math.round(Math.min(bk, m0.probability, ...(Number.isFinite(m0.tested?.shift) && m0.tested.games >= 30 ? [m0.probability + m0.tested.shift] : [])) * 10000) / 10000, 'the cautious chance is the lowest of the books and the model');
    eq([BB.offered_multiplier, BB.verdict === 'no_payout_given'], [1.8, false], 'and the typed 1.8x is judged');
  } else eq(BB.status, 'needs_chances', 'no chance anywhere: it says what is missing');
}
const withModel = (await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: gsStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 15.5 }], operator: 'betr', format: 'power', stake: 5, payouts: { 1: 1.8 }, use_model_chances: true })).structuredContent.results;
eq([withModel.legs[0].chance, withModel.legs[0].chance_source, withModel.evaluation.status], [withModel.legs[0].model.probability, 'model', 'independence_baseline'], 'use_model_chances copies the model’s chance, labeled');
// A model chance is also priced at how often the model's past calls near it hit.
const WT = withModel.legs[0].model.tested, WC = withModel.evaluation.ev_check;
ok(WT && WT.games >= 30, 'the fixture model has a tested bin for this chance');
ok(Number.isFinite(WT.shift) && Math.abs(WT.shift - (WT.hit - WT.said)) <= 0.15, 'the miss at this chance is read off the reliability curve, near its bin’s: ' + WT.shift + ' vs ' + (WT.hit - WT.said));
eq(WC.at_tested_rates.picks, [{ pick: 1, chance: withModel.legs[0].chance, tested: Math.round((withModel.legs[0].chance + WT.shift) * 10000) / 10000 }], 'the chance moves by the holdout miss at that chance');
near(WC.at_tested_rates.expected_roi, Math.round(((withModel.legs[0].chance + WT.shift) * 1.8 - 1) * 10000) / 10000, 'and the one-pick entry is repriced at that chance', 1e-4);
eq(WC.verdict, WC.expected_roi < 0 ? 'negative_ev' : WC.at_tested_rates.expected_roi < 0 ? 'unsure' : 'positive_ev', 'the verdict reads both');

// Argument checks and owner-fixable errors.
const errCode = async (args) => { const r = await tool('sports_evaluate_entry', args); return r.isError ? JSON.parse(r.content[0].text).error : null; };
eq((await errCode({ legs: [{ ...legs[0], extra: 1 }] })).code, 'INVALID_INPUT', 'unknown leg fields are refused');
eq((await errCode({ legs: [{ ...legs[0], chance: 1.5 }] })).code, 'INVALID_INPUT', 'a chance above 1 is refused');
eq((await errCode({ legs, payouts: { 9: 3 } })).code, 'INVALID_INPUT', 'payout keys are numbers of picks');
eq((await errCode({ legs: Array(7).fill(legs[0]) })).code, 'INVALID_INPUT', 'at most six picks');
const badLine = await errCode({ legs: [{ ...legs[0], threshold: 15.3 }] });
ok(badLine.code === 'INVALID_INPUT' && /whole or half/.test(badLine.message), 'the Pick Builder’s own reasons come through: ' + badLine.message);
eq((await errCode({ legs: [{ ...legs[0], game_id: 'nope' }] })).code, 'INVALID_INPUT', 'an unknown game');
ok(validateArgs(TOOLS.find((t) => t.name === 'sports_evaluate_entry').inputSchema, { legs, use_model_chances: false }), 'a valid entry passes the schema check');
const comboRaw = await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: gsStar.player_id, game_id: 'mnext1', stat: 'pts_reb', side: 'over', threshold: 20.5 }] });
const comboEv = comboRaw.structuredContent.results;
ok(comboEv.legs[0].hit_history.all.games > 0 && comboEv.legs[0].model.status === 'ok' && comboEv.legs[0].model.probability > 0, 'a combo pick gets history and its own forecast (combos are modeled since sports-model-3)');
const fgmEv = (await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: gsStar.player_id, game_id: 'mnext1', stat: 'field_goals_made', side: 'over', threshold: 5.5 }] })).structuredContent.results;
eq(fgmEv.legs[0].model.reason, 'stat', 'a stat with no model says it has no forecast');
ok(E.legs.every((l) => Number.isInteger(l.hit_history.last10.hits) && Number.isInteger(l.hit_history.all.games)), 'history hit counts come through as numbers');
ok(decodePrefill(comboEv.pick_builder_link.split('entry=')[1]).legs[0].stat === 'pts_reb', 'and the Pick Builder link keeps the combo');
eq((await errCode({ legs: [{ ...legs[0], stat: 'goals' }] })).code, 'INVALID_INPUT', 'an unknown stat is refused');

// --- how current the data is, and the game's spread and total (2026-11-11) ---------
eq([P.data_check?.last_update_utc, P.data_check?.stale], ['2026-01-15T10:00:00Z', false], 'the player view says when the data last updated');
ok(!('next_game_lines' in P) && !P.forecast.game_lines, 'no spread or total archived for the game yet: none shown, none assumed');
eq(E.legs.map((l) => l.game_lines), [null, null], 'and none on the picks');
eq(Object.keys(E.data_check), ['nba'], 'evaluate says how current each league in the entry is');
const staleRun = await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id }, { now: NOW + 2 * 86400000 });
ok(staleRun.structuredContent.warnings.some((w) => /STALE_DATA/.test(w)) && staleRun.structuredContent.results.data_check.stale === true, 'two days without a data run is flagged');
// The props scan archives the books' spread and total every half hour.
put('lines', { sport: 'nba', date: '2026-01-15' }, { schema_version: 1, sport: 'nba', date: '2026-01-15', fields: [], lines: [], game_fields: ['total', 'home_margin', 'observed_utc'], games: { mnext1: [228.5, 4.5, QUOTE_AT] } });
const P2 = (await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, games: 5 })).structuredContent.results;
const GL = P2.next_game_lines;
eq([GL?.total, GL?.home_margin, GL?.favorite, GL?.home_team_total, GL?.away_team_total, GL?.source], [228.5, 4.5, 'gs', 116.5, 112, 'sportsbooks'], 'the player view shows the next game’s spread and total');
eq([P2.forecast.game_lines?.total, P2.forecast.game_lines?.team_margin, P2.forecast.game_lines?.team_total], [228.5, 4.5, 116.5], 'and the forecast names the game it assumed');
const E2 = (await tool('sports_evaluate_entry', { legs, operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } })).structuredContent.results;
eq(E2.legs.map((l) => [l.game_lines?.total, l.game_lines?.team_margin, l.game_lines?.team_total, l.game_lines?.source]), [[228.5, 4.5, 116.5, 'sportsbooks'], [228.5, -4.5, 112, 'sportsbooks']], 'each pick carries its team’s side of the spread and total');
eq(E2.legs.map((l) => [l.model.game_lines?.team_total, l.model.game_lines?.applied]), [[116.5, false], [112, false]], 'the forecast says it saw them, and that this model has no tested spread/total input, so it does not use them');
eq(E2.legs.map((l) => l.model.probability), E.legs.map((l) => l.model.probability), 'and its chances are unchanged');
const G2 = (await tool('sports_get_game', { sport: 'nba', game_id: 'mnext1' })).structuredContent.results;
eq([G2.game_lines?.favorite, G2.game_lines?.total], ['gs', 228.5], 'the game view shows them too');

// --- team vs team odds (2026-11-12) ----------------------------------------------------
{
  eq(G2.team_bets?.status, 'not_fitted', 'no team model stored yet: the game view says so');
  const noModel = await tool('sports_team_odds', { sport: 'nba', game_id: 'mnext1' });
  ok(noModel.structuredContent.warnings.some((w) => /NO_FORECAST/.test(w)), 'and the team odds tool too');
  // A season before, so the model has a held-out season to check on.
  const prev = L.games.map((x) => ({ ...x, game_id: 'p' + x.game_id, season: 2024, start_utc: new Date(Date.parse(x.start_utc) - 365 * 86400000).toISOString(), local_date: undefined }));
  const TM = buildTeamModel({ sport: 'nba', games: [...prev, ...L.games], now: NOW });
  put('team-model', { sport: 'nba' }, { schema_version: 1, ...TM });
  feedCalls = [];
  const T = await tool('sports_team_odds', { sport: 'nba', game_id: 'mnext1', bets: [{ market: 'win_by', team: 'gs', line: 20, price: 450 }, { market: 'spread', team: 'bos', line: 4.5 }, { market: 'total', side: 'over', line: 228.5 }, { market: 'win_by', team: 'xx', line: 5 }] });
  ok(!T.isError, 'team odds read: ' + JSON.stringify(T).slice(0, 300));
  const R = T.structuredContent.results;
  eq([R.forecast.mode, R.forecast.market.total, R.forecast.market.home_margin], ['market', 228.5, 4.5], 'starts from the archived spread and total');
  ok(Math.abs(R.forecast.win.home + R.forecast.win.away - 1) < 0.002 && R.forecast.win.home > 0.5, 'the favorite is more likely to win');
  ok(!('pmf' in R.forecast), 'the raw distributions stay on the page');
  eq(R.bets[0].label, 'GS to win by 20+', 'a win-by bet');
  ok(R.bets[0].breakeven > 0.18 && R.bets[0].breakeven < 0.182 && typeof R.bets[0].ev_per_dollar === 'number', 'with breakeven and expected value from +450');
  ok(Math.abs(R.bets[1].chance - (1 - R.ladder.find((x) => x.label === 'GS −4.5').chance)) < 0.001, 'the underdog side of the spread mirrors the favorite');
  ok(T.structuredContent.warnings.some((w) => /^BET_4: team must be/.test(w)), 'a bad bet is named, the rest still priced');
  ok(Object.keys(R.win_by_ladder.gs).length === 30 && R.win_by_ladder.bos['30+'] != null && Math.abs(R.win_by_ladder.gs['1+'] - R.forecast.win.home) <= 0.001, 'win-by ladder (1+ to 30+) starts at the win chance');
  ok(R.teams.gs.rating && R.teams.bos.results.games > 0, 'team ratings and results');
  ok(R.margin_bands && R.margin_bands.bands.gs.length === 5 && R.margin_bands.most_likely && R.margin_bands.range80, 'winning-margin bands, the most likely result and the ranges');
  ok(Math.abs(R.margin_bands.bands.gs.slice(1).reduce((a, b) => a + b.chance, 0) - R.win_by_ladder.gs['6+']) < 0.006, 'bands agree with the win-by ladder');
  eq(R.kalshi, null, 'no Kalshi read stored yet');
  put('kalshi-games', { sport: 'nba' }, { schema_version: 1, sport: 'nba', fetched_utc: new Date(NOW - 3600000).toISOString(), ok: true, games: { mnext1: { home: 'gs', away: 'bos', winner: { gs: 0.62, bos: 0.38 }, win_by: { gs: { '6+': 0.2 } }, url: 'https://kalshi.com/markets/kxnbaspread' } } });
  const TK = await tool('sports_team_odds', { sport: 'nba', game_id: 'mnext1' });
  const K = TK.structuredContent.results.kalshi;
  ok(K && K.winner.gs.kalshi === 0.62 && K.win_by[0].wins_by === '6+' && Math.abs(K.win_by[0].model - R.win_by_ladder.gs['6+']) < 0.002, 'Kalshi prices beside the model at the same threshold');
  ok(TK.structuredContent.warnings.some((w) => /^KALSHI_DISAGREES: GS by 6\+/.test(w)) === (Math.abs(K.win_by[0].gap) >= 0.05), 'a 5-point gap is flagged');
  // Kalshi / Polymarket game lines after fees (venue-games.mjs, 2026-12-10).
  eq(R.venues, null, 'no prediction-market read stored yet');
  const vb = (market, team, line, side, ask, p) => ({ market, team, line, side, p, bid: ask - 0.02, ask, fee: 0.0175, cost: ask + 0.0175, american: -110 });
  put('venue-games', { sport: 'nba' }, { schema_version: 1, version: 'venue-games-1', sport: 'nba', state: 'ok', fetched_utc: new Date(NOW - 1800000).toISOString(), venues: { kalshi: { state: 'ok' } },
    games: { mnext1: { home: 'gs', away: 'bos', start_utc: new Date(NOW + 3600000).toISOString(), venues: {
      kalshi: { tradable: true, url: 'https://kalshi.com/markets/kxnbagame', bets: [vb('moneyline', 'gs', null, null, 0.64, 0.63), vb('moneyline', 'bos', null, null, 0.38, 0.37), vb('spread', 'bos', 4.5, null, 0.5, 0.49), vb('spread', 'gs', -4.5, null, 0.52, 0.51), vb('total', null, 228.5, 'over', 0.5, 0.49), vb('total', null, 228.5, 'under', 0.52, 0.51)] },
      polymarket_intl: { tradable: false, url: 'https://polymarket.com', bets: [vb('spread', 'bos', 4.5, null, 0.45, 0.44)].map((b) => ({ ...b, fee: 0, cost: 0.45 })) } } } } });
  const TV = await tool('sports_team_odds', { sport: 'nba', game_id: 'mnext1', bets: [{ market: 'spread', team: 'bos', line: 4.5 }, { market: 'total', side: 'over', line: 228.5 }] });
  const V = TV.structuredContent.results.venues;
  ok(V && V.venues.kalshi.main.spread.home_line === -4.5 && V.venues.kalshi.model_vs.length === 6 && V.venues.polymarket_intl.tradable === false, 'the venues beside the model: main lines, the reference venue marked');
  const vp = TV.structuredContent.results.bets[0].venue_prices;
  ok(vp.length === 2 && vp[0].venue === 'polymarket_intl' && TV.structuredContent.results.bets[1].venue_prices.length === 1, 'each typed bet carries the venues posting it, cheapest first');
  ok(!TV.structuredContent.warnings.some((w) => /VENUE_STALE/.test(w)), 'a fresh read is not stale');
  ok(R.check.moneyline.n > 0 && ['validated', 'not_validated', 'learning'].includes(R.check.moneyline.status), 'how each market held up');
  ok(T.structuredContent.warnings.some((w) => /WIDTH_UNTESTED/.test(w)), 'NBA market widths are flagged as untested');
  ok(feedCalls.some(([sp, parts]) => sp === 'nba' && /reference/.test(parts) && /game_lines/.test(parts)), 'the live sportsbook read, game lines included, is asked for NBA');
  feedCalls = [];
  await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id });
  ok(feedCalls.length && feedCalls.every(([, parts]) => !/game_lines/.test(parts)), 'the player tool leaves the game-line request out');
  const byTeams = await tool('sports_team_odds', { sport: 'nba', team: 'BOS', opponent: 'gs' });
  eq(byTeams.structuredContent.results.game.game_id, 'mnext1', 'finds the game by team codes');
  ok(byTeams.structuredContent.warnings.some((w) => /GAME_FROM_SCHEDULE/.test(w)), 'and says which game it used');
  eq(JSON.parse((await tool('sports_team_odds', { sport: 'nba', team: 'bos', opponent: 'den' })).content[0].text).error.code, 'NOT_FOUND', 'no meeting stored');
  eq(JSON.parse((await tool('sports_team_odds', { sport: 'nba' })).content[0].text).error.code, 'INVALID_INPUT', 'needs a game or a team');
  const G3 = (await tool('sports_get_game', { sport: 'nba', game_id: 'mnext1' })).structuredContent.results;
  ok(G3.team_bets.status === 'ok' && G3.team_bets.see === 'sports_team_odds' && !G3.team_bets.forecast, 'the game view carries a short team-odds line');
  // The team-bet pricer reads the sport off the game (the soccer draw, the
  // away win chance), so the game view must carry it (found 2026-12-07).
  eq(G3.game.sport, 'nba', 'the game view names its sport');
  const TD = await tool('sports_team_odds', { sport: 'nba', game_id: 'mnext1', bets: [{ market: 'moneyline', team: 'draw' }] });
  ok(TD.structuredContent.results.bets[0].error, 'a draw is still refused outside soccer: ' + JSON.stringify(TD.structuredContent.results.bets[0]).slice(0, 160));
  ok((await ro0.rawGet(sportsKey('team-model', { sport: 'nba' }))) != null, 'the read-only store reads the team model');
  const B2 = (await tool('sports_list_games', { sport: 'nba', time_zone: 'America/New_York' })).structuredContent.results;
  const row = B2.games.find((x) => x.game_id === 'mnext1');
  ok(row.team_win && Math.abs(row.team_win.home + row.team_win.away + row.team_win.tie - 1) < 0.002 && Math.abs(row.team_win.home - R.forecast.win.home) < 1e-9, 'the board carries the same win chance');
  const MC = (await tool('sports_get_model_check', { sport: 'nba' })).structuredContent.results.team_model;
  ok(MC.status === 'ok' && MC.see === 'sports_team_odds' && ['moneyline', 'spread', 'win_by', 'total', 'team_total'].every((k) => MC.markets[k] && Number.isInteger(MC.markets[k].n)), 'the model check lists the team model per kind of bet');
  // Game bets and a sportsbook parlay through the evaluate tool.
  const gbArgs = { legs: [{ kind: 'team', sport: 'nba', game_id: 'mnext1', market: 'spread', team: 'gs', line: -4.5, price: '-110' },
    { kind: 'team', sport: 'nba', game_id: 'mnext1', market: 'total', side: 'over', line: 228.5, price: '1.91' }],
    operator: 'sportsbook', format: 'parlay', stake: 10, use_model_chances: true };
  ok(validateArgs(TOOLS.find((t) => t.name === 'sports_evaluate_entry').inputSchema, gbArgs), 'game bets and prices pass the schema check');
  const GB = await tool('sports_evaluate_entry', gbArgs);
  ok(!GB.isError, 'game bets are evaluated: ' + JSON.stringify(GB).slice(0, 300));
  const GR = GB.structuredContent.results;
  eq(GR.legs.map((l) => [l.kind, l.label]), [['team', 'GS −4.5'], ['team', 'Game total over 228.5']], 'each game bet is named');
  ok(GR.legs.every((l) => l.chance_source === 'model' && l.chance > 0 && l.chance < 1 && l.model.status === 'ok'), 'use_model_chances copies the team model’s chance');
  eq(GR.legs.map((l) => l.odds.price.american), [-110, -110], 'each price is read in every format');
  eq(GR.payouts, { 2: Math.round(1.9091 * 1.91 * 10000) / 10000 }, 'the picks’ odds multiplied');
  ok(['joint_estimate', 'not_calculated'].includes(GR.evaluation.status) && GR.evaluation.odds && GR.evaluation.odds.offered.decimal > 3.6, 'the parlay is priced or says why not, with its odds');
  const gbPre = decodePrefill(GR.pick_builder_link.split('entry=')[1]);
  eq([gbPre.format, gbPre.operator, gbPre.legs[0].kind, gbPre.legs[0].market, gbPre.legs[0].line, gbPre.legs[0].price], ['parlay', 'sportsbook', 'team', 'spread', -4.5, 1.9091], 'the Pick Builder link keeps the game bets and their odds');
  { // Win by 5+ yes and win by 15+ no: a 5-14 point win, priced on one number.
    const yes = { kind: 'team', sport: 'nba', game_id: 'mnext1', market: 'win_by', team: 'gs', line: 5 };
    const RG = (await tool('sports_evaluate_entry', { legs: [yes, { ...yes, line: 15, side: 'under' }], operator: 'kalshi', format: 'parlay', stake: 10, payouts: { 2: 2.5 }, use_model_chances: true })).structuredContent.results;
    const [y5, n15] = RG.legs;
    const y15 = R.win_by_ladder.gs['15+'];
    eq(n15.label, 'GS not to win by 15+', 'the no side is named');
    ok(Math.abs(n15.model.probability - (1 - y15)) < 0.002 && Math.abs(y5.model.probability - R.win_by_ladder.gs['5+']) < 0.002, 'the no side gets the model’s no chance: ' + n15.model.probability + ' vs ' + (1 - y15));
    ok(Math.abs(RG.evaluation.joint_probability - (R.win_by_ladder.gs['5+'] - y15)) < 0.003 && RG.evaluation.shared_numbers.length === 1, 'together they are the 5-14 point stretch: ' + RG.evaluation.joint_probability);
    eq((await errCode({ legs: [{ ...yes, line: 15 }, { ...yes, line: 5, side: 'under' }], payouts: { 2: 3 } })).code, 'INVALID_INPUT', 'win by 15+ and not by 5+ can never both win');
  }
  eq((await errCode({ legs: [{ kind: 'team', sport: 'nba', market: 'moneyline', team: 'gs' }] })).code, 'INVALID_INPUT', 'a game bet needs its game');
  eq((await errCode({ legs: [{ kind: 'team', sport: 'nba', game_id: 'mnext1', market: 'moneyline', team: 'gs', price: 'abc' }], format: 'parlay' })).code, 'INVALID_INPUT', 'a bad price is refused');
}

// --- model check -------------------------------------------------------------------
const mc = (await tool('sports_get_model_check', { sport: 'nba' })).structuredContent.results;
ok(mc.model.stats.points.status && mc.model.links.length > 0 && /stand-in|last-10/.test(mc.model.line_proxy), 'stat checks and same-game links');
eq(mc.journal.summary.entries, 0, 'paper journal totals');
{
  // Soccer: the closing-odds check rides the model check and the team odds.
  const none = (await tool('sports_get_model_check', { sport: 'soccer' })).structuredContent.results;
  eq(none.market_check?.state, 'not_run', 'soccer without a market check says so');
  put('market-check', {}, { version: 'soccer-market-check-1', summary: { state: 'market_better', graded: 41, all: { brier_gap: 0.031, t: 2.6, model: { brier: 0.62 }, market: { brier: 0.589 } }, score_check: { checked: 41, mismatched: 1 } } });
  const sc = await tool('sports_get_model_check', { sport: 'soccer' });
  eq([sc.structuredContent.results.market_check.state, sc.structuredContent.results.market_check.graded], ['market_better', 41], 'soccer model check returns the closing-odds check');
  ok(sc.structuredContent.warnings.some((w) => w.startsWith('MARKET_BETTER')) && sc.structuredContent.warnings.some((w) => w.startsWith('SCORE_MISMATCH')), 'and warns when the market scored better or a score disagrees');
  ok(!('market_check' in mc), 'other leagues carry no soccer check');
  objects.delete(sportsKey('market-check', {}));
}
const nfl = await tool('sports_get_model_check', { sport: 'nfl' });
ok(nfl.structuredContent.results.model === null && nfl.structuredContent.warnings.some((w) => /NO_MODEL|NOT_CONNECTED/.test(w)), 'a league without data says so');

// --- prop record and league stats ---------------------------------------------------
const pr = await tool('sports_get_prop_record', { sport: 'nba', recent: 2 });
ok(!pr.isError, 'prop record reads: ' + JSON.stringify(pr).slice(0, 300));
const PR = pr.structuredContent.results;
eq([PR.total, PR.summary.wins, PR.summary.losses, PR.summary.pending], [3, 1, 1, 1], 'issued props graded against the box scores');
eq(PR.records.map((r) => r.prop_id)[0], 'p-next', 'newest pick first');
eq([PR.records.length, PR.next_offset], [2, 2], 'paged');
ok(PR.by_stat.points && !('snapshot' in PR), 'splits come through; the download snapshot id does not');
ok(PR.summary.win_range && PR.summary.breakeven.rate === 0.57735 && PR.by_stat.points.win_range, 'win range and break-even come through, splits too');
ok(PR.nba_research && 'calibration' in PR.nba_research && !('recent_games' in PR.nba_research), 'NBA carries the books-chance check without its per-game list');
eq((await tool('sports_get_prop_record', { sport: 'nba', recent: 0 })).structuredContent.results.records, [], 'recent 0 gives the totals only');
eq(pr.structuredContent.as_of, '2026-01-15T11:30:00Z', 'dated by the prop record, not the league data run');
ok(PR.records.every((r) => !('evidence' in r) && !('availability' in r) && 'model_probability' in r && 'result' in r), 'list rows are compact');
ok(PR.records.every((r) => r.rules === 'nba-test-1' && 'book_chance' in r && 'book_count' in r), 'list rows name the rule set and the books chance');
ok(!JSON.stringify(PR).includes('object with'), 'the splits are not cut');
const one = (await tool('sports_get_prop_record', { sport: 'nba', prop_id: PR.records[1].prop_id })).structuredContent.results.pick;
ok(one && one.evidence[0].text === 'cleared 7 of 10' && one.result === PR.records[1].result, 'prop_id returns that pick in full');
eq(JSON.parse((await tool('sports_get_prop_record', { sport: 'nba', prop_id: 'nope' })).content[0].text).error.code, 'NOT_FOUND');
const nflPr = (await tool('sports_get_prop_record', { sport: 'nfl' })).structuredContent;
ok(nflPr.warnings.some((w) => /NO_PICKS/.test(w)), 'a league with no issued props says so');
ok(!('nba_research' in nflPr.results), 'NFL has no books-chance block');
ok(nflPr.results.edge?.label === 'No edge' && nflPr.warnings.some((w) => /^NO_EDGE: /.test(w)), 'NFL props carry the no-edge label: ' + JSON.stringify(nflPr.warnings));
ok(!('edge' in PR) && !pr.structuredContent.warnings.some((w) => /NO_EDGE/.test(w)), 'NBA has no NFL edge label');
const lead = await tool('sports_get_league_stats', { sport: 'nba', sort_by: 'points', limit: 5 });
ok(!lead.isError, 'leaders read: ' + JSON.stringify(lead).slice(0, 300));
const LD = lead.structuredContent.results;
eq([LD.sorted_by, LD.window, LD.players.length], ['points', 'season', 5], 'leaders sorted and limited');
ok(LD.players.every((p, i, a) => i === 0 || (a[i - 1].values.points ?? -1) >= (p.values.points ?? -1)), 'highest first');
const denLead = (await tool('sports_get_league_stats', { sport: 'nba', team: 'DEN', window: 'last5' })).structuredContent.results;
ok(denLead.players.length > 0 && denLead.players.every((p) => p.team === 'den') && denLead.window === 'last5', 'one team, last five games');
eq(JSON.parse((await tool('sports_get_league_stats', { sport: 'nba', sort_by: 'passing_yards' })).content[0].text).error.code, 'INVALID_INPUT', 'a stat from the other league is refused');
const teams = await tool('sports_get_league_stats', { sport: 'nba', view: 'teams' });
ok(!teams.isError && Array.isArray(teams.structuredContent.results.teams) && teams.structuredContent.results.teams.length > 0, 'teams view: ' + JSON.stringify(teams).slice(0, 300));
eq(JSON.parse((await tool('sports_get_league_stats', { sport: 'nba', season: 1999 })).content[0].text).error.code, 'NOT_FOUND', 'a season that is not stored');
eq((await tool('sports_get_league_stats', { sport: 'nba', season: 2025, view: 'teams' })).structuredContent.results.season, 2025, 'a stored season by number');
const T1 = (await tool('sports_get_league_stats', { sport: 'nba', view: 'teams', limit: 3 })).structuredContent.results;
const T2 = (await tool('sports_get_league_stats', { sport: 'nba', view: 'teams', limit: 3, offset: T1.next_offset })).structuredContent.results;
ok(T1.teams.length === 3 && T1.total > 3 && T2.offset === 3 && T2.teams[0].team !== T1.teams[0].team, 'teams page with limit and offset');
eq((await tool('sports_get_league_stats', { sport: 'nba', view: 'teams', team: 'GS' })).structuredContent.results.teams.map((t) => t.team), ['gs'], 'one team');
const most = Math.max(...LD.players.map((p) => p.games));
const veterans = (await tool('sports_get_league_stats', { sport: 'nba', min_games: most, limit: 10 })).structuredContent.results;
const everyone = (await tool('sports_get_league_stats', { sport: 'nba', limit: 10 })).structuredContent.results;
ok(veterans.players.length > 0 && veterans.players.every((p) => p.games >= most) && veterans.total < everyone.total, 'min_games filters leaders');
eq((await tool('sports_get_league_stats', { sport: 'nba', min_games: 200 })).structuredContent.results.players, [], 'and can filter everyone out');

// --- NFL: official injury report, roster status, team change, spread and total ------
{
  const { NFL_SOURCE, NFLVERSE_URLS } = await import('../lib/sports/nflverse.mjs');
  const { ingestLeague } = await import('../lib/sports/ingest.mjs');
  const F = await import('./fixtures/sports-nfl.mjs');
  const files = new Map([[NFLVERSE_URLS.games, F.GAMES], [NFLVERSE_URLS.players, F.PLAYERS], [NFLVERSE_URLS.weekly(2025), F.WEEK_2025], [NFLVERSE_URLS.weekly(2026), F.WEEK_2026],
    [NFLVERSE_URLS.snaps(2026), F.SNAPS_2026], [NFLVERSE_URLS.injuries(2026), F.INJURIES_2026]]);
  const NFL_NOW = Date.parse('2026-11-02T18:00:00Z');
  await ingestLeague({ adapter: NFL_SOURCE, store: { backend: 'mem', rawGet: store.rawGet, rawPut: async (k, v) => { objects.set(k, String(v)); } }, fetchText: async (u) => files.get(u) ?? null, now: NFL_NOW });
  const edit = (kind, fn) => { const k = sportsKey(kind, { sport: 'nfl' }); objects.set(k, JSON.stringify(fn(JSON.parse(objects.get(k))))); };
  edit('injuries', (r) => ({ ...r, reports: [...r.reports, { player_id: '00-0006', name: 'Patrick Mahomes', team: 'kc', position: 'QB', game_status: 'Questionable', injury: 'Ankle', practice: 'Limited Participation in Practice' }] }));
  edit('players', (r) => ({ ...r, players: r.players.map((p) => (p.player_id === '00-0003' ? { ...p, status: 'RES' } : p.player_id === '00-0007' ? { ...p, team: 'den' } : p)) }));
  const at = { now: NFL_NOW };
  const mah = (await tool('sports_get_player', { sport: 'nfl', player_id: '00-0006' }, at)).structuredContent;
  eq([mah.results.next_game.game_id, mah.results.availability.official?.week, mah.results.availability.official?.game_status, mah.results.availability.unsure], ['2026_09_den_kc', 9, 'Questionable', true], 'NFL: the official week 9 report for his next game');
  ok(mah.warnings.some((w) => /^OFFICIAL_REPORT: Questionable on the NFL's week 9 injury report \(Ankle\); practice: Limited/.test(w)), 'and it is a warning: ' + mah.warnings.join(' | '));
  const NL = mah.results.next_game_lines;
  eq([NL?.total, NL?.home_margin, NL?.favorite, NL?.home_team_total, NL?.away_team_total, NL?.source], [44.5, 3.5, 'kc', 24, 20.5, 'nflverse'], 'NFL: the schedule’s spread and total');
  eq(mah.results.data_check?.official_injury_report_week, 9, 'the data check names the report week');
  ok(mah.results.games.every((g) => 'snaps' in g && 'snap_pct' in g), 'NFL logs carry snaps');
  ok('advanced' in mah.results && 'depth_chart' in mah.results, 'NFL: the advanced read-out and depth chart ride the player read (null without the columns)');
  ok(!mah.warnings.some((w) => /^DEPTH_CHART/.test(w)), 'no depth-chart warning without a chart');
  const kelce = (await tool('sports_get_player', { sport: 'nfl', player_id: '00-0003' }, at)).structuredContent;
  eq([kelce.results.availability.roster_status?.code, kelce.results.availability.out], ['RES', true], 'NFL: a player on injured reserve is marked out');
  ok(kelce.warnings.some((w) => /^ROSTER: on the injured reserve \(RES\)/.test(w)), 'and it is said');
  ok(!kelce.warnings.some((w) => /OFFICIAL_REPORT/.test(w)), 'last week’s report is not this week’s');
  const rookie = (await tool('sports_get_player', { sport: 'nfl', player_id: '00-0007' }, at)).structuredContent;
  ok(rookie.warnings.some((w) => /^TEAM_CHANGED: the roster file lists DEN, but the last stored game was with KC/.test(w)), 'NFL: a trade shows in the roster file before his first game with the new team');
  eq(rookie.results.games[0].zero_stat_game, true, 'and his snaps-only game is in the log');
  const nflEv = (await tool('sports_evaluate_entry', { legs: [
    { sport: 'nfl', player_id: '00-0006', game_id: '2026_09_den_kc', stat: 'passing_yards', side: 'over', threshold: 240.5, chance: 0.5 },
    { sport: 'nfl', player_id: '00-0007', game_id: '2026_09_den_kc', stat: 'receiving_yards', side: 'over', threshold: 10.5, chance: 0.5 },
  ], operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } }, at)).structuredContent;
  eq([nflEv.results.legs[0].game_lines?.total, nflEv.results.legs[0].game_lines?.team_margin, nflEv.results.legs[0].game_lines?.team_total, nflEv.results.legs[1].game_lines?.team_margin], [44.5, 3.5, 24, -3.5], 'evaluate: an NFL pick’s spread and total come from the schedule, from his team’s side');
  eq([nflEv.results.legs[0].availability.official?.game_status, nflEv.results.legs[1].team], ['Questionable', 'den'], 'evaluate reads the same official report, and the new team');
  ok(nflEv.warnings.some((w) => /^OFFICIAL_REPORT: Pick 1 \(Patrick Mahomes over 240.5 passing_yards\): Questionable/.test(w)), 'evaluate: the official report is a warning per pick: ' + nflEv.warnings.join(' | '));
  eq(nflEv.results.legs[1].model?.reason, 'team_changed', 'a moved player gets no forecast from his old role');
  ok(nflEv.warnings.some((w) => /^TEAM_CHANGED: pick 2 \(Rookie Receiver\)/.test(w)), 'and it is said');
  // Game day (2026-12-07): the schedule's odds, the official report, the kickoff weather with the measured table.
  const gd = (await tool('sports_game_day', { sport: 'nfl', date: '2026-11-05' }, at)).structuredContent;
  const GD = gd.results.report?.[0];
  ok(GD && GD.matchup === 'DEN @ KC' && GD.start_et && /ET$/.test(GD.start_et), 'game day: the NFL game, start time in ET: ' + JSON.stringify(gd.results.games));
  eq([GD.odds.moneyline.kc.american, GD.odds.moneyline.den.american, GD.odds.spread.line, GD.odds.total.line], ['+130', '-150', 'KC -3.5', 44.5], 'game day: posted moneylines, spread and total');
  ok(GD.odds.moneyline.den.books_no_vig > 0.55 && GD.odds.moneyline.den.books_fair === '-140' && GD.odds.moneyline.kc.model == null && GD.odds.model_status !== 'ok' && GD.reasons.odds.some((x) => x === 'DEN favored: books 58.3% to win (-150).') && GD.odds.spread.books_home_cover === 0.5, 'game day: the books\u2019 no-vig chances from the posted prices when the team model has no forecast: ' + GD.reasons.odds.join(' | '));
  ok(!GD.reasons.odds.some((x) => /model \?/.test(x)), 'game day: no "model ?" placeholder');
  ok(GD.odds.lean === null && GD.reasons.odds.some((x) => /^No lean: the team model has no forecast/.test(x)), 'game day: no lean without a model forecast');
  ok(GD.availability.kc.questionable.some((r) => r.name === 'Patrick Mahomes' && r.source === 'NFL official report') && GD.reasons.availability.some((x) => /KC questionable: .*Patrick Mahomes/.test(x)), 'game day: the official report names who is in doubt');
  ok(GD.weather.where === 'outdoors' && GD.weather.wind_mph === 17 && GD.reasons.weather.some((x) => /15 to 20 mph wind finished [\d.]+ points (under|over)/.test(x)) && GD.reasons.weather.some((x) => /snow/.test(x)) && weatherCalls >= 1, 'game day: kickoff weather with the measured wind table: ' + GD.reasons.weather.join(' | '));
  ok(GD.reasons.teams.some((x) => /^Rest: DEN \d+ days/.test(x)), 'game day: rest');
  ok(gd.results.share_text.startsWith('NFL game day, 2026-11-05') && gd.results.share_text.includes('DEN @ KC') && /only bet what you can afford to lose/.test(gd.results.share_text) && gd.ai_calls === 0, 'game day: a plain report to paste, no AI');
  // Tracked game-day weather (2026-12-11): the hourly scan's record feeds sports_weather, get_game, team_odds and game day.
  put('weather', { sport: 'nfl' }, { schema_version: 1, sport: 'nfl', updated_at: '2026-11-02T17:30:00Z', graded: [], games: { '2026_09_den_kc': {
    game_id: '2026_09_den_kc', sport: 'nfl', start_utc: '2026-11-06T01:15:00Z', home_team: 'kc', away_team: 'den', venue: 'Field', total_line: 44.5,
    site: { lat: 39.049, lon: -94.484, how: 'stadium', roof: 'outdoors', us: true }, read_at: '2026-11-02T17:30:00Z',
    now: { rain_chance: 80, precip_in: 0.3, snow_in: 0, wind_mph: 12, gust_mph: 20, temp_f: 41, feels_f: 35, condition: 'rain', level: 'wet', flags: { wet: true }, agreement: 'agree', spread: 10,
      sources: { rain: [{ src: 'open-meteo', chance: 75 }, { src: 'nws', chance: 85 }] } },
    alerts: [{ event: 'Flood Watch', severity: 'Moderate', ends: '2026-11-06T06:00:00Z' }],
  } } });
  const wxv = (await tool('sports_weather', { sport: 'nfl', game_id: '2026_09_den_kc' }, at)).structuredContent;
  ok(wxv.results.state === 'ok' && wxv.results.game?.game_id === '2026_09_den_kc' && wxv.results.weather?.forecast?.rain_chance === 80 && wxv.results.weather.weather_total?.adjusted_total === 42.3 && wxv.warnings.some((w) => /^ALERT: /.test(w)), 'sports_weather: the tracked read, the Flood Watch and the weather-adjusted total: ' + JSON.stringify(wxv.results).slice(0, 400) + ' ' + wxv.warnings.join(' | '));
  ok(Array.isArray(wxv.results.teams) && wxv.results.teams.map((t) => t.team).join() === 'den,kc' && wxv.results.teams.every((t) => t.splits), 'sports_weather: both teams\u2019 weather splits');
  ok(wxv.ai_calls === 0, 'sports_weather: no AI');
  const wxg = (await tool('sports_get_game', { sport: 'nfl', game_id: '2026_09_den_kc' }, at)).structuredContent.results;
  ok(wxg.weather?.state === 'ok' && wxg.weather.forecast.rain_chance === 80 && wxg.weather.teams?.length === 2 && wxg.weather.read.some((x) => /^Rain: \d+ outdoor games/.test(x)), 'sports_get_game: the game carries its weather and the rain history');
  const wxo = (await tool('sports_team_odds', { sport: 'nfl', game_id: '2026_09_den_kc' }, at)).structuredContent;
  ok(wxo.results.weather?.tag && /rain 80%/.test(wxo.results.weather.tag.text) && wxo.warnings.some((w) => /^WEATHER: /.test(w)), 'sports_team_odds: a weather block and warning: ' + JSON.stringify(wxo.results.weather).slice(0, 300));
  const calls0 = weatherCalls;
  const gdw = (await tool('sports_game_day', { sport: 'nfl', date: '2026-11-05' }, at)).structuredContent;
  ok(gdw.results.report[0].weather.tracked === true && gdw.results.report[0].weather.rain_chance === 80 && gdw.results.sources.weather === 'tracked' && gdw.results.sources.weather_tracked === 1 && weatherCalls === calls0, 'game day: a tracked game uses the record and makes no weather call: ' + JSON.stringify(gdw.results.report[0].weather).slice(0, 300));
  ok(gdw.warnings.some((w) => /^WEATHER: /.test(w)) && /Flood Watch|Rain:/.test(gdw.results.share_text), 'game day: the weather warning and the rain lines in the text');
  eq((await tool('sports_weather', { sport: 'nfl', game_id: '2026_09_den_kc' }, { ...at, env: { SPORTS_WEATHER: '0' } })).structuredContent.results.state, 'off', 'sports_weather: the switch turns it off');
  eq((await tool('sports_weather', { sport: 'nba' }, at)).structuredContent.results.state, 'indoors', 'sports_weather: the NBA is indoors');
  ok((await tool('sports_get_game', { sport: 'nfl', game_id: '2026_09_den_kc' }, { ...at, env: { SPORTS_WEATHER: '0' } })).structuredContent.results.weather == null, 'sports_get_game: no weather with the switch off');
}


// --- the second set of tools (2026-12-02) -----------------------------------------------
{
  feedLines = true;
  const bd = (await tool('sports_get_board', { sport: 'nba' })).structuredContent;
  const BL = bd.results.lines;
  ok(bd.results.sources.lines === 'ok' && BL.length >= 6, 'board: current lines matched to stored players: ' + BL.length + ' ' + JSON.stringify(bd.results.games));
  // The site's Props board reads the same rows (2026-12-13): each line carries the
  // player's average over the hit-rate games, and both sides merge into one row.
  ok(BL.every((l) => 'avg_last10' in l) && BL.some((l) => typeof l.avg_last10 === 'number'), 'board: each line carries the last-10 average');
  const PB = linesBoardView({ sources: bd.results.sources, games: bd.results.games, candidates: BL, stars_missing: [] }, { sport: 'nba', now: NOW });
  ok(PB.state === 'ok' && PB.rows.length > 0 && PB.rows.length <= BL.length && PB.rows.every((r) => r.over || r.under), 'board: the Props board view merges the live rows: ' + PB.rows.length);
  const qLines = BL.filter((l) => l.player_id === gsStar.player_id);
  ok(qLines.length >= 1 && qLines.every((l) => l.availability?.state === 'questionable' && l.availability.status === 'Questionable'), 'board: a questionable player\'s lines are shown, tagged (2026-12-11: a day-to-day star had none): ' + JSON.stringify(qLines.map((l) => l.availability)));
  ok(bd.warnings.some((w) => /^QUESTIONABLE: \d+ line\(s\).*questionable/.test(w) && w.includes(gsStar.name)), 'board: a QUESTIONABLE warning names him');
  ok(bd.results.games.every((g) => g.questionable_players?.includes(gsStar.name) && !('availability_unresolved_or_out' in (g.skipped || {}))), 'board: each game counts its questionable players: ' + JSON.stringify(bd.results.games.map((g) => g.skipped)));
  ok(BL.filter((l) => l.player_id !== gsStar.player_id).every((l) => !l.availability), 'board: a cleared player carries no availability tag');
  const appLine = BL.find((l) => l.player_name === 'BOS Player 1' && l.side === 'over');
  ok(bd.results.sources.pickem_apps === 'ok' && appLine?.pickem_apps?.length === 1 && appLine.pickem_apps[0].app === 'sleeper' && appLine.pickem_apps[0].line === 13.5 && appLine.pickem_apps[0].vs_prizepicks === 1 && appLine.pickem_apps[0].over_multiplier === 1.8, 'board: a pick\'em app line rides the PrizePicks line (Sleeper 13.5, 1.8x): ' + JSON.stringify(appLine?.pickem_apps));
  ok(BL.filter((l) => l.player_name !== 'BOS Player 1').every((l) => !l.pickem_apps), 'board: no app line where no app posts one');
  ok(bd.results.stars_without_lines?.length === 1 && bd.results.stars_without_lines[0].name === 'BOS Player 3' && bd.results.stars_without_lines[0].reason === 'no_line' && bd.warnings.some((w) => /^STAR_NO_LINES: BOS Player 3 \(BOS\) has no line on the board: PrizePicks has no line/.test(w)), 'board: a 28+ minute regular with no line is flagged STAR_NO_LINES');
  ok(!bd.results.stars_without_lines.some((x) => x.player_id === gsStar.player_id || x.player_id === bosStar.player_id), 'board: stars with lines (questionable included) are not flagged');
  ok(BL.every((l) => ['hit_last5', 'hit_last10', 'hit_last20', 'hit_last50'].every((k) => k in l) && /^\d+\/\d+$/.test(l.hit_last50) && +l.hit_last50.split('/')[1] >= +l.hit_last20.split('/')[1]), 'board: hit counts over 5, 10, 20 and 50 games');
  ok(BL.every((l) => l.game_id === 'mnext1' && ['over', 'under'].includes(l.side) && (l.model_chance == null || (l.model_chance > 0 && l.model_chance < 1))), 'board: each line with the model chance');
  const sorted = BL.map((l) => (l.book_chance ?? l.model_chance ?? -1));
  ok(sorted.every((v, i) => i === 0 || sorted[i - 1] >= v), 'board: sorted by the best chance');
  eq((await tool('sports_get_board', { sport: 'nba', side: 'under', limit: 3 })).structuredContent.results.lines.map((l) => l.side), ['under', 'under', 'under'], 'board: filters and limit');
  const be = (await tool('sports_build_entry', { sport: 'nba', picks: 2, format: 'power', payouts: { 2: 3 }, chance_source: 'book', allow_same_game: true })).structuredContent;
  const BE = be.results.entries;
  ok(BE.length >= 1 && BE.every((e) => e.picks.length === 2 && new Set(e.picks.map((x) => x.player_id)).size === 2 && /entry=/.test(e.pick_builder_link)), 'build: entries of two different players with a Pick Builder link');
  ok(BE.every((e) => e.picks.every((x) => x.chance_source === 'book' && x.book_chance === x.chance)), 'build: book chances as asked');
  ok(BE.every((e) => e.picks.every((x) => x.player_id !== gsStar.player_id)) && be.warnings.some((w) => /^QUESTIONABLE_LEFT_OUT: .*/.test(w) && w.includes(gsStar.name)), 'build: a questionable player is left out of entries, with a warning');
  ok(BL.some((l) => l.book_chance != null && l.book_count === 3), 'board: the books’ no-vig chance where they price the line');
  ok(BE.every((e, i) => i === 0 || BE[i - 1].expected_roi_if_unrelated >= e.expected_roi_if_unrelated), 'build: best first');
  ok(BE.every((e) => { const d = decodePrefill(new URL(e.pick_builder_link).searchParams.get('entry')); return d && !JSON.stringify(d).match(/probab|chance/); }), 'build: the link carries no chances');
  ok((await tool('sports_build_entry', { sport: 'nba', picks: 2, format: 'power', payouts: { 2: 3 } })).structuredContent.warnings.some((w) => /NOT_ENOUGH_PICKS/.test(w)), 'build: one game only and no same-game picks means no entry');
  eq(JSON.parse((await tool('sports_build_entry', { sport: 'nba', picks: 3, format: 'power', payouts: { 2: 3 } })).content[0].text).error.code, 'INVALID_INPUT', 'build: the top multiplier is required');
  // Line types: Goblin and Demon lines stay off the board unless asked, and carry their icon.
  ok(!BL.some((l) => l.offer_type !== 'standard'), 'board: Goblins and Demons are left out by default');
  const withTypes = (await tool('sports_get_board', { sport: 'nba', include_goblins: true, include_demons: true, limit: 150 })).structuredContent.results.lines;
  const dem = withTypes.find((l) => l.offer_type === 'demon'), gob = withTypes.find((l) => l.offer_type === 'goblin');
  ok(dem && dem.threshold === 17.5 && dem.line_icon === '😈' && gob && gob.threshold === 9.5 && gob.line_icon === '👺', 'board: a Demon and a Goblin line with their icons: ' + JSON.stringify(withTypes.filter((l) => l.offer_type !== 'standard')));
  ok(!(await tool('sports_get_board', { sport: 'nba', include_goblins: true, limit: 150 })).structuredContent.results.lines.some((l) => l.offer_type === 'demon'), 'board: include_goblins alone keeps Demons out');
  feedLines = false;
}
// --- safe overs (2026-12-07): the over line each player cleared in his last N games --------
{
  const { safeLineFor, lowerRate } = await import('../lib/sports/safe-overs.mjs');
  eq([safeLineFor([4, 5, 6, 4, 7], 5), safeLineFor([4, 5, 6, 4, 7], 3), safeLineFor([23.7, 30], 2), safeLineFor([0, 1], 2), safeLineFor([3], 2), safeLineFor([1, 1], 2)],
    [{ floor: 4, line: 3.5 }, { floor: 5, line: 4.5 }, { floor: 23.7, line: 23.5 }, null, null, { floor: 1, line: 0.5 }], 'safe line: the value N games reached, the .5 line under it');
  ok(lowerRate(10, 10) < 1 && lowerRate(10, 10) > lowerRate(5, 5), 'safe line: a longer clean run counts more');
  feedLines = true;
  const so = (await tool('sports_safe_overs', { sport: 'nba', date: '2026-01-15', all_lines: true })).structuredContent;
  const SO = so.results;
  ok(SO.games.some((x) => x.game_id === 'mnext1') && SO.players.length >= 6, 'safe overs: every player of the day’s game: ' + SO.players.length + ' ' + JSON.stringify(SO.skipped));
  ok(!SO.players.some((x) => x.player_id === gsSecond.player_id) && SO.skipped.out_or_doubtful >= 1, 'safe overs: a doubtful player is left out');
  const star = SO.players.find((x) => x.player_id === gsStar.player_id);
  ok(star && star.status === 'Questionable' && /Ankle/.test(star.availability_risk), 'safe overs: a questionable player stays, flagged');
  ok(SO.players.every((x) => x.best.cleared.last10 === '10/10' && /^over \d+(\.5) /.test(x.take) && x.say.startsWith(x.player + ' (')), 'safe overs: by default every best line was cleared in all 10');
  ok(SO.players.every((x, i) => i === 0 || SO.players[i - 1].best.score >= x.best.score), 'safe overs: best first');
  // Hand check: the best stat's line is the lowest of the last 10 values less 0.5.
  const log = (await tool('sports_get_player', { sport: 'nba', player_id: star.player_id, games: 100 })).structuredContent.results;
  const vals = log.games.filter((x) => x.played && typeof x.stats[star.best.stat] === 'number').map((x) => x.stats[star.best.stat]);
  const low = Math.min(...vals.slice(0, 10));
  eq(star.best.line, Math.ceil(low - 0.5) - 0.5, 'safe overs: the line sits under the lowest of his last 10 (' + star.best.stat + ')');
  eq(star.best.cleared.last50, vals.slice(0, 50).filter((v) => v > star.best.line).length + '/' + Math.min(50, vals.length), 'safe overs: the last-50 count matches his log');
  const pts = [star.best, ...star.other_lines].find((l) => l.stat === 'points');
  ok(pts && pts.prizepicks_line === 15.5 && /^\d+\/10$/.test(pts.cleared_prizepicks_line), 'safe overs: the posted PrizePicks line is shown beside it: ' + JSON.stringify(pts));
  ok(star.also.length === star.other_lines.length && star.also.every((t) => /^over [\d.]+ .+ \(\d+\/\d+, \d+\/\d+, \d+\/\d+, \d+\/\d+/.test(t)), 'safe overs: every other stat in one string');
  ok(so.warnings.some((w) => /^NOT_A_PRICE/.test(w)) && !so.warnings.some((w) => /TRIMMED/.test(w)) && so.ai_calls === 0, 'safe overs: says a safe line is not a price; not trimmed; no AI');
  const page = (await tool('sports_safe_overs', { sport: 'nba', date: '2026-01-15', limit: 2 })).structuredContent;
  const page2 = (await tool('sports_safe_overs', { sport: 'nba', date: '2026-01-15', limit: 2, offset: page.results.next_offset })).structuredContent.results;
  ok(page.results.players.length === 2 && page.results.next_offset === 2 && page.warnings.some((w) => /^MORE_PLAYERS/.test(w)) && page2.players[0].player_id === SO.players[2].player_id, 'safe overs: pages with offset');
  const eight = (await tool('sports_safe_overs', { sport: 'nba', date: '2026-01-15', min_hits: 8, stat: 'points' })).structuredContent.results;
  const e1 = eight.players.find((x) => x.player_id === star.player_id);
  ok(e1 && e1.best.stat === 'points' && e1.best.line >= pts.line && +e1.best.cleared.last10.split('/')[0] >= 8, 'safe overs: 8 of 10 gives a line as high or higher');
  ok((await tool('sports_safe_overs', { sport: 'nba', date: '2026-01-15', team: 'bos' })).structuredContent.results.players.every((x) => x.team === 'bos'), 'safe overs: team filter');
  eq(JSON.parse((await tool('sports_safe_overs', { sport: 'nba', window: 5, min_hits: 6 })).content[0].text).error.code, 'INVALID_INPUT', 'safe overs: min_hits over the window is refused');
  eq(JSON.parse((await tool('sports_safe_overs', { sport: 'nba', stat: 'double_double' })).content[0].text).error.code, 'INVALID_INPUT', 'safe overs: a yes / no milestone has no over line');
  ok((await tool('sports_safe_overs', { sport: 'nba', date: '2026-01-15' })).structuredContent.warnings.some((w) => /^NO_GAMES/.test(w)) === false, 'safe overs: the day has games');
  ok((await tool('sports_safe_overs', { sport: 'nba', date: '2026-03-01' })).structuredContent.warnings.some((w) => /^NO_GAMES/.test(w)), 'safe overs: a day with no games says so');
  // Game day (2026-12-07): the whole report for one game, with reasons.
  const gdn = (await tool('sports_game_day', { sport: 'nba', date: '2026-01-15', overs: 3 })).structuredContent;
  const C = gdn.results.report.find((x) => x.game_id === 'mnext1');
  ok(C && C.player_overs.length === 3 && C.player_overs.every((p) => /^over [\d.]+ /.test(p.take) && p.why.length >= 1 && /^Cleared [\d.]+ in \d+ of his last \d+/.test(p.why[0])), 'game day: the top overs with their reasons: ' + JSON.stringify(C?.player_overs?.[0]));
  ok(!C.player_overs.some((p) => p.player_id === gsSecond.player_id) && C.availability.gs.out.some((r) => r.name === 'Some Teammate') && C.availability.gs.out.some((r) => r.name === gsSecond.name && /doubtful/i.test(r.status)), 'game day: who is out, and out players get no over');
  const flagged = C.player_overs.find((p) => p.player_id === gsStar.player_id);
  ok(!flagged || flagged.why.some((x) => /^Risk: listed Questionable/.test(x)), 'game day: a questionable player carries the risk');
  ok(C.weather.where === 'indoors' && C.odds.moneyline.gs.model > 0 && C.odds.moneyline.gs.american == null, 'game day: NBA indoors; the model\u2019s chance with no posted moneyline');
  ok(gdn.warnings.some((w) => /^NO_BOOK_LINES/.test(w)) && gdn.warnings.some((w) => /^NOT_A_PRICE/.test(w)) && gdn.ai_calls === 0, 'game day: says when the book feed is missing; no AI');
  ok(C.player_overs.some((p) => p.why.some((x) => /allows [\d.]+ .+ a game to (guards|forwards|centers) \(\d+\w\w-most of \d+; league average [\d.]+\)/.test(x))), 'game day: the opponent\u2019s defense by position when stored');
  ok(typeof gdn.results.share_text === 'string' && gdn.results.share_text.includes(C.matchup) && gdn.results.share_text.includes('Player overs'), 'game day: share text');
  ok(gdn.results.share_text.length > 1200 && !gdn.results.share_text.includes('\u2026') && /afford to lose/.test(gdn.results.share_text) && !gdn.warnings.some((w) => /^TRIMMED/.test(w)), 'game day: the share text comes back whole (' + gdn.results.share_text.length + ' characters)');
  const tonly = (await tool('sports_game_day', { sport: 'nba', date: '2026-01-15', text_only: true })).structuredContent.results;
  ok(!('report' in tonly) && tonly.share_text && tonly.games.length >= 1, 'game day: text_only');
  ok((await tool('sports_game_day', { sport: 'nba', date: '2026-03-01' })).structuredContent.warnings.some((w) => /^NO_GAMES/.test(w)), 'game day: a day with no games says so');
  feedLines = false;
}
// Weather and odds helpers (pure).
{
  const W = await import('../lib/sports/weather.mjs');
  const { americanOf } = await import('../lib/sports/prop-sources.mjs');
  const T = (await import('../lib/sports/weather-nfl-totals.mjs')).default;
  eq([americanOf(0.75), americanOf(0.25), americanOf(0.5), americanOf(0.6), americanOf(0)], [-300, 300, -100, -150, null], 'americanOf: chance to American odds');
  eq([W.nflSite({ roof: 'dome', home_team: 'det' }), W.nflSite({ roof: 'outdoors', home_team: 'gb' })?.lat, W.nflSite({ roof: 'outdoors', home_team: 'kc', neutral: true, venue: 'Allianz Arena' })?.lon], [null, 44.5013, 11.6247], 'weather: stadiums, domes and neutral sites');
  const hours = Array.from({ length: 8 }, (_, i) => '2026-12-08T0' + i + ':00');
  const blk = { hourly: { time: hours, temperature_2m: hours.map(() => 30), apparent_temperature: hours.map(() => 20), precipitation_probability: [10, 20, 80, 90, 40, 0, 0, 0], precipitation: [0, 0, 0.1, 0.2, 0.05, 0, 0, 0], snowfall: [0, 0, 1, 2, 0, 0, 0, 0], wind_speed_10m: [5, 9, 12, 16, 11, 3, 3, 3], wind_gusts_10m: [9, 15, 20, 28, 20, 5, 5, 5], weather_code: [3, 3, 71, 75, 61, 0, 0, 0] } };
  const w = W.windowOf(blk, '2026-12-08T02:00:00Z');
  eq([w.temp_f, w.wind_mph, w.gust_mph, w.precip_chance, w.snow_in, w.condition], [30, 16, 28, 90, 3, 'snow'], 'weather: the kickoff window takes the worst hour');
  ok(T.wind.length === 4 && T.wind.every((b) => b.games > 50) && T.outdoors.games > 3000 && T.from === 2010, 'weather: the measured NFL totals table');
  const read = W.weatherRead('nfl', { roof: 'outdoors' }, w, T).read;
  ok(read.some((x) => /15 to 20 mph wind/.test(x)) && /^Snow: \d+ outdoor games with snow/.test(read[1]) && read.some((x) => /did not help/.test(x)), 'weather: the read cites the snow history and the measured wind row, and says player stats ignore it: ' + read.join(' | '));
  eq(W.weatherRead('nfl', { roof: 'dome' }, null, T).where, 'indoors', 'weather: a dome has no read');
  const mlb = W.weatherRead('mlb', {}, { temp_f: 80, wind_mph: 14, wind: 'out', condition: 'Sunny', dome: false });
  ok(/blowing out/.test(mlb.read[0]) && /not measured here/.test(mlb.read[1]), 'weather: MLB wind read, labeled as not measured');
  const { oddsBlock } = await import('../lib/sports/game-day.mjs');
  const game = { home_team: 'aa', away_team: 'bb' };
  const fc = (exp) => ({ win: { home: 0.62, away: 0.38 }, book: { home_win: 0.55, home_cover: 0.5, over: 0.5 }, market: { home_margin: 3, total: 220 }, expected: { home_margin: exp, total: 220, home_points: 111, away_points: 109 } });
  const ladder = [{ market: 'spread', team: 'aa', line: -3, chance: 0.5 }, { market: 'total', line: 220, side: 'over', chance: 0.5 }];
  const own = oddsBlock({ sport: 'nba', game, fc: fc(5), ladder, check: { moneyline: 'validated' } });
  const copy = oddsBlock({ sport: 'nba', game, fc: fc(3), ladder, check: { moneyline: 'validated' } });
  const untested = oddsBlock({ sport: 'nba', game, fc: fc(5), ladder, check: { moneyline: 'not_validated' } });
  ok(own.lean?.bet === 'AA to win' && own.lean.gap_pts === 7, 'odds: a lean where the model holds its own view on a validated market');
  ok(copy.lean === null && copy.read.some((x) => /width of its curve/.test(x)), 'odds: no lean when the model only copies the books\u2019 line');
  ok(untested.lean === null && untested.read.some((x) => /has not passed its check/.test(x)), 'odds: no lean on an untested market');
}
{
  const k0 = await tool('sports_size_entry', { format: 'power', chances: [0.6, 0.6], payouts: { 2: 3 }, bankroll: 1000 });
  const k = k0.structuredContent.results;
  near(k.expected_return_per_dollar, 0.08, 'size: EV of a 60/60 power at 3x', 1e-4);
  near(k.kelly_full, 0.04, 'size: full Kelly (p·b − q)/b = (0.36·2 − 0.64)/2', 2e-3);
  near(k.stake, Math.round(1000 * k.kelly_full * 0.25 * 100) / 100, 'size: quarter Kelly by default', 0.011);
  ok(k.cautious.kelly_full < k.kelly_full, 'size: shaded chances stake less');
  ok((await tool('sports_size_entry', { format: 'power', chances: [0.5, 0.5], payouts: { 2: 3 }, bankroll: 1000 })).structuredContent.warnings.some((w) => /NO_EDGE/.test(w)), 'size: no edge, no stake');
  const fx = (await tool('sports_size_entry', { format: 'flex', chances: [0.6, 0.6, 0.6], payouts: { 3: 3, 2: 1 }, bankroll: 500 })).structuredContent.results;
  ok(fx.outcomes.length === 4 && typeof fx.kelly_full === 'number', 'size: flex outcomes by hits');
  const pa = (await tool('sports_size_entry', { format: 'parlay', chance_all_hit: 0.3, parlay_odds: 4, bankroll: 100 })).structuredContent.results;
  near(pa.kelly_full, (0.3 * 3 - 0.7) / 3, 'size: parlay Kelly', 2e-3);
}
{
  // The payout log: the evaluate calls above logged their payouts, with the
  // players and their lines (Owner, 2026-12-02), never a stake, a typed chance or a game id.
  const raw = objects.get(SPORTS_PREFIX + 'markets/payout-log.json');
  ok(raw && JSON.parse(raw).records.length >= 1, 'payout log: evaluate wrote records');
  const recs = JSON.parse(raw).records;
  ok(recs.every((r) => r.v === 'payout-log-2') && recs.some((r) => r.structure.legs.some((l) => l.kind === 'player' && l.player_id && l.player_name && typeof l.line === 'number' && l.line_type)), 'payout log: player picks keep the player, the line and its line type');
  ok(!/"stake"|"probability"|"chance"|mnext1|"game_id"/.test(raw), 'payout log: no stake, typed chance or game id in it');
  // Line types against the stored normal line (the props scans' line archive).
  objects.set(sportsKey('lines', { sport: 'nba', date: '2026-01-15' }), JSON.stringify({ schema_version: 1, sport: 'nba', date: '2026-01-15', lines: { ['mnext1|' + bosStar.player_id + '|points']: [14.5, '2026-01-15T08:00:00Z', 16.5, '2026-01-15T11:00:00Z'], ['mnext1|' + gsSecond.player_id + '|points']: [12.5, '2026-01-15T08:00:00Z', 12.5, '2026-01-15T08:00:00Z'] } }));
  const typed = (await tool('sports_evaluate_entry', { legs: [
    { sport: 'nba', player_id: bosStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 12.5, offer_type: 'goblin', chance: 0.6 },
    { sport: 'nba', player_id: gsSecond.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 18.5, offer_type: 'demon', chance: 0.3 },
  ], operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3.25 } })).structuredContent;
  const TL = typed.results.legs;
  eq([TL[0].line_type, TL[0].line_icon, TL[0].stored_normal_line, TL[1].line_type, TL[1].line_icon, TL[1].stored_normal_line], ['goblin', '👺', 16.5, 'demon', '😈', 12.5], 'evaluate: each pick’s line type, icon and stored normal line');
  ok(!typed.warnings.some((w) => /LINE_TYPE/.test(w)), 'evaluate: a Goblin below and a Demon above the normal line raise nothing');
  eq(typed.results.payout_log.line_icons, '👺😈', 'evaluate: the logged entry’s icons');
  const logged = JSON.parse(objects.get(SPORTS_PREFIX + 'markets/payout-log.json')).records.find((r) => r.id === typed.results.payout_log.id);
  eq(logged.structure.legs.map((l) => [l.player_id, l.line, l.line_type, l.line_icon, l.standard_line, l.line_gap, l.line_type_check]),
    [[bosStar.player_id, 12.5, 'goblin', '👺', 16.5, -4, 'matches'], [gsSecond.player_id, 18.5, 'demon', '😈', 12.5, 6, 'matches']], 'payout log: each player with the line, its type and its gap from the normal line');
  eq([logged.structure.goblins, logged.structure.demons, logged.structure.standard_lines, logged.structure.promo_lines], [1, 1, 0, 0], 'payout log: Goblin and Demon counts (not promo lines)');
  ok(/\|demon\+goblin\|/.test(logged.shape_key), 'payout log: the line-type mix is its own pricing class: ' + logged.shape_key);
  const looks = (await tool('sports_evaluate_entry', { legs: [
    { sport: 'nba', player_id: bosStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 12.5, chance: 0.6 },
    { sport: 'nba', player_id: gsSecond.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 12.5, offer_type: 'demon', chance: 0.4 },
  ], operator: 'prizepicks', format: 'power', stake: 10, payouts: { 2: 3 } })).structuredContent;
  ok(looks.warnings.some((w) => /^LINE_TYPE_CHECK: pick 1 .*below the normal line 16\.5.*offer_type goblin/.test(w)), 'evaluate: a normal pick far under the stored line may be a Goblin: ' + looks.warnings.join(' | '));
  ok(looks.warnings.some((w) => /^LINE_TYPE_MISMATCH: pick 2 .*marked Demon/.test(w)), 'evaluate: a Demon not above the normal line is flagged');
  eq(JSON.parse((await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: gsSecond.player_id, game_id: 'mnext1', stat: 'points', side: 'under', threshold: 18.5, offer_type: 'demon' }], operator: 'prizepicks', format: 'power', stake: 10, payouts: { 1: 2 } })).content[0].text).error.code, 'INVALID_INPUT', 'evaluate: a Demon is More only');
  const pv = (await tool('sports_get_payout_log', { line_type: 'demon' })).structuredContent.results;
  ok(pv.total >= 1 && pv.recent.every((r) => r.structure.legs.some((l) => l.line_type === 'demon')), 'payout log: filter by line type');
  ok(pv.recent.some((r) => r.picks_text.some((t) => t.startsWith('😈 ') && /Demon, normal 12\.5/.test(t)) && r.picks_text.some((t) => t.startsWith('👺 '))), 'payout log: each pick as text with its icon: ' + JSON.stringify(pv.recent[0]?.picks_text));
  ok((await tool('sports_get_payout_log', { player_id: gsSecond.player_id })).structuredContent.results.total >= 1 && (await tool('sports_get_payout_log', { player_id: 'nobody' })).structuredContent.results.total === 0, 'payout log: filter by player');
  const all = (await tool('sports_get_payout_log', { operator: 'prizepicks' })).structuredContent.results;
  const mixRow = all.line_types.by_entry.find((x) => x.format === 'power' && x.picks === 2);
  ok(mixRow && mixRow.mixes.some((m) => m.mix === 'g1d1' && m.icons === '👺😈' && m.median_top_multiplier === 3.25) && mixRow.normal_top_multiplier === 3 && mixRow.mixes.find((m) => m.mix === 'g1d1').vs_normal === 1.0833, 'payout log: a Goblin + Demon mix against the all-normal payout: ' + JSON.stringify(mixRow));
  eq([all.line_types.gap_from_normal_line.goblin.median_gap, all.line_types.gap_from_normal_line.demon.median_gap], [-4, 6], 'payout log: how far Goblins and Demons sat from the normal line (the unclear Demon left out)');
  // 2026-12-11: a Demon not above the normal line is unclear, not a Demon: its own class and table mix, out of line_types.
  // 2026-12-13 (audit F8): its other pick, typed normal but 4 under the normal line (looks_goblin), is unclear too.
  eq(all.line_types.left_out_unclear, { entries: 1, picks: 2 }, 'payout log: the entry with an unclear Demon is counted apart, with its normal-typed pick that looks like a Goblin');
  ok(!mixRow.mixes.some((m) => m.mix === 'd1'), 'payout log: the unclear Demon makes no Demon mix: ' + JSON.stringify(mixRow.mixes));
  const unclearRec = JSON.parse(objects.get(SPORTS_PREFIX + 'markets/payout-log.json')).records.find((r) => r.structure.legs.some((l) => l.line_type_check === 'demon_not_higher'));
  ok(unclearRec && /\|unclear\+unclear\|/.test(unclearRec.shape_key) && unclearRec.structure.unclear_line_types === 2 && unclearRec.structure.demons === 1, 'payout log: the typed Demon is kept, priced as unclear: ' + unclearRec?.shape_key);
  ok(all.breakeven_tables.some((x) => x.mix === 'u2' && x.icons === '❔❔') && all.by_class.some((c) => c.offers.includes('unclear') && c.line_icons.includes('❔')), 'payout log: the unclear pick shows as ❔ in the tables and classes');
  ok(all.recent.some((r) => r.picks_text.some((t) => /label unclear/.test(t))), 'payout log: the pick text says the label is unclear');
  const pl = (await tool('sports_get_payout_log', { operator: 'prizepicks' })).structuredContent.results;
  const bt = pl.breakeven_tables.find((x) => x.format === 'power' && x.picks === 2 && x.mix === 'normal' && x.payouts['2'] === 3);
  ok(bt && bt.breakeven_per_pick === 0.5774 && bt.breakeven_top_only === 0.5774 && bt.return_at['0.60'] === 0.08, 'payout log: a 2-pick 3x table needs 57.7% a pick and returns 8% at 60%: ' + JSON.stringify(bt));
  ok(pl.total >= 1 && pl.by_class.some((c) => c.format === 'power' && c.picks === 2 && c.payout_tables.some((t) => t.table['2'] === 3)), 'payout log: read back by platform and shape');
  const before = JSON.parse(objects.get(SPORTS_PREFIX + 'markets/payout-log.json')).records.length;
  const skipped = (await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: bosStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 14.5, chance: 0.5 }], operator: 'betr', format: 'power', stake: 10, payouts: { 1: 1.8 }, log_payout: false })).structuredContent;
  eq(skipped.results.payout_log.state, 'skipped', 'payout log: log_payout false skips it');
  const off = (await tool('sports_evaluate_entry', { legs: [{ sport: 'nba', player_id: bosStar.player_id, game_id: 'mnext1', stat: 'points', side: 'over', threshold: 14.5, chance: 0.5 }], operator: 'betr', format: 'power', stake: 10, payouts: { 1: 1.8 } }, { env: { SPORTS_PAYOUT_LOG: '0' } })).structuredContent;
  eq(off.results.payout_log.state, 'off', 'payout log: SPORTS_PAYOUT_LOG=0 stops writes');
  eq(JSON.parse(objects.get(SPORTS_PREFIX + 'markets/payout-log.json')).records.length, before, 'and neither added a record');
}
{
  const en = (await tool('sports_get_entries', {})).structuredContent;
  ok(en.results.total === 0 && en.warnings.some((w) => /NO_ENTRIES/.test(w)) && !en.warnings.some((w) => /NOT_CONNECTED/.test(w)), 'entries: an empty journal says so');
  const sc = (await tool('sports_scan_team_odds', { sport: 'nba' })).structuredContent;
  ok(Array.isArray(sc.results.games) && sc.results.games.some((x) => x.game_id === 'mnext1') && Array.isArray(sc.results.gaps), 'scan: every game on the slate with its gaps');
  const sn = (await tool('sports_get_slate_news', { sport: 'nba', time_zone: 'America/New_York' })).structuredContent;
  const G0 = sn.results.games.find((x) => x.game_id === 'mnext1');
  ok(G0 && G0.injuries.gs.some((r) => r.name === gsStar.name && r.status === 'Questionable') && Array.isArray(G0.injuries.bos), 'slate news: the injury report by team');
  // Lineups belong to the game (2026-12-03): the feed's latest lineup for a team
  // can be its previous game's, which must not show as tonight's.
  const { slateLineups } = await import('../lib/mcp/sports-more-tools.mjs');
  const lgame = { away_team: 'mem', home_team: 'det', start_utc: '2026-12-03T00:00:00.000Z' };
  const lu = (team, event_id, updated_utc) => ({ team, event_id, updated_utc, players: [] });
  const yday = slateLineups([lu('mem', '1', '2026-12-01T23:35:00Z'), lu('det', '2', '2026-12-02T23:37:00Z')], lgame);
  eq([yday.mem, yday.det?.event_id], [null, '2'], 'slate news: yesterday\'s lineup is not shown for tonight\'s game');
  const both = slateLineups([lu('mem', '9', '2026-12-02T23:50:00Z'), lu('det', '2', '2026-12-02T23:37:00Z'), lu('mem', '2', '2026-12-02T23:36:00Z')], lgame);
  eq([both.mem?.event_id, both.det?.event_id], ['2', '2'], 'slate news: both teams from the same PropLine event when there is one');
  eq(slateLineups(null, lgame), { mem: null, det: null }, 'slate news: no lineup feed, no lineups');
  const lm = (await tool('sports_line_moves', { sport: 'nba', date: '2026-01-15' })).structuredContent.results;
  eq([lm.archived_lines, lm.moved, lm.moves[0]?.player_id, lm.moves[0]?.move, lm.moves[0]?.direction], [2, 1, bosStar.player_id, 2, 'up'], 'line moves: the moved line, up 2');
  ok(!('paths' in lm), 'line moves: no paths unless asked or filtered');
  // The full line history (lib/sports/line-history.mjs, from 2026-12-03).
  const { gzipSync } = await import('node:zlib');
  objects.set(sportsKey('line-history', { sport: 'nba', date: '2026-12-05' }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: '2026-12-05', updated_utc: '2026-12-05T20:37:00.000Z',
    series: { ['mnext1|' + bosStar.player_id + '|points']: { pp: [['2026-12-05T14:37Z', 24.5], ['2026-12-05T17:12Z', 25.5, 1], ['2026-12-05T19:37Z', null]], gb: [['2026-12-05T14:37Z', [21.5]]],
      bk: { draftkings: [['2026-12-05T14:37Z', 24.5, -110, -110, 0.5], ['2026-12-05T16:50Z', 25.5, -115, -105, 0.52, 1]], fanduel: [['2026-12-05T14:37Z', 24.5, -112, -108, 0.505]] },
      xb: { underdog: [['2026-12-05T14:37Z', 25.5, -120, -100, 0.53]] }, md: [['2026-12-05T14:37Z', 26.1, 27.3]] } },
    games: { mnext1: [['2026-12-05T14:37Z', 228.5, 4.5, 0.64], ['2026-12-05T17:37Z', 230.5, 5, 0.66]] },
    game_books: { mnext1: { draftkings: [['2026-12-05T14:37Z', 229.5, 0.5, 4.5, 0.5, 0.65, -190, 160, null]] } } })));
  const lp = (await tool('sports_line_moves', { sport: 'nba', date: '2026-12-05', player_id: bosStar.player_id })).structuredContent;
  const P0 = lp.results.paths?.[0];
  ok(P0 && P0.player_name === bosStar.name && P0.prizepicks.length === 3 && P0.prizepicks_changes.map((c) => c.direction).join() === 'up,pulled' && P0.prizepicks_changes[0].exact === true, 'line paths: every PrizePicks step with its direction and the provider’s time');
  ok(P0.books.draftkings[1].over === -115 && P0.books.draftkings[1].over_no_vig === 0.52 && P0.books_median.at(-1).line === 25 && P0.goblin[0].lines[0] === 21.5, 'line paths: each book’s line and odds, the books’ median, the Goblin');
  ok(lp.results.game_paths?.[0]?.lines.length === 2 && lp.results.game_paths[0].lines[1].total === 230.5, 'line paths: the game’s total and spread path');
  ok(P0.extra_books?.underdog?.[0]?.line === 25.5 && P0.model?.[0]?.last10_avg === 27.3 && lp.results.game_paths[0].by_book?.draftkings?.[0]?.ml?.home === -190, 'line paths: the extra books, the model and each book’s game lines are readable');
  // The cross-book tools (2026-12-09, lib/mcp/sports-books-tools.mjs).
  const cb = (await tool('sports_compare_books', { sport: 'nba', date: '2026-12-05', player_id: bosStar.player_id })).structuredContent;
  const CB = cb.results.players?.[0];
  ok(CB && CB.player_name === bosStar.name && CB.consensus.books === 3 && CB.books.some((b) => b.book === 'underdog') && CB.books.every((b) => typeof b.landing === 'number') && CB.prizepicks == null, 'compare books: the books and Underdog with landing spots and the consensus (the pulled PrizePicks line is gone)');
  const cbOff = (await tool('sports_compare_books', { sport: 'nba', date: '2026-12-05' }, { env: { SPORTS_BOOK_GRID: '0' } })).structuredContent;
  ok(cbOff.warnings.some((w) => /^OFF:/.test(w)), 'compare books: the switch turns it off');
  const cpo = (await tool('sports_compare_payouts', { picks: [{ sport: 'nba', player_id: bosStar.player_id, stat: 'points', side: 'over', threshold: 25.5 }], venues: [{ operator: 'prizepicks', format: 'power', payouts: { 1: 1.8 } }] })).structuredContent;
  ok(Array.isArray(cpo.results.venues) && cpo.results.picks[0].player_name === bosStar.name, 'compare payouts: a venue read with the pick named');
  const ba = (await tool('sports_book_accuracy', { sport: 'nba' })).structuredContent;
  ok(ba.results.state === 'empty' && ba.warnings.some((w) => /^NOT_GRADED_YET/.test(w)), 'book accuracy: nothing graded yet says so');
  const bs = (await tool('sports_book_study', { sport: 'nba' })).structuredContent;
  ok(bs.warnings.some((w) => /^NOT_RUN_YET/.test(w)), 'book study: not run yet says so');
  // Kalshi / Polymarket US futures (venue-futures.mjs, 2026-12-10).
  const fu0 = (await tool('sports_futures', { sport: 'nba' })).structuredContent;
  ok(fu0.warnings.some((w) => /^NOT_READ_YET/.test(w)), 'futures: not read yet says so');
  const fo = (name, team, fair, mid) => ({ name, ...(team ? { team } : {}), bid: mid - 0.005, ask: mid + 0.005, mid, fair, cost: mid + 0.02, american: 200, volume: 1000 });
  put('venue-futures', { sport: 'nba' }, { schema_version: 1, version: 'venue-futures-1', sport: 'nba', state: 'ok', fetched_utc: new Date(NOW - 3600000).toISOString(), venues: { kalshi: { state: 'ok' } },
    markets: { champion: { key: 'champion', label: 'NBA champion', kind: 'team', one_winner: true, venues: { kalshi: { event: 'KXNBA-27', url: 'https://kalshi.com/markets/kxnba', book_sum: 1.05, outcomes_quoted: 2, outcomes: [fo('Golden State', 'gs', 0.6, 0.63), fo('Boston', 'bos', 0.4, 0.42)] } },
      outcomes: [{ name: 'Golden State', team: 'gs', chances: { kalshi: 0.6 }, chance: 0.6 }, { name: 'Boston', team: 'bos', chances: { kalshi: 0.4 }, chance: 0.4 }] } },
    history: { 'champion|t:gs': [[new Date(NOW - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), 0.55], [new Date(NOW).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), 0.6]] } });
  const fu = (await tool('sports_futures', { sport: 'nba', market: 'champion' })).structuredContent;
  const F0 = fu.results.markets?.[0]?.outcomes?.[0];
  ok(F0 && F0.team === 'gs' && F0.chance_pct === 60 && F0.venues.kalshi.cost_after_fee > 0 && Math.abs(F0.move_1d - 0.05) < 1e-9 && fu.results.markets[0].venues.kalshi.overround_pct === 5, 'futures: a market with each venue, cost after fee, the 1-day move and overround');
  const fuT = (await tool('sports_futures', { sport: 'nba', team: 'bos' })).structuredContent;
  ok(fuT.results.markets.length === 1 && fuT.results.markets[0].outcomes.every((r) => r.team === 'bos'), 'futures: a team narrows it');
  const fuOff = (await tool('sports_futures', { sport: 'nba' }, { env: { SPORTS_PM_FUTURES: '0' } })).structuredContent;
  ok(fuOff.warnings.some((w) => /^OFF:/.test(w)), 'futures: the switch turns it off');
  // The day's best bets (best-bets.mjs, 2026-12-10), read through the
  // Sports-only store from the line history above; nothing written.
  objects.set(sportsKey('line-history', { sport: 'nba', date: '2026-01-15' }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: '2026-01-15', updated_utc: '2026-01-15T11:37:00.000Z',
    series: { ['mnext1|' + bosStar.player_id + '|points']: { pp: [['2026-01-15T10:37Z', 24.5]],
      bk: { draftkings: [['2026-01-15T10:37Z', 24.5, -150, 120, 0.6]], fanduel: [['2026-01-15T10:37Z', 24.5, -155, 125, 0.61]], betmgm: [['2026-01-15T10:37Z', 24.5, -145, 118, 0.59]] } } },
    games: { mnext1: [['2026-01-15T10:37Z', 228.5, 4.5, 0.64]] },
    game_books: { mnext1: { draftkings: [['2026-01-15T10:37Z', 229.5, 0.5, 4.5, 0.5, 0.65, -190, 160, null]], fanduel: [['2026-01-15T10:37Z', 228.5, 0.52, 4.5, 0.49, 0.64, -180, 155, null]] } } })));
  const bb = (await tool('sports_best_bets', { sport: 'nba', date: '2026-01-15' })).structuredContent;
  ok(bb.results.state === 'ok' && bb.results.date === '2026-01-15' && bb.results.lists.player[0]?.player_id === bosStar.player_id && bb.results.lists.player[0].tier === 'clears' && bb.results.lists.moneyline.length === 1 && ['player', 'goblin', 'demon', 'book_prop', 'moneyline', 'spread', 'total'].every((k) => Array.isArray(bb.results.lists[k])) && /not a guarantee/.test(bb.results.share_text) && bb.warnings.some((w) => /^NO_PROVEN_EDGE/.test(w)), 'best bets: every list, the share text and the honest edge warning');
  const bbOne = (await tool('sports_best_bets', { sport: 'nba', date: '2026-01-15', list: 'moneyline', limit: 1 })).structuredContent;
  ok(Object.keys(bbOne.results.lists).join() === 'moneyline' && bbOne.results.lists.moneyline.length <= 1, 'best bets: one list, limited');
  const bbOff = (await tool('sports_best_bets', { sport: 'nba' }, { env: { SPORTS_BEST_BETS: '0' } })).structuredContent;
  ok(bbOff.warnings.some((w) => /^OFF:/.test(w)) && bbOff.results.state === 'off', 'best bets: the switch turns it off');
  // Every sport's picks in one list (all-picks.mjs, 2026-12-31): the record the
  // props scan saves, built here from the same stored line history.
  {
    const { buildAllPicks, writeAllPicks } = await import('../lib/sports/all-picks.mjs');
    const { recordLoader } = await import('../lib/sports/http.mjs');
    const none = (await tool('sports_all_picks', {})).structuredContent;
    ok(none.results.state === 'none' && none.results.total_players === 0 && none.warnings.filter((w) => /^NO_LIST:/.test(w)).length === 4, 'all picks: nothing saved yet reads as none');
    const raw = { rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
    await writeAllPicks(raw, 'nba', await buildAllPicks({ sport: 'nba', now: NOW, store: raw, load: recordLoader(raw) }));
    const w1 = writes.length, ap = (await tool('sports_all_picks', {})).structuredContent, first = ap.results.players[0];
    ok(ap.results.state === 'ok' && first?.player_id === bosStar.player_id && first.side === 'over' && first.line === 24.5 && first.use?.name && !first.offers && ap.results.moneylines[0]?.use?.price != null, 'all picks: one list, each with the place to use');
    ok(first.chance === first.use.fair && first.use.need > 0.4 && first.low <= first.chance + 1e-9 && first.why.length > 0 && first.why.every((w) => /^(For|Against|Note): [A-Z]/.test(w)), 'all picks: the chance, what the price needs and why it is there');
    ok(ap.warnings.some((w) => /^NOT_PROVEN:/.test(w) && /286 player lines from Dec 3 to 19/.test(w) && /187 lines from Dec 20 to 26/.test(w)) && ap.warnings.filter((w) => /^NO_LIST:/.test(w)).length === 3 && writes.length === w1, 'all picks: says what is missing and unproven, writes nothing');
    ok(ap.warnings.some((w) => /^NO_INJURY_REPORT: no NBA/.test(w)) && ap.results.sports.nba.no_report === true && !ap.results.players.some((r) => r.best), 'all picks: no injury report was read for this list, so no player is a best pick, and it says so');
    const apBook = (await tool('sports_all_picks', { sport: 'nba', kind: 'players', book: 'betmgm' })).structuredContent.results;
    ok(apBook.players[0].use.book === 'betmgm' && apBook.players[0].chance === apBook.players[0].use.fair && apBook.moneylines.length === 0 && Object.keys(apBook.sports).join() === 'nba', 'all picks: one sport, one list, one book');
    const apAll = [...ap.results.players, ...ap.results.moneylines], apBest = (await tool('sports_all_picks', { best: true })).structuredContent.results;
    ok(apAll.every((r) => r.best === (r.use.best === true) && (r.best || / /.test(r.not_best))) && apAll.filter((r) => r.best).length === ap.results.total_best, 'all picks: every row says if it is a best pick, or why not');
    ok(apBest.players.length + apBest.moneylines.length === ap.results.total_best && ap.results.record.all.state === 'none' && ap.results.best_rule, 'all picks: best picks only, the rule and the score so far');
    const apOff = (await tool('sports_all_picks', {}, { env: { SPORTS_ALL_PICKS: '0' } })).structuredContent;
    ok(apOff.results.state === 'off' && apOff.warnings.some((w) => /^OFF:/.test(w)), 'all picks: the switch turns it off');
  }
  // Probability ranges (distribution*.mjs, 2026-12-11), from the same stored
  // line history, model and team model; nothing written, no AI.
  const w0 = writes.length;
  const dist = (await tool('sports_distribution', { sport: 'nba', player_id: bosStar.player_id, stat: 'points' })).structuredContent;
  const DR = dist.results;
  ok(dist.ai_calls === 0 && DR.state === 'ok' && DR.past.last20.games === 20 && isFinite(DR.past.last20.sd) && DR.swing && DR.lines_stored && DR.next_game.game_id === 'mnext1', 'distribution: his past spread, swing tag and next game with stored lines');
  ok(DR.model && ['r50', 'r80', 'r90'].every((k) => DR.model.ranges[k].low <= DR.model.ranges[k].high && DR.model.ranges[k].held > 0) && DR.model.ranges_tested_on > 0, 'distribution: the model’s ranges with how often each held');
  ok(DR.market && DR.market.center_source === 'books_consensus' && DR.market.source === 'league' && dist.warnings.some((w) => /^MARKET_WIDTH_LEAGUE/.test(w)), 'distribution: three books at one line = the league width, said');
  ok(DR.ladder.rows.some((r) => r.line === 24.5 && r.posted.includes('prizepicks') && r.model_over > 0 && r.market_over > 0) && DR.chart.past.length > 0, 'distribution: the posted line in the ladder; the chart bins');
  const dg = (await tool('sports_distribution', { sport: 'nba', game_id: 'mnext1' })).structuredContent.results;
  ok(dg.state === 'ok' && dg.ranges.total.p10 < dg.ranges.total.p90 && dg.ranges.margin && dg.moneyline.home_win.now === 0.64 && dg.moneyline.books.count === 2 && dg.moneyline.books.apart === 0.01, 'distribution: a game’s score ranges and moneyline moves');
  const drec = (await tool('sports_distribution', { sport: 'nba', record: true })).structuredContent;
  ok(drec.results.state === 'empty' && drec.warnings.some((w) => /^NOT_GRADED_YET/.test(w)), 'distribution: the record says nothing is graded yet');
  eq(JSON.parse((await tool('sports_distribution', { sport: 'nba', player_id: bosStar.player_id })).content[0].text).error.code, 'INVALID_INPUT', 'distribution: a player needs a stat');
  eq(JSON.parse((await tool('sports_distribution', { sport: 'nba', player_id: bosStar.player_id, game_id: 'mnext1', stat: 'points' })).content[0].text).error.code, 'INVALID_INPUT', 'distribution: one target at a time');
  ok((await tool('sports_distribution', { sport: 'nba', game_id: 'mnext1' }, { env: { SPORTS_DISTRIBUTIONS: '0' } })).structuredContent.warnings.some((w) => /^OFF:/.test(w)), 'distribution: the switch turns it off');
  const gpR = (await tool('sports_get_player', { sport: 'nba', player_id: bosStar.player_id })).structuredContent.results;
  ok(gpR.ranges?.points?.last20?.games === 20 && gpR.ranges.points.model_range?.stated === 0.8 && typeof gpR.forecast.forecasts.points.range_tested === 'number' && typeof gpR.forecast.forecasts.points.sd === 'number', 'get_player: ranges and the tested 80% range');
  ok((await tool('sports_get_player', { sport: 'nba', player_id: bosStar.player_id }, { env: { SPORTS_DISTRIBUTIONS: '0' } })).structuredContent.results.ranges === undefined, 'get_player: no ranges when switched off');
  const toR = (await tool('sports_team_odds', { sport: 'nba', game_id: 'mnext1' })).structuredContent.results;
  ok(toR.ranges?.total && toR.ranges.home && toR.ranges.away && /league-wide width/.test(toR.ranges.note), 'team_odds: score and total ranges');
  ok(writes.length === w0, 'distribution reads write nothing');
  // Prediction-market signals (venue-signals.mjs, 2026-12-10).
  const sStart = new Date(NOW + 5 * 3600000).toISOString(), sDay = new Date(NOW + 5 * 3600000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  put('venue-signals', { sport: 'nba' }, { schema_version: 1, version: 'venue-signals-1', sport: 'nba', updated_utc: new Date(NOW).toISOString(), entries: [],
    summary: { graded: 0, money: { n: 0, verdict: 'not_enough' } },
    series: { 'sig1|kalshi': { game_id: 'sig1', venue: 'kalshi', home: 'gs', away: 'bos', start_utc: sStart, pts: [[new Date(NOW - 6 * 3600000).toISOString(), 1000, 500, 0.55, null, null, null, null, 800, null, null], [new Date(NOW - 3600000).toISOString(), 4000, 900, 0.63, null, null, null, null, 3600, null, null]] } } });
  const vs = (await tool('sports_line_moves', { sport: 'nba', date: sDay })).structuredContent.results.venue_signals;
  ok(vs && vs.games[0]?.game_id === 'sig1' && vs.money_moved === 1 && vs.moves[0].flag === 'money' && vs.moves[0].volume_added === 2800 && vs.record?.money?.verdict === 'not_enough' && /never a pick/.test(vs.rules), 'line moves: venue_signals with the money move, the record and the rules');
  const vsOff = (await tool('sports_line_moves', { sport: 'nba', date: sDay }, { env: { SPORTS_PM_SIGNALS: '0' } })).structuredContent.results.venue_signals;
  ok(vsOff === undefined, 'line moves: the switch leaves venue_signals out');
  const old = (await tool('sports_line_moves', { sport: 'nba', date: '2026-01-15', full_path: true })).structuredContent;
  ok(old.warnings.some((w) => /NO_LINE_HISTORY: the full line history starts/.test(w)), 'line paths: an older day says the history starts 2026-12-03');
  const cp = (await tool('sports_compare_players', { sport: 'nba', player_ids: [gsStar.player_id, bosStar.player_id], stats: ['points'], line: { stat: 'points', threshold: 15.5 } })).structuredContent.results;
  ok(cp.players.length === 2 && cp.players.every((x) => typeof x.stats.points.average === 'number' && /^\d+\/\d+$/.test(x.line.over_last10) && /^\d+\/\d+$/.test(x.line.over_last50) && typeof x.stats.points.last50 === 'number' && (x.line.model_over == null || (x.line.model_over > 0 && x.line.model_over < 1))), 'compare: side by side with the line');
}

// --- the store the tools hold ----------------------------------------------------------
ok(writes.length > 0 && writes.every(([m, k]) => (m === 'withLease' && k === 'sports-payout-log') || (m === 'rawPut' && k === SPORTS_PREFIX + 'markets/payout-log.json')), 'the only writes are the payout log: ' + JSON.stringify(writes.slice(0, 4)));
const ro = sportsReadOnlyStore(store);
await assert.rejects(ro.rawGet(SPORTS_PREFIX + 'markets/observations.json'), /read-only/, 'captured lines are not readable');
await assert.rejects(ro.rawGet('_stonks/contact/v1/messages.json'), /read-only/, 'nothing outside Sports is readable');
await assert.rejects(ro.rawGet(SPORTS_PREFIX + 'nba/../journal/entries.json'), /read-only/);
await assert.rejects(ro.rawPut(SPORTS_PREFIX + 'journal/entries.json', '{}'), /read-only/, 'and nothing is writable');
await assert.rejects(ro.withLease('sports-journal', async () => {}), /read-only/);
ok((await ro.rawGet(sportsKey('model', { sport: 'nba' }))) != null, 'Sports records are');
ok((await ro.rawGet(sportsKey('prop-record', { sport: 'nba', season: 2025 }))) != null, 'and so is the issued-props record');
ok((await ro.rawGet(sportsKey('nba-research-index', { sport: 'nba', season: 2025 }))) !== undefined, 'the NBA research index is readable');
await assert.rejects(ro.rawGet(SPORTS_PREFIX + 'nba/research/2025/games/g1.json'), /read-only/, 'but not the per-game research snapshots');
await assert.rejects(ro.rawGet(SPORTS_PREFIX + 'nba/research/inputs/' + 'a'.repeat(64) + '.json'), /read-only/, 'or their inputs');
ok((await ro.rawGet(sportsKey('lines', { sport: 'nba', date: '2026-01-15' }))) != null && (await ro.rawGet(sportsKey('injuries', { sport: 'nfl' }))) != null, 'and the line archive and the official injury report');
ok((await ro.rawGet(sportsKey('line-history', { sport: 'nba', date: '2026-12-05' }))) != null, 'and the line history');
for (const k of [sportsKey('status', { sport: 'mlb' }), sportsKey('games', { sport: 'soccer', season: 2026 }), sportsKey('model', { sport: 'mlb' }), sportsKey('lines', { sport: 'soccer', date: '2026-12-02' }), sportsKey('nba-tracking', { sport: 'nba' }), sportsKey('payout-log'), sportsKey('statcast', { sport: 'mlb' }), sportsKey('market-check', { sport: 'soccer' })]) {
  ok((await ro.rawGet(k)) !== undefined, 'readable: ' + k);
}
await assert.rejects(ro.rawGet(SPORTS_PREFIX + 'nhl/model.json'), /read-only/, 'a league we do not cover is not');
eq(sportsReadOnlyStore({ get: async () => null }), null, 'a store without raw reads gives no Sports access');
checks += 6;

{
  // Flex tables: the misses that still pay lower the needed chance.
  const { breakevenPerPick, tableReturn } = await import('../lib/sports/payout-log.mjs');
  eq(breakevenPerPick({ 6: 25, 5: 2, 4: 0.4 }, 6), 0.5421, '6-pick flex 25x / 2x / 0.4x needs 54.2% a pick');
  ok(Math.abs(tableReturn({ 3: 2.25, 2: 1.25 }, 3, breakevenPerPick({ 3: 2.25, 2: 1.25 }, 3)) - 1) < 1e-3, '3-pick flex: the breakeven chance returns exactly the stake');
  eq(breakevenPerPick({ 2: 0.5 }, 2), null, 'a table that loses even on certain picks has no breakeven');
}
{
  // Sleeper (lib/sports/sleeper.mjs): get_player's `sleeper` block and its
  // warnings, slate news' summary, and the switch.
  const seen = new Date(NOW - 3 * 3600000).toISOString();
  put('sleeper', { sport: 'nba' }, { version: 'sleeper-1', sport: 'nba', state: 'ok', as_of: seen, players_read_utc: seen, trending_read_utc: seen,
    players: { s1: { name: gsStar.name, team: 'gs', pos: 'G', inj: 'Questionable', part: 'Ankle', pid: gsStar.player_id } }, match: { kept: 1, matched: 1 },
    trending: { read_utc: seen, add: [['s1', 300]], drop: [] }, changes: [{ seen_utc: seen, sid: 's1', player_id: gsStar.player_id, name: gsStar.name, team: 'gs', kind: 'injury', from: null, to: 'Questionable', worse: true }], lags: [] });
  const sp = (await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, games: 5 })).structuredContent;
  ok(sp.results.sleeper?.state === 'ok' && sp.results.sleeper.inj === 'Questionable' && sp.results.sleeper.trending.adds_24h === 300, 'get_player carries Sleeper\'s listing and fantasy adds');
  ok(sp.warnings.some((w) => /^SLEEPER_NEWS: injury none -> Questionable/.test(w)), 'and warns on fresh Sleeper news');
  const spOff = (await tool('sports_get_player', { sport: 'nba', player_id: gsStar.player_id, games: 5 }, { env: { SPORTS_SLEEPER: '0' } })).structuredContent;
  ok(!spOff.results.sleeper && !spOff.warnings.some((w) => /SLEEPER/.test(w)), 'SPORTS_SLEEPER=0 leaves it out');
  const sn = (await tool('sports_get_slate_news', { sport: 'nba' })).structuredContent;
  ok(sn.results.sleeper?.match?.matched === 1 && sn.results.sleeper.note && sn.results.sleeper.changes_14d === 1, 'slate news carries the Sleeper summary');
  const snOff = (await tool('sports_get_slate_news', { sport: 'nba' }, { env: { SPORTS_SLEEPER: '0' } })).structuredContent;
  ok(!snOff.results.sleeper, 'and leaves it out when off');
  objects.delete(sportsKey('sleeper', { sport: 'nba' }));
}
{
  // The props scan's saved copy of the heavy answers (lib/sports/mcp-slate.mjs,
  // 2026-12-22): built with the tools' own code from one feed read, served
  // while it fits with the same answer as a live build and no feed read;
  // live when asked (fresh), old, off, a rule switch or the records changed,
  // a game it may be missing would show, or a ranked game has started.
  const M = await import('../lib/sports/mcp-slate.mjs');
  const { slateBoard, slateSafeOvers, slateGameDay } = await import('../lib/mcp/sports-more-tools.mjs');
  const { bestBetsView } = await import('../lib/sports/best-bets.mjs');
  const { recordLoader } = await import('../lib/sports/http.mjs');
  feedLines = true; feedLineups = true;
  const scanRead = await fakeSources({ sport: 'nba', parts: ['lines', 'injuries', 'reference', 'game_lines', 'lineups'] });
  const asked = await M.scanSources(scanRead)({ parts: ['lines', 'injuries'] });
  ok(asked.lines.state === 'ok' && !('reference' in asked) && !('lineups' in asked), 'scan read: a builder gets only the parts it asks for');
  ok((await M.scanSources(scanRead)({ parts: ['reference'] })).reference.game_lines_state === 'skipped' && (await M.scanSources(scanRead)({ parts: ['lines'] })).injuries.state === 'skipped', 'scan read: no game lines or injuries unless asked');
  const rec = await M.buildMcpSlate({ sport: 'nba', now: NOW, store, env: {}, sources: scanRead, builders: { slateBoard, slateSafeOvers, slateGameDay, bestBetsView, recordLoader } });
  ok(rec.version === M.MCP_SLATE_VERSION && Object.values(rec.parts).every((v) => v === 'ok') && rec.board.games.length === 1 && rec.board.candidates.length > 0 && rec.board.hours === 37.5 && rec.board.next_start_utc === null, 'build: every part, the board with its room and no later game');
  ok(rec.safe_overs.games.length === 1 && rec.game_day.games.length === 1 && rec.best_bets.view.state === 'ok' && rec.best_bets.starts.length === 1 && rec.day === '2026-01-15', 'build: safe overs, game day and best bets for today');
  const w = await M.writeMcpSlate(store, 'nba', rec);
  ok(w.state === 'ok' && w.bytes > 0 && objects.has(sportsKey('mcp-slate', { sport: 'nba' })), 'the copy is saved under <sport>/mcp-slate.json');
  eq((await M.writeMcpSlate(store, 'nba', { ...rec, saved_utc: new Date(NOW - 60000).toISOString() })).state, 'newer_kept', 'an older copy never replaces a newer one');
  ok(M.mcpSlateLine('nba', rec, w).startsWith('nba: saved MCP slate ok; board 1 games'), 'the scan log line has counts only');
  const results = (sc) => { const r = { ...sc.results }; delete r.served_from; return r; };
  const others = (sc) => sc.warnings.filter((x) => !/^SAVED_SLATE/.test(x));
  for (const [name, args] of [['sports_get_board', { sport: 'nba' }], ['sports_safe_overs', { sport: 'nba' }], ['sports_game_day', { sport: 'nba' }], ['sports_best_bets', { sport: 'nba' }],
    ['sports_build_entry', { sport: 'nba', picks: 2, format: 'power', payouts: { 2: 3 } }]]) {
    feedCalls = [];
    const sv = (await tool(name, args)).structuredContent;
    ok(sv.results.served_from?.source === 'props_scan' && sv.results.served_from.age_minutes === 0 && /^SAVED_SLATE: built by the hourly props scan/.test(sv.warnings[0]) && feedCalls.length === 0, name + ': served from the saved copy with no feed read');
    const lv = (await tool(name, { ...args, fresh: true })).structuredContent;
    ok(!lv.results.served_from && !lv.warnings.some((x) => /^SAVED_SLATE/.test(x)) && feedCalls.length > 0, name + ': fresh: true builds live');
    eq(results(sv), results(lv), name + ': the same answer as a live build');
    eq(others(sv), others(lv), name + ': the same warnings');
  }
  const sb = (await tool('sports_get_board', { sport: 'nba' })).structuredContent;
  ok(/from the props scan's read/.test(sb.limitations.join(' ')), 'board: the limitation names the scan read');
  const served = async (name, args, opts) => !!(await tool(name, args, opts)).structuredContent.results.served_from;
  ok(await served('sports_get_board', { sport: 'nba', hours: 12, stat: 'points', side: 'over', limit: 3 }), 'board: a shorter window and filters still use the copy');
  ok(!(await served('sports_get_board', { sport: 'nba', hours: 48 })), 'board: a window past 36 hours builds live');
  ok(!(await served('sports_get_board', { sport: 'nba' }, { now: NOW + 91 * 60000 })), 'a copy over 90 minutes old builds live');
  ok(await served('sports_get_board', { sport: 'nba' }, { now: NOW + 89 * 60000 }), 'a copy under 90 minutes old is served');
  ok(!(await served('sports_get_board', { sport: 'nba' }, { env: { SPORTS_MCP_SLATE: '0' } })), 'SPORTS_MCP_SLATE=0 builds live');
  ok(!(await served('sports_get_board', { sport: 'nba' }, { env: { SPORTS_STALE_LINE: '0' } })), 'a rule switch the copy was not built under builds live');
  ok(!(await served('sports_safe_overs', { sport: 'nba', window: 5 })) && !(await served('sports_safe_overs', { sport: 'nba', stat: 'points' })) && !(await served('sports_safe_overs', { sport: 'nba', date: '2026-01-16' })), 'safe overs: another window, stat or day builds live');
  ok(await served('sports_safe_overs', { sport: 'nba', date: '2026-01-15', team: 'bos', limit: 2 }), 'safe overs: today\'s date, a team and a page use the copy');
  ok(!(await served('sports_game_day', { sport: 'nba', overs: 3 })) && await served('sports_game_day', { sport: 'nba', game_id: 'mnext1', text_only: true }), 'game day: other overs build live, a game filter uses the copy');
  ok(!(await served('sports_best_bets', { sport: 'nba', limit: 5 })) && await served('sports_best_bets', { sport: 'nba', list: 'moneyline' }), 'best bets: a list size builds live, one list uses the copy');
  // The Props board tab (op lines) serves the same copy; Refresh reads live.
  const lines = async (query) => { const r = mkRes(); await handleSportsRequest({ method: 'GET', headers: { host: HOST }, query: { sports: 'lines', sport: 'nba', ...query } }, r, { env: ENV, getSession: async () => ({ sub: 'owner-sub', tr: true, tp: true }), store, now: () => NOW + 5 * 60000, loadPropSources: fakeSources }); return r.body; };
  feedCalls = [];
  const lb = await lines({});
  ok(lb.saved?.source === 'props_scan' && lb.saved.age_minutes === 5 && lb.generated_utc === rec.saved_utc && lb.checked_utc === new Date(NOW + 5 * 60000).toISOString() && lb.rows.length > 0 && feedCalls.length === 0, 'props board tab: the saved board, dated when the scan read it');
  const lr = await lines({ refresh: '1' });
  ok(!lr.saved && lr.generated_utc === new Date(NOW + 5 * 60000).toISOString() && feedCalls.length > 0 && lr.rows.length === lb.rows.length, 'props board tab: Refresh reads the feeds now');
  // The rules, without the tools.
  const at = (h) => new Date(NOW + h * 3600000).toISOString();
  const gs = (...hs) => hs.map((h, i) => ({ game_id: 'g' + i, start_utc: at(h), matchup: 'aaa@bbb' }));
  eq(M.liveGames(gs(1, 2, 3), { now: NOW, until: NOW + 36 * 3600000, nextStart: at(40) }).length, 3, 'games: every game the window holds is in the copy');
  eq(M.liveGames(gs(1, 2, 3), { now: NOW, until: NOW + 36 * 3600000, nextStart: at(30) }), null, 'games: a later game the copy left out falls in the window: live');
  eq(M.liveGames(gs(-1, 2, 3), { now: NOW, until: NOW + 36 * 3600000, show: 2, nextStart: at(30) }).map((x) => x.game_id), ['g1', 'g2'], 'games: a started game drops out; with the shown count still full the copy is enough');
  eq(M.liveGames(gs(1, 2), { now: NOW, keep: () => false }), [], 'games: a filter that keeps none leaves an empty list');
  const recB = { board: { games: gs(1, 40), candidates: [{ game_id: 'g0' }, { game_id: 'g1' }], stars_missing: [{ game_id: 'g1' }], sources: { lines: 'ok', injuries: 'ok', books: 'ok' }, injuries: { state: 'ok' }, next_start_utc: null } };
  const b1 = M.boardFromSlate(recB, { now: NOW, hours: 36 });
  ok(b1.games.length === 1 && b1.candidates.length === 1 && b1.stars_missing.length === 0 && b1.injuries.state === 'ok', 'board: lines and stars kept only for the games shown');
  eq(M.boardFromSlate(recB, { now: NOW + 2 * 3600000, hours: 1 }).sources, { lines: 'no_games' }, 'board: no game left reads as a live build with none');
  eq(M.boardFromSlate({ board: { ...recB.board, sources: { lines: 'rate_limited' } } }, { now: NOW }), null, 'board: a copy built from a failed feed read is not served');
  const ok0 = { version: M.MCP_SLATE_VERSION, sport: 'nba', saved_utc: new Date(NOW).toISOString(), rules: M.slateRules('nba', {}) };
  eq(M.slateUsable(ok0, { sport: 'nba', now: NOW + 60000, env: {} }), { ok: true, why: null }, 'usable: a fresh copy');
  eq(M.slateUsable(ok0, { sport: 'nba', now: NOW + 60000, env: {}, status: { last_success_utc: new Date(NOW + 30000).toISOString() } }).why, 'records', 'usable: the data job ran since the save');
  eq(M.slateUsable(ok0, { sport: 'nfl', now: NOW, env: {} }).why, 'none', 'usable: another sport\'s copy');
  eq(M.slateUsable(ok0, { sport: 'nba', now: NOW, env: { SPORTS_NBA_LOOSE_FLOOR: '0' } }).why, 'rules', 'usable: the NBA price-check rules are part of the rules');
  ok(M.slateRules('nfl', { SPORTS_NFL_BOOK_PICKS: '0' }) !== M.slateRules('nfl', {}), 'usable: the NFL book-picks choice is part of the rules');
  const bbRec = { best_bets: { view: { state: 'ok', injuries: 'ok', date: '2026-01-15', lists: { player: [{ start_utc: at(5) }] } }, starts: [at(5), at(1)] } };
  ok(M.bestBetsFromSlate(bbRec, { now: NOW }) && !M.bestBetsFromSlate(bbRec, { now: NOW + 2 * 3600000 }), 'best bets: live once any ranked game has started');
  ok(!M.bestBetsFromSlate({ best_bets: { ...bbRec.best_bets, view: { ...bbRec.best_bets.view, injuries: 'unavailable' } } }, { now: NOW }), 'best bets: a copy without the injury report is not served');
  objects.delete(sportsKey('mcp-slate', { sport: 'nba' }));
  feedLines = false; feedLineups = false;
}
console.log(`Sports MCP smoke passed (${checks} checks).`);
