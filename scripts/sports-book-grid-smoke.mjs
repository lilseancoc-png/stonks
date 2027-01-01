#!/usr/bin/env node
// Cross-book work (2026-12-09): the book grid (lib/sports/book-grid.mjs,
// book-grid-view.mjs), the extra books and per-book game lines in the line
// history, the book accuracy grading and recalibration check
// (book-accuracy.mjs), the weekly book study and the payout comparison
// (payout-compare.mjs), plus the four Owner Settings switches. Offline, a
// fake R2 store, no network, no AI. Run by sports-line-history-smoke.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { recordLineHistory, readLineHistory, lineHistoryView, gameBookSteps, foldScan } from '../lib/sports/line-history.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { landingSpot, overAtLine, spreadFor, buildBookGrid, checkWhy, recalibratedMean, gameBookGrid, bookGridOn, underdogOn, GRID_EXTRA_BOOKS, afterFeeAmerican } from '../lib/sports/book-grid.mjs';
import { bookGridView, gridFromSeries, latestBookRows } from '../lib/sports/book-grid-view.mjs';
import { updateBookAccuracy, accuracyView, scoreboard, consensusFrom, countedBooks, playerSuggestions, recalPlan, bookStudy, studyDue, bookStudyOn, bookRecalOn, BOOK_ACC } from '../lib/sports/book-accuracy.mjs';
import { comparePayouts, syntheticParlays, venueRead, decimalOfAmerican, compareEntryPayouts, payoutCompareOn } from '../lib/sports/payout-compare.mjs';
import { normalizeGameLines } from '../lib/sports/prop-sources.mjs';
import { OWNER_SETTINGS } from '../lib/owner-settings.mjs';
import { OPERATORS } from '../lib/sports/schema.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const near = (a, b, tol, m) => { assert.ok(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`); checks++; };

function fakeR2() {
  const objects = new Map(), leases = new Set();
  return {
    objects, backend: 'r2',
    rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null),
    rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); },
    async withLease(name, fn) { if (leases.has(name)) return { busy: true }; leases.add(name); try { await fn(() => {}); return { busy: false }; } finally { leases.delete(name); } },
  };
}

// ---- 1. Landing spot, consensus, outliers -----------------------------------
eq(landingSpot(24.5, 0.5, 5), 24.5, 'an even price lands on the line');
const L60 = landingSpot(24.5, 0.6, 5);
near(L60, 24.5 + 5 * 0.2533, 0.02, 'a 60% Over lands about a quarter spread above the line');
near(overAtLine(L60, 24.5, 5), 0.6, 0.002, 'overAtLine undoes landingSpot');
eq([landingSpot(24.5, 1, 5), landingSpot(null, 0.5, 5), landingSpot(24.5, 0.5, 0)], [null, null, null], 'no landing without a real chance, line and spread');
eq(spreadFor(null, 'nba', 'points', 25).sd_source, 'line_scale', 'no model spread: the line-scale stand-in');
near(spreadFor(null, 'nba', 'points', 25).sd, 1.15 * 5, 1e-6, 'line scale = 1.15 x sqrt(line)');
const rows3 = [
  { book: 'draftkings', line: 26.5, over_price: -110, under_price: -110, over_no_vig: 0.5 },
  { book: 'fanduel', line: 26.5, over_price: -125, under_price: 105, over_no_vig: 0.54 },
  { book: 'betmgm', line: 26.5, over_price: 100, under_price: -120, over_no_vig: 0.47 },
  { book: 'underdog', line: 30.5, over_price: -110, under_price: -110, over_no_vig: 0.5 },
];
const G = buildBookGrid({ stat: 'points', rows: rows3, prizepicks: { line: 25.5, goblin: [22.5] }, model: { mean: 18 }, last10: 25, sd: { sd: 6, sd_source: 'model' } });
eq(G.consensus.books, 4, 'four priced books');
eq(G.consensus.line, 26.5, 'the consensus line is the median line');
ok(G.consensus.landing > 26.5 && G.consensus.landing < 27.5, 'the consensus landing sits between the middle books: ' + G.consensus.landing);
eq(G.books.find((b) => b.book === 'underdog').kind, 'pickem', 'Underdog is a pick’em app');
eq(G.books.find((b) => b.book === 'underdog').outlier, 'high', 'a book 4 points off the others is an outlier');
eq(G.outliers.map((o) => o.book), ['underdog'], 'and only that one');
eq(G.best_over.book, 'betmgm', 'the best Over price at the consensus line (+100)');
eq(G.best_under.book, 'fanduel', 'the best Under price (+105)');
near(G.books.find((b) => b.book === 'draftkings').hold, 0.0476, 0.0001, 'hold = both sides’ implied chances minus 1');
ok(G.prizepicks.vs_consensus < 0 && G.prizepicks.consensus_over > 0.5, 'PrizePicks’ 25.5 is below the books: their Over chance there is over 50%');
eq(G.prizepicks.goblin, [22.5], 'the Goblin rides along');
eq(G.lowest_line.line, 26.5, 'the lowest line on offer');
eq(G.highest_line.book, 'underdog', 'and the highest');

// ---- 2. "Check why first" (Owner rule: Curry 18 / last 10 at 25 / books 27) -
ok(G.check_why?.flag === 'check_why' && G.check_why.direction === 'model_lower', 'the Curry case raises the flag');
ok(/nothing is recalibrated from one game/i.test(G.check_why.note), 'the flag says nothing recalibrates from one game');
eq(checkWhy({ model: 18, consensus: 27, last10: 17 }), null, 'no flag when his last 10 side with the model');
eq(checkWhy({ model: 25.5, consensus: 27, last10: 30 }), null, 'no flag when the gap is small (under 15%)');
eq(checkWhy({ model: 18, consensus: 27, last10: 20 }), null, 'no flag when the last 10 sit under half way to the books');
const cw = checkWhy({ model: 18, consensus: 27, last10: 25, context: { availability: { teammates_out: ['A', 'B'] }, quality: 'experimental', real_lines_trailing: true, minutes_recent: 36, minutes_season: 30 } });
ok(cw.reasons.length === 4 && cw.reasons.some((r) => /Teammates out/.test(r)) && cw.reasons.some((r) => /Minutes moved/.test(r)), 'the reasons list what the stored data can say');
ok(/check the news/.test(checkWhy({ model: 18, consensus: 27, last10: 25 }).reasons[0]), 'with nothing stored it says to check the news');

