// Closing prices smoke (2026-12-28, build 57 and the low receiving-yards
// fault of build 58). Offline: lib/sports/closing-prices.mjs (each book's
// exact last price before a game, written by the props scan), the 1-point
// steps and `movedAt` (line-steps.mjs), the best-bets closing read off those
// prices, the price and gap kept on every priced entry, and the least spread
// on very low NFL receiving-yards lines. Made-up players and prices only.
// Run by sports-line-history-smoke.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { closingPricesOn, closingRow, foldClosing, loadClosingPrices, readClosingPrices, CLOSING_FIELDS } from '../lib/sports/closing-prices.mjs';
import { lineHistoryOn, recordLineHistory, readLineHistory, priceStepFor, FINE_MAX_BYTES, BOOK_PRICE_STEP, COARSE_PRICE_STEP } from '../lib/sports/line-history.mjs';
import { movedAt } from '../lib/sports/line-steps.mjs';
import { closingRead, closingSummary, clvRead, gradeBestBets, updateBestBetsRecord, rankBookProp, CLV } from '../lib/sports/best-bets.mjs';
import { spreadFor, landingSpot, overAtLine, lowLineSpreadOn, LOW_LINE_SPREAD } from '../lib/sports/book-grid.mjs';
import { overChanceAt } from '../lib/sports/models.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { runtimeEnvOverrides } from '../lib/owner-settings.mjs';
import { boardRules } from '../lib/sports/saved-board.mjs';
import { slateRules } from '../lib/sports/mcp-slate.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const near = (a, b, tol, m) => ok(Math.abs(a - b) <= tol, `${m} (${a} vs ${b})`);
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

function fakeR2() {
  const objects = new Map(), leases = new Set();
  return {
    objects, backend: 'r2',
    rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null),
    rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); },
    async withLease(name, fn) { if (leases.has(name)) return { busy: true }; leases.add(name); try { await fn(() => {}); return { busy: false }; } finally { leases.delete(name); } },
  };
}
const DATE = '2026-12-29', START = '2026-12-30T00:30:00Z', S = Date.parse(START);
const at = (min) => S - min * 60000;
const iso = (ms) => new Date(ms).toISOString().replace(':00.000Z', 'Z');
const line = (o = {}) => ({ game_id: 'g1', player_id: 'p1', stat: 'points', threshold: 24.5, side: 'over', start_utc: START, feed_start_utc: START, event_id: 'e1', player_name: 'Test Guard', ...o });
const quote = (book, threshold, over, under, p, o = {}) => ({ event_id: 'e1', start_utc: START, book, stat: 'points', player_name: 'Test Guard', player_key: 'test guard', threshold, sides: { over: { price: over }, under: { price: under } }, over_probability: p, ...o });
const gameLine = (book, o = {}) => ({ book, total: 220.5, over: 0.501, home_margin: 4.5, home_cover: 0.499, home_win: 0.644, ml: { home: -180, away: 150 }, over_price: -110, under_price: -112, spread_home_price: -108, spread_away_price: -113, ...o });
const scan = (quotes, books = null, start = START) => ({
  view: { line_history_input: { matched: [line({ start_utc: start })], demons: [] }, game_line_index: [], ...(books ? { game_book_index: [{ game_id: 'g1', start_utc: start, by_book: books }] } : {}) },
  sources: { lines: { state: 'ok' }, reference: { state: 'ok', quotes } },
});

// ---- The file ---------------------------------------------------------------
const key = sportsKey('closing-prices', { sport: 'nba', date: DATE });
eq(key, '_stonks/sports/v1/nba/closing-prices/2026-12-29.json.gz', 'one gzipped file per sport and game date');
assert.throws(() => sportsKey('closing-prices', { sport: 'nba', date: '../x' }), /YYYY-MM-DD/); checks++;
assert.throws(() => sportsKey('closing-prices', { sport: 'nhl', date: DATE }), /sport must be/); checks++;

