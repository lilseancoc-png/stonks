// Outlier-book bets (2026-12-11, Owner ask: "we aggregate player and
// moneylines from different books and we get the entire average and we
// compare it to our mingstreet internal projections ... if lets say 8 books
// avg for Curry pt is 25 and ours is 24 pt and 1 of those 8 books has curry
// at 20 pts we should take the over").
//
// For one player and stat (or one game's spread, total or moneyline): each
// book in turn is set against the consensus of the OTHER books (3 or more;
// leave-one-out, so the book judged never moves its own yardstick). Every
// row shows each consensus measure the Owner listed (2026-12-11): the median
// of the other books' landing spots (used: it is the least moved by one odd
// book), their plain average, the average weighted by each book's graded
// accuracy (used instead of the median only where that stat's weighted
// consensus beat the median on held-out games with 300+ graded lines:
// book-accuracy.mjs recalPlan), and the no-vig chance of the other books
// posting the SAME line (used for the chance when 3+ do, as no curve is
// needed then). The market-implied distribution across every line and rung
// is the "probability ranges" work, not here. A book
// whose own landing spot sits the outlier gap away from that consensus
// (1.5 units or 12% for players, as `OUTLIER` in book-grid.mjs; a fixed
// per-sport gap for game lines) is an outlier. The bet is the side toward
// the consensus at that book's own line, and it is listed only when our own
// forecast sits on the consensus side of that line too (the player model's
// chance there above 50%, else its mean past the line; for game lines the
// team model's chance). Its chance is read off the consensus curve at the
// book's line; its return is that chance times the book's own price (after
// the fee on Polymarket US), or against the 57.7% a pick needs on PrizePicks
// and Underdog (a 2-pick Power play pays 3x). Spread and total prices are
// stored since 2026-12-13 and used when the step has them; an older step
// has none, so -110 is assumed there and the tier says so.
//
// Read from the line history the props scan already writes: no new PropLine
// request, no AI. Research only: never a pick of the props record and never a
// model input; the best-bets record grades every frozen copy apart, and the
// list says "no proven edge" until 300+ graded bets return more than they
// cost (the whole 95% range of the return per $1 above zero, best-bets.mjs).
// Switch SPORTS_OUTLIER_BOOK (Owner Settings site switch).
import { landingSpot, overAtLine, spreadFor, impliedOf, median, bookName, OUTLIER } from './book-grid.mjs';
import { overChanceAt, realLinesCheck, MODEL_SPECS } from './models.mjs';
import { priceTeamBet, DRAW_SPORTS } from './team-model.mjs';
import { invNorm } from './normal.mjs';
import { shinProbabilities } from './nba-market.mjs';
import { localDate } from './time.mjs';
import { loadLineHistory, LINE_HISTORY_START } from './line-history.mjs';
import { movedAt } from './line-steps.mjs';
import { PICKEM_APPS } from './pickem-list.mjs';
import { priceAfterFee, feeWords, NOT_IN_US } from './exchange-fees.mjs';

