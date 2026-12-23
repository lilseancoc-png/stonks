// Books vs our model vs the result (2026-12-09, Owner ask: "compare to our
// internal modeling afterwards. Compare to actual results after the game and
// recalibrate"; Owner rule the same day: recalibrate only when the model is
// off by a lot, never after one game, and "double check why first").
//
// The data job (lib/sports/ingest.mjs, twice a day) reads the line history
// of finished game days (lib/sports/line-history.mjs). That file is the
// freeze: every book step it holds was seen before the game, so each book's
// LAST step at or before the start is what that book expected. For every
// player-stat series it keeps one graded row:
//   the actual stat, PrizePicks' line, the model's forecast and the last-10
//   average at the last scan, each book's line and no-vig Over chance
//   (sportsbooks `bk` and the grid's extra books `xb`), the spread used and
//   the consensus landing spot (lib/sports/book-grid.mjs). Since 2026-12-22
//   a book with a hold above the grid's HOLD_CAP is kept and graded on its
//   own but left out of the consensus, as on the page (`consensusFrom`; rows
//   graded earlier are recounted from their stored holds each run).
// Stored as `<sport>/book-accuracy.json` (at most MAX_ROWS rows, KEEP_DAYS).
//
// Read (accuracyView, the MCP's sports_book_accuracy and the page):
//   - a scoreboard per source (each book, the consensus, PrizePicks' line,
//     the model, the last-10 average): miss (MAE), lean (bias), and for the
//     priced sources the Brier score and log loss of the Over call;
//   - "recalibrate?" suggestions per player-stat: the same model miss, much
//     worse than the books', in 3+ of his last 10 graded games;
//   - a recalibration plan per stat (recalPlan): a bias fix, a model /
//     consensus blend and a weighted consensus, each fitted on the older 70%
//     of rows and kept only when it beats the current numbers on the newer
//     30%, with 300+ rows, and only when the model is off by a lot.
// Nothing here changes a forecast or a pick. With Vercel SPORTS_BOOK_RECAL=1
// the grid also shows a recalibrated model number beside the raw one; the
// picks never read it.
//
// The weekly book study (bookStudy, `<sport>/book-study.json`): each book's
// hold, how far it sits from the consensus, how often it is an outlier, who
// moves a line first, and how PrizePicks' line sits against the books.
import { sportsKey, readSportsJson } from './store.mjs';
import { readLineHistory, loadLineHistory, LINE_HISTORY_START } from './line-history.mjs';
import { localDate } from './time.mjs';
import { statValue } from './schema.mjs';
import { spreadFor, landingSpot, overAtLine, median, impliedOf, wideHold, PROPLINE_FEE_BOOKS, DFS_BOOKS, bookName, OUTLIER } from './book-grid.mjs';
import { normCdf } from './normal.mjs';

export const BOOK_ACCURACY_VERSION = 'book-accuracy-1';
export const BOOK_STUDY_VERSION = 'book-study-1';
export const bookStudyOn = (env = process.env) => String(env?.SPORTS_BOOK_STUDY ?? '').trim() !== '0';
export const bookRecalOn = (env = process.env) => String(env?.SPORTS_BOOK_RECAL ?? '').trim() === '1';
export const BOOK_ACC = Object.freeze({ maxRows: 30000, keepDays: 150, datesPerRun: 14, waitDays: 3,
  // Owner rule: never from one game. A player suggestion needs this many
  // big misses in his last 10 graded games; a whole-stat plan this many rows.
  playerRepeats: 3, playerWindow: 10, statMin: 300, fitShare: 0.7,
  // "Off by a lot": the model misses 10% more than the consensus, or leans
  // 5% of the average result one way.
  worseBy: 0.10, leanShare: 0.05, gain: 0.01, bookMin: 50 });