// ---- 3. Recalibrated mean only uses parts that passed ----------------------
eq(recalibratedMean(20, 26, { bias: { passes: true, add: 2 }, blend: { passes: false, model_weight: 0.5 } }), 22, 'a passed bias fix adds its lean');
eq(recalibratedMean(20, 26, { bias: { passes: true, add: 2 }, blend: { passes: true, model_weight: 0.5 } }), 24, 'then a passed blend mixes with the consensus');
eq(recalibratedMean(20, 26, { bias: { passes: false, add: 2 }, blend: { passes: false, model_weight: 0.5 } }), 20, 'nothing passed: unchanged');

// ---- 4. Game lines by book ---------------------------------------------------
const GG = gameBookGrid({ by_book: [
  { book: 'draftkings', total: 228.5, over: 0.5, home_margin: 4.5, home_cover: 0.5, home_win: 0.64, ml: { home: -180, away: 150 } },
  { book: 'fanduel', total: 229.5, over: 0.49, home_margin: 4.5, home_cover: 0.51, home_win: 0.65, ml: { home: -185, away: 160 } },
  { book: 'hardrock', total: 232.5, over: 0.5, home_margin: 6.5, home_cover: 0.5, home_win: 0.7, ml: { home: -230, away: 190 } },
] });
eq(GG.consensus.total, 229.5, 'game total median');
eq(GG.outliers.map((o) => o.book), ['hardrock'], 'a book 3 points off on the total is an outlier');
eq([GG.best_moneyline.home.book, GG.best_moneyline.away.book], ['draftkings', 'hardrock'], 'best moneyline each side');

// ---- 6. Extra books in the game lines request ---------------------------------
{
  const START = '2026-12-12T00:30:00Z', now = Date.parse('2026-12-11T15:00:00Z');
  const mk = (key, total, overP, spread) => ({ key, markets: [
    { key: 'totals', outcomes: [{ name: 'Over', point: total, price: overP }, { name: 'Under', point: total, price: -110 }] },
    { key: 'spreads', outcomes: [{ name: 'Home Team', point: -spread, price: -110 }, { name: 'Away Team', point: spread, price: -110 }] },
    { key: 'h2h', outcomes: [{ name: 'Home Team', price: -180 }, { name: 'Away Team', price: 150 }] }] });
  const events = [{ id: 'e1', sport_key: 'basketball_nba', home_team: 'Home Team', away_team: 'Away Team', commence_time: START, bookmakers: [mk('draftkings', 228.5, -110, 4.5), mk('fanduel', 228.5, -110, 4.5), mk('hardrock', 236.5, -110, 9.5)] }];
  const plain = normalizeGameLines(events, 'nba', now, ['draftkings', 'fanduel'], {});
  const withGrid = normalizeGameLines(events, 'nba', now, ['draftkings', 'fanduel'], { gridBooks: ['hardrock'] });
  eq(JSON.parse(JSON.stringify(withGrid)), JSON.parse(JSON.stringify(plain)), 'an extra book never moves the medians the picks read');
  ok(!Object.keys(withGrid[0]).includes('by_book'), 'the per-book rows are not enumerable (never archived or returned)');
  eq(withGrid[0].by_book.map((b) => [b.book, b.total, !!b.extra]), [['draftkings', 228.5, false], ['fanduel', 228.5, false], ['hardrock', 236.5, true]], 'but each book’s own row is there for the grid');
}

// ---- 6b. Polymarket US prices through PropLine get the venue fee -------------
{
  // The CHA contract the best-bets thread found: PropLine +178, our own read
  // +153 (ask 37c plus the fee). The fee alone takes +178 to +160; the rest is
  // the bid/ask spread.
  eq(afterFeeAmerican('polymarket_us', 178), 160, 'PM US +178 before the fee is +160 after it');
  eq(afterFeeAmerican('polymarket_us', -150), -168, 'a favorite costs more too');
  eq(afterFeeAmerican('draftkings', 178), 178, 'a sportsbook price is unchanged');
  eq(afterFeeAmerican('polymarket_us', null), null, 'no price stays no price');
  const g = buildBookGrid({ stat: 'points', rows: [{ book: 'polymarket_us', line: 24.5, over_price: 110, under_price: -130, over_no_vig: 0.45 }, { book: 'draftkings', line: 24.5, over_price: -110, under_price: -110, over_no_vig: 0.5 }], sd: { sd: 6, sd_source: 'model' } });
  const pm = g.books.find((b) => b.book === 'polymarket_us'), dk = g.books.find((b) => b.book === 'draftkings');
  ok(pm.fee_added && pm.over_price < 110 && pm.under_price < -130, 'the player grid shows Polymarket US prices after the fee');
  eq(pm.over_no_vig, 0.45, 'its no-vig chance is the raw one');
  ok(!dk.fee_added && dk.over_price === -110, 'other books untouched');
  const START = '2026-12-12T00:30:00Z', now = Date.parse('2026-12-11T15:00:00Z');
  const pmBook = { key: 'polymarket_us', markets: [
    { key: 'totals', outcomes: [{ name: 'Over', point: 228.5, price: -105 }, { name: 'Under', point: 228.5, price: -105 }] },
    { key: 'h2h', outcomes: [{ name: 'Home Team', price: -180 }, { name: 'Away Team', price: 178 }] }] };
  const dkBook = { key: 'draftkings', markets: [{ key: 'h2h', outcomes: [{ name: 'Home Team', price: -200 }, { name: 'Away Team', price: 165 }] }] };
  const ev = [{ id: 'e1', sport_key: 'basketball_nba', home_team: 'Home Team', away_team: 'Away Team', commence_time: START, bookmakers: [dkBook, pmBook] }];
  const asRef = normalizeGameLines(ev, 'nba', now, ['draftkings', 'polymarket_us'], {});
  const row = asRef[0].by_book.find((b) => b.book === 'polymarket_us');
  ok(row.fee_added && row.ml.away === 160 && row.ml.home < -180 && row.over_price < -105, 'game rows show PM US prices after the fee');
  near(row.home_win, 0.6416, 0.001, 'the no-vig win chance stays on the raw prices (Shin of -180 / +178)');
  eq(gameBookGrid({ by_book: asRef[0].by_book }).best_moneyline.away.book, 'draftkings', 'the fee-free +178 no longer wins best price on the away side');
  const raw = normalizeGameLines(ev, 'nba', now, ['draftkings'], {}), withPm = normalizeGameLines(ev, 'nba', now, ['draftkings'], { gridBooks: ['polymarket_us'] });
  eq(JSON.parse(JSON.stringify(withPm)), JSON.parse(JSON.stringify(raw)), 'the fee never moves the medians the picks read');
}

