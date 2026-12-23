// Smoke test for the props scan's saved board (lib/sports/saved-board.mjs,
// 2026-12-22): the record the scan writes, when the page may serve it, what
// it serves, the newer-copy guard, and the props route: a fitting copy is
// served with no feed read and nothing written, Refresh reads the feeds and
// saves its own board, and the next look serves that one. Offline, no AI.
// Run: node scripts/sports-saved-board-smoke.mjs (also run by sports-props-smoke).
import assert from 'node:assert/strict';
import { SAVED_BOARD, SAVED_BOARD_VERSION, boardRules, boardRecord, boardSavable, picksDeadline, readSavedBoard, savedBoardUsable, servedBoard, writeSavedBoard, savedBoardOn, savedBoardLine } from '../lib/sports/saved-board.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { localDate } from '../lib/sports/time.mjs';

let checks = 0;
const ok = (v, msg) => { assert.ok(v, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

const now = Date.parse('2026-12-22T21:30:00Z');
const zone = SAVED_BOARD.timeZone;
const today = localDate(now, zone);
eq(zone, 'America/Los_Angeles', 'boards are saved in the page\u2019s default Pacific zone');

// A board as recommendationsView returns it (internal indexes are not enumerable).
const viewAt = (t, extra = {}) => {
  const v = { sport: 'nba', rank_version: 'nba-market-6', generated_utc: new Date(t).toISOString(), expires_utc: new Date(t + 300000).toISOString(),
    window: { time_zone: zone, today, tomorrow: '2026-12-23' }, sources: { lines: { state: 'ok', count: 10 }, injuries: { state: 'ok' } },
    games: [
      { game_id: 'g1', start_utc: '2026-12-23T03:00:00Z', picks: [{ player_id: 'p1', stat: 'points' }], expires_utc: new Date(t + 300000).toISOString(),
        opportunity: { picks: [], expires_utc: new Date(t + 300000).toISOString() } },
      { game_id: 'g2', start_utc: '2026-12-23T03:30:00Z', picks: [], expires_utc: new Date(t + 120000).toISOString() },
    ], slates: [], ...extra };
  Object.defineProperty(v, 'line_index', { value: [{ big: true }] });
  Object.defineProperty(v, 'model', { value: { fitted: true } });
  return v;
};

// 1. Rules: a flipped switch or NBA picker version builds live.
const base = boardRules('nba', {});
ok(base.startsWith('nba|nba-market-6|'), 'NBA rules carry the picker version');
ok(boardRules('nba', { SPORTS_STALE_LINE: '0' }) !== base, 'the stale-line switch is part of the rules');
ok(boardRules('nba', { SPORTS_NBA_OFFICIAL_INJURIES: '0' }) !== base, 'the official-report switch moves the picker version');
ok(boardRules('nfl', { SPORTS_NFL_BOOK_PICKS: '0' }) !== boardRules('nfl', {}), 'NFL book picks are part of the rules');
eq(boardRules('mlb', { SPORTS_NBA_LOOSE_FLOOR: '0' }), boardRules('mlb', {}), 'NBA switches do not move other sports\u2019 rules');

// 2. The record: JSON only, the scan's recording state, the picks' deadline.
const rec = boardRecord(viewAt(now), { sport: 'nba', now, env: {}, tracking: { state: 'ok', added: 2, picks: [{ big: 1 }] }, researchTracking: { state: 'ok', games: 3 } });
eq([rec.version, rec.sport, rec.by, rec.time_zone, rec.today], [SAVED_BOARD_VERSION, 'nba', 'scan', zone, today], 'the record names its version, sport, builder, zone and day');
ok(!('line_index' in rec.view) && !('model' in rec.view), 'internal indexes are left out');
eq(rec.view.tracking, { state: 'ok' }, 'the recording state is kept, not the recorded picks');
eq(rec.view.research_tracking, { state: 'ok', games: 3 }, 'the NBA research state is kept');
eq(rec.picks_deadline_utc, new Date(now + 300000).toISOString(), 'the deadline is the earliest game with a pick (a game with none is left out)');
eq(picksDeadline({ games: [{ picks: [] }] }), null, 'no pick, no deadline');
eq(boardRecord(viewAt(now), { sport: 'mlb', now, env: {}, researchTracking: { x: 1 } }).view.research_tracking, undefined, 'research state is NBA only');
eq(boardRecord(viewAt(now), { sport: 'nba', now, by: 'page' }).by, 'page', 'a board built on the page says so');

// 3. When a copy may be served.
const use = (r, o = {}) => savedBoardUsable(r, { sport: 'nba', now, env: {}, tz: zone, payouts: [], ...o }).why;
eq(use(rec), null, 'a fitting copy is served');
eq(use(rec, { tz: undefined }), null, 'no zone given means the default Pacific zone');
eq(use(rec, { env: { SPORTS_SAVED_BOARD: '0' } }), 'off', 'the switch turns serving off');
eq(use(null), 'none', 'no copy');
eq(use({ ...rec, version: 'saved-board-0' }), 'none', 'an older record version is not served');
eq(use(rec, { sport: 'nfl' }), 'none', 'another sport\u2019s copy is not served');
eq(use(rec, { now: now + SAVED_BOARD.maxAgeMin * 60000 + 1 }), 'old', 'a copy over 90 minutes old builds live');
eq(use(rec, { now: now + SAVED_BOARD.maxAgeMin * 60000 }), null, 'a copy exactly 90 minutes old is still served');
eq(use(rec, { now: now - 120000 }), 'none', 'a copy from the future is not trusted');
eq(use(rec, { env: { SPORTS_OUTLIER_BOOK: '0' } }), 'rules', 'changed rules build live');
eq(use(rec, { tz: 'America/New_York' }), 'zone', 'a page in another zone builds live');
const lateRec = boardRecord(viewAt(Date.parse('2026-12-23T07:50:00Z'), { window: { time_zone: zone, today: '2026-12-22' } }), { sport: 'nba', now: Date.parse('2026-12-23T07:50:00Z') });
eq(savedBoardUsable(lateRec, { sport: 'nba', now: Date.parse('2026-12-23T08:10:00Z'), env: {}, tz: zone }).why, 'zone', 'past midnight in its zone a copy built the day before is not served');
const payout = { source: 'owner_entered', observed_utc: new Date(now - 60000).toISOString(), expires_utc: new Date(now + 60000).toISOString() };
eq(use(rec, { payouts: [payout] }), 'payout', 'an Owner-entered NBA payout builds live');
eq(use(rec, { payouts: [{ ...payout, expires_utc: new Date(now - 1).toISOString() }] }), null, 'an expired payout does not');
eq(savedBoardUsable({ ...rec, sport: 'nfl', rules: boardRules('nfl', {}) }, { sport: 'nfl', now, env: {}, tz: zone, payouts: [payout] }).why, null, 'payouts only matter for NBA');

// 4. What the page gets.
const served = servedBoard(rec, { now: now + 20 * 60000 });
eq([served.expires_utc, served.refresh_after_utc], [new Date(now + 20 * 60000 + SAVED_BOARD.pollMs).toISOString(), new Date(now + 20 * 60000 + SAVED_BOARD.pollMs).toISOString()], 'the page asks again in two minutes');
eq(served.saved, { version: SAVED_BOARD_VERSION, by: 'scan', saved_utc: rec.saved_utc, age_minutes: 20, picks_expired: true }, 'served with its age and whether its picks ran past their deadline');
eq(servedBoard(rec, { now: now + 60000 }).saved.picks_expired, false, 'a fresh copy\u2019s picks are still valid');
eq(served.games[0].expires_utc, rec.view.games[0].expires_utc, 'each game keeps its own deadline');

// 5. Saving: only boards everyone would see, and never over a newer one.
eq(boardSavable(viewAt(now), { sport: 'nba', now, env: {} }), true, 'a Pacific board with no payout is saved');
eq(boardSavable(viewAt(now, { window: { time_zone: 'America/New_York' } }), { sport: 'nba', now, env: {} }), false, 'a board in another zone is not saved');
eq(boardSavable(viewAt(now), { sport: 'nba', now, env: {}, payouts: [payout] }), false, 'a board priced with an Owner payout is not saved');
eq(boardSavable(viewAt(now), { sport: 'nba', now, env: { SPORTS_SAVED_BOARD: '0' } }), false, 'nothing is saved with the switch off');
eq(savedBoardOn({}), true, 'on by default');

const objects = new Map(), leases = new Set();
const store = { backend: 'r2', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); },
  withLease: async (k, fn) => { if (leases.has(k)) return { busy: true }; leases.add(k); try { await fn(() => {}); return { busy: false }; } finally { leases.delete(k); } } };
