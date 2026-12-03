// Kalshi NBA player props as one more reference book (2026-12-03, Owner ask
// "use every data point we can"). Kalshi's public read API lists single-game
// player ladders ("Jalen Brunson: 25+ points") in the series KXNBAPTS,
// KXNBAREB and KXNBAAST (seen in public projects that read them, 2026-11)
// and, unconfirmed, KXNBA3PT for threes; a series Kalshi does not list
// simply returns no events. Each contract is a yes / no on "N or more", the
// same win event as a sportsbook Over N-0.5, so one contract becomes one
// two-way quote: Over = buy yes at the ask, Under = buy no at its ask
// (1 - the yes bid). Only a tight market counts: both sides quoted, the
// spread at most 10 cents (`KALSHI_PROPS.maxSpread`), the price between 3
// and 97 cents. The quote is tied to PropLine's own event for the same game
// (ET date and the two team codes), so it sits beside the other books under
// the same strict rules (normalizeQuotes' shape, book `kalshi`): the board,
// the scan's picks, the line history, the stale-line flag and the MCP all
// read it as one more operator. No key, no AI; at most 8 reads a reference
// read (4 series, 2 pages each), cached with it. Kill switch:
// SPORTS_KALSHI_PROPS=0 (Vercel / Actions, or the Owner Settings switch).
import { nbaName, shinProbabilities, VIG_METHOD } from './nba-market.mjs';
import { kalshiAbbrs, parseKalshiGameTicker, KALSHI_BASE, NICKNAMES } from './win-by.mjs';
import { localDate } from './time.mjs';

export const KALSHI_PROPS_VERSION = 'kalshi-props-1';
export const KALSHI_PROP_SERIES = Object.freeze({ nba: Object.freeze({ KXNBAPTS: 'points', KXNBAREB: 'rebounds', KXNBAAST: 'assists', KXNBA3PT: 'threes' }) });
export const KALSHI_PROPS = Object.freeze({ maxSpread: 0.10, minPrice: 0.03, maxPrice: 0.97, pages: 2, budgetMs: 8000 });
export const kalshiPropsOn = (env = process.env) => String(env?.SPORTS_KALSHI_PROPS ?? '').trim() !== '0';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v == null || v === '' ? null : isNum(Number(v)) ? Number(v) : null);
const dollars = (m, key) => { const d = num(m?.[key + '_dollars']); if (d != null) return d; const c = num(m?.[key]); return c != null ? c / 100 : null; };
const r4 = (v) => Math.round(v * 10000) / 10000;
// A chance as an American price (the shape the other books carry).
export function americanOf(p) {
  if (!(p > 0 && p < 1)) return null;
  return Math.round(p >= 0.5 ? -100 * p / (1 - p) : 100 * (1 - p) / p);
}

// "Jalen Brunson: 25+ points" → { name, threshold: 24.5 }. The label first,
// then the strike fields: floor_strike 24.5, or a whole number with its
// strike_type (greater = above N, greater_or_equal = N or more).
export function parseKalshiProp(m) {
  for (const text of [m?.yes_sub_title, m?.title, m?.subtitle]) {
    const s = String(text || '').trim();
    let x = /^(.+?):\s*(\d+)\+/.exec(s) || /^(?:will\s+)?(.+?)\s+(?:score|record|have|get|make|hit)\s+(\d+)\+/i.exec(s);
    if (x && nbaName(x[1])) return { name: x[1].trim(), threshold: Number(x[2]) - 0.5 };
  }
  const name = String(m?.yes_sub_title || m?.title || '').split(':')[0].trim();
  const fs = num(m?.floor_strike);
  if (!nbaName(name) || fs == null) return null;
  if (fs % 1 === 0.5) return { name, threshold: fs };
  if (Number.isInteger(fs) && m?.strike_type === 'greater') return { name, threshold: fs + 0.5 };
  if (Number.isInteger(fs) && m?.strike_type === 'greater_or_equal') return { name, threshold: fs - 0.5 };
  return null;
}

// One contract as a two-way quote, or null when the market is not tight.
export function kalshiQuoteOf(m) {
  const bid = dollars(m, 'yes_bid'), ask = dollars(m, 'yes_ask');
  if (!isNum(bid) || !isNum(ask) || bid <= 0 || ask >= 1 || ask < bid) return null;
  if (ask - bid > KALSHI_PROPS.maxSpread || bid < KALSHI_PROPS.minPrice || ask > KALSHI_PROPS.maxPrice) return null;
  if (String(m?.status || 'active').toLowerCase().match(/closed|settled|finalized|determined/)) return null;
  const over = ask, under = 1 - bid;
  return { over, under, margin: over + under - 1 };
}

// A PropLine team name ("Golden State Warriors", or a code) as our code.
export function nbaCodeOf(name, teamCode) {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  for (const [code, nick] of Object.entries(NICKNAMES.nba)) if (s === nick || s.endsWith(' ' + nick)) return code;
  const c = teamCode ? teamCode(s, 'nba') : s;
  return NICKNAMES.nba[c] ? c : null;
}