export const OUTLIER_BOOK_VERSION = 'outlier-book-1';
export const outlierBookOn = (env = process.env) => String(env?.SPORTS_OUTLIER_BOOK ?? '').trim() !== '0';
export const OUTLIER_BET = Object.freeze({
  minOthers: 3,            // the consensus needs 3+ other priced books
  units: OUTLIER.units, share: OUTLIER.share,   // player gap: 1.5 units or 12% of the consensus
  // Game-line gaps (set 2026-12-11 before any test): landing spots this far
  // from the other books' median. A moneyline: 4 points of no-vig chance.
  game: Object.freeze({ total: Object.freeze({ nba: 3, nfl: 2, mlb: 1, soccer: 0.4 }), margin: Object.freeze({ nba: 2.5, nfl: 2, mlb: 0.75, soccer: 0.4 }), win: 0.04 }),
  pickemNeed: 0.577,       // a pick on PrizePicks / Underdog: a 2-pick Power play pays 3x
  fairEdge: 0.01,          // listed from +1% return at the consensus chance
  staleMin: 120,           // the book's line unchanged 2h+ while the others moved
  assumedPrice: -110,
  // The consensus is too sure at far lines: on the Dec 3-8 NBA book-accuracy
  // rows (2,725) the miss over the league width had 1.13x the expected
  // variance overall and up to 1.52x (steals). A player chance read off the
  // curve uses 1.25x the width (covers sqrt(1.52)) until the outlier record
  // grades 300+ bets; a chance from 3+ books at the same line is used as is.
  curveWiden: 1.25,
  provenMin: 300,
});
// Rows that are not a book's own main line: Kalshi rungs and Polymarket
// International (reference only, not tradable from the US).
const NOT_A_BOOK = new Set(['kalshi', 'polymarket_intl']);
// Pick'em apps: a line with no per-pick price to bet at. Since 2026-12-11
// also Sleeper, Dabble, ParlayPlay and DraftKings Pick6 (pickem-apps.mjs):
// their newest line (`pk`) is judged like PrizePicks' (a line, no price, the
// 57.7% a 2-pick 3x entry needs), never part of the other books' consensus.
export const PICKEM = new Set(['prizepicks', 'underdog', ...PICKEM_APPS]);
const VENUE_ROWS = new Set(['kalshi', 'polymarket_us', 'polymarket_intl']);
// Game-line stand-ins when the team model has no fitted spread for its mode
// (also the best-bets game lines).
export const GAME_SD = Object.freeze({ nba: { margin: 12, total: 18 }, nfl: { margin: 13, total: 13.5 }, mlb: { margin: 4.2, total: 4.4 }, soccer: { margin: 1.7, total: 1.65 } });
export const gameSdOf = (sport, kind, fc = null, teamModel = null) => {
  const k = kind === 'total' ? 'total' : 'margin';
  if (fc?.sd?.[k] > 0) return { sd: fc.sd[k], sd_source: 'team_model_forecast' };
  if (teamModel?.sd?.market?.[k] > 0) return { sd: teamModel.sd.market[k], sd_source: 'team_model_market' };
  if (teamModel?.sd?.model?.[k] > 0) return { sd: teamModel.sd.model[k], sd_source: 'team_model' };
  return GAME_SD[sport]?.[k] ? { sd: GAME_SD[sport][k], sd_source: 'stand_in' } : { sd: null, sd_source: null };
};
export const gameSd = (sport, kind, fc = null, teamModel = null) => gameSdOf(sport, kind, fc, teamModel).sd;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// The consensus curve's Over chance at a book's line: one helper, the spread
// passed in, so a per-player spread can replace spreadFor's later without
// touching the ranking (each row keeps the sd it used and its source).
export const consensusOverAt = (landing, line, sd) => overAtLine(landing, line, sd);
const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);
const decOf = (a) => (!isNum(a) || Math.abs(a) < 100 ? null : a > 0 ? 1 + a / 100 : 1 + 100 / -a);
const minutesBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
// The newest real move among the rows (movedAt: a line change or 3 points).
const newestOf = (rows) => rows.map((r) => r.m).filter(Boolean).sort().pop() || null;
const pc = (p) => (isNum(p) ? (Math.round(p * 1000) / 10) + '%' : '?');
const am = (a) => (isNum(a) ? (a > 0 ? '+' + a : String(a)) : '?');
const U = (t) => String(t || '').toUpperCase();
// A home margin in words, naming the favored team with a positive number:
// home margin -2 with BOS at home and SA away reads "SA by 2", never "BOS by -2".
export const marginWords = (home, away, m) => (!isNum(m) ? 'no margin read'
  : Math.abs(m) < 0.05 ? 'the game about even' : (m > 0 ? U(home) : U(away)) + ' by ' + r1(Math.abs(m)));
const sideWord = (s) => (s === 'over' ? 'Over' : 'Under');
const emptyDiag = () => ({ checked: 0, outliers: 0, model_against: 0, no_model: 0, priced_in: 0, no_price: 0 });
export const addDiag = (into, d) => { for (const [k, v] of Object.entries(d || {})) into[k] = (into[k] || 0) + v; return into; };

// ---- players ------------------------------------------------------------------

