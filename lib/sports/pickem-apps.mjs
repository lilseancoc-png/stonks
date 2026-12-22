// Pick'em apps (2026-12-11, Owner ask: "check adding more pick'em and book
// platforms"; the Owner chose "Build Part 1 only": Sleeper, Dabble,
// ParlayPlay and DraftKings Pick6 as display-only lines, plus Underdog for
// the NFL).
//
// PropLine's free key carries four more pick'em apps (`sleeper`, `dabble`,
// `parlayplay`, `pick6`). They ride the book grid's extra-books request
// (prop-sources.mjs; NBA and MLB: the same request as Underdog, Polymarket
// US and Hard Rock, so no new request; NFL: one extra-books request of its
// own with Underdog). Their prices are not bettable odds (PropLine leaves
// them out of its own fair-price math), so what we keep is each app's LINE
// for a player and stat, beside PrizePicks' and the books' consensus:
//
//   sleeper     the price is Sleeper's per-pick multiplier (PropLine docs);
//               kept as a payout multiplier per side and its lean
//   dabble      zero-margin per-pick prices (Over -120 / Under +120 sum to
//               100%): Dabble's own lean, not the market's
//   pick6       flat +100 on the main line (More-only lines have no Less);
//               a side may carry a payout multiplier (e.g. 0.9x), kept as
//               sent; alt rungs kept with any payout multiplier PropLine sends
//   parlayplay  not documented: prices kept as sent, its lean marked
//               unconfirmed until a live read shows what they mean
//
// They NEVER price a pick, enter the books' consensus or median, the
// stale-line flag, the issued props record or any model input: they are
// stored apart (line history `pk`), shown against the consensus like
// PrizePicks (book grid `pickem_apps`), listed by the outlier check when an
// app's line sits far from the books (outlier-book.mjs), and read by the
// MCP. Switch SPORTS_PICKEM_APPS (Owner Settings site switch);
// SPORTS_UNDERDOG=0 turns every extra book off, these included. No AI.
import { nbaName, nbaLineCurrent, REFERENCE_MARKETS, SPORT_KEYS } from './nba-market.mjs';

export const PICKEM_APPS_VERSION = 'pickem-apps-1';
export { PICKEM_APPS, PICKEM_APP_SPORTS, APP_NAMES, PK_FIELDS, pickemAppsOn, pickemAppsFor, isPickemApp } from './pickem-list.mjs';
import { PICKEM_APPS, PICKEM_APP_SPORTS, APP_NAMES, pickemAppsOn, pickemAppsFor, isPickemApp } from './pickem-list.mjs';
export const PRICE_MEANING = Object.freeze({
  sleeper: 'multiplier',      // the price is the app's per-pick payout multiplier
  dabble: 'zero_margin_lean', // its own even-sum prices: the app's lean
  pick6: 'flat',              // +100 on the main line; a side or alt rung may carry a multiplier
  parlayplay: 'unconfirmed',  // not documented by PropLine
});
export const PRICE_NOTE = Object.freeze({
  sleeper: 'Sleeper’s price is its per-pick multiplier (shown as a decimal); the lean is the app’s own, not the market’s.',
  dabble: 'Dabble’s two prices are zero-margin per-pick prices: they show Dabble’s own lean, not the market’s.',
  pick6: 'Pick6 posts its main line at a flat +100 (More-only lines have no Less); a side may carry a payout multiplier (for example 0.9x), shown as sent; alt rungs are listed with any multiplier sent.',
  parlayplay: 'ParlayPlay’s price format is not documented; prices are kept as sent and its lean is unconfirmed.',
});
export const MAX_ALT_RUNGS = 8;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r3 = (v) => (isNum(v) ? Math.round(v * 1000) / 1000 : null);
// A pick'em line: a whole or half number (PrizePicks and the apps post both).
const lineOk = (v) => isNum(v) && v >= 0 && v <= 1000 && Number.isInteger(v * 2);
const priceOf = (v) => { const n = typeof v === 'string' ? Number(v) : v; return isNum(n) && n !== 0 ? n : null; };
// An American price as its decimal payout; a price between 1 and 100 is
// read as a decimal multiplier already (a feed that sends Sleeper's 1.8x as
// 1.8 rather than -125).
export function multiplierOf(price) {
  if (!isNum(price)) return null;
  if (Math.abs(price) >= 100) return r4(price > 0 ? 1 + price / 100 : 1 + 100 / -price);
  return price > 1 && price < 100 ? r4(price) : null;
}
const impliedOf = (a) => (!isNum(a) || Math.abs(a) < 100 ? null : a < 0 ? -a / (100 - a) : 100 / (100 + a));