export const GAME_FIELDS = Object.freeze(['date', 'game_id', 'total', 'home_margin', 'home_won (0.5 = draw)', 'books {book: [total, over_no_vig, home_margin, home_cover_no_vig, home_win_no_vig]}']);
export const FIELDS = Object.freeze(['date', 'game_id', 'player_id', 'stat', 'actual', 'pp_line', 'model_mean', 'last10_avg', 'sd', 'consensus', 'consensus_line', 'books {book: [line, over_no_vig, hold]}']);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const nextDay = (d) => new Date(Date.parse(d + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);

// The last step at or before `at` (ms) of a step list ([time, ...]).
export function stepAt(pts, at) {
  let out = null;
  for (const p of pts || []) { if (Date.parse(p[0]) <= at) out = p; else break; }
  return out;
}

// One series frozen at the game's start: each book's line and no-vig Over
// chance, PrizePicks' line, the model and last-10 numbers.
export function freezeSeries(s, startMs) {
  const books = {};
  for (const field of ['bk', 'xb']) for (const [book, pts] of Object.entries(s?.[field] || {})) {
    const p = stepAt(pts, startMs);
    if (p && isNum(p[1]) && isNum(p[4]) && p[4] > 0 && p[4] < 1) books[book] = [p[1], p[4], ...(impliedOf(p[2]) != null && impliedOf(p[3]) != null ? [r4(impliedOf(p[2]) + impliedOf(p[3]) - 1)] : [])];
  }
  let pp = null;
  for (const p of s?.pp || []) { if (Date.parse(p[0]) > startMs) break; pp = p[1]; }
  const md = stepAt(s?.md, startMs);
  return { books, pp_line: isNum(pp) ? pp : null, model_mean: md && isNum(md[1]) ? md[1] : null, last10_avg: md && isNum(md[2]) ? md[2] : null };
}

// The books that count toward the consensus: the page's rule (buildBookGrid)
// leaves out a hold above HOLD_CAP. The stored hold is before Polymarket US's
// fee, which the page adds to both prices first, so it is added here from the
// no-vig chance and the fallback fee rate.
export function countedBooks(books) {
  return Object.entries(books || {}).filter(([book, b]) => {
    if (!isNum(b[2])) return true;
    const rate = PROPLINE_FEE_BOOKS[book], over = b[1] * (1 + b[2]), under = (1 - b[1]) * (1 + b[2]);
    return !wideHold(r4(b[2] + (rate ? rate * (over * (1 - over) + under * (1 - under)) : 0)));
  }).map(([, b]) => b);
}
// The consensus of one frozen series: the median landing spot of the counted
// books and their median line (every book's line when none counts).
export function consensusFrom(books, sd) {
  const counted = countedBooks(books), all = Object.values(books || {});
  return { consensus: r2(median(counted.map((b) => landingSpot(b[0], b[1], sd)))), line: median((counted.length ? counted : all).map((b) => b[0])) };
}
const recounted = (e) => { const c = consensusFrom(e[11], e[8]); return c.consensus === e[9] && c.line === e[10] ? e : [...e.slice(0, 9), c.consensus, c.line, ...e.slice(11)]; };

// Grade finished game days into rows. `model`: the sport's stored model (for
// the spread); `games` / `rows`: stored games and player-game rows.
export async function updateBookAccuracy({ store, sport, games, rows, model, prior, now = Date.now() }) {
  const byGame = new Map(games.map((g) => [g.game_id, g]));
  const rowIndex = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r]));
  const today = localDate(now, 'America/New_York');
  const done = new Set(Array.isArray(prior?.graded_dates) ? prior.graded_dates : []);
  let entries = Array.isArray(prior?.rows) ? prior.rows.map(recounted) : [];
  let gameEntries = Array.isArray(prior?.game_rows) ? prior.game_rows.slice() : [], gamesGraded = 0;
  const dates = [];
  const keepFrom = new Date(now - BOOK_ACC.keepDays * 86400000).toISOString().slice(0, 10);
  const first = keepFrom > LINE_HISTORY_START ? keepFrom : LINE_HISTORY_START;
  for (let d = first; d < today && dates.length < 400; d = nextDay(d)) if (!done.has(d)) dates.push(d);
  let read = 0, graded = 0, unreadable = 0;
  for (const date of dates.slice(0, BOOK_ACC.datesPerRun)) {
    const dayGames = games.filter((g) => g.local_date === date || localDate(Date.parse(g.start_utc), 'America/New_York') === date);
    const waiting = dayGames.some((g) => !['final', 'canceled', 'postponed'].includes(g.status));
    const old = Date.parse(today + 'T12:00:00Z') - Date.parse(date + 'T12:00:00Z') > BOOK_ACC.waitDays * 86400000;
    if (waiting && !old) continue;
    // A missing file is a day with no lines; a failed read is not, so that day
    // stays ungraded and is tried again next run.
    let file = null;
    try { file = await readLineHistory(store, sportsKey('line-history', { sport, date })); } catch { unreadable++; continue; }
    read++;
    entries = entries.filter((e) => e[0] !== date);
    gameEntries = gameEntries.filter((e) => e[0] !== date);
    for (const [gameId, gb] of Object.entries(file?.game_books || {})) {
      const game = byGame.get(gameId);
      if (!game || game.status !== 'final' || !Number.isInteger(game.home_score) || !Number.isInteger(game.away_score)) continue;
      const start = Date.parse(game.start_utc), books = {};
      for (const [book, pts] of Object.entries(gb)) {
        const p = stepAt(pts, start);
        if (p) books[book] = [p[1], p[2], sport === 'mlb' ? null : p[3], sport === 'mlb' ? null : p[4], p[5]];
      }
      if (!Object.keys(books).length) continue;
      const margin = game.home_score - game.away_score;
      gameEntries.push([date, gameId, game.home_score + game.away_score, margin, margin > 0 ? 1 : margin < 0 ? 0 : 0.5, books]);
      gamesGraded++;
    }
    for (const [k, s] of Object.entries(file?.series || {})) {
      const [gameId, playerId, stat] = k.split('|');
      const game = byGame.get(gameId), row = rowIndex.get(gameId + '|' + playerId);
      if (!game || game.status !== 'final' || !row || row.played === false) continue;
      const actual = statValue(row, stat);
      if (!isNum(actual)) continue;
      const f = freezeSeries(s, Date.parse(game.start_utc));
      const lines = Object.values(f.books).map((b) => b[0]);
      if (!lines.length && f.model_mean == null) continue;
      const sd = r3(spreadFor(model, sport, stat, median(lines) ?? f.pp_line ?? f.model_mean).sd);
      const cons = consensusFrom(f.books, sd);
      entries.push([date, gameId, playerId, stat, actual, f.pp_line, f.model_mean, f.last10_avg, sd, cons.consensus, cons.line, f.books]);
      graded++;
    }
    done.add(date);
  }
  entries = entries.filter((e) => e[0] >= keepFrom).slice(-BOOK_ACC.maxRows);
  gameEntries = gameEntries.filter((e) => e[0] >= keepFrom).slice(-BOOK_ACC.maxRows);
  const record = { version: BOOK_ACCURACY_VERSION, sport, generated_utc: new Date(now).toISOString(), fields: FIELDS,
    graded_dates: [...done].filter((d) => d >= keepFrom).sort(), rows: entries, game_fields: GAME_FIELDS, game_rows: gameEntries };
  record.recal = recalPlan(entries);
  return { record, run: { dates_read: read, dates_unreadable: unreadable, graded, rows: entries.length, games_graded: gamesGraded, game_rows: gameEntries.length } };
}

