// Feed normalization, injury gates, point-in-time ranking, and Owner route.
// Entirely offline; provider responses below are made-up fixtures.
import assert from 'node:assert/strict';
import { normalizeOdds, normalizeInjuries, loadPropSources, normalizeGameLines } from '../lib/sports/prop-sources.mjs';
import { rankGameProps, lineMatchesGame, playerFor, currentTeam, starsWithoutLines } from '../lib/sports/props.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { capturePropPicks, propRecordView, breakevenCheck, RECORD_BREAKEVEN } from '../lib/sports/prop-record.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { nbaPassSummary } from '../lib/sports/nba-selection.mjs';

const now = Date.parse('2026-11-05T18:00:00Z'), at = new Date(now).toISOString();
const game = { game_id: 'g1', status: 'scheduled', start_utc: '2026-11-05T23:00:00Z', local_date: '2026-11-05', home_team: 'lal', away_team: 'gs', season: 2026 };
const outcome = { name: 'Over', description: 'Test One', point: 15.5, price: 100, dfs_odds_type: 'standard' };
const market = { key: 'player_points', period: null, line_type: 'main', last_update: at, outcomes: [outcome] };
const event = { id: 'provider-g1', home_team: 'Los Angeles Lakers', away_team: 'Golden State Warriors', sport_key: 'basketball_nba', commence_time: game.start_utc, bookmakers: [{ key: 'prizepicks', markets: [market] }] };
const linesFor = (m) => normalizeOdds([{ ...event, bookmakers: [{ key: 'prizepicks', markets: [m] }] }], 'nba', now);
assert.equal(normalizeOdds([event], 'nba', now).length, 1);
assert.equal(linesFor({ ...market, period: 'h1' }).length, 0);
assert.equal(linesFor({ ...market, line_type: 'alternate' }).length, 0);
assert.equal(linesFor({ ...market, suspended_at: at }).length, 0);
assert.equal(linesFor({ ...market, last_update: '2026-11-05T16:00:00Z' }).length, 0);
assert.equal(linesFor({ ...market, last_update: '2026-11-05T19:00:00Z' }).length, 0);
assert.equal(linesFor({ ...market, last_update: null }).length, 0);
assert.equal(linesFor({ ...market, outcomes: [{ ...outcome, point: null }] }).length, 0);
assert.equal(linesFor({ ...market, outcomes: [{ ...outcome, dfs_odds_type: 'goblin' }] }).length, 0);
assert.equal(linesFor({ ...market, outcomes: [{ ...outcome, name: 'Under', allowed_wager_types: 'over' }] }).length, 0);
assert.equal(normalizeOdds([{ ...event, live: true }], 'nba', now).length, 0);
assert.equal(normalizeOdds([{ ...event, sport_key: 'football_nfl' }], 'nba', now).length, 0);
assert.equal(normalizeOdds([event, event], 'nba', now).length, 1);

assert.equal(linesFor({ ...market, outcomes: [{ ...outcome, dfs_odds_type: undefined }] }).length, 0, 'NBA refuses unknown DFS line types');
const normalized = normalizeOdds([event], 'nba', now)[0];
assert.ok(lineMatchesGame(normalized, game, 'nba'));
assert.ok(!lineMatchesGame({ ...normalized, start_utc: '2026-11-06T23:00:00Z' }, game, 'nba'));
assert.ok(!lineMatchesGame({ ...normalized, home_team: 'Los Angeles Clippers' }, game, 'nba'));

const injured = normalizeInjuries({ status: 'success', timestamp: at, injuries: [{ displayName: 'Los Angeles Lakers', injuries: [{ status: 'Out', date: at, shortComment: 'Fixture absence', athlete: { displayName: 'Test Out', team: { abbreviation: 'LAL' }, links: [{ rel: ['playercard'], href: 'https://www.espn.com/nba/player/_/id/3/test-out' }] } }] }] }, 'nba');
assert.equal(injured[0].espn_id, '3');
assert.equal(injured[0].team, 'lal');
const players = ['One', 'Two', 'Out'].map((n, i) => ({ player_id: 'p' + i, name: 'Test ' + n, team: i === 1 ? 'gs' : 'lal', position: 'G', provider_ids: { espn: String(i + 1) } }));
const rows = players.flatMap((p) => Array.from({ length: 20 }, (_, i) => ({
  player_id: p.player_id, game_id: 'old' + i, date: new Date(Date.parse('2026-10-16T12:00Z') + i * 86400000).toISOString().slice(0, 10),
  team: p.team, opponent: p.team === 'lal' ? 'gs' : 'lal', played: true, home: i % 2 === 0, minutes: 32, position: 'G', season: 2026,
  stats: { points: 20 + i % 4, rebounds: 8, assists: 6 },
})));
const lines = players.flatMap((p) => [
  { ...normalized, player_name: p.name, threshold: 15.5 },
  { ...normalized, player_name: p.name, stat: 'rebounds', threshold: 4.5 },
]);
const injuries = { state: 'ok', observed_utc: at, reports: injured };
const matchup = { teams_ranked: 30, allowed_by: { gs: { G: { points: 23, rebounds: 9 } } }, allowed_by_rank: { gs: { G: { points: 25 } } }, league: { allowed_by: { G: { points: 20, rebounds: 8 } } } };
const args = { sport: 'nba', game, lines, injuries, players, rows, model: null, matchup, allGames: [], now };
const ranked = rankGameProps(args);
assert.equal(ranked.picks.length, 2);
assert.ok(ranked.matched_lines.length >= lines.length - 2 && ranked.matched_lines.every((l) => l.game_id === game.game_id && l.player_id && typeof l.threshold === 'number'), 'matched lines are kept for the line archive');
assert.ok(!('matched_lines' in JSON.parse(JSON.stringify(ranked))), 'and never reach a response');
assert.equal(new Set(ranked.picks.map((p) => p.player_id)).size, 2);
assert.deepEqual(new Set(ranked.picks.map((p) => p.team)), new Set(['lal', 'gs']));
assert.deepEqual(ranked.matching, { name: lines.length }, 'every line matched by name; counts kept for the job log');
assert.equal(ranked.unmatched_names.size, 0);
// Line matching (2026-11-11): name variants, the current team, moved players.
const byP = new Map(players.map((p) => [p.player_id, rows.filter((r) => r.player_id === p.player_id).sort((a, b) => b.date.localeCompare(a.date))]));
const herb = [...players, { player_id: 'h1', name: 'Herbert Jones', team: 'lal', provider_ids: {} }, { player_id: 'c1', name: 'C.J. McCollum', team: 'gs', provider_ids: {} }];
const herbRows = new Map([...byP, ['h1', [{ team: 'lal', date: '2026-11-01' }]], ['c1', [{ team: 'gs', date: '2026-11-01' }]]]);
assert.deepEqual(playerFor({ player_name: 'Herb Jones' }, herb, herbRows, game, 'nba'), { player: herb[3], how: 'variant' }, 'a short first name on the same last name and team');
assert.deepEqual(playerFor({ player_name: 'CJ McCollum' }, herb, herbRows, game, 'nba'), { player: herb[4], how: 'name' }, 'initials with or without dots');
assert.equal(playerFor({ player_name: 'H Jones' }, herb, herbRows, game, 'nba'), null, 'a bare initial is not a match');
assert.equal(playerFor({ player_name: 'Herb Jones' }, [...herb, { player_id: 'h2', name: 'Herbie Jones', team: 'lal', provider_ids: {} }], new Map([...herbRows, ['h2', [{ team: 'lal' }]]]), game, 'nba'), null, 'two possible players: no match');
const movedRows = new Map([...byP, ['p0', byP.get('p0').map((r) => ({ ...r, team: 'bos' }))]]);
assert.equal(playerFor({ player_name: 'Test One' }, players, movedRows, game, 'nba').team_changed, true, 'NBA: the only player with that name, last seen with another team, has moved');
const offGame = players.map((p) => (p.player_id === 'p0' ? { ...p, team: 'bos', status: 'ACT' } : p));
assert.equal(playerFor({ player_name: 'Test One' }, offGame, movedRows, game, 'nfl'), null, 'NFL: a name whose current team is in neither side of this game is someone else');
assert.equal(playerFor({ player_name: 'Test One' }, players, movedRows, game, 'nfl').how, 'name', 'NFL: the roster file puts him in this game');
assert.equal(currentTeam({ team: 'kc', status: 'ACT' }, [{ team: 'den' }], 'nfl'), 'kc', 'NFL: the roster file wins (a trade shows there first)');
assert.equal(currentTeam({ team: 'kc', status: 'CUT' }, [{ team: 'den' }], 'nfl'), null, 'NFL: a released player has no team');
assert.equal(currentTeam({ team: 'kc' }, [{ team: 'den' }], 'nba'), 'den', 'NBA: the latest box score');
const moved = rankGameProps({ ...args, rows: rows.map((r) => (r.player_id === 'p0' ? { ...r, team: 'bos' } : r)) });
assert.ok(moved.skipped.team_changed >= 1 && !moved.picks.some((p) => p.player_id === 'p0'), 'a player who moved teams is not ranked on his old role');
const nflGame = { ...game, home_team: 'kc', away_team: 'den' };
const nflTeam = (t) => (t === 'lal' ? 'kc' : t === 'gs' ? 'den' : t);
const nflArgs = { ...args, sport: 'nfl', game: nflGame, injuries: { ...injuries, reports: [] },
  lines: lines.filter((l) => l.player_name === 'Test One').map((l) => ({ ...l, home_team: 'Kansas City Chiefs', away_team: 'Denver Broncos' })),
  players: players.map((p) => ({ ...p, team: nflTeam(p.team), status: 'ACT' })), rows: rows.map((r) => ({ ...r, team: nflTeam(r.team), opponent: nflTeam(r.opponent) })) };