const st = fakeR2(), env = {};
const run = (min, sc, o = {}) => recordLineHistory({ store: st, sport: 'nba', ...sc, now: at(min), env, closing: true, ...o });
let r = await run(120, scan([quote('draftkings', 24.5, -110, -110, 0.5), quote('fanduel', 24.5, -115, -105, 0.51234)], [gameLine('draftkings'), gameLine('fanduel')]));
ok(r.state === 'ok' && r.closing_rows === 4 && !r.closing_failed, 'two player rows and two game rows');
ok(st.objects.get(key)[0] === 0x1f, 'stored gzipped');
let f = await loadClosingPrices(st, 'nba', DATE);
eq(f.games.g1.players['p1|points'].bk.fanduel, [iso(at(120)), 24.5, -115, -105, 0.5123, null], 'the read time, line, both prices, the no-vig Over chance to four decimals, no change time');
eq(f.games.g1.lines.draftkings.slice(0, 5), [iso(at(120)), 220.5, 0.501, 4.5, 0.499], 'the game row has the same order as a stored step');
eq(f.games.g1.lines.draftkings.length, CLOSING_FIELDS.game_row.length - 1, 'and every price');
ok(f.games.g1.start_utc === START && f.fields.player_row[1] === 'line', 'the start and the field names');

// The next read replaces every row, moved or not.
r = await run(30, scan([quote('draftkings', 24.5, -112, -108, 0.5043), quote('fanduel', 25.5, -110, -110, 0.5)], [gameLine('draftkings', { ml: { home: -200, away: 165 } })]));
f = await loadClosingPrices(st, 'nba', DATE);
eq(f.games.g1.players['p1|points'].bk.draftkings, [iso(at(30)), 24.5, -112, -108, 0.5043, null], 'a half-point drift (no step) still replaces the closing row');
eq(f.games.g1.lines.fanduel[0], iso(at(120)), 'a book with no game line anywhere in this read keeps its last one, at its own time');
eq((await readLineHistory(st, sportsKey('line-history', { sport: 'nba', date: DATE }))).series['g1|p1|points'].bk.draftkings.length, 1, 'while the line history keeps one step');

// A game that starts between the read and the write is left alone.
r = await run(1, scan([quote('draftkings', 24.5, -400, 300, 0.75)]), { clock: () => S + 60000 });
f = await loadClosingPrices(st, 'nba', DATE);
eq([r.closing_rows, f.games.g1.players['p1|points'].bk.draftkings[0]], [0, iso(at(30))], 'written after the start: the prices may be in-play ones, so nothing is kept');
r = await run(-5, scan([quote('draftkings', 24.5, -400, 300, 0.75)]));
eq(r.closing_rows, 0, 'after the start nothing is read at all');

// A book that takes the line down is marked, and never read as a close.
{
  const s2 = fakeR2(), run2 = (min, sc) => recordLineHistory({ store: s2, sport: 'nba', ...sc, now: at(min), env, closing: true });
  const other = quote('fanduel', 8.5, -110, -110, 0.5, { stat: 'rebounds' });
  await run2(90, scan([quote('draftkings', 24.5, -110, -110, 0.5), quote('fanduel', 24.5, -110, -110, 0.5), other]));
  await run2(20, scan([quote('draftkings', 24.5, -130, 105, 0.55), other]));
  const g = await loadClosingPrices(s2, 'nba', DATE), b = g.games.g1.players['p1|points'].bk;
  eq([b.fanduel.length, b.fanduel[6], b.draftkings.length], [7, iso(at(20)), 6], 'FanDuel posted elsewhere in the read but not this line: pulled, with the last price kept');
  eq(closingRow([], b.fanduel, S), null, 'a pulled row is no closing price');
  eq(closingRow([], b.draftkings, S).exact, true, 'the other book’s row is');
  // A failed book read marks nothing.
  await recordLineHistory({ store: s2, sport: 'nba', view: scan([]).view, sources: { lines: { state: 'ok' }, reference: { state: 'unavailable', quotes: [] } }, now: at(10), env, closing: true });
  eq((await loadClosingPrices(s2, 'nba', DATE)).games.g1.players['p1|points'].bk.draftkings.length, 6, 'a failed book read pulls nothing');
  await run2(5, scan([quote('draftkings', 24.5, -130, 105, 0.55), quote('fanduel', 24.5, -120, 100, 0.53), other]));
  eq((await loadClosingPrices(s2, 'nba', DATE)).games.g1.players['p1|points'].bk.fanduel.length, 6, 'a line posted again is live again');
}

