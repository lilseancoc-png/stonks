// Futures from the prediction markets (2026-12-10, build 3 of the Kalshi /
// Polymarket plan): champion, conference, division, top seed, best record,
// awards (MVP, rookie, defense, coach...), playoff spots and win totals, read
// once a data run from Kalshi's and Polymarket US's free public APIs into
// `<sport>/venue-futures.json`.
//
// Read-only, no key and no account: nothing is ever ordered. Each outcome
// keeps its bid / ask, mid, cost of a $1 payout after the venue's fee, and,
// in a one-winner market, its share of the venue's book (the mids scaled to
// add up to 100%, which takes the venue's overround out). Team outcomes carry
// our team code; both venues' chances sit side by side with their average.
// A dated daily point per outcome (60 days) gives the 1-day and 7-day moves.
// Context only: nothing here reaches a pick, a grade or a model.
// No AI. Switch: Owner Settings site switch `SPORTS_PM_FUTURES` (0 = off).
import { KALSHI_BASE, NICKNAMES } from './win-by.mjs';
import { teamIs, venueFee } from './venue-games.mjs';
import { soccerTeamByName } from './espn-soccer.mjs';
import { americanOf } from './kalshi-props.mjs';

export const VENUE_FUTURES_VERSION = 'venue-futures-1';
export const venueFuturesOn = (env = process.env) => String(env?.SPORTS_PM_FUTURES ?? '').trim() !== '0';
export const FUTURES_RULES = Object.freeze({
  maxOutcomes: 40,        // per market and venue, by chance
  minMid: 0.005,          // an outcome quoted at 0 / 1 cent or wider is still counted in the book; shown from half a cent
  wideSpread: 0.10,       // wider than this: shown, flagged `wide`
  pmUsPages: 8,           // Polymarket US events pages (100 each) per tag
  budgetMs: 60000,        // a slow venue never holds the data job
  historyDays: 60,
  staleHours: 36,         // the data job runs twice a day
});
export const FUTURES_VENUES = Object.freeze({
  kalshi: Object.freeze({ name: 'Kalshi', url: 'https://kalshi.com', fee: 'Kalshi fee: 0.07 x C x P x (1 - P) an order of C contracts, rounded up to the cent (one contract counted)' }),
  polymarket_us: Object.freeze({ name: 'Polymarket US', url: 'https://polymarket.us', fee: 'Polymarket US fee: the market fee rate x P x (1 - P) a contract' }),
});