assert.ok(rankGameProps(nflArgs).matching.name >= 1 && !rankGameProps(nflArgs).skipped.team_changed, 'NFL fixture: the line reaches the player');
const nflMoved = rankGameProps({ ...nflArgs, rows: nflArgs.rows.map((r) => (r.player_id === 'p0' ? { ...r, team: 'buf' } : r)) });
assert.ok(nflMoved.skipped.team_changed >= 1 && nflMoved.picks.length === 0, 'NFL: players.csv says this game, the last box score says another team: not ranked on the old role');
const nflReserve = rankGameProps({ ...nflArgs, players: nflArgs.players.map((p) => ({ ...p, status: p.player_id === 'p0' ? 'RES' : 'ACT' })) });
assert.ok(nflReserve.skipped.not_on_active_roster >= 1 && nflReserve.picks.length === 0, 'NFL: a player on injured reserve is not ranked');
const unknown = rankGameProps({ ...args, lines: [...lines, { ...normalized, player_name: 'Nobody Here' }] });
assert.equal(unknown.skipped.unmatched_player, 1);
assert.deepEqual([...unknown.unmatched_names], ['Nobody Here'], 'unmatched names are kept for the count (never in a response)');
assert.ok(!('unmatched_names' in JSON.parse(JSON.stringify(unknown))));
// Game spreads and totals from the sportsbook request (NBA): main row per
// book, median across books, team totals and other books left out.
const gl = (key, outcomes, extra = {}) => ({ key, last_update: at, outcomes, ...extra });
const books = [
  { key: 'draftkings', markets: [gl('spreads', [{ name: 'Los Angeles Lakers', side: 'home', price: -110, point: -4.5 }, { name: 'Golden State Warriors', side: 'away', price: -110, point: 4.5 }], { line_type: 'main' }),
    gl('spreads', [{ name: 'Los Angeles Lakers', side: 'home', price: 200, point: -10.5 }, { name: 'Golden State Warriors', side: 'away', price: -250, point: 10.5 }], { line_type: 'alternate' }),
    gl('totals', [{ name: 'Over', price: -110, point: 228.5 }, { name: 'Under', price: -110, point: 228.5 }], { team: null, line_type: 'main' }),
    gl('totals', [{ name: 'Over', price: -110, point: 117.5 }, { name: 'Under', price: -110, point: 117.5 }], { team: 'Los Angeles Lakers' })] },
  { key: 'fanduel', markets: [gl('spreads', [{ name: 'Los Angeles Lakers', price: -112, point: -5.5 }, { name: 'Golden State Warriors', price: -108, point: 5.5 }]),
    gl('spreads', [{ name: 'Los Angeles Lakers', price: -300, point: -1.5 }, { name: 'Golden State Warriors', price: 240, point: 1.5 }]),
    gl('totals', [{ name: 'Over', price: -105, point: 229.5 }, { name: 'Under', price: -115, point: 229.5 }])] },
  { key: 'prizepicks', markets: [gl('totals', [{ name: 'Over', price: -110, point: 300 }, { name: 'Under', price: -110, point: 300 }])] },
];
const gameLines = normalizeGameLines([{ ...event, bookmakers: books }], 'nba', now);
assert.deepEqual(gameLines.map(({ observed_utc, ...g }) => g), [{ event_id: 'provider-g1', home_team: 'Los Angeles Lakers', away_team: 'Golden State Warriors', start_utc: game.start_utc, total: 229, home_margin: 5, books: 2,
  book: { home_win: null, home_cover: 0.5023, over: 0.4943, books: 2, method: 'shifted' } }],
  'home favored by the median of 4.5 and 5.5; total the median of 228.5 and 229.5; the books split around both, so each book\'s chance is moved half a point to 5 and 229 (labeled shifted)');
// A third book on DraftKings' numbers: the median is 4.5 / 228.5, and only the
// books at those exact lines give the cover and over chances (Shin, median).
const third = { key: 'betmgm', markets: [gl('spreads', [{ name: 'Los Angeles Lakers', side: 'home', price: -115, point: -4.5 }, { name: 'Golden State Warriors', side: 'away', price: -105, point: 4.5 }], { line_type: 'main' }),
  gl('totals', [{ name: 'Over', price: -120, point: 228.5 }, { name: 'Under', price: 100, point: 228.5 }], { team: null, line_type: 'main' })] };
