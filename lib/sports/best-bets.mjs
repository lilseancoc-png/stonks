// Best bets for the day (2026-12-10, Owner ask: "for each sport add a summary
// system that explains which players for which lines are their best for their
// upcoming game, what are the best money lines to take and why"; Owner doc
// comment the same day: "everything should be ranked").
//
// One ranked summary per sport and ET game day, read from records the hourly
// props scan already writes, so it adds no PropLine request and no AI call:
//   player      PrizePicks standard lines, led by the books' chance at that line
//   goblin      PrizePicks Goblin lines (Over only, pays less than standard)
//   demon       PrizePicks Demon lines (Over only, pays more than standard)
//   book_prop   sportsbook player props: the best price against the other books' fair chance
//   moneyline   each game's best moneyline price against the books' fair chance (+ Kalshi / Polymarket US after fees)
//   spread / total   the same for spreads and totals (each book's own price since
//               2026-12-13; -110 assumed where the stored step has none)
//   outlier_book     one book far from the other books' consensus while our own
//               forecast sits on the consensus side: the bet toward the
//               consensus at that book (2026-12-11, lib/sports/outlier-book.mjs)
// Every pick carries its reasons as plain sentences built from the numbers.
// Nothing here is a proven edge: the props record says "No edge" and the
// frozen copies of this summary are graded by the data job before any list
// may say otherwise (`gradeBestBets`). Context only: never a pick of the
// props record, never a model input. Switch SPORTS_BEST_BETS.
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { loadLineHistory } from './line-history.mjs';
import { movedAt } from './line-steps.mjs';
import { closingRow, loadClosingPrices, closingPricesOn } from './closing-prices.mjs';
import { landingSpot, overAtLine, spreadFor, impliedOf, median, bookName } from './book-grid.mjs';
import { priceAfterFee, feeWords, NOT_IN_US } from './exchange-fees.mjs';
import { settledStat, storedGames } from './late-stats.mjs';
import { staleLineOf } from './stale-line.mjs';
import { overChanceAt, realLinesCheck, MODEL_SPECS } from './models.mjs';
import { forecastGame, priceTeamBet, DRAW_SPORTS, restDaysFor, lineChances, centerFor, leanReady } from './team-model.mjs';
import { shinProbabilities } from './nba-market.mjs';
import { reportFor, OUT, UNCERTAIN } from './props.mjs';
import { teamCode } from './prop-sources.mjs';
import { sleeperTag, sleeperOn, SLEEPER_SPORTS } from './sleeper.mjs';
import { SPORTS_STATS, statValue } from './schema.mjs';
import { localDate } from './time.mjs';
import { wilsonRange } from './payout.mjs';
import { teamLegResult } from './bets.mjs';
import { VENUES } from './venue-games.mjs';
import { attachBestBetNotes, aiNotesOn, loadNotes } from './ai-notes.mjs';
import { weatherOn, WEATHER_SPORTS } from './weather-track.mjs';
import { gameWeatherView, weatherTag } from './weather-splits.mjs';
import { GAME_SD, marginWords, outlierPlayerBets, outlierGameBets, outlierLabel, outlierWhy, tierOf as outlierTierOf, OUTLIER_TIERS, OUTLIER_BET, OUTLIER_BOOK_VERSION, addDiag, outlierBookOn, PICKEM } from './outlier-book.mjs';

export const BEST_BETS_VERSION = 'best-bets-1';
// The ranking rules each frozen and graded pick was made under (2026-12-13
// audit: the record could not tell whether the Dec 11 venue-rung fix worked).
// An entry with no `rules` was made under best-bets-1. best-bets-2: game-line
// chances with pushes and NFL key numbers, each book's own spread / total
// price, venue rungs near the books' main line, model leans only on a market
// that beats the market's Brier, the winner chance mixed with the books', and
// "better than fair" paused for totals. best-bets-3 (2026-12-22): a
// whole-number PrizePicks, Goblin or Demon line counts the picks that do not
// tie (exactly the line removes the pick), with `push` and `win_outright`
// beside it; until then a whole line counted half the tie as a win (Dec 16
// audit: McCaffrey Under 4 read 53.5% when it won outright about 46%).
// best-bets-4 (2026-12-31): Novig and ProphetX prices carry their trading fee
// (exchange-fees.mjs; until then an even-money price there read about 1.5%
// better than it pays), and a book that takes no US bets (Pinnacle, Unibet)
// counts in the fair chance but is never named as the place to bet.
export const BEST_BETS_RULES = 'best-bets-4';
export const bestBetsOn = (env = process.env) => String(env?.SPORTS_BEST_BETS ?? '').trim() !== '0';
export const BEST_BETS = Object.freeze({
  breakeven: 0.577,     // a 2-pick power play (3x) needs 57.7% a pick
  floor: 0.52,          // "Best of today" floor on the books' chance
  minBooks: 3,          // the lowest-of-3+ books rule
  players: 10, perGame: 2, goblins: 5, demons: 3, bookProps: 10, outliers: 10,
  ladderEdge: 0.55,     // Kalshi / Polymarket ladder side chance worth half a point
  formShare: 0.05, formMin: 0.5,
  modelGap: 0.05,       // the model disagrees: 5+ points under the books and under 50%
  goblinReach: 2,       // a book line within 2 points (or one spread, if larger) of the Goblin / Demon line
  staleBookMin: 120,    // a book's line not changed for 2h while the others moved
  venueStaleHours: 2,   // Kalshi / Polymarket US quotes older than this are shown, not ranked
  fairEdge: 0.01,       // "Better than fair" from +1% expected return at fair
  // Kalshi / Polymarket spread and total rungs are ranked only where the books'
  // consensus curve puts them between 25% and 75% (2026-12-11): far rungs
  // were priced off the normal curve's tail, which no check covers, and
  // ranked a 4-cent longshot 29 points off the total as "better than fair"
  // (totals went 0 for 9).
  venueChance: [0.25, 0.75],
  // And (2026-12-13, totals 2-16 "better than fair") a venue rung must sit
  // near the books' main line: at most this far from the median book line
  // (total points; spreads in home-margin points), the main rung and the
  // nearest one or two either side.
  venueLineGap: Object.freeze({ total: Object.freeze({ nba: 4, nfl: 3, mlb: 1, soccer: 0.5 }), margin: Object.freeze({ nba: 3, nfl: 3, mlb: 1, soccer: 0.5 }) }),
  // Tiers not issued until the current rules build a record: "better than
  // fair" on totals went 2-16 (record read 2026-12-13). A paused pick is
  // listed under its next tier with `paused_tier`, frozen and graded apart
  // (record `paused`), so the record shows how it would have done; lift by
  // hand once 30+ graded under best-bets-2 or later clear what they needed.
  pausedTiers: Object.freeze({ total: Object.freeze(['better_than_fair']) }),
  leanGap: 0.03,        // the team model's lean, as in game-day.mjs
  assumedPrice: -110,
  keepDays: 21, gradeKeep: 4000, aheadMin: 30, verdictMin: 300, waitDays: 3,
});
// Grade board (grade-board-1, 2026-12-13). The lists above show the top of
// each ranking; the board is every ranked PrizePicks line and every moneyline
// side of the day, each with a letter grade and its place in the ranking.
// The props scan freezes the last copy before each game and the data job
// scores grades and ranking fifths against results, so the record shows
// whether an A line wins more than a C, and a top-fifth line more than a
// bottom-fifth one (by_rank in the props record was not in order, Dec 13).
// Grades come from the stated chance (players: the same lowest-of-3+ /
// median the list ranks on, against the 57.7% break-even) or from the
// return at the other books' fair chance (moneylines), so each grade's
// stated chance can be checked against how often it won.
// grade-board-2 (2026-12-22): a player line priced by fewer than 3 books
// grades C at best (Dec 16 audit: a one-book line read B, though the list
// never lets fewer than 3 books "clear"); days graded under each version are
// summed apart, so the old grades never blur the new ones.
// grade-board-3 (2026-12-31): moneyline grades read the price after the Novig
// / ProphetX fee (best-bets-4). Player grades did not change, so days under
// grade-board-2 still count for the player lines (`BOARD_SAME`).
export const GRADE_BOARD_VERSION = 'grade-board-3';
const BOARD_SAME = Object.freeze({ player: ['grade-board-2'], moneyline: [] });
const BOARD_V1 = 'grade-board-1';
export const GRADE_BOARD = Object.freeze({
  player: Object.freeze([['A', 0.60], ['B', 0.577], ['C', 0.55], ['D', 0.52]]),
  moneyline: Object.freeze([['A', 0.05], ['B', 0.02], ['C', 0], ['D', -0.03]]),
  letters: Object.freeze(['A', 'B', 'C', 'D', 'F']),
  fifths: 5,
  keepDays: 5,       // frozen board days kept for grading (the data job runs twice a day; late NFL stats wait up to 3)
  recordDays: 120,   // graded days kept in the record
  orderedMin: 30,    // decided picks a grade or fifth needs to count in the order check
  retryHours: 48,    // a final game whose player rows all read "did not play" is retried this long
});
export function gradeLetter(kind, x, books = null) {
  if (!isNum(x) || !GRADE_BOARD[kind]) return null;
  let letter = 'F';
  for (const [l, cut] of GRADE_BOARD[kind]) if (x >= cut) { letter = l; break; }
  // A player chance from 1-2 books is a median at half weight: C at best.
  if (kind === 'player' && isNum(books) && books < BEST_BETS.minBooks && (letter === 'A' || letter === 'B')) letter = 'C';
  return letter;
}
const fifthOf = (i, n) => Math.min(GRADE_BOARD.fifths, 1 + Math.floor((i * GRADE_BOARD.fifths) / Math.max(1, n)));

// Book keys the line history holds that are not plain sportsbooks.
const VENUE_ROWS = new Set(['kalshi', 'polymarket_us', 'polymarket_intl']);
const DFS_ROWS = new Set(['underdog']);
const LADDER_ROWS = new Set(['kalshi', 'polymarket_intl']);
// Extra (grid-only) books that are real two-sided sportsbook prices.
const PRICE_XB = new Set(['hardrock', 'polymarket_us']);
// Game-line stand-ins when the team model has no fitted spread for its mode:
// GAME_SD, kept in outlier-book.mjs so both lists read one table.

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
const pc = (p) => (isNum(p) ? (Math.round(p * 1000) / 10) + '%' : '?');
const am = (a) => (isNum(a) ? (a > 0 ? '+' + a : String(a)) : '?');
const U = (t) => String(t || '').toUpperCase();
const decOf = (a) => (!isNum(a) || Math.abs(a) < 100 ? null : a > 0 ? 1 + a / 100 : 1 + 100 / -a);
const amOfCost = (c) => (c > 0 && c < 1 ? Math.round(c >= 0.5 ? -100 * c / (1 - c) : 100 * (1 - c) / c) : null);
const minutesBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
const statLabel = (sport, stat) => SPORTS_STATS[sport]?.find((s) => s.id === stat)?.label || stat;
const statShortOf = (sport, stat) => SPORTS_STATS[sport]?.find((s) => s.id === stat)?.short || stat;

// ---- player lines -------------------------------------------------------------

// Each book's newest main line with its no-vig Over chance, the step time (t)
// and when it last really moved (m: a line change or 3 points of chance), the
// clock the stale checks read.
function bookRows(s, { extras = false } = {}) {
  const out = [];
  for (const [field, list] of [['bk', s?.bk], ...(extras ? [['xb', s?.xb]] : [])]) {
    for (const [book, pts] of Object.entries(list || {})) {
      const p = lastOf(pts);
      if (!p || !isNum(p[1])) continue;
      out.push({ book, line: p[1], over: p[2] ?? null, under: p[3] ?? null, p: isNum(p[4]) ? p[4] : null, t: p[0], m: movedAt(pts), extra: field === 'xb' });
    }
  }
  return out;
}
// A book's Over chance at another line, on the same curve (exact when the lines match).
function overAt(row, line, sd) {
  if (!isNum(row.p)) return null;
  if (row.line === line) return row.p;
  return overAtLine(landingSpot(row.line, row.p, sd), line, sd);
}

// The book points (0-5): the lowest chance across 3+ books at PrizePicks'
// line, 5 at the break-even; with 1-2 books their median at half weight.
function bookPoints(key, n) {
  if (!isNum(key)) return 0;
  const full = Math.max(0, Math.min(5, ((key - 0.5) / (BEST_BETS.breakeven - 0.5)) * 5));
  return n >= BEST_BETS.minBooks ? full : full / 2;
}

function availability(sport, player, reports, team) {
  if (!player || !reports?.length) return null;
  const rep = reportFor(player, reports, team, sport);
  if (!rep) return null;
  if (OUT.test(rep.status || '')) return { state: 'out', status: rep.status };
  if (UNCERTAIN.test(rep.status || '')) return { state: 'questionable', status: rep.status, ...(rep.detail ? { detail: String(rep.detail).slice(0, 120) } : {}) };
  return null;
}