// ---- 7. The line history keeps extra books, the model and game books ----------
const st = fakeR2();
const DATE = '2026-12-10', START = '2026-12-11T00:30:00Z', T0 = Date.parse('2026-12-10T15:37:00Z');
const pp = (o = {}) => ({ game_id: 'g1', player_id: 'p1', stat: 'points', threshold: 25.5, side: 'over', start_utc: START, feed_start_utc: START, event_id: 'e1', player_name: 'Jalen Brunson', model_mean: 18.04, last10_avg: 25.0, ...o });
const q = (book, line, p, o = {}) => ({ event_id: 'e1', start_utc: START, book, stat: 'points', player_name: 'Jalen Brunson', player_key: 'jalen brunson', threshold: line,
  sides: { over: { price: -110 }, under: { price: -110 } }, over_probability: p, ...o });
const scan = ({ quotes, grid, gameBooks }) => ({
  view: { line_history_input: { matched: [pp(), pp({ side: 'under' })], demons: [] }, game_line_index: [{ game_id: 'g1', total: 229.5, home_margin: 4.5, home_win: 0.65, start_utc: START }],
    game_book_index: [{ game_id: 'g1', start_utc: START, by_book: gameBooks }] },
  sources: { lines: { state: 'ok' }, reference: { state: 'ok', quotes, grid_quotes: grid } },
});
const gb1 = [{ book: 'draftkings', total: 228.5, over: 0.5, home_margin: 4.5, home_cover: 0.5, home_win: 0.64, ml: { home: -180, away: 150 }, over_price: -112, under_price: -108, spread_home_price: -110, spread_away_price: -110 },
  { book: 'hardrock', total: 232.5, over: 0.5, home_margin: 6.5, home_cover: 0.5, home_win: 0.7, ml: { home: -230, away: 190 } }];
let r = await recordLineHistory({ store: st, sport: 'nba', now: T0, env: {}, ...scan({
  quotes: [q('draftkings', 26.5, 0.55), q('fanduel', 26.5, 0.56), q('betmgm', 26.5, 0.52)], grid: [q('underdog', 26.5, 0.58)], gameBooks: gb1 }) });
ok(r.state === 'ok', 'the scan is written');
const key = sportsKey('line-history', { sport: 'nba', date: DATE });
let f = await readLineHistory(st, key);
const S1 = f.series['g1|p1|points'];
eq(Object.keys(S1.bk).sort(), ['betmgm', 'draftkings', 'fanduel'], 'the reference books stay in `bk`');
eq(Object.keys(S1.xb), ['underdog'], 'the extra book rides in `xb`');
eq(S1.md.at(-1).slice(1), [18, 25], 'the model forecast and last-10 average are kept (`md`)');
eq(Object.keys(f.game_books.g1).sort(), ['draftkings', 'hardrock'], 'each book’s game line is kept');
eq(f.game_books.g1.draftkings[0].slice(1), [228.5, 0.5, 4.5, 0.5, 0.64, -180, 150, null, -112, -108, -110, -110], 'total, Over, margin, cover, win, moneylines, then the total and spread prices (2026-12-13)');
eq(f.game_books.g1.hardrock[0].length, 13, 'a book with no spread or total prices keeps nulls in their places');
eq(gameBookSteps(f.game_books.g1.draftkings).at(-1).total_prices, { over: -112, under: -108 }, 'the steps read back the total prices');
// A quiet second scan writes no game step; a moved total does.
r = await recordLineHistory({ store: st, sport: 'nba', now: T0 + 3600000, env: {}, ...scan({
  quotes: [q('draftkings', 26.5, 0.55), q('fanduel', 26.5, 0.56), q('betmgm', 26.5, 0.52)], grid: [q('underdog', 26.5, 0.58)],
  gameBooks: [{ ...gb1[0], total: 230.5 }, gb1[1]] }) });
f = await readLineHistory(st, key);
eq([f.game_books.g1.draftkings.length, f.game_books.g1.hardrock.length], [2, 1], 'only the book whose total moved steps');
ok(gameBookSteps(f.game_books.g1.draftkings).at(-1).total === 230.5, 'gameBookSteps reads the steps by name');
const LV = await lineHistoryView({ store: st, sport: 'nba', gameId: 'g1', date: DATE, now: T0 + 3600000 });
ok(LV.games?.[0]?.by_book?.draftkings?.length === 2, 'the Line moves view carries the per-book game paths');
{ // 2026-12-13: a changed total price is a new step (on a copy, so the views below keep their two steps).
  const f3 = JSON.parse(JSON.stringify(f));
  const steps = foldScan(f3, { series: new Map(), games: new Map(), scanned: new Set(), appGames: new Set(), gameBooks: new Map([['g1', new Map([['draftkings', [230.5, 0.5, 4.5, 0.5, 0.64, -180, 150, null, -120, -108, -110, -110]]])]]) }, { now: T0 + 7200000, linesOk: true });
  eq([steps, f3.game_books.g1.draftkings.length, f3.game_books.g1.draftkings.at(-1)[9]], [1, 3, -120], 'a changed total price steps too');
  eq(foldScan(f3, { series: new Map(), games: new Map(), scanned: new Set(), appGames: new Set(), gameBooks: new Map([['g1', new Map([['draftkings', [230.5, 0.5, 4.5, 0.5, 0.64, -180, 150, null, -120, -108, -110, -110]]])]]) }, { now: T0 + 9000000, linesOk: true }), 0, 'the same prices again: no step');
}
eq(latestBookRows(S1).map((x) => x.book).sort(), ['betmgm', 'draftkings', 'fanduel', 'underdog'], 'the grid reads books and extra books');

