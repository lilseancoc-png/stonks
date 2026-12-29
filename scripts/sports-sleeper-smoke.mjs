#!/usr/bin/env node
// Sleeper (lib/sports/sleeper.mjs, 2026-12-10): matching Sleeper players to
// ours (gsis, ESPN id, name + team), the change log between two players
// files, the due / failure logic of the reads, the news-before-books check
// against the line history (flag, later move, close at the start, teammates
// on a worse injury), the player / game / board views, the switch, the store
// and MCP wiring and the page. Offline fixtures in Sleeper's shape. Run by
// sports-venue-signals-smoke.
import { readFileSync } from 'node:fs';
import {
  matchPlayers, diffPlayers, readSleeper, checkNewsBeforeBooks, sleeperPlayer, sleeperTag, sleeperGame, sleeperSummary,
  attachSleeperTags, sleeperLine, sleeperOn, slimPlayer, sleeperTeam, injuryRank, lagDates, SLEEPER, SLEEPER_VERSION,
} from '../lib/sports/sleeper.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';

let failures = 0;
const ok = (cond, msg) => { if (cond) console.log('ok   ' + msg); else { failures++; console.error('FAIL ' + msg); } };
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const H = 3600000;
const T0 = Date.parse('2026-12-10T15:00:00Z');
const START = '2026-12-11T01:15:00Z'; // 8:15 PM ET Thursday

// ---- fixtures ----------------------------------------------------------------------------
// Our NFL players record (players.json) and Sleeper's players file.
const ours = [
  { player_id: '00-0036355', name: 'Justin Herbert', team: 'lac', position: 'QB', provider_ids: { gsis: '00-0036355', espn: '4038941' } },
  { player_id: '00-0037000', name: 'Ladd McConkey', team: 'lac', position: 'WR', provider_ids: { espn: '4612826' } },
  { player_id: '00-0038000', name: 'Omarion Hampton', team: 'lac', position: 'RB' },
  { player_id: '00-0039000', name: 'Travis Kelce', team: 'kc', position: 'TE' },
  { player_id: '00-0039001', name: 'Mike Williams', team: 'pit', position: 'WR' },
  { player_id: '00-0039002', name: 'Mike Williams', team: 'nyj', position: 'WR' },
];
const filler = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['9' + i, { full_name: 'Filler ' + i, team: 'DAL', position: 'WR' }]));
const sleeperFile = (over = {}) => ({
  ...filler,
  '6797': { full_name: 'Justin Herbert', team: 'LAC', position: 'QB', gsis_id: ' 00-0036355', espn_id: 4038941, injury_status: null, depth_chart_position: 'QB', depth_chart_order: 1, news_updated: T0 - 10 * H },
  '11635': { first_name: 'Ladd', last_name: 'McConkey', team: 'LAC', position: 'WR', espn_id: '4612826', depth_chart_position: 'LWR', depth_chart_order: 1 },
  '12500': { full_name: 'Omarion Hampton', team: 'LAC', position: 'RB', fantasy_positions: ['RB'], depth_chart_position: 'RB', depth_chart_order: 1 },
  '1466': { full_name: 'Travis Kelce', team: 'KC', position: 'TE' },
  '4000': { full_name: 'Mike Williams', team: 'PIT', position: 'WR' },
  '4001': { full_name: 'Some Kicker', team: 'LAC', position: 'K' },
  '4002': { full_name: 'Free Agent', team: null, position: 'WR' },
  ...over,
});

// ---- small pieces --------------------------------------------------------------------------
ok(sleeperTeam('LAC', 'nfl') === 'lac' && sleeperTeam('WAS', 'nba') === 'wsh' && sleeperTeam('PHO', 'nba') === 'phx' && sleeperTeam('BRK', 'nba') === 'bkn' && sleeperTeam(null, 'nfl') === null, 'team codes map to ours (NBA WAS / PHO / BRK)');
ok(injuryRank(null) === 0 && injuryRank('Questionable') === 1 && injuryRank('Doubtful') === 2 && injuryRank('Out') === 3 && injuryRank('IR') === 4 && injuryRank('odd') === 1, 'injury severity order');
const slim = slimPlayer({ first_name: 'A', last_name: 'B', team: 'KC', injury_status: 'Out', injury_body_part: 'Ankle', news_updated: 5 }, 'nfl');
ok(slim.name === 'A B' && slim.team === 'kc' && slim.inj === 'Out' && slim.part === 'Ankle' && !('news_utc' in slim) && !('notes' in slim), 'a slim player keeps set fields only; a bad news time is dropped');