// Off, damaged, not asked for.
ok(closingPricesOn({}) && !closingPricesOn({ SPORTS_CLOSING_PRICES: '0' }) && !closingPricesOn({ SPORTS_LINE_HISTORY: '0' }), 'the switch, and off with the line history');
{
  const s3 = fakeR2(), q2 = [quote('draftkings', 24.5, -110, -110, 0.5)], q3 = [quote('draftkings', 24.5, -115, -106, 0.52)];
  const off = await recordLineHistory({ store: s3, sport: 'nba', ...scan(q2), now: at(60), env: { SPORTS_CLOSING_PRICES: '0' }, closing: true });
  const off2 = await recordLineHistory({ store: s3, sport: 'nba', ...scan(q3), now: at(50), env: { SPORTS_CLOSING_PRICES: '0' }, closing: true });
  eq([off, off2.steps, [...s3.objects.keys()]], [{ state: 'ok', steps: 2, files: 1 }, 0, [sportsKey('line-history', { sport: 'nba', date: DATE })]], 'off: no closing file, 3-point steps, the same answer as before');
  const board = await recordLineHistory({ store: s3, sport: 'nba', ...scan(q3), now: at(40), env });
  eq([board.steps, 'closing_rows' in board, s3.objects.has(key)], [1, false, false], 'the Owner’s board writes a 1-point step and never the closing file');
  s3.objects.set(key, Buffer.from('not gzip'));
  const bad = await recordLineHistory({ store: s3, sport: 'nba', ...scan([quote('draftkings', 25.5, -110, -110, 0.5)]), now: at(30), env, closing: true });
  eq([bad.state, bad.steps, bad.closing_failed, s3.objects.get(key).toString()], ['ok', 1, true, 'not gzip'], 'a damaged closing file is never started over and never costs the steps');
  await assert.rejects(readClosingPrices(s3, '../x'), /not a sports key/); checks++;
}

