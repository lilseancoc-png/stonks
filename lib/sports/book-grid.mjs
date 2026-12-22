// Book grid (2026-12-09, Owner ask: "compare lines with other books ... and
// aggregate their avg to see where each book expects a player or game to
// go"; "PrizePicks thinks Curry does 20 pts, BetMGM 22, Underdog 21,
// DraftKings 24 ... get an aggregate and compare to our internal modeling").
//
// For one player and stat: each book's main line (the pair priced closest to
// an even Over chance), its Over / Under prices, its hold (the margin), its
// no-vig Over chance (Shin's method) and its LANDING SPOT: where that book
// expects the player to land. A book at 24.5 with a 55% no-vig Over chance
// expects a little more than 24.5; on a normal curve with the stat's spread
// (sd) the middle sits at line + sd x z(55%) = 24.5 + 6.5 x 0.126 = 25.3.
// Every book uses the same sd for the same player and stat, so books are
// compared on their line and price alone. The sd is the fitted model's own
// spread at that level (model.context.spread), else a line-scale stand-in,
// labeled `sd_source`.
//
// The consensus is the median landing spot across the priced books (sports
// books, exchanges, prediction markets and Underdog, whose two-sided prices
// come from its payout multipliers); PrizePicks posts a line with no price,
// so it is shown against the consensus and counted only in
// `platforms_median`. Pure: the caller passes the quotes.
//
// Extra books (`GRID_EXTRA_BOOKS`, Owner Settings `SPORTS_UNDERDOG`): Underdog,
// Polymarket US and Hard Rock are read in one PropLine request of their own
// (since 2026-12-10; they rode the reference books' request from 2026-12-09
// and pushed it past its size cap) and kept apart (`reference.grid_quotes`,
// `extra_books_state`). They show here, in the line history (`xb`) and the
// MCP and count in the grid's consensus above, but never price a pick or
// move the reference books' median that picks and the stale-line flag use.
//
// Left out of the consensus but still shown (sportsbook audit, 2026-12-13):
// a row whose hold is above HOLD_CAP (a thin exchange quote at 20%+ margin)
// and a row the caller marks `not_seen` (the book was missing from the
// newest read with book lines). Each carries `left_out` with the reason.
//
// Pick'em apps (2026-12-11, lib/sports/pickem-apps.mjs, Owner Settings
// `SPORTS_PICKEM_APPS`): Sleeper, Dabble, ParlayPlay and DraftKings Pick6
// ride the same extra-books read (NBA, MLB; NFL with Underdog, since PropLine
// now lists Underdog NFL). Their prices are not bettable odds, so they are
// shown like PrizePicks: a line against the consensus (`pickem_apps`), never
// in `books`, the consensus or `platforms_median`.
import { invNorm, normCdf } from './normal.mjs';
import { varianceOf, MODEL_SPECS } from './models.mjs';
import { nbaName } from './nba-market.mjs';
import { APP_NAMES, PICKEM_APPS, pickemAppsFor } from './pickem-list.mjs';

export const BOOK_GRID_VERSION = 'book-grid-1';
export const bookGridOn = (env = process.env) => String(env?.SPORTS_BOOK_GRID ?? '').trim() !== '0';
export const underdogOn = (env = process.env) => String(env?.SPORTS_UNDERDOG ?? '').trim() !== '0';
export const GRID_EXTRA_BOOKS = Object.freeze({ nba: Object.freeze(['underdog', 'polymarket_us', 'hardrock']), mlb: Object.freeze(['underdog', 'polymarket_us', 'hardrock']),
  // NFL's reference list already has Polymarket US and Hard Rock. Underdog
  // posted no NFL in PropLine on 2026-12-09; PropLine lists it since, so it
  // is asked for from 2026-12-11 (its own NFL extra-books request).
  nfl: Object.freeze(['underdog']), soccer: Object.freeze([]) });