// ---- 8. The grid view from stored lines ---------------------------------------
const NOW = T0 + 3700000;
const V = await bookGridView({ store: st, sport: 'nba', playerId: 'p1', now: NOW, env: {} });
eq(V.state, 'ok', 'the player grid reads');
const VP = V.players[0];
eq([VP.consensus.books, VP.model.mean, VP.last10_avg, VP.prizepicks.line], [4, 18, 25, 25.5], 'four books, our model, his last 10 and PrizePicks');
ok(VP.check_why?.flag === 'check_why', 'the model 18 vs books ~27 and last 10 at 25 raises "check why"');
eq(V.check_why.length, 1, 'and lists it at the top');
const VG = await bookGridView({ store: st, sport: 'nba', gameId: 'g1', now: NOW, env: {} });
eq(VG.games[0].books.length, 2, 'the game grid has each book’s game line');
eq((await bookGridView({ store: st, sport: 'nba', now: NOW, env: {}, minBooks: 5 })).players.length, 0, 'the slate list drops players with too few books');
eq((await bookGridView({ store: st, sport: 'nba', now: NOW, env: { SPORTS_BOOK_GRID: '0' } })).state, 'off', 'SPORTS_BOOK_GRID=0 turns it off');

// ---- 9. Grading against the result --------------------------------------------
const games = [{ game_id: 'g1', local_date: DATE, start_utc: START, status: 'final', home_score: 120, away_score: 112 }];
const rows = [{ game_id: 'g1', player_id: 'p1', played: true, stats: { points: 29 } }];
const AFTER = Date.parse('2026-12-12T15:00:00Z');
const acc = await updateBookAccuracy({ store: st, sport: 'nba', games, rows, model: null, prior: null, now: AFTER });
eq(acc.run.graded, 1, 'one player line graded');
eq(acc.run.games_graded, 1, 'one game graded');
ok(acc.record.graded_dates.includes(DATE), 'the day is marked graded');
const E = acc.record.rows[0];
eq([E[0], E[2], E[3], E[4], E[5], E[6], E[7]], [DATE, 'p1', 'points', 29, 25.5, 18, 25], 'date, player, stat, result, PrizePicks line, model, last 10');
eq(Object.keys(E[11]).sort(), ['betmgm', 'draftkings', 'fanduel', 'underdog'], 'each book frozen at the start');
const GE = acc.record.game_rows[0];
eq([GE[2], GE[3], GE[4]], [232, 8, 1], 'game: total, home margin, home won');
eq(GE[5].draftkings[0], 230.5, 'the game line frozen at the start is the last step before it');
const again = await updateBookAccuracy({ store: st, sport: 'nba', games, rows, model: null, prior: acc.record, now: AFTER + 3600000 });
eq([again.run.graded, again.record.rows.length], [0, 1], 'a graded day is not read again');
const AV = accuracyView(acc.record, { env: {} });
ok(AV.scoreboard.some((s) => s.source === 'consensus') && AV.scoreboard.some((s) => s.source === 'model') && AV.scoreboard.some((s) => s.source === 'last10'), 'the scoreboard grades the books, the consensus, the model and last 10');
eq(AV.scoreboard.find((s) => s.source === 'model').bias, -11, 'the model was 11 low');
ok(AV.games.scoreboard.some((s) => s.source === 'consensus' && s.total?.n === 1 && s.win?.n === 1), 'the game scoreboard grades totals and win chances');
eq(AV.recal.applied, false, 'recalibration is shown only, off by default');
eq(accuracyView(null).state, 'empty', 'nothing graded yet says so');
// A day still being played is left for later.
const early = await updateBookAccuracy({ store: st, sport: 'nba', games: [{ ...games[0], status: 'in_progress' }], rows, model: null, prior: null, now: Date.parse('2026-12-11T15:00:00Z') });
eq(early.run.graded, 0, 'a day with a game not final waits');