// The markets read, per sport. kind: team | player | win_total. one: one
// winner (shares scaled to 100%); false = several can win (playoff spots).
// kalshi: series tried in order, the first with an open event is used (two
// names where Kalshi lists both). pm: Polymarket US event slug pattern.
// Checked live 2026-12-10 (Kalshi series list; Polymarket US /v1/events by
// tagSlug); MLB's Polymarket slugs are the pattern its other leagues use.
// kalshiEvent: a pattern on the event ticker when one series holds several
// markets (KXNBARECORD lists the best and the worst record). Re-checked live
// 2026-12-11: NBA best record moved to KXNBARECORD (KXNBAMOSTWINS is a
// "65+ / 67+ / 70+ / 72+ wins" threshold ladder, not a team market, and was
// scaled as one: "65+ wins" showed as 57%); the World Series is Kalshi
// KXMLB (KXMLBWS has no open event) and Polymarket US mlb-ws-<date>-w.
const M = (key, label, kind, kalshi, pm, extra = {}) => Object.freeze({ key, label, kind, kalshi, pm, one: true, ...extra });
const NBA_DIVS = ['ATLANTIC', 'CENTRAL', 'SOUTHEAST', 'NORTHWEST', 'PACIFIC', 'SOUTHWEST'];
const NFL_DIVS = ['AFCEAST', 'AFCNORTH', 'AFCSOUTH', 'AFCWEST', 'NFCEAST', 'NFCNORTH', 'NFCSOUTH', 'NFCWEST'];
const MLB_DIVS = ['ALEAST', 'ALCENT', 'ALWEST', 'NLEAST', 'NLCENT', 'NLWEST'];
const cap = (s) => s.charAt(0) + s.slice(1).toLowerCase();
export const FUTURES_MARKETS = Object.freeze({
  nba: [
    M('champion', 'NBA champion', 'team', ['KXNBA'], /^nba-champ-.*-w$/),
    M('east', 'Eastern Conference champion', 'team', ['KXNBAEAST'], /^nba-eastconf-/),
    M('west', 'Western Conference champion', 'team', ['KXNBAWEST'], /^nba-westconf-/),
    M('east_1_seed', 'East 1 seed', 'team', ['KXNBAEAST1SEED'], /^nba-eastseed1-/),
    M('west_1_seed', 'West 1 seed', 'team', ['KXNBAWEST1SEED'], /^nba-westseed1-/),
    M('best_record', 'Best regular-season record', 'team', ['KXNBARECORD'], /^nba-\d{4}-\d{2}-\d{2}-bestrecord$/, { kalshiEvent: /BEST$/i }),
    M('cup', 'NBA Cup', 'team', ['KXNBACUP'], /^nba-cup-\d/),
    ...NBA_DIVS.map((d) => M('div_' + d.toLowerCase(), `${cap(d)} Division`, 'team', ['KXNBA' + d], null)),
    M('playoffs', 'Makes the playoffs', 'team', ['KXNBAPLAYOFF'], /^nba-playoffs-.*-q$/, { one: false }),
    M('mvp', 'MVP', 'player', ['KXNBAMVP'], /^nba-mvp-/),
    M('roy', 'Rookie of the Year', 'player', ['KXNBAROY'], /^nba-roy-/),
    M('dpoy', 'Defensive Player of the Year', 'player', ['KXNBADPOY'], /^nba-dpoy-/),
    M('sixth_man', 'Sixth Man of the Year', 'player', ['KXNBASIXTH'], /^nba-smoy-/),
    M('most_improved', 'Most Improved Player', 'player', ['KXNBAMIMP'], /^nba-mip-/),
    M('clutch', 'Clutch Player of the Year', 'player', ['KXNBACLUTCH'], null),
    M('coach', 'Coach of the Year', 'player', ['KXNBACOY'], /^nba-coy-/),
    M('finals_mvp', 'Finals MVP', 'player', ['KXNBAFINMVP'], /^nba-finmvp-/),
    M('win_totals', 'Regular-season win totals', 'win_total', [], /^nba-\d{4}-\d{2}-\d{2}-wintotals$/, { one: false }),
  ],
  nfl: [
    M('champion', 'Super Bowl', 'team', ['KXSB'], /^nfl-champ-.*-w$/),
    M('afc', 'AFC champion', 'team', ['KXNFLAFCCHAMP', 'KXAFC'], /^nfl-afcchamp-/),
    M('nfc', 'NFC champion', 'team', ['KXNFLNFCCHAMP', 'KXNFC'], /^nfl-nfcchamp-/),
    ...NFL_DIVS.map((d) => M('div_' + d.toLowerCase(), `${d.slice(0, 3)} ${cap(d.slice(3))}`, 'team', ['KXNFL' + d], new RegExp(`^nfl-${d.toLowerCase()}-`))),
    M('best_record', 'Best regular-season record', 'team', [], /^nfl-bestrecord-/),
    M('playoffs', 'Makes the playoffs', 'team', ['KXNFLPLAYOFF'], null, { one: false }),
    M('mvp', 'MVP', 'player', ['KXNFLMVP'], /^nfl-mvp-/),
    M('opoy', 'Offensive Player of the Year', 'player', ['KXNFLOPOY', 'KXNFLOPOTY'], /^nfl-opoy-/),
    M('dpoy', 'Defensive Player of the Year', 'player', ['KXNFLDPOY', 'KXNFLDPOTY'], /^nfl-dpoy-/),
    M('oroy', 'Offensive Rookie of the Year', 'player', ['KXNFLOROY', 'KXNFLOROTY'], /^nfl-oroy-/),
    M('droy', 'Defensive Rookie of the Year', 'player', ['KXNFLDROTY'], /^nfl-droy-/),
    M('comeback', 'Comeback Player of the Year', 'player', ['KXNFLCPOTY'], /^nfl-cbpoty-/),
    M('coach', 'Coach of the Year', 'player', ['KXNFLCOTY'], /^nfl-coty-/),
    M('win_totals', 'Regular-season win totals', 'win_total', [], /^nfl-wins-\d{4}-\d{2}-\d{2}-[a-z]+$/, { one: false }),
  ],
  mlb: [
    M('champion', 'World Series', 'team', ['KXMLB', 'KXMLBWS'], /^mlb-(?:champ-|ws-\d{4}-\d{2}-\d{2}-w$)/),
    M('al', 'AL pennant', 'team', ['KXMLBAL'], /^mlb-alchamp-/),
    M('nl', 'NL pennant', 'team', ['KXMLBNL', 'KXWSNL'], /^mlb-nlchamp-/),
    ...MLB_DIVS.map((d) => M('div_' + d.toLowerCase(), `${d.slice(0, 2)} ${cap(d.slice(2))}`, 'team', ['KXMLB' + d], null)),
    M('best_record', 'Best regular-season record', 'team', ['KXMLBBESTRECORD'], /^mlb-bestrecord-/),
    M('playoffs', 'Makes the playoffs', 'team', ['KXMLBPLAYOFFS'], null, { one: false }),
    M('al_mvp', 'AL MVP', 'player', ['KXMLBALMVP'], /^mlb-almvp-/),
    M('nl_mvp', 'NL MVP', 'player', ['KXMLBNLMVP'], /^mlb-nlmvp-/),
    M('al_cy', 'AL Cy Young', 'player', ['KXMLBALCY'], /^mlb-alcy-/),
    M('nl_cy', 'NL Cy Young', 'player', ['KXMLBNLCY'], /^mlb-nlcy-/),
    M('al_roy', 'AL Rookie of the Year', 'player', ['KXMLBALROTY'], null),
    M('nl_roy', 'NL Rookie of the Year', 'player', ['KXMLBNLROTY'], null),
  ],
  soccer: [
    M('eng_title', 'Premier League champion', 'team', ['KXPREMIERLEAGUE'], /^epl-title-/, { league: 'eng.1', tag: 'epl' }),
    M('eng_top4', 'Premier League top 4', 'team', ['KXEPLTOP4'], null, { league: 'eng.1', one: false }),
    M('eng_relegation', 'Premier League relegation', 'team', ['KXEPLRELEGATION'], null, { league: 'eng.1', one: false }),
    M('esp_title', 'La Liga champion', 'team', ['KXLALIGA'], null, { league: 'esp.1' }),
    M('ger_title', 'Bundesliga champion', 'team', ['KXBUNDESLIGA'], null, { league: 'ger.1' }),
    M('ita_title', 'Serie A champion', 'team', ['KXSERIEA'], null, { league: 'ita.1' }),
    M('fra_title', 'Ligue 1 champion', 'team', ['KXLIGUE1'], null, { league: 'fra.1' }),
    M('ucl_winner', 'Champions League winner', 'team', ['KXUEFACL', 'KXUCL'], /^ucl-final-/, { league: 'uefa.champions', tag: 'ucl' }),
    M('mls_cup', 'MLS Cup', 'team', ['KXMLS'], /^mls-winner-/, { league: 'usa.1', tag: 'mls' }),
  ],
});
const PM_TAGS = { nba: ['nba'], nfl: ['nfl'], mlb: ['mlb'], soccer: ['epl', 'ucl', 'mls'] };
const PM_EVENTS = 'https://gateway.polymarket.us/v1/events';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v == null || v === '' ? null : isNum(Number(v)) ? Number(v) : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
export const normName = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(jr|sr|ii|iii|iv)\b/g, '').trim().replace(/\s+/g, ' ');
const etDate = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const errKind = (err) => (Number.isInteger(err?.status) ? 'http_' + err.status : err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout'
  : /too large/i.test(String(err?.message || '')) ? 'too_large' : 'network');