// The extra books one read asks for: the grid's priced extras (Underdog,
// Polymarket US, Hard Rock) and the pick'em apps; none when SPORTS_UNDERDOG=0.
export function gridExtraBooks(sport, env = process.env, requested = []) {
  if (!underdogOn(env)) return [];
  return [...new Set([...(GRID_EXTRA_BOOKS[sport] || []), ...pickemAppsFor(sport, env)])].filter((b) => !requested.includes(b));
}
// Pick'em apps (a payout table, not odds). Underdog's two-sided prices come
// from its pick multipliers; the other apps are line-only (`pickem_apps`).
export const DFS_BOOKS = new Set(['underdog', ...PICKEM_APPS]);
export const BOOK_NAMES = Object.freeze({ draftkings: 'DraftKings', fanduel: 'FanDuel', betmgm: 'BetMGM', pinnacle: 'Pinnacle', betrivers: 'BetRivers',
  fanatics: 'Fanatics', bovada: 'Bovada', unibet: 'Unibet', novig: 'Novig', prophetx: 'ProphetX', kalshi: 'Kalshi', polymarket_us: 'Polymarket US', polymarket_intl: 'Polymarket International',
  hardrock: 'Hard Rock', underdog: 'Underdog', prizepicks: 'PrizePicks', ...APP_NAMES });
