#!/usr/bin/env node
// Pick'em apps (2026-12-11, lib/sports/pickem-apps.mjs): Sleeper, Dabble,
// ParlayPlay and DraftKings Pick6 as display-only lines, plus Underdog for
// the NFL. Sample PropLine replies for each app, the main-line choice, the
// request count (NBA: none new; NFL: one), the line history's `pk`, the book
// grid, the outlier list, the payout comparison's per-pick app lines, and
// the switch. Offline, a fake R2 store, no network, no AI. Run by
// sports-book-grid-smoke.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizePickemLines, multiplierOf, appLean, appView, appRowsFromSeries, appSteps, appLinesFor, pickemCounts, pickemCountsLine, pickemAppsFor, pickemAppsOn, PICKEM_LAG_MIN,
  PICKEM_APPS, PRICE_MEANING } from '../lib/sports/pickem-apps.mjs';
import { gridExtraBooks, buildBookGrid, DFS_BOOKS, BOOK_NAMES } from '../lib/sports/book-grid.mjs';
import { recordLineHistory, readLineHistory, seriesView, FIELDS } from '../lib/sports/line-history.mjs';
import { bookGridView, gridFromSeries } from '../lib/sports/book-grid-view.mjs';
import { outlierPlayerBets, outlierWhy, PICKEM } from '../lib/sports/outlier-book.mjs';
import { appForPick, compareEntryPayouts } from '../lib/sports/payout-compare.mjs';
import { loadPropSources } from '../lib/sports/prop-sources.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { OWNER_SETTINGS } from '../lib/owner-settings.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

function fakeR2() {
  const objects = new Map(), leases = new Set();
  return {
    objects, backend: 'r2',
    rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null),
    rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); },
    async withLease(name, fn) { if (leases.has(name)) return { busy: true }; leases.add(name); try { await fn(() => {}); return { busy: false }; } finally { leases.delete(name); } },
  };
}

// ---- Sample PropLine replies -------------------------------------------------
const NOW = Date.parse('2026-12-11T18:00:00Z'), START = '2026-12-12T00:30:00Z', SEEN = '2026-12-11T17:58:00Z';
const out = (name, point, price, o = {}) => ({ name: 'Over', description: 'Jalen Brunson', point, price, last_seen_at: SEEN, ...o });
const und = (name, point, price, o = {}) => ({ name: 'Under', description: 'Jalen Brunson', point, price, last_seen_at: SEEN, ...o });
const book = (key, outcomes, m = {}) => ({ key, last_update: SEEN, markets: [{ key: 'player_points', last_update: SEEN, outcomes, ...m }] });
const event = (bookmakers, o = {}) => ({ id: 'e1', sport_key: 'basketball_nba', home_team: 'New York Knicks', away_team: 'Boston Celtics', commence_time: START, bookmakers, ...o });
// Sleeper: Over and Under as separate objects; the price is the per-pick
// multiplier as American odds (1.8x = -125, 2.0x = +100); an alt rung.
const sleeper = book('sleeper', [out('', 25.5, -125, { line_type: 'main' }), und('', 25.5, 100, { line_type: 'main' }), out('', 28.5, 150, { line_type: 'alternate' })]);
// Dabble: zero-margin per-pick prices (its own lean).
const dabble = book('dabble', [out('', 26.5, -120), und('', 26.5, 120)]);
// Pick6: the two-sided card is its own More/Less market at +100; a More-only
// alt rung carries a payout multiplier.
const pick6 = book('pick6', [{ name: 'More', description: 'Jalen Brunson', point: 24.5, price: 100, last_seen_at: SEEN, line_type: 'main' },
  { name: 'Less', description: 'Jalen Brunson', point: 24.5, price: 100, last_seen_at: SEEN, line_type: 'main' },
  { name: 'More', description: 'Jalen Brunson', point: 29.5, price: 100, payout_multiplier: 3.2, last_seen_at: SEEN, line_type: 'alternate' }]);
// ParlayPlay: undocumented; no main flag, three lines.
const parlayplay = book('parlayplay', [out('', 24.5, -150), und('', 24.5, 120), out('', 25.5, -110), und('', 25.5, -110), out('', 26.5, 115), und('', 26.5, -140)]);
// A sportsbook in the same reply must never come out as an app line.
const dk = book('draftkings', [out('', 26.5, -110), und('', 26.5, -110)]);

