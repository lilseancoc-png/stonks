// Payout comparison (2026-12-09, Owner ask: "compare the same entry's payout
// across PrizePicks, Underdog, Kalshi, Polymarket, DraftKings, BetMGM ...";
// "Any market. We can multi market/multi book").
//
// One yardstick for every venue: SHARE OF FAIR = what the venue pays when all
// picks hit x the books' chance that all picks hit (linked for same-game
// picks where a link is measured). 1.00 = a fair price; 0.80 = the venue keeps
// about 20% on the all-hit result. Return per $1 = expected gross / stake - 1.
//
// Venues:
//   typed     - a payout table the Owner types from an app (PrizePicks,
//               Underdog, Betr, a sportsbook's own parlay or same-game price,
//               Kalshi or Polymarket combos). Flex tables counted in full.
//               A Kalshi or Polymarket combo can be typed as its price in
//               cents (`combo_price`, dollars per $1 payout): its top payout
//               is 1 / (price + Kalshi's fee); Polymarket's fee is not counted.
//   combo check - since 2026-12-10 (venue-props.mjs): what the combo should
//               cost at Kalshi or Polymarket from that venue's own player
//               ladders (each leg's chance at its line, linked like the books),
//               against the typed combo price.
//   synthetic - every book that posts the exact line on every pick (from the
//               book grid, lib/sports/book-grid.mjs): its single prices
//               multiplied, the parlay it would pay for different games. A
//               same-game parlay is repriced by the book itself, so the
//               product is labeled `same_game_repriced` and is not what it pays.
// comparePayouts is pure; compareEntryPayouts reads the stored line history
// and the model (no new request) and links same-game picks through the Pick
// Builder's own pricing (evaluateEntry). No AI.
import { evaluateEntry } from './journal.mjs';
import { readLineHistory, recentDates } from './line-history.mjs';
import { sportsKey } from './store.mjs';
import { gridFromSeries, bookSeenOf } from './book-grid-view.mjs';
import { overAtLine } from './book-grid.mjs';
import { laddersFor, ladderChance, comboCheck, venuePropsOn } from './venue-props.mjs';
import { venueFee } from './venue-games.mjs';
import { priceAfterFee } from './exchange-fees.mjs';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);

export const PAYOUT_COMPARE_VERSION = 'payout-compare-2';
export const payoutCompareOn = (env = process.env) => String(env?.SPORTS_PAYOUT_COMPARE ?? '').trim() !== '0';
export const MAX_VENUES = 8;

export function decimalOfAmerican(a) {
  if (!isNum(a) || a === 0 || (a > -100 && a < 100)) return null;
  return a > 0 ? 1 + a / 100 : 1 + 100 / -a;
}

// Every book that posts each pick's exact line and side price.
// picks: [{ side: 'over'|'under', threshold, game_id, books: [{ book, name, line, over_price, under_price }] }]
export function syntheticParlays(picks) {
  if (!picks.length) return [];
  const sets = picks.map((p) => new Map((p.books || []).filter((b) => b.line === p.threshold && isNum(decimalOfAmerican(p.side === 'under' ? b.under_price : b.over_price))).map((b) => [b.book, b])));
  const common = [...sets[0].keys()].filter((book) => sets.every((m) => m.has(book)));
  const sameGame = new Set(picks.map((p) => p.game_id)).size < picks.length;
  return common.map((book) => {
    // An exchange's price counts after its fee (2026-12-31); `prices` are as shown in the app.
    const decs = picks.map((p, i) => decimalOfAmerican(priceAfterFee(book, p.side === 'under' ? sets[i].get(book).under_price : sets[i].get(book).over_price).price));
    return { book, name: sets[0].get(book).name || book, decimal: r4(decs.reduce((a, b) => a * b, 1)), prices: picks.map((p, i) => (p.side === 'under' ? sets[i].get(book).under_price : sets[i].get(book).over_price)),
      ...(sameGame ? { same_game_repriced: true } : {}) };
  });
}

// One venue's numbers. `chanceAll`: the books' chance all picks hit (linked);
// `roi`: the venue's expected return per $1 when the caller priced the whole
// table (flex), else computed here from the top payout alone.
export function venueRead({ label, kind, operator = null, format = 'power', top, chanceAll, roi = null, n }) {
  const share = isNum(top) && isNum(chanceAll) ? top * chanceAll : null;
  const ret = isNum(roi) ? roi : format !== 'flex' && share != null ? share - 1 : null;
  return { label, kind, operator, format, top_payout: r2(top), share_of_fair: r4(share), return_per_dollar: r4(ret),
    breakeven_all_hit: isNum(top) && top > 0 ? r4(1 / top) : null,
    // The chance each pick needs (all alike, unrelated) for the top payout alone to break even.
    needs_per_pick: isNum(top) && top > 1 && n > 0 ? r4((1 / top) ** (1 / n)) : null };
}

