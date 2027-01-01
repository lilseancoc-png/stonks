#!/usr/bin/env node
// Two rules added 2026-12-31 (run by sports-best-bets-smoke):
//  - exchange fees: Novig and ProphetX prices carry their fee in Best bets and
//    the outlier list; Pinnacle and Unibet count in the fair chance and are
//    never named as the place to bet (lib/sports/exchange-fees.mjs);
//  - late stats: a player pick waits for his stats instead of reading "did not
//    play", and an old void is graded again (lib/sports/late-stats.mjs).
import { priceAfterFee, feeWords, NOT_IN_US } from '../lib/sports/exchange-fees.mjs';
import { settledStat, storedGames, LATE_STATS_MS } from '../lib/sports/late-stats.mjs';
import { rankBookProp, rankMoneyline, rankGameLine, gradePick, gradeBestBets, gradeBoard, boardSummary, GRADE_BOARD_VERSION } from '../lib/sports/best-bets.mjs';
import { afterFeeAmerican } from '../lib/sports/book-grid.mjs';

let passed = 0;
const ok = (c, name) => { if (!c) { console.error('FAIL ' + name); process.exit(1); } passed++; };
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const dec = (a) => (a > 0 ? 1 + a / 100 : 1 + 100 / -a);

// ---- fees
ok(near(dec(priceAfterFee('novig', 100).price), 1 / (0.5 + 0.03 * 0.25), 0.006), 'Novig +100: 0.03 x P x (1 - P) on top of the 50c cost');
ok(priceAfterFee('novig', 100).fee_added && priceAfterFee('novig', 100).shown === 100, 'the price the app shows is kept');
ok(near(dec(priceAfterFee('prophetx', 100).price), 1 / (0.5 + 0.025 * 0.25), 0.006), 'ProphetX +100: 0.025 since Dec 9');
ok(priceAfterFee('fanduel', -110).price === -110 && !priceAfterFee('fanduel', -110).fee_added, 'a sportsbook has no added fee');
ok(priceAfterFee('polymarket_us', 100).price === afterFeeAmerican('polymarket_us', 100), 'player rows: Polymarket US takes its own fee as before');
ok(priceAfterFee('polymarket_us', 100, 'game').price === 100, 'game rows already store Polymarket US after the fee: never taken twice');
ok(priceAfterFee('novig', null).price == null, 'no price, no fee');
ok(feeWords({ fee_added: true, shown_price: 100 }) === ', after the fee; the app shows +100' && feeWords({}) === '', 'words');
for (const a of [-400, -180, -110, 105, 150, 400]) for (const b of ['novig', 'prophetx']) { const p = priceAfterFee(b, a).price; ok(dec(p) < dec(a) && dec(p) > dec(a) * 0.97, `${b} ${a}: the fee costs under 3% and never helps`); }
ok(NOT_IN_US.has('pinnacle') && !NOT_IN_US.has('novig'), 'the books that take no US bets');

