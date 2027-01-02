// Outlier-book bets smoke (lib/sports/outlier-book.mjs, 2026-12-11). Offline:
// made-up line history series and a made-up team forecast; checks the rule
// (one book far from the other books' consensus, our model on the consensus
// side, the bet toward the consensus at that book), every consensus measure,
// the board tag, the best-bets list, the grading and the wiring.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  outlierPlayerBets, outlierGameBets, consensusOf, consensusOverAt, outlierTag, outlierLabel, outlierWhy, attachOutlierBooks, outlierBookOn,
  tierOf, gameSd, gameSdOf, marginWords, OUTLIER_BET, OUTLIER_BOOK_VERSION, GAME_SD,
} from '../lib/sports/outlier-book.mjs';
import { buildBestBets, compactPick, gradeBestBets, gradePick, recordSummary, bestBetsText } from '../lib/sports/best-bets.mjs';
import { overAtLine, landingSpot } from '../lib/sports/book-grid.mjs';
import { sportsKey } from '../lib/sports/store.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;

const NOW = Date.parse('2026-12-11T20:00:00Z'); // 3 PM ET
const DATE = '2026-12-11';
const T = (h) => new Date(NOW - h * 3600000).toISOString().replace(':00.000Z', 'Z');

// ---- the Owner's example: 7 books land near 25 points, one has him at 20.5,
// our model says 24, so the Over 20.5 at that book.
const seven = (line, p, t = T(1)) => Object.fromEntries(['draftkings', 'fanduel', 'betmgm', 'unibet', 'pinnacle', 'betrivers', 'fanatics'].map((b, i) => [b, [[t, line, -120, 100, p + (i % 3 - 1) * 0.01]]]));
const curry = { pp: [[T(3), 24.5]], bk: { ...seven(24.5, 0.55), bovada: [[T(1), 20.5, -110, -110, 0.5]] }, md: [[T(1), 24, 25.2]] };
const o1 = outlierPlayerBets({ sport: 'nba', s: curry, stat: 'points', model: null, now: NOW });
const b1 = o1.bets[0];
ok(o1.bets.length === 1 && b1.book === 'bovada' && b1.side === 'over' && b1.line === 20.5, 'the off book: Over 20.5 at that book');
ok(b1.price === -110 && b1.chance > 0.7 && b1.edge > 0.3 && b1.need === 0.5238, 'priced at its own -110 with the consensus chance at 20.5');
ok(b1.others === 7 && !b1.others_books.includes('bovada') && b1.consensus > 24.5 && b1.consensus < 26, 'leave-one-out: 7 other books, consensus near 25');
ok(b1.chance_source === 'curve' && b1.sd > 0 && b1.sd_source === 'line_scale', 'chance from the consensus curve with its sd and source');
ok(near(b1.chance, overAtLine(b1.consensus, 20.5, b1.sd * OUTLIER_BET.curveWiden), 0.002) && consensusOverAt(25, 20.5, 5) === overAtLine(25, 20.5, 5), 'one helper for the chance at the book’s line');
ok(b1.curve_widen === 1.25 && b1.chance < overAtLine(b1.consensus, 20.5, b1.sd) && b1.chance_tested === false, 'a curve chance uses 1.25x the width and is marked untested');
ok(b1.model.mean === 24 && b1.model.agrees && b1.tier === undefined && tierOf(b1) === 'better_than_fair', 'model on the consensus side; fresh priced bet = better than fair');
ok(!o1.bets.some((b) => b.book === 'prizepicks'), 'PrizePicks at 24.5 is not far from the consensus: no bet');
const m = b1.consensus_measures;
ok(m.used === 'median' && m.leave_one_out && m.median === b1.consensus && near(m.mean, b1.consensus_mean, 0.001) && m.mean > 24 && m.weighted.landing === null && /300\+ graded lines/.test(m.weighted.reason), 'every measure shown: median used, the mean, no weights yet');
ok(m.same_line === null, 'no other book posts 20.5');
ok(o1.diag.checked === 7 && o1.diag.outliers === 1, 'diag counts: Pinnacle and Unibet count in the consensus but are never the book of a bet');
// Our model on the other side: no bet.
const against = outlierPlayerBets({ sport: 'nba', s: { ...curry, md: [[T(1), 19, 19.5]] }, stat: 'points', model: null, now: NOW });
ok(!against.bets.length && against.diag.model_against === 1, 'model below the off line: no bet');
const noModel = outlierPlayerBets({ sport: 'nba', s: { ...curry, md: undefined }, stat: 'points', model: null, now: NOW });
ok(!noModel.bets.length && noModel.diag.no_model === 1, 'no model forecast: no bet');
// The judged book never moves its own yardstick.
const lands = Object.values(seven(24.5, 0.55)).map((pts) => landingSpot(pts[0][1], pts[0][4], b1.sd));
ok(near(b1.consensus_mean, lands.reduce((a, b) => a + b, 0) / lands.length, 0.06), 'the average is of the other books only');
// Fewer than 3 other books: nothing.
ok(!outlierPlayerBets({ sport: 'nba', s: { bk: { a: [[T(1), 25.5, -110, -110, 0.5]], b: [[T(1), 25.5, -110, -110, 0.5]], c: [[T(1), 19.5, -110, -110, 0.5]] }, md: [[T(1), 24, 24]] }, stat: 'points', now: NOW }).bets.length, 'needs 3+ other books');