// ---- 1. Reading each app -------------------------------------------------------
eq([multiplierOf(-125), multiplierOf(100), multiplierOf(150), multiplierOf(1.8), multiplierOf(null), multiplierOf(0.5)], [1.8, 2, 2.5, 1.8, null, null], 'multipliers from American prices or decimals');
eq(appLean('sleeper', -125, 100), 0.5263, 'Sleeper’s lean from its multipliers (1/1.8 vs 1/2)');
eq(appLean('dabble', -120, 120), 0.5455, 'Dabble’s lean from its zero-margin prices');
eq(appLean('pick6', 100, 100), null, 'Pick6’s flat +100 says nothing');
eq(appLean('dabble', -120, null), null, 'a one-sided line has no lean');
const rows = normalizePickemLines([event([sleeper, dabble, pick6, parlayplay, dk])], NOW, 'nba');
eq(rows.map((r) => [r.book, r.line]).sort(), [['dabble', 26.5], ['parlayplay', 25.5], ['pick6', 24.5], ['sleeper', 25.5]], 'one main line per app; the sportsbook is left out');
const S = rows.find((r) => r.book === 'sleeper'), D = rows.find((r) => r.book === 'dabble'), P = rows.find((r) => r.book === 'pick6'), PP = rows.find((r) => r.book === 'parlayplay');
eq([S.over_multiplier, S.under_multiplier, S.over_lean, S.alt], [1.8, 2, 0.5263, [[28.5, 150, 2.5]]], 'Sleeper: multipliers, lean and its alt rung with the multiplier');
eq([D.over_lean, D.two_sided, D.alt], [0.5455, true, []], 'Dabble: its own lean');
eq([P.two_sided, P.over_lean, P.alt], [true, undefined, [[29.5, 100, 3.2]]], 'Pick6: More/Less read as Over/Under, the alt rung keeps its multiplier, no lean');
eq([PP.line, PP.alt.map((a) => a[0])], [25.5, [24.5, 26.5]], 'ParlayPlay with no main flag: the pair nearest even is the main line');
ok(rows.every((r) => r.player_key === 'jalen brunson' && r.stat === 'points' && r.event_id === 'e1'), 'player, stat and event carried');
// Not read: a started game, another sport's event, a suspended or promo line, a milestone line.
eq(normalizePickemLines([event([sleeper], { commence_time: '2026-12-11T17:00:00Z' })], NOW, 'nba'), [], 'a started game is left out');
eq(normalizePickemLines([event([sleeper], { sport_key: 'football_nfl' })], NOW, 'nba'), [], 'another sport’s event is left out');
eq(normalizePickemLines([event([book('sleeper', [out('', 25.5, -125)], { suspended_at: SEEN })])], NOW, 'nba'), [], 'a suspended market is left out');
eq(normalizePickemLines([event([book('sleeper', [out('', 25.5, -125)], { description: 'Flash promo' })])], NOW, 'nba'), [], 'a promo market is left out');
eq(normalizePickemLines([event([book('sleeper', [out('', 25.5, -125, { line_type: 'milestone' })])])], NOW, 'nba'), [], 'a milestone line is left out');
eq(normalizePickemLines([event([book('sleeper', [out('', 25.25, -125)])])], NOW, 'nba'), [], 'a line that is not a whole or half number is left out');
eq(normalizePickemLines([event([book('pick6', [{ name: 'More', description: 'Jalen Brunson', point: 25, price: 100, last_seen_at: SEEN }])])], NOW, 'nba').map((r) => [r.line, r.two_sided, r.under_price]), [[25, false, null]], 'a More-only whole-number Pick6 line is kept one-sided');
eq(pickemCounts(rows), { sleeper: 1, dabble: 1, parlayplay: 1, pick6: 1 }, 'counts per app');
eq(pickemCountsLine(pickemCounts(rows)), 'sleeper:1,dabble:1,parlayplay:1,pick6:1', 'the scan log line is counts only');
eq(Object.keys(PRICE_MEANING).sort(), PICKEM_APPS.slice().sort(), 'every app says what its price means');