// ---- late stats
const START = Date.parse('2026-12-20T01:15:00Z'), HR = 3600000;
const G = { game_id: 'g', sport: 'nfl', status: 'final', start_utc: new Date(START).toISOString(), home_team: 'phi', away_team: 'sea', home_score: 20, away_score: 17 };
const st = (o) => settledStat({ sport: 'nfl', game: G, row: null, stat: 'receptions', now: START + 12 * HR, ...o, stored: storedGames(o.rows || []) }).state;
const stat = { game_id: 'g', player_id: 'a', played: true, stats: { receptions: 4 } }, other = { game_id: 'g', player_id: 'b', played: true, stats: { receptions: 2 }, snaps: 40 };
const zero = { game_id: 'g', player_id: 'a', played: true, source: 'snaps', snaps: 30, stats: { receptions: 0 } };
ok(st({}) === 'wait', 'NFL, final, nothing stored: wait');
ok(st({ now: START + LATE_STATS_MS + 1 }) === 'void', '3 days with nothing stored: left out');
ok(st({ rows: [{ ...other, snaps: undefined }] }) === 'wait', 'NFL stats in, snap counts not: a missing player waits');
ok(st({ rows: [other] }) === 'void', 'snap counts in and no row for him: did not play');
ok(st({ rows: [zero], row: zero }) === 'wait', 'snap counts landed before the stats: an all-zero row is not a result');
ok(settledStat({ sport: 'nfl', game: G, row: zero, stat: 'receptions', stored: storedGames([zero, other]), now: START + 12 * HR }).value === 0, 'with the game’s stats in, a player with snaps and no stat had 0');
ok(settledStat({ sport: 'nfl', game: G, row: stat, stat: 'receptions', stored: storedGames([stat]), now: START + 12 * HR }).value === 4, 'a stat counts at once');
const blank = { ...stat, stats: { receptions: null } };
ok(st({ rows: [blank, other], row: blank }) === 'wait' && settledStat({ sport: 'nfl', game: G, row: blank, stat: 'receptions', stored: storedGames([blank, other]), now: START + LATE_STATS_MS + 1 }).value === 0, 'a blank stat waits 3 days, then is 0');
ok(st({ rows: [other], row: { ...stat, played: false } }) === 'void', 'marked as not played: left out at once');
ok(settledStat({ sport: 'nba', game: G, row: null, stat: 'points', stored: storedGames([other]), now: START + 12 * HR }).state === 'void', 'NBA: the game is stored and he is not in it: did not play');
ok(settledStat({ sport: 'nba', game: G, row: null, stat: 'points', stored: storedGames([]), now: START + 12 * HR }).state === 'wait', 'NBA: a final score with no box score yet waits');
ok(settledStat({ sport: 'soccer', game: { ...G, extra_time: true }, row: stat, stat: 'receptions', stored: storedGames([stat]), now: START }).state === 'void', 'soccer extra time is left out');

// ---- grading: waits, then grades; an old void heals from its own id
const pick = { list: 'book_prop', tier: 'best_price', game_id: 'g', player_id: 'a', stat: 'receptions', side: 'over', line: 3.5, price: 110, book: 'fanduel', fair: 0.5 };
const DATE = '2026-12-19', frozen = { days: { [DATE]: { games: { g: { at: G.start_utc, picks: [pick] } } } } };
const run = (rows, o = {}) => gradeBestBets({ frozen, games: [G], rows, sport: 'nfl', now: START + 12 * HR, ...o });
ok(run([]).added === 0, 'nothing is written while the stats are on their way');
const g1 = run([stat, other]);
ok(g1.added === 1 && g1.record.entries[0].result === 'win' && g1.record.entries[0].profit === 1.1, 'graded once they land');
const old = { entries: [{ ...g1.record.entries[0], result: 'void', profit: 0 }] };
const healed = run([stat, other], { prior: old, frozen: null });
ok(healed.regraded === 1 && healed.added === 0 && healed.record.entries[0].result === 'win' && healed.record.entries[0].profit === 1.1 && healed.record.entries[0].regraded_utc, 'an old void is graded again with no frozen copy left');
ok(run([other], { prior: old, frozen: null }).regraded === 0, 'a real "did not play" stays left out');
ok(run([stat, other], { prior: healed.record, frozen: null }).regraded === 0, 'and only once');
const ob = { entries: [{ id: `${DATE}|last|outlier_book|g|phi||home|-3.5|spread|fanduel`, date: DATE, copy: 'last', list: 'outlier_book', result: 'void' }] };
ok(run([stat, other], { prior: ob, frozen: null }).regraded === 0, 'only player picks are looked at again');
ok(gradePick(pick, { game: G, row: null }) === 'void', 'called without the stored games: as before');