// ---- accuracy weights only where the stat passed its held-out test
const W = { passes: true, weights: { draftkings: 0.7, fanduel: 0.3 } };
const ow = outlierPlayerBets({ sport: 'nba', s: curry, stat: 'points', model: null, weights: W, now: NOW }).bets[0];
ok(ow.consensus_measures.used === 'weighted' && ow.consensus_measures.weighted.books === 2 && ow.consensus === ow.consensus_measures.weighted.landing, 'weighted consensus used once it passed');
const owNo = outlierPlayerBets({ sport: 'nba', s: curry, stat: 'points', model: null, weights: { ...W, passes: false }, now: NOW }).bets[0];
ok(owNo.consensus_measures.used === 'median', 'a weighted consensus that did not pass is not used');
const c1 = consensusOf([{ book: 'draftkings', landing: 20 }], { draftkings: 1 });
ok(c1.measures.used === 'median' && /fewer than 2 weighted books/.test(c1.measures.weighted.reason), 'one weighted book is not a weighted consensus');

// ---- the same line at 3+ other books: their no-vig chance, no curve
const same = { bk: { a: [[T(1), 20.5, -400, 300, 0.8]], b: [[T(1), 20.5, -380, 290, 0.79]], c: [[T(1), 20.5, -420, 310, 0.81]], d: [[T(1), 20.5, -110, -110, 0.5]] }, md: [[T(1), 24, 24]] };
const os = outlierPlayerBets({ sport: 'nba', s: same, stat: 'points', now: NOW }).bets.find((b) => b.book === 'd');
ok(os && os.chance_source === 'same_line' && os.chance === 0.8 && os.consensus_measures.same_line.books === 3, 'same-line no-vig chance of the other books');

