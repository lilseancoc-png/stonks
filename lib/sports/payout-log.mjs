// The payout log (2026-12-02, Owner ask): every time the MCP's
// sports_evaluate_entry checks an entry that carries a payout, the payout
// and the shape of the entry are written down, tied to the platform, so the
// Owners can study how each platform prices entries and how much it keeps.
//
// What is kept: the operator, format, number of picks, the payout table (or
// a parlay's odds), the promo, and per pick its kind (player stat or game
// bet), sport, league, stat or market, side and line type, plus how the
// picks group by game and team. Since 2026-12-02 (payout-log-2, Owner ask)
// a player pick also keeps the player (id, name, team), the line, its line
// type (standard, goblin 👺, demon 😈, discount, guarantee;
// lib/sports/line-types.mjs) and, when the props scans stored one, the
// player's standard line for that stat and game, so the log can show how
// far a Goblin or Demon sits from the normal line and what it does to the
// payout. Never kept: game ids, game-bet teams, stakes, the owner's own
// chances or who asked. The pricing columns are the market's and the
// model's all-hit chance, the breakeven multiplier and the expected return
// at the books' and the model's chances, so the payout can be set beside a
// fair price.
//
// Pure helpers plus one append under a lease. Owner Settings / Vercel
// `SPORTS_PAYOUT_LOG=0` stops new writes; the log stays readable.
import { createHash } from 'node:crypto';
import { sportsKey, readSportsJson, writeSportsJson } from './store.mjs';
import { localDate } from './time.mjs';
import { LINE_TYPES, lineTypeOf, lineIcon, lineTypeCheck } from './line-types.mjs';

export const PAYOUT_LOG_VERSION = 'payout-log-2';
export const PAYOUT_LOG_LIMIT = 20000;
// The same entry checked again within this window is one observation.
export const PAYOUT_LOG_DEDUPE_MS = 6 * 3600000;
const LEASE = 'sports-payout-log';

export const payoutLogOn = (env = process.env) => !['0', 'off', 'false', 'no'].includes(String(env?.SPORTS_PAYOUT_LOG ?? '').trim().toLowerCase());

const r4 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 10000) / 10000 : null);
const r3 = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const num = (x) => typeof x === 'number' && Number.isFinite(x);

// A pick's line type, from a record of either version.
export const legLineType = (l) => lineTypeOf(l?.line_type || l?.offer);
// The line type the pricing reads use (2026-12-11): a Goblin whose line is
// not below the stored normal line, or a Demon not above it, is 'unclear'
// (the label and the line disagree, often a discount line typed as a
// Demon), so it does not count as a Goblin or Demon in the payout reads.
// Since 2026-12-13 (audit F8) a line typed as normal that sits a line-type
// gap below or above the stored normal line (looks_goblin / looks_demon) is
// unclear too: it was priced as an all-normal entry and shown as "Normal",
// so an untyped Goblin pulled the normal payout baseline.
const UNCLEAR_CHECKS = Object.freeze({ goblin: ['goblin_not_lower'], demon: ['demon_not_higher'], standard: ['looks_goblin', 'looks_demon'] });
export const legPriceType = (l) => {
  const t = legLineType(l);
  return (UNCLEAR_CHECKS[t] || []).includes(l?.line_type_check) ? 'unclear' : t;
};
// Why an unclear pick is unclear, in words, from its typed line type and
// where the line sat against the stored normal line.
const UNCLEAR_WHY = Object.freeze({
  goblin_not_lower: 'line not below normal', demon_not_higher: 'line not above normal',
  looks_goblin: 'line below normal, looks like a Goblin', looks_demon: 'line above normal, looks like a Demon',
});
const priceIcon = (t) => (t === 'unclear' ? '❔' : lineIcon(t));
const mixOf = (legs) => {
  const types = legs.map(legPriceType), n = (t) => types.filter((x) => x === t).length;
  const g = n('goblin'), d = n('demon'), u = n('unclear');
  return { g, d, u, mix: (g ? 'g' + g : '') + (d ? 'd' + d : '') + (u ? 'u' + u : '') || 'normal', icons: '👺'.repeat(g) + '😈'.repeat(d) + '❔'.repeat(u) };
};