// Our team code for a venue's team ({ name, abbreviation, safeName }), or null.
// A Champions League club keeps the league it was first stored under (its home
// league), so a Champions League market looks the name up across every
// league, as the game lines do (`nameLeague` in venue-games.mjs); before
// 2026-12-11 such clubs got no code and the two venues' names split one club
// into two rows.
const nameLeague = (league) => (league === 'uefa.champions' ? null : league);
export function futuresTeamCode(sport, t, { teams = null, league = null } = {}) {
  if (!t) return null;
  if (sport === 'soccer') {
    for (const n of [t.name, t.safeName, t.shortName]) { const c = n ? soccerTeamByName(teams, n, nameLeague(league)) : null; if (c) return c; }
    return null;
  }
  for (const code of Object.keys(NICKNAMES[sport] || {})) if (teamIs(sport, t, code)) return code;
  return null;
}

// One outcome: its quote, the cost of a $1 payout after the fee, volume.
function outcome(venue, { name, team = null, line = null, bid, ask, prev = null, vol = null, vol24 = null, oi = null, rate = null }) {
  if (!isNum(bid) || !isNum(ask) || ask <= 0 || ask > 1 || bid < 0 || ask < bid) return null;
  const mid = (bid + ask) / 2;
  const cost = ask < 1 ? ask + venueFee(venue, ask, rate) : null;
  return {
    name: String(name || '').trim() || null, ...(team ? { team } : {}), ...(line != null ? { line } : {}),
    bid: r4(bid), ask: r4(ask), mid: r4(mid), ...(ask - bid > FUTURES_RULES.wideSpread + 1e-9 ? { wide: true } : {}),
    cost: r4(cost), american: cost != null ? americanOf(cost) : null,
    ...(prev != null ? { prev: r4(prev) } : {}), ...(vol != null ? { volume: Math.round(vol) } : {}), ...(vol24 != null ? { volume_24h: Math.round(vol24) } : {}), ...(oi != null ? { open_interest: Math.round(oi) } : {}),
  };
}
// The venue's book for one market, with each outcome's fair chance (`fair`);
// the overround is kept as `book_sum` and the top outcomes are kept.
//
// One winner (2026-12-31, FAIR_METHOD 2): the chances must add up to 100%, and
// each one sits somewhere between its bid and its ask, so every outcome moves
// the same share of the way from its middle price toward its bid (or toward
// its ask when the middles add up to less than 100%) until they do. Until then
// every middle price was divided by the book's sum. Most of that excess is
// longshots quoted 0 to 1 cent, so the favorites paid for it: on the saved
// Dec 20 books 42 of 63 favorites read under their own bid (now 1). The two
// venues also sit closer together (1.2 points apart, 1.3 before).
export const FAIR_METHOD = 2;
export function oneWinnerChances(quoted) {
  const sum = quoted.reduce((a, o) => a + o.mid, 0), half = quoted.reduce((a, o) => a + (o.ask - o.bid) / 2, 0);
  const t = half > 0 ? Math.max(-1, Math.min(1, (sum - 1) / half)) : 0;
  const v = quoted.map((o) => Math.max(0, o.mid - t * (o.ask - o.bid) / 2)), s = v.reduce((a, b) => a + b, 0);
  return v.map((x) => (s > 0 ? x / s : 0));
}
export function venueBook(def, list) {
  const quoted = list.filter(Boolean);
  if (!quoted.length) return null;
  const sum = quoted.reduce((a, o) => a + o.mid, 0);
  const one = def.one && def.kind !== 'win_total' && sum > 0.5;
  const fair = one ? oneWinnerChances(quoted) : quoted.map((o) => o.mid);
  quoted.forEach((o, i) => { o.fair = r4(fair[i]); });
  const kept = quoted.filter((o) => o.mid >= FUTURES_RULES.minMid).sort((a, b) => b.fair - a.fair || String(a.name).localeCompare(String(b.name))).slice(0, def.kind === 'win_total' ? 160 : FUTURES_RULES.maxOutcomes);
  return { book_sum: r4(sum), outcomes_quoted: quoted.length, outcomes: kept };
}