// ---- PrizePicks and Underdog: pick'em, 57.7% needed
const ppLow = { ...curry, pp: [[T(1), 19.5]], bk: seven(24.5, 0.55) };
const opp = outlierPlayerBets({ sport: 'nba', s: ppLow, stat: 'points', now: NOW }).bets[0];
ok(opp.book === 'prizepicks' && opp.price_kind === 'pickem' && opp.price === null && opp.need === 0.577 && opp.side === 'over', 'PrizePicks far under the books: More at PrizePicks, against 57.7%');
ok(/PrizePicks/.test(outlierLabel(opp, { player_name: 'Wardell Test', stat_short: 'Pts' })) && /57\.7%/.test(outlierWhy(opp).join(' ')), 'label and reasons');
const ud = { bk: seven(24.5, 0.55), xb: { underdog: [[T(1), 19.5, -110, -110, 0.5]] }, md: [[T(1), 25.5, 26]] };
const oud = outlierPlayerBets({ sport: 'nba', s: ud, stat: 'points', now: NOW }).bets.find((b) => b.book === 'underdog');
ok(oud && oud.price_kind === 'pickem' && oud.side === 'over' && /Underdog’s payout can differ/.test(outlierWhy(oud).join(' ')), 'Underdog: its landing spot, priced as a pick');
// Underdog at the books' own line with a bigger payout on one side: its
// price folds the payout in, so a pick there still needs 57.7% at the books'
// chance, which 55% is not.
const udSame = { bk: seven(24.5, 0.55), xb: { underdog: [[T(1), 24.5, 250, -350, 0.25]] }, md: [[T(1), 25.5, 26]] };
const oSame = outlierPlayerBets({ sport: 'nba', s: udSame, stat: 'points', now: NOW });
ok(!oSame.bets.length && oSame.diag.priced_in === 1, 'Underdog at the same line as the books: not a pick at 57.7%');
// Kalshi rungs and Polymarket International are never a book here.
const kx = { bk: seven(24.5, 0.55), xb: { kalshi: [[T(1), 19.5, -110, -110, 0.5]], polymarket_intl: [[T(1), 19.5, -110, -110, 0.5]] }, md: [[T(1), 24, 24]] };
ok(!outlierPlayerBets({ sport: 'nba', s: kx, stat: 'points', now: NOW }).bets.length, 'Kalshi and Polymarket International rows are not judged');
// Polymarket US: after its fee.
const pmu = { bk: seven(24.5, 0.55), xb: { polymarket_us: [[T(1), 20.5, -105, -115, 0.49]] }, md: [[T(1), 24, 24]] };
const opm = outlierPlayerBets({ sport: 'nba', s: pmu, stat: 'points', now: NOW }).bets[0];
ok(opm.book === 'polymarket_us' && opm.fee_added && opm.price < -105, 'Polymarket US priced after the fee');
// Under: one book far above the rest, our model under its line.
const hi = { bk: { ...seven(24.5, 0.55), bovada: [[T(1), 30.5, -110, -110, 0.5]] }, md: [[T(1), 24, 24]] };
const ohi = outlierPlayerBets({ sport: 'nba', s: hi, stat: 'points', now: NOW }).bets[0];
ok(ohi.side === 'under' && ohi.line === 30.5 && ohi.gap > 0, 'a book far above: Under at that book');
// Stale: the off book has not moved for 4 hours while the others did.
const stale = { ...curry, bk: { ...seven(24.5, 0.55), bovada: [[T(5), 20.5, -110, -110, 0.5]] } };
const ost = outlierPlayerBets({ sport: 'nba', s: stale, stat: 'points', now: NOW }).bets[0];
ok(ost.stale_risk && tierOf(ost) === 'check_line' && /2\+ hours/.test(outlierWhy(ost).join(' ')), 'an old line is flagged: check the line');
ok(outlierWhy(b1).some((w) => /often an old line or news/.test(w)), 'every reason list warns an odd line is often old or news');
ok(outlierWhy(b1).some((w) => /1\.25x the usual width/.test(w)) && outlierWhy(b1).some((w) => /not tested yet.*300 bets/.test(w)), 'the widened, untested chance is said in the reasons');

