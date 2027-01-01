// Grade board smoke (lib/sports/best-bets.mjs grade-board-1, 2026-12-13).
// Offline: every ranked PrizePicks line and moneyline side gets a grade and
// a rank, the scan freezes the board, the data job grades it once per game
// and sums it by grade and ranking fifth with an order check. Also checks
// that NFL sportsbook game lines are read (the NFL moneyline, spread and
// total lists were always empty before). Run by sports-best-bets-smoke.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildBestBets, foldBoard, gradeBoard, gradeBestBets, boardSummary, gradeLetter, recordSummary, bumpCell,
  freezeBestBets, updateBestBetsRecord, bestBetsView, GRADE_BOARD, GRADE_BOARD_VERSION,
} from '../lib/sports/best-bets.mjs';
import { sportsKey, readSportsJson } from '../lib/sports/store.mjs';
import { loadPropSources } from '../lib/sports/prop-sources.mjs';
import { gzipSync } from 'node:zlib';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const NOW = Date.parse('2026-12-10T20:00:00Z'); // 3 PM ET
const DATE = '2026-12-10';
const T = (h) => new Date(NOW - h * 3600000).toISOString().replace(':00.000Z', 'Z');
const games = [
  { game_id: 'g1', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'bos', away_team: 'ny', start_utc: '2026-12-11T00:30:00Z', local_date: DATE },
  { game_id: 'g2', sport: 'nba', season: 2026, status: 'scheduled', home_team: 'lal', away_team: 'gs', start_utc: '2026-12-11T03:00:00Z', local_date: DATE },
];
const players = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((id, i) => ({ player_id: id, name: 'Player ' + id, team: i < 3 ? (i % 2 ? 'ny' : 'bos') : (i % 2 ? 'gs' : 'lal') }));
// Three books at one line with a no-vig Over chance p: the lowest of them is p - 0.01.
const books = (line, p) => ({ draftkings: [[T(1), line, -110, -110, p]], fanduel: [[T(1), line, -110, -110, p - 0.01]], betmgm: [[T(1), line, -110, -110, p + 0.01]] });
const file = {
  series: {
    'g1|p1|points': { pp: [[T(5), 20.5]], bk: books(20.5, 0.64) },   // lowest 63% -> A
    'g1|p2|rebounds': { pp: [[T(5), 8.5]], bk: books(8.5, 0.595) },  // 58.5% -> B
    'g1|p3|assists': { pp: [[T(5), 6.5]], bk: books(6.5, 0.57) },    // 56% -> C
    'g2|p4|points': { pp: [[T(5), 25.5]], bk: books(25.5, 0.545) },  // 53.5% -> D
    'g2|p5|rebounds': { pp: [[T(5), 10.5]], bk: books(10.5, 0.52) }, // 51% -> F
    'g2|p6|points': { pp: [[T(5), 14.5]], bk: books(14.5, 0.36) },   // Under 63% -> A
  },
  games: { g1: [[T(1), 220.5, -4.5, 0.64]], g2: [[T(1), 230.5, 2.5, 0.42]] },
  game_books: {
    // [t, total, over_nv, home_margin, home_cover_nv, home_win_nv, home_ml, away_ml, draw_ml]
    g1: { draftkings: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -190, 160, null]], fanduel: [[T(1), 220.5, 0.5, 4.5, 0.5, 0.64, -185, 155, null]], betmgm: [[T(1), 221.5, 0.48, 4.5, 0.5, 0.64, -200, 190, null]] },
    g2: { draftkings: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 120, -140, null]], fanduel: [[T(1), 230.5, 0.5, -2.5, 0.5, 0.42, 130, -150, null]] },
  },
};

// ---- letters
ok(gradeLetter('player', 0.61) === 'A' && gradeLetter('player', 0.577) === 'B' && gradeLetter('player', 0.56) === 'C' && gradeLetter('player', 0.53) === 'D' && gradeLetter('player', 0.5) === 'F', 'player grades from the stated chance against 57.7%');
ok(gradeLetter('moneyline', 0.06) === 'A' && gradeLetter('moneyline', 0.01) === 'C' && gradeLetter('moneyline', -0.02) === 'D' && gradeLetter('moneyline', -0.1) === 'F', 'moneyline grades from the return at fair');
ok(gradeLetter('player', null) === null && gradeLetter('nope', 0.6) === null, 'no number or kind, no grade');