// ---- 1-point steps and the last real move -------------------------------------
eq([priceStepFor({}), priceStepFor({}, FINE_MAX_BYTES + 1), priceStepFor({ SPORTS_CLOSING_PRICES: '0' })], [BOOK_PRICE_STEP, COARSE_PRICE_STEP, COARSE_PRICE_STEP], '1 point; 3 on a day’s file past 12 MB, or switched off');
{
  const s4 = fakeR2(), go = (min, p) => recordLineHistory({ store: s4, sport: 'nba', ...scan([quote('draftkings', 24.5, -110, -110, p)]), now: at(min), env });
  const steps = [];
  for (const [min, p] of [[300, 0.28], [240, 0.29], [180, 0.295], [120, 0.31], [60, 0.32]]) steps.push((await go(min, p)).steps);
  eq(steps, [2, 1, 0, 1, 1], '0.28 to 0.29 is a step (no float rounding), half a point is not');
  const day = await readLineHistory(s4, sportsKey('line-history', { sport: 'nba', date: DATE })), pts = day.series['g1|p1|points'].bk.draftkings;
  eq(day.price_step, BOOK_PRICE_STEP, 'the day’s file says its price step');
  await recordLineHistory({ store: s4, sport: 'nba', ...scan([quote('draftkings', 25.5, -110, -110, 0.5)]), now: at(30), env: { SPORTS_CLOSING_PRICES: '0' } });
  eq((await readLineHistory(s4, sportsKey('line-history', { sport: 'nba', date: DATE }))).price_step, COARSE_PRICE_STEP, 'and the coarsest one when a day mixes them');
  eq(movedAt(pts), iso(at(120)), 'the last real move is the step 3 points from the first, not the newest drift');
}
eq(movedAt([[iso(at(300)), 24.5, -110, -110, 0.5], [iso(at(200)), 24.5, -125, 102, 0.54], [iso(at(100)), 25.5, -110, -110, 0.53]]), iso(at(100)), 'on steps of 3 points or a line move it is the last step');
eq([movedAt([]), movedAt([[iso(at(9)), null]])], [null, iso(at(9))], 'nothing, and a pulled line');
{
  const g = [iso(at(300)), 220.5, 0.5, 4.5, 0.5, 0.64, -180, 150, null, -110, -110, -110, -110];
  eq([movedAt([g, [iso(at(100)), ...g.slice(1, 5), 0.655, ...g.slice(6)]], 'game'), movedAt([g, [iso(at(100)), 221.5, ...g.slice(2)]], 'game')], [iso(at(300)), iso(at(100))], 'game rows: a win-chance drift is no move, a new total is');
}
// A small drift must not make the other books look stale (they were not
// before, when no step was kept for it).
{
  const old = iso(at(400)), one = (over, under, p) => [[old, 24.5, over, under, p]];
  const s = { bk: { draftkings: one(105, -125, 0.47), fanduel: [...one(-110, -110, 0.5), [iso(at(60)), 24.5, -114, -108, 0.51]], betmgm: one(-112, -108, 0.505), fanatics: one(-110, -110, 0.5) } };
  const b = rankBookProp({ s, now: at(50) });
  ok(b.book === 'draftkings' && b.side === 'over' && b.stale_risk === false, 'a 1-point drift at FanDuel does not mark the DraftKings price stale');
  s.bk.fanduel[1] = [iso(at(60)), 24.5, -125, 103, 0.54];
  const b2 = rankBookProp({ s: { bk: { ...s.bk, betmgm: [...s.bk.betmgm, [iso(at(60)), 24.5, -125, 103, 0.54]], fanatics: [...s.bk.fanatics, [iso(at(60)), 24.5, -125, 103, 0.54]] } }, now: at(50) });
  ok(b2.book !== 'draftkings', 'after 4-point moves the unmoved DraftKings price is no longer the pick: it may be stale (' + b2.book + ')');
}

// ---- The closing read ----------------------------------------------------------
const game = { game_id: 'g1', sport: 'nba', season: 2026, status: 'final', home_team: 'bos', away_team: 'ny', home_score: 112, away_score: 104, start_utc: START, local_date: DATE };
const gstep = (t, o = {}) => { const v = { total: 220.5, over: 0.5, m: 4.5, cover: 0.5, win: 0.64, h: -180, a: 150, ov: -110, un: -110, sh: -110, sa: -110, ...o }; return [t, v.total, v.over, v.m, v.cover, v.win, v.h, v.a, null, v.ov, v.un, v.sh, v.sa]; };
const steps = {
  series: { 'g1|p1|points': { pp: [[iso(at(480)), 24.5]], bk: { draftkings: [[iso(at(420)), 24.5, -110, -110, 0.5]], fanduel: [[iso(at(420)), 24.5, -110, -110, 0.5]], betmgm: [[iso(at(420)), 24.5, -110, -110, 0.5]] } } },
  games: { g1: [[iso(at(420)), 220.5, 4.5, 0.64]] },
  game_books: { g1: { draftkings: [gstep(iso(at(420)))], fanduel: [gstep(iso(at(420)))], betmgm: [gstep(iso(at(420)))] } },
};
const prices = (min) => ({ games: { g1: { start_utc: START, read_utc: iso(at(min)),
  players: { 'p1|points': { bk: { draftkings: [iso(at(min)), 24.5, -118, -104, 0.5204, null], fanduel: [iso(at(min)), 24.5, -120, 100, 0.5243, null], betmgm: [iso(at(min)), 24.5, -119, -101, 0.5221, null] } } },
  lines: { draftkings: gstep(iso(at(min)), { win: 0.66, h: -195, a: 162, total: 221.5, ov: -108, un: -113, m: 5.5, sh: -107, sa: -114 }), fanduel: gstep(iso(at(min)), { win: 0.66, h: -200, a: 164 }), betmgm: gstep(iso(at(min)), { win: 0.66, h: -198, a: 163 }) } } } });