// ---- 2. Views -------------------------------------------------------------------
const v6 = appView('pick6', { line: 24.5, over_price: 100, under_price: null, alt: [[29.5, 100, 3.2]] });
eq([v6.over_price, v6.offered, v6.one_sided, v6.alt_rungs], [null, 'over', true, [{ line: 29.5, over_price: 100, multiplier: 3.2 }]], 'Pick6: the flat +100 shows as no price; More only; rungs listed');
const vs = appView('sleeper', { line: 25.5, over_price: -125, under_price: 100 });
eq([vs.over_multiplier, vs.under_multiplier, vs.lean_kind, vs.kind], [1.8, 2, 'app_own', 'pickem_app'], 'Sleeper’s view');
eq(appView('parlayplay', { line: 25.5, over_price: -110, under_price: -110 }).lean_kind, 'unconfirmed', 'ParlayPlay’s lean is marked unconfirmed');
const onBoard = appLinesFor(rows, { player_name: 'Jalen Brunson', stat: 'points', start_utc: START, threshold: 25.5 });
eq(onBoard.map((a) => [a.app, a.line, a.vs_prizepicks]), [['sleeper', 25.5, 0], ['dabble', 26.5, 1], ['parlayplay', 25.5, 0], ['pick6', 24.5, -1]], 'the board’s app lines, against PrizePicks');
eq(appLinesFor(rows, { player_name: 'Jalen Brunson', stat: 'rebounds', start_utc: START }), [], 'another stat: none');
eq(appLinesFor(rows, { player_name: 'Jalen Brunson', stat: 'points', start_utc: '2026-12-13T00:30:00Z' }), [], 'another game: none');

// ---- 3. Which books one read asks for ------------------------------------------
eq(gridExtraBooks('nba', {}, []), ['underdog', 'polymarket_us', 'hardrock', 'sleeper', 'dabble', 'parlayplay', 'pick6'], 'NBA: the extras and the apps in one read');
eq(gridExtraBooks('nfl', {}, ['polymarket_us', 'hardrock']), ['underdog', 'sleeper', 'dabble', 'parlayplay', 'pick6'], 'NFL: Underdog and the apps');
eq(gridExtraBooks('soccer', {}, []), [], 'soccer: none (no player prices)');
eq(gridExtraBooks('nba', { SPORTS_PICKEM_APPS: '0' }, []), ['underdog', 'polymarket_us', 'hardrock'], 'SPORTS_PICKEM_APPS=0 leaves the apps out');
eq(gridExtraBooks('nfl', { SPORTS_PICKEM_APPS: '0' }, []), ['underdog'], 'and NFL keeps Underdog');
eq(gridExtraBooks('nba', { SPORTS_UNDERDOG: '0' }, []), [], 'SPORTS_UNDERDOG=0 turns every extra book off, apps included');
ok(pickemAppsOn({}) && !pickemAppsOn({ SPORTS_PICKEM_APPS: '0' }) && pickemAppsFor('soccer', {}).length === 0, 'the switch, on by default');
ok(PICKEM_APPS.every((b) => DFS_BOOKS.has(b) && PICKEM.has(b) && BOOK_NAMES[b]), 'every app is a pick’em app with a name');