// One pick: a game bet keeps only its market and side; a player pick keeps
// the player, the line and its line type, checked against the standard line
// the props scans stored (`standard`, a number or null).
function legShape(l, i, groups, teamOf, standard) {
  const kind = l.kind === 'team' ? 'team' : 'player';
  const group = groups.findIndex((g) => g.legs.includes(i));
  const type = lineTypeOf(l.offer_type);
  const player = kind === 'player' ? {
    player_id: l.player_id ? String(l.player_id) : null, player_name: l.player_name ? String(l.player_name).slice(0, 80) : null, team: l.team || null,
    line: num(l.threshold) ? l.threshold : null,
    ...(num(standard) ? { standard_line: standard, line_gap: Math.round((l.threshold - standard) * 10) / 10 } : {}),
    line_type_check: lineTypeCheck({ offer: type, threshold: l.threshold, standard }),
  } : {};
  return {
    kind, sport: l.sport, ...(l.league ? { league: l.league } : {}),
    ...(kind === 'team' ? { market: l.market || null, side: l.side || (l.market === 'total' || l.market === 'team_total' ? null : 'team') } : { stat: l.stat, side: l.side }),
    ...player,
    line_type: type, ...(lineIcon(type) ? { line_icon: lineIcon(type) } : {}),
    ...(PROMO_TYPES.includes(type) && num(l.normal_line) ? { normal_line: l.normal_line } : {}),
    ...(type === 'discount' && num(l.normal_line) && num(l.threshold) && l.normal_line > 0 ? { below_normal_pct: Math.round(((l.normal_line - l.threshold) / l.normal_line) * 1000) / 10 } : {}),
    same_game_group: group >= 0 ? group + 1 : null,
    ...(group >= 0 && teamOf(i) ? { team_slot: teamOf(i) } : {}),
  };
}
const PROMO_TYPES = ['discount', 'guarantee'];

// The record for one evaluated entry, or null when there is nothing to log
// (no payout and no parlay odds). `standardLines`: per pick, the standard
// line the props scans stored for that player, stat and game (or null).
export function payoutRecord(ev, { now = Date.now(), book = null, standardLines = null } = {}) {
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
    const shape = legShape(l, i, groups, (j) => teamSlots.get(j) || null, Array.isArray(standardLines) && num(standardLines[i]) ? standardLines[i] : null);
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
  const promoLines = ev.legs.filter((l) => PROMO_TYPES.includes(l.offer_type)).length;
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
      goblins: legs.filter((l) => l.line_type === 'goblin').length,
      demons: legs.filter((l) => l.line_type === 'demon').length,
      standard_lines: legs.filter((l) => l.kind === 'player' && l.line_type === 'standard').length,
      unclear_line_types: legs.filter((l) => legPriceType(l) === 'unclear').length,
      // The pricing icon (❔ for an unclear pick), not the typed one: a
      // Demon line below normal showed as 😈 here before 2026-12-13.
      line_icons: legs.map((l) => (l.kind === 'team' ? '' : priceIcon(legPriceType(l)))).join(''),
    },
    pricing,
  };
  record.shape_key = shapeKey(record);
  record.id = 'po_' + createHash('sha256').update(JSON.stringify([record.shape_key, record.payouts, record.parlay_odds || null, record.promo, legs.map((l) => [l.stat || l.market, l.side, l.line_type, l.player_id || null, l.line ?? null])])).digest('hex').slice(0, 16);
  return record;
}