// ---- the board
const sum = buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players });
const b = sum.board;
ok(b && b.version === GRADE_BOARD_VERSION && b.player.length === 6 && sum.counts.board.player === 6, 'every ranked line is on the board, listed or not');
ok(b.player.map((r) => r.rank).join(',') === '1,2,3,4,5,6' && b.player.every((r) => r.fifth >= 1 && r.fifth <= 5) && b.player[0].fifth === 1 && b.player[5].fifth === 5, 'ranks 1..n and fifths 1..5 in list order');
const byPid = Object.fromEntries(b.player.map((r) => [r.player_id, r]));
ok(byPid.p1.grade === 'A' && byPid.p2.grade === 'B' && byPid.p3.grade === 'C' && byPid.p4.grade === 'D' && byPid.p5.grade === 'F', 'grades A to F');
ok(byPid.p6.side === 'under' && byPid.p6.grade === 'A', 'an Under is graded on its own chance');
ok(b.player.filter((r) => r.grade === 'A').every((r) => r.rank <= 2), 'the two lines that clear lead the ranking');
ok(sum.lists.player.length > 0 && sum.lists.player.every((p) => p.grade && p.rank && p.rank_of === 6), 'each listed line carries its grade and rank');
ok(!sum.lists.player.some((p) => p.player_id === 'p5'), 'an F line is on the board but not on the list');
ok(b.moneyline.length === 4 && b.moneyline.every((r, i) => r.rank === i + 1 && r.grade && r.fifth) && b.moneyline.every((r, i) => !i || r.edge <= b.moneyline[i - 1].edge), 'each side of each game, ranked by return at fair');
ok(sum.lists.moneyline.every((m) => m.grade === gradeLetter('moneyline', m.edge) && m.rank >= 1), 'each listed moneyline carries its grade and rank');

// ---- freeze fold
const f1 = foldBoard(null, sum, { now: NOW });
ok(f1.games === 2 && f1.rec.days[DATE].games.g1.player.length === 3 && f1.rec.days[DATE].games.g1.moneyline.length === 2, 'one copy per game: its lines and both sides');
const later = { ...sum, generated_utc: new Date(NOW + 3600000).toISOString(), board: { ...b, player: b.player.filter((r) => r.game_id === 'g2'), moneyline: b.moneyline.filter((r) => r.game_id === 'g2') } };
const f2 = foldBoard(f1.rec, later, { now: NOW + 3600000 });
ok(f2.games === 1 && f2.rec.days[DATE].games.g1.at === f1.rec.days[DATE].games.g1.at && f2.rec.days[DATE].games.g2.at === later.generated_utc, 'a started game keeps its last copy; the rest are replaced');
ok(!foldBoard({ days: { '2026-12-01': { games: {} } } }, sum, { now: NOW }).rec.days['2026-12-01'], `days past ${GRADE_BOARD.keepDays} are dropped`);

