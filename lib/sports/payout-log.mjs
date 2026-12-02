// The payout log (2026-12-02, Owner ask): every time the MCP's
// sports_evaluate_entry checks an entry that carries a payout, the payout
// and the shape of the entry are written down, tied to the platform, so the
// Owners can study how each platform prices entries and how much it keeps.
//
// What is kept: the operator, format, number of picks, the payout table (or
// a parlay's odds), the promo, and per pick only its kind (player stat or
// game bet), sport, league, stat or market, side and offer type (standard,
// goblin, discount, guarantee), plus how the picks group by game and team.
// What is never kept: player names or ids, game ids, teams, lines, stakes,
// the owner's own chances or who asked. The pricing columns are the market's
// and the model's all-hit chance, the breakeven multiplier and the expected
// return at the books' and the model's chances, so the payout can be set
// beside a fair price.
//
// Pure helpers plus one append under a lease. Owner Settings / Vercel
// `SPORTS_PAYOUT_LOG=0` stops new writes; the log stays readable.
import { createHash } from 'node:crypto';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { localDate } from './time.mjs';

export const PAYOUT_LOG_VERSION = 'payout-log-1';
export const PAYOUT_LOG_LIMIT = 20000;
// The same entry checked again within this window is one observation.
export const PAYOUT_LOG_DEDUPE_MS = 6 * 3600000;
const LEASE = 'sports-payout-log';

export const payoutLogOn = (env = process.env) => !['0', 'off', 'false', 'no'].includes(String(env?.SPORTS_PAYOUT_LOG ?? '').trim().toLowerCase());

const r4 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);
const r3 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const num = (x) => typeof x === 'number' && Number.isFinite(x);

// One pick's shape: nothing that names a player, team, game or line.
function legShape(l, i, groups, teamOf) {
  const kind = l.kind === 'team' ? 'team' : 'player';
  const group = groups.findIndex((g) => g.legs.includes(i));
  return {
    kind, sport: l.sport, ...(l.league ? { league: l.league } : {}),
    ...(kind === 'team' ? { market: l.market || null, side: l.side || (l.market === 'total' || l.market === 'team_total' ? null : 'team') } : { stat: l.stat, side: l.side }),
    offer: l.offer_type || 'standard',
    ...(l.offer_type === 'discount' && num(l.normal_line) && num(l.threshold) && l.normal_line > 0 ? { below_normal_pct: Math.round(((l.normal_line - l.threshold) / l.normal_line) * 1000) / 10 } : {}),
    same_game_group: group >= 0 ? group + 1 : null,
    ...(group >= 0 && teamOf(i) ? { team_slot: teamOf(i) } : {}),
  };
}