// The pick'em apps (Sleeper, Dabble, ParlayPlay, DraftKings Pick6;
// pickem-apps.mjs, 2026-12-11) on one pick: each app's line, whether it is
// the pick's exact line, the side's per-pick price or multiplier, and the
// books' chance at the app's own line. No entry payout is computed for them:
// PropLine does not say how an app combines its per-pick multipliers into an
// entry's payout, so type the app's payout table as a venue to compare it.
export const PICKEM_PAYOUT_NOTE = 'pickem_apps: each pick’em app’s own line and per-pick price or multiplier for that pick, and the books’ chance at the app’s line. No entry payout is worked out for the apps (how they combine per-pick multipliers is not published); type the app’s payout table as a venue (operator other, label the app) to compare it.';
export function appForPick(a, p) {
  const under = p.side === 'under';
  const at = isNum(a.consensus_over) ? (under ? r4(1 - a.consensus_over) : a.consensus_over) : null;
  const mult = under ? a.under_multiplier : a.over_multiplier, price = under ? a.under_price : a.over_price;
  return { app: a.book, name: a.name, line: a.line, exact_line: a.line === p.threshold, ...(isNum(mult) ? { multiplier: mult } : {}), ...(isNum(price) ? { price } : {}),
    ...(a.offered === 'over' || a.offered === 'under' ? { side_offered: a.offered === p.side } : {}), books_chance_at_app_line: at, vs_consensus: a.vs_consensus ?? null };
}

// What a venue is ranked on: its expected return per $1, which counts a flex
// entry's smaller payouts too (2026-12-31; the top payout alone ranked a flex
// entry under a worse power one). A flex table that could not be priced falls
// back to its top payout.
const worthOf = (v) => (isNum(v.return_per_dollar) ? v.return_per_dollar : isNum(v.share_of_fair) ? v.share_of_fair - 1 : -2);

export function comparePayouts({ picks, chanceAll, chanceIndep = null, typed = [], synthetic = [] }) {
  const n = picks.length;
  const venues = [
    ...typed.map((v) => venueRead({ ...v, kind: 'typed', n, chanceAll })),
    ...synthetic.map((s) => ({ ...venueRead({ label: s.name + ' (single prices multiplied)', kind: 'synthetic', operator: 'sportsbook', format: 'parlay', top: s.decimal, chanceAll, n }), book: s.book, prices: s.prices, ...(s.same_game_repriced ? { same_game_repriced: true } : {}) })),
  ].sort((a, b) => worthOf(b) - worthOf(a));
  const fair = isNum(chanceAll) && chanceAll > 0 ? r2(1 / chanceAll) : null;
  const best = venues.find((v) => isNum(v.share_of_fair) && !v.same_game_repriced) || null;
  return { version: PAYOUT_COMPARE_VERSION, picks: n, chance_all_hit: r4(chanceAll), ...(isNum(chanceIndep) && Math.abs(chanceIndep - (chanceAll ?? 0)) > 1e-4 ? { if_unrelated: r4(chanceIndep) } : {}),
    fair_top_payout: fair, venues, best: best ? { label: best.label, share_of_fair: best.share_of_fair, return_per_dollar: best.return_per_dollar } : null,
    note: 'share_of_fair = top payout x the books’ chance all picks hit (1.00 = fair; 0.80 = the venue keeps about 20% on that result). Typed payouts come from the app; synthetic rows multiply one book’s single prices at the exact lines, which a book pays only for picks in different games (it reprices a same-game parlay itself). The chance is the books’ consensus at each line (no-vig, from the book grid), linked for same-game picks where a link is measured.' };
}