const agreed = normalizeGameLines([{ ...event, bookmakers: [...books, third] }], 'nba', now)[0];
assert.deepEqual([agreed.home_margin, agreed.total, agreed.books, agreed.book.books], [4.5, 228.5, 3, 2], 'the median line, and two books priced it');
assert.ok(agreed.book.home_cover > 0.5 && agreed.book.home_cover < 0.52 && agreed.book.over > 0.5 && agreed.book.over < 0.53, 'cover and over chances from the two books at those lines only: ' + JSON.stringify(agreed.book));
// Moneylines (h2h, 2026-11-12): the books' no-vig home win chance, median across books.
const withH2h = books.map((b, i) => (i < 2 ? { ...b, markets: [...b.markets, gl('h2h', [{ name: 'Los Angeles Lakers', side: 'home', price: i ? -200 : -180 }, { name: 'Golden State Warriors', side: 'away', price: i ? 170 : 150 }])] } : b));
const h2hLines = normalizeGameLines([{ ...event, bookmakers: withH2h }], 'nba', now);
assert.ok(h2hLines[0].book.home_win > 0.63 && h2hLines[0].book.home_win < 0.66, 'home win: the median of the two books\' no-vig chances');
assert.ok(lineMatchesGame(gameLines[0], game, 'nba'), 'a game line finds its stored game');
assert.deepEqual(normalizeGameLines([{ ...event, live: true, bookmakers: books }], 'nba', now), [], 'nothing once the game is live');
assert.deepEqual(normalizeGameLines([{ ...event, bookmakers: [books[0]].map((b) => ({ ...b, markets: b.markets.map((m) => ({ ...m, suspended_at: at })) })) }], 'nba', now), [], 'a suspended market is not read');
const oneTeam = rankGameProps({ ...args, rows: rows.map((r) => ({ ...r, team: 'lal', opponent: 'gs' })) });
assert.equal(oneTeam.picks.length, 1, 'never fill the opponent slot with a second teammate');
assert.equal(oneTeam.state, 'limited');
assert.ok(!ranked.picks.some((p) => p.player_name === 'Test Out'));
assert.equal(ranked.availability[0].status, 'Out');
assert.ok(ranked.picks.every((p) => p.basis === 'history_only' && p.model === null));
assert.ok(ranked.picks[0].evidence.some((e) => e.label === 'Opponent defense'));
assert.ok(ranked.picks[0].evidence.some((e) => e.label === 'Workload & rest'));
assert.equal(ranked.picks[0].features.workload.last5, 32, 'research snapshot includes numeric features, not only prose');
assert.equal(ranked.picks[0].history.games, 20);
assert.deepEqual(rankGameProps({ ...args, rows: rows.concat({ ...rows[0], date: '2026-11-05', stats: { points: 9999 } }) }).picks, ranked.picks, 'target-day rows cannot leak into history');
assert.equal(rankGameProps({ ...args, injuries: { ...injuries, state: 'stale' } }).state, 'waiting');
assert.equal(rankGameProps({ ...args, injuries: { ...injuries, observed_utc: '2026-11-05T16:00Z' } }).picks.length, 0);
assert.equal(rankGameProps({ ...args, game: { ...game, status: 'postponed' } }).state, 'closed');
assert.equal(rankGameProps({ ...args, now: Date.parse(game.start_utc) }).picks.length, 0);
assert.equal(rankGameProps({ ...args, lines: lines.map((l) => ({ ...l, observed_utc: '2026-11-05T16:00Z' })) }).picks.length, 0);
assert.equal(rankGameProps({ ...args, players: players.slice(0, 1) }).picks.length, 1);
assert.equal(rankGameProps({ ...args, rows: rows.slice(0, 4) }).picks.length, 0);
assert.equal(rankGameProps({ ...args, injuries: { ...injuries, reports: [...injured, { name: 'Test One', status: 'Questionable' }] } }).picks.length, 1);
assert.equal(rankGameProps({ ...args, injuries: { ...injuries, reports: [...injured, { name: 'Test One', status: 'Available', detail: 'A minutes restriction is expected.' }] } }).picks.length, 1);
// Questionable players (2026-12-11, a day-to-day star had no board lines):
// skipped from the picks as `questionable`, Out as `out`; the MCP board keeps
// his lines (keepQuestionable) tagged `availability`, never as a pick.
const dtd = { ...injuries, reports: [...injured, { name: 'Test One', team: 'lal', status: 'Day-To-Day', detail: 'He is questionable for Friday’s game due to a left knee contusion.' }] };
const dtdDefault = rankGameProps({ ...args, injuries: dtd, includeCandidates: true });
assert.ok(dtdDefault.skipped.questionable >= 1 && dtdDefault.skipped.out >= 1 && !('availability_unresolved_or_out' in dtdDefault.skipped), 'questionable and Out are counted apart: ' + JSON.stringify(dtdDefault.skipped));
assert.ok(!(dtdDefault.ranked_candidates || []).some((c) => c.player_id === 'p0'), 'the scan leaves a questionable player out');
assert.deepEqual(dtdDefault.player_skips.p0, { questionable: 2 }, 'why each player was left out is kept (not enumerable)');
assert.ok(!('player_skips' in JSON.parse(JSON.stringify(dtdDefault))));
const dtdBoard = rankGameProps({ ...args, injuries: dtd, includeCandidates: true, keepWeak: true, keepQuestionable: true });
const p0Lines = dtdBoard.ranked_candidates.filter((c) => c.player_id === 'p0');
assert.equal(p0Lines.length, 2, 'the board keeps both of his lines');
assert.ok(p0Lines.every((c) => c.availability?.state === 'questionable' && c.availability.status === 'Day-To-Day' && /knee/.test(c.availability.detail)), 'tagged with his report');
assert.ok(p0Lines[0].evidence.some((e) => e.label === 'His availability') && !p0Lines[0].evidence.some((e) => e.label === 'Lineup risk' && /Test One/.test(e.text)), 'his own report is his availability, not a teammate\'s lineup risk');
assert.ok(!dtdBoard.picks.some((c) => c.player_id === 'p0') && dtdBoard.picks.length === 1, 'never one of the picks');
assert.ok(!dtdBoard.ranked_candidates.some((c) => c.player_id === 'p2'), 'Out stays off the board');
const limitedBoard = rankGameProps({ ...args, injuries: { ...injuries, reports: [...injured, { name: 'Test Two', team: 'gs', status: 'Active', detail: 'He will play on a minutes restriction.' }] }, includeCandidates: true, keepWeak: true, keepQuestionable: true });
assert.ok(limitedBoard.ranked_candidates.filter((c) => c.player_id === 'p1').every((c) => c.availability?.state === 'limited'), 'a minutes limit is tagged limited');
const wontPlay = rankGameProps({ ...args, injuries: { ...injuries, reports: [...injured, { name: 'Test One', team: 'lal', status: 'Day-To-Day', detail: 'He won’t play Friday.' }] }, includeCandidates: true, keepWeak: true, keepQuestionable: true });
assert.ok(wontPlay.skipped.out >= 2 && !wontPlay.ranked_candidates.some((c) => c.player_id === 'p0'), '"won\'t play" in the report counts as out');
// Star check: a 28+ minute regular with no line is named, with why.
const stars = starsWithoutLines({ sport: 'nba', game, rows, players, ranked: dtdDefault, lines, reports: dtd.reports });
assert.deepEqual(stars.map((x) => [x.player_id, x.team, x.reason]), [['p0', 'lal', 'questionable']], 'Test One is a star kept out as questionable; Test Out is Out (expected), Test Two has lines: ' + JSON.stringify(stars));
assert.ok(/questionable/.test(stars[0].why) && stars[0].minutes === 32 && stars[0].status === 'Day-To-Day');
const noLine = starsWithoutLines({ sport: 'nba', game, rows, players, ranked: rankGameProps({ ...args, lines: lines.filter((l) => l.player_name !== 'Test Two'), includeCandidates: true, keepWeak: true, keepQuestionable: true }), lines: lines.filter((l) => l.player_name !== 'Test Two'), reports: injured });
assert.deepEqual(noLine.map((x) => [x.player_id, x.reason]), [['p1', 'no_line']], 'a star PrizePicks posts nothing for');
assert.deepEqual(starsWithoutLines({ sport: 'nba', game, rows: rows.map((r) => ({ ...r, minutes: 20 })), players, ranked: dtdDefault, lines, reports: dtd.reports }), [], 'bench players are not stars');
assert.deepEqual(starsWithoutLines({ sport: 'nba', game, rows, players, ranked: dtdDefault, lines: [], reports: dtd.reports }), [], 'no lines posted for the game yet: nobody is flagged');
assert.deepEqual(starsWithoutLines({ sport: 'nba', game, rows, players, ranked: wontPlay, lines, reports: [...injured, { name: 'Test One', team: 'lal', status: 'Day-To-Day', detail: 'He won\u2019t play Friday.' }] }), [], 'a star whose report says he will not play is expected to have no line');
assert.deepEqual(starsWithoutLines({ sport: 'nfl', game, rows, players, ranked: dtdDefault, lines, reports: dtd.reports }), [], 'NBA only');
assert.deepEqual(starsWithoutLines({ sport: 'nba', game, rows, players, ranked: dtdBoard, lines, reports: dtd.reports }), [], 'nobody missing once the board keeps him');
const push = rankGameProps({ ...args, lines: [ { ...lines[0], threshold: 20 } ] }).picks[0];
assert.ok(push.history.pushes > 0 && push.history.hits < push.history.games, 'pushes never count as wins');