// ---- 4. The read: NBA asks nothing new, NFL one request -------------------------
{
  const booksOf = (u) => (new URL(u).searchParams.get('bookmakers') || '').split(',');
  const nflEvent = { id: 'n1', sport_key: 'football_nfl', home_team: 'New York Giants', away_team: 'Dallas Cowboys', commence_time: START,
    bookmakers: [{ key: 'underdog', last_update: SEEN, markets: [{ key: 'player_reception_yds', last_update: SEEN, outcomes: [{ name: 'Over', description: 'Malik Nabers', point: 64.5, price: -115, last_seen_at: SEEN }, { name: 'Under', description: 'Malik Nabers', point: 64.5, price: -105, last_seen_at: SEEN }] }] },
      { key: 'sleeper', last_update: SEEN, markets: [{ key: 'player_reception_yds', last_update: SEEN, outcomes: [{ name: 'Over', description: 'Malik Nabers', point: 66.5, price: -125, last_seen_at: SEEN }, { name: 'Under', description: 'Malik Nabers', point: 66.5, price: 100, last_seen_at: SEEN }] }] }] };
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url); calls.push(u);
    if (!u.includes('prop-line')) return new Response(JSON.stringify({ status: 'success', injuries: [] }), { status: 200 });
    const books = booksOf(u);
    if (books.includes('sleeper')) return new Response(JSON.stringify([nflEvent]), { status: 200 });
    return new Response('[]', { status: 200 });
  };
  const nfl = await loadPropSources({ sport: 'nfl', now: NOW, env: { PROPLINE_API_KEY: 'fixture-secret' }, parts: ['reference'], fetchImpl });
  const extra = calls.filter((u) => u.includes('prop-line') && booksOf(u).includes('sleeper'));
  eq(extra.length, 1, 'NFL: one extra-books request');
  eq(booksOf(extra[0]).sort(), ['dabble', 'parlayplay', 'pick6', 'sleeper', 'underdog'], 'carrying Underdog and the apps');
  eq(nfl.reference.pickem_lines.map((l) => [l.book, l.player_name, l.stat, l.line]), [['sleeper', 'Malik Nabers', 'receiving_yards', 66.5]], 'the app line is read');
  eq(nfl.reference.pickem_seen, { sleeper: 1, dabble: 0, parlayplay: 0, pick6: 0 }, 'counted per app');
  eq(nfl.reference.extra_lines_seen, { underdog: 1 }, 'and Underdog NFL per extra book');
  ok(nfl.reference.grid_quotes.some((q) => q.book === 'underdog') && !nfl.reference.quotes.some((q) => q.book === 'underdog' || PICKEM_APPS.includes(q.book)), 'Underdog NFL joins the grid quotes, never the pricing quotes');
  ok(!nfl.reference.grid_quotes.some((q) => PICKEM_APPS.includes(q.book)), 'an app is never a grid quote');
  const off = [];
  await loadPropSources({ sport: 'nfl', now: NOW + 1, env: { PROPLINE_API_KEY: 'fixture-secret', SPORTS_UNDERDOG: '0' }, parts: ['reference'], force: true, fetchImpl: async (u) => { off.push(String(u)); return fetchImpl(u); } });
  eq(off.filter((u) => u.includes('prop-line') && booksOf(u).includes('underdog')).length, 0, 'SPORTS_UNDERDOG=0: no NFL extra-books request');
  ok(!JSON.stringify(nfl).includes('fixture-secret'), 'the key never reaches the result');
}

// ---- 5. Line history: `pk`, pulled lines, never the books' median ---------------
const st = fakeR2();
const DATE = '2026-12-11', T0 = Date.parse('2026-12-11T15:37:00Z');
const pp = (o = {}) => ({ game_id: 'g1', player_id: 'p1', stat: 'points', threshold: 25.5, side: 'over', start_utc: START, feed_start_utc: START, event_id: 'e1', player_name: 'Jalen Brunson', model_mean: 25.8, last10_avg: 26, ...o });
const q = (b, line, p) => ({ event_id: 'e1', start_utc: START, book: b, stat: 'points', player_name: 'Jalen Brunson', player_key: 'jalen brunson', threshold: line, sides: { over: { price: -110 }, under: { price: -110 } }, over_probability: p });
const books = [q('draftkings', 26.5, 0.5), q('fanduel', 26.5, 0.52), q('betmgm', 26.5, 0.48), q('caesars', 26.5, 0.5)];
const scan = (apps, state = 'ok') => ({ view: { line_history_input: { matched: [pp()], demons: [] } },
  sources: { lines: { state: 'ok' }, reference: { state: 'ok', quotes: books, grid_quotes: [], pickem_state: state, pickem_lines: apps } } });