// ---- matching -------------------------------------------------------------------------------
const m = matchPlayers(sleeperFile(), ours, 'nfl');
ok(m.players['6797'].pid === '00-0036355' && m.counts.by_gsis === 1, 'NFL matches by gsis id (trimmed, lowercased)');
ok(m.players['11635'].pid === '00-0037000' && m.counts.by_espn === 1, 'then by ESPN id (number or string)');
ok(m.players['12500'].pid === '00-0038000' && m.players['1466'].pid === '00-0039000', 'then by name with the team');
ok(m.players['4000'].pid === '00-0039001', 'a shared name is matched only with its team');
ok(!m.players['4001'] && !m.players['4002'], 'kickers and free agents are left out of the NFL file');
ok(m.counts.kept === 65 && m.counts.matched === 5 && m.counts.unmatched === 60, 'counts: kept, matched, unmatched');
const nba = matchPlayers({ '1': { full_name: 'Ty Jerome', team: 'MEM', position: 'G' }, '2': { full_name: 'Some Guard', team: 'WAS', position: 'G', espn_id: 77 } },
  [{ player_id: 'p1', name: 'Ty Jerome', team: 'mem' }, { player_id: 'p2', name: 'Some Guard', team: 'wsh', provider_ids: { espn: '77' } }], 'nba');
ok(nba.players['1'].pid === 'p1' && nba.players['2'].pid === 'p2' && nba.players['2'].team === 'wsh', 'NBA: every rostered player kept, ESPN id or name');
const dup = matchPlayers({ a: { full_name: 'Ty Jerome', team: 'MEM' }, b: { full_name: 'Ty Jerome', team: 'MEM' } }, [{ player_id: 'p1', name: 'Ty Jerome', team: 'mem' }], 'nba');
ok(dup.counts.matched === 1, 'two Sleeper ids never take one of ours');
ok(dup.counts.unmatched_rostered === 1 && dup.counts.unmatched_sample[0] === 'Ty Jerome, mem' && nba.counts.with_espn_id === 1, 'the status record names unmatched rostered players and counts Sleeper ESPN ids');

// ---- changes -------------------------------------------------------------------------------
const before = m.players;
const after = matchPlayers(sleeperFile({
  '6797': { full_name: 'Justin Herbert', team: 'LAC', position: 'QB', gsis_id: '00-0036355', injury_status: 'Doubtful', injury_body_part: 'Hand', practice_participation: 'DNP', depth_chart_position: 'QB', depth_chart_order: 1, news_updated: T0 - H },
  '12500': { full_name: 'Omarion Hampton', team: 'LAC', position: 'RB', depth_chart_position: 'RB', depth_chart_order: 2 },
}), ours, 'nfl').players;
const ch = diffPlayers(before, after, T0);
const kinds = ch.map((c) => c.sid + ':' + c.kind).sort();
ok(JSON.stringify(kinds) === JSON.stringify(['12500:depth', '6797:injury', '6797:practice']), 'the change log: injury, practice and depth moves');
const inj = ch.find((c) => c.kind === 'injury');
ok(inj.worse === true && inj.part === 'Hand' && inj.from === null && inj.to === 'Doubtful' && inj.news_utc === new Date(T0 - H).toISOString() && inj.player_id === '00-0036355', 'an injury change carries worse, body part, news time and our id');
ok(diffPlayers(null, after, T0).length === 0 && diffPlayers(before, { ...after, new1: { name: 'New Guy', team: 'lac' } }, T0).length === 3, 'a first file and a new player make no change');