const asRow = (e) => ({ date: e[0], game_id: e[1], player_id: e[2], stat: e[3], actual: e[4], pp_line: e[5], model_mean: e[6], last10_avg: e[7], sd: e[8], consensus: e[9], consensus_line: e[10], books: e[11] || {} });

// The scoreboard over graded rows.
export function scoreboard(rows) {
  const acc = new Map();
  const add = (name, pred, actual, p = null, line = null, extra = null) => {
    if (!isNum(pred)) return;
    const a = acc.get(name) || acc.set(name, { n: 0, abs: 0, err: 0, pn: 0, brier: 0, ll: 0, hold: [], ...(extra || {}) }).get(name);
    a.n++; a.abs += Math.abs(pred - actual); a.err += pred - actual;
    if (p != null && p > 0 && p < 1 && isNum(line) && actual !== line) {
      const y = actual > line ? 1 : 0, q = Math.min(0.999, Math.max(0.001, p));
      a.pn++; a.brier += (q - y) ** 2; a.ll += -(y * Math.log(q) + (1 - y) * Math.log(1 - q));
    }
  };
  for (const r of rows) {
    for (const [book, b] of Object.entries(r.books)) {
      add(book, landingSpot(b[0], b[1], r.sd), r.actual, b[1], b[0], { kind: DFS_BOOKS.has(book) ? 'pickem' : 'book' });
      if (isNum(b[2])) acc.get(book)?.hold.push(b[2]);
    }
    add('consensus', r.consensus, r.actual, isNum(r.consensus_line) ? overAtLine(r.consensus, r.consensus_line, r.sd) : null, r.consensus_line, { kind: 'consensus' });
    add('model', r.model_mean, r.actual, isNum(r.consensus_line) && r.sd > 0 && isNum(r.model_mean) ? 1 - normCdf((r.consensus_line - r.model_mean) / r.sd) : null, r.consensus_line, { kind: 'model' });
    add('prizepicks', r.pp_line, r.actual, null, null, { kind: 'pickem_line' });
    add('last10', r.last10_avg, r.actual, null, null, { kind: 'recent_form' });
  }
  return [...acc].map(([name, a]) => ({ source: name, name: name === 'consensus' ? 'Books consensus' : name === 'model' ? 'Our model' : name === 'last10' ? 'Last-10 average' : bookName(name), kind: a.kind,
    n: a.n, mae: r3(a.abs / a.n), bias: r3(a.err / a.n), ...(a.pn ? { over_calls: a.pn, brier: r4(a.brier / a.pn), log_loss: r4(a.ll / a.pn) } : {}),
    ...(a.hold.length ? { median_hold: r4(median(a.hold)) } : {}) }))
    .sort((x, y) => x.mae - y.mae);
}