let calls = [];
const fetchImpl = async (url, options) => {
  calls.push({ url: String(url), headers: options.headers });
  return new Response(JSON.stringify(String(url).endsWith('/lineups') ? { games: [] } : String(url).includes('prop-line') ? [event] : { status: 'success', timestamp: at, injuries: [] }), { status: 200 });
};
const sources = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl });
assert.equal(sources.lines.state, 'ok');
assert.equal(sources.lines.lines.length, 1);
assert.equal(sources.injuries.state, 'ok');
assert.ok(calls.every((c) => !c.url.includes('fixture-secret')), 'key travels in a header, never in a URL');
assert.ok(!JSON.stringify(sources).includes('fixture-secret'), 'key never reaches the response');
assert.equal(calls.filter((c) => c.url.includes('prop-line')).length, 6, 'NBA uses six bulk requests (PrizePicks, book players, book games, the extra books, lineups and, since 2026-12-22, the injury feed for the official report), never one per game');
{
  // 2026-12-10: the book grid's extra books (Underdog, Polymarket US, Hard
  // Rock) have ONE request of their own; riding the pricing books' player
  // request pushed it past its 64 MB cap on a full slate and every NBA scan
  // lost its book prices.
  const booksOf = (u) => (new URL(u).searchParams.get('bookmakers') || '').split(',');
  const marketsOf = (u) => (new URL(u).searchParams.get('markets') || '').split(',');
  const odds = calls.filter((c) => c.url.includes('prop-line') && c.url.includes('/odds') && !booksOf(c.url).includes('prizepicks'));
  const extraCall = odds.filter((c) => booksOf(c.url).includes('underdog'));
  assert.equal(extraCall.length, 1, 'one extra-books request');
  // Since 2026-12-11 the pick'em apps ride the same request (no new one).
  assert.deepEqual(booksOf(extraCall[0].url).sort(), ['dabble', 'hardrock', 'parlayplay', 'pick6', 'polymarket_us', 'sleeper', 'underdog'], 'the extra-books request carries only the extra books and the pick\'em apps');
  assert.ok(marketsOf(extraCall[0].url).includes('player_points') && marketsOf(extraCall[0].url).includes('spreads'), 'player and game markets in that one request');
  assert.ok(odds.filter((c) => c !== extraCall[0]).every((c) => !['underdog', 'polymarket_us', 'hardrock', 'sleeper', 'dabble', 'parlayplay', 'pick6'].some((b) => booksOf(c.url).includes(b))), 'the pricing requests carry no extra book or app');
  assert.equal(sources.reference.extra_books_state, 'ok');
  let offCalls = 0;
  await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret', SPORTS_UNDERDOG: '0' }, fetchImpl: async (u, o) => { if (String(u).includes('prop-line')) offCalls++; return fetchImpl(u, o); } });
  assert.equal(offCalls, 5, 'SPORTS_UNDERDOG=0 spends no extra-books request (the five: PrizePicks, book players, book games, lineups, the injury feed)');
  // An extra-books read over its cap leaves the pricing books and the game
  // lines up; the grid just lacks the extra books.
  const extraTooBig = async (u, o) => (String(u).includes('prop-line') && booksOf(String(u)).includes('underdog') ? new Response('[]', { headers: { 'content-length': String(65 * 1024 * 1024) } }) : fetchImpl(u, o));
  const big = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: extraTooBig });
  assert.equal(big.reference.state, 'ok', 'an oversized extra-books read never takes the book prices down');
  assert.equal(big.reference.game_lines_state, 'ok');
  assert.equal(big.reference.extra_books_state, 'unavailable');
  assert.equal(big.reference.extra_books_fail_kind, 'too_large');
  assert.deepEqual(big.reference.grid_quotes, []);
  // The extra books' game rows still reach the game lines' per-book rows
  // (joined by event id), kept apart from the median.
  const gameEv = (books) => [{ ...event, bookmakers: books }];
  const pair = (key, total) => ({ key, markets: [{ key: 'totals', last_update: at, outcomes: [{ name: 'Over', point: total, price: -110 }, { name: 'Under', point: total, price: -110 }] }] });
  const joined = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, parts: ['reference', 'game_lines'], fetchImpl: async (u) => {
    const url = String(u);
    if (!url.includes('prop-line')) return fetchImpl(u, {});
    if (booksOf(url).includes('underdog')) return new Response(JSON.stringify(gameEv([pair('hardrock', 240.5)])));
    if (marketsOf(url).includes('spreads')) return new Response(JSON.stringify(gameEv([pair('draftkings', 228.5), pair('fanduel', 228.5)])));
    return new Response(JSON.stringify([event]));
  } });
  const g0 = joined.reference.game_lines[0];
  assert.equal(g0.total, 228.5, 'an extra book never moves the books\' median');
  assert.ok(g0.by_book?.some((b) => b.book === 'hardrock' && b.extra), 'the extra book still shows in the per-book rows');
}
{
  // The game markets are their own request: a refused or oversized game read
  // never takes the player prices down (2026-11-12), and the other way round.
  const marketsOf = (u) => (new URL(u).searchParams.get('markets') || '').split(',');
  const pricing = (c) => c.url.includes('prop-line') && !c.url.includes('prizepicks') && !c.url.includes('underdog');
  const playerCall = calls.find((c) => pricing(c) && marketsOf(c.url).includes('player_points'));
  const gameCall = calls.find((c) => pricing(c) && marketsOf(c.url).includes('spreads'));
  assert.ok(playerCall && !['spreads', 'totals', 'h2h'].some((m) => marketsOf(playerCall.url).includes(m)), 'the player price request carries no game markets');
  assert.deepEqual(marketsOf(gameCall.url).sort(), ['h2h', 'spreads', 'totals'], 'the game request carries only spreads, totals and moneylines');
  assert.equal(sources.reference.state, 'ok');
  assert.equal(sources.reference.game_lines_state, 'ok');
  const split = (failGames, status) => async (url) => {
    const u = String(url);
    if (!u.includes('prop-line')) return new Response(JSON.stringify({ status: 'success', timestamp: at, injuries: [] }), { status: 200 });
    if (u.endsWith('/lineups')) return new Response(JSON.stringify({ games: [] }));
    const games = new URL(u).searchParams.get('markets').includes('spreads');
    return games === failGames ? new Response('{}', { status }) : new Response(JSON.stringify([event]), { status: 200 });
  };
  const gamesDown = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: split(true, 422) });
  assert.equal(gamesDown.reference.state, 'ok', 'a failed game read leaves the player prices up');
  assert.equal(gamesDown.reference.game_lines_state, 'unavailable');
  assert.equal(gamesDown.reference.game_lines_http_status, 422, 'the provider status is kept for the log');
  assert.deepEqual(gamesDown.reference.game_lines, []);
  const playersDown = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: split(false, 500) });
  assert.equal(playersDown.reference.state, 'unavailable');
  assert.equal(playersDown.reference.http_status, 500);
  assert.equal(playersDown.reference.game_lines_state, 'ok', 'a failed player read leaves the game lines up');
  const rateLimited = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: split(true, 429) });
  assert.equal(rateLimited.reference.game_lines_state, 'rate_limited');
  // A game read that arrives but cannot be turned into game rows is
  // `unreadable` with fail kind `parse`, not a network failure (2026-12-14).
  const unparsable = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: async (url) => {
    const u = String(url);
    if (!u.includes('prop-line')) return new Response(JSON.stringify({ status: 'success', timestamp: at, injuries: [] }), { status: 200 });
    if (u.endsWith('/lineups')) return new Response(JSON.stringify({ games: [] }));
    const games = new URL(u).searchParams.get('markets').includes('spreads');
    return new Response(JSON.stringify(games ? [{ ...event, bookmakers: { not: 'a list' } }] : [event]), { status: 200 });
  } });
  assert.equal(unparsable.reference.game_lines_state, 'unreadable', 'a game read that cannot be parsed is unreadable');
  assert.equal(unparsable.reference.game_lines_fail_kind, 'parse');
  assert.equal(unparsable.reference.game_lines_http_status, undefined, 'no provider status on a parse failure');
  assert.deepEqual(unparsable.reference.game_lines, []);
  assert.equal(unparsable.reference.state, 'ok', 'an unreadable game read leaves the player prices up');
  let skippedCalls = 0;
  const skipped = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, parts: ['lines', 'injuries', 'reference'],
    fetchImpl: async (url) => { if (String(url).includes('prop-line')) skippedCalls++; return split(true, 500)(url); } });
  assert.equal(skippedCalls, 4, 'leaving game_lines out of parts saves the game request (PrizePicks, book players, extra books, the injury feed)');
  assert.equal(skipped.reference.game_lines_state, 'skipped');
  assert.equal(skipped.reference.state, 'ok');
}
// The larger NBA reference-book response must not blank the price comparison.
// Test both declared size and streamed size; all other feeds keep their cap.
{
  const large = ' '.repeat(40 * 1024 * 1024) + '[]';
  const fetchLarge = async () => new Response(large);
  const read = (sport, parts, fetcher = fetchLarge) => loadPropSources({ sport, now, parts,
    env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: fetcher });
  assert.equal((await read('nba', ['reference'])).reference.state, 'ok', 'NBA references may exceed the old 16 and 32 MB caps');
  assert.equal((await read('nfl', ['reference'])).reference.state, 'ok', 'NFL references get the same 64 MB room since 2026-12-03');
  assert.equal((await read('mlb', ['reference'])).reference.state, 'unavailable', 'MLB keeps its existing cap');
  // NBA and NFL game reads get the same 64 MB room since 2026-12-14; MLB's keeps 16 MB.
  assert.equal((await read('nfl', ['reference', 'game_lines'])).reference.game_lines_state, 'ok', 'NFL game lines may exceed the old 16 MB cap');
  assert.equal((await read('nba', ['reference', 'game_lines'])).reference.game_lines_state, 'ok', 'NBA game lines get the same room');
  assert.equal((await read('mlb', ['reference', 'game_lines'])).reference.game_lines_fail_kind, 'too_large', 'MLB game lines keep their cap');
  assert.equal((await read('nba', ['lines'])).lines.state, 'unavailable', 'PrizePicks keeps its existing cap');
  const hugeHeader = async () => new Response('[]', { headers: { 'content-length': String(65 * 1024 * 1024) } });
  assert.equal((await read('nba', ['reference'], hugeHeader)).reference.state, 'unavailable', 'oversized declared responses are refused');
  const hugeStream = async () => new Response(' '.repeat(64 * 1024 * 1024) + '[]');
  assert.equal((await read('nba', ['reference'], hugeStream)).reference.state, 'unavailable', 'oversized streams are refused without a content-length header');
  // A failed read with no HTTP status names a fixed kind for the run log.
  assert.equal((await read('nba', ['reference'], hugeStream)).reference.fail_kind, 'too_large', 'an oversized read says so');
  const timedOut = async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
  assert.equal((await read('nba', ['reference'], timedOut)).reference.fail_kind, 'timeout', 'a timed-out read says so');
  assert.equal((await read('nba', ['reference'], async () => new Response('{bad'))).reference.fail_kind, 'bad_json', 'a broken body says so');
  const refused = await read('nba', ['reference'], async () => new Response('{}', { status: 500 }));
  assert.equal(refused.reference.http_status, 500);
  assert.equal(refused.reference.fail_kind, undefined, 'an HTTP failure keeps its status and no kind');
}
// 2026-12-11: a pricing-books read over its size cap is read again as two
// halves of its markets and joined by event (the Dec 10 14-game NBA slate
// passed 64 MB and nine scans lost every book price). PropLine's own
// request count (X-Daily-Used) rides along for the scan log.
{
  const marketsOf = (u) => (new URL(u).searchParams.get('markets') || '').split(',');
  const booksOf = (u) => (new URL(u).searchParams.get('bookmakers') || '').split(',');
  const pair = (key, desc, point, stamp = true) => ({ key, period: null, line_type: 'main', ...(stamp ? { last_update: at } : {}), outcomes: [
    { name: 'Over', side: 'over', description: desc, point, price: -110, last_seen_at: at }, { name: 'Under', side: 'under', description: desc, point, price: -110, last_seen_at: at }] });
  const seen = [];
  const fetcher = async (url) => {
    const u = String(url);
    if (!u.includes('prop-line')) return new Response(JSON.stringify({ status: 'success', timestamp: at, injuries: [] }));
    const ms = marketsOf(u), quota = { 'x-daily-used': String(400 + seen.length), 'x-daily-limit': '1000' };
    seen.push({ markets: ms, books: booksOf(u) });
    if (booksOf(u).includes('prizepicks') || ms.includes('spreads')) return new Response(JSON.stringify([event]), { headers: quota });
    if (ms.length >= 12) return new Response('[]', { headers: { 'content-length': String(65 * 1024 * 1024) } });
    // The rebounds half sends its update time on the book only, so the join
    // must carry it onto the markets it moves.
    const bk = (key) => ({ key, ...(ms.includes('player_rebounds') ? { last_update: at } : {}),
      markets: [ms.includes('player_points') ? pair('player_points', 'Test One', 15.5) : null, ms.includes('player_rebounds') ? pair('player_rebounds', 'Test One', 6.5, false) : null].filter(Boolean) });
    return new Response(JSON.stringify([{ ...event, bookmakers: [bk('draftkings'), bk('fanduel')] }]), { headers: quota });
  };
  const r = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret', SPORTS_UNDERDOG: '0' }, parts: ['reference'], fetchImpl: fetcher });
  assert.equal(r.reference.state, 'ok', 'an oversized books read is read again in halves');
  const pricing = seen.filter((c) => !c.books.includes('prizepicks') && !c.markets.includes('spreads'));
  assert.equal(pricing.length, 3, 'one full read, then two halves');
  assert.deepEqual([...pricing[1].markets, ...pricing[2].markets].sort(), [...pricing[0].markets].sort(), 'the halves cover every market once');
  assert.ok(pricing[1].markets.includes('player_points') && pricing[2].markets.includes('player_rebounds'), 'every other market: points and rebounds land in different halves');
  const stats = new Set(r.reference.quotes.map((q) => q.stat));
  assert.ok(stats.has('points') && stats.has('rebounds'), 'both halves reach the quotes, joined by event: ' + [...stats].join(','));
  assert.equal(new Set(r.reference.quotes.map((q) => q.book)).size, 2, 'each book keeps its markets from both halves');
  assert.equal(r.reference.raw_events.length, 1, 'one event after the join');
  assert.deepEqual(r.split_reads, ['books:2']);
  const moved = r.reference.raw_events[0].bookmakers.flatMap((b) => b.markets).filter((m) => m.key === 'player_rebounds');
  assert.ok(moved.length === 2 && moved.every((m) => m.last_update === at), 'a moved market keeps its own book\'s update time');
  assert.deepEqual(r.propline_quota, { used: 402, limit: 1000 }, 'the highest PropLine request count seen');
  // Small reads never split (the 64 MB room is unchanged).
  const small = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, parts: ['reference'], fetchImpl: async () => new Response('[]') });
  assert.equal(small.split_reads, undefined);
  assert.equal(small.propline_quota, undefined, 'no quota header, no quota');
  // A half still too big is read as quarters (12 markets: 3 each).
  const quarters = [];
  const q = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret', SPORTS_UNDERDOG: '0' }, parts: ['reference'], fetchImpl: async (u) => {
    const ms = marketsOf(String(u)); if (!String(u).includes('prop-line')) return new Response('[]');
    if (booksOf(String(u)).includes('prizepicks') || ms.includes('spreads')) return new Response(JSON.stringify([event]));
    if (ms.length > 3) return new Response('[]', { headers: { 'content-length': String(65 * 1024 * 1024) } });
    quarters.push(ms); return new Response(JSON.stringify([{ ...event, bookmakers: [{ key: 'draftkings', markets: [] }] }])); } });
  assert.equal(q.reference.state, 'ok', 'a half still over the cap is read as quarters');
  assert.equal(quarters.length, 4);
  assert.equal(new Set(quarters.flat()).size, 12, 'the quarters cover every market once');
  assert.deepEqual(q.split_reads, ['books:4']);
  // A quarter that is still too big fails the read as before (no deeper split).
  let n = 0;
  const allBig = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret', SPORTS_UNDERDOG: '0' }, parts: ['reference'], fetchImpl: async (u) => { if (String(u).includes('prop-line')) n++; return new Response('[]', { headers: { 'content-length': String(65 * 1024 * 1024) } }); } });
  assert.equal(allBig.reference.fail_kind, 'too_large');
  assert.equal(n, 7, 'at most seven requests for a read that stays too big');
  // The game read gets the same split since 2026-12-14 (NFL's game read went
  // over its 16 MB cap): a read over the cap is read again as market halves,
  // spreads + moneylines and totals, and both halves reach the game lines.
  const gameReads = [];
  const ml = { key: 'h2h', last_update: at, outcomes: [{ name: event.home_team, price: -150 }, { name: event.away_team, price: 130 }] };
  const tot = { key: 'totals', last_update: at, outcomes: [{ name: 'Over', point: 228.5, price: -110 }, { name: 'Under', point: 228.5, price: -110 }] };
  const games = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret', SPORTS_UNDERDOG: '0' }, parts: ['reference', 'game_lines'], fetchImpl: async (u) => {
    const url = String(u), ms = marketsOf(url);
    if (!url.includes('prop-line')) return new Response('[]');
    if (!ms.some((m) => ['spreads', 'totals', 'h2h'].includes(m))) return new Response(JSON.stringify([event]));
    gameReads.push(ms);
    if (ms.length === 3) return new Response('[]', { headers: { 'content-length': String(65 * 1024 * 1024) } });
    const markets = [ms.includes('h2h') ? ml : null, ms.includes('totals') ? tot : null].filter(Boolean);
    return new Response(JSON.stringify([{ ...event, bookmakers: [{ key: 'draftkings', markets }, { key: 'fanduel', markets }] }]));
  } });
  assert.equal(games.reference.game_lines_state, 'ok', 'an oversized game read is read again in halves');
  assert.equal(gameReads.length, 3, 'one full game read, then two halves');
  assert.deepEqual(gameReads.slice(1).map((m) => m.join(',')).sort(), ['spreads,h2h', 'totals'], 'the halves cover every game market once');
  const gl = games.reference.game_lines[0];
  assert.equal(gl?.total, 228.5, 'the totals half reaches the game lines');
  assert.ok(gl?.by_book?.some((b) => b.ml), 'the moneyline half reaches the game lines');
  assert.deepEqual(games.split_reads, ['games:2'], 'the log names the split game read');
}
const failed = await loadPropSources({ sport: 'nba', now, env: { PROPLINE_API_KEY: 'fixture-secret' }, fetchImpl: async () => new Response('{}', { status: 429 }) });
assert.equal(failed.lines.state, 'rate_limited');
assert.equal(failed.lines.lines.length, 0);
const missing = await loadPropSources({ sport: 'nba', now, env: {}, fetchImpl });
assert.equal(missing.lines.state, 'not_configured');