// ---- reads ---------------------------------------------------------------------------------
const calls = [];
const fakeFetch = (file, { fail = null } = {}) => async (url) => {
  calls.push(url);
  if (fail && url.includes(fail)) throw Object.assign(new Error('x'), { status: 503 });
  if (/trending\/add/.test(url)) return [{ player_id: '6797', count: 120 }, { player_id: '11635', count: 40 }];
  if (/trending\/drop/.test(url)) return [{ player_id: '6797', count: 900 }, { player_id: 'bad', count: 'x' }];
  return file;
};
const r1 = await readSleeper({ sport: 'nfl', players: ours, fetchJson: fakeFetch(sleeperFile()), now: T0 });
ok(r1.state === 'ok' && r1.version === SLEEPER_VERSION && r1.reads.players.state === 'ok' && r1.reads.trending.state === 'ok' && r1.changes.length === 0, 'a first read stores the file and the trending lists, no changes');
ok(calls.some((u) => u === SLEEPER.base + '/players/nfl') && calls.some((u) => /\/players\/nfl\/trending\/add\?lookback_hours=24&limit=50$/.test(u)), 'the three free, keyless Sleeper URLs');
ok(r1.trending.drop.length === 1 && r1.trending.add[0][1] === 120, 'trending rows keep good counts only');
calls.length = 0;
const r2 = await readSleeper({ sport: 'nfl', prior: r1, players: ours, fetchJson: fakeFetch(sleeperFile()), now: T0 + 10 * 60000 });
ok(!calls.length && r2.changed === false && Object.keys(r2.reads).length === 0, 'nothing is read before it is due');
const r3 = await readSleeper({ sport: 'nfl', prior: r1, players: ours, fetchJson: fakeFetch(sleeperFile()), now: T0 + SLEEPER.trendingEveryMs });
ok(r3.reads.trending && !r3.reads.players, 'trending re-read hourly, the players file once a day');
const changedFile = sleeperFile({
  '6797': { full_name: 'Justin Herbert', team: 'LAC', position: 'QB', gsis_id: '00-0036355', injury_status: 'Out', injury_body_part: 'Hand', depth_chart_position: 'QB', depth_chart_order: 1, news_updated: T0 + 19 * H },
});
const r4 = await readSleeper({ sport: 'nfl', prior: r3, players: ours, fetchJson: fakeFetch(changedFile), now: T0 + SLEEPER.playersEveryMs });
ok(r4.reads.players.changes === 1 && r4.changes[0].to === 'Out', 'the next day’s file logs the change');
const r5 = await readSleeper({ sport: 'nfl', prior: r4, players: ours, fetchJson: fakeFetch(changedFile, { fail: '/players/nfl' }), now: T0 + 2 * SLEEPER.playersEveryMs });
ok(r5.state === 'ok' && r5.partial && r5.reads.players.state === 'failed' && r5.reads.players.http === 503 && r5.changes.length === 1 && r5.players['6797'].inj === 'Out', 'a failed read keeps the prior parts and says so');
const r6 = await readSleeper({ sport: 'nfl', players: ours, fetchJson: async () => { throw new Error('down'); }, now: T0 });
ok(r6.state === 'unavailable', 'nothing stored and every read failed: unavailable');
const small = await readSleeper({ sport: 'nfl', players: ours, fetchJson: async (u) => (/trending/.test(u) ? [] : { a: {} }), now: T0 });
ok(small.reads.players.state === 'failed' && small.state === 'ok', 'a players file that is too small is refused');
ok((await readSleeper({ sport: 'mlb', fetchJson: fakeFetch({}) })).state === 'skipped', 'NFL and NBA only');
const old = { ...r4, changes: [{ ...r4.changes[0], seen_utc: new Date(T0 - 20 * 86400000).toISOString() }, ...r4.changes] };
const r7 = await readSleeper({ sport: 'nfl', prior: old, players: ours, fetchJson: fakeFetch(changedFile), now: T0 + 2 * SLEEPER.playersEveryMs });
ok(r7.changes.length === 1, `changes older than ${SLEEPER.changeDays} days are dropped`);
// A busy two weeks (about 100 changes a day) stays whole (2026-12-22: the cap was 600).
const busy = Array.from({ length: 1400 }, (_, i) => ({ ...r4.changes[0], seen_utc: new Date(T0 - 13 * 86400000 + i * 800000).toISOString() }));
ok((await readSleeper({ sport: 'nfl', prior: { ...r4, changes: busy }, players: ours, fetchJson: fakeFetch(changedFile), now: T0 + SLEEPER.playersEveryMs })).changes.length === 1400, 'the 14-day change log keeps every change of a busy stretch');