// A failed read of the day's file is not a day with no lines (2026-12-22): it
// stays ungraded, keeps its stored rows and is read next run.
const down = { ...st, rawGet: async () => { throw new Error('HTTP 503'); } };
const miss = await updateBookAccuracy({ store: down, sport: 'nba', games, rows, model: null, prior: { ...acc.record, graded_dates: [] }, now: AFTER });
ok(miss.run.dates_read === 0 && miss.run.dates_unreadable > 0 && !miss.record.graded_dates.length && miss.record.rows.length === 1, 'an unreadable line file leaves the day for the next run');
const back = await updateBookAccuracy({ store: st, sport: 'nba', games, rows, model: null, prior: miss.record, now: AFTER + 3600000 });
ok(back.run.graded === 1 && back.record.rows.length === 1 && back.record.graded_dates.includes(DATE), 'and it is graded once the file can be read');
// The record grades the page's consensus (2026-12-22): a book with a hold over
// 15% is graded on its own but left out of the consensus.
{
  const t = '2026-12-10T20:00Z', row = (line, a) => [[t, line, a, a, 0.5]];
  const s = { pp: [[t, 24.5]], bk: { draftkings: row(24.5, -110), fanduel: row(24.5, -110) }, xb: { novig: row(30.5, -200), prophetx: row(30.5, -200), hardrock: row(30.5, -200) }, md: [[t, 24, 24]] };
  const page = gridFromSeries({ s, sport: 'nba', stat: 'points', model: null }).consensus;
  const one = { ...st, rawGet: async (k) => (String(k).includes('line-history') ? gzipSync(JSON.stringify({ series: { [games[0].game_id + '|p1|points']: s }, game_books: {} })) : null) };
  const wide = await updateBookAccuracy({ store: one, sport: 'nba', games, rows, model: null, prior: { graded_dates: [] }, now: AFTER });
  const W = wide.record.rows.find((e) => e[0] === DATE);
  eq([W[9], W[10]], [page.landing, page.line], 'the graded consensus and line are the page’s');
  eq([W[9], W[10], Object.keys(W[11]).length], [24.5, 24.5, 5], 'three wide exchange quotes do not move it; all five books are still graded');
  // A row stored under the old rule is recounted from its stored holds.
  const stale = [...W.slice(0, 9), 30.5, 30.5, W[11]];
  const re = await updateBookAccuracy({ store: st, sport: 'nba', games, rows, model: null, prior: { ...wide.record, rows: [stale], graded_dates: wide.record.graded_dates }, now: AFTER + 3600000 });
  eq(re.record.rows[0].slice(9, 11), [24.5, 24.5], 'an earlier row is recounted on the next run');
  eq(consensusFrom({ novig: [30.5, 0.5, 0.33] }, 6), { consensus: null, line: 30.5 }, 'only wide books: no consensus, their line shown, as on the page');
  // Polymarket US's fee is added before its hold is judged, as on the page.
  const pm = { bk: {}, xb: { polymarket_us: [[t, 24.5, -124, -124, 0.5]] } }, pmRow = { polymarket_us: [24.5, 0.5, 0.1071] };
  ok(gridFromSeries({ s: pm, sport: 'nba', stat: 'points', model: null }).books[0].left_out === 'wide_hold' && countedBooks(pmRow).length === 0, 'a Polymarket US quote over 15% once its fee is added is left out of both');
  eq(countedBooks({ novig: [24.5, 0.5, 0.1071] }).length, 1, 'the same hold at a book with no added fee counts');
}

// ---- 10. Owner rule: a player suggestion needs 3+ same misses -------------------
const prow = (date, actual, model, consensus) => ({ date, game_id: 'x' + date, player_id: 'p9', stat: 'points', actual, model_mean: model, consensus, last10_avg: null, books: {} });
eq(playerSuggestions([prow('2026-12-04', 30, 18, 27)]), [], 'one bad game: no suggestion');
eq(playerSuggestions([prow('2026-12-04', 30, 18, 27), prow('2026-12-05', 29, 18, 27)]), [], 'two: still none');
const sug = playerSuggestions([prow('2026-12-04', 30, 18, 27), prow('2026-12-05', 29, 18, 27), prow('2026-12-06', 31, 19, 28)]);
ok(sug.length === 1 && sug[0].direction === 'model_low' && /Check why/.test(sug[0].suggestion), 'three same-way misses: a suggestion that says check why first');

// ---- 11. Whole-stat recalibration needs 300+ rows and a holdout win -------------
const ent = (i, model, cons, actual) => ['2026-12-' + String(1 + (i % 28)).padStart(2, '0') + 'T' + String(i).padStart(4, '0'), 'g' + i, 'p' + i, 'points', actual, null, model, null, 6, cons, cons, {}];
const few = Array.from({ length: 120 }, (_, i) => ent(i, 20, 23, 23 + ((i % 5) - 2)));
eq(recalPlan(few).points.state, 'waiting', 'under 300 rows: waiting');
const lots = Array.from({ length: 400 }, (_, i) => ent(i, 20, 23, 23 + ((i % 5) - 2)));
const RP = recalPlan(lots).points;
ok(RP.state === 'tested' && RP.model_off_by_a_lot && RP.bias.passes && RP.bias.add === 3, 'a steady 3-point lean is off by a lot and the bias fix passes the holdout');
const fine = Array.from({ length: 400 }, (_, i) => ent(i, 23, 23, 23 + ((i % 5) - 2)));
const RF = recalPlan(fine).points;
ok(!RF.model_off_by_a_lot && !RF.bias.passes && !RF.blend.passes, 'a model that is not off by a lot is left alone');
eq(BOOK_ACC.statMin, 300, 'the whole-stat floor is 300 graded lines');

// ---- 12. Weekly study ----------------------------------------------------------
const study = await bookStudy({ store: st, sport: 'nba', games, model: null, now: AFTER, days: 7 });
ok(study.files === 1 && study.series === 1 && study.books.some((b) => b.book === 'underdog' && b.kind === 'pickem'), 'the study reads the week’s line history, extra books included');
ok(study.prizepicks?.series === 1, 'and PrizePicks against the books');
ok(studyDue(null, AFTER) && !studyDue(study, AFTER + 86400000) && studyDue(study, AFTER + 7 * 86400000), 'the study runs weekly');