const withPrices = (min) => ({ ...steps, closing_prices: prices(min) });
const prop = { list: 'book_prop', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5, book: 'draftkings', price: 105 };
const FROZEN_AT = new Date(at(300)).toISOString();
const get = (p, file) => closingRead(p, { file, game, sport: 'nba', at: FROZEN_AT });
const was = get(prop, steps), now30 = get(prop, withPrices(25)), old90 = get(prop, withPrices(90));
eq([was.close, was.age, 'exact' in was], [0.5, 420, false], 'steps only: the price from 7 hours before, stale');
eq([now30.close, now30.age, now30.exact, now30.n, now30.own_line, now30.own_price], [0.5232, 25, 1, 2, 24.5, -118], 'the other two books’ exact chance 25 minutes before the start, and its own book’s closing line and price');
near(now30.ret, 0.5232 * 2.05 - 1, 1e-3, 'the return at the exact closing chance, at the price taken');
ok(clvRead(was).stale && !clvRead(now30).stale, 'a line that never moved now has a closing read');
eq([old90.close, old90.age, 'exact' in old90, 'own_price' in old90], [0.5232, 90, false, false], 'read 90 minutes before: still the newest price, but not called exact');
{
  // Only its own book was read late: the others fall back together, not exact.
  const file = withPrices(90); file.closing_prices.games.g1.players['p1|points'].bk.draftkings[0] = iso(at(10));
  const x = get(prop, file);
  ok(!x.exact && x.close === 0.5232 && x.own_price === -118, 'its own book alone never makes the read exact');
}
{
  // A step newer than the closing row (the Owner's board read later) wins.
  const file = { ...withPrices(40), series: { 'g1|p1|points': { ...steps.series['g1|p1|points'], bk: { ...steps.series['g1|p1|points'].bk, fanduel: [[iso(at(20)), 25.5, -110, -110, 0.5]] } } } };
  const x = get(prop, file);
  ok(x.exact === 1 && x.n === 1 && x.close === 0.5221, 'a book with a newer step is left out of the exact read');
}
const under = get({ ...prop, side: 'under', price: 105 }, withPrices(25));
eq([under.close, under.own_price], [0.4768, -104], 'the Under takes the other side of both');
const ml = get({ list: 'moneyline', game_id: 'g1', team: 'bos', book: 'draftkings', price: -180 }, withPrices(25));
ok(ml.exact === 1 && ml.own_price === -195 && !('own_line' in ml) && ml.close > ml.then, 'moneyline: the home price');
eq(get({ list: 'moneyline', game_id: 'g1', team: 'ny', book: 'draftkings', price: 150 }, withPrices(25)).own_price, 162, 'and the away price');
const tot = get({ list: 'total', game_id: 'g1', side: 'under', line: 220.5, book: 'draftkings', price: -110 }, withPrices(25));
eq([tot.exact, tot.own_line, tot.own_price], [1, 221.5, -113], 'total: its line and the Under price');
const sh = get({ list: 'spread', game_id: 'g1', team: 'bos', line: -4.5, book: 'draftkings', price: -110 }, withPrices(25)), sa = get({ list: 'spread', game_id: 'g1', team: 'ny', line: 4.5, book: 'draftkings', price: -110 }, withPrices(25));
eq([sh.own_line, sh.own_price, sa.own_line, sa.own_price], [-5.5, -107, 5.5, -114], 'spread: the line and price from the side taken');
const pick = get({ list: 'player', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5 }, withPrices(25));
ok(pick.exact === 1 && pick.n === 3 && !('own_price' in pick) && !('ret' in pick), 'a PrizePicks pick reads every book and has no price of its own');