// The record for one evaluated entry, or null when there is nothing to log
// (no payout and no parlay odds).
export function payoutRecord(ev, { now = Date.now(), book = null } = {}) {
  if (!ev || !Array.isArray(ev.legs) || !ev.legs.length) return null;
  const n = ev.legs.length;
  const payouts = Object.fromEntries(Object.entries(ev.payouts || {}).filter(([k, v]) => /^\d+$/.test(k) && num(v) && v > 0).map(([k, v]) => [k, r3(v)]));
  const prices = ev.format === 'parlay' && Array.isArray(ev.prices) && ev.prices.length === n && ev.prices.every((d) => num(d) && d > 1) ? ev.prices.map(r3) : null;
  const legPrices = ev.format === 'parlay' && !prices && ev.legs.every((l) => num(l.price) && l.price > 1) ? ev.legs.map((l) => r3(l.price)) : null;
  const odds = prices || legPrices;
  if (!Object.keys(payouts).length && !odds) return null;
  const groups = Array.isArray(ev.same_game) ? ev.same_game : [];
  // Within a same-game group, picks on the same team share a letter (A, B):
  // shows a stack without naming the team.
  const teamSlots = new Map();
  for (const g of groups) {
    const teams = [];
    for (const i of g.legs) { const t = ev.legs[i].team || null; if (t && !teams.includes(t)) teams.push(t); }
    for (const i of g.legs) { const t = ev.legs[i].team; if (t) teamSlots.set(i, String.fromCharCode(65 + teams.indexOf(t))); }
  }
  const legs = ev.legs.map((l, i) => {
    const shape = legShape(l, i, groups, (j) => teamSlots.get(j) || null);
    const start = Date.parse(l.game_start_utc);
    shape.hours_to_start = num(start) ? Math.round(((start - now) / 3600000) * 10) / 10 : null;
    return shape;
  });
  const E = ev.evaluation || {};
  const be = E.breakeven_multiplier || null;
  const pc = E.parlay_check || null;
  const bookList = Array.isArray(book) ? book : (pc?.picks || []).map((p) => p.book);
  const bookAll = bookList.length === n && bookList.every((b) => num(b) && b > 0 && b < 1);
  const top = odds ? r3(odds.reduce((a, b) => a * b, 1)) : num(payouts[n]) ? payouts[n] : null;
  const chanceSource = [...new Set(ev.legs.map((l) => l.probability_source || 'none'))].sort();
  const pricing = {
    top_multiplier: top,
    // What one pick must hit for the top payout alone to break even, if all
    // picks had the same chance and were unrelated: top ^ (-1/n).
    implied_per_pick: top > 1 ? r4(Math.pow(1 / top, 1 / n)) : null,
    chance_all_hit_book: r4(pc?.at_book_chances?.chance_all_hit ?? null),
    roi_at_book: r4(pc?.at_book_chances?.expected_roi_with_promo ?? pc?.at_book_chances?.expected_roi ?? null),
    roi_at_model: r4(pc?.at_model_chances?.expected_roi_with_promo ?? pc?.at_model_chances?.expected_roi ?? null),
    books_priced: bookList.filter((b) => num(b) && b > 0 && b < 1).length,
    books_priced_all: bookAll,
    breakeven_multiplier: r3(be?.breakeven_multiplier ?? null),
    breakeven_basis: be?.status || null,
    chance_sources: chanceSource,
  };
  // Fair multiplier at the books' chances (1 / chance all hit) and how much
  // of it the platform pays: the platform's take on the top payout.
  if (pricing.chance_all_hit_book > 0) {
    pricing.fair_multiplier_at_book = r3(1 / pricing.chance_all_hit_book);
    if (top) pricing.paid_share_of_fair = r4(top / pricing.fair_multiplier_at_book);
  }
  const promoLines = ev.legs.filter((l) => l.offer_type && l.offer_type !== 'standard').length;
  const record = {
    v: PAYOUT_LOG_VERSION,
    logged_utc: new Date(now).toISOString(),
    day: localDate(now, 'America/New_York'),
    operator: ev.operator || 'other',
    format: ev.format || 'power',
    picks: n,
    sports: [...new Set(ev.legs.map((l) => l.sport))].sort(),
    payouts: Object.keys(payouts).length ? payouts : null,
    ...(odds ? { parlay_odds: odds } : {}),
    promo: ev.promo && ev.promo.type && ev.promo.type !== 'none' ? { type: ev.promo.type, ...(num(ev.promo.boost_pct) ? { boost_pct: ev.promo.boost_pct } : {}), ...(num(ev.promo.max_boost) ? { max_boost: ev.promo.max_boost } : {}), ...(num(ev.promo.max_bonus) ? { max_bonus: ev.promo.max_bonus } : {}) } : null,
    structure: {
      legs,
      games: new Set(ev.legs.map((l) => l.sport + ':' + l.game_id)).size,
      same_game_picks: groups.reduce((a, g) => a + g.legs.length, 0),
      largest_game_group: groups.reduce((a, g) => Math.max(a, g.legs.length), 1),
      player_picks: legs.filter((l) => l.kind === 'player').length,
      game_bets: legs.filter((l) => l.kind === 'team').length,
      overs: legs.filter((l) => l.side === 'over').length,
      unders: legs.filter((l) => l.side === 'under').length,
      promo_lines: promoLines,
      goblins: ev.legs.filter((l) => l.offer_type === 'goblin').length,
    },
    pricing,
  };
  record.shape_key = shapeKey(record);
  record.id = 'po_' + createHash('sha256').update(JSON.stringify([record.shape_key, record.payouts, record.parlay_odds || null, record.promo, legs.map((l) => [l.stat || l.market, l.side, l.offer])])).digest('hex').slice(0, 16);
  return record;
}

// The pricing class an entry belongs to: same platform, format, number of
// picks, promo-line mix and same-game shape. Payout tables compare within one.
export function shapeKey(r) {
  const s = r.structure || {};
  const offers = (s.legs || []).map((l) => l.offer).sort().join('+');
  return [r.operator, r.format, r.picks + 'p', offers, s.largest_game_group > 1 ? 'sg' + s.largest_game_group : 'nosg', (r.sports || []).join('+')].join('|');
}