// ---- Kalshi --------------------------------------------------------------------
const dollars = (m, key) => { const d = num(m?.[key + '_dollars']); if (d != null) return d; const c = num(m?.[key]); return c != null ? c / 100 : null; };
const fp = (m, key) => num(m?.[key + '_fp']) ?? num(m?.[key]);
export function kalshiFutureOutcomes(sport, def, evt, opts = {}) {
  const out = [];
  for (const m of Array.isArray(evt?.markets) ? evt.markets : []) {
    if (/closed|settled|finalized|determined/i.test(String(m?.status || ''))) continue;
    const name = String(m?.yes_sub_title || m?.subtitle || '').trim();
    const suffix = String(m?.ticker || '').split('-').pop();
    const team = def.kind === 'team' ? futuresTeamCode(sport, { name, abbreviation: suffix }, { ...opts, league: def.league || null }) : null;
    out.push(outcome('kalshi', { name, team, bid: dollars(m, 'yes_bid') ?? 0, ask: dollars(m, 'yes_ask'), prev: dollars(m, 'previous_price'), vol: fp(m, 'volume'), vol24: fp(m, 'volume_24h'), oi: fp(m, 'open_interest') }));
  }
  return out;
}
// Kalshi answered 429 (too many requests) inside the NBA, NFL and MLB
// futures reads on 2026-12-10 and 12-11, and each refused series was simply
// skipped (NBA DPOY / coach / Finals MVP and five NFL awards showed one
// venue). Since 2026-12-11 the reads start at least `kalshiGapMs` apart and a
// 429 waits and asks once more (twice at most), inside the time budget.
export const KALSHI_PACE = Object.freeze({ gapMs: 250, retryWaitMs: [1500, 4000] });
async function kalshiGet(ctx, url, st) {
  for (let attempt = 0; ; attempt++) {
    const wait = ctx.lastKalshi ? KALSHI_PACE.gapMs - (Date.now() - ctx.lastKalshi) : 0;
    if (wait > 0) await ctx.sleep(wait);
    ctx.lastKalshi = Date.now();
    st.requests++;
    try { return await ctx.fetchJson(url); } catch (err) {
      if (err?.status !== 429 || attempt >= KALSHI_PACE.retryWaitMs.length || ctx.late()) throw err;
      st.retried = (st.retried || 0) + 1;
      await ctx.sleep(KALSHI_PACE.retryWaitMs[attempt]);
    }
  }
}
async function readKalshi(ctx) {
  const { sport, out, opts } = ctx;
  const st = out.venues.kalshi = { state: 'unavailable', series: 0, events: 0, markets: 0, requests: 0 };
  for (const def of FUTURES_MARKETS[sport] || []) {
    for (const ticker of def.kalshi) {
      if (ctx.late()) return;
      let data;
      try { data = await kalshiGet(ctx, `${KALSHI_BASE}/events?series_ticker=${ticker}&status=open&with_nested_markets=true&limit=20`, st); }
      catch (err) { st.error = errKind(err); continue; }
      st.state = 'ok';
      // The current season's event: the one closing first (a series can list next season too).
      // A one-winner market reads only an event Kalshi marks mutually
      // exclusive (a threshold ladder such as "65+ wins" is not one winner).
      const oneWinner = def.one && def.kind !== 'win_total';
      const events = (Array.isArray(data?.events) ? data.events : []).filter((e) => Array.isArray(e?.markets) && e.markets.length
        && (!def.kalshiEvent || def.kalshiEvent.test(String(e.event_ticker || '')))
        && !(oneWinner && e.mutually_exclusive === false));
      if (!events.length) continue;
      st.series++;
      const closeOf = (e) => Math.min(...e.markets.map((m) => Date.parse(m.close_time || m.expiration_time || '') || Infinity));
      const evt = events.slice().sort((a, b) => closeOf(a) - closeOf(b))[0];
      st.events++;
      const book = venueBook(def, kalshiFutureOutcomes(sport, def, evt, opts));
      if (book) {
        st.markets++;
        const close = closeOf(evt);
        addVenue(out, def, 'kalshi', { event: evt.event_ticker, title: evt.title || null, season: evt.sub_title || null, closes_utc: Number.isFinite(close) ? new Date(close).toISOString() : null,
          url: `https://kalshi.com/markets/${ticker.toLowerCase()}`, ...book });
      }
      break; // the first series with an open event is the market
    }
  }
}