// One standard PrizePicks line ranked: which side, its chance and its reasons.
export function rankPlayerLine({ sport, s, stat, model, now = Date.now(), injury = null, playerId = null }) {
  const ppStep = lastOf(s?.pp);
  if (!ppStep || !isNum(ppStep[1])) return null;
  const line = ppStep[1];
  const rows = bookRows(s);
  const books = rows.filter((r) => isNum(r.p));
  if (!books.length) return null;
  const sd = spreadFor(model, sport, stat, median(books.map((r) => r.line))).sd;
  if (!(sd > 0)) return null;
  const at = books.map((r) => ({ book: r.book, line: r.line, ...wholeLineOver(r, line, sd) })).filter((x) => isNum(x.over));
  if (!at.length) return null;
  const n = at.length;
  const sides = ['over', 'under'].map((side) => {
    const ch = at.map((x) => (side === 'over' ? x.over : 1 - x.over));
    const lowest = Math.min(...ch), med = median(ch);
    return { side, lowest, median: med, key: n >= BEST_BETS.minBooks ? lowest : med };
  });
  const best = sides[0].key >= sides[1].key ? sides[0] : sides[1];
  const side = best.side;
  const parts = [], why = [], evidence = {};
  const bp = bookPoints(best.key, n);
  parts.push(['books', bp]);
  const exact = at.filter((x) => x.line === line).length;
  why.push(n >= BEST_BETS.minBooks
    ? `${n} sportsbooks price ${side} ${line}: the lowest of them gives ${pc(best.lowest)} (median ${pc(best.median)}), no-vig${exact < n ? `; ${n - exact} of them post another number, moved to ${line} on the same curve` : ''}.`
    : `Only ${n} sportsbook${n === 1 ? '' : 's'} price${n === 1 ? 's' : ''} it: ${pc(best.median)} for ${side} ${line} (no-vig), counted at half weight.`);
  // A whole-number line can tie (best-bets-3, 2026-12-22): PrizePicks removes
  // a tied pick, so the chance above counts the picks that do not tie (as
  // the record grades them), and the outright win chance is stated beside it.
  const push = median(at.map((x) => x.push).filter(isNum));
  const win = isNum(push) && push > 0.001 ? r4(best.key * (1 - push)) : null;
  if (win != null) why.push(`${side === 'over' ? 'Over' : 'Under'} ${line} wins outright ${pc(win)}; exactly ${line} (about ${pc(push)}) is a tie that removes the pick, left out of the ${pc(best.key)}.`);
  // The PrizePicks line has not followed the books (stale-line flag).
  const st = staleLineOf(s, now);
  if (st?.state === 'stale' && st.favors === side) {
    parts.push(['line_moved', 1]); evidence.line_moved = true;
    why.push(st.kind === 'price' ? `The books' price moved toward ${side} since PrizePicks set ${line} (${pc(st.books_over_then)} → ${pc(st.books_over_no_vig)} Over).` : `The books moved from ${st.books_line_then} to ${st.books_line} since PrizePicks set ${line}; PrizePicks has not followed.`);
  } else if (st?.state === 'stale' && st.favors !== side) {
    evidence.line_moved_against = true;
  }
  // The model, unless it trails a coin flip at real lines for this stat.
  const md = lastOf(s?.md);
  const trailing = !!realLinesCheck(model?.evaluation?.[stat]);
  if (isNum(md?.[1]) && MODEL_SPECS[sport]?.[stat]) {
    const over = overChanceAt(model, sport, stat, md[1], line, playerId);
    if (isNum(over)) {
      const m = side === 'over' ? over : 1 - over;
      evidence.model_chance = r4(m);
      if (trailing) { evidence.model = 'ignored'; why.push(`Our model says ${pc(m)} (forecast ${md[1]}), not counted: it trails a coin flip at real lines for this stat.`); }
      else if (m >= BEST_BETS.floor) { parts.push(['model', 1]); evidence.model = 'agrees'; why.push(`Our model agrees: ${pc(m)} (forecast ${md[1]}).`); }
      else if (m < 0.5 && m <= best.key - BEST_BETS.modelGap) { parts.push(['model', -1]); evidence.model = 'disagrees'; why.push(`Our model disagrees: ${pc(m)} (forecast ${md[1]}).`); }
      else evidence.model = 'neutral';
    }
  }
  // A prediction-market ladder at PrizePicks' line (stored as an extra book row).
  for (const [book, pts] of Object.entries(s?.xb || {})) {
    if (!LADDER_ROWS.has(book)) continue;
    const p = lastOf(pts);
    if (!p || p[1] !== line || !isNum(p[4])) continue;
    const c = side === 'over' ? p[4] : 1 - p[4];
    if (c >= BEST_BETS.ladderEdge) { parts.push(['ladder', 0.5]); evidence.ladder = book; why.push(`${bookName(book)}'s ladder gives ${pc(c)} at ${line}.`); break; }
  }
  // Recent form: the last-10 average against the line.
  if (isNum(md?.[2])) {
    const gap = md[2] - line, thr = Math.max(BEST_BETS.formMin, BEST_BETS.formShare * line), mine = side === 'over' ? gap : -gap;
    if (mine >= thr) { parts.push(['form', 0.5]); evidence.form = 'with'; why.push(`Last-10 average: ${md[2]}.`); }
    else if (mine <= -thr) { parts.push(['form', -0.5]); evidence.form = 'against'; why.push(`The last-10 average (${md[2]}) sits on the other side.`); }
  }
  if (injury?.state === 'questionable') { parts.push(['questionable', -1]); evidence.questionable = true; why.push(`Listed ${injury.status} on the injury report.`); }
  const score = r3(parts.reduce((a, [, v]) => a + v, 0));
  const tier = n >= BEST_BETS.minBooks && best.lowest >= BEST_BETS.breakeven ? 'clears' : best.key >= BEST_BETS.floor ? 'best_of_today' : null;
  return { stat, side, line, chance: r4(best.key), lowest: r4(best.lowest), median_chance: r4(best.median), book_count: n, score, tier, parts: Object.fromEntries(parts), evidence, why, sd,
    ...(win != null ? { push: r4(push), win_outright: win } : {}) };
}

// One book's Over chance at PrizePicks' line. Half lines: the curve's chance.
// Whole lines (best-bets-3): Over T wins at T+1 or more and Under T at T-1 or
// less; exactly T is a tie. `over` is the Over chance among picks that do not
// tie (a book posting the same whole number already prices it that way) and
// `push` the tie chance on the curve.
function wholeLineOver(r, line, sd) {
  if (!Number.isInteger(line)) return { over: overAt(r, line, sd) };
  const land = landingSpot(r.line, r.p, sd);
  const winO = overAtLine(land, line + 0.5, sd), loseO = isNum(overAtLine(land, line - 0.5, sd)) ? 1 - overAtLine(land, line - 0.5, sd) : null;
  if (!isNum(winO) || !isNum(loseO) || !(winO + loseO > 0)) return { over: null };
  const push = Math.max(0, 1 - winO - loseO);
  return { over: r.line === line && isNum(r.p) ? r.p : r4(winO / (winO + loseO)), push: r4(push) };
}

// The Goblin and Demon lines of one series: the books' consensus landing
// spot (median of each book's) priced at their own line, Over only.
export function rankAltLines({ sport, s, stat, model }) {
  const books = bookRows(s).filter((r) => isNum(r.p));
  if (!books.length) return [];
  const sd = spreadFor(model, sport, stat, median(books.map((r) => r.line))).sd;
  if (!(sd > 0)) return [];
  const landing = median(books.map((r) => landingSpot(r.line, r.p, sd)).filter(isNum));
  if (!isNum(landing)) return [];
  const out = [];
  const reach = Math.max(BEST_BETS.goblinReach, sd);
  const near = (x) => books.some((r) => Math.abs(r.line - x) <= reach);
  // Goblin: the one closest to the standard line (it pays most of the Goblins);
  // Demon: the lowest (closest to the standard line).
  const gb = lastOf(s?.gb)?.[1] || [], dm = lastOf(s?.dm)?.[1] || [];
  const goblin = gb.length ? Math.max(...gb) : null, demon = dm.length ? Math.min(...dm) : null;
  for (const [list, line] of [['goblin', goblin], ['demon', demon]]) {
    if (!isNum(line) || !near(line)) continue;
    // A whole-number line ties at exactly the line (best-bets-3): the chance
    // counts the picks that do not tie, the tie chance is stated apart.
    const whole = Number.isInteger(line);
    const winO = overAtLine(landing, whole ? line + 0.5 : line, sd), loseO = whole && isNum(overAtLine(landing, line - 0.5, sd)) ? 1 - overAtLine(landing, line - 0.5, sd) : null;
    const push = whole && isNum(winO) && isNum(loseO) ? Math.max(0, 1 - winO - loseO) : 0;
    const c = whole ? (isNum(winO) && isNum(loseO) && winO + loseO > 0 ? winO / (winO + loseO) : null) : winO;
    if (!isNum(c)) continue;
    const tie = push > 0.001;
    out.push({ list, stat, side: 'over', line, chance: r4(c), book_count: books.length, landing: r1(landing), ...(tie ? { push: r4(push), win_outright: r4(winO) } : {}),
      why: [`The books' consensus lands near ${r1(Math.max(0, landing))} (${books.length} book${books.length === 1 ? '' : 's'}): Over ${line} comes out ${pc(c)}${tie ? ` of the picks that do not tie (it wins outright ${pc(winO)}; exactly ${line}, about ${pc(push)}, removes the pick)` : ''}.`,
        list === 'goblin' ? 'Goblin lines pay less than a standard pick, so they need more than 57.7% to pay back; the app shows the payout.' : 'Demon lines pay more than a standard pick, so they need less than 57.7%; the app shows the payout.'] });
  }
  return out;
}

// A sportsbook player prop: for each line 3+ books post, every book's price
// against the other books' median no-vig chance. Returns the best offer.
export function rankBookProp({ s, now = Date.now() }) {
  // Sportsbooks and exchanges (bk), plus Hard Rock and Polymarket US from the
  // grid-only rows; never Underdog (a pick'em price) or a ladder rung.
  const rows = bookRows(s, { extras: true }).filter((r) => isNum(r.p) && (r.extra ? PRICE_XB.has(r.book) : !DFS_ROWS.has(r.book) && r.book !== 'kalshi'));
  const byLine = new Map();
  for (const r of rows) byLine.set(r.line, [...(byLine.get(r.line) || []), r]);
  let best = null;
  for (const [line, list] of byLine) {
    if (list.length < BEST_BETS.minBooks) continue;
    const newest = list.map((r) => r.t).sort().pop();
    for (const r of list) {
      if (NOT_IN_US.has(r.book)) continue;
      const others = list.filter((x) => x !== r);
      for (const side of ['over', 'under']) {
        const raw = side === 'over' ? r.over : r.under;
        const { price, fee_added, shown } = priceAfterFee(r.book, raw);
        const dec = decOf(price);
        if (!dec) continue;
        const fair = median(others.map((x) => (side === 'over' ? x.p : 1 - x.p)));
        if (!isNum(fair)) continue;
        const edge = fair * dec - 1;
        const otherNewest = others.map((x) => x.m).sort().pop();
        const stale = minutesBetween(r.m, otherNewest) > BEST_BETS.staleBookMin;
        const cand = { side, line, book: r.book, price, fair: r4(fair), edge: r4(edge), book_count: list.length, stale_risk: stale, fee_added, ...(fee_added ? { shown_price: shown } : {}), observed_utc: r.t, newest_utc: newest };
        if (!best || (cand.stale_risk === best.stale_risk ? cand.edge > best.edge : !cand.stale_risk)) best = cand;
      }
    }
  }
  return best;
}

// ---- game lines -----------------------------------------------------------------

// Each sportsbook's newest moneyline for a game with its no-vig chances (Shin).
function mlRows(gb, threeWay) {
  const out = [];
  for (const [book, pts] of Object.entries(gb || {})) {
    if (VENUE_ROWS.has(book)) continue;
    const p = lastOf(pts);
    if (!p) continue;
    const prices = threeWay ? [p[6], p[7], p[8]] : [p[6], p[7]];
    const imp = prices.map(impliedOf);
    if (imp.some((x) => !isNum(x))) continue;
    const nv = shinProbabilities(imp);
    out.push({ book, t: p[0], m: movedAt(pts, 'game'), prices, nv });
  }
  return out;
}
function lineRows(gb, kind) {
  const out = [];
  for (const [book, pts] of Object.entries(gb || {})) {
    if (VENUE_ROWS.has(book)) continue;
    const p = lastOf(pts);
    if (!p) continue;
    const line = kind === 'total' ? p[1] : p[3], c = kind === 'total' ? p[2] : p[4];
    // Each book's own prices (stored since 2026-12-13): [over, under] or
    // [home, away] for the spread; an older step has none.
    const prices = kind === 'total' ? [p[9], p[10]] : [p[11], p[12]];
    if (isNum(line) && isNum(c) && c > 0 && c < 1) out.push({ book, t: p[0], m: movedAt(pts, 'game'), line, p: c, prices: prices.map((x) => (isNum(x) && Math.abs(x) >= 100 ? x : null)) });
  }
  return out;
}
const venueFresh = (rec, now) => rec?.fetched_utc && now - Date.parse(rec.fetched_utc) <= BEST_BETS.venueStaleHours * 3600000;
const venueName = (k) => VENUES[k]?.name || bookName(k);

// The team model's own view (as game-day.mjs: validated market, a 3-point
// gap and an expected margin / total that is not just the books' line).
// Since 2026-12-13 a lean also needs the market's held-out Brier to beat the
// market's own chances (`leanReady` in team-model.mjs; a stored check from
// before has no `beats_market` and gives no lean).
function modelLean(teamModel, fc, market, chance, fair, line = null) {
  if (!fc || !isNum(chance) || !isNum(fair)) return null;
  const check = teamModel?.check?.markets?.[market];
  const validated = check?.status === 'validated', beats = check?.beats_market === true;
  const M = fc.market, E = fc.expected;
  const own = !M || !E ? true : market === 'total' ? Math.abs(E.total - M.total) >= 1.5 : Math.abs(E.home_margin - M.home_margin) >= 1;
  const gap = chance - fair;
  return { model: r4(chance), gap_pts: r1(gap * 100), lean: leanReady(check) && own && gap >= BEST_BETS.leanGap, validated, beats_market: beats, own_view: own };
}

const modelCaveat = (m) => (!m.validated ? ' (this market has not passed its held-out check)' : !m.beats_market ? ' (this market has not beaten the books’ Brier on held-out games)' : '');

const feeFields = (o) => (o.fee_added ? { fee_added: true, shown_price: o.shown_price } : {});