// Append one record under a lease. A record with the same id logged within
// the dedupe window is not written again. Returns 'logged', 'duplicate',
// 'off' or 'unavailable' and never throws: the entry check must not fail
// because the log could not be written.
export async function appendPayoutLog({ store, record, now = Date.now(), env = process.env }) {
  if (!record) return 'nothing';
  if (!payoutLogOn(env)) return 'off';
  if (!store || typeof store.withLease !== 'function' || typeof store.rawPut !== 'function') return 'unavailable';
  const key = sportsKey('payout-log');
  try {
    let state = 'logged';
    const leased = await store.withLease(LEASE, async (guard) => {
      const rec = (await readSportsJson(store, key)) || { schema_version: PAYOUT_LOG_VERSION, records: [] };
      const list = Array.isArray(rec.records) ? rec.records : [];
      if (list.some((x) => x.id === record.id && now - Date.parse(x.logged_utc) < PAYOUT_LOG_DEDUPE_MS)) { state = 'duplicate'; return; }
      list.push(record);
      while (list.length > PAYOUT_LOG_LIMIT) list.shift();
      guard();
      await writeSportsJson(store, key, { schema_version: PAYOUT_LOG_VERSION, records: list, updated_utc: new Date(now).toISOString() });
    });
    if (leased?.busy) return 'busy';
    return state;
  } catch {
    return 'unavailable';
  }
}

const median = (xs) => {
  const v = xs.filter(num).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

// Read view: filtered records and one row per pricing class with the
// payout tables seen, the implied per-pick breakeven and, where the books
// priced every pick, the share of a fair price the platform paid.
export function payoutLogView(log, { operator, format, picks, sport, since, limit = 20, offset = 0 } = {}) {
  const all = (Array.isArray(log?.records) ? log.records : []).filter((r) =>
    (!operator || r.operator === operator) && (!format || r.format === format) && (!picks || r.picks === picks) &&
    (!sport || (r.sports || []).includes(sport)) && (!since || String(r.day) >= since));
  const classes = new Map();
  for (const r of all) {
    const k = r.shape_key || shapeKey(r);
    if (!classes.has(k)) classes.set(k, []);
    classes.get(k).push(r);
  }
  const rows = [...classes.entries()].map(([key, list]) => {
    const tables = new Map();
    for (const r of list) {
      const t = JSON.stringify(r.payouts || r.parlay_odds || null);
      tables.set(t, (tables.get(t) || 0) + 1);
    }
    const paid = list.map((r) => r.pricing?.paid_share_of_fair).filter(num);
    const roiBook = list.map((r) => r.pricing?.roi_at_book).filter(num);
    const first = list[0];
    return {
      shape_key: key, operator: first.operator, format: first.format, picks: first.picks, sports: first.sports,
      offers: [...new Set(list.flatMap((r) => (r.structure?.legs || []).map((l) => l.offer)))],
      same_game: (first.structure?.largest_game_group || 1) > 1,
      observations: list.length, first_day: list[0].day, last_day: list[list.length - 1].day,
      payout_tables: [...tables.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t, count]) => ({ table: JSON.parse(t), count })),
      median_top_multiplier: r3(median(list.map((r) => r.pricing?.top_multiplier))),
      median_implied_per_pick: r4(median(list.map((r) => r.pricing?.implied_per_pick))),
      book_priced_observations: paid.length,
      median_paid_share_of_fair: r4(median(paid)),
      median_roi_at_book: r4(median(roiBook)),
      platform_take_at_book: paid.length ? r4(1 - median(paid)) : null,
    };
  }).sort((a, b) => b.observations - a.observations || a.shape_key.localeCompare(b.shape_key));
  const newest = all.slice().reverse();
  return {
    total: all.length, classes: rows.length, by_class: rows.slice(0, 40),
    offset, next_offset: offset + limit < newest.length ? offset + limit : null,
    recent: newest.slice(offset, offset + limit),
    note: 'paid_share_of_fair = top payout ÷ (1 ÷ the books’ chance all picks hit). 0.80 means the platform paid 80% of a fair price on the all-hit result, keeping about 20% there. Only entries where the books priced every pick count; flex payouts for misses are in the tables but not in that share.',
  };
}