// ---- game lines (team forecast: a discretized normal)
const pmfNorm = (mean, sd, lo, hi) => { const p = []; for (let k = lo; k <= hi; k++) p.push(Math.exp(-((k - mean) ** 2) / (2 * sd * sd))); const s = p.reduce((a, b) => a + b, 0); return { start: lo, p: p.map((x) => x / s) }; };
const fc = { pmf: { margin: pmfNorm(5, 12, -60, 60), total: pmfNorm(223, 18, 140, 310) }, sd: { margin: 12, total: 18 } };
const game = { game_id: 'g1', home_team: 'bos', away_team: 'ny', start_utc: '2026-12-12T00:30:00Z', status: 'scheduled' };
// [t, total, over_nv, home_margin, home_cover_nv, home_win_nv, home_ml, away_ml, draw_ml]
const gb = {
  draftkings: [[T(1), 222.5, 0.5, 4.5, 0.5, 0.64, -190, 160, null]], fanduel: [[T(1), 222.5, 0.5, 4.5, 0.5, 0.64, -185, 155, null]],
  betmgm: [[T(1), 222.5, 0.5, 4.5, 0.5, 0.64, -195, 165, null]], unibet: [[T(1), 222.5, 0.5, 4.5, 0.5, 0.64, -190, 160, null]],
  bovada: [[T(1), 216.5, 0.5, 1.5, 0.5, 0.55, -130, 110, null]], kalshi: [[T(1), 205.5, 0.5, -3.5, 0.5, 0.3, 200, -250, null]],
};
const og = outlierGameBets({ sport: 'nba', game, gb, fc });
const tot = og.bets.find((b) => b.kind === 'total'), spr = og.bets.find((b) => b.kind === 'spread'), ml = og.bets.find((b) => b.kind === 'moneyline');
ok(tot && tot.book === 'bovada' && tot.side === 'over' && tot.line === 216.5 && tot.price_assumed && tierOf(tot) === 'price_assumed', 'total: Over 216.5 at the off book, -110 assumed');
ok(tot.consensus === 222.5 && tot.consensus_mean === 222.5 && tot.consensus_measures.leave_one_out && /not graded book by book/.test(tot.consensus_measures.weighted.reason), 'game consensus measures');
ok(tot.sd === 18 && tot.sd_source === 'team_model_forecast' && tot.model.chance > 0.5, 'game sd from the forecast; the model agrees');
ok(spr && spr.who === 'home' && spr.team === 'bos' && spr.line === -1.5 && spr.chance > 0.55, 'spread: home -1.5 at the book that has them by 1.5');
ok(ml && ml.who === 'home' && ml.price === -130 && near(ml.chance, 0.64, 0.01) && ml.book_chance < 0.58 && ml.edge > 0.1, 'moneyline: home at -130 where the others make it 64%');
ok(!og.bets.some((b) => b.book === 'kalshi'), 'Kalshi’s line-history row is never judged');
ok(tot && tot.chance_source === 'curve' && near(tot.chance, tot.side === 'over' ? consensusOverAt(tot.consensus, tot.line, tot.sd) : 1 - consensusOverAt(tot.consensus, tot.line, tot.sd), 0.002) && !tot.curve_widen && og.bets.every((b) => b.chance_tested === false), 'game totals use the same helper at the team model width; every game row untested');
ok(marginWords('bos', 'sa', -2) === 'SA by 2' && marginWords('bos', 'sa', 3.5) === 'BOS by 3.5' && marginWords('bos', 'sa', 0) === 'the game about even', 'margin words name the favorite');
const sprWhy = outlierWhy(spr).join(' ');
ok(/Bovada has BOS by 1\.5; the other 4 books have BOS by 4\.5, so Bovada sits 3 points further toward NY/.test(sprWhy) && !/by -/.test(sprWhy), 'spread outlier reason names teams, never a negative margin');
ok(outlierLabel(spr) === 'BOS -1.5 at Bovada' && outlierLabel(ml) === 'BOS to win at Bovada' && outlierLabel(tot) === 'Over 216.5 at Bovada', 'game labels');
// 2026-12-13: a step with the book's own spread / total prices is priced at them.
{
  const gbP = { ...gb, bovada: [[T(1), 216.5, 0.5, 1.5, 0.5, 0.55, -130, 110, null, -120, 100, -115, -105]] };
  const pb = outlierGameBets({ sport: 'nba', game, gb: gbP, fc }).bets;
  const pt = pb.find((b) => b.kind === 'total'), ps = pb.find((b) => b.kind === 'spread');
  ok(pt && pt.price === -120 && !pt.price_assumed && pt.need === 0.5455 && tierOf(pt) === 'better_than_fair', 'total priced at the book\'s own -120 for the Over');
  ok(ps && ps.price === -115 && !ps.price_assumed && /at Bovada's -115/.test(outlierWhy(ps).join(' ')), 'spread priced at the book\'s own -115 for the home side');
}
ok(!outlierGameBets({ sport: 'nba', game, gb }).bets.length && outlierGameBets({ sport: 'nba', game, gb }).diag.no_model > 0, 'no team forecast: no game bet');
const fcLow = { ...fc, pmf: { margin: pmfNorm(-2, 12, -60, 60), total: pmfNorm(212, 18, 140, 310) } };
ok(!outlierGameBets({ sport: 'nba', game, gb, fc: fcLow }).bets.some((b) => b.kind !== 'moneyline'), 'model on the off book’s side: no spread or total bet');
ok(gameSd('nba', 'total') === GAME_SD.nba.total && gameSdOf('nfl', 'spread').sd_source === 'stand_in', 'game sd stand-ins');