// ---- Polymarket US -------------------------------------------------------------
export function pmUsFutureOutcomes(sport, def, evt, opts = {}) {
  const out = [];
  for (const m of Array.isArray(evt?.markets) ? evt.markets : []) {
    if (m?.closed === true || m?.active === false || String(m?.marketType || m?.sportsMarketType || '') !== 'futures') continue;
    const side = (m.marketSides || []).find((s) => s?.long) || (m.marketSides || [])[0] || null;
    const t = side?.team || null;
    // Win totals: "Memphis 29+ wins" (line 29: 29 or more, over 28.5) or,
    // per NFL team, "4.5+ Wins" (over 4.5) with the team on the market side.
    const name = String(m.title || m.titleShort || '').replace(/\s*\d+(?:\.\d+)?\+\s*wins?$/i, '').trim() || String(t?.name || '').trim();
    const team = def.kind === 'player' ? null : futuresTeamCode(sport, t || { name }, { ...opts, league: def.league || null });
    let line = null;
    if (def.kind === 'win_total') {
      const n = num(m.line) ?? num(/(\d+(?:\.\d+)?)\+\s*wins?/i.exec(m.title || '')?.[1]);
      if (n == null) continue;
      line = Number.isInteger(n) ? n - 0.5 : n;
    }
    out.push(outcome('polymarket_us', { name, team, line, bid: num(m.bestBidQuote?.value) ?? 0, ask: num(m.bestAskQuote?.value), rate: num(m.feeCoefficient) }));
  }
  return out;
}
async function readPmUs(ctx) {
  const { sport, fetchJson, out, opts } = ctx;
  const st = out.venues.polymarket_us = { state: 'unavailable', pages: 0, events: 0, markets: 0, requests: 0 };
  const defs = (FUTURES_MARKETS[sport] || []).filter((d) => d.pm);
  const found = new Map(); // def.key -> [events]
  for (const tag of PM_TAGS[sport] || []) {
    for (let page = 0; page < FUTURES_RULES.pmUsPages; page++) {
      if (ctx.late()) break;
      let data;
      try { st.requests++; data = await fetchJson(`${PM_EVENTS}?limit=100&offset=${page * 100}&active=true&closed=false&tagSlug=${tag}`); }
      catch (err) { st.error = errKind(err); break; }
      st.state = 'ok'; st.pages++;
      const events = Array.isArray(data?.events) ? data.events : [];
      for (const evt of events) {
        const def = defs.find((d) => d.pm.test(String(evt?.slug || '')) && (!d.tag || d.tag === tag));
        if (!def || evt?.closed === true) continue;
        st.events++;
        if (!found.has(def.key)) found.set(def.key, []);
        found.get(def.key).push(evt);
      }
      if (events.length < 100) break;
    }
  }
  for (const def of defs) {
    const events = found.get(def.key);
    if (!events?.length) continue;
    // Win totals: one event per team (NFL) or one for the league (NBA); others: the soonest-ending event.
    const use = def.kind === 'win_total' ? events : [events.slice().sort((a, b) => (Date.parse(a.endDate) || Infinity) - (Date.parse(b.endDate) || Infinity))[0]];
    const book = venueBook(def, use.flatMap((e) => pmUsFutureOutcomes(sport, def, e, opts)));
    if (!book) continue;
    st.markets++;
    const first = use[0];
    addVenue(out, def, 'polymarket_us', { event: first.slug, title: first.title || null, season: null, closes_utc: first.endDate || null,
      url: use.length === 1 ? `https://polymarket.us/event/${encodeURIComponent(first.slug)}` : 'https://polymarket.us', ...book });
  }
}