// ---- The record -----------------------------------------------------------------
const picks = [{ ...prop, tier: 'better_than_fair', start_utc: START, edge: 0.0251, fair: 0.5 }, { list: 'total', tier: 'best_price', game_id: 'g1', start_utc: START, side: 'over', line: 220.5, book: 'fanduel', price: -110, price_assumed: true, edge: -0.045, chance: 0.5 },
  { list: 'player', tier: 'clears', game_id: 'g1', start_utc: START, player_id: 'p1', stat: 'points', side: 'over', line: 24.5, chance: 0.54 }];
const frozen = { days: { [DATE]: { games: { g1: { at: FROZEN_AT, picks } } } } };
const rows = [{ game_id: 'g1', player_id: 'p1', stats: { points: 20 } }];
const g = gradeBestBets({ frozen, games: [game], rows, now: S + 86400000, closing: new Map([[DATE, withPrices(25)]]), sport: 'nba' });
const by = Object.fromEntries(g.record.entries.map((e) => [e.list, e]));
eq([by.book_prop.result, by.book_prop.price, by.book_prop.book, by.book_prop.edge, by.book_prop.profit], ['loss', 105, 'draftkings', 0.0251, -1], 'a losing bet keeps its book, price and gap');
eq([by.total.price, by.total.price_assumed, by.total.edge, 'profit' in by.total], [-110, true, -0.045, false], 'an assumed price is marked and still has no return');
ok(!('price' in by.player) && !('book' in by.player), 'a PrizePicks pick has none');
const C = g.record.summary.closing;
eq([C.version, C.by_list.book_prop.exact, C.by_list.book_prop.exact_priced, C.by_list.book_prop.exact_return_at_close], ['bb-clv-2', 1, 1, by.book_prop.clv.ret], 'the summary counts exact closes and what they return');
ok(/3 of the 3 closes are each book's exact last price, read within 45 minutes of the start/.test(C.note) && /Sportsbook player props have 1 of the 300 exact closes/.test(C.note), C.note);
ok(!/exact last price/.test(closingSummary([{ list: 'player', copy: 'last', result: 'win', clv: { then: 0.5, close: 0.52, age: 60 } }]).note), 'no exact read, no claim');
// An entry graded before this kept no price: filled from its frozen copy once.
const oldEntries = g.record.entries.map(({ price, edge, book, price_assumed, ...e }) => e);
const again = gradeBestBets({ frozen, prior: { entries: oldEntries }, games: [game], rows, now: S + 2 * 86400000, sport: 'nba' });
eq([again.added, again.filled, again.record.entries.find((e) => e.list === 'book_prop').price, again.record.entries.length], [0, 2, 105, 3], 'older entries get their price back, nothing is graded twice');
eq(again.record.entries.find((e) => e.list === 'book_prop').clv, by.book_prop.clv, 'and keep everything else');
eq(gradeBestBets({ frozen, prior: again.record, games: [game], rows, now: S + 3 * 86400000, sport: 'nba' }).filled, 0, 'only once');
{
  // Through the store, as the data job runs it; off = the steps alone.
  const s5 = fakeR2(), put = (kind, v, zip = false) => s5.objects.set(sportsKey(kind, { sport: 'nba', ...(zip ? { date: DATE } : {}) }), zip ? gzipSync(JSON.stringify(v)) : Buffer.from(JSON.stringify(v)));
  put('best-bets', frozen); put('line-history', { ...steps, series: steps.series }, true); put('closing-prices', prices(25), true);
  const on = await updateBestBetsRecord({ store: s5, sport: 'nba', games: [game], rows, now: S + 86400000, env: {} });
  const off = await updateBestBetsRecord({ store: s5, sport: 'nba', games: [game], rows, now: S + 86400000, env: { SPORTS_CLOSING_PRICES: '0' } });
  eq([on.record.entries.find((e) => e.list === 'book_prop').clv.exact, off.record.entries.find((e) => e.list === 'book_prop').clv.exact], [1, undefined], 'the data job reads the closing file; off, the steps');
}

// ---- Low receiving-yards lines -------------------------------------------------
const model = { context: { spread: { receiving_yards: { a: 0, b: 0 } } } };
const nflModel = JSON.parse(JSON.stringify(model));
// The fitted shape's own numbers do not matter here: any width under 10 is lifted.
const low = spreadFor(nflModel, 'nfl', 'receiving_yards', 3.5);
ok(low.sd_source === 'model' && low.sd >= LOW_LINE_SPREAD.nfl.receiving_yards, 'a 3.5-yard line reads with a spread of 10 yards or more: ' + low.sd);
const others = () => [['nfl', 'receptions', 3.5], ['nfl', 'rushing_yards', 3.5], ['nba', 'points', 3.5]].map(([sp, stat, l]) => spreadFor({ context: { spread: { [stat]: { a: 0, b: 0 } } } }, sp, stat, l).sd);
const onOthers = others();
process.env.SPORTS_LOW_LINE_SPREAD = '0';
const offSd = spreadFor(nflModel, 'nfl', 'receiving_yards', 3.5).sd, offLanding = landingSpot(0.5, 0.44, 10), offOthers = others();
delete process.env.SPORTS_LOW_LINE_SPREAD;
ok(offSd < 10 && offLanding === 0 && !lowLineSpreadOn({ SPORTS_LOW_LINE_SPREAD: '0' }), 'off: the fitted spread and the old floor at 0');
near(overAtLine(landingSpot(0.5, 0.44, 10), 0.5, 10), 0.44, 0.002, 'a 44% price at a 0.5 line reads 44% there, not 48%');
eq([landingSpot(2.5, 0.02, 3), landingSpot(5.5, 0.2, 12.4), landingSpot(24.5, 0.6, 5) > 24.5], [0, 0, true], 'every other landing spot is still never under 0');
eq(onOthers, offOthers, 'other stats and sports read their own rule');
// Since sports-model-13 our own NFL receiving chance is hidden while its live record trails a coin flip.
// The books' prices are still moved between lines there, so the floor must not depend on that chance.
const hiddenModel = { ...nflModel, evaluation: { receiving_yards: { live_record: { n: 40, brier: 0.306 } } } };
ok(overChanceAt(hiddenModel, 'nfl', 'receiving_yards', 12, 3.5) === null, 'our own chance is hidden');
eq(spreadFor(hiddenModel, 'nfl', 'receiving_yards', 3.5), low, 'and the books read with the same spread of 10 yards');
ok(Object.keys(LOW_LINE_SPREAD).join() === 'nfl' && Object.keys(LOW_LINE_SPREAD.nfl).join() === 'receiving_yards', 'only NFL receiving yards');

// ---- Wiring ----------------------------------------------------------------------
eq(runtimeEnvOverrides({ values: { SPORTS_CLOSING_PRICES: false, SPORTS_LOW_LINE_SPREAD: false } }), { SPORTS_CLOSING_PRICES: '0', SPORTS_LOW_LINE_SPREAD: '0' }, 'the Owner Settings switches turn them off');
const api = read('../sports/api/auth/[action].js'), scanSrc = read('./refresh-sports-props.mjs'), job = read('./sports-ingest.mjs');
for (const k of ['SPORTS_CLOSING_PRICES', 'SPORTS_LOW_LINE_SPREAD']) ok(new RegExp(`const SITE_SWITCH_KEYS = \\[[^\\]]*"${k}"`).test(api) && new RegExp(`SITE_KEYS = \\[[^\\]]*'${k}'`).test(scanSrc) && new RegExp(`SITE_KEYS = \\[[^\\]]*'${k}'`).test(job), k + ' reaches the pages, the scan and the data job');
eq((scanSrc.match(/closing: true, clock: Date\.now/g) || []).length, 2, 'both line-history writes of the scan keep the closing prices');
ok(!/closing: true/.test(read('../lib/sports/http.mjs')), 'nothing on Vercel does');
ok(boardRules('nfl', { SPORTS_LOW_LINE_SPREAD: '0' }) !== boardRules('nfl', {}) && slateRules('nfl', { SPORTS_LOW_LINE_SPREAD: '0' }) !== slateRules('nfl', {}), 'a saved board or answer built under the other spread is not served');

// ---- Both switches on the Sports site itself -------------------------------------
// The real handlers over one memory store: the Sports Settings dialog lists both,
// turning them off there reaches the site's own reads and the two jobs' file, and
// the Stocks site neither shows nor accepts them.
{
  const KEYS = ['SPORTS_CLOSING_PRICES', 'SPORTS_LOW_LINE_SPREAD'];
  const before = Object.fromEntries(['PRIVATE_DATA_ENABLED', 'SESSION_SECRET', ...KEYS].map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, { PRIVATE_DATA_ENABLED: '1', SESSION_SECRET: 'fixture-secret-for-the-settings-check-0123456789' });
  const mem = new Map(), { store } = await import('../lib/datastore.mjs');
  Object.assign(store, { backend: 'memory', get: async (k) => mem.get(k) ?? null, put: async (k, v) => { mem.set(k, Buffer.from(v)); } });
  const { signSession, SESSION_COOKIE } = await import('../lib/session.mjs');
  const { OWNER_SETTINGS_KEY } = await import('../lib/owner-settings.mjs');
  const sites = { sports: (await import('../sports/api/auth/[action].js')).default, stocks: (await import('../api/auth/[action].js')).default };
  const call = async (site, body) => {
    const cookie = SESSION_COOKIE + '=' + await signSession({ sub: '1', tr: true, tp: true, ...(site === 'sports' ? { site } : {}) });
    const out = { headers: {}, setHeader() {}, status(n) { this.code = n; return this; }, json(v) { this.body = v; }, end() {} };
    await sites[site]({ url: '/api/auth/owner-settings', method: body ? 'POST' : 'GET', query: { action: 'owner-settings' }, body,
      headers: { host: site + '.example', origin: 'https://' + site + '.example', cookie, 'content-type': 'application/json' } }, out);
    return out;
  };
  const shown = (r) => (r.body?.settings || []).filter((s) => KEYS.includes(s.key)).map((s) => [s.key, s.value]);
  const saved = () => runtimeEnvOverrides(mem.get(OWNER_SETTINGS_KEY) ?? null);
  const width = () => spreadFor(nflModel, 'nfl', 'receiving_yards', 3.5).sd;
  eq(shown(await call('sports')), KEYS.map((k) => [k, true]), 'the Sports Settings list both, on');
  const onStocks = await call('stocks');
  ok(onStocks.code === 200 && onStocks.body.settings.length > 0 && !shown(onStocks).length, 'the Stocks Settings list neither');
  eq((await call('stocks', { act: 'set', values: { SPORTS_CLOSING_PRICES: false }, confirm: true })).code, 400, 'and refuse to change them');
  eq(shown(await call('sports', { act: 'set', values: { SPORTS_LOW_LINE_SPREAD: false }, confirm: true })), [[KEYS[0], true], [KEYS[1], false]], 'one off on Sports');
  ok(!lowLineSpreadOn() && width() === offSd && closingPricesOn(), 'the Sports site reads the old spread at once, and the other switch stays on');
  await call('sports', { act: 'set', values: { SPORTS_CLOSING_PRICES: false }, confirm: true });
  eq(saved(), { SPORTS_CLOSING_PRICES: '0', SPORTS_LOW_LINE_SPREAD: '0' }, 'both jobs read both switches off from the Sports store');
  ok(!closingPricesOn() && lineHistoryOn(), 'closing prices off leaves the line history on');
  await call('sports', { act: 'reset-all', confirm: true });
  ok(closingPricesOn() && lowLineSpreadOn() && width() === low.sd && !Object.keys(saved()).length, 'reset brings both back');
  for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
}

console.log(`sports-closing-prices-smoke: ${checks} checks passed`);