// The pricing class an entry belongs to: same platform, format, number of
// picks, promo-line mix and same-game shape. Payout tables compare within one.
export function shapeKey(r) {
  const s = r.structure || {};
  const offers = (s.legs || []).map(legPriceType).sort().join('+');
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

// One pick as a line of text: "😈 Nikola Jokic (DEN) · over 30.5 points ·
// Demon, normal 26.5". Older records (no player) read by their shape.
// An unclear pick (2026-12-13, audit F8) leads with ❔ and says the type was
// only its label ("❔ … · Demon label, normal 36.5 (❔ line not above normal,
// label unclear)"); it showed the typed 😈 and "Demon" before, and a normal
// line that looked like a Goblin read as plain "Normal".
export function legText(l) {
  if (l.kind === 'team') return [l.sport, l.market, l.side].filter(Boolean).join(' · ');
  const type = legLineType(l), unclear = legPriceType(l) === 'unclear';
  const who = l.player_name || l.player_id || 'a player';
  const icon = unclear ? '❔' : lineIcon(type);
  return (icon ? icon + ' ' : '') + who + (l.team ? ' (' + String(l.team).toUpperCase() + ')' : '') +
    ' · ' + l.side + (l.line != null ? ' ' + l.line : '') + ' ' + l.stat + ' · ' + LINE_TYPES[type].label + (unclear ? ' label' : '') +
    (l.normal_line != null ? ', normal ' + l.normal_line : l.standard_line != null && (type !== 'standard' || unclear) ? ', normal ' + l.standard_line : '') +
    (unclear ? ' (❔ ' + (UNCLEAR_WHY[l.line_type_check] || 'line and label disagree') + ', label unclear)' : '');
}

// A stored record as the read shows it: the icons, unclear count and pricing
// class recomputed from its picks, so a record logged before a reading rule
// changed shows the current one (its stored legs are not changed).
function readRecord(r) {
  const legs = r.structure?.legs || [];
  return { ...r, shape_key: shapeKey(r),
    structure: { ...r.structure, line_icons: legs.map((l) => (l.kind === 'team' ? '' : priceIcon(legPriceType(l)))).join(''), unclear_line_types: legs.filter((l) => l.kind !== 'team' && legPriceType(l) === 'unclear').length },
    picks_text: legs.map(legText) };
}

// How Goblins and Demons change the payout: per platform, format and number
// of picks, the median top multiplier with no Goblin or Demon beside the
// median with each mix (g1 = one Goblin, d2 = two Demons), and how far the
// Goblin and Demon lines sat from the player's normal line.
function lineTypePricing(all) {
  const groups = new Map();
  const gaps = { goblin: [], demon: [] }, unclear = { entries: 0, picks: 0 };
  for (const r of all) {
    const legs = r.structure?.legs || [];
    // An entry with an unclear Goblin / Demon says nothing about what either
    // pays, so it is counted apart (2026-12-11; it counted as typed before).
    const { g, d, u } = mixOf(legs);
    if (u) { unclear.entries++; unclear.picks += u; continue; }
    for (const l of legs) { const t = legPriceType(l); if ((t === 'goblin' || t === 'demon') && num(l.line_gap)) gaps[t].push(l.line_gap); }
    const key = r.operator + '|' + r.format + '|' + r.picks;
    if (!groups.has(key)) groups.set(key, new Map());
    const mix = (g ? 'g' + g : '') + (d ? 'd' + d : '') || 'normal';
    const m = groups.get(key);
    if (!m.has(mix)) m.set(mix, []);
    m.get(mix).push(r.pricing?.top_multiplier);
  }
  const rows = [];
  for (const [key, m] of groups) {
    if (![...m.keys()].some((k) => k !== 'normal')) continue;
    const [operator, format, picks] = key.split('|');
    const normal = r3(median(m.get('normal') || []));
    rows.push({ operator, format, picks: Number(picks), normal_top_multiplier: normal, normal_observations: (m.get('normal') || []).length,
      mixes: [...m.entries()].filter(([k]) => k !== 'normal').map(([mix, xs]) => {
        const med = r3(median(xs));
        const g = Number((/g(\d)/.exec(mix) || [])[1] || 0), d = Number((/d(\d)/.exec(mix) || [])[1] || 0);
        return { mix, icons: '👺'.repeat(g) + '😈'.repeat(d), goblins: g, demons: d, observations: xs.length, median_top_multiplier: med,
          vs_normal: normal && med ? r4(med / normal) : null };
      }).sort((a, b) => b.observations - a.observations) });
  }
  const gapRead = (xs) => (xs.length ? { picks: xs.length, median_gap: r3(median(xs)), smallest: Math.min(...xs), largest: Math.max(...xs) } : { picks: 0 });
  return { by_entry: rows.slice(0, 30), gap_from_normal_line: { goblin: gapRead(gaps.goblin), demon: gapRead(gaps.demon) }, left_out_unclear: unclear };
}

// The chance each pick must have, all picks alike and unrelated, for a
// payout table to break even (expected return 0), with the flex payouts for
// misses counted: sum over k hits of C(n,k) p^k (1-p)^(n-k) x payout[k] = 1,
// solved by bisection. `top_only` is the same with only the all-hit payout.
// Null when even certain picks lose or the table is not a list of payouts.
const choose = (n, k) => { let c = 1; for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i; return c; };
export function tableReturn(payouts, n, p) {
  let ev = 0;
  for (let k = 0; k <= n; k++) {
    const pay = Number(payouts?.[k] ?? payouts?.[String(k)] ?? 0);
    if (pay > 0) ev += choose(n, k) * Math.pow(p, k) * Math.pow(1 - p, n - k) * pay;
  }
  return ev;
}
export function breakevenPerPick(payouts, n) {
  if (!payouts || !(n >= 1)) return null;
  if (!(tableReturn(payouts, n, 1) > 1)) return null;
  if (tableReturn(payouts, n, 0) >= 1) return 0;
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (tableReturn(payouts, n, mid) >= 1) hi = mid; else lo = mid; }
  return r4(hi);
}