// PropLine's events by (ET date, Kalshi away+home codes).
function eventIndex(events, teamCode) {
  const idx = new Map();
  for (const e of events || []) {
    const start = Date.parse(e?.commence_time || '');
    if (!Number.isFinite(start) || e?.live) continue;
    const home = nbaCodeOf(e.home_team, teamCode), away = nbaCodeOf(e.away_team, teamCode);
    if (!home || !away) continue;
    const date = localDate(start, 'America/New_York');
    // Away team first is Kalshi's usual order; the other order is kept too.
    for (const a of kalshiAbbrs(away, 'nba')) for (const h of kalshiAbbrs(home, 'nba')) {
      idx.set(date + '|' + a + h, e);
      if (!idx.has(date + '|' + h + a)) idx.set(date + '|' + h + a, e);
    }
  }
  return idx;
}

// Read the open ladders and tie them to PropLine's events. Never throws:
// returns { state, quotes, series: { ticker: { events, matched, quotes } } }.
export async function readKalshiProps({ events, now = Date.now(), fetchJson, fetchImpl, teamCode, env = process.env, sport = 'nba' }) {
  const series = KALSHI_PROP_SERIES[sport];
  if (!series) return { state: 'skipped', quotes: [] };
  if (!kalshiPropsOn(env)) return { state: 'off', quotes: [] };
  const idx = eventIndex(events, teamCode);
  const out = { state: 'unavailable', version: KALSHI_PROPS_VERSION, quotes: [], series: {} };
  const observed = new Date(now).toISOString();
  const work = Promise.all(Object.entries(series).map(async ([ticker, stat]) => {
    const st = out.series[ticker] = { ok: false, events: 0, matched: 0, quotes: 0 };
    try {
      let cursor = '', pages = 0;
      do {
        const data = await fetchJson(`${KALSHI_BASE}/events?series_ticker=${ticker}&status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {}, fetchImpl, 24 * 1024 * 1024);
        st.ok = true;
        for (const evt of Array.isArray(data?.events) ? data.events : []) {
          st.events++;
          const t = parseKalshiGameTicker(evt?.event_ticker);
          const e = t && idx.get(t.date + '|' + t.teams);
          if (!e || !(Date.parse(e.commence_time) > now)) continue;
          st.matched++;
          const seen = new Set();
          for (const m of Array.isArray(evt.markets) ? evt.markets : []) {
            const who = parseKalshiProp(m), q = who && kalshiQuoteOf(m);
            if (!q || who.threshold < 0 || who.threshold > 1000) continue;
            const key = nbaName(who.name) + '|' + who.threshold;
            if (seen.has(key)) continue; // one contract per player and line
            seen.add(key);
            const [overFair, underFair] = shinProbabilities([q.over, q.under]);
            const side = (p) => ({ price: americanOf(p), implied: r4(p), observed_utc: observed, book_updated_at: null, last_change_at: null, provider_player_id: null });
            out.quotes.push({ event_id: String(e.id), home_team: e.home_team, away_team: e.away_team, start_utc: e.commence_time, book: 'kalshi', stat,
              player_name: who.name, player_key: nbaName(who.name), threshold: who.threshold, sides: { over: side(q.over), under: side(q.under) },
              over_probability: overFair, under_probability: underFair, vig_method: VIG_METHOD, margin: r4(q.margin), observed_utc: observed,
              kalshi_ticker: String(m.ticker || '') || null });
            st.quotes++;
          }
        }
        cursor = data?.cursor || '';
        pages++;
      } while (cursor && pages < KALSHI_PROPS.pages);
      st.done = true;
    } catch (err) { st.error = Number.isInteger(err?.status) ? 'http_' + err.status : err?.name === 'TimeoutError' ? 'timeout' : 'network'; }
  }));
  // A slow Kalshi must not hold the board: after budgetMs the lines read so
  // far are kept (each line is complete when added) and the rest dropped.
  let timer;
  const late = await Promise.race([work.then(() => false), new Promise((r) => { timer = setTimeout(() => r(true), KALSHI_PROPS.budgetMs); })]);
  clearTimeout(timer);
  const series2 = Object.fromEntries(Object.entries(out.series).map(([t, { done, ...st }]) => [t, late && !done && !st.error ? { ...st, error: 'timeout' } : st]));
  return { ...out, quotes: [...out.quotes], series: series2, state: Object.values(series2).some((s) => s.ok) ? 'ok' : 'unavailable', ...(late ? { timed_out: true } : {}) };
}

// Counts for a public log line: no player, only numbers per series.
export function kalshiPropsLine(k) {
  if (!k || k.state === 'skipped') return '';
  if (k.state === 'off') return 'kalshi_props=off';
  const parts = Object.entries(k.series || {}).map(([t, s]) => `${t}:${s.ok ? `${s.matched}/${s.events} games ${s.quotes} lines` : s.error || 'unavailable'}`);
  return `kalshi_props=${k.state} ${parts.join(' ')}`;
}