const appRows0 = rows.map((r) => (r.book === 'dabble' ? { ...r, line: 30.5, over_price: -120, under_price: 120 } : r));
let r = await recordLineHistory({ store: st, sport: 'nba', now: T0, env: {}, ...scan(appRows0) });
ok(r.state === 'ok', 'the scan is written');
const key = sportsKey('line-history', { sport: 'nba', date: DATE });
let f = await readLineHistory(st, key);
let s1 = f.series['g1|p1|points'];
eq(Object.keys(s1.pk).sort(), ['dabble', 'parlayplay', 'pick6', 'sleeper'], 'each app rides in `pk`');
eq(Object.keys(s1.bk).sort(), ['betmgm', 'caesars', 'draftkings', 'fanduel'], 'the books stay in `bk`');
ok(!s1.xb, 'no app in `xb`');
eq(s1.pk.sleeper[0].slice(1), [25.5, -125, 100, [[28.5, 150, 2.5]]], 'line, prices and alt rungs per step');
ok(f.fields.pk && FIELDS.pk.length === 6, 'the file names the `pk` fields');
const sv = seriesView(s1);
eq(Object.keys(sv.books).sort(), ['betmgm', 'caesars', 'draftkings', 'fanduel'], 'the books’ view leaves the apps out');
eq(sv.books_median.at(-1).line, 26.5, 'the median is the books’ alone');
eq(Object.keys(sv.pickem_apps).sort(), ['dabble', 'parlayplay', 'pick6', 'sleeper'], 'the apps show apart (`pickem_apps`)');
// Same lines again: no new step. Dabble pulls its line while still posting the game; Sleeper moves.
r = await recordLineHistory({ store: st, sport: 'nba', now: T0 + 3600000, env: {}, ...scan(appRows0) });
f = await readLineHistory(st, key);
eq(f.series['g1|p1|points'].pk.sleeper.length, 1, 'an unchanged app line writes no step');
const moved = appRows0.filter((x) => x.book !== 'dabble').map((x) => (x.book === 'sleeper' ? { ...x, line: 26.5 } : x));
const otherDabble = { ...appRows0.find((x) => x.book === 'dabble'), player_name: 'Josh Hart', player_key: 'josh hart' };
const ppHart = { game_id: 'g1', player_id: 'p2', stat: 'points', threshold: 10.5, side: 'over', start_utc: START, feed_start_utc: START, event_id: 'e1', player_name: 'Josh Hart' };
r = await recordLineHistory({ store: st, sport: 'nba', now: T0 + 7200000, env: {}, view: { line_history_input: { matched: [pp(), ppHart], demons: [] } },
  sources: { lines: { state: 'ok' }, reference: { state: 'ok', quotes: books, grid_quotes: [], pickem_state: 'ok', pickem_lines: [...moved, otherDabble] } } });
f = await readLineHistory(st, key);
s1 = f.series['g1|p1|points'];
eq(s1.pk.sleeper.map((p) => p[1]), [25.5, 26.5], 'a moved app line steps');
eq(s1.pk.dabble.at(-1).slice(1), [null], 'a line gone from an app that still posts the game reads as pulled');
eq(appRowsFromSeries(s1).map((a) => a.book), ['sleeper', 'parlayplay', 'pick6'], 'a pulled line is left out of the newest rows');
eq(appSteps(s1.pk).dabble.map((x) => x.line), [30.5, null], 'and shown as a null step');
// An app read that failed marks nothing pulled.
r = await recordLineHistory({ store: st, sport: 'nba', now: T0 + 10800000, env: {}, ...scan([], 'unavailable') });
f = await readLineHistory(st, key);
eq(f.series['g1|p1|points'].pk.sleeper.length, 2, 'a failed app read marks no line pulled');

// ---- 6. Book grid: against the consensus, never in it --------------------------
const grid = gridFromSeries({ s: f.series['g1|p1|points'], sport: 'nba', stat: 'points', model: null });
eq(grid.consensus.books, 4, 'the consensus counts the four books only');
eq(grid.pickem_apps.map((a) => [a.book, a.line, a.vs_consensus]), [['sleeper', 26.5, 0], ['parlayplay', 25.5, -1], ['pick6', 24.5, -2]], 'each app against the consensus (26.5)');
ok(!grid.books.some((b) => PICKEM_APPS.includes(b.book)), 'no app in the books list');
const far = buildBookGrid({ stat: 'points', rows: books.map((b) => ({ book: b.book, line: b.threshold, over_price: -110, under_price: -110, over_no_vig: b.over_probability })), sd: { sd: 6, sd_source: 'model' },
  apps: [appView('dabble', { line: 30.5, over_price: -120, under_price: 120 }), appView('sleeper', { line: 26.5, over_price: -125, under_price: 100 })] });
eq(far.pickem_outliers, [{ app: 'dabble', line: 30.5, vs_consensus: 4, side_toward_books: 'under' }], 'an app line 4 points off the books is flagged, Under toward the books');
eq(far.pickem_apps.find((a) => a.book === 'sleeper').outlier, undefined, 'one on the books is not');
ok(far.pickem_apps.find((a) => a.book === 'dabble').consensus_over < 0.5, 'the books’ Over chance at the app’s high line is under 50%');
eq(buildBookGrid({ stat: 'points', rows: [], apps: [appView('dabble', { line: 30.5 })] }).pickem_apps[0].vs_consensus, null, 'no books: no gap, no flag');
const V = await bookGridView({ store: st, sport: 'nba', now: T0 + 10900000, env: {}, sort: 'pickem' });
ok(V.players[0].pickem_apps?.length === 3, 'the slate view carries the app lines');