// Moneylines for one game: every book's price per outcome against the other
// books' median no-vig chance, Kalshi / Polymarket US at their cost after fees.
export function rankMoneyline({ sport, game, gb, venueRow = null, venueRec = null, fc = null, teamModel = null, now = Date.now() }) {
  const threeWay = DRAW_SPORTS.includes(sport);
  const rows = mlRows(gb, threeWay);
  if (rows.length < 2) return null;
  const outcomes = threeWay ? [['home', game.home_team], ['away', game.away_team], ['draw', 'draw']] : [['home', game.home_team], ['away', game.away_team]];
  const newest = rows.map((r) => r.t).sort().pop();
  const offers = [];
  outcomes.forEach(([who, team], i) => {
    const fairAll = median(rows.map((r) => r.nv[i]));
    for (const r of rows) {
      if (NOT_IN_US.has(r.book)) continue;
      const others = rows.filter((x) => x !== r);
      const fair = median(others.map((x) => x.nv[i]));
      const { price, fee_added, shown } = priceAfterFee(r.book, r.prices[i], 'game');
      const dec = decOf(price);
      if (!isNum(fair) || !dec) continue;
      const otherNewest = others.map((x) => x.m).sort().pop();
      offers.push({ who, team, book: r.book, price, ...(fee_added ? { fee_added, shown_price: shown } : {}), fair: r4(fair), fair_all: r4(fairAll), edge: r4(fair * dec - 1), stale_risk: minutesBetween(r.m, otherNewest) > BEST_BETS.staleBookMin, observed_utc: r.t });
    }
    // Kalshi / Polymarket US (tradable), from the venue record, after fees.
    if (venueRow && venueFresh(venueRec, now)) for (const [key, v] of Object.entries(venueRow.venues || {})) {
      if (!VENUES[key]?.tradable) continue;
      const b = (v.bets || []).find((x) => x.market === 'moneyline' && x.team === team);
      if (!b || !(b.cost > 0 && b.cost < 1) || !isNum(fairAll)) continue;
      offers.push({ who, team, book: key, price: amOfCost(b.cost), cost: r4(b.cost), fair: r4(fairAll), fair_all: r4(fairAll), edge: r4(fairAll / b.cost - 1), stale_risk: false, venue: true, observed_utc: venueRec.fetched_utc });
    }
  });
  if (!offers.length) return null;
  // Per outcome the best offer; the game's pick is the best of those.
  const pickOf = (list) => list.slice().sort((a, b) => (a.stale_risk - b.stale_risk) || b.edge - a.edge)[0];
  const per = outcomes.map(([who]) => pickOf(offers.filter((o) => o.who === who))).filter(Boolean);
  // The model, per outcome.
  for (const o of per) {
    if (!fc) continue;
    const r = priceTeamBet(fc, { ...game, sport }, { market: 'moneyline', team: o.who === 'draw' ? 'draw' : o.who });
    if (r && !r.error) o.model = modelLean(teamModel, fc, 'moneyline', r.chance, o.fair_all);
  }
  const best = per.slice().sort((a, b) => (b.edge >= BEST_BETS.fairEdge && !b.stale_risk) - (a.edge >= BEST_BETS.fairEdge && !a.stale_risk) || (b.model?.lean ? 1 : 0) - (a.model?.lean ? 1 : 0) || b.edge - a.edge)[0];
  const tier = best.edge >= BEST_BETS.fairEdge && !best.stale_risk ? 'better_than_fair' : best.model?.lean ? 'model_lean' : 'best_price';
  const label = best.who === 'draw' ? 'Draw' : U(best.team) + ' to win';
  const why = [`${label} at ${am(best.price)} (${venueName(best.book)}${best.venue ? ', after the fee' : feeWords(best)}). The ${best.venue ? '' : 'other '}books' fair chance is ${pc(best.fair)}, so $1 there returns ${best.edge >= 0 ? '+' : ''}${(best.edge * 100).toFixed(1)}% at fair.`];
  if (best.stale_risk) why.push(`${venueName(best.book)} has not changed this line for 2+ hours while other books moved: check it is still up.`);
  if (best.model) why.push(best.model.lean ? `The team model leans this way: ${pc(best.model.model)} against the books' ${pc(best.fair_all)}, on a market that passed its held-out check and beat the books' Brier there.` : `Team model: ${pc(best.model.model)}${modelCaveat(best.model)}.`);
  // `chance`: the stated chance this pick wins (the other books' fair chance).
  return { list: 'moneyline', game_id: game.game_id, matchup: U(game.away_team) + ' @ ' + U(game.home_team), start_utc: game.start_utc, ...(game.league ? { league: game.league } : {}),
    team: best.team, label, book: best.book, book_name: venueName(best.book), price: best.price, ...feeFields(best), fair: best.fair, chance: best.fair, edge: best.edge, tier, stale_risk: best.stale_risk, books: rows.length,
    ...(best.model ? { model: best.model } : {}), outcomes: per.map((o) => ({ team: o.team, book: o.book, price: o.price, ...feeFields(o), fair: o.fair, edge: o.edge, ...(o.stale_risk ? { stale_risk: true } : {}) })), why };
}

// Spreads and totals for one game: the consensus landing spot (median of each
// book's line moved by its no-vig chance) priced at each book's own number.
// Since 2026-12-13 (best-bets-2): chances come off the whole-number curve
// (`lineChances` in team-model.mjs: a whole line can push, NFL margins carry
// key-number weight) and each book's own stored price is used, -110 assumed
// (`price_assumed`) only where the step has none; Kalshi and Polymarket US
// bring their own cost after fees, at rungs near the books' main line only.
export function rankGameLine({ sport, kind, game, gb, venueRow = null, venueRec = null, fc = null, teamModel = null, now = Date.now() }) {
  const rows = lineRows(gb, kind);
  if (rows.length < 2) return null;
  const sdKind = kind === 'total' ? 'total' : 'margin';
  const sd = fc?.sd?.[sdKind] || teamModel?.sd?.market?.[sdKind] || teamModel?.sd?.model?.[sdKind] || GAME_SD[sport]?.[sdKind];
  if (!(sd > 0)) return null;
  const curve = { sd, sport, kind: sdKind, weights: teamModel?.weights?.[sdKind] || null };
  // Each book's landing spot: its number moved by its no-vig chance (a home
  // margin m, MLB the run line, covers when the margin lands above m). Not
  // floored at 0, unlike player stats: a margin can be negative.
  const landing = median(rows.map((r) => centerFor({ ...curve, line: r.line, p: r.p })));
  if (!isNum(landing)) return null;
  const at = (line) => lineChances({ ...curve, center: landing, line });
  const assumedDec = decOf(BEST_BETS.assumedPrice);
  const inVenueBand = (c) => c >= BEST_BETS.venueChance[0] && c <= BEST_BETS.venueChance[1];
  // The books' main line (median) in home-margin points for spreads.
  const mainLine = median(rows.map((r) => r.line)), lineGap = BEST_BETS.venueLineGap[sdKind]?.[sport] ?? Infinity;
  const nearMain = (homeLine) => isNum(mainLine) && Math.abs(homeLine - mainLine) <= lineGap + 1e-9;
  const newest = rows.map((r) => r.m).sort().pop();
  const offers = [];
  // win / lose: the chances the bet wins and loses (a push refunds): return per $1 = win x (dec - 1) - lose.
  const offer = (o, win, lose, raw) => {
    const { price, fee_added, shown } = priceAfterFee(o.book, raw, 'game');
    const assumed = !isNum(price), dec = decOf(assumed ? BEST_BETS.assumedPrice : price) || assumedDec;
    offers.push({ ...o, chance: win + lose > 0 ? win / (win + lose) : null, push: r4(1 - win - lose), edge: win * (dec - 1) - lose, price: assumed ? BEST_BETS.assumedPrice : price, ...(assumed ? { assumed: true } : {}), ...(fee_added && !assumed ? { fee_added, shown_price: shown } : {}) });
  };
  for (const r of rows) {
    const c = NOT_IN_US.has(r.book) ? null : at(r.line);
    if (!c) continue;
    const stale = minutesBetween(r.m, newest) > BEST_BETS.staleBookMin;
    if (kind === 'total') {
      offer({ side: 'over', line: r.line, book: r.book, stale_risk: stale }, c.over, c.under, r.prices[0]);
      offer({ side: 'under', line: r.line, book: r.book, stale_risk: stale }, c.under, c.over, r.prices[1]);
    } else {
      offer({ team: game.home_team, who: 'home', line: -r.line, book: r.book, stale_risk: stale }, c.over, c.under, r.prices[0]);
      offer({ team: game.away_team, who: 'away', line: r.line, book: r.book, stale_risk: stale }, c.under, c.over, r.prices[1]);
    }
  }
  const venueSkipped = { far: 0, band: 0 };
  if (venueRow && venueFresh(venueRec, now)) for (const [key, v] of Object.entries(venueRow.venues || {})) {
    if (!VENUES[key]?.tradable) continue;
    for (const b of v.bets || []) {
      if (b.market !== kind || !isNum(b.line) || !(b.cost > 0 && b.cost < 1)) continue;
      // A contract pays only on a win: a landing on a whole line loses it.
      if (kind === 'total') {
        if (!nearMain(b.line)) { venueSkipped.far++; continue; }
        const ch = at(b.line);
        if (!ch) continue;
        const c = b.side === 'under' ? ch.under : ch.over;
        if (!inVenueBand(c)) { venueSkipped.band++; continue; }
        offers.push({ side: b.side, line: b.line, book: key, chance: c, edge: c / b.cost - 1, price: amOfCost(b.cost), cost: r4(b.cost), venue: true, stale_risk: false });
      } else {
        const home = b.team === game.home_team, away = b.team === game.away_team;
        if (!home && !away) continue;
        // A team at line L covers when its margin + L > 0: home margin > -L (home) or < L (away).
        const homeLine = home ? -b.line : b.line;
        if (!nearMain(homeLine)) { venueSkipped.far++; continue; }
        const ch = at(homeLine);
        if (!ch) continue;
        const c = home ? ch.over : ch.under;
        if (!inVenueBand(c)) { venueSkipped.band++; continue; }
        offers.push({ team: b.team, who: home ? 'home' : 'away', line: b.line, book: key, chance: c, edge: c / b.cost - 1, price: amOfCost(b.cost), cost: r4(b.cost), venue: true, stale_risk: false });
      }
    }
  }
  if (!offers.length) return null;
  const best = offers.slice().sort((a, b) => (a.stale_risk - b.stale_risk) || b.edge - a.edge)[0];
  const label = kind === 'total' ? (best.side === 'over' ? 'Over ' : 'Under ') + best.line : U(best.team) + ' ' + (best.line > 0 ? '+' + best.line : best.line === 0 ? 'pick' : best.line);
  let model = null;
  if (fc) {
    const r = kind === 'total' ? priceTeamBet(fc, { ...game, sport }, { market: 'total', side: best.side, line: best.line }) : priceTeamBet(fc, { ...game, sport }, { market: 'spread', team: best.who, line: best.line });
    if (r && !r.error) model = modelLean(teamModel, fc, kind, r.chance, best.chance, best.line);
  }
  const fairOk = best.edge >= BEST_BETS.fairEdge && !best.stale_risk && !best.assumed;
  const paused = fairOk && (BEST_BETS.pausedTiers[kind] || []).includes('better_than_fair');
  const tier = fairOk && !paused ? 'better_than_fair' : model?.lean ? 'model_lean' : 'best_price';
  const priceWords = best.venue ? ' at ' + am(best.price) + ', after the fee' : best.assumed ? ' (price not stored: -110 assumed)' : ' at ' + am(best.price) + feeWords(best);
  const why = [`${label} at ${venueName(best.book)}${priceWords}. The books' consensus ${kind === 'total' ? 'total lands near ' + r1(landing) : 'has ' + marginWords(game.home_team, game.away_team, landing)}, so this number comes out ${pc(best.chance)}${best.push > 0.001 ? ` (a push ${pc(best.push)} of the time, left out)` : ''}.`];
  if (best.stale_risk) why.push(`${venueName(best.book)} has not changed this line for 2+ hours while other books moved: check it is still up.`);
  if (paused) why.push(`It would rank "better than fair", a tier paused for totals until the current rules build a record; it is graded apart.`);
  if (model) why.push(model.lean ? `The team model leans this way: ${pc(model.model)} against the books' ${pc(best.chance)}, on a market that passed its held-out check and beat the books' Brier there.` : `Team model: ${pc(model.model)}${modelCaveat(model)}.`);
  return { list: kind, game_id: game.game_id, matchup: U(game.away_team) + ' @ ' + U(game.home_team), start_utc: game.start_utc, ...(game.league ? { league: game.league } : {}),
    ...(kind === 'total' ? { side: best.side } : { team: best.team }), line: best.line, label, book: best.book, book_name: venueName(best.book), price: best.price, ...feeFields(best), ...(best.assumed ? { price_assumed: true } : {}),
    chance: r4(best.chance), ...(best.push > 0.001 ? { push: best.push } : {}), edge: r4(best.edge), tier, ...(paused ? { paused_tier: 'better_than_fair' } : {}), stale_risk: best.stale_risk, books: rows.length, consensus: r1(landing),
    ...(venueSkipped.far || venueSkipped.band ? { venue_rungs_left_out: venueSkipped } : {}), ...(model ? { model } : {}), why };
}

// ---- the summary ------------------------------------------------------------------