// ---- 13. Payout comparison ------------------------------------------------------
eq([decimalOfAmerican(-110), decimalOfAmerican(150), decimalOfAmerican(50)], [1 + 100 / 110, 2.5, null], 'American to decimal');
const V1 = venueRead({ label: 'PrizePicks power', kind: 'typed', top: 3, chanceAll: 0.3, n: 2 });
eq([V1.share_of_fair, V1.return_per_dollar, V1.breakeven_all_hit], [0.9, -0.1, 0.3333], 'share of fair, return and breakeven');
const sp = syntheticParlays([
  { side: 'over', threshold: 25.5, game_id: 'g1', books: [{ book: 'draftkings', name: 'DraftKings', line: 25.5, over_price: -110, under_price: -110 }, { book: 'fanduel', line: 26.5, over_price: -110 }] },
  { side: 'under', threshold: 8.5, game_id: 'g2', books: [{ book: 'draftkings', name: 'DraftKings', line: 8.5, over_price: 100, under_price: -120 }] },
]);
eq(sp.map((x) => x.book), ['draftkings'], 'only books posting every exact line make a synthetic parlay');
near(sp[0].decimal, (1 + 100 / 110) * (1 + 100 / 120), 1e-3, 'single prices multiplied');
ok(!sp[0].same_game_repriced, 'different games');
const sg = syntheticParlays([{ side: 'over', threshold: 1, game_id: 'g1', books: [{ book: 'dk', line: 1, over_price: 100 }] }, { side: 'over', threshold: 2, game_id: 'g1', books: [{ book: 'dk', line: 2, over_price: 100 }] }]);
ok(sg[0].same_game_repriced, 'a same-game synthetic parlay is flagged (the book reprices it)');
const CP = comparePayouts({ picks: [1, 2], chanceAll: 0.3, chanceIndep: 0.28, typed: [{ label: 'PrizePicks', operator: 'prizepicks', format: 'power', top: 3 }, { label: 'Underdog', operator: 'underdog', format: 'power', top: 3.5 }], synthetic: sg.map((s) => ({ ...s, name: 'DK' })) });
eq(CP.venues[0].label, 'DK (single prices multiplied)', 'the highest share sorts first');
eq(CP.best.label, 'Underdog', 'but the best venue skips a same-game repriced row');
{
  // Ranked on the return per $1 (2026-12-31): a flex entry's smaller payouts count.
  const F = comparePayouts({ picks: [1, 2, 3], chanceAll: 0.2, typed: [{ label: 'Power', operator: 'prizepicks', format: 'power', top: 4.5 }, { label: 'Flex', operator: 'underdog', format: 'flex', top: 3, roi: -0.02 }, { label: 'Flex, no table', operator: 'betr', format: 'flex', top: 3 }] });
  eq([F.venues.map((v) => v.label), F.best.label, F.best.return_per_dollar], [['Flex', 'Power', 'Flex, no table'], 'Flex', -0.02], 'the venue that pays back most is first and best');
  const nv = syntheticParlays([{ side: 'over', threshold: 1.5, game_id: 'g1', books: [{ book: 'novig', line: 1.5, over_price: 100 }] }]);
  ok(nv[0].decimal < 1.98 && nv[0].decimal > 1.95 && nv[0].prices[0] === 100, 'an exchange’s price counts after its fee, shown as the app shows it');
}
eq([CP.fair_top_payout, CP.if_unrelated], [3.33, 0.28], 'fair top payout and the unrelated chance');
ok(['underdog', 'polymarket'].every((o) => OPERATORS.includes(o)), 'Underdog and Polymarket are venues');
// From stored lines: the books' consensus chance at each pick's line.
const ld = async () => null;
const CE = await compareEntryPayouts({ store: st, load: ld, picks: [{ sport: 'nba', player_id: 'p1', stat: 'points', side: 'over', threshold: 25.5 }], venues: [{ label: 'PrizePicks', operator: 'prizepicks', format: 'power', payouts: { 1: 1.8 } }], now: NOW });
ok(CE.picks[0].books_chance > 0.6 && CE.picks[0].books === 4, 'the pick’s chance is the four books’ consensus at 25.5: ' + CE.picks[0].books_chance);
ok(CE.read.venues.some((v) => v.label === 'PrizePicks' && v.share_of_fair > 1), 'PrizePicks’ low line pays above fair at the books’ chance');
const CN = await compareEntryPayouts({ store: st, load: ld, picks: [{ sport: 'nba', player_id: 'nobody', stat: 'points', side: 'over', threshold: 5.5 }], venues: [], now: NOW });
ok(CN.warnings.some((w) => /^NO_LINES/.test(w)) && CN.read.chance_all_hit == null, 'no stored line: says so, no chance');

// ---- 14. Switches -----------------------------------------------------------------
ok(bookGridOn({}) && underdogOn({}) && payoutCompareOn({}) && bookStudyOn({}) && !bookRecalOn({}), 'on by default; recalibration off by default');
ok(!bookGridOn({ SPORTS_BOOK_GRID: '0' }) && !underdogOn({ SPORTS_UNDERDOG: '0' }) && !payoutCompareOn({ SPORTS_PAYOUT_COMPARE: '0' }) && !bookStudyOn({ SPORTS_BOOK_STUDY: '0' }) && bookRecalOn({ SPORTS_BOOK_RECAL: '1' }), '0 turns each off; 1 turns recalibration on');
const keys = ['SPORTS_BOOK_GRID', 'SPORTS_UNDERDOG', 'SPORTS_PAYOUT_COMPARE', 'SPORTS_BOOK_STUDY'];
ok(keys.every((k) => OWNER_SETTINGS.some((s) => s.key === k && s.scope === 'site')), 'each is an Owner Settings site switch');
const api = readFileSync(new URL('../sports/api/auth/[action].js', import.meta.url), 'utf8');
ok(keys.every((k) => new RegExp(`SITE_SWITCH_KEYS = \\[[^\\]]*"${k}"`).test(api)), 'and reaches the request (SITE_SWITCH_KEYS)');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_UNDERDOG'/.test(readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8')), 'the props scan reads SPORTS_UNDERDOG');
ok(/SITE_KEYS = \[[^\]]*'SPORTS_BOOK_STUDY'/.test(readFileSync(new URL('./sports-ingest.mjs', import.meta.url), 'utf8')), 'the data job reads SPORTS_BOOK_STUDY');
// PropLine lists Underdog NFL since 2026-12-11 (it posted none on 12-09):
// NFL asks for it in an extra-books read of its own.
ok(GRID_EXTRA_BOOKS.nfl.includes('underdog'), 'Underdog is asked for NFL (PropLine lists it since 2026-12-11)');