// ---- board tag
const tag = outlierTag(b1, { side: 'under' });
ok(tag.version === OUTLIER_BOOK_VERSION && tag.book === 'bovada' && tag.same_side === false && tag.tier === 'better_than_fair' && tag.model_mean === 24, 'board tag, other side from the pick');
{
  const objects = new Map();
  const store = { rawGet: async (k) => objects.get(k) ?? null };
  objects.set(sportsKey('line-history', { sport: 'nba', date: DATE }), gzipSync(JSON.stringify({ schema_version: 1, sport: 'nba', date: DATE, series: { 'g1|p1|points': curry } })));
  const view = { games: [{ game_id: 'g1', start_utc: '2026-12-12T00:30:00Z', picks: [{ player_id: 'p1', stat: 'points', side: 'over', threshold: 24.5 }, { player_id: 'p2', stat: 'points', side: 'over' }] }] };
  const r = await attachOutlierBooks({ store, sport: 'nba', view, now: NOW, env: {} });
  ok(r.state === 'ok' && r.tagged === 1 && view.games[0].picks[0].outlier_book.same_side === true && !view.games[0].picks[1].outlier_book && view.outlier_books.tagged === 1, 'board picks tagged from the day’s line history');
  ok((await attachOutlierBooks({ store, sport: 'nba', view: { games: [] }, env: { SPORTS_OUTLIER_BOOK: '0' } })).state === 'off', 'switch off: no tags');
  ok((await attachOutlierBooks({ store: { rawGet: async () => { throw new Error('x'); } }, sport: 'nba', view: { games: view.games }, now: NOW, env: {} })).state === 'ok', 'a failed read leaves picks untagged');
}