// ---- news before books ----------------------------------------------------------------------
// The Herbert injury (Doubtful) was seen at T0 with news time T0 - 1h.
const recN = { ...r1, players: after, changes: ch, lags: [] };
const game = { game_id: 'g1', home_team: 'lac', away_team: 'kc', start_utc: START };
const iso = (ms) => new Date(ms).toISOString();
const file = (over = {}) => ({ series: {
  'g1|00-0036355|pass_yards': { pp: [[iso(T0 - 5 * H), 245.5, 1]], bk: { dk: [[iso(T0 - 4 * H), 244.5, -110, -110, 0.5, 1]] } },
  'g1|00-0037000|rec_yards': { pp: [[iso(T0 - 6 * H), 60.5, 1]] }, // teammate (Doubtful = worse)
  'g1|00-0039000|rec_yards': { pp: [[iso(T0 - 6 * H), 55.5, 1]] }, // other team: never
  'g1|00-0038000|rush_yards': { pp: [[iso(T0 - 6 * H), 70.5, 1]] }, // his own depth move
  ...over,
} });
const dates = lagDates(T0);
ok(dates.length === 2 && dates[0] === '2026-12-10' && dates[1] === '2026-12-11', 'the check reads today and tomorrow (ET)');
const files = new Map([['2026-12-10', file()]]);
const c1 = checkNewsBeforeBooks(recN, { files, games: [game], now: T0 + 5 * 60000 });
const lagKeys = recN.lags.map((L) => L.player_id + '|' + L.stat + '|' + L.role).sort();
ok(c1.flagged === 3 && JSON.stringify(lagKeys) === JSON.stringify(['00-0036355|pass_yards|player', '00-0037000|rec_yards|teammate', '00-0038000|rush_yards|player']), 'flags the player’s own lines and teammates on a worse injury, never the other team');
const herb = recN.lags.find((L) => L.stat === 'pass_yards');
ok(herb.pp_lag && herb.books_lag && herb.pp_line === 245.5 && herb.books_line === 244.5 && herb.news.to === 'Doubtful', 'PrizePicks and the books both set before the news');
ok(checkNewsBeforeBooks(recN, { files, games: [game], now: T0 + 10 * 60000 }).flagged === 0, 'a lag is flagged once');
const moved = new Map([['2026-12-10', file({ 'g1|00-0036355|pass_yards': { pp: [[iso(T0 - 5 * H), 245.5, 1], [iso(T0 + H), 230.5, 1]], bk: { dk: [[iso(T0 - 4 * H), 244.5, -110, -110, 0.5, 1]] } } })]]);
const c2 = checkNewsBeforeBooks(recN, { files: moved, games: [game], now: T0 + 2 * H });
ok(c2.updated === 1 && herb.after.pp_moved_utc === iso(T0 + H) && herb.after.pp_line === 230.5 && !herb.after.books_moved_utc, 'a later PrizePicks move is noted with its time and line');
const c3 = checkNewsBeforeBooks(recN, { files: moved, games: [game], now: Date.parse(START) + 60000 });
ok(c3.closed === 3 && recN.lags.every((L) => L.closed), 'every lag closes at the start');
ok(recN.lag_summary.closed === 3 && recN.lag_summary.pp_moved_later === 1 && recN.lag_summary.median_minutes_to_pp_move === 55 && recN.lag_summary.pp_never_moved === 2, 'the summary: moved later, never moved, minutes to the move');
const fresh = { ...r1, players: after, changes: ch, lags: [] };
const afterNews = new Map([['2026-12-10', { series: { 'g1|00-0036355|pass_yards': { pp: [[iso(T0 - 30 * 60000), 230.5, 1]] } } }]]);
ok(checkNewsBeforeBooks(fresh, { files: afterNews, games: [game], now: T0 }).flagged === 0, 'a line already moved after the news is not flagged');
const pulled = new Map([['2026-12-10', { series: { 'g1|00-0036355|pass_yards': { pp: [[iso(T0 - 5 * H), null, 1]] } } }]]);
ok(checkNewsBeforeBooks({ ...fresh, lags: [] }, { files: pulled, games: [game], now: T0 }).flagged === 0, 'a pulled line is not flagged');
ok(checkNewsBeforeBooks({ ...fresh, lags: [] }, { files, games: [game], now: T0 + (SLEEPER.lagHours + 1) * H }).flagged === 0, `news older than ${SLEEPER.lagHours} hours is not flagged`);
ok(checkNewsBeforeBooks({ state: 'unavailable' }, { files, games: [game] }).flagged === 0, 'an unavailable record is left alone');