// Each book's newest main line (bk, plus the grid-only books in xb) with its
// no-vig Over chance; Kalshi rungs and Polymarket International left out.
function playerRows(s) {
  const out = [];
  for (const list of [s?.bk, s?.xb]) {
    for (const [book, pts] of Object.entries(list || {})) {
      if (NOT_A_BOOK.has(book)) continue;
      const p = lastOf(pts);
      if (!p || !isNum(p[1]) || !(p[4] > 0 && p[4] < 1)) continue;
      out.push({ book, line: p[1], over: p[2] ?? null, under: p[3] ?? null, p: p[4], t: p[0], m: movedAt(pts) });
    }
  }
  return out;
}

// The model's view at a line: its chance on that side (the fitted
// distribution when the stat has one), else whether its mean is past the line.
function modelView({ sport, stat, model, mean, line, side, playerId = null }) {
  const over = model && MODEL_SPECS[sport]?.[stat] ? overChanceAt(model, sport, stat, mean, line, playerId) : null;
  const chance = isNum(over) ? (side === 'over' ? over : 1 - over) : null;
  const agrees = chance != null ? chance > 0.5 : side === 'over' ? mean > line : mean < line;
  return { mean: r1(mean), ...(chance != null ? { chance: r4(chance) } : {}), agrees, trailing: !!realLinesCheck(model?.evaluation?.[stat]) };
}

// Every outlier-book bet on one player-stat series of the line history.
// Returns { bets (best first), diag, consensus } — bets only where the model
// agrees and the return at the consensus chance is +1% or more.
export function outlierPlayerBets({ sport, s, stat, model = null, weights = null, now = Date.now(), playerId = null }) {
  const diag = emptyDiag();
  const rows = playerRows(s);
  const pp = lastOf(s?.pp);
  // PrizePicks: its standard line (no price), unless pulled from the board.
  const apps = Object.entries(s?.pk || {}).map(([book, pts]) => [book, lastOf(pts)]).filter(([, p]) => p && isNum(p[1]))
    .map(([book, p]) => ({ book, line: p[1], p: null, t: p[0], m: p[0], pickem: true, app: true }));
  const cands = [...rows, ...(pp && isNum(pp[1]) ? [{ book: 'prizepicks', line: pp[1], p: null, t: pp[0], m: pp[0], pickem: true }] : []), ...apps];
  if (rows.length < OUTLIER_BET.minOthers) return { bets: [], diag, consensus: null };
  const spread = spreadFor(model, sport, stat, median(rows.map((r) => r.line)));
  const sd = spread.sd;
  if (!(sd > 0)) return { bets: [], diag, consensus: null };
  for (const r of rows) r.landing = landingSpot(r.line, r.p, sd);
  const md = lastOf(s?.md), mean = isNum(md?.[1]) ? md[1] : null;
  // Accuracy weights: only a stat whose weighted consensus passed its holdout.
  const W = weights?.passes && weights.weights && typeof weights.weights === 'object' ? weights.weights : null;
  const bets = [];
  for (const x of cands) {
    if (NOT_IN_US.has(x.book)) continue; // counts in the consensus, can't be bet here
    const others = rows.filter((r) => r !== x && isNum(r.landing));
    if (others.length < OUTLIER_BET.minOthers) continue;
    diag.checked++;
    const cons = consensusOf(others, W, x.line);
    if (!isNum(cons.used)) continue;
    const consensus = cons.used;
    const pos = x.pickem && x.p == null ? x.line : x.landing;
    if (!isNum(pos)) continue;
    const gap = pos - consensus, need = Math.max(OUTLIER_BET.units, OUTLIER_BET.share * consensus);
    if (Math.abs(gap) < need) continue;
    diag.outliers++;
    const side = gap < 0 ? 'over' : 'under';
    if (!isNum(mean)) { diag.no_model++; continue; }
    const mv = modelView({ sport, stat, model, mean, line: x.line, side, playerId });
    if (!mv.agrees) { diag.model_against++; continue; }
    // The chance at the book's own line: the other books posting that same
    // line (3+), else the consensus curve.
    const sameLine = cons.same_line && cons.same_line.books >= OUTLIER_BET.minOthers;
    const over = sameLine ? cons.same_line.median_over : consensusOverAt(consensus, x.line, sd * OUTLIER_BET.curveWiden);
    const chance = side === 'over' ? over : 1 - over;
    const pickem = PICKEM.has(x.book);
    const raw = side === 'over' ? x.over : x.under;
    const { price, fee_added, shown } = pickem ? { price: null } : priceAfterFee(x.book, raw);
    const dec = pickem ? 1 / OUTLIER_BET.pickemNeed : decOf(price);
    if (!dec || !isNum(chance)) { diag.no_price++; continue; }
    const edge = chance * dec - 1;
    if (edge < OUTLIER_BET.fairEdge) { diag.priced_in++; continue; }
    const newest = newestOf(others);
    // PrizePicks' line rarely moves, so it is never "stale"; another pick'em
    // app's line unchanged 2h+ while the books moved is (2026-12-22): it may
    // be a line the app has pulled that PropLine still holds.
    const stale = (!x.pickem || x.app) && x.m && newest ? minutesBetween(x.m, newest) > OUTLIER_BET.staleMin : false;
    bets.push({ kind: 'player', stat, book: x.book, book_name: bookName(x.book), side, line: x.line,
      price, ...(pickem ? { price_kind: 'pickem' } : {}), ...(fee_added ? { fee_added, shown_price: shown } : {}),
      need: r4(1 / dec), chance: r4(chance), chance_source: sameLine ? 'same_line' : 'curve', edge: r4(edge),
      consensus: r1(consensus), consensus_mean: cons.mean, consensus_measures: cons.measures,
      book_landing: r1(pos), gap: r1(gap), gap_needed: r1(need), others: others.length, others_books: others.map((r) => r.book),
      model: mv, stale_risk: stale, observed_utc: x.t || null, sd: r4(sd), sd_source: spread.sd_source || null,
      ...(sameLine ? {} : { curve_widen: OUTLIER_BET.curveWiden }), chance_tested: false });
  }
  bets.sort(betOrder);
  return { bets, diag, consensus: r1(median(rows.map((r) => r.landing))) };
}