// The whole day's summary from loaded records. Pure: `games` are the stored
// games of the ET day (only those not started are ranked), `file` that day's
// line history, `reports` the injury report rows.
export function buildBestBets({ sport, date, now = Date.now(), games = [], allGames = null, file = null, model = null, teamModel = null, players = [], reports = [], venueRec = null, sleeperRec = null, record = null, limits = {}, bookAccuracy = null, outlier = true, weatherRec = null }) {
  const L = { ...BEST_BETS, ...limits };
  const ahead = games.filter((g) => g && g.status !== 'final' && g.status !== 'canceled' && g.status !== 'postponed' && Date.parse(g.start_utc) > now)
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc));
  const byGame = new Map(ahead.map((g) => [String(g.game_id), g]));
  const people = new Map(players.map((p) => [p.player_id, p]));
  const out = { version: BEST_BETS_VERSION, sport, date, generated_utc: new Date(now).toISOString(), games: ahead.length, line_history: file ? 'ok' : 'none',
    lists: { player: [], goblin: [], demon: [], book_prop: [], moneyline: [], spread: [], total: [], ...(outlier ? { outlier_book: [] } : {}) }, counts: {}, skipped: { out: 0, no_books: 0 } };
  const players0 = [], alts = [], bookProps = [], outliers0 = [], odiag = {};
  for (const [k, s] of Object.entries(file?.series || {})) {
    const [gid, pid, stat] = k.split('|');
    const g = byGame.get(gid);
    if (!g) continue;
    const person = people.get(pid);
    const team = person?.team || null;
    const inj = availability(sport, person, reports, team);
    if (inj?.state === 'out') { out.skipped.out++; continue; }
    const base = { game_id: gid, matchup: U(g.away_team) + ' @ ' + U(g.home_team), start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}),
      player_id: pid, player_name: person?.name || pid, team, stat, stat_label: statLabel(sport, stat), stat_short: statShortOf(sport, stat) };
    const sl = sleeperRec ? sleeperTag(sleeperRec, pid, { gameId: gid, stat, now }) : null;
    const ranked = rankPlayerLine({ sport, s, stat, model, now, injury: inj, playerId: pid });
    if (ranked) players0.push({ ...base, list: 'player', ...ranked, ...(inj ? { injury: inj } : {}), ...(sl ? { sleeper: sl } : {}) });
    else if (lastOf(s?.pp)?.[1] != null) out.skipped.no_books++;
    for (const a of rankAltLines({ sport, s, stat, model })) alts.push({ ...base, ...a, ...(inj ? { injury: inj } : {}) });
    const bp = rankBookProp({ s, now });
    if (bp) bookProps.push({ ...base, list: 'book_prop', ...bp });
    // Outlier books on this player and stat: accuracy weights only where the
    // stat's weighted consensus passed its held-out test (book-accuracy.mjs).
    if (outlier) {
      const o = outlierPlayerBets({ sport, s, stat, model, weights: bookAccuracy?.recal?.[stat]?.weighted_consensus || null, now, playerId: pid });
      addDiag(odiag, o.diag);
      for (const b of o.bets) outliers0.push({ ...base, list: 'outlier_book', ...b, ...(inj ? { injury: inj } : {}), tier: outlierTierOf(b),
        label: outlierLabel(b, base), why: outlierWhy(b, { player_name: base.player_name, stat_label: base.stat_label, injury: inj }) });
    }
  }
  // Player lines: tier first, then the score, then the chance; one per player, two per game.
  const tierRank = { clears: 0, best_of_today: 1 };
  const perPlayer = new Set(), perGame = new Map();
  for (const p of players0.filter((x) => x.tier).sort((a, b) => tierRank[a.tier] - tierRank[b.tier] || b.score - a.score || b.chance - a.chance)) {
    if (out.lists.player.length >= L.players) break;
    if (perPlayer.has(p.player_id) || (perGame.get(p.game_id) || 0) >= L.perGame) continue;
    perPlayer.add(p.player_id); perGame.set(p.game_id, (perGame.get(p.game_id) || 0) + 1);
    const { sd, parts, ...rest } = p;
    out.lists.player.push({ ...rest, points: parts, label: `${p.player_name} ${p.side === 'over' ? 'Over' : 'Under'} ${p.line} ${p.stat_short}` });
  }
  out.counts.player_lines_ranked = players0.length;
  // Grade board, player lines: every ranked line in the list's own order
  // (tier, score, chance), untiered lines after the tiered ones.
  const board = { version: GRADE_BOARD_VERSION, player: [], moneyline: [] };
  {
    const order = players0.slice().sort((a, b) => (a.tier ? tierRank[a.tier] : 2) - (b.tier ? tierRank[b.tier] : 2) || b.score - a.score || b.chance - a.chance);
    const at = new Map();
    order.forEach((p, i) => {
      const row = { game_id: p.game_id, player_id: p.player_id, stat: p.stat, side: p.side, line: p.line, chance: p.chance, books: p.book_count, score: p.score, rank: i + 1, fifth: fifthOf(i, order.length), grade: gradeLetter('player', p.chance, p.book_count) };
      board.player.push(row);
      at.set(p.game_id + '|' + p.player_id + '|' + p.stat, row);
    });
    for (const p of out.lists.player) {
      const row = at.get(p.game_id + '|' + p.player_id + '|' + p.stat);
      if (row) Object.assign(p, { grade: row.grade, rank: row.rank, rank_of: order.length });
    }
  }
  for (const list of ['goblin', 'demon']) {
    const seen = new Set();
    for (const a of alts.filter((x) => x.list === list).sort((x, y) => (x.injury ? 1 : 0) - (y.injury ? 1 : 0) || y.chance - x.chance)) {
      if (out.lists[list].length >= (list === 'goblin' ? L.goblins : L.demons)) break;
      if (seen.has(a.player_id)) continue;
      seen.add(a.player_id);
      if (a.injury) a.why.push(`Listed ${a.injury.status} on the injury report.`);
      out.lists[list].push({ ...a, label: `${a.player_name} Over ${a.line} ${a.stat_short} (${list === 'goblin' ? 'Goblin' : 'Demon'})` });
    }
    out.counts[list + '_lines_ranked'] = alts.filter((x) => x.list === list).length;
  }
  {
    const seen = new Set();
    for (const b of bookProps.sort((x, y) => (x.stale_risk - y.stale_risk) || y.edge - x.edge)) {
      if (out.lists.book_prop.length >= L.bookProps) break;
      if (seen.has(b.player_id)) continue;
      seen.add(b.player_id);
      const tier = b.edge >= L.fairEdge && !b.stale_risk ? 'better_than_fair' : 'best_price';
      const why = [`${b.side === 'over' ? 'Over' : 'Under'} ${b.line} at ${am(b.price)} (${bookName(b.book)}${feeWords(b)}). The other ${b.book_count - 1} books' fair chance is ${pc(b.fair)}, so $1 there returns ${b.edge >= 0 ? '+' : ''}${(b.edge * 100).toFixed(1)}% at fair.`];
      if (b.stale_risk) why.push(`${bookName(b.book)} has not changed this line for 2+ hours while other books moved: check it is still up.`);
      out.lists.book_prop.push({ ...b, tier, book_name: bookName(b.book), label: `${b.player_name} ${b.side === 'over' ? 'Over' : 'Under'} ${b.line} ${b.stat_short} at ${bookName(b.book)}`, why });
    }
    out.counts.book_props_ranked = bookProps.length;
  }
  // Game lines.
  for (const g of ahead) {
    const gb = file?.game_books?.[String(g.game_id)];
    if (!gb) continue;
    const gameLines = lastOf(file?.games?.[String(g.game_id)]);
    const lines = gameLines && isNum(gameLines[1]) && isNum(gameLines[2]) ? { total: gameLines[1], home_margin: gameLines[2], source: 'sportsbooks', book: { ...(isNum(gameLines[3]) ? { home_win: gameLines[3] } : {}), ...(isNum(gameLines[4]) ? { draw: gameLines[4] } : {}) } } : (g.lines || null);
    const full = { ...g, sport, ...(lines ? { lines } : {}) };
    let fc = null;
    try { fc = teamModel ? forecastGame(teamModel, full, { rest: restDaysFor(allGames || games, g) }) : null; } catch { fc = null; }
    const venueRow = venueRec?.games?.[String(g.game_id)] || null;
    const ml = rankMoneyline({ sport, game: full, gb, venueRow, venueRec, fc, teamModel, now });
    if (ml) out.lists.moneyline.push(ml);
    for (const kind of ['spread', 'total']) {
      const r = rankGameLine({ sport, kind, game: full, gb, venueRow, venueRec, fc, teamModel, now });
      if (r) out.lists[kind].push(r);
    }
    if (outlier) {
      const o = outlierGameBets({ sport, game: full, gb, fc, teamModel });
      addDiag(odiag, o.diag);
      const base = { game_id: g.game_id, matchup: U(g.away_team) + ' @ ' + U(g.home_team), start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}) };
      for (const b of o.bets) outliers0.push({ ...base, list: 'outlier_book', ...b, tier: outlierTierOf(b), label: outlierLabel(b), why: outlierWhy(b) });
    }
  }
  // Outlier books: fresh priced bets first, then the return at the consensus
  // chance; one per player and one per game for each kind of game line.
  if (outlier) {
    const seen = new Set();
    for (const b of outliers0.sort((a, z) => OUTLIER_TIERS[a.tier] - OUTLIER_TIERS[z.tier] || (a.injury ? 1 : 0) - (z.injury ? 1 : 0) || z.edge - a.edge)) {
      if (out.lists.outlier_book.length >= L.outliers) break;
      const key = b.kind === 'player' ? 'p|' + b.player_id : 'g|' + b.game_id + '|' + b.kind;
      if (seen.has(key)) continue;
      seen.add(key);
      out.lists.outlier_book.push(b);
    }
    out.counts.outlier_bets_found = outliers0.length;
    out.counts.outlier = odiag;
    out.outlier_book = { version: OUTLIER_BOOK_VERSION, gap: { player: { units: OUTLIER_BET.units, share: OUTLIER_BET.share }, game: OUTLIER_BET.game }, curve_widen: OUTLIER_BET.curveWiden,
      weighted_stats: Object.entries(bookAccuracy?.recal || {}).filter(([, r]) => r?.weighted_consensus?.passes).map(([k]) => k) };
  }
  // Grade board, moneylines: each side of every game at its best price,
  // ranked across the day by the return at the other books' fair chance.
  {
    const sides = [];
    for (const ml of out.lists.moneyline) for (const o of ml.outcomes || []) {
      if (!isNum(o.edge) || !isNum(o.fair)) continue;
      sides.push({ game_id: ml.game_id, team: o.team, book: o.book, price: o.price, ...feeFields(o), fair: o.fair, edge: o.edge, ...(o.stale_risk ? { stale_risk: true } : {}) });
    }
    sides.sort((a, b) => b.edge - a.edge);
    sides.forEach((r, i) => { r.rank = i + 1; r.fifth = fifthOf(i, sides.length); r.grade = gradeLetter('moneyline', r.edge); });
    board.moneyline = sides;
    for (const ml of out.lists.moneyline) {
      const row = sides.find((r) => r.game_id === ml.game_id && r.team === ml.team && r.book === ml.book);
      Object.assign(ml, { grade: gradeLetter('moneyline', ml.edge), ...(row ? { rank: row.rank, rank_of: sides.length } : {}) });
    }
  }
  out.board = board;
  out.counts.board = { player: board.player.length, moneyline: board.moneyline.length };
  const gameTier = { better_than_fair: 0, model_lean: 1, best_price: 2 };
  for (const k of ['moneyline', 'spread', 'total']) out.lists[k].sort((a, b) => gameTier[a.tier] - gameTier[b.tier] || b.edge - a.edge);
  if (weatherRec && WEATHER_SPORTS.includes(sport)) out.counts.weather_tagged = tagWeather(out, { sport, byGame, weatherRec, now });
  out.venues = venueRec ? { fetched_utc: venueRec.fetched_utc || null, fresh: !!venueFresh(venueRec, now) } : null;
  out.record = record ? recordSummary(record) : null;
  out.headline = headlineOf(out);
  return out;
}

// Game-day weather (lib/sports/weather-splits.mjs, 2026-12-11): a tag and a
// reason on every listed bet in a wet, snowy, windy or cold outdoor game.
// Context only: no rank, tier or chance changes.
export function tagWeather(out, { sport, byGame, weatherRec, now }) {
  const tags = new Map();
  const tagOf = (gid) => {
    const k = String(gid);
    if (!tags.has(k)) { const g = byGame.get(k); tags.set(k, g ? weatherTag(gameWeatherView({ sport, game: g, rec: weatherRec, now })) : null); }
    return tags.get(k);
  };
  let n = 0;
  for (const list of Object.values(out.lists)) for (const b of list) {
    const t = b.game_id != null ? tagOf(b.game_id) : null;
    if (!t) continue;
    b.weather = t;
    const gameLine = b.list === 'total' || (b.list === 'outlier_book' && b.kind === 'total');
    const why = `Game-day weather: ${t.text}.` + (gameLine && t.adjusted_total != null ? ` Rain games since 2010 finished under the closing total; the weather-adjusted total is ${t.adjusted_total} (a history read, not a pick).` : ' See the game\u2019s Weather for how both teams and their players did in games like it.');
    if (Array.isArray(b.why)) b.why.push(why); else b.why = [why];
    n++;
  }
  return n;
}

function headlineOf(s) {
  const n = s.lists.player.filter((p) => p.tier === 'clears').length;
  const fair = ['moneyline', 'spread', 'total', 'book_prop'].reduce((a, k) => a + s.lists[k].filter((x) => x.tier === 'better_than_fair').length, 0);
  if (!s.games) return 'No game left to rank on this day.';
  const parts = [];
  const ob = (s.lists.outlier_book || []).length;
  parts.push(n ? `${n} PrizePicks line${n === 1 ? '' : 's'} where even the lowest of 3+ books clears the 57.7% break-even.` : 'No PrizePicks line where the lowest of 3+ books clears the 57.7% break-even; the list shows the best of today.');
  parts.push(fair ? `${fair} game or player price${fair === 1 ? '' : 's'} better than the other books' fair chance.` : 'No book price beats the other books’ fair chance by 1%+.');
  if (ob) parts.push(`${ob} outlier-book bet${ob === 1 ? '' : 's'}: one book far from the rest while our model sides with the rest.`);
  return parts.join(' ');
}

// ---- share text ----------------------------------------------------------------------

export function bestBetsText(s, { lists = ['player', 'moneyline', 'goblin', 'book_prop', 'spread', 'total', 'outlier_book'] } = {}) {
  if (!s) return '';
  const lines = [`${String(s.sport).toUpperCase()} best bets for ${s.date}`, s.headline];
  const name = { player: 'PrizePicks lines', goblin: 'Goblin lines', demon: 'Demon lines', book_prop: 'Sportsbook player props', moneyline: 'Moneylines', spread: 'Spreads', total: 'Totals', outlier_book: 'Outlier-book bets' };
  const TIER = { clears: 'clears break-even', best_of_today: 'best of today', better_than_fair: 'better than fair', model_lean: 'model lean', best_price: 'best price', price_assumed: 'price assumed', check_line: 'check the line' };
  for (const k of lists) {
    const list = s.lists?.[k] || [];
    if (!list.length) continue;
    lines.push('', name[k] + ':');
    list.slice(0, k === 'player' ? 10 : 5).forEach((p, i) => {
      lines.push(`${i + 1}. ${p.label}${p.tier ? ' [' + TIER[p.tier] + ']' : ''}${p.matchup ? ' (' + p.matchup + ')' : ''}`);
      // The saved paragraph sums up every reason; else the first reason.
      if (p.ai_note?.text) lines.push('   ' + p.ai_note.text);
      else if (p.why?.[0]) lines.push('   ' + p.why[0]);
    });
  }
  if (s.record?.verdict) lines.push('', s.record.verdict);
  if (s.record?.outlier_book?.verdict && lists.includes('outlier_book') && (s.lists?.outlier_book || []).length) lines.push(s.record.outlier_book.verdict + (s.record.outlier_book.chance_check?.note ? ' ' + s.record.outlier_book.chance_check.note : ''));
  if (s.ai_notes?.attached) lines.push('', 'Short paragraphs are AI-written summaries of the numbers (Claude Haiku).');
  lines.push('', `Research from posted prices and stored stats, not a guarantee.${[s.record, s.record?.outlier_book].some((r) => r?.edge === 'proven') ? '' : ' No list has a proven edge yet.'} Check your app before you bet, and only bet what you can afford to lose.`);
  return lines.join('\n');
}

// ---- loading, freezing, grading ------------------------------------------------------------

async function storedDayGames(load, sport, date, status) {
  const seasons = new Set();
  const y = Number(date.slice(0, 4));
  for (const s of [y - 1, y, y + 1]) seasons.add(s);
  for (const s of status?.seasons || []) if (Number.isInteger(s)) seasons.add(s);
  const all = [];
  for (const season of seasons) {
    const rec = await load('games', { sport, season }).catch(() => null);
    for (const g of rec?.games || []) all.push(g);
  }
  return { day: all.filter((g) => g.local_date === date || localDate(Date.parse(g.start_utc), 'America/New_York') === date), all };
}