// Audit fixes: a move a few seconds into the flag's minute counts as after it,
// and one ruled-out player flags at most SLEEPER.teammatesPerNews teammate lines.
{
  const r = { ...r1, players: after, changes: ch, lags: [] };
  const t = T0 + 5 * 60000;
  checkNewsBeforeBooks(r, { files, games: [game], now: t });
  const sameMinute = new Date(Math.floor(t / 60000) * 60000 + 7000).toISOString();
  const mv = new Map([['2026-12-10', file({ 'g1|00-0036355|pass_yards': { pp: [[iso(T0 - 5 * H), 245.5, 1], [sameMinute, 231.5, 1]], bk: { dk: [[iso(T0 - 4 * H), 244.5, -110, -110, 0.5, 1]] } } })]]);
  checkNewsBeforeBooks(r, { files: mv, games: [game], now: t + 60000 });
  ok(r.lags.find((L) => L.stat === 'pass_yards').after?.pp_line === 231.5, 'a move seconds after the flag (same minute) is counted as after it');
  const many = {};
  for (let i = 0; i < 40; i++) { many['g1|mate' + i + '|rec_yards'] = { pp: [[iso(T0 - 6 * H), 30.5, 1]] }; }
  const r2 = { ...r1, players: { ...after, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['m' + i, { name: 'Mate ' + i, team: 'lac', pid: 'mate' + i }])) }, changes: ch, lags: [] };
  const c = checkNewsBeforeBooks(r2, { files: new Map([['2026-12-10', file(many)]]), games: [game], now: T0 + 5 * 60000 });
  ok(r2.lags.filter((L) => L.role === 'teammate').length === SLEEPER.teammatesPerNews && c.flagged === SLEEPER.teammatesPerNews + 2, `one ruled-out player flags at most ${SLEEPER.teammatesPerNews} teammate lines`);
}