// The consensus of the other books (leave-one-out): median and mean of their
// landing spots, the accuracy-weighted mean where it passed its holdout, and
// the no-vig Over chance of those posting `line` itself.
export function consensusOf(others, W = null, line = null, noWeightsWhy = null) {
  const lands = others.map((r) => r.landing).filter(isNum);
  const med = median(lands), avg = lands.length ? lands.reduce((a, b) => a + b, 0) / lands.length : null;
  let weighted = null, wBooks = 0;
  if (W) {
    let s = 0, t = 0;
    for (const r of others) if (isNum(W[r.book]) && W[r.book] > 0 && isNum(r.landing)) { s += W[r.book] * r.landing; t += W[r.book]; wBooks++; }
    if (wBooks >= 2 && t > 0) weighted = s / t;
  }
  const same = isNum(line) ? others.filter((r) => r.line === line && r.p > 0 && r.p < 1) : [];
  const sameOver = same.map((r) => r.p);
  const used = weighted != null ? weighted : med;
  return {
    used, mean: r1(avg),
    measures: { used: weighted != null ? 'weighted' : 'median', median: r1(med), mean: r1(avg), leave_one_out: true,
      weighted: weighted != null ? { landing: r1(weighted), books: wBooks } : { landing: null, reason: W ? 'fewer than 2 weighted books here' : noWeightsWhy || 'not used until this stat’s weighted consensus beats the median on held-out games with 300+ graded lines' },
      same_line: same.length ? { line, books: same.length, median_over: r4(median(sameOver)), mean_over: r4(sameOver.reduce((a, b) => a + b, 0) / sameOver.length) } : null },
    same_line: same.length ? { books: same.length, median_over: median(sameOver) } : null,
  };
}