// The first ET date after `day` (at most 10 days on) with a stored game that
// has not started, or null.
export function nextGameDay(all, day, now = Date.now()) {
  const until = new Date(Date.parse(day + 'T12:00:00Z') + 10 * 864e5).toISOString().slice(0, 10);
  let best = null;
  for (const g of all || []) {
    if (!g || ['final', 'canceled', 'postponed'].includes(g.status)) continue;
    const t = Date.parse(g.start_utc);
    if (!Number.isFinite(t) || t <= now) continue;
    const d = localDate(t, 'America/New_York');
    if (d > day && d <= until && (!best || d < best)) best = d;
  }
  return best;
}

// The read for the route, the MCP and the freeze. `load` is a recordLoader;
// `injuries` the injury feed ({ reports }) or null (then none are applied).
export async function bestBetsView({ load, store = null, sport, date = null, now = Date.now(), env = process.env, injuries = null, limits = {}, board = false }) {
  if (!bestBetsOn(env)) return { version: BEST_BETS_VERSION, sport, state: 'off', message: 'The best-bets summary is switched off (SPORTS_BEST_BETS).' };
  const day = date || localDate(now, 'America/New_York');
  const status = await load('status', { sport }).catch(() => null);
  const { day: games, all } = await storedDayGames(load, sport, day, status);
  const outlier = outlierBookOn(env);
  const [file, model, teamModel, people, venueRec, sleeperRec, record, bookAccuracy, weatherRec] = await Promise.all([
    store ? loadLineHistory(store, sport, day) : null,
    load('model', { sport }).catch(() => null), load('team-model', { sport }).catch(() => null), load('players', { sport }).catch(() => null),
    load('venue-games', { sport }).catch(() => null),
    SLEEPER_SPORTS.includes(sport) && sleeperOn(env) ? load('sleeper', { sport }).catch(() => null) : null,
    load('best-bets-record', { sport }).catch(() => null),
    outlier ? load('book-accuracy', { sport }).catch(() => null) : null,
    WEATHER_SPORTS.includes(sport) && weatherOn(env) ? load('weather', { sport }).catch(() => null) : null,
  ]);
  const reports = (injuries?.reports || []).map((r) => ({ ...r, code: teamCode(r.team, sport) || r.team }));
  const out = buildBestBets({ sport, date: day, now, games, allGames: all, file, model, teamModel, players: people?.players || [], reports, venueRec, sleeperRec, record, limits, bookAccuracy, outlier, weatherRec });
  // The props scan's saved Haiku paragraph on each item whose facts still
  // match (lib/sports/ai-notes.mjs, 2026-12-10); read only, no AI here.
  attachBestBetNotes(out, aiNotesOn(env) ? await loadNotes(load, sport) : null, { env });
  // The whole grade board is for the freeze only; readers get each listed
  // pick's grade and rank, and the board's graded record under record.board.
  if (!board) delete out.board;
  const view = { ...out, state: 'ok', injuries: injuries ? injuries.state || 'ok' : 'not_read', status_utc: status?.last_success_utc || null };
  // No game left on the day (NFL from Tuesday to Thursday): the next ET date
  // with a stored game still to start, within 10 days, so the page can open
  // that day's list (Dec 16 check, 2026-12-23).
  if (!out.games) { const next = nextGameDay(all, day, now); if (next) view.next_day = next; }
  // When each ranked game starts (not listed): the props scan's saved copy
  // is served only while none has (lib/sports/mcp-slate.mjs).
  Object.defineProperty(view, 'starts', { value: games.filter((g) => g && g.status !== 'final' && g.status !== 'canceled' && g.status !== 'postponed' && Date.parse(g.start_utc) > now).map((g) => g.start_utc) });
  return view;
}

// Include only the compact standard-player list on the NBA Games board.
// Keep server order and all ten rows so a game start or team filter can
// remove a row without promoting an unrelated, unranked per-game prop.
export function nbaRankedPlayers(summary) {
  if (summary?.state !== 'ok' || summary.sport !== 'nba' || !Array.isArray(summary.lists?.player)) return null;
  const { date, generated_utc, injuries } = summary;
  const player = summary.lists.player.map(({ game_id, start_utc, player_id, player_name, team, stat, side, line, tier, injury }) =>
    ({ game_id, start_utc, player_id, player_name, team, stat, side, line, tier, ...(injury?.status ? { injury: { status: injury.status } } : {}) }));
  return { date, generated_utc, injuries, lists: { player } };
}

// Freeze (the props scan): the first copy of the day after 10 AM ET and the
// last copy before each game, in <sport>/best-bets.json. Best effort.
export function foldFreeze(prior, summary, { now = Date.now(), keepDays = BEST_BETS.keepDays } = {}) {
  const rec = prior && typeof prior === 'object' && prior.days && typeof prior.days === 'object' ? prior : { version: BEST_BETS_VERSION, sport: summary.sport, days: {} };
  const date = summary.date;
  const day = rec.days[date] || (rec.days[date] = { games: {} });
  const compact = (p) => compactPick(p);
  const picks = Object.values(summary.lists).flat().map(compact);
  const etHour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(now)));
  let first = false;
  if (!day.first && localDate(now, 'America/New_York') === date && etHour >= 10 && picks.length) { day.first = { at: summary.generated_utc, picks }; first = true; }
  let games = 0;
  for (const gid of new Set(picks.map((p) => p.game_id))) {
    day.games[gid] = { at: summary.generated_utc, picks: picks.filter((p) => p.game_id === gid) };
    games++;
  }
  const cut = new Date(now - keepDays * 86400000).toISOString().slice(0, 10);
  for (const d of Object.keys(rec.days)) if (d < cut) delete rec.days[d];
  rec.version = BEST_BETS_VERSION; rec.updated_utc = new Date(now).toISOString();
  return { rec, first, games };
}
export function compactPick(p) {
  // `rules`: the ranking rules this pick was made under (BEST_BETS_RULES).
  const o = { list: p.list, tier: p.tier || null, rules: BEST_BETS_RULES, game_id: p.game_id, start_utc: p.start_utc };
  for (const k of ['kind', 'player_id', 'stat', 'side', 'line', 'team', 'book', 'price', 'shown_price', 'price_kind', 'price_assumed', 'chance', 'push', 'chance_source', 'need', 'consensus', 'lowest', 'book_count', 'score', 'fair', 'edge', 'stale_risk', 'paused_tier']) if (p[k] != null) o[k] = p[k];
  if (p.evidence) o.evidence = p.evidence;
  if (p.weather?.level) o.weather = p.weather.level;
  if (p.model?.lean != null) o.model_lean = p.model.lean;
  return o;
}
export function foldBoard(prior, summary, { now = Date.now(), keepDays = GRADE_BOARD.keepDays } = {}) {
  const rec = prior && typeof prior === 'object' && prior.days && typeof prior.days === 'object' ? prior : { version: GRADE_BOARD_VERSION, sport: summary.sport, days: {} };
  const b = summary.board;
  let games = 0;
  if (b && summary.date) {
    const day = rec.days[summary.date] || (rec.days[summary.date] = { games: {} });
    const gids = new Set([...(b.player || []), ...(b.moneyline || [])].map((r) => String(r.game_id)));
    for (const gid of gids) {
      day.games[gid] = { at: summary.generated_utc, v: b.version || GRADE_BOARD_VERSION, player: (b.player || []).filter((r) => String(r.game_id) === gid), moneyline: (b.moneyline || []).filter((r) => String(r.game_id) === gid) };
      games++;
    }
  }
  const cut = new Date(now - keepDays * 86400000).toISOString().slice(0, 10);
  for (const d of Object.keys(rec.days)) if (d < cut) delete rec.days[d];
  rec.version = GRADE_BOARD_VERSION; rec.updated_utc = new Date(now).toISOString();
  return { rec, games };
}
export async function freezeBestBets({ store, load, sport, now = Date.now(), env = process.env, injuries = null }) {
  if (!bestBetsOn(env)) return { state: 'off' };
  if (store?.backend !== 'r2' || typeof store.withLease !== 'function') return { state: 'skipped' };
  try {
    const full = await bestBetsView({ load, store, sport, now, env, injuries, board: true });
    if (full.state !== 'ok') return { state: full.state };
    const { board, ...summary } = full;
    const key = sportsKey('best-bets', { sport });
    let result = { state: 'ok', first: false, games: 0, picks: Object.values(summary.lists).reduce((a, l) => a + l.length, 0) };
    // Nothing ranked (no game today, or no lines yet): nothing to freeze, no write.
    if (!result.picks) return { ...result, summary };
    const leased = await store.withLease('sports-best-bets-' + sport, async (guard) => {
      const prior = await readSportsJson(store, key).catch(() => null);
      const { rec, first, games } = foldFreeze(prior, summary, { now });
      guard();
      await writeSportsJson(store, key, { schema_version: 1, ...rec });
      result = { ...result, first, games };
      // The grade board's last copy before each game (its own file: every
      // ranked line, a few hundred rows a slate, kept GRADE_BOARD.keepDays).
      if (board && (board.player.length || board.moneyline.length)) {
        const bkey = sportsKey('best-bets-board', { sport });
        const priorBoard = await readSportsJson(store, bkey).catch(() => null);
        const fb = foldBoard(priorBoard, { ...summary, board }, { now });
        guard();
        await writeSportsJson(store, bkey, { schema_version: 1, ...fb.rec });
        result = { ...result, board_games: fb.games, board_rows: board.player.length + board.moneyline.length };
      }
    });
    if (leased?.busy) return { state: 'busy', summary };
    // The summary rides along for the scan's reason paragraphs (never logged).
    return { ...result, summary };
  } catch (err) {
    return { state: 'unavailable', error: String(err?.message || 'error').slice(0, 80) };
  }
}

// Grade (the data job): every frozen pick of a finished day against the
// final stats and scores. Keeps one row per copy (first / last) and pick.
// `stored` (storedGames): null while a player's stats may still be on their
// way (late-stats.mjs); without it a missing row is a void, as before.
const isPlayerPick = (p) => ['player', 'goblin', 'demon', 'book_prop'].includes(p.list) || (p.list === 'outlier_book' && p.kind === 'player');
export function gradePick(p, { game, row, stored = null, sport = null, now = Date.now() }) {
  if (!game || game.status !== 'final') return null;
  if (isPlayerPick(p)) {
    const s = stored ? settledStat({ sport, game, row, stat: p.stat, stored, now }) : null;
    if (s?.state === 'wait') return null;
    const v = s ? s.value ?? null : row ? statValue(row, p.stat) : null;
    if (!isNum(v)) return 'void';
    const r = v > p.line ? 'win' : v < p.line ? 'loss' : 'push';
    return p.side === 'under' ? (r === 'win' ? 'loss' : r === 'loss' ? 'win' : r) : r;
  }
  const market = p.list === 'outlier_book' ? p.kind : p.list;
  const leg = market === 'moneyline' ? { market: 'moneyline', team: p.team } : market === 'spread' ? { market: 'spread', team: p.team, line: p.line } : { market: 'total', side: p.side, line: p.line };
  return teamLegResult({ ...leg, sport: game.sport }, game) || 'void';
}
// Outlier-book rows add their kind and book (two books can both sit far off).
const pickId = (date, copy, p) => [date, copy, p.list, p.game_id, p.player_id || p.team || '', p.stat || '', p.side || '', p.line ?? ''].join('|') + (p.list === 'outlier_book' ? '|' + (p.kind || '') + '|' + (p.book || '') : '');
// The pick an entry's id names (enough of it to grade it again).
const pickOfId = (id) => {
  const [, , list, game_id, who, stat, side, line, kind = null, book = null] = String(id || '').split('|');
  return { list, game_id, player_id: who, team: who, stat, side, line: line === '' || line == null ? null : Number(line), kind, book };
};