const key = sportsKey('props-board', { sport: 'nba' });
ok(key.endsWith('nba/props-board.json'), 'store kind');
assert.throws(() => sportsKey('props-board', { sport: 'nhl' })); checks++;
eq((await writeSavedBoard(store, 'nba', rec)).state, 'ok', 'written');
eq((await writeSavedBoard(store, 'nba', boardRecord(viewAt(now - 60000), { sport: 'nba', now: now - 60000 }))).state, 'newer_kept', 'an older build never replaces a newer copy');
eq((await readSavedBoard(store, 'nba')).saved_utc, rec.saved_utc, 'the newer copy stays');
ok(/^nba: saved board ok; 2 games, 1 with picks, \d+ KB, America\/Los_Angeles$/.test(savedBoardLine('nba', rec, { state: 'ok', bytes: 2048 })), 'the scan log line has counts only');

// 6. The props route.
const res = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(s) { this.code = s; return this; }, json(b) { this.body = b; return this; } });
let feeds = 0, writes = 0;
const owner = async () => ({ sub: 'owner', tr: true, tp: true });
const counted = { ...store, rawPut: async (k, v) => { writes++; objects.set(k, String(v)); } };
const deps = (t, extra = {}) => ({ env: { PRIVATE_DATA_ENABLED: '1' }, getSession: owner, store: counted, now: () => t,
  loadPropSources: async () => { feeds++; return { lines: { state: 'ok', lines: [], fetched_utc: new Date(t).toISOString() }, injuries: { state: 'ok', reports: [], observed_utc: new Date(t).toISOString() } }; }, ...extra });