// The app's own Over lean from its two prices (or multipliers), as a share:
// never for Pick6 (+100 both sides says nothing) or a one-sided line.
export function appLean(book, overPrice, underPrice) {
  if (book === 'pick6' || !isNum(overPrice) || !isNum(underPrice)) return null;
  let a, b;
  if (book === 'sleeper') { const mo = multiplierOf(overPrice), mu = multiplierOf(underPrice); a = mo > 0 ? 1 / mo : null; b = mu > 0 ? 1 / mu : null; }
  else { a = impliedOf(overPrice); b = impliedOf(underPrice); }
  if (!(a > 0) || !(b > 0)) return null;
  return r4(a / (a + b));
}

// Every app's main line per player, stat and game from PropLine odds
// events (the extra-books read). Main line: PropLine's own `main` row, else
// a PrizePicks-style `standard` row, else the two-sided pair closest to an
// even lean, else the middle line. Other lines are kept as alt rungs.
//   -> [{ book, event_id, home_team, away_team, start_utc, player_name,
//         player_key, stat, line, two_sided, over_price, under_price,
//         over_multiplier?, under_multiplier?, over_payout_multiplier?,
//         under_payout_multiplier?, over_lean?, alt: [[line, over, mult]],
//         observed_utc, last_change_at }]
export function normalizePickemLines(events, now, sport, { books = PICKEM_APPS } = {}) {
  if (!Array.isArray(events)) throw new Error('unexpected pick’em response');
  const markets = REFERENCE_MARKETS[sport] || {}, out = [];
  for (const e of events) {
    if (!e || e.live || (e.sport_key && SPORT_KEYS[sport] && e.sport_key !== SPORT_KEYS[sport]) || !(Date.parse(e.commence_time) > now)) continue;
    for (const b of e.bookmakers || []) {
      if (!books.includes(b?.key)) continue;
      // book|player|stat -> line -> { over, under, main, standard, ... }
      const groups = new Map();
      for (const m of b.markets || []) {
        const stat = markets[m?.key];
        if (!stat || m.suspended_at || (m.period && !['full', 'full_game', 'game'].includes(m.period))) continue;
        if (m.line_type === 'milestone' || /promo|discount|boost|flash|special/i.test(m.description || '')) continue;
        for (const o of m.outcomes || []) {
          const raw = String(o?.side || o?.name || '').toLowerCase();
          const side = raw === 'over' || raw === 'more' ? 'over' : raw === 'under' || raw === 'less' ? 'under' : null;
          if (!side || !nbaName(o.description) || !lineOk(o.point) || o.suspended_at || o.promotional || o.boosted || o.is_boosted) continue;
          if (o.line_type === 'milestone' || /promo|discount|boost|flash/i.test(String(o.dfs_odds_type || ''))) continue;
          if (!nbaLineCurrent(o, m, b, now)) continue;
          const key = nbaName(o.description) + '|' + stat, byLine = groups.get(key) || groups.set(key, { name: o.description, stat, lines: new Map() }).get(key);
          const g = byLine.lines.get(o.point) || byLine.lines.set(o.point, { line: o.point, sides: {}, main: false, standard: false }).get(o.point);
          if ((o.line_type || m.line_type) === 'main') g.main = true;
          if (o.dfs_odds_type === 'standard') g.standard = true;
          const mult = Number(o.payout_multiplier);
          g.sides[side] = { price: priceOf(o.price), ...(isNum(mult) && mult > 0 ? { payout_multiplier: mult } : {}),
            observed_utc: o.last_seen_at || m.last_update || b.last_update || null, last_change_at: o.last_change_at || null, seen: !!o.last_seen_at };
        }
      }
      for (const grp of groups.values()) {
        const lines = [...grp.lines.values()].filter((g) => g.sides.over || g.sides.under);
        if (!lines.length) continue;
        const main = pickMain(b.key, lines);
        const o = main.sides.over || null, u = main.sides.under || null;
        const op = o?.price ?? null, up = u?.price ?? null;
        const lean = appLean(b.key, op, up);
        const alt = lines.filter((g) => g !== main).sort((x, y) => x.line - y.line).slice(0, MAX_ALT_RUNGS)
          .map((g) => [g.line, g.sides.over?.price ?? null, g.sides.over?.payout_multiplier ?? (b.key === 'sleeper' ? multiplierOf(g.sides.over?.price) : null)]);
        const seen = [o?.observed_utc, u?.observed_utc].filter(Boolean).sort();
        out.push({ book: b.key, event_id: String(e.id), home_team: e.home_team, away_team: e.away_team, start_utc: e.commence_time,
          player_name: grp.name, player_key: nbaName(grp.name), stat: grp.stat, line: main.line, two_sided: !!(o && u),
          over_price: op, under_price: up,
          ...(b.key === 'sleeper' && multiplierOf(op) ? { over_multiplier: multiplierOf(op) } : {}),
          ...(b.key === 'sleeper' && multiplierOf(up) ? { under_multiplier: multiplierOf(up) } : {}),
          ...(o?.payout_multiplier ? { over_payout_multiplier: o.payout_multiplier } : {}), ...(u?.payout_multiplier ? { under_payout_multiplier: u.payout_multiplier } : {}),
          ...(lean != null ? { over_lean: lean } : {}), alt,
          observed_utc: seen[0] || null, last_change_at: o?.last_change_at || u?.last_change_at || null,
          // No side carries PropLine's own last_seen_at (Sleeper's rows never
          // do, Dec 16 check): the time above is the book's or market's last
          // update, so the line itself is not confirmed as still up.
          ...(o?.seen || u?.seen ? {} : { line_checked: false }) });
      }
    }
  }
  return out;
}