// ---- closing-line value (2026-12-22) ----------------------------------------------
// Did the market move toward a frozen pick before its game? Read when the
// data job grades it, from the stored line history (no new request, no AI),
// with one measure taken twice, at the time the copy was frozen and at the
// start, so the two compare like for like:
//   - player lines (PrizePicks, Goblin / Demon, book props, outlier player
//     bets): the median of the sportsbooks' no-vig chance for our side at our
//     line, each book moved to our line on its own curve as the ranking does
//     (the curve's width from the frozen line, so both reads share it); a
//     book prop or an outlier bet leaves its own book out;
//   - moneylines: the other books' median no-vig chance for our side;
//   - spreads and totals: the books' consensus landing spot priced at our
//     number, a push left out.
// `pts`: the closing line against ours in our favor (PrizePicks' standard
// line, the book's own line, the books' median game line); none for Goblin /
// Demon lines and moneylines. `ret`: the return per $1 at the closing chance
// for a priced pick (a book's own price, never an assumed -110). `age`:
// minutes from the newest step of any of the game's lines at or before the
// start to the start: a close older than CLV.staleMin (the scans stopped
// early, or nothing moved) is kept on the entry but left out of the counts.
// Since 2026-12-28 (bb-clv-2) the close reads each book's exact last price
// (closing-prices.mjs) where the day has them. When any book was read within
// CLV.exactMin minutes of the start only those books count, `exact` is 1 and
// `age` is how long before the start they were read; a priced bet also keeps
// its own book's last line and price on our side (`own_line`, `own_price`).
// Without it the read is the stored steps, as before.
export const CLV = Object.freeze({ version: 'bb-clv-2', staleMin: 240, even: 0.005, maxDates: 8, exactMin: 45, exactGoal: 300 });
const PLAYER_LISTS = ['player', 'goblin', 'demon', 'book_prop'];
const stepBefore = (pts, ms) => { let out = null; for (const p of pts || []) { if (Date.parse(p[0]) <= ms) out = p; else break; } return out; };
const cutSteps = (m, ms) => Object.fromEntries(Object.entries(m || {}).map(([k, pts]) => [k, (pts || []).filter((p) => Date.parse(p[0]) <= ms)]));
// The newest step of any of a game's lines at or before its start (memoised per file).
const gameAges = new WeakMap();
function closeAge(file, gid, startMs) {
  let memo = gameAges.get(file);
  if (!memo) gameAges.set(file, (memo = new Map()));
  if (memo.has(gid)) return memo.get(gid);
  let newest = null;
  const note = (pts) => { const p = stepBefore(pts, startMs); const t = p ? Date.parse(p[0]) : NaN; if (isNum(t) && (newest == null || t > newest)) newest = t; };
  const prefix = gid + '|';
  for (const [k, s] of Object.entries(file.series || {})) {
    if (!k.startsWith(prefix)) continue;
    note(s.pp);
    for (const pts of Object.values(s.bk || {})) note(pts);
  }
  note(file.games?.[gid]);
  for (const pts of Object.values(file.game_books?.[gid] || {})) note(pts);
  const age = newest == null ? null : Math.round((startMs - newest) / 60000);
  memo.set(gid, age);
  return age;
}
function playerChanceAt(bk, ms, { line, side, sd, skip }) {
  const ch = [];
  for (const [book, pts] of Object.entries(bk || {})) {
    if (book === skip) continue;
    const p = stepBefore(pts, ms);
    if (!p || !isNum(p[1]) || !(p[4] > 0 && p[4] < 1)) continue;
    const over = overAt({ line: p[1], p: p[4] }, line, sd);
    if (isNum(over)) ch.push(side === 'under' ? 1 - over : over);
  }
  return ch.length ? { chance: median(ch), n: ch.length } : null;
}
function moneylineChanceAt(gb, ms, { sport, who, skip }) {
  const i = who === 'home' ? 0 : who === 'away' ? 1 : 2;
  const v = mlRows(cutSteps(gb, ms), DRAW_SPORTS.includes(sport)).filter((r) => r.book !== skip).map((r) => r.nv[i]).filter(isNum);
  return v.length ? { chance: median(v), win: median(v), lose: 1 - median(v), n: v.length } : null;
}
function gameLineChanceAt(gb, ms, { kind, homeLine, wantOver, curve }) {
  const rows = lineRows(cutSteps(gb, ms), kind);
  if (!rows.length) return null;
  const landing = median(rows.map((r) => centerFor({ ...curve, line: r.line, p: r.p })));
  const c = isNum(landing) ? lineChances({ ...curve, center: landing, line: homeLine }) : null;
  if (!c) return null;
  const win = wantOver ? c.over : c.under, lose = wantOver ? c.under : c.over;
  return { chance: win + lose > 0 ? win / (win + lose) : null, win, lose, main: median(rows.map((r) => r.line)), n: rows.length };
}
// The same read at the start, off the exact closing rows (`close`, by book)
// where the scan kept them. When the books the read needs were read within
// CLV.exactMin minutes of the start, only those books count (`exact`);
// otherwise each book's newest row or step, as before. `at`: when the books
// used were read (the oldest of an exact read, the newest otherwise).
function chanceAtStart(read, steps, close, ms, opts, game) {
  if (!close) return read(steps, ms, opts);
  const all = Object.keys({ ...steps, ...close }).map((book) => [book, closingRow(steps?.[book], close[book], ms, { game })]).filter(([, r]) => r);
  const rowsOf = (list) => Object.fromEntries(list.map(([book, r]) => [book, [r.row]]));
  const live = all.filter(([book, r]) => r.exact && book !== opts.skip && ms - r.at <= CLV.exactMin * 60000);
  const got = live.length ? read(rowsOf(live), ms, opts) : null;
  if (got && isNum(got.chance)) return { ...got, exact: true, at: Math.min(...live.map(([, r]) => r.at)) };
  const seen = all.filter(([, r]) => r.exact).map(([, r]) => r.at), was = read(rowsOf(all), ms, opts);
  return was && seen.length ? { ...was, at: Math.max(...seen) } : was;
}
// A book's own closing line and price on our side, when it was read within
// CLV.exactMin of the start: { own_line?, own_price? } (American, before any fee).
function ownClose(row, ms, { game, line, price }) {
  const r = row ? closingRow(null, row, ms, { game }) : null;
  if (!r || ms - r.at > CLV.exactMin * 60000) return {};
  const l = line(r.row), a = price(r.row);
  return { ...(isNum(l) ? { own_line: l } : {}), ...(isNum(a) && Math.abs(a) >= 100 ? { own_price: a } : {}) };
}
// One pick's closing read, or null when its line history is missing.
// `at`: when the copy was frozen; `game`: the stored game (start, teams).
export function closingRead(p, { file, game, sport, at = null, model = null, teamModel = null }) {
  if (!file || !game || !p) return null;
  const gid = String(p.game_id), start = Date.parse(game.start_utc || p.start_utc);
  if (!isNum(start)) return null;
  const then = at ? Date.parse(at) : NaN, thenMs = isNum(then) && then < start ? then : null;
  const list = p.list === 'outlier_book' ? (p.kind === 'player' ? 'outlier_player' : p.kind) : p.list;
  const closeGame = file.closing_prices?.games?.[gid] || null;
  let a = null, b = null, pts = null, dec = null, own2 = {};
  if (PLAYER_LISTS.includes(list) || list === 'outlier_player') {
    const s = file.series?.[gid + '|' + p.player_id + '|' + p.stat];
    if (!s || !isNum(p.line)) return null;
    const sd = spreadFor(model, sport, p.stat, p.line).sd;
    if (!(sd > 0)) return null;
    const skip = list === 'book_prop' || list === 'outlier_player' ? p.book : null;
    const opts = { line: p.line, side: p.side, sd, skip }, close = closeGame?.players?.[p.player_id + '|' + p.stat] || null;
    a = thenMs != null ? playerChanceAt(s.bk, thenMs, opts) : null;
    b = chanceAtStart(playerChanceAt, s.bk, close?.bk, start, opts, false);
    // The closing line on the pick's own board: PrizePicks' standard line,
    // or the book's own (a Goblin / Demon line has none to compare).
    const bookRow = close?.bk?.[p.book] || close?.xb?.[p.book] || null;
    const own = list === 'player' || (list === 'outlier_player' && p.book === 'prizepicks') ? stepBefore(s.pp, start)
      : list === 'book_prop' || list === 'outlier_player' ? closingRow(s.bk?.[p.book] || s.xb?.[p.book], bookRow, start)?.row : null;
    if (skip) own2 = ownClose(bookRow, start, { game: false, line: (r) => r[1], price: (r) => r[p.side === 'under' ? 3 : 2] });
    if (own && isNum(own[1])) pts = r1((p.side === 'under' ? -1 : 1) * (own[1] - p.line));
    if ((list === 'book_prop' || list === 'outlier_player') && !p.price_assumed && p.price_kind !== 'pickem') dec = decOf(p.price);
  } else if (['moneyline', 'spread', 'total'].includes(list)) {
    const gb = file.game_books?.[gid];
    if (!gb) return null;
    const home = U(p.team) === U(game.home_team), away = U(p.team) === U(game.away_team);
    if (list === 'moneyline') {
      const who = String(p.team).toLowerCase() === 'draw' ? 'draw' : home ? 'home' : away ? 'away' : null;
      if (!who) return null;
      const opts = { sport, who, skip: p.book };
      a = thenMs != null ? moneylineChanceAt(gb, thenMs, opts) : null;
      b = chanceAtStart(moneylineChanceAt, gb, closeGame?.lines, start, opts, true);
      own2 = ownClose(closeGame?.lines?.[p.book], start, { game: true, line: () => null, price: (r) => r[who === 'home' ? 6 : who === 'away' ? 7 : 8] });
    } else {
      if (!isNum(p.line) || (list === 'spread' && !home && !away)) return null;
      const sdKind = list === 'total' ? 'total' : 'margin';
      const sd = teamModel?.sd?.market?.[sdKind] || teamModel?.sd?.model?.[sdKind] || GAME_SD[sport]?.[sdKind];
      if (!(sd > 0)) return null;
      const curve = { sd, sport, kind: sdKind, weights: teamModel?.weights?.[sdKind] || null };
      // A home team at line L covers when the home margin lands above -L, an away team below L.
      const homeLine = list === 'total' ? p.line : home ? -p.line : p.line;
      const wantOver = list === 'total' ? p.side !== 'under' : home;
      const opts = { kind: list, homeLine, wantOver, curve };
      a = thenMs != null ? gameLineChanceAt(gb, thenMs, opts) : null;
      b = chanceAtStart(gameLineChanceAt, gb, closeGame?.lines, start, opts, true);
      own2 = ownClose(closeGame?.lines?.[p.book], start, { game: true, line: (r) => (list === 'total' ? r[1] : !isNum(r[3]) ? null : home ? 0 - r[3] : r[3]), price: (r) => r[list === 'total' ? (wantOver ? 9 : 10) : home ? 11 : 12] });
      if (b && isNum(b.main)) pts = r1(wantOver ? b.main - homeLine : homeLine - b.main);
    }
    if (!p.price_assumed) dec = decOf(p.price);
  } else return null;
  if (!b || !isNum(b.chance)) return null;
  const ret = dec ? (isNum(b.win) ? b.win * (dec - 1) - b.lose : b.chance * dec - 1) : null;
  // Minutes from the newest sign of life to the start: a kept step, or the
  // read of the closing rows used (an exact read: its own age).
  const readAge = isNum(b.at) ? Math.max(0, Math.round((start - b.at) / 60000)) : null, stepAge = b.exact ? null : closeAge(file, gid, start);
  const ages = [readAge, stepAge].filter(isNum), age = ages.length ? Math.min(...ages) : null;
  return { ...(a && isNum(a.chance) ? { then: r4(a.chance) } : {}), close: r4(b.chance), ...(isNum(pts) ? { pts } : {}), ...(isNum(ret) ? { ret: r4(ret) } : {}), n: b.n, ...(isNum(age) ? { age } : {}), ...(b.exact ? { exact: 1 } : {}), ...own2 };
}
// How a stored read counts: the chance move, beat / worse / even, and stale.
export function clvRead(c) {
  if (!c || !isNum(c.close)) return null;
  const move = isNum(c.then) ? r4(c.close - c.then) : null;
  const sign = isNum(move) ? (move > CLV.even ? 1 : move < -CLV.even ? -1 : 0) : isNum(c.pts) ? Math.sign(c.pts) : null;
  return { move, read: sign == null ? null : sign > 0 ? 'beat' : sign < 0 ? 'worse' : 'even', stale: !isNum(c.age) || c.age > CLV.staleMin };
}
// The dates whose line history a grading run needs: days with a frozen pick
// or board game not graded yet whose game is final (newest first, capped).
export function closingDates({ frozen, board, prior, games }) {
  const final = new Set((games || []).filter((g) => g?.status === 'final').map((g) => String(g.game_id)));
  const seen = new Set((prior?.entries || []).map((e) => e.id)), graded = prior?.board?.graded || {};
  const dates = new Set();
  for (const [date, day] of Object.entries(frozen?.days || {})) {
    const copies = [['first', day.first?.picks || []], ['last', Object.values(day.games || {}).flatMap((g) => g.picks || [])]];
    if (copies.some(([copy, picks]) => picks.some((p) => final.has(String(p.game_id)) && !seen.has(pickId(date, copy, p))))) dates.add(date);
  }
  for (const [date, day] of Object.entries(board?.days || {})) if (Object.keys(day?.games || {}).some((gid) => final.has(String(gid)) && !graded[date + '|' + gid])) dates.add(date);
  return [...dates].sort().reverse().slice(0, CLV.maxDates);
}
// The closing-line read over graded entries: per list, the last copy and the
// first copy apart (the first copy, frozen hours before the games, is the
// one a move can say most about).
function clvTally(list) {
  const rows = list.filter((e) => e.clv && isNum(e.clv.close));
  const fresh = rows.map((e) => ({ e, k: clvRead(e.clv) })).filter((x) => !x.k.stale);
  const count = (r) => fresh.filter((x) => x.k.read === r);
  const beat = count('beat'), worse = count('worse');
  const avg = (vals) => (vals.length ? r4(vals.reduce((a, v) => a + v, 0) / vals.length) : null);
  const moves = fresh.map((x) => x.k.move).filter(isNum), pts = fresh.map((x) => x.e.clv.pts).filter(isNum), rets = fresh.map((x) => x.e.clv.ret).filter(isNum);
  // Reads off each book's exact last price (CLV.exactMin), and what the priced
  // ones among them return at it: the figures a price list is judged on.
  const exact = fresh.filter((x) => x.e.clv.exact), exactRets = exact.map((x) => x.e.clv.ret).filter(isNum);
  const rate = (xs) => { const w = xs.filter((x) => x.e.result === 'win').length, l = xs.filter((x) => x.e.result === 'loss').length; return [w + l, w + l ? r3(w / (w + l)) : null]; };
  const [nb, wb] = rate(beat), [nw, ww] = rate(worse);
  return { n: fresh.length, too_early: rows.length - fresh.length, beat: beat.length, worse: worse.length, even: count('even').length,
    beat_rate: beat.length + worse.length ? r3(beat.length / (beat.length + worse.length)) : null, avg_move: avg(moves), avg_points: avg(pts),
    ...(rets.length ? { priced: rets.length, return_at_close: avg(rets) } : {}), ...(exact.length ? { exact: exact.length, ...(exactRets.length ? { exact_priced: exactRets.length, exact_return_at_close: avg(exactRets) } : {}) } : {}), decided_when_beat: nb, win_rate_when_beat: wb, decided_when_worse: nw, win_rate_when_worse: ww };
}
export function closingSummary(entries) {
  const all = (entries || []).filter((e) => e.clv);
  const by = (list) => { const m = {}; for (const e of list) (m[e.list] ||= []).push(e); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, clvTally(v)])); };
  const last = by(all.filter((e) => e.copy === 'last')), first = by(all.filter((e) => e.copy === 'first'));
  const pp = last.player;
  const signed = (v) => (v > 0 ? '+' : '') + (Math.round(v * 1000) / 10);
  const head = pp && pp.n ? `Closing line: of ${pp.n} PrizePicks line${pp.n === 1 ? '' : 's'} read at the start, the books' chance at our line moved our way on ${pp.beat} and against on ${pp.worse}${isNum(pp.avg_move) ? ` (average ${signed(pp.avg_move)} points of chance)` : ''}.`
    : 'Closing line: no PrizePicks line has a closing read yet.';
  const read = Object.values(last).reduce((a, v) => a + v.n, 0), exact = Object.values(last).reduce((a, v) => a + (v.exact || 0), 0);
  return { version: CLV.version, by_list: last, first_copy: first,
    note: head + ' Each pick is read twice, when its copy was frozen and at the start, from the stored line history; a close last seen more than 4 hours before the start is left out.'
      + (exact ? ` ${exact} of the ${read} closes are each book's exact last price, read within ${CLV.exactMin} minutes of the start; the rest use the last price stored before it.${last.book_prop?.exact_priced ? ` Sportsbook player props have ${last.book_prop.exact_priced} of the ${CLV.exactGoal} exact closes their price rule is judged on.` : ''}` : '')
      + ' A move toward us is evidence the pick was early, not proof of profit.' };
}