// The entry read from stored records: each pick's books' chance at its line
// (the book grid's consensus), linked for same-game picks, every venue.
// picks: [{ sport, player_id, stat, side, threshold, game_id? }];
// venues: [{ label?, operator, format, payouts }].
export async function compareEntryPayouts({ store, load, picks: input, venues = [], includeSynthetic = true, now = Date.now() }) {
  const warnings = [], files = new Map(), models = new Map();
  // A read error is said so, not taken for a day with no lines (sportsbook audit, 2026-12-13).
  const fileOf = async (sport, date) => {
    const k = sport + ':' + date;
    if (!files.has(k)) files.set(k, await readLineHistory(store, sportsKey('line-history', { sport, date })).catch((err) => { warnings.push(`LINES_UNREADABLE: the ${sport} line history for ${date} could not be read (${String(err?.message || err).slice(0, 60)}).`); return null; }));
    return files.get(k);
  };
  const modelOf = async (sport) => { if (!models.has(sport)) models.set(sport, await load('model', { sport }).catch(() => null)); return models.get(sport); };
  const picks = [];
  for (const [i, p] of input.entries()) {
    const pid = String(p.player_id).toLowerCase(), gid = p.game_id ? String(p.game_id).toLowerCase() : null;
    let found = null;
    for (const date of recentDates(now, 1)) {
      const f = await fileOf(p.sport, date);
      const key = Object.keys(f?.series || {}).find((k) => { const [g, pl, st] = k.split('|'); return pl === pid && st === p.stat && (!gid || g === gid); });
      if (key) { found = { date, key, s: f.series[key] }; break; }
    }
    if (!found) { warnings.push(`NO_LINES: pick ${i + 1} (${pid} ${p.stat}) has no stored book lines today or tomorrow.`); picks.push({ ...p, player_id: pid, game_id: gid, chance: null, books: [] }); continue; }
    const grid = gridFromSeries({ s: found.s, sport: p.sport, stat: p.stat, model: await modelOf(p.sport), seen: bookSeenOf(await fileOf(p.sport, found.date)) });
    const over = isNum(grid.consensus.landing) && isNum(grid.sd) ? overAtLine(grid.consensus.landing, p.threshold, grid.sd) : null;
    const chance = over == null ? null : p.side === 'under' ? r4(1 - over) : over;
    if (chance == null) warnings.push(`NO_BOOK_PRICE: pick ${i + 1} (${pid} ${p.stat}) has no priced book line, so the entry cannot be compared.`);
    picks.push({ ...p, player_id: pid, game_id: found.key.split('|')[0], date: found.date, chance, consensus: grid.consensus.landing, consensus_books: grid.consensus.books, sd: grid.sd, books: grid.books, prizepicks_line: grid.prizepicks?.line ?? null,
      apps: grid.pickem_apps || [] });
  }
  const known = picks.length > 0 && picks.every((p) => isNum(p.chance));
  const indep = known ? picks.reduce((a, p) => a * p.chance, 1) : null;
  const legs = picks.map((p) => ({ sport: p.sport, player_id: p.player_id, game_id: p.game_id, stat: p.stat, side: p.side, threshold: p.threshold, probability: p.chance, probability_source: 'book' }));
  const evalWith = (v) => evaluateEntry({ load, body: { legs, operator: v.operator, format: v.format || 'power', stake: 10, payouts: v.payouts }, now });
  let chanceAll = indep;
  if (known) {
    try {
      const ev = await evalWith({ operator: 'other', format: 'power', payouts: { [picks.length]: 2 } });
      const j = ev.evaluation?.joint_probability ?? ev.evaluation?.breakeven_multiplier?.chance_all_hit;
      if (isNum(j)) chanceAll = j;
    } catch (err) { warnings.push(`LINKS_UNAVAILABLE: same-game links could not be applied (${String(err?.message || err).slice(0, 80)}); picks are treated as unrelated.`); }
  }
  const typed = [];
  for (const v0 of venues.slice(0, MAX_VENUES)) {
    const v = { ...v0 };
    // A combo typed as its price (Kalshi / Polymarket): what $1 of payout costs.
    const cp = Number(v.combo_price);
    if ((v.operator === 'kalshi' || v.operator === 'polymarket') && cp > 0 && cp < 1) {
      const fee = v.operator === 'kalshi' ? venueFee('kalshi', cp) : 0;
      v.payouts = { ...(v.payouts || {}), [picks.length]: r4(1 / (cp + fee)) };
      v.format = 'parlay';
      v.label = v.label || (v.operator === 'kalshi' ? 'Kalshi' : 'Polymarket') + ' combo at ' + Math.round(cp * 100) + '¢' + (v.operator === 'kalshi' ? ' (after fee)' : ' (fee not counted)');
    }
    const top = Number(v.payouts?.[picks.length]);
    let roi = null;
    if (known && v.format === 'flex') { try { roi = (await evalWith(v)).evaluation?.expected_roi ?? null; } catch { roi = null; } }
    typed.push({ label: v.label || (v.operator + ' ' + (v.format || 'power')), operator: v.operator, format: v.format || 'power', top: isNum(top) && top > 0 ? top : null, roi });
    if (!(isNum(top) && top > 0)) warnings.push(`NO_TOP_PAYOUT: ${v.label || v.operator} has no payout for all ${picks.length} picks hitting.`);
  }
  const combos = await venueComboChecks({ load, picks, venues, linkRatio: known && indep > 0 ? chanceAll / indep : 1 }).catch(() => []);
  for (const c of combos) if (isNum(c.markup) && c.markup > 0.05) warnings.push(`COMBO_MARKUP: the ${c.venue === 'kalshi' ? 'Kalshi' : 'Polymarket'} combo costs ${Math.round(c.markup * 100)}% more than that venue's own single prices imply (${c.own_fair_cents}¢).`);
  const synthetic = includeSynthetic ? syntheticParlays(picks.map((p) => ({ side: p.side, threshold: p.threshold, game_id: p.game_id, books: p.books }))) : [];
  const read = comparePayouts({ picks, chanceAll: known ? chanceAll : null, chanceIndep: indep, typed, synthetic });
  if (!typed.length) warnings.push("NO_TYPED_VENUES: only the books' single prices are compared; add the payouts the apps show.");
  if (read.best && worthOf(read.best) < 0) warnings.push(`NO_FAIR_VENUE: the best venue (${read.best.label}) gives back about $${(1 + worthOf(read.best)).toFixed(2)} for each $1 at the books' chances.`);
  if (combos.length) read.combo_check = combos;
  return { read, warnings, picks: picks.map((p) => ({ sport: p.sport, player_id: p.player_id, game_id: p.game_id || null, stat: p.stat, side: p.side, threshold: p.threshold,
    books_chance: p.chance, consensus_landing: p.consensus ?? null, books: p.consensus_books ?? 0, prizepicks_line: p.prizepicks_line ?? null,
    exact_line_books: (p.books || []).filter((b) => b.line === p.threshold).map((b) => ({ book: b.book, name: b.name, price: p.side === 'under' ? b.under_price : b.over_price })),
    ...(p.apps?.length ? { pickem_apps: p.apps.map((a) => appForPick(a, p)) } : {}) })),
    ...(picks.some((p) => p.apps?.length) ? { pickem_note: PICKEM_PAYOUT_NOTE } : {}) };
}