const res = () => ({ headers: {}, setHeader(k,v) { this.headers[k] = v; }, status(s) { this.code=s;return this; }, json(b) { this.body=b;return this; } });
let feedCalls = 0;
const deps = { env: { PRIVATE_DATA_ENABLED: '1' }, getSession: async () => null, store: { rawGet: async () => null }, now: () => now, loadPropSources: async () => { feedCalls++; return sources; } };
const req = { method: 'GET', query: { sports: 'props', sport: 'nba' }, headers: {} };
const denied = res(); await handleSportsRequest(req, denied, deps);
assert.equal(denied.code, 403); assert.equal(feedCalls, 0, 'no upstream calls before Owner authorization');
const owned = { ...deps, getSession: async () => ({ sub: 'owner', tr: true, tp: true }) };
const asked = res(); await handleSportsRequest(req, asked, owned);
assert.deepEqual([asked.code, asked.body.state, feedCalls], [200, 'needs_refresh', 0], 'a page open never builds a board (2026-12-24)');
const accepted = res(); await handleSportsRequest({ ...req, query: { ...req.query, refresh: '1' } }, accepted, owned);
assert.equal(accepted.code, 200); assert.equal(feedCalls, 1);
assert.equal(accepted.headers['Cache-Control'], 'private, no-store');
assert.ok(!JSON.stringify(accepted.body).includes('fixture-secret'));