// ---- grading
const finals = games.map((g) => ({ ...g, status: 'final', ...(g.game_id === 'g1' ? { home_score: 108, away_score: 112 } : { home_score: 120, away_score: 115 }) }));
const rows = [
  { game_id: 'g1', player_id: 'p1', stats: { points: 25 } }, { game_id: 'g1', player_id: 'p2', stats: { rebounds: 9 } }, { game_id: 'g1', player_id: 'p3', stats: { assists: 3 } },
  { game_id: 'g2', player_id: 'p4', stats: { points: 20 } }, { game_id: 'g2', player_id: 'p5', stats: { rebounds: 11 } }, { game_id: 'g2', player_id: 'p6', stats: { points: 10 } },
];
const byGame = new Map(finals.map((g) => [g.game_id, g])), rowIndex = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r]));
const gb1 = gradeBoard({ frozen: f1.rec, byGame, rowIndex, now: NOW + 86400000 });
ok(gb1.added === 2 && gb1.board.graded[DATE + '|g1'] && gb1.board.graded[DATE + '|g2'], 'each final game graded once');
const cellA = gb1.board.days[DATE].player['grade:A'];
ok(cellA.n === 2 && cellA.w === 2 && cellA.l === 0 && Math.abs(cellA.cs - (byPid.p1.chance + byPid.p6.chance)) < 1e-6, 'A: two wins, stated chances summed');
ok(gb1.board.days[DATE].player['grade:C'].l === 1 && gb1.board.days[DATE].player['grade:D'].l === 1, 'C and D lost');
const mlCells = Object.entries(gb1.board.days[DATE].moneyline).filter(([k]) => k.startsWith('grade:')).map(([, c]) => c);
ok(mlCells.reduce((a, c) => a + c.n, 0) === 4 && mlCells.reduce((a, c) => a + c.w, 0) === 2 && mlCells.every((c) => c.pn === c.n), 'moneylines: four sides, two winners, each priced');
const gbAgain = gradeBoard({ frozen: f1.rec, prior: gb1.board, byGame, rowIndex, now: NOW + 86400000 });
ok(gbAgain.added === 0 && JSON.stringify(gbAgain.board.days) === JSON.stringify(gb1.board.days), 'grading twice adds nothing');
const noRows = gradeBoard({ frozen: f1.rec, byGame, rowIndex: new Map(), now: NOW + 3600000 * 6 });
ok(noRows.added === 0 && !noRows.board, 'all lines "did not play" on a fresh final: wait for the stat rows');
const lateRows = gradeBoard({ frozen: f1.rec, byGame, rowIndex: new Map(), now: NOW + 3600000 * 72 });
ok(lateRows.added === 2 && lateRows.board.days[DATE].player['grade:A'].v === 2, 'after the wait they count as voids');
ok(gradeBoard({ frozen: f1.rec, byGame: new Map(games.map((g) => [g.game_id, g])), rowIndex, now: NOW }).added === 0, 'not final = not graded');

// ---- through the record
const g = gradeBestBets({ frozen: null, games: finals, rows, now: NOW + 86400000, board: f1.rec });
ok(g.board_added === 2 && g.record.board && g.record.summary.board?.player?.by_grade?.A?.wins === 2, 'gradeBestBets grades the board and the summary reads it');
const s = g.record.summary.board;
ok(s.player.stated > 0.5 && s.player.brier > 0 && s.player.by_fifth['1'] && /PrizePicks lines: 6 graded/.test(s.player.note) && s.player.grade_order.state === 'not_enough', 'summary: stated vs won, Brier, fifths, a plain note; too few to test the order');
ok(isFinite(s.moneyline.return_per_dollar) && s.moneyline.priced === 4, 'moneyline return per $1');
ok(recordSummary({ entries: [] }).board === undefined, 'no board, no board summary');
const carry = gradeBestBets({ frozen: null, prior: g.record, games: finals, rows, now: NOW + 2 * 86400000, board: null });
ok(carry.board_added === 0 && carry.record.board?.days?.[DATE], 'a later run with no board file keeps the graded board');

// ---- order check on made-up tallies
const cell = (w, l, cs) => ({ n: w + l, w, l, p: 0, v: 0, cs, bs: 0, pr: 0, pn: 0 });
const inOrder = boardSummary({ days: { [DATE]: { v: GRADE_BOARD_VERSION, player: { 'grade:A': cell(40, 20, 37), 'grade:B': cell(35, 25, 35), 'grade:C': cell(30, 30, 33), 'fifth:1': cell(40, 20, 37), 'fifth:2': cell(30, 30, 33) } } } });
ok(inOrder.player.grade_order.state === 'in_order' && inOrder.player.rank_order.state === 'in_order' && /Grades are in order/.test(inOrder.player.note), 'better grades win more: in order');
const outOrder = boardSummary({ days: { [DATE]: { v: GRADE_BOARD_VERSION, player: { 'grade:A': cell(25, 35, 37), 'grade:B': cell(35, 25, 35), 'fifth:1': cell(25, 35, 37), 'fifth:2': cell(35, 25, 33) } } } });
ok(outOrder.player.grade_order.state === 'out_of_order' && /not in order/.test(outOrder.player.note), 'a lower grade winning more: not in order');
ok(boardSummary(null) === null && boardSummary({ days: {} }) === null, 'empty board: no summary');
// Stated chance and Brier score are averaged over the decided picks that
// carried a chance (2026-12-20 math check); a cell stored before `cn`
// counts every decided pick.
{
  const day = { v: GRADE_BOARD_VERSION };
  bumpCell(day, 'player', 'grade:A', { result: 'win', chance: 0.6 });
  bumpCell(day, 'player', 'grade:A', { result: 'loss', chance: 0.6 });
  bumpCell(day, 'player', 'grade:A', { result: 'win', chance: null });
  const one = boardSummary({ days: { [DATE]: day } }).player.by_grade.A;
  ok(one.stated === 0.6 && one.brier === 0.26 && one.wins === 2 && one.losses === 1, `a pick with no chance leaves the stated chance and Brier alone (${one.stated}, ${one.brier})`);
  const old = { 'grade:A': { n: 2, w: 1, l: 1, p: 0, v: 0, cs: 1.2, bs: 0.52, pr: 0, pn: 0 } };
  const oldRead = boardSummary({ days: { [DATE]: { v: GRADE_BOARD_VERSION, player: old } } }).player.by_grade.A;
  ok(oldRead.stated === 0.6 && oldRead.brier === 0.26, 'a cell stored before the count reads every decided pick');
  bumpCell({ player: old }, 'player', 'grade:A', { result: 'win', chance: 0.6 });
  ok(old['grade:A'].cn === 3, `an older cell picks up the count before the new pick (${old['grade:A'].cn})`);
}

