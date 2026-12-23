// Best bets closing-line smoke (lib/sports/best-bets.mjs bb-clv-1, 2026-12-22).
// Offline: the data job reads each frozen pick twice from the stored line
// history (when its copy was frozen, and at the start) and keeps how far the
// books moved toward it, the closing line in its favor and the return at the
// closing chance; the record and the grade board sum them. No new request.
// Run by sports-best-bets-smoke.
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { closingRead, clvRead, closingDates, closingSummary, gradeBestBets, gradeBoard, boardSummary, bumpCell, updateBestBetsRecord, recordSummary, CLV } from '../lib/sports/best-bets.mjs';
import { sportsKey } from '../lib/sports/store.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const DATE = '2026-12-20';
const START = Date.parse('2026-12-21T00:30:00Z');
const T = (h) => new Date(START - h * 3600000).toISOString().replace(':00.000Z', 'Z');
const FROZEN_AT = new Date(START - 6 * 3600000).toISOString();
const game = { game_id: 'g1', sport: 'nba', season: 2026, status: 'final', home_team: 'bos', away_team: 'ny', home_score: 112, away_score: 104, start_utc: '2026-12-21T00:30:00Z', local_date: DATE };
const quiet = { game_id: 'g2', sport: 'nba', season: 2026, status: 'final', home_team: 'lal', away_team: 'gs', home_score: 99, away_score: 101, start_utc: '2026-12-21T03:00:00Z', local_date: DATE };
// Three books: at 7h before the start the line is 24.5 at an even chance;
// 2h before, every book moves to 25.5 (Over still about even there).
const step = (h, line, p) => [T(h), line, -110, -110, p];
const file = {
  series: {
    'g1|p1|points': { pp: [[T(8), 24.5], [T(1), 25.5]], bk: { draftkings: [step(7, 24.5, 0.55), step(2, 25.5, 0.52)], fanduel: [step(7, 24.5, 0.54), step(2, 25.5, 0.51)], betmgm: [step(7, 24.5, 0.56), step(2, 25.5, 0.53)] } },
    'g1|p2|rebounds': { pp: [[T(8), 9.5]], bk: { draftkings: [step(7, 9.5, 0.6), step(1, 9.5, 0.5)], fanduel: [step(7, 9.5, 0.6), step(1, 9.5, 0.5)] } },
    // g2: nothing changes after 7 hours before its start (a stale close).
    'g2|p3|assists': { pp: [[new Date(Date.parse(quiet.start_utc) - 9 * 3600000).toISOString(), 6.5]], bk: { draftkings: [[new Date(Date.parse(quiet.start_utc) - 7 * 3600000).toISOString(), 6.5, -110, -110, 0.6]] } },
  },
  games: { g1: [[T(7), 220.5, 4.5, 0.64]] },
  game_books: {
    // [time, total, over_no_vig, home_margin, home_cover_no_vig, home_win_no_vig, home_ml, away_ml, draw_ml, over, under, spread_home, spread_away]
    g1: {
      draftkings: [[T(7), 220.5, 0.5, 4.5, 0.5, 0.64, -180, 150, null, -110, -110, -110, -110], [T(2), 223.5, 0.5, 6.5, 0.5, 0.7, -240, 195, null, -110, -110, -110, -110]],
      fanduel: [[T(7), 220.5, 0.5, 4.5, 0.5, 0.64, -175, 145, null, -110, -110, -110, -110], [T(2), 223.5, 0.5, 6.5, 0.5, 0.7, -235, 190, null, -110, -110, -110, -110]],
      betmgm: [[T(7), 220.5, 0.5, 4.5, 0.5, 0.64, -170, 140, null, -110, -110, -110, -110], [T(2), 223.5, 0.5, 6.5, 0.5, 0.7, -230, 185, null, -110, -110, -110, -110]],
    },
  },
};