// Per player-stat: the model's miss against the books' in his last graded
// games. A suggestion needs BOOK_ACC.playerRepeats big misses the same way.
// Game lines: each book's total (miss and Over call), home margin (miss and
// cover call; not MLB, whose spread is the 1.5-run line) and win chance
// (Brier), plus the books' median as 'consensus'.
export function gameScoreboard(gameRows) {
  const acc = new Map();
  const get = (name) => acc.get(name) || acc.set(name, { n: 0, tAbs: 0, tErr: 0, tn: 0, oB: 0, mn: 0, mAbs: 0, cn: 0, cB: 0, wn: 0, wB: 0 }).get(name);
  const brier = (p, y) => (Math.min(0.999, Math.max(0.001, p)) - y) ** 2;
  for (const e of gameRows || []) {
    const [, , total, margin, won, books] = e;
    const add = (name, b) => {
      const a = get(name); a.n++;
      if (isNum(b[0])) { a.tn++; a.tAbs += Math.abs(b[0] - total); a.tErr += b[0] - total; if (isNum(b[1]) && total !== b[0]) a.oB += brier(b[1], total > b[0] ? 1 : 0); }
      if (isNum(b[2])) { a.mn++; a.mAbs += Math.abs(b[2] - margin); if (isNum(b[3]) && margin !== b[2]) { a.cn++; a.cB += brier(b[3], margin > b[2] ? 1 : 0); } }
      if (isNum(b[4]) && won !== 0.5) { a.wn++; a.wB += brier(b[4], won); }
    };
    for (const [book, b] of Object.entries(books)) add(book, b);
    const list = Object.values(books), med = (i) => median(list.map((b) => b[i]).filter(isNum));
    add('consensus', [med(0), med(1), med(2), med(3), med(4)]);
  }
  return [...acc].map(([name, a]) => ({ source: name, name: name === 'consensus' ? 'Books median' : bookName(name), games: a.n,
    total: a.tn ? { n: a.tn, mae: r3(a.tAbs / a.tn), bias: r3(a.tErr / a.tn), over_brier: r4(a.oB / a.tn) } : null,
    margin: a.mn ? { n: a.mn, mae: r3(a.mAbs / a.mn), ...(a.cn ? { cover_brier: r4(a.cB / a.cn) } : {}) } : null,
    win: a.wn ? { n: a.wn, brier: r4(a.wB / a.wn) } : null }))
    .sort((x, y) => (x.total?.mae ?? 1e9) - (y.total?.mae ?? 1e9));
}
export function playerSuggestions(rows, { limit = 40 } = {}) {
  const by = new Map();
  for (const r of rows) {
    if (!isNum(r.model_mean) || !isNum(r.consensus)) continue;
    const k = r.player_id + '|' + r.stat;
    (by.get(k) || by.set(k, []).get(k)).push(r);
  }
  const out = [];
  for (const [k, list] of by) {
    const recent = list.sort((a, b) => a.date.localeCompare(b.date)).slice(-BOOK_ACC.playerWindow);
    const big = recent.filter((r) => Math.abs(r.model_mean - r.actual) - Math.abs(r.consensus - r.actual) >= Math.max(1, 0.15 * Math.max(r.consensus, 1)));
    const low = big.filter((r) => r.model_mean < r.actual).length, high = big.length - low;
    const same = Math.max(low, high);
    if (same < BOOK_ACC.playerRepeats) continue;
    const dir = low >= high ? 'model_low' : 'model_high', pick = big.filter((r) => (dir === 'model_low') === (r.model_mean < r.actual));
    const [player_id, stat] = k.split('|');
    out.push({ player_id, stat, graded: recent.length, big_misses: same, direction: dir,
      model_avg_miss: r2(mean(pick.map((r) => r.model_mean - r.actual))), consensus_avg_miss: r2(mean(pick.map((r) => r.consensus - r.actual))),
      games: pick.map((r) => ({ date: r.date, game_id: r.game_id, actual: r.actual, model: r.model_mean, consensus: r.consensus, last10_avg: r.last10_avg })).slice(-5),
      suggestion: `The model was ${dir === 'model_low' ? 'below' : 'above'} the result by much more than the books in ${same} of his last ${recent.length} graded games. Check why (role, minutes, injuries, a team change) before deciding to recalibrate.` });
  }
  return out.sort((a, b) => b.big_misses - a.big_misses || Math.abs(b.model_avg_miss) - Math.abs(a.model_avg_miss)).slice(0, limit);
}