// One row per payout table seen, by platform, format, number of picks and
// Goblin / Demon mix: the per-pick chance needed to break even with the
// flex payouts counted and with the top payout alone, and the expected
// return per $1 at a few per-pick chances, so a table can be judged before
// any pick is known. Parlays have odds per pick, not one table, and are
// left out.
export function breakevenTables(all) {
  const rows = new Map();
  for (const r of all) {
    if (!r.payouts || !Object.keys(r.payouts).length) continue;
    const { mix, icons } = mixOf(r.structure?.legs || []);
    const key = [r.operator, r.format, r.picks, mix, JSON.stringify(r.payouts)].join('|');
    const row = rows.get(key);
    if (row) { row.observations += 1; row.last_day = r.day; continue; }
    const n = r.picks;
    const top = Number(r.payouts[n] ?? r.payouts[String(n)]);
    rows.set(key, {
      operator: r.operator, format: r.format, picks: n, mix, icons,
      payouts: r.payouts, observations: 1, first_day: r.day, last_day: r.day,
      breakeven_per_pick: breakevenPerPick(r.payouts, n),
      breakeven_top_only: top > 1 ? r4(Math.pow(1 / top, 1 / n)) : null,
      return_at: Object.fromEntries([0.5, 0.55, 0.6, 0.65].map((p) => [p.toFixed(2), r4(tableReturn(r.payouts, n, p) - 1)])),
    });
  }
  return [...rows.values()].sort((a, b) => a.operator.localeCompare(b.operator) || a.format.localeCompare(b.format) || a.picks - b.picks || a.mix.localeCompare(b.mix) || b.observations - a.observations).slice(0, 60);
}

// Read view: filtered records and one row per pricing class with the
// payout tables seen, the implied per-pick breakeven and, where the books
// priced every pick, the share of a fair price the platform paid.
export function payoutLogView(log, { operator, format, picks, sport, since, player_id, line_type, limit = 20, offset = 0 } = {}) {
  const pid = player_id ? String(player_id).toLowerCase() : null;
  const all = (Array.isArray(log?.records) ? log.records : []).filter((r) =>
    (!operator || r.operator === operator) && (!format || r.format === format) && (!picks || r.picks === picks) &&
    (!sport || (r.sports || []).includes(sport)) && (!since || String(r.day) >= since) &&
    (!pid || (r.structure?.legs || []).some((l) => String(l.player_id || '').toLowerCase() === pid)) &&
    (!line_type || (r.structure?.legs || []).some((l) => l.kind !== 'team' && legLineType(l) === line_type)));
  const classes = new Map();
  for (const r of all) {
    // Recomputed, not the stored key, so an older entry with an unclear
    // Goblin / Demon leaves the Goblin / Demon class too.
    const k = shapeKey(r);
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
      offers: [...new Set(list.flatMap((r) => (r.structure?.legs || []).map(legPriceType)))],
      line_icons: (list[0].structure?.legs || []).map((l) => priceIcon(legPriceType(l))).join(''),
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
    recent: newest.slice(offset, offset + limit).map(readRecord),
    line_types: lineTypePricing(all),
    breakeven_tables: breakevenTables(all),
    note: 'paid_share_of_fair = top payout ÷ (1 ÷ the books’ chance all picks hit). 0.80 means the platform paid 80% of a fair price on the all-hit result, keeping about 20% there. Only entries where the books priced every pick count; flex payouts for misses are in the tables but not in that share. Line types: 👺 Goblin (a lower line that pays less), 😈 Demon (a higher line that pays more), both More only; line_types.by_entry sets each Goblin / Demon mix’s median top payout beside the all-normal one (vs_normal), and gap_from_normal_line says how far those lines sat from the player’s normal line where the props scans stored it. breakeven_tables: per payout table, the chance each pick needs (all alike, unrelated) to break even with the flex payouts counted (breakeven_per_pick) and with the top payout alone (breakeven_top_only), and the expected return per $1 at 50% to 65% a pick. A Goblin not below or a Demon not above the stored normal line, or a normal line a line-type gap below or above it, is unclear (❔, unclear in offers, u in a mix; picks_text says \u201cDemon label\u201d and why): its own pricing class and table mix, and left out of line_types (left_out_unclear).',
  };
}