// Persist only the first two distinct-player picks, under a lease, and
// never rewrite their line/evidence when live rankings change.
const objects = new Map(), leases = new Set();
const store = { backend: 'r2', rawGet: async (key) => objects.has(key) ? Buffer.from(objects.get(key)) : null,
  rawPut: async (key, value) => { objects.set(key, String(value)); },
  withLease: async (key, fn) => { if (leases.has(key)) return { busy: true }; leases.add(key); try { await fn(() => {}); return { busy: false }; } finally { leases.delete(key); } } };
const view = { sport: 'nba', rank_version: 'props-rank-test', sources: { lines: { provider: 'fixture' }, injuries: { observed_utc: at } }, games: [{ ...ranked, start_utc: game.start_utc, season: 2026 }] };
assert.equal((await capturePropPicks({ store, view, now })).added, 2);
const recordKey = sportsKey('prop-record', { sport: 'nba', season: 2026 });
const saved = objects.get(recordKey);
const altered = { ...view, games: view.games.map((g) => ({ ...g, picks: g.picks.map((p) => ({ ...p, threshold: 999, rank_score: 99 })) })) };
assert.equal((await capturePropPicks({ store, view: altered, now })).added, 0);
assert.equal(objects.get(recordKey), saved, 'first issued lines and scores are immutable');
assert.equal((await capturePropPicks({ store, view: { ...view, games: [{ ...view.games[0], game_id: 'late', picks: view.games[0].picks.map((p) => ({ ...p, game_id: 'late' })) }] }, now: Date.parse(game.start_utc) + 1 })).added, 0, 'no hindsight capture');
const extras = ['push-game', 'void-game', 'pending-game'].map((id) => ({ ...view.games[0], game_id: id, picks: [{ ...ranked.picks[0], game_id: id, threshold: 20 }] }));
await Promise.all([capturePropPicks({ store, view: { ...view, games: extras }, now }), capturePropPicks({ store, view: { ...view, games: extras }, now })]);
const frozen = JSON.parse(objects.get(recordKey)).picks;
assert.equal(frozen.length, 5, 'concurrent scans do not duplicate picks');
assert.ok(frozen.every((p) => Date.parse(p.issued_utc) < Date.parse(p.game_start_utc)));
const load = async (kind) => {
  if (kind === 'prop-record') return JSON.parse(objects.get(recordKey));
  if (kind === 'games') return { games: [{ ...game, status: 'final' }, { ...game, game_id: 'push-game', status: 'final' }, { ...game, game_id: 'void-game', status: 'canceled' }, { ...game, game_id: 'pending-game', status: 'final' }] };
  if (kind === 'player-games') return { rows: frozen.filter((p) => !['void-game', 'pending-game'].includes(p.game_id)).map((p, i) => ({ game_id: p.game_id, player_id: p.player_id, played: true, stats: { [p.stat]: p.game_id === 'push-game' ? 20 : p.threshold + (i === 0 ? 1 : -1) } })) };
  return null;
};
const record = await propRecordView({ load, sport: 'nba', seasons: [2026], now, all: true });
assert.equal(record.summary.wins, 1); assert.equal(record.summary.losses, 1);
assert.equal(record.summary.pushes, 1); assert.equal(record.summary.voids, 1); assert.equal(record.summary.pending, 1);
assert.equal(record.summary.win_rate, 0.5, 'push/void/pending are excluded from win rate');
assert.deepEqual(record.summary.win_range, { low: 0.0945, high: 0.9055 }, 'Wilson 95% range beside the win rate');
assert.deepEqual([record.summary.breakeven.rate, record.summary.breakeven.verdict], [0.57735, 'not_proven'], 'two picks prove nothing against the 2-pick 3x break-even');
assert.ok(record.by_stat[Object.keys(record.by_stat)[0]].win_range !== undefined, 'every split carries its own range');
assert.equal(RECORD_BREAKEVEN.rate, 0.57735);
assert.deepEqual([breakevenCheck(159, 283).verdict, breakevenCheck(700, 1000).verdict, breakevenCheck(36, 86).verdict, breakevenCheck(0, 0).verdict], ['not_proven', 'above', 'below', null], 'verdict only when the whole range clears the bar');
assert.equal(record.records.find((p) => p.game_id === 'pending-game').result, 'awaiting_stats');
assert.equal(record.records[0].rank_version, 'props-rank-test');
assert.ok(record.records.every((p) => Array.isArray(p.evidence)), 'research export keeps original rationale');
assert.equal(record.summary.model_check.samples, 0, 'rank scores are not probability forecasts');
{ // An NBA pick (any rules, nba-market too) whose player has no row once his team's rows are stored did not play: void (2026-12-11).
  const pick = { ...frozen.find((p) => p.game_id === 'pending-game'), rank_version: 'nba-market-1', team: 'mem' };
  const view = async (rows) => (await propRecordView({ load: async (kind, o) => kind === 'prop-record' ? { picks: [pick] } : kind === 'player-games' ? { rows } : load(kind, o), sport: 'nba', seasons: [2026], now, all: true })).records[0].result;
  const mate = { game_id: 'pending-game', player_id: 'teammate', team: 'mem', played: true, stats: { points: 9 } };
  const other = { game_id: 'pending-game', player_id: 'opponent', team: 'gs', played: true, stats: { points: 9 } };
  assert.equal(await view([mate, other]), 'void', 'nba-market pick: his team is stored, he has no row, so void');
  assert.equal(await view([other]), 'awaiting_stats', 'only the other team stored: it keeps waiting');
  assert.equal(await view([]), 'awaiting_stats', 'no box stored: it keeps waiting');
}
const nflRecord = await propRecordView({ load, sport: 'nfl', seasons: [2026], now, all: true });
assert.equal(nflRecord.records.find((p) => p.game_id === 'pending-game').result, 'awaiting_stats', 'missing NFL row is never assumed zero');
// A final NFL game whose rows are stored but none for this player: it waits
// three days for stat corrections, then stops waiting (left out of the win rate).
const nflLoad = async (kind, opts) => kind === 'player-games' ? { rows: [...(await load(kind, opts)).rows, { game_id: 'pending-game', player_id: 'someone-else', played: true, stats: { receiving_yards: 12 } }] } : load(kind, opts);
const gameMs = Date.parse(game.start_utc);
const nflEarly = await propRecordView({ load: nflLoad, sport: 'nfl', seasons: [2026], now: gameMs + 2 * 86400000, all: true });
assert.equal(nflEarly.records.find((p) => p.game_id === 'pending-game').result, 'awaiting_stats', 'within three days it waits for corrections');
const nflLate = await propRecordView({ load: nflLoad, sport: 'nfl', seasons: [2026], now: gameMs + 4 * 86400000, all: true });
assert.equal(nflLate.records.find((p) => p.game_id === 'pending-game').result, 'no_stats', 'after three days a missing NFL row stops waiting');
assert.deepEqual([nflLate.summary.no_stats, nflLate.summary.pending, nflLate.summary.win_rate], [1, 0, 0.5], 'no stat line is out of the win rate and not pending');
{ // 2026-12-13 audit: an NFL player who played with a blank for the pick's
  // stat is graded at 0; with the game's snap counts stored, no row at all
  // means he did not play (void); without snap counts it stays no_stats.
  const base = frozen.find((p) => p.game_id === 'pending-game');
  const grade = async (pick, rows, days = 4) => (await propRecordView({ load: async (kind, o) => kind === 'prop-record' ? { picks: [pick] } : kind === 'player-games' ? { rows } : load(kind, o), sport: 'nfl', seasons: [2026], now: gameMs + days * 86400000, all: true })).records[0];
  const carries = { ...base, stat: 'carries', threshold: 0.5, side: 'over' };
  const played = { game_id: 'pending-game', player_id: base.player_id, played: true, snaps: 31, stats: { carries: null, receiving_yards: 22 } };
  const other = { game_id: 'pending-game', player_id: 'someone-else', played: true, snaps: 40, stats: { receiving_yards: 12 } };
  const zero = await grade(carries, [played, other]);
  assert.deepEqual([zero.result, zero.actual, zero.actual_from], ['loss', 0, 'played_no_stat_line'], 'played, blank carries: graded as 0 carries');
  assert.equal((await grade({ ...carries, side: 'under' }, [played, other])).result, 'win', 'the under on a blank stat wins');
  assert.equal((await grade(carries, [played, other], 2)).result, 'awaiting_stats', 'a blank stat still waits three days for corrections');
  const combo = await grade({ ...base, stat: 'rush_rec_yards', threshold: 20.5, side: 'over' }, [{ ...played, stats: { rushing_yards: null, receiving_yards: 22 } }, other]);
  assert.deepEqual([combo.result, combo.actual], ['win', 22], 'a combo keeps the parts that are present');
  assert.equal((await grade(carries, [{ ...played, stats: { carries: 3 } }, other])).actual_from, undefined, 'a real stat carries no fill mark');
  assert.equal((await grade(carries, [other])).result, 'void', 'snap counts stored and no row for him: he did not play, void');
  const { snaps: _s, ...noSnaps } = other;
  assert.equal((await grade(carries, [noSnaps])).result, 'no_stats', 'no snap counts stored: still unknown, no_stats');
}
const fillObjects = new Map(), fillStore = { ...store,
  rawGet: async (k) => fillObjects.has(k) ? Buffer.from(fillObjects.get(k)) : null,
  rawPut: async (k, value) => { fillObjects.set(k, String(value)); } };