// A recalibration plan per stat: fitted on the older 70%, tested on the
// newer 30%. A part `passes` only with 300+ rows, the model off by a lot,
// and a 1%+ smaller miss on the test rows. Proposals only.
export function recalPlan(entries) {
  const byStat = new Map();
  for (const e of entries || []) {
    const r = asRow(e);
    if (!isNum(r.model_mean) || !isNum(r.consensus)) continue;
    (byStat.get(r.stat) || byStat.set(r.stat, []).get(r.stat)).push(r);
  }
  const out = {};
  for (const [stat, list] of byStat) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const n = list.length;
    if (n < BOOK_ACC.statMin) { out[stat] = { rows: n, state: 'waiting', need: BOOK_ACC.statMin }; continue; }
    const cut = Math.floor(n * BOOK_ACC.fitShare), fit = list.slice(0, cut), test = list.slice(cut);
    const mae = (xs, f) => mean(xs.map((r) => Math.abs(f(r) - r.actual)));
    const modelFit = mae(fit, (r) => r.model_mean), consFit = mae(fit, (r) => r.consensus);
    const lean = mean(fit.map((r) => r.actual - r.model_mean)), avg = mean(fit.map((r) => r.actual));
    const offByALot = modelFit >= (1 + BOOK_ACC.worseBy) * consFit || Math.abs(lean) >= BOOK_ACC.leanShare * Math.max(avg, 1);
    const modelTest = mae(test, (r) => r.model_mean), consTest = mae(test, (r) => r.consensus);
    const better = (x, base) => x <= (1 - BOOK_ACC.gain) * base;
    // 1. Bias: add the fitted lean.
    const add = Math.round(lean * 10) / 10, biasTest = mae(test, (r) => r.model_mean + add);
    // 2. Blend: model weight on a 0.1 grid, fitted.
    let w = 1, wBest = Infinity;
    for (let k = 0; k <= 10; k++) { const ww = k / 10, m = mae(fit, (r) => ww * r.model_mean + (1 - ww) * r.consensus); if (m < wBest - 1e-12) { wBest = m; w = ww; } }
    const blendTest = mae(test, (r) => w * r.model_mean + (1 - w) * r.consensus);
    // 3. Weighted consensus: each book weighted 1 / MAE^2 on the fit rows.
    const bookAbs = new Map();
    for (const r of fit) for (const [book, b] of Object.entries(r.books)) {
      const l = landingSpot(b[0], b[1], r.sd);
      if (!isNum(l)) continue;
      const a = bookAbs.get(book) || bookAbs.set(book, { n: 0, abs: 0 }).get(book);
      a.n++; a.abs += Math.abs(l - r.actual);
    }
    const weights = Object.fromEntries([...bookAbs].filter(([, a]) => a.n >= BOOK_ACC.bookMin && a.abs > 0).map(([b, a]) => [b, 1 / (a.abs / a.n) ** 2]));
    const wsum = Object.values(weights).reduce((a, b) => a + b, 0);
    const norm = wsum ? Object.fromEntries(Object.entries(weights).map(([b, x]) => [b, r4(x / wsum)])) : {};
    const weighted = (r) => {
      let s = 0, t = 0;
      for (const [book, b] of Object.entries(r.books)) { const l = landingSpot(b[0], b[1], r.sd); if (norm[book] && isNum(l)) { s += norm[book] * l; t += norm[book]; } }
      return t ? s / t : r.consensus;
    };
    const weightedTest = Object.keys(norm).length >= 2 ? mae(test, weighted) : null;
    out[stat] = { rows: n, fit_rows: fit.length, test_rows: test.length, state: 'tested',
      model_off_by_a_lot: offByALot, fit: { model_mae: r3(modelFit), consensus_mae: r3(consFit), model_lean: r3(lean) },
      test: { model_mae: r3(modelTest), consensus_mae: r3(consTest) },
      bias: { add, test_mae: r3(biasTest), passes: offByALot && Math.abs(add) >= 0.1 && better(biasTest, modelTest) },
      blend: { model_weight: w, test_mae: r3(blendTest), passes: offByALot && w < 1 && better(blendTest, modelTest) },
      weighted_consensus: weightedTest == null ? { passes: false, reason: 'needs 2+ books with ' + BOOK_ACC.bookMin + '+ graded lines' } : { weights: norm, test_mae: r3(weightedTest), passes: better(weightedTest, consTest) } };
  }
  return out;
}