// ---- views ----------------------------------------------------------------------------------
const rv = { ...r1, players: after, changes: ch, lags: [] };
checkNewsBeforeBooks(rv, { files, games: [game], now: T0 + 5 * 60000 });
const pv = sleeperPlayer(rv, '00-0036355', { now: T0 + H });
ok(pv.state === 'ok' && pv.inj === 'Doubtful' && pv.practice === 'DNP' && pv.trending.adds_24h === 120 && pv.trending.drops_24h === 900 && pv.changes.length === 2 && pv.news_before_books.length === 1 && /Sleeper/.test(pv.attribution), 'player view: listing, fantasy adds / drops, changes, lags, attribution');
ok(sleeperPlayer(rv, 'nobody').state === 'not_matched' && sleeperPlayer(null, 'x') === null, 'player view: not matched / no record');
const tag = sleeperTag(rv, '00-0036355', { gameId: 'g1', stat: 'pass_yards', now: T0 + H });
ok(tag.injury === 'Doubtful (Hand)' && tag.depth === 'QB1' && tag.adds_24h === 120 && tag.change.kind && tag.news_before_books.pp_lag === true && tag.news_before_books.role === 'player', 'board tag: injury, depth, adds, last change, the lag');
ok(sleeperTag(rv, '00-0039000', { now: T0 }) === null, 'nothing to say: no tag');
ok(!sleeperTag(rv, '00-0036355', { gameId: 'g1', stat: 'rush_yards', now: T0 + H }).news_before_books, 'the lag tag is per stat');
const gv = sleeperGame(rv, game, { now: T0 + H });
ok(gv.listed.lac.length === 1 && gv.listed.lac[0].name === 'Justin Herbert' && gv.listed.kc.length === 0 && gv.changes.length === 3 && gv.news_before_books.length === 3 && gv.trending[0].name === 'Justin Herbert', 'game view: listed by team, fresh changes, fantasy movers, lags');
ok(sleeperGame(rv, game, { now: T0 + 72 * H }).changes.length === 0, `game view: changes older than ${SLEEPER.recentHours} hours leave the game view`);
const sum = sleeperSummary(rv);
ok(sum.match.matched === 5 && sum.changes_14d === 3 && sum.lags.flagged === 3, 'summary');
const view = { games: [{ game_id: 'g1', picks: [{ player_id: '00-0036355', stat: 'pass_yards' }, { player_id: '00-0039000', stat: 'rec_yards' }], opportunity: { picks: [{ player_id: '00-0036355', stat: 'pass_yards' }] }, candidates: [{ player_id: '00-0038000', stat: 'rush_yards' }] }] };
ok(attachSleeperTags(view, rv, { now: T0 + H }) === 3 && view.games[0].picks[0].sleeper && !view.games[0].picks[1].sleeper && view.games[0].candidates[0].sleeper.depth === 'RB2' && view.sleeper.tagged === 3 && view.sleeper.open_news_before_books === 3, 'board: every pick and candidate tagged, a block for the page');
ok(attachSleeperTags({ games: [] }, null) === 0, 'board: no record, no tags');
const line = sleeperLine(r1, { flagged: 2, updated: 1, closed: 0 });
ok(/players ok, trending ok/.test(line) && /5 matched/.test(line) && /news before books: 2 flagged/.test(line) && !/Herbert|lac|kc/i.test(line) && sleeperLine(null) === 'sleeper: off', 'the public log line holds counts only');