// ---- 7. Outlier list: a pick'em line far from the books --------------------------
{
  const T = (m) => new Date(T0 + m * 60000).toISOString();
  const s = { bk: { draftkings: [[T(1), 26.5, -110, -110, 0.5]], fanduel: [[T(1), 26.5, -110, -110, 0.5]], betmgm: [[T(1), 26.5, -110, -110, 0.5]] },
    pk: { dabble: [[T(1), 22.5, -120, 120]], sleeper: [[T(1), 26.5, -125, 100]] }, md: [[T(1), 27.5, 27]] };
  const o = outlierPlayerBets({ sport: 'nba', s, stat: 'points', model: null, now: T0 + 3600000 });
  const b = o.bets.find((x) => x.book === 'dabble');
  ok(b && b.side === 'over' && b.price_kind === 'pickem' && b.need === 0.577, 'Dabble 4 points under the books with our model on their side: Over at Dabble, needing the 57.7% a 2-pick entry needs');
  ok(!o.bets.some((x) => x.book === 'sleeper'), 'Sleeper on the books’ line is no outlier');
  const why = outlierWhy(b, { player_name: 'Jalen Brunson' });
  ok(/Dabble posts Jalen Brunson at 22.5/.test(why[0]) && /Dabble’s own payout can differ/.test(why[2]), 'the reason names the app line and says its payout can differ: ' + why[0]);
  const pulled = outlierPlayerBets({ sport: 'nba', s: { ...s, pk: { dabble: [[T(1), 22.5, -120, 120], [T(2), null]] } }, stat: 'points', model: null, now: T0 + 3600000 });
  ok(!pulled.bets.some((x) => x.book === 'dabble'), 'a pulled app line is no bet');
}

// ---- 7b. 2026-12-22: an app line not confirmed as still up -----------------------
{
  const T = (m) => new Date(T0 + m * 60000).toISOString();
  // PropLine sends no last_seen_at on Sleeper's rows: the line is not confirmed.
  const noSeen = book('sleeper', [{ name: 'Over', description: 'Jalen Brunson', point: 25.5, price: -125, line_type: 'main' }, { name: 'Under', description: 'Jalen Brunson', point: 25.5, price: 100, line_type: 'main' }]);
  const nr = normalizePickemLines([event([noSeen, dabble])], NOW, 'nba');
  eq([nr.find((r) => r.book === 'sleeper').line_checked, nr.find((r) => r.book === 'dabble').line_checked], [false, undefined], 'a row with no last_seen_at on either side is marked line_checked: false');
  eq(appLinesFor(nr, { player_name: 'Jalen Brunson', stat: 'points', start_utc: START, threshold: 25.5 }).find((x) => x.app === 'sleeper').line_checked, false, 'and the board line carries it');
  // An app line unchanged 2+ hours while the books moved lags them.
  const s = { bk: { draftkings: [[T(1), 26.5, -110, -110, 0.5], [T(1 + PICKEM_LAG_MIN + 10), 26.5, -120, -101, 0.53]], fanduel: [[T(1), 26.5, -110, -110, 0.5]], betmgm: [[T(1), 26.5, -110, -110, 0.5]] },
    pk: { sleeper: [[T(1), 22.5, -125, 100]], dabble: [[T(PICKEM_LAG_MIN), 22.5, -120, 120]] }, md: [[T(1), 27.5, 27]] };
  const drift = { ...s, bk: { ...s.bk, draftkings: [[T(1), 26.5, -110, -110, 0.5], [T(1 + PICKEM_LAG_MIN + 10), 26.5, -115, -106, 0.52]] } };
  eq(appRowsFromSeries(drift).map((a) => !!a.lags_books), [false, false], 'a book’s 2-point price drift (a stored step since 2026-12-28) is not a move the app missed');
  const ar = appRowsFromSeries(s);
  eq(ar.map((a) => [a.book, a.changed_utc, !!a.lags_books]), [['sleeper', T(1), true], ['dabble', T(PICKEM_LAG_MIN), false]], 'the app that last moved 2h+ before the books lags them; the one that moved since does not');
  const g = buildBookGrid({ stat: 'points', rows: [26.5, 26.5, 26.5].map((line, i) => ({ book: ['draftkings', 'fanduel', 'betmgm'][i], line, over_price: -110, under_price: -110, over_no_vig: 0.5 })), sd: { sd: 6, sd_source: 'model' }, apps: ar });
  eq([g.pickem_outliers?.map((x) => x.app), g.pickem_unconfirmed?.map((x) => x.app)], [['dabble'], ['sleeper']], 'a far line that lags the books is kept off the outlier list, as unconfirmed');
  const o = outlierPlayerBets({ sport: 'nba', s, stat: 'points', model: null, now: T0 + 4 * 3600000 });
  const sl = o.bets.find((x) => x.book === 'sleeper'), da = o.bets.find((x) => x.book === 'dabble');
  ok(sl && sl.stale_risk === true && da && da.stale_risk === false, 'outlier bets: a lagging app line reads stale_risk (tier check_line), one that moved since does not');
  const pp = outlierPlayerBets({ sport: 'nba', s: { ...s, pk: {}, pp: [[T(1), 22.5]] }, stat: 'points', model: null, now: T0 + 4 * 3600000 }).bets.find((x) => x.book === 'prizepicks');
  ok(pp && pp.stale_risk === false, 'PrizePicks’ own line is never stale (it rarely moves)');
}