// ---- one read per kind of pick
const pp = closingRead({ list: 'player', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(pp && pp.then > 0.5 && pp.then < 0.6 && pp.close > pp.then && pp.pts === 1 && pp.n === 3, `PrizePicks Over 24.5: the books moved up a point, so our line's chance rose (${pp && pp.then} -> ${pp && pp.close}, ${pp && pp.pts} points)`);
ok(pp.age === 60 && !('ret' in pp), `the close was last seen an hour before the start (${pp.age} min); a pick'em line has no price (${pp.ret})`);
const k = clvRead(pp);
ok(k.read === 'beat' && k.move > 0 && !k.stale, 'it reads as beating the close');
const under = closingRead({ list: 'player', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'under', line: 24.5 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(clvRead(under).read === 'worse' && under.pts === -1 && Math.abs(under.close + pp.close - 1) < 1e-3, 'the Under on the same line moved against: -1 point, the other side of the chance');
const price = closingRead({ list: 'player', game_id: 'g1', player_id: 'p2', stat: 'rebounds', side: 'over', line: 9.5 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(price.pts === 0 && price.then === 0.6 && price.close === 0.5 && clvRead(price).read === 'worse', 'a price move with no line move still reads (60% -> 50%, 0 points)');
const bookProp = closingRead({ list: 'book_prop', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5, book: 'draftkings', price: 120 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(bookProp.n === 2 && bookProp.pts === 1 && Math.abs(bookProp.ret - (bookProp.close * 2.2 - 1)) < 1e-3, `a book prop leaves its own book out (${bookProp.n} books) and carries the return at the close at its own price (${bookProp.ret})`);
const goblin = closingRead({ list: 'goblin', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 22.5 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(goblin && !('pts' in goblin) && goblin.close > goblin.then, 'a Goblin line reads the books\u2019 chance at its own line, with no line points');
const ml = closingRead({ list: 'moneyline', game_id: 'g1', team: 'bos', book: 'draftkings', price: -180 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(ml && ml.n === 2 && ml.close > ml.then && ml.ret > 0 && !('pts' in ml), `BOS to win at -180: the others' no-vig chance rose (${ml.then} -> ${ml.close}), worth ${ml.ret} per $1 at the close`);
const away = closingRead({ list: 'moneyline', game_id: 'g1', team: 'ny', book: 'fanduel', price: 145 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(clvRead(away).read === 'worse' && away.ret < 0, 'the other side of the same moneyline moved against');
const total = closingRead({ list: 'total', game_id: 'g1', side: 'over', line: 220.5, book: 'draftkings', price: -110 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(total.pts === 3 && total.close > total.then && Math.abs(total.then - 0.5) < 0.02, `Over 220.5 with the total moving to 223.5: +3 points, chance ${total.then} -> ${total.close}`);
const spread = closingRead({ list: 'spread', game_id: 'g1', team: 'bos', line: -4.5, book: 'betmgm', price: -110 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(spread.pts === 2 && clvRead(spread).read === 'beat', 'BOS -4.5 with the books moving to BOS -6.5: +2 points, beat');
const awaySpread = closingRead({ list: 'spread', game_id: 'g1', team: 'ny', line: 4.5, book: 'betmgm', price: -110 }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(awaySpread.pts === -2 && clvRead(awaySpread).read === 'worse', 'NY +4.5 the same day: -2 points, worse');
const assumed = closingRead({ list: 'total', game_id: 'g1', side: 'over', line: 220.5, book: 'draftkings', price: -110, price_assumed: true }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(!('ret' in assumed), 'an assumed -110 price gets no return at the close');
const outlier = closingRead({ list: 'outlier_book', kind: 'player', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5, book: 'prizepicks', price_kind: 'pickem' }, { file, game, sport: 'nba', at: FROZEN_AT });
ok(outlier.pts === 1 && outlier.n === 3 && !('ret' in outlier), 'an outlier PrizePicks bet reads PrizePicks\u2019 line and every sportsbook');
const stale = closingRead({ list: 'player', game_id: 'g2', player_id: 'p3', stat: 'assists', side: 'over', line: 6.5 }, { file, game: quiet, sport: 'nba', at: new Date(Date.parse(quiet.start_utc) - 8 * 3600000).toISOString() });
ok(stale && stale.age === 420 && clvRead(stale).stale && clvRead(stale).read === 'even', `a close last changed 7 hours before the start is stale (${stale.age} min) and kept`);
ok(closingRead({ list: 'player', game_id: 'g1', player_id: 'p9', stat: 'points', side: 'over', line: 10.5 }, { file, game, sport: 'nba', at: FROZEN_AT }) === null, 'no series, no read');
const late = closingRead({ list: 'player', game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5 }, { file, game, sport: 'nba', at: new Date(START + 600000).toISOString() });
ok(late && !('then' in late) && clvRead(late).read === 'beat', 'a copy stamped after the start has no "then" read; the line points decide');

// ---- grading: entries carry clv, the record sums it
const picks = [
  { list: 'player', tier: 'clears', game_id: 'g1', start_utc: game.start_utc, player_id: 'p1', stat: 'points', side: 'over', line: 24.5, chance: 0.54 },
  { list: 'moneyline', tier: 'best_price', game_id: 'g1', start_utc: game.start_utc, team: 'bos', book: 'draftkings', price: -180, chance: 0.63, fair: 0.63 },
];
const frozen = { days: { [DATE]: { first: { at: FROZEN_AT, picks }, games: { g1: { at: new Date(START - 1800000).toISOString(), picks } } } } };
const rows = [{ game_id: 'g1', player_id: 'p1', stats: { points: 27 } }];
const closing = new Map([[DATE, file]]);
const g = gradeBestBets({ frozen, games: [game], rows, now: START + 86400000, closing, sport: 'nba' });
const e1 = g.record.entries.find((e) => e.copy === 'first' && e.list === 'player');
const e2 = g.record.entries.find((e) => e.copy === 'last' && e.list === 'player');
ok(e1.clv && e1.clv.then < e1.clv.close && e2.clv && e2.clv.then > e1.clv.then, 'the first copy is read from its own freeze time, the last copy from its own');
const C = g.record.summary.closing;
ok(C.version === CLV.version && C.by_list.player.n === 1 && C.by_list.player.even === 1 && C.first_copy.player.beat === 1 && C.by_list.moneyline.return_at_close > 0, 'record.summary.closing: the last copy (frozen after the move) reads even, the first copy beat; the return at the close is kept');
ok(C.first_copy.player.win_rate_when_beat === 1 && C.first_copy.player.decided_when_beat === 1 && /of 1 PrizePicks line read at the start/.test(C.note), 'win rate when the pick beat the close, and a plain note');
const none = gradeBestBets({ frozen, games: [game], rows, now: START + 86400000 });
ok(none.record.entries.every((e) => !e.clv) && /no PrizePicks line has a closing read yet/.test(none.record.summary.closing.note), 'without line history: graded as before, no clv');
ok(recordSummary({ entries: [{ id: 'x', date: DATE, copy: 'last', list: 'player', result: 'win' }] }).closing.by_list.player === undefined, 'an older record with no reads sums to nothing');

// ---- closingDates: only days with ungraded picks of final games
ok(closingDates({ frozen, board: null, prior: null, games: [game] }).join() === DATE, 'a day with ungraded picks of a final game needs its file');
ok(closingDates({ frozen, board: null, prior: g.record, games: [game] }).length === 0, 'a graded day needs nothing');
ok(closingDates({ frozen, board: null, prior: null, games: [{ ...game, status: 'scheduled' }] }).length === 0, 'a game not final needs nothing yet');

// ---- the grade board: flat closing fields per grade and fifth
const board = { days: { [DATE]: { games: { g1: { at: FROZEN_AT, v: 'grade-board-2',
  player: [{ game_id: 'g1', player_id: 'p1', stat: 'points', side: 'over', line: 24.5, chance: 0.54, books: 3, rank: 1, fifth: 1, grade: 'C' }],
  moneyline: [{ game_id: 'g1', team: 'bos', book: 'draftkings', price: -180, fair: 0.63, edge: -0.02, rank: 1, fifth: 1, grade: 'D' }] } } } } };
const byGame = new Map([['g1', game]]), rowIndex = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r]));
const gb = gradeBoard({ frozen: board, byGame, rowIndex, now: START + 86400000, closing, sport: 'nba' });
const cell = gb.board.days[DATE].player['grade:C'];
ok(cell.kn === 1 && cell.kb === 1 && cell.km > 0, 'a board cell counts the closing read');
const bs = boardSummary(gb.board);
ok(bs.player.by_grade.C.closing_n === 1 && bs.player.by_grade.C.closing_beat_rate === 1 && bs.moneyline.by_fifth['1'].return_at_close > 0 && bs.player.closing_n === 1, 'the board summary shows closing reads flat per grade, fifth and total');
const oldDay = { player: { 'grade:A': { n: 3, w: 2, l: 1, p: 0, v: 0, cs: 1.8, bs: 0.6, pr: 0, pn: 0 } } };
bumpCell(oldDay, 'player', 'grade:A', { result: 'win', chance: 0.6, clv: pp });
ok(oldDay.player['grade:A'].kn === 1 && Number.isFinite(oldDay.player['grade:A'].km) && oldDay.player['grade:A'].cn === 4, 'a cell stored before the closing fields takes them without a NaN');

// ---- end to end on a store: the data job reads only the line history it needs
{
  const objects = new Map(), reads = [];
  const mem = { backend: 'r2', rawGet: async (key) => { reads.push(key); return objects.get(key) ?? null; }, rawPut: async (key, v) => { objects.set(key, Buffer.from(v)); } };
  objects.set(sportsKey('best-bets', { sport: 'nba' }), Buffer.from(JSON.stringify({ schema_version: 1, ...frozen })));
  objects.set(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: DATE, ...file })));
  const up = await updateBestBetsRecord({ store: mem, sport: 'nba', games: [game], rows, now: START + 86400000 });
  ok(up.state === 'ok' && up.closing_files === 1 && up.record.entries.filter((e) => e.clv).length === 4, `the data job reads the day's line history once and stamps every graded entry (${up.closing_files} file)`);
  ok(reads.filter((r) => r.includes('line-history')).length === 1, 'one line-history read');
  objects.set(sportsKey('best-bets-record', { sport: 'nba' }), Buffer.from(JSON.stringify(up.record)));
  reads.length = 0;
  const again = await updateBestBetsRecord({ store: mem, sport: 'nba', games: [game], rows, now: START + 90000000 });
  ok(again.added === 0 && again.closing_files === 0 && !reads.some((r) => r.includes('line-history')), 'nothing new to grade: no line-history read');
}

console.log(`sports best bets closing-line smoke: ${passed} checks passed`);