// What a priced bet was offered at, kept on its entry whether it won or lost
// (2026-12-28): the book, the American price, the gap over fair (`edge`, the
// return per $1 at the other books' chance) and whether the price was assumed.
const PRICED_LISTS = ['moneyline', 'spread', 'total', 'book_prop', 'outlier_book'];
const betFields = (p) => (!PRICED_LISTS.includes(p.list) ? {} : { ...(p.book ? { book: p.book } : {}), ...(isNum(p.price) ? { price: p.price } : {}), ...(p.price_assumed ? { price_assumed: true } : {}), ...(isNum(p.edge) ? { edge: p.edge } : {}) });
// `closing`: line-history files by ET date (closingDates) for the closing
// read, each with that day's closing prices as `closing_prices`; with none,
// entries are graded as before and carry no `clv`.
export function gradeBestBets({ frozen, prior = null, games = [], rows = [], now = Date.now(), board = null, closing = null, sport = null, model = null, teamModel = null }) {
  const byGame = new Map(games.map((g) => [String(g.game_id), g]));
  const rowIndex = new Map(rows.map((r) => [r.game_id + '|' + r.player_id, r]));
  const entries = Array.isArray(prior?.entries) ? prior.entries.slice() : [];
  const seen = new Map(entries.map((e, i) => [e.id, i]));
  const stored = storedGames(rows);
  let added = 0, filled = 0, regraded = 0;
  for (const [date, day] of Object.entries(frozen?.days || {})) {
    const copies = [['first', (day.first?.picks || []).map((p) => [p, day.first.at])], ['last', Object.values(day.games || {}).flatMap((g) => (g.picks || []).map((p) => [p, g.at]))]];
    const file = closing?.get?.(date) || null;
    for (const [copy, picks] of copies) for (const [p, at] of picks) {
      const id = pickId(date, copy, p);
      if (seen.has(id)) {
        // An entry graded before 2026-12-28 has no price or gap: filled in
        // from its own frozen copy while that is still kept (21 days).
        const e = entries[seen.get(id)], bet = e && !isNum(e.price) ? betFields(p) : {};
        if (isNum(bet.price)) { entries[seen.get(id)] = { ...e, ...bet }; filled++; }
        continue;
      }
      const game = byGame.get(String(p.game_id));
      const result = gradePick(p, { game, row: rowIndex.get(p.game_id + '|' + p.player_id) || null, stored, sport, now });
      if (!result) continue;
      const clv = file && result !== 'void' ? closingRead(p, { file, game, sport: sport || game.sport, at, model, teamModel }) : null;
      const dec = decOf(p.price);
      // The stated chance (a game line's push left out) and the rules it was
      // made under, so the record can say whether a list's chances held.
      const stated = isNum(p.chance) ? p.chance : isNum(p.fair) ? p.fair : null;
      entries.push({ id, date, copy, list: p.list, tier: p.tier, rules: p.rules || BEST_BETS_VERSION, result, ...(p.paused_tier ? { paused_tier: p.paused_tier } : {}), ...(p.evidence ? { evidence: p.evidence } : {}), ...(p.model_lean ? { model_lean: true } : {}),
        ...(p.list === 'outlier_book' ? { kind: p.kind || null, book: p.book || null, ...(isNum(p.need) ? { need: p.need } : {}), ...(isNum(p.chance) ? { chance: p.chance } : {}), ...(p.chance_source ? { chance_source: p.chance_source } : {}) }
          : { ...(isNum(stated) ? { chance: stated } : {}), ...(GAME_LISTS.includes(p.list) && p.book ? { book: p.book } : {}) }),
        ...betFields(p),
        ...(dec && !p.price_assumed && PRICED_LISTS.includes(p.list) ? { profit: result === 'win' ? r4(dec - 1) : result === 'loss' ? -1 : 0 } : {}),
        ...(clv ? { clv } : {}) });
      seen.set(id, entries.length - 1); added++;
    }
  }
  // A player pick left out as "did not play" before his stats landed (until
  // 2026-12-31) is graded again once they have, from the entry itself, so it
  // does not need its frozen copy. Nothing else on the entry changes.
  for (const [i, e] of entries.entries()) {
    const p = e.result === 'void' ? pickOfId(e.id) : null;
    if (!p || !isPlayerPick(p)) continue;
    const result = gradePick(p, { game: byGame.get(p.game_id), row: rowIndex.get(p.game_id + '|' + p.player_id) || null, stored, sport, now });
    if (!['win', 'loss', 'push'].includes(result)) continue;
    const { profit: _was, ...rest } = e, dec = decOf(e.price);
    entries[i] = { ...rest, result, ...(dec && !e.price_assumed && PRICED_LISTS.includes(e.list) ? { profit: result === 'win' ? r4(dec - 1) : result === 'loss' ? -1 : 0 } : {}), regraded_utc: new Date(now).toISOString() };
    regraded++;
  }
  const kept = entries.sort((a, b) => a.date.localeCompare(b.date)).slice(-BEST_BETS.gradeKeep);
  const record = { version: BEST_BETS_VERSION, updated_utc: new Date(now).toISOString(), entries: kept };
  const gb = gradeBoard({ frozen: board, prior: prior?.board || null, byGame, rowIndex, now, closing, sport, model, teamModel, stored });
  if (gb.board) record.board = gb.board;
  record.summary = recordSummary(record);
  return { record, added, filled, regraded, board_added: gb.added, board_waiting: gb.waiting };
}

// The grade board's graded record: per day, per kind, a tally for each
// grade and each ranking fifth (counts and sums only, never the rows).
// A game is graded once, when final and its players' stats are in
// (late-stats.mjs); one whose player lines all read "did not play" waits up
// to GRADE_BOARD.retryHours more.
// `cn` (2026-12-20 math check): decided picks that carried a chance, the
// count `cs` and `bs` are summed over. A cell stored before it has none;
// every board row then carried a chance, so its decided count stands in.
// Closing reads (2026-12-22): `kn` fresh reads, `kb` / `kw` beat / worse,
// `km` the summed chance move, `kr` / `krn` the summed return at the close
// and its count (moneylines), `ks` reads too early to count. A cell stored
// before has none: they start at 0.
const emptyCell = () => ({ n: 0, w: 0, l: 0, p: 0, v: 0, cs: 0, bs: 0, cn: 0, pr: 0, pn: 0, kn: 0, kb: 0, kw: 0, km: 0, kr: 0, krn: 0, ks: 0 });
const chanceCount = (c) => (Number.isFinite(c?.cn) ? c.cn : (c?.w || 0) + (c?.l || 0));
export function bumpCell(day, kind, key, { result, chance = null, profit = null, clv = null }) {
  const k = (day[kind] ||= {});
  const c = (k[key] ||= emptyCell());
  if (!Number.isFinite(c.cn)) c.cn = chanceCount(c);
  for (const f of ['kn', 'kb', 'kw', 'km', 'kr', 'krn', 'ks']) if (!Number.isFinite(c[f])) c[f] = 0;
  const cr = clvRead(clv);
  if (cr && cr.stale) c.ks++;
  else if (cr) {
    c.kn++;
    if (cr.read === 'beat') c.kb++; else if (cr.read === 'worse') c.kw++;
    if (isNum(cr.move)) c.km = r4(c.km + cr.move);
    if (isNum(clv.ret)) { c.kr = r4(c.kr + clv.ret); c.krn++; }
  }
  c.n++;
  if (result === 'win') c.w++; else if (result === 'loss') c.l++; else if (result === 'push') c.p++; else c.v++;
  if ((result === 'win' || result === 'loss') && isNum(chance)) { const y = result === 'win' ? 1 : 0; c.cs = r4(c.cs + chance); c.bs = r4(c.bs + (chance - y) ** 2); c.cn++; }
  if (isNum(profit)) { c.pr = r4(c.pr + profit); c.pn++; }
}
export function gradeBoard({ frozen, prior = null, byGame, rowIndex, now = Date.now(), closing = null, sport = null, model = null, teamModel = null, stored = null }) {
  const days = { ...(prior?.days || {}) }, graded = { ...(prior?.graded || {}) };
  let added = 0, waiting = 0;
  for (const [date, day] of Object.entries(frozen?.days || {})) for (const [gid, copy] of Object.entries(day?.games || {})) {
    const id = date + '|' + gid;
    if (graded[id]) continue;
    const game = byGame.get(String(gid));
    if (!game || game.status !== 'final') continue;
    const players = (copy.player || []).map((r) => ({ r, result: gradePick({ list: 'player', stat: r.stat, side: r.side, line: r.line }, { game, row: rowIndex.get(gid + '|' + r.player_id) || null, stored, sport, now }) }));
    const file = closing?.get?.(date) || null;
    const read = (p, result) => (file && result && result !== 'void' ? closingRead({ ...p, game_id: gid }, { file, game, sport: sport || game.sport, at: copy.at, model, teamModel }) : null);
    const recent = now - Date.parse(game.start_utc) < GRADE_BOARD.retryHours * 3600000;
    // A game is tallied once, so it waits while any of its players' stats may
    // still be on their way (late-stats.mjs, 3 days at most).
    if (players.some((x) => !x.result) || (players.length && players.every((x) => x.result === 'void') && recent)) { waiting++; continue; }
    // One aggregate per date and board version (a copy frozen before
    // grade-board-2 carries no `v`); the plain date key holds the first
    // version graded that day, another version gets "date|version".
    const v = copy.v || BOARD_V1;
    const dk = !days[date] || (days[date].v || BOARD_V1) === v ? date : date + '|' + v;
    const agg = (days[dk] = { ...(days[dk] || {}), ...(v !== BOARD_V1 ? { v } : {}) });
    for (const k of ['player', 'moneyline']) agg[k] = JSON.parse(JSON.stringify(agg[k] || {}));
    for (const { r, result } of players) {
      if (!result) continue;
      const clv = read({ list: 'player', player_id: r.player_id, stat: r.stat, side: r.side, line: r.line }, result);
      bumpCell(agg, 'player', 'grade:' + (r.grade || 'none'), { result, chance: r.chance, clv });
      bumpCell(agg, 'player', 'fifth:' + (r.fifth || 0), { result, chance: r.chance, clv });
    }
    for (const r of copy.moneyline || []) {
      const result = gradePick({ list: 'moneyline', team: r.team }, { game });
      if (!result) continue;
      const dec = decOf(r.price);
      const profit = dec ? (result === 'win' ? r4(dec - 1) : result === 'loss' ? -1 : 0) : null;
      const clv = read({ list: 'moneyline', team: r.team, book: r.book, price: r.price }, result);
      bumpCell(agg, 'moneyline', 'grade:' + (r.grade || 'none'), { result, chance: r.fair, profit, clv });
      bumpCell(agg, 'moneyline', 'fifth:' + (r.fifth || 0), { result, chance: r.fair, profit, clv });
    }
    graded[id] = date; added++;
  }
  const cut = new Date(now - GRADE_BOARD.recordDays * 86400000).toISOString().slice(0, 10);
  for (const d of Object.keys(days)) if (d < cut) delete days[d];
  const gcut = new Date(now - (GRADE_BOARD.keepDays + 7) * 86400000).toISOString().slice(0, 10);
  for (const [k, d] of Object.entries(graded)) if (d < gcut) delete graded[k];
  if (!Object.keys(days).length && !Object.keys(graded).length) return { board: prior || null, added, waiting };
  return { board: { version: GRADE_BOARD_VERSION, days, graded }, added, waiting };
}

// The board's read: each grade and each fifth summed over the kept days,
// with the stated chance against the share that won, the Brier score, the
// return per $1 (moneylines), and an order check: do better grades and
// higher fifths do better, counting only those with orderedMin+ decided?
// Players are judged on the win rate; moneylines on the return, since an
// A-grade price is often an underdog that wins less often by design.
export function boardSummary(board) {
  if (!board?.days || !Object.keys(board.days).length) return null;
  // Only days graded under the current rules of that kind are summed; older
  // ones are counted apart (`older`).
  const all_days = Object.values(board.days), current = (kind, d) => (d.v || BOARD_V1) === GRADE_BOARD_VERSION || BOARD_SAME[kind].includes(d.v || BOARD_V1);
  const cur = all_days.filter((d) => current('player', d) || current('moneyline', d));
  const old = all_days.filter((d) => !current('player', d) || !current('moneyline', d));
  const sum = {};
  for (const kind of ['player', 'moneyline']) for (const day of cur.filter((d) => current(kind, d))) for (const [key, c] of Object.entries(day[kind] || {})) {
    const t = ((sum[kind] ||= {})[key] ||= emptyCell());
    for (const f of Object.keys(t)) t[f] = r4(t[f] + (f === 'cn' ? chanceCount(c) : c[f] || 0));
  }
  const older = old.length ? { days: old.length, rules: [...new Set(old.map((d) => d.v || BOARD_V1))].sort() } : null;
  if (older) for (const kind of ['player', 'moneyline']) {
    let w = 0, l = 0;
    for (const day of old.filter((d) => !current(kind, d))) for (const [k, c] of Object.entries(day[kind] || {})) if (k.startsWith('fifth:')) { w += c.w || 0; l += c.l || 0; }
    older[kind] = { wins: w, losses: l, win_rate: w + l ? r3(w / (w + l)) : null };
  }
  const view = (c) => {
    const d = c.w + c.l;
    return { picks: c.n, wins: c.w, losses: c.l, pushes: c.p, voids: c.v, win_rate: d ? r3(c.w / d) : null, win_range: d ? wilsonRange(c.w, d) : null,
      stated: c.cn ? r3(c.cs / c.cn) : null, brier: c.cn ? r4(c.bs / c.cn) : null, ...(c.pn ? { priced: c.pn, return_per_dollar: r4(c.pr / c.pn) } : {}),
      // Closing line (flat: the MCP cuts objects past six levels).
      ...(c.kn || c.ks ? { closing_n: c.kn, closing_too_early: c.ks, closing_beat_rate: c.kb + c.kw ? r3(c.kb / (c.kb + c.kw)) : null, closing_move: c.kn ? r4(c.km / c.kn) : null, ...(c.krn ? { return_at_close: r4(c.kr / c.krn) } : {}) } : {}) };
  };
  const orderOf = (rows, metric) => {
    const ok = rows.filter(([, v]) => v.wins + v.losses >= GRADE_BOARD.orderedMin && isNum(v[metric]));
    if (ok.length < 2) return { state: 'not_enough', buckets: ok.length };
    let inOrder = true;
    for (let i = 1; i < ok.length; i++) if (ok[i][1][metric] > ok[i - 1][1][metric]) inOrder = false;
    return { state: inOrder ? 'in_order' : 'out_of_order', buckets: ok.length, metric };
  };
  const out = { version: GRADE_BOARD_VERSION, days: cur.length, ...(older ? { older } : {}) };
  const kindName = { player: 'PrizePicks lines', moneyline: 'moneyline sides' };
  for (const kind of ['player', 'moneyline']) {
    const s = sum[kind] || {};
    const by_grade = Object.fromEntries(GRADE_BOARD.letters.filter((l) => s['grade:' + l]).map((l) => [l, view(s['grade:' + l])]));
    const by_fifth = Object.fromEntries(Array.from({ length: GRADE_BOARD.fifths }, (_, i) => String(i + 1)).filter((f) => s['fifth:' + f]).map((f) => [f, view(s['fifth:' + f])]));
    const metric = kind === 'player' ? 'win_rate' : 'return_per_dollar';
    const grade_order = orderOf(Object.entries(by_grade), metric), rank_order = orderOf(Object.entries(by_fifth), metric);
    const all = emptyCell();
    for (const [k, c] of Object.entries(s)) if (k.startsWith('fifth:')) for (const f of Object.keys(all)) all[f] = r4(all[f] + c[f]);
    const total = view(all), decided = total.wins + total.losses;
    const word = (o) => (o.state === 'in_order' ? 'in order' : o.state === 'out_of_order' ? 'not in order' : `not tested yet (fewer than two with ${GRADE_BOARD.orderedMin}+ decided)`);
    const note = decided ? `${kindName[kind]}: ${decided} graded; stated ${pc(total.stated)}, won ${pc(total.win_rate)}. Grades are ${word(grade_order)} and ranking fifths ${word(rank_order)} by ${metric === 'win_rate' ? 'win rate' : 'return per $1'}.`
      : `${kindName[kind]}: none graded yet${older ? ' under the current grade rules' : ''}.`;
    const apart = older && older[kind].wins + older[kind].losses ? ` ${older[kind].wins + older[kind].losses} graded under older grade rules are counted apart.` : '';
    out[kind] = { ...total, by_grade, by_fifth, grade_order, rank_order, note: note + apart };
  }
  return out;
}