const get = async (q, t, extra) => { const r = res(); await handleSportsRequest({ method: 'GET', query: { sports: 'props', sport: 'nba', ...q }, headers: {} }, r, deps(t, extra)); return r; };

const t1 = now + 10 * 60000;
writes = 0;
const a = await get({ tz: zone }, t1);
eq(a.code, 200, 'served');
eq([feeds, writes], [0, 0], 'a fitting copy is served with no feed read and nothing written');
eq(a.body.saved?.by, 'scan', 'the page is told it is the scan\u2019s board');
eq(a.body.games.length, 2, 'the whole board is served');
eq(a.body.expires_utc, new Date(t1 + SAVED_BOARD.pollMs).toISOString(), 'and asked for again in two minutes');
eq(a.headers['Cache-Control'], 'private, no-store', 'never cached');

const denied = res();
await handleSportsRequest({ method: 'GET', query: { sports: 'props', sport: 'nba' }, headers: {} }, denied, deps(t1, { getSession: async () => null }));
eq([denied.code, feeds], [403, 0], 'no Owner session, no board');

const b = await get({ tz: 'America/New_York' }, t1);
eq([b.code, feeds, b.body.saved], [200, 1, undefined], 'a page in another zone builds its board live');
eq((await readSavedBoard(store, 'nba')).saved_utc, rec.saved_utc, 'and does not save it');

const t2 = now + 30 * 60000;
const c = await get({ tz: zone, refresh: '1' }, t2);
eq([c.code, feeds, c.body.saved], [200, 2, undefined], 'Refresh reads the feeds and builds the board live');
const after = await readSavedBoard(store, 'nba');
eq([after.by, after.saved_utc], ['page', new Date(t2).toISOString()], 'and saves the board it built');
const d = await get({ tz: zone }, t2 + 60000);
eq([feeds, d.body.saved?.by, d.body.saved?.saved_utc], [2, 'page', new Date(t2).toISOString()], 'the next look serves that board, not the older scan copy');

const e = await get({ tz: zone }, t2 + 60000, { env: { PRIVATE_DATA_ENABLED: '1', SPORTS_SAVED_BOARD: '0' } });
eq([feeds, e.body.saved], [3, undefined], 'with the switch off every look builds live, as before');

console.log(`sports saved board smoke passed (${checks} checks)`);