// The page's and the MCP's read.
export function accuracyView(record, { stat = null, player_id = null, book = null, since = null, limit = 30, env = process.env } = {}) {
  if (!record) return { state: 'empty', note: 'Nothing graded yet: the data job grades each finished game day from the line history (since ' + LINE_HISTORY_START + ').' };
  let rows = (record.rows || []).map(asRow);
  if (stat) rows = rows.filter((r) => r.stat === stat);
  if (player_id) rows = rows.filter((r) => r.player_id === player_id);
  if (since) rows = rows.filter((r) => r.date >= since);
  if (book) rows = rows.filter((r) => r.books[book]);
  const board = scoreboard(rows);
  const byStat = {};
  for (const r of rows) (byStat[r.stat] || (byStat[r.stat] = [])).push(r);
  const stats = Object.fromEntries(Object.entries(byStat).map(([s, list]) => [s, { rows: list.length, best: scoreboard(list).slice(0, 4).map((x) => ({ source: x.source, mae: x.mae, bias: x.bias, n: x.n })) }]));
  const outliers = [];
  for (const r of rows.slice(-2000)) {
    const counted = countedBooks(r.books).length;
    for (const [b, x] of Object.entries(r.books)) {
      const l = landingSpot(x[0], x[1], r.sd);
      if (isNum(l) && isNum(r.consensus) && counted >= OUTLIER.minBooks && Math.abs(l - r.consensus) >= Math.max(OUTLIER.units, OUTLIER.share * r.consensus)) {
        outliers.push({ book: b, closer: Math.abs(l - r.actual) < Math.abs(r.consensus - r.actual) });
      }
    }
  }
  const outlierRead = {};
  for (const o of outliers) { const a = outlierRead[o.book] || (outlierRead[o.book] = { outliers: 0, closer_than_consensus: 0 }); a.outliers++; if (o.closer) a.closer_than_consensus++; }
  return { state: 'ok', version: record.version, updated_utc: record.generated_utc, rows: rows.length, graded_dates: (record.graded_dates || []).length,
    first_date: rows[0]?.date || null, last_date: rows[rows.length - 1]?.date || null,
    scoreboard: board, by_stat: stats, outliers: outlierRead,
    games: { rows: (record.game_rows || []).filter((e) => !since || e[0] >= since).length, scoreboard: gameScoreboard((record.game_rows || []).filter((e) => !since || e[0] >= since)) },
    suggestions: playerSuggestions(rows, { limit }),
    recal: { applied: bookRecalOn(env), plan: record.recal || {} },
    newest: rows.slice(-limit).reverse().map((r) => ({ ...r, books: Object.fromEntries(Object.entries(r.books).map(([b, x]) => [b, { line: x[0], over_no_vig: x[1], landing: landingSpot(x[0], x[1], r.sd) }])) })),
    how: 'Each source’s number is graded against the result: books by their landing spot (line + spread x z(no-vig Over chance)), PrizePicks by its line, the model by its forecast, last-10 by the average. mae = average miss; bias = average (number - result), below 0 = too low. brier / log_loss: the Over call at the source’s own line (lower is better).' };
}