// ---- 2026-12-22 (grade-board-2): fewer than 3 books grade C at best, and
// days graded under the older rules are summed apart.
ok(gradeLetter('player', 0.64, 1) === 'C' && gradeLetter('player', 0.59, 2) === 'C' && gradeLetter('player', 0.64, 3) === 'A' && gradeLetter('player', 0.53, 1) === 'D', 'a one- or two-book line grades C at best; lower grades and 3+ books unchanged');
ok(gradeLetter('moneyline', 0.06, 1) === 'A', 'moneyline grades ignore the book count');
{
  const oneBook = buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, players, file: { ...file, series: { 'g1|p1|points': { pp: [[T(5), 20.5]], bk: { draftkings: [[T(1), 20.5, -110, -110, 0.64]] } } } } });
  const r = oneBook.board.player.find((x) => x.player_id === 'p1');
  ok(r && r.books === 1 && r.grade === 'C', `a one-book 64% line is graded C on the board (${r && r.grade})`);
  ok(f1.rec.days[DATE].games.g1.v === GRADE_BOARD_VERSION, 'each frozen board copy carries its board version');
  const legacy = { days: { [DATE]: { games: { g1: { ...f1.rec.days[DATE].games.g1, v: undefined } } } } };
  const mixed = gradeBoard({ frozen: { days: { [DATE]: { games: { g1: legacy.days[DATE].games.g1, g2: f1.rec.days[DATE].games.g2 } } } }, byGame, rowIndex, now: NOW + 86400000 });
  const keys = Object.keys(mixed.board.days).sort();
  ok(keys.length === 2 && mixed.board.days[DATE].v === undefined && mixed.board.days[DATE + '|' + GRADE_BOARD_VERSION]?.v === GRADE_BOARD_VERSION, `a copy frozen before grade-board-2 and one after land in separate day aggregates (${keys.join(', ')})`);
  const ms = boardSummary(mixed.board);
  ok(ms.days === 1 && ms.older?.days === 1 && ms.older.rules[0] === 'grade-board-1' && /counted apart/.test(ms.player.note), 'the summary reads the current version only and counts the older day apart');
}