// Fresh, priced bets first, then the larger return at the consensus chance.
export const OUTLIER_TIERS = Object.freeze({ better_than_fair: 0, price_assumed: 1, check_line: 2 });
export const tierOf = (b) => (b.stale_risk ? 'check_line' : b.price_assumed ? 'price_assumed' : 'better_than_fair');
export const betOrder = (a, b) => OUTLIER_TIERS[tierOf(a)] - OUTLIER_TIERS[tierOf(b)] || b.edge - a.edge;

// ---- games --------------------------------------------------------------------

function gameLineRows(gb, kind) {
  const out = [];
  for (const [book, pts] of Object.entries(gb || {})) {
    if (VENUE_ROWS.has(book)) continue;
    const p = lastOf(pts);
    if (!p) continue;
    const line = kind === 'total' ? p[1] : p[3], c = kind === 'total' ? p[2] : p[4];
    // The book's own prices ([over, under] or [home, away]), stored since 2026-12-13.
    const prices = (kind === 'total' ? [p[9], p[10]] : [p[11], p[12]]).map((x) => (isNum(x) && Math.abs(x) >= 100 ? x : null));
    if (isNum(line) && isNum(c) && c > 0 && c < 1) out.push({ book, t: p[0], m: movedAt(pts, 'game'), line, p: c, prices });
  }
  return out;
}
function moneyRows(gb, threeWay) {
  const out = [];
  for (const [book, pts] of Object.entries(gb || {})) {
    if (VENUE_ROWS.has(book)) continue;
    const p = lastOf(pts);
    if (!p) continue;
    const prices = threeWay ? [p[6], p[7], p[8]] : [p[6], p[7]];
    const imp = prices.map(impliedOf);
    if (imp.some((x) => !isNum(x))) continue;
    out.push({ book, t: p[0], m: movedAt(pts, 'game'), prices, nv: shinProbabilities(imp) });
  }
  return out;
}
const validatedOf = (teamModel, market) => teamModel?.check?.markets?.[market]?.status === 'validated';