function addVenue(out, def, venue, book) {
  const m = (out.markets[def.key] ||= { key: def.key, label: def.label, kind: def.kind, one_winner: def.one && def.kind !== 'win_total', ...(def.league ? { league: def.league } : {}), venues: {} });
  m.venues[venue] = book;
}

// One merged list per market: an outcome (team code, or the name for
// players / unmatched teams) with each venue's chance and their average.
// A wide quote (bid to ask over 10 cents, often 0 to 97 cents on Polymarket
// US) is noise: it counts in the average only when no venue quotes that
// outcome tight (the row is then flagged `wide`), and the venue gap compares
// tight quotes only. Fixed 2026-12-11: a 0-97 cent Polymarket US quote put
// Cleveland at 6% for the NBA's best record (Kalshi 1.4%) and Slovan
// Bratislava 8th to win the Champions League (Kalshi 0.45%).
const keyOf = (o) => (o.team ? 't:' + o.team : 'n:' + normName(o.name)) + (o.line != null ? '@' + o.line : '');
export function mergeFutures(market) {
  const by = new Map();
  for (const [venue, book] of Object.entries(market.venues || {})) {
    for (const o of book.outcomes || []) {
      const k = keyOf(o);
      const row = by.get(k) || { name: o.name, ...(o.team ? { team: o.team } : {}), ...(o.line != null ? { line: o.line } : {}), chances: {}, wideAt: {} };
      row.chances[venue] = o.fair;
      if (o.wide) row.wideAt[venue] = true;
      by.set(k, row);
    }
  }
  const rows = [...by.values()].map(({ wideAt, ...r }) => {
    const all = Object.entries(r.chances).filter(([, c]) => isNum(c));
    const tight = all.filter(([v]) => !wideAt[v]).map(([, c]) => c);
    const v = tight.length ? tight : all.map(([, c]) => c);
    const avg = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    const both = tight.length === 2 ? r4(Math.abs(tight[0] - tight[1])) : null;
    return { ...r, chance: r4(avg), ...(both != null ? { venue_gap: both } : {}), ...(!tight.length && all.length ? { wide: true } : {}) };
  });
  return rows.sort((a, b) => (b.chance ?? 0) - (a.chance ?? 0) || String(a.name).localeCompare(String(b.name)));
}