// ---- end to end on a store: the scan freezes the board, the data job grades it
{
  const objects = new Map();
  const mem = { backend: 'r2', rawGet: async (k) => objects.get(k) ?? null, rawPut: async (k, v) => { objects.set(k, Buffer.from(v)); },
    withLease: async (name, fn) => { await fn(() => {}); return {}; } };
  const put = (kind, opts, v) => objects.set(sportsKey(kind, opts), Buffer.from(JSON.stringify(v)));
  put('status', { sport: 'nba' }, { schema_version: 1, sport: 'nba', seasons: [2026], last_success_utc: T(2) });
  put('games', { sport: 'nba', season: 2026 }, { schema_version: 1, games });
  put('players', { sport: 'nba' }, { schema_version: 1, players });
  objects.set(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: DATE, ...file })));
  const load = (kind, opts) => readSportsJson(mem, sportsKey(kind, opts));
  const view = await bestBetsView({ load, store: mem, sport: 'nba', now: NOW, env: { SPORTS_AI_NOTES: '0' } });
  ok(view.state === 'ok' && !('board' in view) && view.counts.board.player === 6, 'readers get the counts and per-pick grades, not the whole board');
  const fr = await freezeBestBets({ store: mem, load, sport: 'nba', now: NOW, env: { SPORTS_AI_NOTES: '0' } });
  ok(fr.state === 'ok' && fr.board_games === 2 && fr.board_rows === 10 && !('board' in fr.summary), 'the scan freezes the board in its own file');
  const saved = JSON.parse(objects.get(sportsKey('best-bets-board', { sport: 'nba' })).toString());
  ok(saved.schema_version === 1 && saved.days[DATE].games.g2.player.length === 3, 'board file: last copy per game');
  const up = await updateBestBetsRecord({ store: mem, sport: 'nba', games: finals, rows, now: NOW + 86400000 });
  ok(up.state === 'ok' && up.board_added === 2 && up.record.board && up.record.summary.board.player.wins >= 3, 'the data job grades the frozen board');
}

// ---- wiring
ok(sportsKey('best-bets-board', { sport: 'nfl' }).endsWith('nfl/best-bets-board.json'), 'store kind');
assert.throws(() => sportsKey('best-bets-board', { sport: 'nhl' }));
ok(/bb\.added \|\| bb\.filled \|\| bb\.regraded \|\| bb\.board_added/.test(read('../lib/sports/ingest.mjs')), 'the data job writes the record when only the board changed, or only older entries were given their price');
ok(/sports-grade-board-smoke/.test(read('./sports-best-bets-smoke.mjs')), 'run with the best-bets smoke');

// ---- NFL sportsbook game lines are read (one request a scan)
{
  const at = new Date(NOW - 60000).toISOString();
  const ev = { id: 'e1', sport_key: 'football_nfl', commence_time: '2026-12-14T18:00:00Z', home_team: 'Kansas City Chiefs', away_team: 'Los Angeles Rams', bookmakers: ['draftkings', 'fanduel'].map((key) => ({ key, markets: [
    { key: 'h2h', last_update: at, outcomes: [{ name: 'Kansas City Chiefs', price: -150 }, { name: 'Los Angeles Rams', price: 130 }] },
    { key: 'spreads', last_update: at, outcomes: [{ name: 'Kansas City Chiefs', point: -3, price: -110 }, { name: 'Los Angeles Rams', point: 3, price: -110 }] },
    { key: 'totals', last_update: at, outcomes: [{ name: 'Over', point: 47.5, price: -110 }, { name: 'Under', point: 47.5, price: -110 }] }] })) };
  const calls = [];
  const src = await loadPropSources({ sport: 'nfl', now: NOW, env: { PROPLINE_API_KEY: 'fixture-secret' }, parts: ['reference', 'game_lines'], force: true, fetchImpl: async (u) => {
    const url = String(u);
    calls.push(url);
    const markets = (new URL(url).searchParams.get('markets') || '').split(',');
    return new Response(JSON.stringify(markets.includes('spreads') ? [ev] : []));
  } });
  const gl = src.reference?.game_lines?.[0];
  ok(src.reference.game_lines_state === 'ok' && gl && gl.total === 47.5 && Math.abs(gl.home_margin - 3) < 1e-9 && gl.book?.home_win > 0.55 && gl.by_book?.length === 2, 'NFL: the books’ moneyline, spread and total are read');
  const mainBooks = (c) => new URL(c).searchParams.get('bookmakers').startsWith('bovada');
  ok(calls.length === 3 && calls.filter((c) => c.includes('spreads') && mainBooks(c)).length === 1 && calls.filter((c) => c.includes('spreads') && !mainBooks(c)).length === 1,
    'one more request a scan: the books\u2019 game lines; the app lines read already carries the game markets');
  const props = read('../lib/sports/props.mjs');
  ok(/const full = live && sport !== 'nfl' &&/.test(props), 'the NFL props model keeps the schedule’s lines');
  ok(/const liveGameLines = soccerLines\(sources\.reference\?\.game_lines\);/.test(props), 'NFL live lines reach the line history (game books for the moneyline list)');
}

console.log(`sports grade board smoke: ${passed} checks passed`);