// ---- Weekly book study -------------------------------------------------------
// From the line history of recent finished days: per book its hold, distance
// from the consensus at the start, outlier share and how often it moved a
// line first; PrizePicks against the books.
export async function bookStudy({ store, sport, games, model, now = Date.now(), days = 28 }) {
  const today = localDate(now, 'America/New_York');
  const dates = [];
  for (let i = 1; i <= days; i++) { const d = new Date(Date.parse(today + 'T12:00:00Z') - i * 86400000).toISOString().slice(0, 10); if (d >= LINE_HISTORY_START) dates.push(d); }
  const byGame = new Map(games.map((g) => [g.game_id, g]));
  const per = new Map(), pp = { series: 0, gaps: [], off1: 0, gob: [], dem: [] };
  const book = (b) => per.get(b) || per.set(b, { series: 0, hold: [], dist: [], outliers: 0, moved: 0, first: 0 }).get(b);
  let files = 0, series = 0;
  for (const date of dates) {
    const file = await loadLineHistory(store, sport, date).catch(() => null);
    if (!file) continue;
    files++;
    for (const [k, s] of Object.entries(file.series || {})) {
      const [gameId, , stat] = k.split('|'), game = byGame.get(gameId);
      if (!game) continue;
      const start = Date.parse(game.start_utc), f = freezeSeries(s, start);
      const entries = Object.entries(f.books);
      if (!entries.length) continue;
      series++;
      const { sd } = spreadFor(model, sport, stat, median(entries.map(([, b]) => b[0])));
      const lands = entries.map(([b, x]) => [b, landingSpot(x[0], x[1], sd)]).filter(([, l]) => isNum(l));
      const cons = consensusFrom(f.books, sd).consensus, counted = countedBooks(f.books).length;
      for (const [b, x] of entries) {
        const a = book(b); a.series++;
        if (isNum(x[2])) a.hold.push(x[2]);
      }
      if (cons != null) for (const [b, l] of lands) {
        const a = book(b), d = l - cons; a.dist.push(Math.abs(d));
        if (counted >= OUTLIER.minBooks && Math.abs(d) >= Math.max(OUTLIER.units, OUTLIER.share * cons)) a.outliers++;
      }
      // Who moved first: the earliest line change among books that moved.
      const moves = [];
      for (const field of ['bk', 'xb']) for (const [b, pts] of Object.entries(s[field] || {})) {
        // A prediction-market ladder row sits at PrizePicks' line (venue-props.mjs), so its "moves" are PrizePicks'.
        if (field === 'xb' && (b === 'kalshi' || b === 'polymarket_intl')) continue;
        const pre = (pts || []).filter((p) => Date.parse(p[0]) <= start && isNum(p[1])); // a pull is not a move
        const i = pre.findIndex((p, j) => j > 0 && p[1] !== pre[j - 1][1]);
        if (i > 0) moves.push([b, pre[i][0]]);
      }
      if (moves.length >= 2) {
        moves.sort((a, b) => a[1].localeCompare(b[1]));
        for (const [b] of moves) book(b).moved++;
        book(moves[0][0]).first++;
      }
      if (isNum(f.pp_line) && isNum(cons)) {
        pp.series++; pp.gaps.push(f.pp_line - cons); if (Math.abs(f.pp_line - cons) >= 1) pp.off1++;
        const gb = (s.gb || []).filter((p) => Date.parse(p[0]) <= start).pop()?.[1] || [], dm = (s.dm || []).filter((p) => Date.parse(p[0]) <= start).pop()?.[1] || [];
        for (const v of gb) pp.gob.push(f.pp_line - v);
        for (const v of dm) pp.dem.push(v - f.pp_line);
      }
    }
  }
  const books = [...per].map(([b, a]) => ({ book: b, name: bookName(b), kind: DFS_BOOKS.has(b) ? 'pickem' : 'book', series: a.series,
    median_hold: r4(median(a.hold)), avg_distance_from_consensus: r3(mean(a.dist)), outlier_share: a.dist.length ? r3(a.outliers / a.dist.length) : null,
    moved_lines: a.moved, moved_first: a.first, moved_first_share: a.moved ? r3(a.first / a.moved) : null }))
    .sort((x, y) => y.series - x.series);
  return { version: BOOK_STUDY_VERSION, sport, generated_utc: new Date(now).toISOString(), window_days: days, files, series,
    books,
    prizepicks: pp.series ? { series: pp.series, median_gap_to_consensus: r2(median(pp.gaps)), avg_gap: r2(mean(pp.gaps)), off_by_1_or_more: r3(pp.off1 / pp.series),
      goblin_median_below_line: r2(median(pp.gob)), demon_median_above_line: r2(median(pp.dem)) } : null,
    note: 'Hold = the book’s margin on its main line (both sides’ implied chances minus 1). Distance and outliers compare each book’s landing spot at the start with the median of the books (one with a hold over 15% is left out of that median). Moved first: among books whose line moved before the start, who moved first. This study is player lines only; game lines are graded per book in book accuracy.' };
}

export const studyDue = (prior, now) => !prior?.generated_utc || now - Date.parse(prior.generated_utc) >= 6 * 86400000;
export const loadBookAccuracy = (store, sport) => readSportsJson(store, sportsKey('book-accuracy', { sport })).catch(() => null);
export const loadBookStudy = (store, sport) => readSportsJson(store, sportsKey('book-study', { sport })).catch(() => null);