// The daily history: one point per outcome per ET day (the average chance),
// 60 days kept. Moves: against the newest point 1 and 7+ days back. A point of
// a one-winner market carries the method its chance was worked out with, and a
// move never compares two methods (so those read "–" for the first days).
export function updateFuturesHistory(prior, markets, now = Date.now()) {
  const day = etDate(now), keep = etDate(now - FUTURES_RULES.historyDays * 86400000);
  const hist = {};
  for (const [k, pts] of Object.entries(prior?.history || {})) {
    const kept = (Array.isArray(pts) ? pts : []).filter((p) => Array.isArray(p) && p[0] >= keep && p[0] !== day);
    if (kept.length) hist[k] = kept;
  }
  for (const m of Object.values(markets)) for (const r of m.outcomes || []) {
    if (!isNum(r.chance)) continue;
    const k = `${m.key}|${keyOf(r)}`;
    (hist[k] ||= []).push(m.one_winner ? [day, r.chance, FAIR_METHOD] : [day, r.chance]);
  }
  return hist;
}
export function futuresMoves(hist, key, now = Date.now()) {
  const all = (hist?.[key] || []).slice().sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!all.length) return {};
  const last = all[all.length - 1], pts = all.filter((p) => (p[2] || 1) === (last[2] || 1));
  const back = (days) => { const cut = etDate(Date.parse(last[0] + 'T12:00:00Z') - days * 86400000); const p = pts.filter((x) => x[0] <= cut).pop(); return p ? r4(last[1] - p[1]) : null; };
  return { move_1d: back(1), move_7d: back(7), days_kept: pts.length };
}