function pickMain(book, lines) {
  const closest = (pool) => {
    const scored = pool.map((g) => ({ g, d: Math.abs((appLean(book, g.sides.over?.price, g.sides.under?.price) ?? 0.5) - 0.5) }));
    scored.sort((a, b) => a.d - b.d || a.g.line - b.g.line);
    return scored[0].g;
  };
  const two = (pool) => pool.filter((g) => g.sides.over && g.sides.under);
  for (const pool of [lines.filter((g) => g.main), lines.filter((g) => g.standard)]) {
    if (pool.length === 1) return pool[0];
    if (pool.length > 1) return two(pool).length ? closest(two(pool)) : middle(pool);
  }
  return two(lines).length ? closest(two(lines)) : middle(lines);
}
const middle = (pool) => pool.slice().sort((a, b) => a.line - b.line)[(pool.length - 1) >> 1];

// Counts per app for the public scan log (numbers only).
export function pickemCounts(rows, books = PICKEM_APPS) {
  const out = Object.fromEntries(books.map((b) => [b, 0]));
  for (const r of rows || []) if (r && r.book in out) out[r.book]++;
  return out;
}
export const pickemCountsLine = (counts) => Object.entries(counts || {}).map(([b, n]) => b + ':' + n).join(',');

// ---- Reading the line history (`pk`) ---------------------------------------
// One stored step: [time_utc, line (null = pulled), over_american,
// under_american, alt rungs [[line, over_american, multiplier]] | null, exact].
const lastOf = (pts) => (Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null);

// One app's line as read: its prices, multipliers, lean and meaning.
export function appView(book, { line, over_price = null, under_price = null, alt = null, observed_utc = null, over_payout_multiplier = null, under_payout_multiplier = null } = {}) {
  const lean = appLean(book, over_price, under_price);
  const om = book === 'sleeper' ? multiplierOf(over_price) : over_payout_multiplier ?? null;
  const um = book === 'sleeper' ? multiplierOf(under_price) : under_payout_multiplier ?? null;
  // Pick6's flat +100 is no price: shown as none, the meaning says why.
  const flat = (v) => (book === 'pick6' && v === 100 ? null : v);
  return { book, name: APP_NAMES[book] || book, kind: 'pickem_app', line,
    over_price: flat(over_price), under_price: flat(under_price),
    ...(om ? { over_multiplier: om } : {}), ...(um ? { under_multiplier: um } : {}),
    ...(lean != null ? { over_lean: lean, lean_kind: book === 'parlayplay' ? 'unconfirmed' : 'app_own' } : {}),
    one_sided: (under_price == null) !== (over_price == null),
    offered: over_price != null && under_price != null ? 'both' : over_price != null ? 'over' : under_price != null ? 'under' : 'line_only',
    ...(Array.isArray(alt) && alt.length ? { alt_rungs: alt.map((a) => ({ line: a[0], over_price: a[1] ?? null, ...(isNum(a[2]) ? { multiplier: a[2] } : {}) })) } : {}),
    price_meaning: PRICE_MEANING[book] || 'unconfirmed', ...(observed_utc ? { observed_utc } : {}) };
}