const homePick = ranked.picks.find((p) => p.team === game.home_team), awayPick = ranked.picks.find((p) => p.team === game.away_team);
const fillView = (picks) => ({ ...view, games: [{ ...view.games[0], picks }] });
assert.equal((await capturePropPicks({ store: fillStore, view: fillView([homePick]), now })).added, 1);
assert.equal((await capturePropPicks({ store: fillStore, view: fillView([
  { ...homePick, player_id: 'another-teammate', rank_score: 99 },
  { ...homePick, player_id: 'outsider', team: 'bos' }, awayPick,
]), now })).added, 1, 'later fills reject a teammate and any player outside the game');
const filled = JSON.parse(fillObjects.get(recordKey));
assert.deepEqual(filled.picks.map((p) => p.player_id), [homePick.player_id, awayPick.player_id]);
assert.deepEqual(new Set(filled.picks.map((p) => p.team)), new Set([game.home_team, game.away_team]));
const legacy = { ...filled, picks: filled.picks.map((p) => ({ ...p, team: 'lal', rank_version: 'props-rank-2' })) };
fillObjects.set(recordKey, JSON.stringify(legacy));
assert.equal((await capturePropPicks({ store: fillStore, view, now })).added, 0);
assert.equal(fillObjects.get(recordKey), JSON.stringify(legacy), 'the new rule never rewrites legacy issues');
// Why NBA games get no pick (2026-12-04, log only): the furthest check per game.
{
  const game = (state, picks, reasons) => { const g = { state, picks }; Object.defineProperty(g, 'research', { value: { candidates: reasons.map((r, i) => ({ pass_reason: r, offer_type: i === 9 ? 'goblin' : 'standard' })) } }); return g; };
  const w = nbaPassSummary([
    game('pass', [], ['lineup_unconfirmed', 'lineup_unconfirmed']),
    game('pass', [], ['lineup_unconfirmed', 'market_neutral', 'insufficient_books']),
    game('limited', [{}], ['market_neutral']),
    game('ready', [{}, {}], [null, null]),
    game('waiting', [], ['lineup_unconfirmed']),
    game('closed', [], ['lineup_unconfirmed']),
    game('pass', [], []),
  ]);
  assert.deepEqual(w.games, { lineup_unconfirmed: 1, role_uncertain: 0, insufficient_books: 0, market_neutral: 1 });
  assert.deepEqual(w.lines, { lineup_unconfirmed: 3, role_uncertain: 0, insufficient_books: 1, market_neutral: 2 });
  assert.deepEqual([w.checked, w.picked, w.limited, w.waiting, w.no_lines], [5, 1, 1, 1, 1]);
  assert.deepEqual(w.both_teams, { '50': 0, '45': 0 });
  // Games with a priced line for both teams above each floor (2026-12-04).
  const priced = (lows) => { const g = { state: 'pass', picks: [] }; Object.defineProperty(g, 'research', { value: { candidates: lows.map(([team, low, r]) => ({ team, pass_reason: r, offer_type: 'standard', market: { state: 'supported', low } })) } }); return g; };
  const b = nbaPassSummary([
    priced([['lal', 0.52, null], ['gsw', 0.51, null]]),
    priced([['lal', 0.52, null], ['gsw', 0.47, 'market_neutral']]),
    priced([['lal', 0.46, 'market_neutral'], ['gsw', 0.47, 'market_neutral'], ['gsw', 0.6, 'lineup_unconfirmed']]),
    priced([['lal', 0.44, 'market_neutral'], ['gsw', 0.49, 'market_neutral']]),
  ]);
  assert.deepEqual(b.both_teams, { '50': 1, '45': 3 }, 'both-team counts at 50% and 45%');
}
console.log('Sports props smoke passed (feed normalization, ranking, injuries, time boundaries, quota failures and Owner access).');
// NFL picks from the books' prices and the No edge label (2026-11-30).
await import('./sports-nfl-book-picks-smoke.mjs');
// The props scan's saved board, served by the page until Refresh (2026-12-22).
await import('./sports-saved-board-smoke.mjs');
// PropLine request budget per sport (2026-12-22).
await import('./sports-propline-budget-smoke.mjs');