// ---- Sportsbook audit fixes (2026-12-13) ----------------------------------
{
  const { foldScan, seriesView } = await import('../lib/sports/line-history.mjs');
  const { bookSeenOf } = await import('../lib/sports/book-grid-view.mjs');
  const { HOLD_CAP } = await import('../lib/sports/book-grid.mjs');
  // A thin exchange quote above the hold cap is shown but not counted.
  const g = buildBookGrid({ stat: 'points', sd: { sd: 6, sd_source: 'model' }, rows: [
    { book: 'draftkings', line: 24.5, over_price: -110, under_price: -110, over_no_vig: 0.5 },
    { book: 'fanduel', line: 24.5, over_price: -112, under_price: -108, over_no_vig: 0.505 },
    { book: 'betmgm', line: 24.5, over_price: -110, under_price: -110, over_no_vig: 0.5 },
    { book: 'novig', line: 27.5, over_price: -170, under_price: -160, over_no_vig: 0.51 },
    { book: 'underdog', line: 22.5, over_price: -110, under_price: -110, over_no_vig: 0.5, not_seen: true, last_seen_utc: '2026-12-13T05:00Z' }] });
  ok(HOLD_CAP > 0.1 && HOLD_CAP < 0.2, 'the hold cap sits between ordinary and thin quotes');
  eq(g.books.find((b) => b.book === 'novig').left_out, 'wide_hold', 'a 24% hold quote is marked wide_hold');
  eq(g.books.find((b) => b.book === 'underdog').left_out, 'not_seen', 'a book missing from the newest read is marked not_seen');
  eq(g.books.find((b) => b.book === 'underdog').last_seen_utc, '2026-12-13T05:00Z', 'with when it was last in a read');
  eq(g.consensus.books, 3, 'only the three counted books make the consensus');
  eq(g.consensus.left_out, 2, 'and the two left out are counted');
  near(g.consensus.landing, 24.5, 0.05, 'the left-out rows do not move the consensus');
  eq(g.lowest_line?.book === 'underdog', false, 'a not-seen book is never the lowest line on offer');
  ok(!g.books.find((b) => b.book === 'draftkings').left_out, 'an ordinary book is counted');

  // Line history: a book line gone from a tied player while the book posted
  // elsewhere in the same read is stepped to null; a book missing from the
  // whole read is left alone and reads as not seen.
  const T1 = Date.parse('2026-12-13T15:00:00Z'), T2 = T1 + 3600000;
  const step = (line, p) => [line, -110, -110, p];
  const scanOf = (books, seenBooks, fields = { bk: true, xb: false }) => ({
    series: new Map([['g1|p1|points', { gb: [], dm: [], bk: new Map(books.map((b) => [b, { line: 24.5, over: -110, under: -110, p: 0.5, changed: null }])), xb: new Map(), pk: new Map(), pp: { line: 24.5, changed: null } }]]),
    games: new Map(), scanned: new Set(['g1']), players: new Set(['g1|p1']), booksSeen: new Set(seenBooks.map((b) => 'bk:' + b)), bookFields: fields });
  const file = { series: {}, games: {} };
  foldScan(file, scanOf(['draftkings', 'fanduel', 'betmgm'], ['draftkings', 'fanduel', 'betmgm']), { now: T1, linesOk: true });
  eq(Object.keys(file.series['g1|p1|points'].bk).sort(), ['betmgm', 'draftkings', 'fanduel'], 'three books stored');
  ok(file.book_scan_utc && file.book_seen['bk:fanduel'], 'the read clocks are written');
  // Second read: FanDuel dropped this player but posted other players; BetMGM missing from the read entirely.
  foldScan(file, scanOf(['draftkings'], ['draftkings', 'fanduel']), { now: T2, linesOk: true });
  const S = file.series['g1|p1|points'];
  eq(S.bk.fanduel[S.bk.fanduel.length - 1][1], null, 'FanDuel pulled the line: stepped to null');
  ok(S.bk.betmgm[S.bk.betmgm.length - 1][1] != null, 'BetMGM missing from the whole read is not called pulled');
  const rows = latestBookRows(S, bookSeenOf(file));
  eq(rows.map((r) => r.book).sort(), ['betmgm', 'draftkings'], 'the pulled book leaves the rows');
  ok(rows.find((r) => r.book === 'betmgm').not_seen && !rows.find((r) => r.book === 'draftkings').not_seen, 'the book missing from the newest read is not_seen');
  const grid = gridFromSeries({ s: S, sport: 'nba', stat: 'points', model: null, seen: bookSeenOf(file) });
  eq(grid.consensus.books, 1, 'only the book seen in the newest read counts');
  eq(latestBookRows(S).length, 2, 'without the clocks (older files) nothing is marked not seen');
  const sv = seriesView(S);
  ok(!JSON.stringify(sv).includes('NaN'), 'the books median skips a pulled book');
  // A player not tied this read: nothing is pulled.
  const before = JSON.stringify(file.series['g1|p1|points']);
  foldScan(file, { ...scanOf([], ['draftkings']), players: new Set(), series: new Map() }, { now: T2 + 3600000, linesOk: true });
  eq(JSON.stringify(file.series['g1|p1|points'].bk), JSON.stringify(JSON.parse(before).bk), 'a player missing from the read keeps his book lines');
  // A book that posts again reads as reposted.
  foldScan(file, scanOf(['draftkings', 'fanduel'], ['draftkings', 'fanduel']), { now: T2 + 7200000, linesOk: true });
  eq(S.bk.fanduel[S.bk.fanduel.length - 1][1], 24.5, 'a reposted line is a new step');
}

// Payout compare: a line history that cannot be read is said so (SB-6).
{
  const broken = { rawGet: async (k) => { if (/line-history/.test(k)) throw new Error('store down'); return null; } };
  const R = await compareEntryPayouts({ store: broken, load: async () => null, picks: [{ sport: 'nba', player_id: 'p1', stat: 'points', side: 'over', threshold: 25.5 }], venues: [], now: NOW });
  ok(R.warnings.some((w) => /^LINES_UNREADABLE/.test(w)), 'an unreadable line history is a warning, not a day with no lines');
}