// The combo check per venue (Kalshi; Polymarket from Polymarket International's
// NBA ladders, reference only): each pick's chance at its line read off that
// venue's own ladder, multiplied and linked by the books' same-game ratio,
// beside a typed combo price. A venue is listed when it prices every pick or
// a combo price was typed for it.
export async function venueComboChecks({ load, picks, venues = [], linkRatio = 1, env = process.env }) {
  if (!venuePropsOn(env) || !picks.length) return [];
  const recs = new Map(), names = new Map();
  for (const sport of new Set(picks.map((p) => p.sport))) {
    recs.set(sport, await load('venue-props', { sport }).catch(() => null));
    for (const pl of (await load('players', { sport }).catch(() => null))?.players || []) names.set(sport + '|' + pl.player_id, pl.name);
  }
  const out = [];
  for (const [op, venue] of [['kalshi', 'kalshi'], ['polymarket', 'polymarket_intl']]) {
    const legs = picks.map((p) => {
      const name = names.get(p.sport + '|' + p.player_id), rec = recs.get(p.sport);
      const l = name && rec ? laddersFor(rec, { gameId: p.game_id || null, name, stat: p.stat }).find((x) => x.venue === venue) : null;
      const at = l ? ladderChance(l, p.threshold) : null;
      return { over: at?.p ?? null, side: p.side, source: at?.source || null };
    });
    const typedV = venues.find((v) => v.operator === op && Number(v.combo_price) > 0 && Number(v.combo_price) < 1);
    if (!legs.every((x) => isNum(x.over)) && !typedV) continue;
    out.push({ ...comboCheck({ venue: op, legs, linkRatio, typed: typedV ? Number(typedV.combo_price) : null }), leg_sources: legs.map((x) => x.source),
      ...(venue === 'polymarket_intl' ? { ladders_from: 'Polymarket International (reference: not open to US traders)' } : {}) });
  }
  return out;
}