// ---- wiring ---------------------------------------------------------------------------------
ok(sleeperOn({}) && !sleeperOn({ SPORTS_SLEEPER: '0' }) && sleeperOn({ SPORTS_SLEEPER: '1' }), 'the switch');
ok(sportsKey('sleeper', { sport: 'nfl' }).endsWith('nfl/sleeper.json'), 'store key');
const st = { rawGet: async (k) => (k.endsWith('sleeper.json') ? '{}' : null) };
ok(await sportsReadOnlyStore(st).rawGet(sportsKey('sleeper', { sport: 'nba' })) != null, 'the MCP store may read it');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_SLEEPER", scope: "site"/.test(settings) && /SPORTS_SLEEPER: "0"/.test(settings) && /"SPORTS_SLEEPER"/.test(read('../sports/api/auth/[action].js')), 'Owner Settings site switch, its off value and the site switch list');
const scan = read('./refresh-sports-props.mjs');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_SLEEPER'/.test(scan) && /readSleeper\(\{ sport, prior/.test(scan) && /checkNewsBeforeBooks\(rec,/.test(scan) && /sleeperOn\(\)/.test(scan), 'the props scan reads the switch, the feed and runs the check');
const rd = read('../lib/sports/read.mjs');
ok(/load\('sleeper'/.test(rd) && /sleeperGame\(sleeperRec, game/.test(rd) && /sleeperPlayer\(sleeperRec, player/.test(rd) && /liveDepthFlag\(player, nextGame\?\.local_date, sleeperRec\)/.test(rd), 'the game and player views load the record (the player view once, also for the same-day depth order)');
ok(/attachSleeperTags\(view,/.test(read('../lib/sports/http.mjs')), 'the board tags its picks (saved with the pick record)');
const more = read('../lib/mcp/sports-more-tools.mjs');
ok(/sleeperGame\(sleeperRec, x/.test(more) && /NEWS_BEFORE_BOOKS/.test(more) && /NO_SLEEPER/.test(more) && /sleeperTag\(sleeperRec, c\.player_id/.test(more), 'MCP slate news and the board carry it');
ok(/SLEEPER_NEWS/.test(read('../lib/mcp/sports-tools.mjs')) && /delete results\.sleeper/.test(read('../lib/mcp/sports-tools.mjs')), 'MCP get_player warns on fresh news and honors the switch');
const client = read('./render/sports-client.mjs');
ok(/function sleeperTagHtml/.test(client) && /function sleeperGameHtml/.test(client) && /function sleeperPlayerHtml/.test(client) && /sleeper\.com/.test(client), 'the page draws the board tag, the game section and the player card, with the Sleeper link');
ok(/sleeperTagHtml\(p\)/.test(client) && /sleeperGameHtml\(lg\)/.test(client) && (client.match(/sleeperPlayerHtml\(P\)/g) || []).length === 3, 'each one is wired into its place');

// ---- the page draws it ------------------------------------------------------------------------
// Render the three helpers in isolation with the client's own code.
{
  const src = client;
  const grab = (name) => { const i = src.indexOf('  function ' + name + '('); const j = src.indexOf('\n  }\n', i); return src.slice(i, j + 4); };
  const pre = "const escape=(v)=>String(v??'').replace(/[&<>\"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'})[c]);const num=(v)=>(v==null?'—':escape(String(v)));const team=(t)=>escape(String(t||'').toUpperCase());const label=(s)=>s;const fmtWhen=(x)=>String(x);const zone=()=>'America/New_York';";
  const slLink = src.match(/const SLEEPER_LINK = [^\n]+\n/)[0];
  const aiNote = src.match(/const aiNoteHtml = [\s\S]+?: ''\);\n/)[0];
  const body = pre + slLink + aiNote + ['slKind', 'slVal', 'sleeperTagHtml', 'sleeperChangesHtml', 'sleeperLagsHtml', 'sleeperPlayerHtml'].map(grab).join('\n') +
    "\nconst G={game:{away_team:'kc',home_team:'lac'},sleeper:arguments[2]};const league=()=>({game:G});" + grab('sleeperGameHtml') +
    '\nreturn { tag: sleeperTagHtml(arguments[0]), player: sleeperPlayerHtml(arguments[1]), game: sleeperGameHtml("nfl") };';
  // eslint-disable-next-line no-new-func
  const out = new Function(body)({ sleeper: tag }, { sleeper: pv }, gv);
  ok(/Doubtful \(Hand\)/.test(out.tag) && /News before line moved/.test(out.tag), 'board tag drawn with the lag badge');
  ok(/listed <b>Doubtful<\/b>/.test(out.player) && /News before the line moved/.test(out.player) && /sleeper\.com/.test(out.player), 'player card drawn');
  ok(/Sleeper news · 3 lines behind the news/.test(out.game) && /LAC \(1 listed\)/.test(out.game) && /KC \(0 listed\)/.test(out.game) && / open>/.test(out.game), 'game section drawn, open while a lag stands');
  const pvNote = JSON.parse(JSON.stringify(pv));
  pvNote.news_before_books[0].ai_note = { text: 'Sleeper listed him Doubtful <before> the line moved.', written_utc: 'x' };
  const withNote = new Function(body)({}, { sleeper: pvNote }, null);
  ok(/class="sp-ai-note"/.test(withNote.player) && /AI summary/.test(withNote.player) && /&lt;before&gt;/.test(withNote.player), 'a flag with a saved paragraph draws it, escaped');
  const off = new Function(body)({}, {}, null);
  ok(off.tag === '' && off.player === '' && off.game === '', 'nothing drawn without Sleeper data');
}

if (failures) { console.error(`${failures} sleeper check(s) failed`); process.exit(1); }
console.log('sports sleeper smoke: all passed');

// The best-bets summary (2026-12-10) rides the same chain.
await import('./sports-best-bets-smoke.mjs');