const GAME_LISTS = ['moneyline', 'spread', 'total'];
// Stated chance against the share that won (pushes and voids left out).
const chanceCheck = (list) => {
  const rows = list.filter((e) => isNum(e.chance) && (e.result === 'win' || e.result === 'loss'));
  return rows.length ? { n: rows.length, stated: r3(rows.reduce((a, e) => a + e.chance, 0) / rows.length), won: r3(rows.filter((e) => e.result === 'win').length / rows.length) } : { n: 0, stated: null, won: null };
};
const tally = (list) => {
  const wins = list.filter((e) => e.result === 'win').length, losses = list.filter((e) => e.result === 'loss').length, n = wins + losses;
  const range = n ? wilsonRange(wins, n) : null;
  const priced = list.filter((e) => isNum(e.profit));
  return { picks: list.length, wins, losses, pushes: list.filter((e) => e.result === 'push').length, voids: list.filter((e) => e.result === 'void').length,
    win_rate: n ? r3(wins / n) : null, win_range: range, ...(priced.length ? { priced: priced.length, return_per_dollar: r4(priced.reduce((a, e) => a + e.profit, 0) / priced.length) } : {}) };
};
// Where a record stands against its bar (`low` of its 95% range above it):
// 'none' until aheadMin graded or while the range reaches the bar, 'ahead'
// from there, 'proven' only from verdictMin. The record is read again after
// every day of games, so a small one gets many chances to look good by luck:
// a list with no edge at all passed the old 30-bet rule at some point in 12%
// of simulated runs to 300 bets (6 a day, 2026-12-29).
const edgeState = (n, range, bar) => (n >= BEST_BETS.aheadMin && !!range && isNum(range.low) && range.low > bar ? (n >= BEST_BETS.verdictMin ? 'proven' : 'ahead') : 'none');
const LUCKY_RUN = `Luck alone can do this over a short run; a verdict needs ${BEST_BETS.verdictMin}+.`;
// The graded record read: each list and tier (last copy), the first copy
// apart, each piece of evidence for the player lines, and the verdict.
export function recordSummary(record) {
  const all = Array.isArray(record?.entries) ? record.entries : [];
  const last = all.filter((e) => e.copy === 'last');
  const by = (list, key) => { const m = {}; for (const e of list) (m[key(e)] ||= []).push(e); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, tally(v)])); };
  const players = last.filter((e) => e.list === 'player');
  const evidence = {};
  for (const k of ['line_moved', 'ladder', 'questionable']) evidence[k] = tally(players.filter((e) => e.evidence?.[k]));
  for (const v of ['agrees', 'disagrees']) evidence['model_' + v] = tally(players.filter((e) => e.evidence?.model === v));
  for (const v of ['with', 'against']) evidence['form_' + v] = tally(players.filter((e) => e.evidence?.form === v));
  const clears = tally(players.filter((e) => e.tier === 'clears'));
  const graded = clears.wins + clears.losses;
  const edge = edgeState(graded, clears.win_range, BEST_BETS.breakeven);
  const verdict = edge === 'proven' ? `Proven: the "clears break-even" PrizePicks lines won ${pc(clears.win_rate)} of ${graded}, and the whole range sits above 57.7%.`
    : edge === 'ahead' ? `Ahead so far, not proven: the "clears break-even" PrizePicks lines won ${pc(clears.win_rate)} of ${graded}, above the 57.7% they need. ${LUCKY_RUN}`
    : `No proven edge: ${graded ? `the "clears break-even" PrizePicks lines won ${pc(clears.win_rate)} of ${graded} graded` : 'no "clears break-even" line has been graded yet'}; a verdict needs ${BEST_BETS.verdictMin}+ with the whole range above 57.7%.`;
  return { graded: all.length, by_list: by(last, (e) => e.list), by_tier: by(last, (e) => e.list + ':' + (e.tier || 'none')), first_copy: by(all.filter((e) => e.copy === 'first'), (e) => e.list), player_evidence: evidence, edge, verdict,
    outlier_book: outlierSummary(last.filter((e) => e.list === 'outlier_book'), by),
    // Since 2026-12-13: each list / tier by the rules it was made under (an
    // entry with no `rules` is best-bets-1), the stated chance against the
    // share that won, and the picks ranked under a paused tier.
    by_rules: by(last, (e) => e.list + ':' + (e.tier || 'none') + ':' + (e.rules || BEST_BETS_VERSION)),
    chance_check: { by_list: group(last, (e) => e.list), by_tier: group(last, (e) => e.list + ':' + (e.tier || 'none') + ':' + (e.rules || BEST_BETS_VERSION)) },
    paused: by(last.filter((e) => e.paused_tier), (e) => e.list + ':' + e.paused_tier),
    // Since 2026-12-22: did the books move toward the pick before its game?
    closing: closingSummary(all),
    ...(record?.board ? { board: boardSummary(record.board) } : {}) };
}
function group(list, key) {
  const m = {};
  for (const e of list) (m[key(e)] ||= []).push(e);
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, chanceCheck(v)]));
}

// The outlier-book record, apart: by kind and by book, and a verdict on the
// money, not the win rate. Until 2026-12-13 the verdict set the win range
// against the bets' AVERAGE need, which ignores how much each bet pays: 80
// wins at 1.20 and 20 losses at +500 lose 4% yet read "proven" (the average
// need 70% sat under the 71% low end). Now each graded bet counts what $1
// returned: a book bet at its own price (after any fee), a pick'em app pick
// at the per-pick payout of a 2-pick 3x Power play (1/0.577, the price the
// list itself ranks it at); a bet whose price was assumed (-110) has no
// return and is left out. Ahead from 30 decided bets and proven only from 300,
// each with the whole 95% range of the return per $1 above zero (edgeState).
const PICKEM_DEC = 1 / OUTLIER_BET.pickemNeed;
export function outlierReturnOf(e) {
  if (isNum(e?.profit)) return e.profit;
  if (!PICKEM.has(e?.book)) return null;
  return e.result === 'win' ? r4(PICKEM_DEC - 1) : e.result === 'loss' ? -1 : e.result === 'push' ? 0 : null;
}
// Mean return per $1 with a 95% range: Student's t (Cornish-Fisher from the
// Wilson ranges' z), a little wider than the normal range at small counts.
// At one price it lands within a win of the Wilson rule it replaces (30 bets
// at -110: 21 wins, Wilson 22; equal from 100 bets).
const tCrit = (df, z = 1.959963984540054) => z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df * df);
export function returnRange(values) {
  const n = values.length;
  if (!n) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1)) : 0;
  const half = n > 1 ? tCrit(n - 1) * sd / Math.sqrt(n) : Infinity;
  // A bet loses at most its $1, so the low end never reads below -100%.
  return { mean: r4(mean), low: Number.isFinite(half) ? r4(Math.max(-1, mean - half)) : null, high: Number.isFinite(half) ? r4(mean + half) : null };
}
function outlierSummary(list, by) {
  const t = tally(list), decided = t.wins + t.losses;
  const needs = list.filter((e) => isNum(e.need) && (e.result === 'win' || e.result === 'loss')).map((e) => e.need);
  const need = needs.length ? r3(needs.reduce((a, b) => a + b, 0) / needs.length) : null;
  // The money read: decided bets plus pushes (a push returns 0) with a known
  // payout; voids are left out.
  const counted = list.filter((e) => ['win', 'loss', 'push'].includes(e.result));
  const known = counted.filter((e) => isNum(outlierReturnOf(e)));
  const knownDecided = known.filter((e) => e.result === 'win' || e.result === 'loss').length;
  const range = returnRange(known.map(outlierReturnOf));
  const assumed = counted.length - known.length;
  const pickem = known.filter((e) => !isNum(e.profit)).length;
  const edge = edgeState(knownDecided, range, 0);
  const money = (v) => (v > 0 ? '+' : '') + pc(v);
  const left = assumed ? ` ${assumed} with an assumed price ${assumed === 1 ? 'is' : 'are'} left out.` : '';
  const verdict = edge !== 'none' ? `Outlier-book bets: ${edge === 'proven' ? 'proven' : 'ahead so far, not proven'}; ${knownDecided} graded returned ${money(range.mean)} per $1 (range ${money(range.low)} to ${money(range.high)}, all above zero); ${pc(t.win_rate)} won.${left}${edge === 'ahead' ? ' ' + LUCKY_RUN : ''}`
    : `Outlier-book bets: no proven edge; ${knownDecided ? `${knownDecided} graded with a known payout returned ${money(range.mean)} per $1${range.low != null ? ` (range ${money(range.low)} to ${money(range.high)})` : ''}, ${pc(t.win_rate)} of ${decided} won.` : decided ? `none of the ${decided} graded has a known payout.` : 'none graded yet.'}${left} A verdict needs ${BEST_BETS.verdictMin}+ with the whole return range above zero.`;
  const return_check = { n: known.length, decided: knownDecided, pickem, assumed_left_out: assumed, return_per_dollar: range?.mean ?? null, range: range && isNum(range.low) ? { low: range.low, high: range.high } : null,
    pickem_payout: r4(PICKEM_DEC), min: BEST_BETS.verdictMin };
  // Are the stated chances right? Stated average vs the share that won,
  // per chance source; judged only from OUTLIER_BET.provenMin graded bets.
  const graded = list.filter((e) => isNum(e.chance) && (e.result === 'win' || e.result === 'loss'));
  const check = (rows) => rows.length ? { n: rows.length, stated: r3(rows.reduce((a, e) => a + e.chance, 0) / rows.length), won: r3(rows.filter((e) => e.result === 'win').length / rows.length) } : { n: 0, stated: null, won: null };
  const all = check(graded);
  const chance_check = { ...all, min: OUTLIER_BET.provenMin, tested: all.n >= OUTLIER_BET.provenMin,
    by_source: Object.fromEntries([...new Set(graded.map((e) => e.chance_source || 'none'))].map((k) => [k, check(graded.filter((e) => (e.chance_source || 'none') === k))])),
    note: all.n >= OUTLIER_BET.provenMin ? `Stated ${pc(all.stated)} on average; ${pc(all.won)} won (${all.n} graded).` : `The stated chances are untested: ${all.n} of the ${OUTLIER_BET.provenMin} graded bets a check needs.` };
  // return_check holds the one return per $1: tally's own figure leaves out the
  // pick'em bets at their payout, so it would read as a second, different answer.
  const { priced: _priced, return_per_dollar: _return, ...counts } = t;
  return { ...counts, need_avg: need, return_check, by_kind: by(list, (e) => e.kind || 'none'), by_book: by(list, (e) => e.book || 'none'), edge, verdict, chance_check };
}

export async function updateBestBetsRecord({ store, sport, games, rows, now = Date.now(), model = null, teamModel = null, env = process.env }) {
  const frozen = await readSportsJson(store, sportsKey('best-bets', { sport })).catch(() => null);
  const board = await readSportsJson(store, sportsKey('best-bets-board', { sport })).catch(() => null);
  const prior = await readSportsJson(store, sportsKey('best-bets-record', { sport })).catch(() => null);
  if (!frozen && !board) return { record: prior, added: 0, filled: 0, board_added: 0, state: 'nothing_frozen' };
  // The closing read: only the days with something to grade, their line
  // history and closing prices read once each (no new request; a missing file
  // grades as before).
  const dates = closingDates({ frozen, board, prior, games });
  const closing = new Map();
  for (const d of dates) {
    const f = await loadLineHistory(store, sport, d).catch(() => null);
    if (!f) continue;
    const prices = closingPricesOn(env) ? await loadClosingPrices(store, sport, d) : null;
    closing.set(d, prices ? { ...f, closing_prices: prices } : f);
  }
  if (closing.size) {
    if (!model) model = await readSportsJson(store, sportsKey('model', { sport })).catch(() => null);
    if (!teamModel) teamModel = await readSportsJson(store, sportsKey('team-model', { sport })).catch(() => null);
  }
  const { record, added, filled, regraded, board_added, board_waiting } = gradeBestBets({ frozen, prior, games, rows, now, board, closing, sport, model, teamModel });
  return { record: { schema_version: 1, sport, ...record }, added, filled, regraded, board_added, board_waiting, state: 'ok', closing_files: closing.size, closing_dates: dates.length };
}

// The reads the All picks page shares (lib/sports/all-picks.mjs, 2026-12-31).
export { bookRows, wholeLineOver, mlRows, venueFresh, venueName, storedDayGames, decOf, amOfCost, PRICE_XB, DFS_ROWS };