// Every outlier-book bet on one game's spread, total and moneyline from the
// line history's per-book game rows (`game_books`). `fc` is the team model's
// forecast for the game (no forecast = no bet: the rule needs our side).
export function outlierGameBets({ sport, game, gb, fc = null, teamModel = null }) {
  const diag = emptyDiag();
  const bets = [];
  const g = { ...game, sport };
  for (const kind of ['total', 'spread']) {
    const rows = gameLineRows(gb, kind);
    if (rows.length < OUTLIER_BET.minOthers + 1) continue;
    const { sd, sd_source } = gameSdOf(sport, kind, fc, teamModel);
    if (!(sd > 0)) continue;
    const land = (r) => r.line + sd * invNorm(Math.min(0.995, Math.max(0.005, r.p)));
    for (const r of rows) r.landing = land(r);
    const needGap = OUTLIER_BET.game[kind === 'total' ? 'total' : 'margin'][sport];
    for (const x of rows) {
      if (NOT_IN_US.has(x.book)) continue;
      const others = rows.filter((r) => r !== x);
      diag.checked++;
      // Game lines are not graded book by book, so no accuracy weights here.
      const cons = consensusOf(others, null, x.line, 'game lines are not graded book by book yet');
      const consensus = cons.used;
      const gap = x.landing - consensus;
      if (!isNum(gap) || !(Math.abs(gap) >= needGap)) continue;
      diag.outliers++;
      // Toward the consensus at the book's own number. Spreads: a home
      // margin line m covers home when the margin lands above m. Over the
      // book's own number: the other books at that same number (3+), else
      // the consensus curve.
      const sameLine = cons.same_line && cons.same_line.books >= OUTLIER_BET.minOthers;
      const overC = sameLine ? cons.same_line.median_over : consensusOverAt(consensus, x.line, sd);
      const low = gap < 0;
      const bet = kind === 'total' ? { side: low ? 'over' : 'under', line: x.line }
        : { who: low ? 'home' : 'away', team: low ? game.home_team : game.away_team, line: low ? -x.line : x.line, home_team: game.home_team, away_team: game.away_team };
      const chance = low ? overC : 1 - overC;
      if (!fc) { diag.no_model++; continue; }
      const m = kind === 'total' ? priceTeamBet(fc, g, { market: 'total', side: bet.side, line: bet.line }) : priceTeamBet(fc, g, { market: 'spread', team: bet.who, line: bet.line });
      if (!m || m.error || !isNum(m.chance)) { diag.no_model++; continue; }
      if (!(m.chance > 0.5)) { diag.model_against++; continue; }
      // The book's own price for this side when stored ([over, under] / [home, away]).
      const own = x.prices?.[kind === 'total' ? (bet.side === 'over' ? 0 : 1) : (bet.who === 'home' ? 0 : 1)];
      const paid = priceAfterFee(x.book, own, 'game');
      const price = isNum(paid.price) ? paid.price : OUTLIER_BET.assumedPrice;
      const dec = decOf(price), edge = chance * dec - 1;
      if (edge < OUTLIER_BET.fairEdge) { diag.priced_in++; continue; }
      const newest = newestOf(others);
      bets.push({ kind, book: x.book, book_name: bookName(x.book), ...bet, price, ...(isNum(paid.price) ? {} : { price_assumed: true }), ...(paid.fee_added ? { fee_added: true, shown_price: paid.shown } : {}),
        need: r4(1 / dec), chance: r4(chance), chance_source: sameLine ? 'same_line' : 'curve', edge: r4(edge),
        consensus: r1(consensus), consensus_mean: cons.mean, consensus_measures: cons.measures, book_landing: r1(x.landing), gap: r1(gap), gap_needed: needGap,
        others: others.length, others_books: others.map((r) => r.book),
        model: { chance: r4(m.chance), agrees: true, validated: validatedOf(teamModel, kind) },
        stale_risk: newest ? minutesBetween(x.m, newest) > OUTLIER_BET.staleMin : false, observed_utc: x.t || null, sd: r4(sd), sd_source, chance_tested: false });
    }
  }
  // Moneylines: a book whose no-vig chance for one outcome sits 4+ points
  // under the other books' median; the bet is that outcome at its price.
  const threeWay = DRAW_SPORTS.includes(sport);
  const ml = moneyRows(gb, threeWay);
  if (ml.length >= OUTLIER_BET.minOthers + 1) {
    const outcomes = threeWay ? [['home', game.home_team], ['away', game.away_team], ['draw', 'draw']] : [['home', game.home_team], ['away', game.away_team]];
    outcomes.forEach(([who, team], i) => {
      for (const x of ml) {
        if (NOT_IN_US.has(x.book)) continue;
        const others = ml.filter((r) => r !== x);
        diag.checked++;
        const chances = others.map((r) => r.nv[i]);
        const fair = median(chances), avg = chances.reduce((a, b) => a + b, 0) / chances.length;
        const gap = x.nv[i] - fair;
        if (!isNum(gap) || gap > -OUTLIER_BET.game.win) continue;
        diag.outliers++;
        if (!fc) { diag.no_model++; continue; }
        const m = priceTeamBet(fc, g, { market: 'moneyline', team: who });
        if (!m || m.error || !isNum(m.chance)) { diag.no_model++; continue; }
        // Our side: the team model above this book's own chance.
        if (!(m.chance > x.nv[i])) { diag.model_against++; continue; }
        const { price, fee_added, shown } = priceAfterFee(x.book, x.prices[i], 'game');
        const dec = decOf(price);
        if (!dec) { diag.no_price++; continue; }
        const edge = fair * dec - 1;
        if (edge < OUTLIER_BET.fairEdge) { diag.priced_in++; continue; }
        const newest = newestOf(others);
        bets.push({ kind: 'moneyline', book: x.book, book_name: bookName(x.book), who, team, price, ...(fee_added ? { fee_added, shown_price: shown } : {}),
          need: r4(1 / dec), chance: r4(fair), chance_source: 'other_books_no_vig', edge: r4(edge), consensus: r4(fair), consensus_mean: r4(avg),
          consensus_measures: { used: 'median', median: r4(fair), mean: r4(avg), leave_one_out: true, weighted: { landing: null, reason: 'game lines are not graded book by book yet' }, same_line: null },
          book_chance: r4(x.nv[i]), gap: r4(gap), gap_needed: OUTLIER_BET.game.win,
          others: others.length, others_books: others.map((r) => r.book),
          model: { chance: r4(m.chance), agrees: true, validated: validatedOf(teamModel, 'moneyline') },
          stale_risk: newest ? minutesBetween(x.m, newest) > OUTLIER_BET.staleMin : false, observed_utc: x.t || null, chance_tested: false });
      }
    });
  }
  bets.sort(betOrder);
  return { bets, diag };
}

