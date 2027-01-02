#!/usr/bin/env node
// The line history (lib/sports/line-history.mjs): every step of every
// PrizePicks line (standard, Goblin, Demon), each book's main line and odds
// and the game lines, per game day (ET), gzipped, written only on a change;
// a pulled standard line; the books' 3-point price step; the caps; the kill
// switch; and the readers the page and the MCP use. Offline, fake R2 store.
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { runtimeEnvOverrides } from '../lib/owner-settings.mjs';
import { recordLineHistory, lineHistoryView, readLineHistory, changesOf, seriesView, foldScan, lineHistoryOn, recentDates, MAX_POINTS, LINE_HISTORY_START } from '../lib/sports/line-history.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { sportsReadOnlyStore } from '../lib/mcp/read-only-store.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

function fakeR2() {
  const objects = new Map(), leases = new Set();
  let puts = 0;
  return {
    objects, backend: 'r2', get puts() { return puts; },
    rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null),
    rawPut: async (k, v) => { puts++; objects.set(k, Buffer.from(v)); },
    async withLease(name, fn) { if (leases.has(name)) return { busy: true }; leases.add(name); try { await fn(() => {}); return { busy: false }; } finally { leases.delete(name); } },
  };
}

const T0 = Date.parse('2026-12-03T15:37:00Z');
const START = '2026-12-04T00:30:00Z'; // 19:30 ET on 2026-12-03
const DATE = '2026-12-03';
const pp = (o = {}) => ({ game_id: 'g1', player_id: 'p1', stat: 'points', threshold: 24.5, side: 'over', start_utc: START, feed_start_utc: START, event_id: 'e1', player_name: 'Jalen Brunson', ...o });
const q = (o = {}) => ({ event_id: 'e1', start_utc: START, book: 'draftkings', stat: 'points', player_name: 'Jalen Brunson', player_key: 'jalen brunson', threshold: 24.5,
  sides: { over: { price: -110 }, under: { price: -110 } }, over_probability: 0.5, ...o });
const scan = ({ matched = [pp(), pp({ side: 'under' })], demons = [], quotes = [q()], games = [{ game_id: 'g1', total: 228.5, home_margin: 4.5, home_win: 0.64, start_utc: START }], lines = 'ok', ref = 'ok' } = {}) => ({
  view: { line_history_input: { matched, demons }, game_line_index: games },
  sources: { lines: { state: lines }, reference: { state: ref, quotes } },
});
const env = {};
const st = fakeR2();
const key = sportsKey('line-history', { sport: 'nba', date: DATE });
eq(key, '_stonks/sports/v1/nba/line-history/2026-12-03.json.gz', 'one gzipped file per sport and game date (ET)');
assert.throws(() => sportsKey('line-history', { sport: 'nba', date: '../x' }), /YYYY-MM-DD/); checks++;
assert.throws(() => sportsKey('line-history', { sport: 'nhl', date: DATE }), /sport must be/); checks++;
ok(sportsReadOnlyStore({ rawGet: async () => null }).rawGet(key).then(() => true), 'the MCP reader may read it');

// Scan 1: first sighting of everything.
let r = await recordLineHistory({ store: st, sport: 'nba', ...scan(), now: T0, env });
eq(r, { state: 'ok', steps: 3, files: 1 }, 'first scan: PrizePicks, one book, the game');
ok(st.objects.get(key)[0] === 0x1f && st.objects.get(key)[1] === 0x8b, 'stored gzipped');
let f = JSON.parse(gunzipSync(st.objects.get(key)).toString('utf8'));
eq(f.series['g1|p1|points'].pp, [['2026-12-03T15:37Z', 24.5]], 'the standard line, once for both sides');
eq(f.series['g1|p1|points'].bk.draftkings, [['2026-12-03T15:37Z', 24.5, -110, -110, 0.5]], 'the book line, prices and no-vig Over chance');
eq(f.games.g1, [['2026-12-03T15:37Z', 228.5, 4.5, 0.64]], 'the game total, margin and home-win chance');