// ---- in Best bets: the list, the freeze copy, the grading, the record
const players = [{ player_id: 'p1', name: 'Wardell Test', team: 'bos' }, { player_id: 'p2', name: 'Other Guy', team: 'ny' }];
const file = { series: { 'g1|p1|points': curry, 'g1|p2|points': { ...stale, md: [[T(1), 24, 24]] } }, game_books: { g1: gb } };
const games = [{ ...game, sport: 'nba', season: 2026, local_date: DATE }];
const sum = buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players, reports: [] });
const L0 = sum.lists.outlier_book;
ok(Array.isArray(L0) && L0.length === 2 && sum.counts.outlier.no_model > 0, 'outlier list: both players; no team model = no game bet');
ok(L0[0].tier === 'better_than_fair' && L0[1].tier === 'check_line', 'fresh priced first, old lines last');
// The game's three bets as the list carries them (a team model is needed for those in the list).
const L = [...L0, ...og.bets.map((b) => ({ game_id: 'g1', matchup: 'NY @ BOS', start_utc: game.start_utc, list: 'outlier_book', ...b, tier: tierOf(b), label: outlierLabel(b), why: outlierWhy(b) }))];
ok(L0[0].label === 'Wardell Test Over 20.5 Pts at Bovada' && L[0].player_name === 'Wardell Test' && L[0].list === 'outlier_book', 'player row with label');
ok(sum.counts.outlier.outliers >= 2 && sum.outlier_book.version === OUTLIER_BOOK_VERSION && sum.outlier_book.weighted_stats.length === 0, 'counts and the rule block');
ok(/2 outlier-book bets/.test(sum.headline) && /Outlier-book bets:/.test(bestBetsText(sum)), 'headline and share text');
ok(!('outlier_book' in buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players, outlier: false }).lists), 'switch off: no list');
ok(buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players, limits: { outliers: 1 } }).lists.outlier_book.length === 1, 'limit');
const wsum = buildBestBets({ sport: 'nba', date: DATE, now: NOW, games, file, players, bookAccuracy: { recal: { points: { weighted_consensus: W } } } });
ok(wsum.lists.outlier_book.find((b) => b.player_id === 'p1').consensus_measures.used === 'weighted' && wsum.outlier_book.weighted_stats[0] === 'points', 'book accuracy weights reach the list');
const cp = compactPick(L[0]);
ok(cp.kind === 'player' && cp.book === 'bovada' && cp.need === 0.5238 && cp.consensus && !('why' in cp), 'compact copy keeps kind, book, need and consensus');
const frozen = { days: { [DATE]: { games: { g1: { at: T(0), picks: L.map(compactPick) } } } } };
const final = { ...games[0], status: 'final', home_score: 118, away_score: 110 };
ok(gradePick(compactPick(L.find((b) => b.kind === 'spread')), { game: final }) === 'win' && gradePick(compactPick(L.find((b) => b.kind === 'total')), { game: final }) === 'win', 'game rows settle by their kind');
const graded = gradeBestBets({ frozen, games: [final], rows: [{ game_id: 'g1', player_id: 'p1', stats: { points: 22 } }, { game_id: 'g1', player_id: 'p2', stats: { points: 18 } }], now: NOW });
const E = graded.record.entries.filter((e) => e.list === 'outlier_book');
ok(E.length === 5 && E.every((e) => e.kind && e.book && e.need > 0), 'graded with kind, book and need');
ok(E.find((e) => e.kind === 'player' && e.result === 'win').profit > 0.9 && !E.some((e) => e.kind === 'total' && 'profit' in e), 'a priced bet carries its profit; an assumed price none');
ok(new Set(E.map((e) => e.id)).size === 5 && E.every((e) => e.id.endsWith('|bovada')), 'ids carry the kind and the book');
const ob = graded.record.summary.outlier_book;
ok(ob.picks === 5 && ob.by_kind.player && ob.by_book.bovada && ob.edge === 'none' && /^Outlier-book bets: no proven edge/.test(ob.verdict), 'the outlier record apart, no verdict from 5');
// The verdict reads the money (2026-12-13): the whole 95% return range above
// zero, ahead from 30 decided and proven from 300 (2026-12-29); a book bet at its own price, a pick'em pick at
// 1/0.577, an assumed price left out.
const RECBET = (n, result, extra) => Array.from({ length: n }, (_, i) => ({ id: result + JSON.stringify(extra) + i, date: DATE, copy: 'last', list: 'outlier_book', kind: 'player', tier: 'better_than_fair', result, ...extra }));
const at = (dec) => ({ book: 'bovada', need: Math.round(10000 / dec) / 10000 });
const won = (dec) => ({ ...at(dec), profit: Math.round((dec - 1) * 10000) / 10000 });
const fake = { entries: [...RECBET(32, 'win', won(1.9091)), ...RECBET(8, 'loss', { ...at(1.9091), profit: -1 })] };
const fakeOb = recordSummary(fake).outlier_book;
ok(fakeOb.edge === 'ahead' && /^Outlier-book bets: ahead so far, not proven; 40 graded returned \+.*a verdict needs 300\+\.$/.test(fakeOb.verdict) && fakeOb.return_check.decided === 40 && fakeOb.return_check.min === 300, 'ahead, not proven: 32-8 at -110 returns well above zero over 40 bets');
const longOb = recordSummary({ entries: [...RECBET(240, 'win', won(1.9091)), ...RECBET(60, 'loss', { ...at(1.9091), profit: -1 })] }).outlier_book;
ok(longOb.edge === 'proven' && /^Outlier-book bets: proven; 300 graded returned \+/.test(longOb.verdict) && !/Luck/.test(longOb.verdict), 'proven: 240-60 at -110');
ok(recordSummary({ entries: [...RECBET(22, 'win', won(1.9091)), ...RECBET(18, 'loss', { ...at(1.9091), profit: -1 })] }).outlier_book.edge === 'none', 'not proven: 22-18 at -110, the return range spans zero');
// The reported bug: 80 wins at 1.20 (+$16) and 20 losses at +500 (-$20) lose
// 4%; the old average-need rule read it "proven" (need 70.0% < low 71.1%).
const skew = recordSummary({ entries: [...RECBET(80, 'win', won(1.2)), ...RECBET(20, 'loss', { ...at(6), profit: -1 })] }).outlier_book;
ok(skew.edge === 'none' && skew.return_check.return_per_dollar === -0.04 && skew.win_rate === 0.8 && skew.need_avg === 0.7 && skew.win_range.low > skew.need_avg && /returned -4% per \$1/.test(skew.verdict), 'a losing record is never proven, even with the win range above the average need');
ok(!('return_per_dollar' in skew) && !('priced' in skew), 'one return per $1 on the record, in return_check');
for (const lossDec of [1.2, 2, 4, 5, 10]) ok(recordSummary({ entries: [...RECBET(80, 'win', won(1.2)), ...RECBET(20, 'loss', { ...at(lossDec), profit: -1 })] }).outlier_book.edge === 'none', 'no proven at -4% with losses at ' + lossDec);
// Pick'em picks have no price: counted at a 2-pick Power play's 1/0.577.
const pk = recordSummary({ entries: [...RECBET(32, 'win', { book: 'dabble', need: 0.577 }), ...RECBET(8, 'loss', { book: 'dabble', need: 0.577 })] }).outlier_book;
ok(pk.edge === 'ahead' && pk.return_check.pickem === 40 && Math.abs(pk.return_check.return_per_dollar - (32 * (1 / 0.577 - 1) - 8) / 40) < 0.001, 'pick\'em picks counted at 1/0.577 a pick');
ok(recordSummary({ entries: [...RECBET(22, 'win', { book: 'prizepicks', need: 0.577 }), ...RECBET(18, 'loss', { book: 'prizepicks', need: 0.577 })] }).outlier_book.edge === 'none', 'pick\'em 55% (below 57.7%) is not proven');
// An assumed price (-110, no profit stored) has no return: left out, said.
const asm = recordSummary({ entries: RECBET(40, 'win', { book: 'draftkings', need: 0.5238 }) }).outlier_book;
ok(asm.edge === 'none' && asm.return_check.assumed_left_out === 40 && asm.return_check.decided === 0 && /none of the 40 graded has a known payout\. 40 with an assumed price are left out/.test(asm.verdict), 'assumed prices are left out of the verdict');
// Pushes return 0 and count; voids do not.
const pv = recordSummary({ entries: [...RECBET(32, 'win', won(1.9091)), ...RECBET(8, 'loss', { ...at(1.9091), profit: -1 }), ...RECBET(4, 'push', { ...at(1.9091), profit: 0 }), ...RECBET(3, 'void', { ...at(1.9091), profit: 0 })] }).outlier_book;
ok(pv.return_check.n === 44 && pv.return_check.decided === 40, 'pushes count at 0, voids are left out');
const few = recordSummary({ entries: [...RECBET(3, 'win', { book: 'dabble', need: 0.577 }), ...RECBET(1, 'loss', { ...at(2), profit: -1 })] }).outlier_book;
ok(few.edge === 'none' && few.return_check.range.low === -1 && few.return_check.pickem === 3, 'a small record\'s range never reads below -100%');
ok(E.every((e) => e.chance > 0 && e.chance_source) && ob.chance_check.n === E.filter((e) => e.result === 'win' || e.result === 'loss').length && ob.chance_check.tested === false && /untested/.test(ob.chance_check.note), 'stated chances graded; untested under 300');
const many = { entries: Array.from({ length: 320 }, (_, i) => ({ id: 'y' + i, date: DATE, copy: 'last', list: 'outlier_book', kind: 'player', book: 'b', need: 0.5238, chance: 0.68, chance_source: i % 2 ? 'curve' : 'same_line', tier: 'better_than_fair', result: i % 2 ? 'win' : 'loss' })) };
const cc = recordSummary(many).outlier_book.chance_check;
ok(cc.tested && cc.stated === 0.68 && cc.won === 0.5 && cc.by_source.curve.won === 1 && cc.by_source.same_line.won === 0 && /Stated 68%/.test(cc.note), 'from 300 graded: stated vs won, by chance source');