// ---- words ----------------------------------------------------------------------

export function outlierLabel(b, { player_name = null, stat_short = null } = {}) {
  const at = ' at ' + (b.book_name || bookName(b.book));
  if (b.kind === 'player') return `${player_name || ''} ${sideWord(b.side)} ${b.line} ${stat_short || b.stat}${at}`.trim();
  if (b.kind === 'total') return `${sideWord(b.side)} ${b.line}${at}`;
  if (b.kind === 'spread') return `${U(b.team)} ${b.line > 0 ? '+' + b.line : b.line === 0 ? 'pick' : b.line}${at}`;
  return (b.who === 'draw' ? 'Draw' : U(b.team) + ' to win') + at;
}
export function outlierWhy(b, { player_name = null, stat_label = null, injury = null } = {}) {
  const name = b.book_name || bookName(b.book), why = [];
  if (b.kind === 'player') {
    why.push(`${name} ${b.price_kind === 'pickem' ? 'posts' : 'prices'} ${player_name || 'him'} ${b.price_kind === 'pickem' && b.book_landing === b.line ? 'at ' + b.line : 'as landing near ' + b.book_landing + ' (line ' + b.line + ')'}; the other ${b.others} books land near ${b.consensus} (median; average ${b.consensus_mean}), ${Math.abs(b.gap)} ${b.gap < 0 ? 'lower' : 'higher'}, past the ${b.gap_needed} outlier gap.`);
    why.push(`Our model forecasts ${b.model.mean}${b.model.chance != null ? ` (${pc(b.model.chance)} ${sideWord(b.side)} ${b.line})` : ''}, on the books' side of ${b.line}.${b.model.trailing ? ' On real PrizePicks lines this stat’s model has scored no better than a coin flip.' : ''}`);
    why.push(b.price_kind === 'pickem'
      ? `At ${b.line} the consensus gives ${sideWord(b.side)} ${pc(b.chance)}, against the ${pc(b.need)} a pick needs in a 2-pick Power play${b.book === 'underdog' ? ' (Underdog’s payout can differ by pick: check the app)' : b.book !== 'prizepicks' ? ' (' + name + '’s own payout can differ: check the app)' : ''}.`
      : `At ${b.line} the consensus gives ${sideWord(b.side)} ${pc(b.chance)}; ${name}'s ${am(b.price)}${b.fee_added ? ' (' + feeWords(b).slice(2) + ')' : ''} needs ${pc(b.need)}, so $1 returns +${(b.edge * 100).toFixed(1)}% at the consensus chance.`);
  } else if (b.kind === 'moneyline') {
    why.push(`${name} gives ${b.who === 'draw' ? 'the draw' : U(b.team)} ${pc(b.book_chance)} (no-vig); the other ${b.others} books' median is ${pc(b.consensus)}, ${Math.abs(Math.round(b.gap * 1000) / 10)} points higher.`);
    why.push(`The team model gives ${pc(b.model.chance)}, above ${name}'s number${b.model.validated ? '' : ' (this market has not passed its held-out check)'}.`);
    why.push(`At ${am(b.price)}${feeWords(b)} (needs ${pc(b.need)}) $1 returns +${(b.edge * 100).toFixed(1)}% at the other books' chance.`);
  } else {
    if (b.kind === 'total') why.push(`${name} has the total landing near ${b.book_landing}; the other ${b.others} books land near ${b.consensus}, ${Math.abs(b.gap)} points ${b.gap < 0 ? 'lower' : 'higher'} (outlier from ${b.gap_needed}).`);
    else if (b.home_team && b.away_team) why.push(`${name} has ${marginWords(b.home_team, b.away_team, b.book_landing)}; the other ${b.others} books have ${marginWords(b.home_team, b.away_team, b.consensus)}, so ${name} sits ${Math.abs(b.gap)} points further toward ${U(b.gap < 0 ? b.away_team : b.home_team)} (outlier from ${b.gap_needed}).`);
    else why.push(`${name} has the home margin landing near ${b.book_landing}; the other ${b.others} books land near ${b.consensus}, ${Math.abs(b.gap)} ${b.gap < 0 ? 'lower' : 'higher'} (outlier from ${b.gap_needed}).`);
    why.push(`The team model gives ${pc(b.model.chance)} at ${name}'s number${b.model.validated ? '' : ' (this market has not passed its held-out check)'}.`);
    why.push(b.price_assumed ? `The consensus gives ${pc(b.chance)} at ${b.line}; this book's price was not stored, so -110 is assumed (+${(b.edge * 100).toFixed(1)}% at that price).`
      : `The consensus gives ${pc(b.chance)} at ${b.line}; at ${name}'s ${am(b.price)}${feeWords(b)} (needs ${pc(b.need)}) $1 returns +${(b.edge * 100).toFixed(1)}%.`);
  }
  if (b.curve_widen) why.push(`That chance is read off the consensus curve at ${b.curve_widen}x the usual width, because the books' consensus has been too sure at lines far from it.`);
  if (b.chance_tested === false) why.push(`The chance is not tested yet: the outlier-book record grades it from ${OUTLIER_BET.provenMin} bets.`);
  if (b.stale_risk) why.push(`${name} has not changed this line for 2+ hours while the other books moved: check it is still up.`);
  why.push('A book this far from the rest is often an old line or news the other books have priced; check the book before betting.');
  if (injury?.state === 'questionable') why.push(`Listed ${injury.status} on the injury report.`);
  return why;
}