// Scan 2: nothing changed → no write; a price drift under 1 point is not a step.
const puts = st.puts;
r = await recordLineHistory({ store: st, sport: 'nba', ...scan({ quotes: [q({ over_probability: 0.508, sides: { over: { price: -113 }, under: { price: -108 } } })] }), now: T0 + 3600000, env });
eq([r.steps, st.puts], [0, puts], 'a quiet scan writes nothing (book drift under 1 point)');

// Scan 3: PrizePicks moves up with the provider's change time; the book
// prices move 4 points without a line move; a Goblin and a Demon appear;
// the book's alternate line is not its main line; the total moves.
r = await recordLineHistory({ store: st, sport: 'nba', now: T0 + 7200000, env, ...scan({
  matched: [pp({ threshold: 25.5, last_change_at: '2026-12-03T17:12:30Z' }), pp({ threshold: 25.5, side: 'under' }), pp({ threshold: 21.5, offer_type: 'goblin' }), pp({ threshold: 19.5, offer_type: 'goblin' })],
  demons: [{ player_name: 'Jalen Brunson', event_id: 'e1', start_utc: START, stat: 'points', threshold: 29.5 }, { player_name: 'Nobody Here', event_id: 'e1', start_utc: START, stat: 'points', threshold: 9.5 }],
  quotes: [q({ over_probability: 0.54, sides: { over: { price: -125, last_change_at: '2026-12-03T16:50:00Z' }, under: { price: 102 } } }), q({ threshold: 30.5, over_probability: 0.2 }), q({ book: 'fanduel', threshold: 25.5, over_probability: 0.49 })],
  games: [{ game_id: 'g1', total: 230.5, home_margin: 4.5, home_win: 0.64, start_utc: START }] }) });
f = await readLineHistory(st, key);
const s = f.series['g1|p1|points'];
eq(s.pp[1], ['2026-12-03T17:12Z', 25.5, 1], 'the move is stamped at the provider’s change time, marked exact');
eq(s.gb, [['2026-12-03T17:37Z', [19.5, 21.5]]], 'Goblin lines kept as a sorted set');
eq(s.dm, [['2026-12-03T17:37Z', [29.5]]], 'a Demon tied by name and event; an unknown name is dropped');
eq(s.bk.draftkings[1], ['2026-12-03T16:50Z', 24.5, -125, 102, 0.54, 1], 'a 4-point price move is a book step; the alternate 30.5 is not the main line');
eq(s.bk.fanduel.length, 1, 'a second book starts its own path');
eq(f.games.g1.length, 2, 'the total moved');
eq(r.steps, 6, 'six steps');

// Scan 4: the standard line leaves the board while the game still has lines.
await recordLineHistory({ store: st, sport: 'nba', now: T0 + 10800000, env, ...scan({ matched: [pp({ player_id: 'p2', player_name: 'Josh Hart', stat: 'rebounds', threshold: 8.5 })], quotes: [] }) });
f = await readLineHistory(st, key);
eq(f.series['g1|p1|points'].pp.at(-1), ['2026-12-03T18:37Z', null], 'pulled from the board');
eq(f.series['g1|p1|points'].bk.draftkings.length, 2, 'books are not stepped to pulled');
eq(f.series['g1|p1|points'].gb.at(-1), ['2026-12-03T18:37Z', []], 'Goblin lines gone from the board step to none');
eq(f.series['g1|p1|points'].dm.at(-1), ['2026-12-03T18:37Z', []], 'Demon lines too');
// A failed PrizePicks read never pulls lines.
const before = f.series['g1|p2|rebounds'].pp.length;
await recordLineHistory({ store: st, sport: 'nba', now: T0 + 14400000, env, ...scan({ matched: [pp()], lines: 'stale', quotes: [] }) });
f = await readLineHistory(st, key);
eq(f.series['g1|p2|rebounds'].pp.length, before, 'no pull when the lines feed is not ok');
eq(f.series['g1|p1|points'].pp.at(-1)[1], 24.5, 'a re-posted line steps back on');