// Polymarket US fee rate from its own markets (SB-7).
{
  const { pmUsFeeRate } = await import('../lib/sports/venue-games.mjs');
  const rec = { games: { g1: { venues: { polymarket_us: { bets: [{ ask: 0.5, fee: 0.0175 }, { ask: 0.4, fee: 0.0168 }, { ask: 0.6, fee: 0.0168 }] }, kalshi: { bets: [{ ask: 0.5, fee: 0.0175 }] } } } } };
  eq(pmUsFeeRate(rec), 0.07, 'the market fee rate is read back from the priced sides');
  eq(pmUsFeeRate({ games: {} }), null, 'no priced side, no rate');
  ok(afterFeeAmerican('polymarket_us', 100, 0.07) > afterFeeAmerican('polymarket_us', 100), 'a lower market rate costs less than the 0.11 fallback');
  eq(afterFeeAmerican('draftkings', -110, 0.07), -110, 'a sportsbook gets no fee');
  const rows = [{ book: 'polymarket_us', line: 24.5, over_price: 100, under_price: -105, over_no_vig: 0.49 }];
  const m = buildBookGrid({ stat: 'points', rows, feeRates: { polymarket_us: 0.07 } }).books[0];
  eq([m.fee_rate, m.fee_rate_from, m.over_price], [0.07, 'market', afterFeeAmerican('polymarket_us', 100, 0.07)], 'the grid uses the market rate and says so');
  const f = buildBookGrid({ stat: 'points', rows }).books[0];
  eq([f.fee_rate, f.fee_rate_from], [0.11, 'fallback'], 'and the 0.11 fallback when there is no market read');
}

// Sports feed health for Data Health (SB-4).
{
  const FH = await import('../lib/sports/feed-health.mjs');
  const t0 = Date.parse('2026-12-13T19:37:00Z');
  const src = { lines: { state: 'ok' }, injuries: { state: 'ok' }, reference: { state: 'ok', game_lines_state: 'ok', extra_books_state: 'unreadable', pickem_apps: ['sleeper'], pickem_state: 'ok', kalshi: { state: 'error' } }, propline_quota: { used: 850, limit: 1000 } };
  eq(FH.feedStates(src), { lines: 'ok', injuries: 'ok', book_prices: 'ok', game_lines: 'ok', extra_books: 'unreadable', pickem_apps: 'ok', kalshi_props: 'error' }, 'each feed state, states only');
  let rec = FH.foldFeedHealth(null, 'nba', src, t0);
  rec = FH.foldFeedHealth(rec, 'nba', { ...src, lines: { state: 'unavailable' }, propline_quota: undefined }, t0 + 3600000);
  eq(rec.sports.nba.states.lines, 'unavailable', 'the newest scan’s state');
  eq(rec.sports.nba.last_ok_utc.lines, '2026-12-13T19:37:00.000Z', 'with the last time it read ok');
  eq(rec.sports.nba.propline.used, 850, 'a scan with no count keeps the last one');
  const v = FH.feedHealthView(rec, t0 + 3600000);
  eq(v.rows.filter((r) => !r.ok).map((r) => r.feed).sort(), ['extra_books', 'kalshi_props', 'lines'], 'the problems come first');
  ok(v.propline_quota.warn && v.propline_quota.share === 0.85, 'PropLine at 850 of 1,000 warns');
  ok(!FH.feedHealthView(FH.foldFeedHealth(null, 'nba', { ...src, propline_quota: { used: 400, limit: 1000 } }, t0), t0).propline_quota.warn, '400 of 1,000 does not');
  ok(!FH.feedHealthView(rec, t0 + 86400000 + 3600000).propline_quota.today, 'yesterday’s count is not today’s');
  ok(FH.feedHealthView(rec, t0 + 30 * 3600000).rows.every((r) => r.state === 'stale' && !r.ok), 'a scan older than 20 hours reads stale');
  const mem = new Map(), store = { backend: 'mem', rawGet: async (k) => mem.get(k) ?? null, rawPut: async (k, b) => { mem.set(k, Buffer.from(b)); } };
  await FH.recordFeedHealth(store, 'nfl', src, t0);
  await FH.recordFeedHealth(store, 'nba', src, t0);
  eq(Object.keys((await FH.loadFeedHealth(store)).sports).sort(), ['nba', 'nfl'], 'one record holds every sport');
  ok(/'feed-health'/.test(readFileSync(new URL('../lib/sports/store.mjs', import.meta.url), 'utf8')) && /feed-health/.test(readFileSync(new URL('../lib/mcp/read-only-store.mjs', import.meta.url), 'utf8')), 'the record has a key and Data Health may read it');
  const scan = readFileSync(new URL('./refresh-sports-props.mjs', import.meta.url), 'utf8');
  ok(scan.indexOf('recordFeedHealth(') > 0 && scan.indexOf('recordFeedHealth(') < scan.indexOf("throw new Error('a current feed is unavailable')"), 'the scan records feed health before a failed feed can end the run');
}

// Prop sources: a parse failure is a state, not an empty ok read (SB-6).
{
  const src = readFileSync(new URL('../lib/sports/prop-sources.mjs', import.meta.url), 'utf8');
  ok(/state: 'unreadable'/.test(src) && /pickem_state: apps\.state/.test(src), 'a pick’em parse failure reads unreadable');
  ok(/extra_books_state: 'unreadable'/.test(src), 'an extra-books parse failure reads unreadable');
  ok(/\.catch\(\(\) => \(\{ state: 'error'/.test(src), 'a Kalshi read that throws reads error');
}

console.log(`sports-book-grid-smoke: ${checks} checks passed`);

// Pick'em apps: Sleeper, Dabble, ParlayPlay, DraftKings Pick6 (2026-12-11).
await import('./sports-pickem-apps-smoke.mjs');

// Kalshi / Polymarket game lines (2026-12-10).
await import('./sports-venue-games-smoke.mjs');