// ---- the grade board: one tally a game, after its stats; player days under
// grade-board-2 still count, their moneylines are older rules
const line = { game_id: 'g', player_id: 'a', stat: 'receptions', side: 'over', line: 3.5, chance: 0.58, books: 3, rank: 1, fifth: 1, grade: 'B' };
const ml = { game_id: 'g', team: 'phi', book: 'fanduel', price: 100, fair: 0.5, edge: 0, rank: 1, fifth: 1, grade: 'C' };
const bd = (v) => ({ days: { [DATE]: { games: { g: { at: G.start_utc, v, player: [line], moneyline: [ml] } } } } });
const gr = (rows, v = GRADE_BOARD_VERSION, now = START + 12 * HR) => gradeBoard({ frozen: bd(v), byGame: new Map([['g', G]]), rowIndex: new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r])), now, sport: 'nfl', stored: storedGames(rows) });
ok(gr([other].map((r) => ({ ...r, snaps: undefined }))).waiting === 1 && gr([]).added === 0, 'the board waits for late stats');
const done = gr([stat, other]); ok(done.added === 1 && boardSummary(done.board).player.wins === 1 && boardSummary(done.board).moneyline.wins === 1, 'then tallies the game');
const prev = boardSummary(gr([stat, other], 'grade-board-2').board);
ok(prev.player.wins === 1 && !prev.moneyline?.wins, 'grade-board-2: its player lines count on, its moneylines are kept apart');
const v1 = boardSummary(gr([stat, other], 'grade-board-1').board);
ok(!v1.player?.wins && !v1.moneyline?.wins && v1.older, 'grade-board-1 is older rules for both');

// ---- Best bets: the fee changes which book is named, and Pinnacle never is
const t = '2026-12-31T22:00:00Z', now = Date.parse('2026-12-31T22:05:00Z');
// [t, total, over_nv, home_margin, home_cover_nv, home_win_nv, home_ml, away_ml, draw_ml]
const gameRow = (h, a) => [[t, 220.5, 0.5, 4.5, 0.5, 0.5, h, a, null]];
const g0 = { game_id: 'g1', home_team: 'bos', away_team: 'ny', start_utc: '2027-01-01T00:30:00Z' };
const gb = { draftkings: gameRow(-110, -110), fanduel: gameRow(-110, -110), betmgm: gameRow(-110, -110) };
const mlr = (extra) => rankMoneyline({ sport: 'nba', game: g0, gb: { ...gb, ...extra }, now });
const nv = mlr({ novig: gameRow(-112, 100) });
ok(nv.book === 'novig' && nv.fee_added && nv.shown_price === 100 && nv.price < 0 && near(nv.edge, nv.fair * dec(nv.price) - 1, 2e-4), 'moneyline: Novig +100 is priced after its fee, and the edge is at that price');
ok(/after the fee; the app shows \+100/.test(nv.why[0]), 'and the reason says what the app shows');
const close = mlr({ novig: gameRow(-112, 100), fanduel: gameRow(-122, 100) });
ok(close.book === 'fanduel', 'the same shown price at FanDuel pays more once the fee is counted');
const pin = mlr({ pinnacle: gameRow(130, 130) });
ok(pin.book !== 'pinnacle' && pin.books === 4 && pin.outcomes.every((o) => o.book !== 'pinnacle'), 'Pinnacle counts as a book and is never the place to bet');
const prop = (o) => rankBookProp({ s: { bk: Object.fromEntries(Object.entries({ draftkings: [-115, -105], fanduel: [-115, -105], betmgm: [-115, -105], ...o }).map(([b, [x, y]]) => [b, [[t, 12.5, x, y, 0.51]]])) }, now });
const pn = prop({ novig: [102, -102] });
ok(pn.book === 'novig' && pn.fee_added && pn.shown_price === 102 && pn.price < 102, 'player props: the same');
ok(prop({ unibet: [150, 150] }).book !== 'unibet', 'a book that takes no US bets is not named for a prop');

const totRow = (o, u) => [[t, 220.5, 0.5, 4.5, 0.5, 0.5, null, null, null, o, u, o, u]];
const tg = (extra) => ['total', 'spread'].map((kind) => rankGameLine({ sport: 'nba', kind, game: g0, gb: { draftkings: totRow(-110, -110), fanduel: totRow(-110, -110), betmgm: totRow(-110, -110), ...extra }, now }));
ok(tg({ novig: totRow(-112, 100) }).every((x) => x.book === 'novig' && x.shown_price === 100 && x.price < 0 && /the app shows \+100/.test(x.why.join(' '))), 'totals and spreads: the same');
ok(tg({ pinnacle: totRow(140, 140) }).every((x) => x.book !== 'pinnacle' && x.books === 4), 'and Pinnacle is not named there either');
console.log(`sports fees and late stats smoke: ${passed} checks passed`);