// ---- switch and wiring
ok(outlierBookOn({}) && !outlierBookOn({ SPORTS_OUTLIER_BOOK: '0' }), 'switch');
ok(OUTLIER_BET.units === 1.5 && OUTLIER_BET.share === 0.12 && OUTLIER_BET.minOthers === 3, 'the outlier gap is the book grid’s');
ok(/attachOutlierBooks\(/.test(read('../lib/sports/http.mjs')) && /defineProperty\(result, 'model'/.test(read('../lib/sports/props.mjs')), 'the props board tags its picks');
ok(/"outlier_book"\]/.test(read('../lib/mcp/sports-books-tools.mjs')) && /outlierPlayerBets/.test(read('../lib/mcp/sports-more-tools.mjs')), 'MCP: best-bets list and board tag');
const settings = read('../lib/owner-settings.mjs');
ok(/key: "SPORTS_OUTLIER_BOOK", scope: "site"/.test(settings) && /SPORTS_OUTLIER_BOOK: "0"/.test(settings) && /"SPORTS_OUTLIER_BOOK"/.test(read('../sports/api/auth/[action].js')) && /'SPORTS_OUTLIER_BOOK'/.test(read('./refresh-sports-props.mjs')), 'Owner Settings site switch, read by the scan');
ok(/'outlier_book'/.test(read('../scripts/render/sports-client.mjs')) && /outlierTagHtml/.test(read('../scripts/render/sports-client.mjs')), 'the page lists them and tags the board');
ok(!/outlier_book/.test(read('../lib/sports/ai-notes-collect.mjs').match(/BEST_LIMITS = [^\n]+/)[0]), 'no AI paragraph for this list ($0 AI)');
ok(/outlier-book/i.test(read('../docs/sports/README.md')) && /outlier_book/.test(read('../docs/mcp.md')), 'docs');

console.log(`sports-outlier-book smoke: ${passed} checks passed`);