export const bookName = (k) => BOOK_NAMES[k] || String(k || '');
// A book whose landing spot sits this far from the consensus is an outlier:
// 1.5 units or 12% of the consensus, whichever is larger, with 3+ books.
export const OUTLIER = Object.freeze({ units: 1.5, share: 0.12, minBooks: 3 });
// The widest hold that still counts in the consensus. Books' main prop lines
// run about 4 to 10%; the exchanges' medians are 5% (Novig) and 8% (ProphetX)
// in the weekly study, so a quote above 15% is a thin moment, not the price.
export const HOLD_CAP = 0.15;
// "Check why" (Owner rule, 2026-12-09): the model is far from the books only
// when it is 15% of the consensus (and 1 unit) away, and the player's last 10
// games sit on the books' side of the model.
export const CHECK_WHY = Object.freeze({ share: 0.15, units: 1 });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r1 = (v) => (isNum(v) ? Math.round(v * 10) / 10 : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
export const median = (xs) => { const a = xs.filter(isNum).sort((x, y) => x - y), k = a.length >> 1; return a.length ? (a.length % 2 ? a[k] : (a[k - 1] + a[k]) / 2) : null; };
export const impliedOf = (a) => (!isNum(a) || Math.abs(a) < 100 ? null : a < 0 ? -a / (100 - a) : 100 / (100 + a));
const decimalOf = (a) => (!isNum(a) || Math.abs(a) < 100 ? null : a > 0 ? 1 + a / 100 : 1 + 100 / -a);
// Polymarket US prices that come through PropLine leave out the trading fee
// (rate x p x (1 - p) on the contract price; `venueFee` in venue-games.mjs,
// change one, change the other). The rate is tiered by volume, so since
// 2026-12-13 (audit SB-7) the grid uses the rate Polymarket US's own markets
// carried in the newest venue read (`pmUsFeeRate`), and 0.11 only when there
// is none; each row says which (`fee_rate`, `fee_rate_from`).
// The fee is added to the PRICE a book row
// shows (what a $1 payout really costs), never to its no-vig chance: adding a
// fee to both sides would pull the chances toward 50%. Kalshi through PropLine
// is left alone until a live read shows the same gap.
export const PROPLINE_FEE_BOOKS = Object.freeze({ polymarket_us: 0.11 });
const feeRateOf = (book, rate) => (!PROPLINE_FEE_BOOKS[book] ? null : isNum(rate) && rate > 0 && rate < 0.5 ? rate : PROPLINE_FEE_BOOKS[book]);
export function afterFeeAmerican(book, a, marketRate = null) {
  const rate = feeRateOf(book, marketRate);
  const p = impliedOf(a);
  if (!rate || p == null) return a ?? null;
  const cost = p + rate * p * (1 - p);
  if (!(cost > 0 && cost < 1)) return null;
  return Math.round(cost >= 0.5 ? -100 * cost / (1 - cost) : 100 * (1 - cost) / cost);
}

// The spread used for landing spots: the model's own variance rule at the
// line (counts) or its fitted spread, else a line-scale stand-in.
export function spreadFor(model, sport, stat, center) {
  const spread = model?.context?.spread?.[stat];
  if (spread && MODEL_SPECS[sport]?.[stat] && isNum(center) && center >= 0) return { sd: r4(Math.sqrt(varianceOf(spread, Math.max(center, 0.5)))), sd_source: 'model' };
  if (!isNum(center)) return { sd: null, sd_source: null };
  return { sd: r4(Math.max(0.6, 1.15 * Math.sqrt(Math.max(center, 0.5)))), sd_source: 'line_scale' };
}
// Where a book expects the player to land: line + sd x z(no-vig Over chance).
export function landingSpot(line, overP, sd) {
  if (!isNum(line) || !(overP > 0 && overP < 1) || !(sd > 0)) return null;
  return r2(Math.max(0, line + sd * invNorm(Math.min(0.995, Math.max(0.005, overP)))));
}
// The Over chance at another line, on the same curve (a book's price moved
// to the consensus line).
export function overAtLine(landing, line, sd) {
  if (!isNum(landing) || !isNum(line) || !(sd > 0)) return null;
  return r4(1 - normCdf((line - landing) / sd));
}

// Each book's main line for one player-stat from normalized quotes
// (normalizeQuotes rows): the pair priced closest to even. Kalshi ladders
// (5-point rungs) are left out of the grid, as in the line history.
export function mainLines(quotes, { playerKey, stat, eventId = null } = {}) {
  const best = new Map(), lines = new Map();
  for (const q of quotes || []) {
    if (!q || q.book === 'kalshi' || q.stat !== stat || (playerKey && (q.player_key || nbaName(q.player_name)) !== playerKey) || (eventId && String(q.event_id) !== String(eventId))) continue;
    if (!isNum(q.threshold) || !isNum(q.over_probability) || !q.sides?.over || !q.sides?.under) continue;
    lines.set(q.book, (lines.get(q.book) || 0) + 1);
    const was = best.get(q.book);
    if (!was || Math.abs(q.over_probability - 0.5) < Math.abs(was.over_probability - 0.5)) best.set(q.book, q);
  }
  return [...best.values()].map((q) => ({ book: q.book, line: q.threshold, over_price: q.sides.over.price, under_price: q.sides.under.price,
    over_no_vig: r4(q.over_probability), observed_utc: q.observed_utc || null, alt_lines: (lines.get(q.book) || 1) - 1,
    ...(q.sides.over.payout_multiplier ? { over_multiplier: q.sides.over.payout_multiplier } : {}),
    ...(q.sides.under.payout_multiplier ? { under_multiplier: q.sides.under.payout_multiplier } : {}) }));
}

// The grid for one player and stat.
//   rows: [{ book, line, over_price, under_price, over_no_vig, observed_utc? }]
//   prizepicks: { line, goblin?: [lines], demon?: [lines] } | null
//   model: { mean, quality? } | null; last10: average of his last 10 | null
//   sd: { sd, sd_source } (spreadFor); context: hints for "check why"
//   apps: pick'em app lines (pickem-apps.mjs appView rows): shown against
//   the consensus like PrizePicks, never counted in it
export function buildBookGrid({ stat, rows = [], prizepicks = null, model = null, last10 = null, sd = null, context = null, recal = null, apps = [], feeRates = null }) {
  const center = median(rows.map((r) => r.line)) ?? prizepicks?.line ?? model?.mean ?? null;
  const S = sd && sd.sd > 0 ? sd : { sd: center == null ? null : Math.max(0.6, 1.15 * Math.sqrt(Math.max(center, 0.5))), sd_source: 'line_scale' };
  const books = rows.filter((r) => isNum(r.line)).map((r) => {
    // PropLine's Polymarket US prices before the fee (stored raw in the line
    // history; our own venue rows use other book keys).
    const fee = !!PROPLINE_FEE_BOOKS[r.book] && !r.fee_added;
    const marketRate = fee && isNum(feeRates?.[r.book]) ? feeRates[r.book] : null, rate = fee ? feeRateOf(r.book, marketRate) : null;
    const op = fee ? afterFeeAmerican(r.book, r.over_price, rate) : r.over_price, up = fee ? afterFeeAmerican(r.book, r.under_price, rate) : r.under_price;
    const oi = impliedOf(op), ui = impliedOf(up);
    const hold = oi != null && ui != null ? r4(oi + ui - 1) : null;
    return { book: r.book, name: bookName(r.book), kind: DFS_BOOKS.has(r.book) ? 'pickem' : r.book === 'polymarket_us' || r.book === 'polymarket_intl' || r.book === 'kalshi' ? 'prediction_market' : r.book === 'novig' || r.book === 'prophetx' ? 'exchange' : 'sportsbook',
      line: r.line, over_price: op ?? null, under_price: up ?? null, hold, over_no_vig: r4(r.over_no_vig), ...(fee ? { fee_added: true, fee_rate: rate, fee_rate_from: marketRate === rate ? 'market' : 'fallback' } : {}),
      landing: landingSpot(r.line, r.over_no_vig, S.sd), ...(r.alt_lines ? { alt_lines: r.alt_lines } : {}),
      ...(r.over_multiplier ? { over_multiplier: r.over_multiplier } : {}), ...(r.under_multiplier ? { under_multiplier: r.under_multiplier } : {}),
      ...(r.observed_utc ? { observed_utc: r.observed_utc } : {}), ...(r.last_seen_utc ? { last_seen_utc: r.last_seen_utc } : {}),
      ...(r.not_seen ? { left_out: 'not_seen' } : isNum(hold) && hold > HOLD_CAP ? { left_out: 'wide_hold' } : {}) };
  });
  const priced = books.filter((b) => isNum(b.landing) && !b.left_out);
  const counted = books.filter((b) => !b.left_out);
  const consensus = median(priced.map((b) => b.landing)), consLine = median((counted.length ? counted : books).map((b) => b.line));
  const outlierGap = consensus == null ? null : Math.max(OUTLIER.units, OUTLIER.share * consensus);
  for (const b of books) {
    if (isNum(b.landing) && consensus != null) {
      b.vs_consensus = r2(b.landing - consensus);
      if (priced.length >= OUTLIER.minBooks && Math.abs(b.vs_consensus) >= outlierGap) b.outlier = b.vs_consensus > 0 ? 'high' : 'low';
      // The book's price moved to the consensus line on the same curve.
      if (isNum(consLine)) b.over_at_consensus_line = overAtLine(b.landing, consLine, S.sd);
    }
  }
  // Best price for each side among the books posting the consensus line.
  const atLine = counted.filter((b) => b.line === consLine);
  const bestOf = (side) => {
    const key = side + '_price', pool = atLine.filter((b) => isNum(b[key])).sort((a, b) => decimalOf(b[key]) - decimalOf(a[key]));
    return pool[0] ? { book: pool[0].book, name: pool[0].name, line: pool[0].line, price: pool[0][key] } : null;
  };
  // The lowest and highest line on offer: the Over is easiest at the lowest.
  const byLine = counted.slice().sort((a, b) => a.line - b.line);
  const ppLine = isNum(prizepicks?.line) ? prizepicks.line : null;
  const platforms = [...priced.map((b) => b.landing), ...(ppLine != null ? [ppLine] : [])];
  const out = {
    version: BOOK_GRID_VERSION, stat, sd: r4(S.sd), sd_source: S.sd_source,
    books: books.sort((a, b) => (a.landing ?? 1e9) - (b.landing ?? 1e9)),
    consensus: { landing: r2(consensus), mean_landing: priced.length ? r2(priced.reduce((s, b) => s + b.landing, 0) / priced.length) : null,
      line: consLine, books: priced.length, ...(books.some((b) => b.left_out) ? { left_out: books.filter((b) => b.left_out).length } : {}), range: priced.length ? { low: r2(Math.min(...priced.map((b) => b.landing))), high: r2(Math.max(...priced.map((b) => b.landing))) } : null,
      over_at_line: isNum(consLine) && consensus != null ? overAtLine(consensus, consLine, S.sd) : null },
    platforms_median: r2(median(platforms)),
    lowest_line: byLine[0] ? { book: byLine[0].book, line: byLine[0].line, over_price: byLine[0].over_price } : null,
    highest_line: byLine.length ? { book: byLine[byLine.length - 1].book, line: byLine[byLine.length - 1].line, under_price: byLine[byLine.length - 1].under_price } : null,
    best_over: bestOf('over'), best_under: bestOf('under'),
    outliers: books.filter((b) => b.outlier).map((b) => ({ book: b.book, landing: b.landing, vs_consensus: b.vs_consensus })),
  };
  if (ppLine != null) {
    out.prizepicks = { line: ppLine, vs_consensus: consensus == null ? null : r2(ppLine - consensus),
      // The Over chance at PrizePicks' line, read off the consensus curve:
      // above 50% = the consensus expects more than PrizePicks' line.
      consensus_over: consensus == null ? null : overAtLine(consensus, ppLine, S.sd),
      ...(prizepicks.goblin?.length ? { goblin: prizepicks.goblin } : {}), ...(prizepicks.demon?.length ? { demon: prizepicks.demon } : {}) };
  }
  // Pick'em apps: each line against the consensus (an app line the outlier
  // gap away from it, with 3+ priced books, is flagged), its gap to
  // PrizePicks' line and the consensus Over chance at the app's line.
  const appRows = (apps || []).filter((a) => a && isNum(a.line));
  if (appRows.length) {
    out.pickem_apps = appRows.map((a) => {
      const gap = consensus == null ? null : r2(a.line - consensus);
      const flag = gap != null && priced.length >= OUTLIER.minBooks && Math.abs(gap) >= outlierGap ? (gap > 0 ? 'high' : 'low') : null;
      // An app line that has not changed for 2+ hours while the books moved
      // (`lags_books`) is far but not confirmed: kept apart, off the outlier
      // list (2026-12-22, Sleeper sends no last-seen time).
      return { ...a, vs_consensus: gap, consensus_over: consensus == null ? null : overAtLine(consensus, a.line, S.sd),
        ...(ppLine != null ? { vs_prizepicks: r2(a.line - ppLine) } : {}), ...(flag ? (a.lags_books ? { outlier_unconfirmed: flag } : { outlier: flag }) : {}) };
    });
    const far = out.pickem_apps.filter((a) => a.outlier);
    if (far.length) out.pickem_outliers = far.map((a) => ({ app: a.book, line: a.line, vs_consensus: a.vs_consensus, side_toward_books: a.outlier === 'low' ? 'over' : 'under' }));
    const unconfirmed = out.pickem_apps.filter((a) => a.outlier_unconfirmed);
    if (unconfirmed.length) out.pickem_unconfirmed = unconfirmed.map((a) => ({ app: a.book, line: a.line, vs_consensus: a.vs_consensus, changed_utc: a.changed_utc || null, why: 'unchanged 2+ hours while the books moved' }));
  }
  if (isNum(model?.mean)) {
    out.model = { mean: r2(model.mean), ...(model.quality ? { quality: model.quality } : {}),
      minus_consensus: consensus == null ? null : r2(model.mean - consensus),
      pct_of_consensus: consensus ? r4((model.mean - consensus) / consensus) : null };
    if (recal) {
      const adj = recalibratedMean(model.mean, consensus, recal);
      if (adj != null) out.model.recalibrated_mean = adj;
    }
  }
  if (isNum(last10)) out.last10_avg = r2(last10);
  out.check_why = checkWhy({ model: model?.mean, consensus, last10, context });
  return out;
}

// The Owner's "double check why first" flag: the model far from the books
// AND the player's recent games on the books' side. Never changes anything;
// it lists what the stored data can say about the gap.
export function checkWhy({ model, consensus, last10, context = null }) {
  if (!isNum(model) || !isNum(consensus) || consensus <= 0) return null;
  const gap = model - consensus, need = Math.max(CHECK_WHY.units, CHECK_WHY.share * consensus);
  if (Math.abs(gap) < need) return null;
  // The last 10 must sit on the books' side of the model (at least half way).
  const recentSides = isNum(last10) && Math.sign(last10 - model) === Math.sign(consensus - model) && Math.abs(last10 - model) >= Math.abs(gap) / 2;
  if (!recentSides) return null;
  const reasons = [];
  const c = context || {};
  if (c.availability?.out) reasons.push('He is listed out or doubtful.');
  else if (c.availability?.unsure) reasons.push('He is questionable or limited (' + (c.availability.status || 'listed') + ').');
  if (c.availability?.teammates_out?.length) reasons.push('Teammates out: ' + c.availability.teammates_out.slice(0, 4).join(', ') + ' (the books may give him more of their minutes than the model does).');
  if (c.team_changed) reasons.push('He changed teams since his last stored game; the model has no games in his new role.');
  if (c.early_season) reasons.push('Early season: few games this season, so the model leans on older games.');
  if (c.quality && c.quality !== 'validated') reasons.push('This stat’s model is ' + c.quality + ', not validated.');
  if (c.real_lines_trailing) reasons.push('On real PrizePicks lines this stat’s model scores no better than a coin flip.');
  if (isNum(c.minutes_recent) && isNum(c.minutes_season) && Math.abs(c.minutes_recent - c.minutes_season) >= 4) reasons.push(`Minutes moved: ${r1(c.minutes_recent)} a game lately against ${r1(c.minutes_season)} this season.`);
  if (Array.isArray(c.factors) && c.factors.length) reasons.push('Model inputs applied: ' + c.factors.slice(0, 5).join(', ') + '.');
  if (!reasons.length) reasons.push('Nothing in the stored data explains it: check the news (role, minutes limit, lineup) before trusting either number.');
  return { flag: 'check_why', model: r2(model), consensus: r2(consensus), last10_avg: r2(last10), gap: r2(gap), gap_pct: r4(gap / consensus),
    direction: gap < 0 ? 'model_lower' : 'model_higher', reasons,
    note: 'Flag only: nothing is recalibrated from one game. A player becomes a recalibration suggestion after the same miss in 3+ graded games; a whole-stat fix needs 300+ graded lines and a holdout win, and the Owner decides.' };
}

// A model mean under the stat's accepted recalibration (lib/sports/book-accuracy.mjs
// recalPlan). Only the parts that passed their holdout are used.
export function recalibratedMean(mean, consensus, recal) {
  if (!isNum(mean) || !recal) return null;
  let m = mean;
  if (recal.bias?.passes && isNum(recal.bias.add)) m += recal.bias.add;
  if (recal.blend?.passes && isNum(recal.blend.model_weight) && isNum(consensus)) m = recal.blend.model_weight * m + (1 - recal.blend.model_weight) * consensus;
  return r2(m);
}

// ---- Game lines ------------------------------------------------------------
// Per-book game rows (normalizeGameLines `by_book`): the spread, total and
// moneyline each book posts, with the median and the outliers.
export function gameBookGrid(game) {
  const rows = Array.isArray(game?.by_book) ? game.by_book : [];
  const med = (f) => median(rows.map(f));
  const cons = { total: med((r) => r.total), home_margin: med((r) => r.home_margin), home_win: r4(med((r) => r.home_win)), over: r4(med((r) => r.over)), home_cover: r4(med((r) => r.home_cover)) };
  const books = rows.map((r) => ({ ...r, name: bookName(r.book),
    ...(isNum(r.total) && isNum(cons.total) ? { total_vs_median: r2(r.total - cons.total) } : {}),
    ...(isNum(r.home_margin) && isNum(cons.home_margin) ? { margin_vs_median: r2(r.home_margin - cons.home_margin) } : {}),
    ...(isNum(r.home_win) && isNum(cons.home_win) ? { home_win_vs_median: r4(r.home_win - cons.home_win) } : {}) }));
  const outliers = books.filter((b) => Math.abs(b.total_vs_median || 0) >= 2 || Math.abs(b.margin_vs_median || 0) >= 1.5 || Math.abs(b.home_win_vs_median || 0) >= 0.04)
    .map((b) => ({ book: b.book, total_vs_median: b.total_vs_median ?? null, margin_vs_median: b.margin_vs_median ?? null, home_win_vs_median: b.home_win_vs_median ?? null }));
  const best = (key) => { const pool = books.filter((b) => isNum(b.ml?.[key])).sort((a, b) => decimalOf(b.ml[key]) - decimalOf(a.ml[key])); return pool[0] ? { book: pool[0].book, price: pool[0].ml[key] } : null; };
  return { books, consensus: cons, outliers, best_moneyline: { home: best('home'), away: best('away'), ...(books.some((b) => isNum(b.ml?.draw)) ? { draw: best('draw') } : {}) } };
}