// An app line that last changed this many minutes before the sportsbooks'
// newest move "lags the books" (2026-12-22): the app may simply not have
// followed, or PropLine may still hold a line the app has pulled or moved
// (it sends no last-seen time for Sleeper), so a far line is not confirmed.
export const PICKEM_LAG_MIN = 120;
export function booksNewestMs(s) {
  let t = null;
  for (const pts of Object.values(s?.bk || {})) { const p = lastOf(pts), ms = p ? Date.parse(p[0]) : NaN; if (Number.isFinite(ms) && (t == null || ms > t)) t = ms; }
  return t;
}
export function lagsBooks(stepUtc, booksMs, lagMin = PICKEM_LAG_MIN) {
  const ms = Date.parse(stepUtc || '');
  return Number.isFinite(ms) && isNum(booksMs) && booksMs - ms >= lagMin * 60000;
}

// Every app's newest line in one series (`s.pk`); a pulled line is left out.
// Each row carries `changed_utc` (its newest step) and `lags_books`.
export function appRowsFromSeries(s) {
  const out = [], booksMs = booksNewestMs(s);
  for (const [book, pts] of Object.entries(s?.pk || {})) {
    const p = lastOf(pts);
    if (!p || p[1] == null) continue;
    out.push({ ...appView(book, { line: p[1], over_price: p[2] ?? null, under_price: p[3] ?? null, alt: p[4] || null, observed_utc: p[0] }),
      changed_utc: p[0], ...(lagsBooks(p[0], booksMs) ? { lags_books: true } : {}) });
  }
  return out.sort((a, b) => PICKEM_APPS.indexOf(a.book) - PICKEM_APPS.indexOf(b.book));
}

// Every step of each app (sports_line_moves `pickem_apps`).
export function appSteps(pk) {
  return Object.fromEntries(Object.entries(pk || {}).map(([book, pts]) => [book, (pts || []).map((p) => ({ time_utc: p[0], line: p[1], over: p[2] ?? null, under: p[3] ?? null,
    ...(Array.isArray(p[4]) && p[4].length ? { alt_rungs: p[4].length } : {}), ...(p[5] === 1 ? { exact: true } : {}) }))]));
}

// Each app's line for one board line (sports_get_board `pickem_apps`): the
// live extra-books read, matched by player, stat and game start.
export function appLinesFor(rows, { player_name, stat, start_utc, threshold = null, event_id = null }) {
  const key = nbaName(player_name), at = Date.parse(start_utc || '');
  const hits = (rows || []).filter((r) => r.player_key === key && r.stat === stat &&
    ((event_id && r.event_id === String(event_id)) || (Number.isFinite(at) && Math.abs(Date.parse(r.start_utc) - at) <= 600000)));
  return hits.sort((a, b) => PICKEM_APPS.indexOf(a.book) - PICKEM_APPS.indexOf(b.book)).map((r) => {
    const v = appView(r.book, { line: r.line, over_price: r.over_price, under_price: r.under_price, alt: r.alt, over_payout_multiplier: r.over_payout_multiplier, under_payout_multiplier: r.under_payout_multiplier });
    return { app: r.book, name: v.name, line: r.line, ...(isNum(threshold) ? { vs_prizepicks: r3(r.line - threshold) } : {}),
      ...(v.over_multiplier ? { over_multiplier: v.over_multiplier } : {}), ...(v.under_multiplier ? { under_multiplier: v.under_multiplier } : {}),
      ...(v.over_lean != null ? { over_lean: v.over_lean } : {}), ...(v.alt_rungs ? { alt_rungs: v.alt_rungs.map((a) => a.line) } : {}),
      ...(r.line_checked === false ? { line_checked: false } : {}) };
  });
}