// Readers.
const changes = changesOf(f.series['g1|p1|points'].pp);
eq(changes.map((c) => c.direction), ['up', 'pulled', 'reposted'], 'every change with its direction');
eq(changes[0], { time_utc: '2026-12-03T17:12Z', from: 24.5, to: 25.5, move: 1, direction: 'up', exact: true });
const sv = seriesView(f.series['g1|p1|points']);
{
  // Every book pulled its line (2026-12-31): no line and no chance, never 0 and 0%.
  const gone = seriesView({ pp: [['2026-12-03T14:00Z', 24.5]], bk: { fanduel: [['2026-12-03T15:00Z', 24.5, -110, -110, 0.5], ['2026-12-03T18:00Z', null, null, null, null]] } });
  eq(gone.books_median.at(-1), { time_utc: '2026-12-03T18:00Z', line: null, over_no_vig: null, books: 0 }, 'a pulled line has no chance');
  ok(gone.summary.books_over_no_vig.pulled === true && gone.summary.books_over_no_vig.move === 0 && gone.summary.books_over_no_vig.last_line === 0.5, 'and no move from 50% to 0%');
  // The chart's "books' range" leaves the pulled book out.
  const src = readFileSync(new URL('./render/sports-client.mjs', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('  function lhPlotSeries(S) {'), src.indexOf('  function lhOddsSvg(S) {'));
  const plot = new Function('lhMs', 'isNum', 'lhPct', 'fv', fn + '; return lhPlotSeries;')((t) => Date.parse(t), (v) => typeof v === 'number' && Number.isFinite(v), String, String);
  const band = plot({ books: { a: [{ time_utc: '2026-12-03T15:00Z', line: 24.5 }, { time_utc: '2026-12-03T17:00Z', line: null }], b: [{ time_utc: '2026-12-03T16:00Z', line: 25.5 }, { time_utc: '2026-12-03T18:00Z', line: null }] } }).band[0].pts;
  eq(band.map((p) => [p.lo, p.hi]), [[24.5, 24.5], [24.5, 25.5], [25.5, 25.5], [null, null]], 'the range never drops to 0 for a pulled line');
}
eq(sv.summary.prizepicks.first, 24.5); eq(sv.summary.prizepicks.latest, 24.5);
eq(sv.books_median.at(-1), { time_utc: '2026-12-03T17:37Z', line: 25, over_no_vig: 0.515, books: 2 }, 'the books’ median after each book step');
eq(sv.summary.books_over_no_vig.move, 0.015, 'Over chance summary, in chance points');
const view = await lineHistoryView({ store: st, sport: 'nba', playerId: 'p1', now: T0 });
ok(view.dates.includes(DATE) && view.dates.every((d) => d >= LINE_HISTORY_START), 'a player reads recent game days from the start date on');
eq(view.series.length, 1); eq(view.series[0].date, DATE); eq(view.games.map((g) => g.game_id), ['g1'], 'with his games’ lines');
const gv = await lineHistoryView({ store: st, sport: 'nba', gameId: 'g1', date: DATE, now: T0 });
eq(gv.series.map((x) => x.player_id).sort(), ['p1', 'p2'], 'a game reads every player');
eq(gv.games[0].lines[1], { time_utc: '2026-12-03T17:37Z', total: 230.5, home_margin: 4.5, home_win: 0.64 });
eq(recentDates(Date.parse('2026-12-10T15:00:00Z'), 3), ['2026-12-11', '2026-12-10', '2026-12-09', '2026-12-08'], 'tomorrow plus the last days');

// Started games, the switch, the store.
const st2 = fakeR2();
r = await recordLineHistory({ store: st2, sport: 'nba', ...scan(), now: Date.parse(START) + 1, env });
eq([r.state, st2.puts], ['ok', 0], 'pregame only');
eq(lineHistoryOn({ SPORTS_LINE_HISTORY: '0' }), false);
eq((await recordLineHistory({ store: st2, sport: 'nba', ...scan(), now: T0, env: { SPORTS_LINE_HISTORY: '0' } })).state, 'off', 'kill switch');
eq(runtimeEnvOverrides({ values: { SPORTS_LINE_HISTORY: false } }), { SPORTS_LINE_HISTORY: '0' }, 'the Owner Settings switch turns it off');
ok(/const SITE_SWITCH_KEYS = \[[^\]]*"SPORTS_LINE_HISTORY"/.test(readFileSync(new URL('../sports/api/auth/[action].js', import.meta.url), 'utf8')), 'the switch reaches the props board (api site switches)');
ok(/SPORTS_LINE_HISTORY/.test(readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8')), 'and the hourly scan');
eq((await recordLineHistory({ store: { rawGet: async () => null }, sport: 'nba', ...scan(), now: T0, env })).state, 'skipped', 'needs R2');
const bad = fakeR2(); bad.objects.set(key, Buffer.from('not gzip'));
eq((await recordLineHistory({ store: bad, sport: 'nba', ...scan(), now: T0, env })).state, 'unavailable', 'a damaged file is never started over');
eq(bad.objects.get(key).toString(), 'not gzip');
const busy = fakeR2(); busy.withLease = async () => ({ busy: true });
eq((await recordLineHistory({ store: busy, sport: 'nba', ...scan(), now: T0, env })).state, 'busy');

// Caps: a series keeps its first steps and always ends on the newest value.
const file = { series: {}, games: {} };
for (let i = 0; i < MAX_POINTS + 10; i++) {
  const series = new Map([['g|p|points', { pp: { line: 10 + i }, gb: [], dm: [], bk: new Map() }]]);
  foldScan(file, { series, games: new Map(), scanned: new Set() }, { now: T0 + i * 60000, linesOk: true });
}
eq(file.series['g|p|points'].pp.length, MAX_POINTS); eq(file.series['g|p|points'].pp.at(-1)[1], 10 + MAX_POINTS + 9, 'capped, newest last');

// Size: a busy NBA day (2,500 series, 6 books, 4 steps each) stays small.
const big = { series: {}, games: {} };
for (let n = 0; n < 2500; n++) {
  const s = big.series['401' + (n % 12) + '|' + (1000 + n) + '|points'] = { pp: [], bk: {} };
  // Pseudo-random lines, prices and minutes, so the file does not gzip unfairly well.
  const rnd = (k) => { const x = Math.sin(n * 97.13 + k * 13.7) * 10000; return x - Math.floor(x); };
  for (let i = 0; i < 4; i++) s.pp.push(['2026-12-03T1' + i + ':' + String(10 + Math.floor(rnd(i) * 49)) + 'Z', 0.5 + Math.floor(rnd(i + 9) * 40)]);
  ['draftkings', 'fanduel', 'betmgm', 'pinnacle', 'betrivers', 'fanatics'].forEach((b, j) => { s.bk[b] = [0, 1, 2, 3].map((i) => ['2026-12-03T1' + i + ':' + String(10 + Math.floor(rnd(i * 7 + j) * 49)) + 'Z', 0.5 + Math.floor(rnd(i + j + 20) * 40), -100 - Math.floor(rnd(i + j + 30) * 60), -100 + Math.floor(rnd(i + j + 40) * 60), Math.round(rnd(i + j + 50) * 1000) / 1000]); });
}
const { gzipSync } = await import('node:zlib');
const gz = gzipSync(JSON.stringify(big), { level: 9 }).length;
ok(gz < 900000, 'a busy day gzips under 0.9 MB (' + Math.round(gz / 1024) + ' KB)');
console.log(`sports-line-history-smoke: ${checks} checks passed (busy-day file ~${Math.round(gz / 1024)} KB gzipped)`);
await import('./sports-closing-prices-smoke.mjs');
await import('./sports-book-grid-smoke.mjs');