// ---- board tag ----------------------------------------------------------------

// The compact tag a board line carries: the best outlier-book bet on the
// player's stat, and whether it points the same way as the board's pick.
export function outlierTag(b, pick = null) {
  if (!b) return null;
  return { version: OUTLIER_BOOK_VERSION, book: b.book, book_name: b.book_name, side: b.side, line: b.line, price: b.price, ...(b.price_kind ? { price_kind: b.price_kind } : {}),
    chance: b.chance, need: b.need, edge: b.edge, consensus: b.consensus, model_mean: b.model?.mean ?? null, others: b.others, tier: tierOf(b),
    ...(pick?.side ? { same_side: pick.side === b.side } : {}) };
}

// The Owner props board: tag every pick whose player-stat series has an
// outlier-book bet. Reads the day's line history (written just before).
// Best effort: a failed read leaves the picks untagged.
export async function attachOutlierBooks({ store, sport, view, model = null, now = Date.now(), env = process.env }) {
  if (!outlierBookOn(env)) return { state: 'off' };
  try {
    const lists = (g) => [g.picks, g.opportunity?.picks].filter(Array.isArray);
    const dayOf = (p, g) => localDate(Date.parse(p.start_utc || g.start_utc), 'America/New_York');
    const dates = [...new Set((view?.games || []).flatMap((g) => lists(g).flat().map((p) => dayOf(p, g))))].filter((d) => d >= LINE_HISTORY_START);
    const files = new Map(await Promise.all(dates.map(async (d) => [d, await loadLineHistory(store, sport, d).catch(() => null)])));
    let tagged = 0;
    for (const g of view?.games || []) for (const list of lists(g)) for (const p of list) {
      const s = files.get(dayOf(p, g))?.series?.[g.game_id + '|' + p.player_id + '|' + p.stat];
      const best = s ? outlierPlayerBets({ sport, s, stat: p.stat, model, now, playerId: p.player_id }).bets[0] : null;
      if (best) { p.outlier_book = outlierTag(best, p); tagged++; }
    }
    view.outlier_books = { state: 'ok', tagged, note: 'One book far from the other 3+ books’ consensus while our model sits on the consensus side; research only, never a pick.' };
    return { state: 'ok', tagged };
  } catch {
    return { state: 'unavailable' };
  }
}