// Read every venue for one sport. Never throws. `fetchJson(url)` returns
// parsed JSON or throws; `teams` is soccer's club registry; `prior` the stored
// record (its history carries on).
export async function readVenueFutures({ sport, teams = null, prior = null, now = Date.now(), fetchJson, env = process.env, venues = Object.keys(FUTURES_VENUES), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const out = { version: VENUE_FUTURES_VERSION, sport, fetched_utc: new Date(now).toISOString(), state: 'unavailable', venues: {}, markets: {} };
  if (!venueFuturesOn(env)) return { ...out, state: 'off' };
  if (!FUTURES_MARKETS[sport]) return { ...out, state: 'no_markets' };
  const started = Date.now();
  const ctx = { sport, fetchJson, out, opts: { teams }, sleep, lastKalshi: 0, late: () => Date.now() - started > FUTURES_RULES.budgetMs };
  const readers = { kalshi: readKalshi, polymarket_us: readPmUs };
  let timer;
  const late = await Promise.race([
    Promise.all(venues.filter((v) => readers[v]).map((v) => readers[v](ctx).catch(() => {}))).then(() => false),
    new Promise((r) => { timer = setTimeout(() => r(true), FUTURES_RULES.budgetMs + 5000); }),
  ]);
  clearTimeout(timer);
  if (late) out.timed_out = true;
  const snap = JSON.parse(JSON.stringify(out)); // a late reader cannot change it after the return
  for (const m of Object.values(snap.markets)) m.outcomes = mergeFutures(m);
  snap.state = Object.values(snap.venues).some((s) => s.state === 'ok') && Object.keys(snap.markets).length ? 'ok' : 'unavailable';
  snap.history = updateFuturesHistory(prior, snap.state === 'ok' ? snap.markets : {}, now);
  return snap;
}

// Counts for the public log line (no team, player or price).
export function venueFuturesLine(rec) {
  if (!rec || rec.state === 'off') return 'prediction-market futures off';
  const parts = Object.keys(FUTURES_VENUES).filter((k) => rec.venues?.[k]).map((k) => { const s = rec.venues[k]; return `${k}=${s.state}${s.error ? `(${s.error})` : ''} markets=${s.markets} requests=${s.requests}`; });
  return `prediction-market futures: ${parts.join(' ')}; ${Object.keys(rec.markets || {}).length} markets${rec.timed_out ? ' (time limit reached)' : ''}`;
}

// The MCP / route view. No market: one line per market (leader, venues).
// A market: every outcome with each venue's chance, cost after the fee, the
// 1-day / 7-day moves and volume. team / player narrow every market.
export function futuresView(rec, { market = null, team = null, player = null, limit = 25, now = Date.now() } = {}) {
  if (!rec || rec.state !== 'ok') return { state: rec?.state || 'empty', markets: [] };
  const age = (now - Date.parse(rec.fetched_utc)) / 3600000;
  const tm = team ? String(team).toLowerCase() : null, pl = player ? normName(player) : null;
  const pick = (r) => (!tm || r.team === tm) && (!pl || normName(r.name).includes(pl));
  const detail = (m) => {
    const rows = (m.outcomes || []).filter(pick).slice(0, limit).map((r) => {
      const per = {};
      for (const [v, book] of Object.entries(m.venues || {})) {
        const o = (book.outcomes || []).find((x) => keyOf(x) === keyOf(r));
        if (o) per[v] = { chance: o.fair, mid: o.mid, bid: o.bid, ask: o.ask, cost_after_fee: o.cost, american: o.american, ...(o.wide ? { wide: true } : {}), ...(o.volume != null ? { volume: o.volume } : {}), ...(o.volume_24h != null ? { volume_24h: o.volume_24h } : {}), ...(o.open_interest != null ? { open_interest: o.open_interest } : {}), ...(o.prev != null ? { prev_close: o.prev } : {}) };
      }
      return { name: r.name, ...(r.team ? { team: r.team } : {}), ...(r.line != null ? { line: r.line } : {}), chance: r.chance, chance_pct: r2(r.chance * 100), ...(r.wide ? { wide: true } : {}), ...(r.venue_gap != null ? { venue_gap_pts: r2(r.venue_gap * 100) } : {}),
        ...futuresMoves(rec.history, `${m.key}|${keyOf(r)}`, now), venues: per };
    });
    const venues = Object.fromEntries(Object.entries(m.venues || {}).map(([v, b]) => [v, { event: b.event, season: b.season, closes_utc: b.closes_utc, url: b.url, book_sum: b.book_sum, overround_pct: m.one_winner ? r2((b.book_sum - 1) * 100) : null, outcomes_quoted: b.outcomes_quoted }]));
    return { key: m.key, label: m.label, kind: m.kind, one_winner: m.one_winner, ...(m.league ? { league: m.league } : {}), venues, outcomes: rows };
  };
  const all = Object.values(rec.markets || {});
  let markets;
  if (market) markets = all.filter((m) => m.key === market).map(detail);
  else if (tm || pl) markets = all.map(detail).filter((m) => m.outcomes.length);
  else markets = all.map((m) => { const top = (m.outcomes || [])[0]; return { key: m.key, label: m.label, kind: m.kind, ...(m.league ? { league: m.league } : {}), venues: Object.keys(m.venues || {}), leader: top ? { name: top.name, ...(top.team ? { team: top.team } : {}), ...(top.line != null ? { line: top.line } : {}), chance_pct: r2(top.chance * 100) } : null, outcomes: (m.outcomes || []).length }; });
  return { state: 'ok', fetched_utc: rec.fetched_utc, stale: age > FUTURES_RULES.staleHours, age_hours: r2(age), venues: rec.venues, markets };
}