// ---- 8. Payout comparison: each app's line on a pick, no guessed payout ----------
{
  const a = { book: 'sleeper', name: 'Sleeper', line: 26.5, over_multiplier: 1.8, under_multiplier: 2, over_price: -125, under_price: 100, offered: 'both', consensus_over: 0.5, vs_consensus: 0 };
  eq(appForPick(a, { side: 'under', threshold: 26.5 }), { app: 'sleeper', name: 'Sleeper', line: 26.5, exact_line: true, multiplier: 2, price: 100, books_chance_at_app_line: 0.5, vs_consensus: 0 }, 'Sleeper on an Under pick: its multiplier');
  const p6 = appForPick({ book: 'pick6', name: 'DraftKings Pick6', line: 24.5, over_price: null, under_price: null, offered: 'over', consensus_over: 0.7, vs_consensus: -2 }, { side: 'under', threshold: 25.5 });
  eq([p6.exact_line, p6.side_offered, p6.multiplier, p6.books_chance_at_app_line], [false, false, undefined, 0.3], 'Pick6 More-only on an Under pick: not offered, not the same line');
  eq(appForPick({ book: 'pick6', line: 24.5, offered: 'over', consensus_over: 0.7 }, { side: 'over', threshold: 24.5 }).side_offered, true, 'and offered on the Over');
  const load = async () => null;
  const CE = await compareEntryPayouts({ store: st, load, picks: [{ sport: 'nba', player_id: 'p1', stat: 'points', side: 'over', threshold: 26.5 }], venues: [], now: T0 + 10900000 });
  eq(CE.picks[0].pickem_apps.map((x) => [x.app, x.line, x.exact_line]), [['sleeper', 26.5, true], ['parlayplay', 25.5, false], ['pick6', 24.5, false]], 'the stored app lines ride each pick');
  ok(/No entry payout is worked out for the apps/.test(CE.pickem_note) && !CE.read.venues.some((v) => PICKEM_APPS.includes(v.book)), 'with a note, and never as a priced venue');
}

// ---- 9. Owner Settings switch reaches the request and the scan ---------------------
ok(OWNER_SETTINGS.some((x) => x.key === 'SPORTS_PICKEM_APPS' && x.scope === 'site' && x.default === true), 'SPORTS_PICKEM_APPS is an Owner Settings site switch, on');
const api = readFileSync(new URL('../sports/api/auth/[action].js', import.meta.url), 'utf8');
ok(/SITE_SWITCH_KEYS = \[[^\]]*"SPORTS_PICKEM_APPS"/.test(api), 'and reaches the request (SITE_SWITCH_KEYS)');
const scanSrc = readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_PICKEM_APPS'/.test(scanSrc) && /pickem=\$\{pickemCountsLine/.test(scanSrc), 'the props scan reads it and logs counts per app');
// The counts print on a good run too (2026-12-11 live audit: they sat only on the
// failure line, so a good scan never showed them).
ok(/const bookReads = [\s\S]*pickem=\$\{pickemCountsLine/.test(scanSrc) && /if \(bookReads\) console\.log\(`\$\{sport\}: book reads;\$\{bookReads\}`\)/.test(scanSrc) && /\+ bookReads;/.test(scanSrc), 'a good scan logs the book-read counts (not only a failed one)');

console.log(`sports-pickem-apps-smoke: ${checks} checks passed`);
