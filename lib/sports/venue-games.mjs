// Game lines from the prediction markets (2026-12-10, build 1 of the
// Kalshi / Polymarket plan): every open game contract on Kalshi (winner,
// spread, game total, team total), Polymarket US (moneyline, full spread and
// total ladders, team totals) and Polymarket International (reference only:
// not open to US traders), tied to the stored games, priced after each
// venue's fee, and set beside the team game model.
//
// Read-only public APIs, no key and no account: nothing is ever ordered.
// Tight contracts only (bid-ask 10 cents or less, priced 3 to 97 cents).
// The rows are context: each venue's main line joins the book grid and the
// line history as an extra book (`extra: true`), so it counts in the grid's
// consensus and never in a pick, the books' median or the stale-line flag.
// No AI. Switch: Owner Settings site switch `SPORTS_PM_GAMES` (0 = off).
import { KALSHI_BASE, NICKNAMES, kalshiAbbrs, matchKalshiEvent, kalshiMarketTeam } from './win-by.mjs';
import { americanOf } from './kalshi-props.mjs';
import { soccerTeamByName } from './espn-soccer.mjs';
import { priceTeamBet } from './team-model.mjs';

export const VENUE_GAMES_VERSION = 'venue-games-1';
export const venueGamesOn = (env = process.env) => String(env?.SPORTS_PM_GAMES ?? '').trim() !== '0';
export const VENUE_RULES = Object.freeze({
  maxSpread: 0.10, minPrice: 0.03, maxPrice: 0.97, // tight contracts only
  hoursAhead: 48, matchHours: 12,                   // games read; how far a venue's start may sit from ours
  kalshiPages: 2, pmUsLimit: 100, pmUsPages: 4, gammaLimit: 200,
  // Polymarket pages small enough for the scan's 24 MB cap (2026-12-11):
  // a Polymarket US NFL event carries ~300 quarter / half markets (~1.2 MB),
  // so 100 of them (37.6 MB) never read; a Polymarket International NBA
  // game near tip carries ~330 props (~1.3 MB). Pages hold `pmUsLimitBy`
  // (else pmUsLimit) and gammaPage events, halve after an over-cap page, and
  // stop once a whole page starts past the read window. maxRequests caps
  // the requests per series.
  pmUsLimitBy: { nfl: 10 }, gammaPage: 10, maxRequests: 8,
  budgetMs: 40000,                                   // a slow venue never holds the scan (a paced soccer read takes ~19 s)
  staleHours: 3,                                     // older than this reads as stale (MCP VENUE_STALE)
  valueRows: 8,
  maxValueGap: 0.30,                                // a bigger model-vs-venue gap is a mismatched bet, never value
});
export const VENUES = Object.freeze({
  kalshi: Object.freeze({ name: 'Kalshi', tradable: true, fee: 'Kalshi fee: 0.07 x C x P x (1 - P) an order of C contracts, rounded up to the cent (one contract counted)', url: 'https://kalshi.com' }),
  polymarket_us: Object.freeze({ name: 'Polymarket US', tradable: true, fee: 'Polymarket US fee: the market fee rate x P x (1 - P) a contract', url: 'https://polymarket.us' }),
  polymarket_intl: Object.freeze({ name: 'Polymarket International', tradable: false, fee: 'No fee counted', url: 'https://polymarket.com', note: 'Reference only: not open to US traders.' }),
});
export const VENUE_KEYS = Object.freeze(Object.keys(VENUES));

// Kalshi: one series per league and kind (a series Kalshi does not list
// returns no events and costs one request).
const KALSHI_LEAGUE = { nba: 'NBA', nfl: 'NFL', mlb: 'MLB' };
const KALSHI_SOCCER = { 'eng.1': 'EPL', 'esp.1': 'LALIGA', 'ger.1': 'BUNDESLIGA', 'ita.1': 'SERIEA', 'fra.1': 'LIGUE1', 'usa.1': 'MLS', 'uefa.champions': 'UCL' };
const KALSHI_KINDS = Object.freeze({ GAME: 'moneyline', SPREAD: 'spread', TOTAL: 'total', TEAMTOTAL: 'team_total' });
// Polymarket US sports series ids (gateway.polymarket.us/v1/sports/{id}/events),
// and Polymarket International's (gamma-api series_id), checked 2026-12-10.
const PM_US = { nba: [4], nfl: [2], mlb: [15], soccer: { 'eng.1': 11, 'uefa.champions': 12, 'usa.1': 10, 'esp.1': 20, 'ger.1': 18, 'ita.1': 19 } };
const PM_INTL = { nba: [10345], nfl: [12185], mlb: [3], soccer: { 'eng.1': 10188, 'uefa.champions': 10204 } };
const PM_US_BASE = 'https://gateway.polymarket.us/v1/sports';
const GAMMA_BASE = 'https://gamma-api.polymarket.com/events';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v == null || v === '' ? null : isNum(Number(v)) ? Number(v) : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const isHalf = (x) => isNum(x) && Math.abs((Math.abs(x) * 2) % 2 - 1) < 1e-9;
const dollars = (m, key) => { const d = num(m?.[key + '_dollars']); if (d != null) return d; const c = num(m?.[key]); return c != null ? c / 100 : null; };
const nameLeague = (league) => (league === 'uefa.champions' ? null : league);

// [{ ticker, kind, league }] for one sport (soccer: only the competitions given).
export function venueKalshiSeries(sport, leagues = null) {
  const kinds = Object.entries(KALSHI_KINDS);
  if (sport === 'soccer') {
    const out = [];
    for (const [league, p] of Object.entries(KALSHI_SOCCER)) if (!leagues || leagues.includes(league)) for (const [suffix, kind] of kinds) out.push({ ticker: `KX${p}${suffix}`, kind, league });
    return out;
  }
  const p = KALSHI_LEAGUE[sport];
  return p ? kinds.map(([suffix, kind]) => ({ ticker: `KX${p}${suffix}`, kind, league: null })) : [];
}
function seriesIds(table, sport, leagues) {
  const v = table[sport];
  if (!v) return [];
  if (Array.isArray(v)) return v.map((id) => ({ id, league: null }));
  return Object.entries(v).filter(([l]) => !leagues || leagues.includes(l)).map(([league, id]) => ({ id, league }));
}

// The fee a contract costs at price P (dollars per contract). Kalshi charges
// ceil(0.07 x C x P x (1 - P)) rounded UP to the next cent per order of C
// contracts (2026-12-13 audit: the fee was left unrounded); the fee per
// contract is that order fee over C, one contract when no size is given (the
// most a single contract can pay, 2 cents at 50 cents). The Polymarket US
// rate is left as it is.
export function kalshiOrderFee(p, contracts = 1) {
  const c = Number.isInteger(contracts) && contracts > 0 ? contracts : 1;
  if (!isNum(p) || p <= 0 || p >= 1) return 0;
  // The small epsilon keeps 0.07 x 4 x 0.25 = 0.07000000000000001 at 7 cents.
  return Math.ceil(0.07 * c * p * (1 - p) * 100 - 1e-9) / 100;
}
export function venueFee(venue, p, rate = null, { contracts = 1 } = {}) {
  if (!isNum(p) || p <= 0 || p >= 1) return 0;
  if (venue === 'kalshi') { const c = Number.isInteger(contracts) && contracts > 0 ? contracts : 1; return kalshiOrderFee(p, c) / c; }
  if (venue === 'polymarket_us') return (isNum(rate) && rate > 0 && rate < 0.5 ? rate : 0.11) * p * (1 - p);
  return 0;
}
// The fee rate Polymarket US charged in the newest read (the median of each
// priced side's fee / (P x (1 - P))), for the PropLine Polymarket US rows in
// the book grid, which come without it (audit 2026-12-13, SB-7: the rate is
// tiered by volume, about 0.07 to 0.12 in Polymarket's filings, not a fixed
// 0.11). Null when the read priced nothing.
export function pmUsFeeRate(rec) {
  const rates = [];
  for (const g of Object.values(rec?.games || {})) {
    for (const b of g?.venues?.polymarket_us?.bets || []) {
      if (!isNum(b?.ask) || !isNum(b?.fee) || b.ask <= 0 || b.ask >= 1 || b.fee <= 0) continue;
      const r = b.fee / (b.ask * (1 - b.ask));
      if (r > 0 && r < 0.5) rates.push(r);
    }
  }
  if (!rates.length) return null;
  rates.sort((a, b) => a - b);
  const k = rates.length >> 1, m = rates.length % 2 ? rates[k] : (rates[k - 1] + rates[k]) / 2;
  return Math.round(m * 10000) / 10000;
}
// A YES quote (bid, ask) when it is tight enough to count, else null.
export function tightQuote(bid, ask) {
  if (!isNum(bid) || !isNum(ask) || bid <= 0 || ask >= 1 || ask < bid) return null;
  if (ask - bid > VENUE_RULES.maxSpread + 1e-9 || bid < VENUE_RULES.minPrice || ask > VENUE_RULES.maxPrice) return null;
  return { bid, ask };
}
// One side of a contract as a priced bet: mid chance, ask, fee and the cost
// after the fee (what a $1 payout costs), with its American price.
function bet(venue, spec, bid, ask, rate) {
  const fee = venueFee(venue, ask, rate), cost = ask + fee;
  return { ...spec, p: r4((bid + ask) / 2), bid: r4(bid), ask: r4(ask), fee: r4(fee), cost: r4(cost), american: americanOf(cost) };
}
// Both sides of a YES/NO contract.
function pair(venue, yes, no, q, rate) {
  return [bet(venue, yes, q.bid, q.ask, rate), ...(no ? [bet(venue, no, 1 - q.ask, 1 - q.bid, rate)] : [])];
}

// Kalshi's line as a half point: floor_strike 2.5, or a whole number with
// its strike_type (greater = above N, greater_or_equal = N or more), else
// "over 88.5" in the label.
export function kalshiHalfLine(m) {
  const fs = num(m?.floor_strike);
  if (fs != null && isHalf(fs)) return fs;
  if (fs != null && Number.isInteger(fs) && m?.strike_type === 'greater') return fs + 0.5;
  if (fs != null && Number.isInteger(fs) && m?.strike_type === 'greater_or_equal') return fs - 0.5;
  const t = /(?:over|more than)\s+(\d+(?:\.\d+)?)/i.exec(String(m?.yes_sub_title || m?.title || ''));
  const x = t ? Number(t[1]) : NaN;
  return isHalf(x) ? x : null;
}
// "Fulham wins by more than 2.5 goals" → "Fulham"; "Chicago over 88.5 points" → "Chicago".
const cleanLabel = (s) => String(s || '').replace(/\s+(wins?\s+by|over|under|to\s+win)\b.*$/i, '').replace(/:.*$/, '').trim();
const cleanTitle = (s) => String(s || '').replace(/:.*$/, '').trim();
const isDraw = (s) => /\b(tie|draw)\b/i.test(String(s || ''));

// One Kalshi market as bets on a matched game.
export function kalshiBets(m, kind, game, sport, opts = {}) {
  const q = tightQuote(dollars(m, 'yes_bid'), dollars(m, 'yes_ask'));
  if (!q || /closed|settled|finalized|determined/i.test(String(m?.status || ''))) return [];
  const label = String(m?.yes_sub_title || m?.subtitle || '');
  const mm = sport === 'soccer' ? { ...m, yes_sub_title: cleanLabel(label) } : m;
  const other = (t) => (t === game.home_team ? game.away_team : t === game.away_team ? game.home_team : null);
  if (kind === 'moneyline') {
    const who = isDraw(label) ? 'draw' : kalshiMarketTeam(mm, game, sport, opts);
    return who ? pair('kalshi', { market: 'moneyline', team: who }, null, q) : [];
  }
  const line = kalshiHalfLine(m);
  if (line == null || line <= 0) return [];
  if (kind === 'total') return pair('kalshi', { market: 'total', team: null, line, side: 'over' }, { market: 'total', team: null, line, side: 'under' }, q);
  const who = kalshiMarketTeam(mm, game, sport, opts);
  if (!who) return [];
  if (kind === 'spread') return line > 60 ? [] : pair('kalshi', { market: 'spread', team: who, line: -line }, { market: 'spread', team: other(who), line }, q);
  if (kind === 'team_total') return pair('kalshi', { market: 'team_total', team: who, line, side: 'over' }, { market: 'team_total', team: who, line, side: 'under' }, q);
  return [];
}

// Does a venue's team ({ name, abbreviation, safeName }) name our code?
export function teamIs(sport, t, code, opts = {}) {
  if (!t || !code) return false;
  if (sport === 'soccer') {
    for (const n of [t.name, t.safeName, t.shortName]) if (n && soccerTeamByName(opts.teams, n, nameLeague(opts.league)) === code) return true;
    return false;
  }
  const nick = NICKNAMES[sport]?.[code];
  const text = ` ${[t.name, t.safeName, t.shortName].filter(Boolean).join(' ').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ')} `;
  if (nick && text.includes(` ${nick} `)) return true;
  const ab = String(t.abbreviation || '').toUpperCase();
  return !!ab && kalshiAbbrs(code, sport).includes(ab);
}
// The stored game a venue event is for: both teams named (either way round)
// and the start within matchHours.
export function matchVenueEvent(teams, startIso, games, sport, opts = {}) {
  if (!Array.isArray(teams) || teams.length !== 2) return null;
  const t0 = Date.parse(startIso || '');
  const hits = [];
  for (const g of games) {
    if (opts.league && g.league && g.league !== opts.league) continue;
    if (Number.isFinite(t0) && Math.abs(Date.parse(g.start_utc) - t0) > VENUE_RULES.matchHours * 3600000) continue;
    const o = { ...opts, league: opts.league || g.league || null };
    const [a, b] = teams;
    if ((teamIs(sport, a, g.home_team, o) && teamIs(sport, b, g.away_team, o)) || (teamIs(sport, a, g.away_team, o) && teamIs(sport, b, g.home_team, o))) hits.push(g);
  }
  if (hits.length < 2 || !Number.isFinite(t0)) return hits[0] || null;
  return hits.slice().sort((x, y) => Math.abs(Date.parse(x.start_utc) - t0) - Math.abs(Date.parse(y.start_utc) - t0))[0];
}
const codeOf = (sport, t, game, opts) => (teamIs(sport, t, game.home_team, opts) ? game.home_team : teamIs(sport, t, game.away_team, opts) ? game.away_team : null);

// Polymarket US: one market as bets. Halves, quarters and innings are left out.
const PERIOD = /half|quarter|period|inning|first|second|third|fourth|1h|2h|q[1-4]/i;
export function pmUsBets(m, game, sport, opts = {}) {
  const smt = String(m?.sportsMarketType || '');
  if (PERIOD.test(smt) || m?.closed === true || m?.active === false) return [];
  const q = tightQuote(num(m?.bestBidQuote?.value), num(m?.bestAskQuote?.value));
  if (!q) return [];
  const sides = Array.isArray(m?.marketSides) ? m.marketSides : [];
  const long = sides.find((s) => s?.long === true) || sides[0], short = sides.find((s) => s !== long);
  if (!long) return [];
  const rate = num(m?.feeCoefficient);
  const side = (s) => (s?.team ? codeOf(sport, s.team, game, opts) : null);
  const type = String(m?.marketType || '').toLowerCase();
  if (type === 'moneyline') {
    const a = side(long), b = side(short);
    if (!a || !b || a === b) return [];
    return pair('polymarket_us', { market: 'moneyline', team: a }, { market: 'moneyline', team: b }, q, rate);
  }
  if (type === 'drawable_outcome') {
    const text = [long.description, m?.question, m?.title, m?.description, smt].join(' ');
    const who = side(long) || (isDraw(text) ? 'draw' : null);
    return who ? pair('polymarket_us', { market: 'moneyline', team: who }, null, q, rate) : [];
  }
  if (type === 'spreads') {
    const a = side(long), b = a === game.home_team ? game.away_team : a === game.away_team ? game.home_team : null;
    const d = /([+-]?\d+(?:\.\d+)?)/.exec(String(long.description || '').replace(/\u2212/g, '-'));
    const line = d ? Number(d[1]) : num(m?.line);
    if (!a || !b || !isHalf(line) || Math.abs(line) > 60) return [];
    return pair('polymarket_us', { market: 'spread', team: a, line }, { market: 'spread', team: b, line: -line }, q, rate);
  }
  if (type === 'totals') {
    const line = Math.abs(num(m?.line) ?? NaN);
    if (!isHalf(line)) return [];
    // Every sportsMarketType names "team" (basketball_team_full_game_total):
    // a team total says team_total, or names "team total" in its text, or one
    // of its sides carries a team (a game total's Over / Under never does).
    // A total that still slips through as a game total is caught by its line
    // (dropOddTotals, after the read).
    const text = [m?.question, m?.title, m?.description, m?.slug, long.description, short?.description].map((x) => String(x || '')).join(' ');
    const sideTeam = side(long) || side(short) || (m?.team ? codeOf(sport, m.team, game, opts) : null);
    const teamTotal = /team_?total/i.test(smt.replace(/^[a-z]+_team_/i, '')) || /team[\s_-]*total/i.test(text) || !!sideTeam;
    const team = teamTotal ? sideTeam : null;
    if (teamTotal && !team) return [];
    const market = team ? 'team_total' : 'total';
    const over = /over/i.test(String(long.description || '')) ? 'over' : /under/i.test(String(long.description || '')) ? 'under' : null;
    if (!over) return [];
    const flip = over === 'over' ? 'under' : 'over';
    return pair('polymarket_us', { market, team, line, side: over }, { market, team, line, side: flip }, q, rate);
  }
  return [];
}

// Polymarket International (gamma): one market as bets, reference only.
const GAMMA_PERIOD = /\b(1h|2h|1st|2nd|first|second|half|quarter|q[1-4]|inning|period)\b/i;
const jsonList = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(String(v || '[]')); return Array.isArray(x) ? x : []; } catch { return []; } };
export function gammaBets(m, game, sport, opts = {}) {
  if (m?.closed === true || m?.acceptingOrders === false || m?.active === false) return [];
  const smt = String(m?.sportsMarketType || '').toLowerCase();
  if (GAMMA_PERIOD.test(String(m?.question || '')) || PERIOD.test(smt.replace('moneyline', ''))) return [];
  const q = tightQuote(num(m?.bestBid), num(m?.bestAsk));
  if (!q) return [];
  const outs = jsonList(m?.outcomes).map(String);
  if (outs.length !== 2) return [];
  const code = (name) => codeOf(sport, { name }, game, opts);
  const other = (t) => (t === game.home_team ? game.away_team : t === game.away_team ? game.home_team : null);
  const yesNo = /^yes$/i.test(outs[0]) && /^no$/i.test(outs[1]);
  if (smt === 'moneyline') {
    if (yesNo) {
      const text = [m?.groupItemTitle, m?.question].join(' ');
      const who = isDraw(text) ? 'draw' : code(m?.groupItemTitle || '') || code(String(m?.question || '').replace(/^will\s+/i, '').replace(/\s+win\b.*$/i, ''));
      return who ? pair('polymarket_intl', { market: 'moneyline', team: who }, null, q) : [];
    }
    const a = code(outs[0]), b = code(outs[1]);
    return a && b && a !== b ? pair('polymarket_intl', { market: 'moneyline', team: a }, { market: 'moneyline', team: b }, q) : [];
  }
  if (smt === 'spreads') {
    const line = num(m?.line), a = code(outs[0]);
    if (!a || !isHalf(line) || Math.abs(line) > 60) return [];
    return pair('polymarket_intl', { market: 'spread', team: a, line }, { market: 'spread', team: other(a), line: -line }, q);
  }
  if (smt === 'totals') {
    const line = num(m?.line), s0 = /^over$/i.test(outs[0]) ? 'over' : /^under$/i.test(outs[0]) ? 'under' : null;
    if (!isHalf(line) || line <= 0 || !s0) return [];
    return pair('polymarket_intl', { market: 'total', team: null, line, side: s0 }, { market: 'total', team: null, line, side: s0 === 'over' ? 'under' : 'over' }, q);
  }
  return [];
}
// "76ers vs. Pistons" → two team stubs (gamma events without a teams list).
function gammaTeams(ev) {
  if (Array.isArray(ev?.teams) && ev.teams.length === 2) return ev.teams;
  const parts = cleanTitle(ev?.title).split(/\s+(?:vs\.?|v\.?|at|@)\s+/i).map((x) => x.trim()).filter(Boolean);
  return parts.length === 2 ? parts.map((name) => ({ name })) : null;
}

// ---- the read -----------------------------------------------------------------

const betKey = (b) => [b.market, b.team || '', b.line ?? '', b.side || ''].join('|');
function addBets(out, venue, g, bets, extra = {}) {
  if (!bets.length) return;
  const row = (out.games[g.game_id] ||= { home: g.home_team, away: g.away_team, start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}), venues: {} });
  const v = (row.venues[venue] ||= { tradable: VENUES[venue].tradable, url: extra.url || VENUES[venue].url, bets: [] });
  if (extra.url && v.url === VENUES[venue].url) v.url = extra.url;
  for (const k of ['volume', 'open_interest']) if (isNum(extra[k])) v[k] = r4((v[k] || 0) + extra[k]);
  // Kalshi reads one series per kind of bet, so its volume is kept per kind
  // too (venue-signals.mjs weighs a price move against the money in that market).
  for (const [k, x] of Object.entries(extra.volume_by || {})) if (isNum(x)) (v.volume_by ||= {})[k] = r4((v.volume_by[k] || 0) + x);
  const seen = new Map(v.bets.map((b, i) => [betKey(b), i]));
  for (const b of bets) {
    const k = betKey(b), at = seen.get(k);
    if (at == null) { seen.set(k, v.bets.length); v.bets.push(b); } else if (b.cost < v.bets[at].cost) v.bets[at] = b; // the cheaper contract for the same bet
  }
}

async function readKalshi(ctx) {
  const { sport, games, leagues, fetchJson, out, opts } = ctx;
  const st = out.venues.kalshi = { state: 'unavailable', series: 0, events: 0, matched: 0, requests: 0 };
  for (const { ticker, kind, league } of venueKalshiSeries(sport, leagues)) {
    if (ctx.late()) break;
    let cursor = '', pages = 0, ok = false;
    try {
      do {
        st.requests++;
        const data = await fetchJson(`${KALSHI_BASE}/events?series_ticker=${ticker}&status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        ok = true;
        for (const evt of Array.isArray(data?.events) ? data.events : []) {
          st.events++;
          const e = sport === 'soccer' ? { ...evt, title: cleanTitle(evt?.title), markets: (evt?.markets || []).map((m) => ({ ...m, yes_sub_title: cleanLabel(m?.yes_sub_title) })) } : evt;
          const g = matchKalshiEvent(e, games, sport, { ...opts, league });
          if (!g) continue;
          st.matched++;
          let vol = 0, oi = 0;
          const bets = [];
          for (const m of Array.isArray(evt.markets) ? evt.markets : []) {
            bets.push(...kalshiBets(m, kind, g, sport, { ...opts, league: league || g.league }));
            vol += num(m?.volume_fp ?? m?.volume) || 0; oi += num(m?.open_interest_fp ?? m?.open_interest) || 0;
          }
          addBets(out, 'kalshi', g, bets, { volume: vol, open_interest: oi, volume_by: { [kind]: vol }, url: `https://kalshi.com/markets/${ticker.toLowerCase()}` });
        }
        cursor = data?.cursor || '';
        pages++;
      } while (cursor && pages < VENUE_RULES.kalshiPages && !ctx.late());
    } catch (err) { st.error = errKind(err); }
    if (ok) { st.series++; st.state = 'ok'; }
  }
}
const isTooLarge = (err) => /too large/i.test(String(err?.message || ''));
// One series read in pages (see VENUE_RULES.pmUsLimitBy): `url(limit,
// offset)`, `startOf(event)` in ms. Returns the events read; a failure after
// some pages keeps them (st.error says why), a failure before any throws.
export async function venuePages({ fetchJson, url, limit, maxEvents, until, startOf, late, st, listOf = (d) => (Array.isArray(d) ? d : Array.isArray(d?.events) ? d.events : Array.isArray(d?.data) ? d.data : []) }) {
  const all = [];
  let size = limit, offset = 0, asked = 0;
  while (offset < maxEvents && asked < VENUE_RULES.maxRequests && !late()) {
    asked++; st.requests++;
    let data;
    try { data = await fetchJson(url(size, offset)); } catch (err) {
      if (isTooLarge(err) && size > 1) { size = Math.max(1, Math.floor(size / 2)); st.page_size = size; continue; }
      if (!all.length) throw err;
      st.error = errKind(err); break;
    }
    const list = listOf(data);
    all.push(...list);
    offset += size;
    if (list.length < size) break;
    const starts = list.map(startOf).filter(Number.isFinite);
    if (until != null && starts.length && Math.min(...starts) > until) break;
  }
  return all;
}
async function readPmUs(ctx) {
  const { sport, games, leagues, fetchJson, out, opts, now } = ctx;
  const st = out.venues.polymarket_us = { state: 'unavailable', series: 0, events: 0, matched: 0, requests: 0 };
  const limit = VENUE_RULES.pmUsLimitBy[sport] || VENUE_RULES.pmUsLimit;
  for (const { id, league } of seriesIds(PM_US, sport, leagues)) {
    let ok = false;
    try {
      {
        const list = await venuePages({ fetchJson, st, late: ctx.late, limit, maxEvents: VENUE_RULES.pmUsLimit * VENUE_RULES.pmUsPages,
          until: now + (VENUE_RULES.hoursAhead + VENUE_RULES.matchHours) * 3600000, startOf: (ev) => Date.parse(ev?.startTime || ev?.gameStartTime || ev?.startDate || ''),
          url: (n, off) => `${PM_US_BASE}/${id}/events?limit=${n}&offset=${off}` });
        ok = true;
        for (const ev of list) {
          st.events++;
          const g = matchVenueEvent(ev?.teams, ev?.startTime || ev?.gameStartTime || ev?.startDate, games, sport, { ...opts, league });
          if (!g) continue;
          st.matched++;
          const bets = [];
          // The sports feed's markets carry no volume today (checked live
          // 2026-12-10); a missing field stays missing, never a 0.
          let vol = null;
          for (const m of Array.isArray(ev.markets) ? ev.markets : []) { bets.push(...pmUsBets(m, g, sport, { ...opts, league: league || g.league })); const x = num(m?.volume ?? m?.volumeNum); if (x != null) vol = (vol || 0) + x; }
          addBets(out, 'polymarket_us', g, bets, { volume: vol });
        }
      }
    } catch (err) { st.error = errKind(err); }
    if (ok) { st.series++; st.state = 'ok'; }
  }
}
async function readGamma(ctx) {
  const { sport, games, leagues, fetchJson, out, opts, now } = ctx;
  const st = out.venues.polymarket_intl = { state: 'unavailable', series: 0, events: 0, matched: 0, requests: 0 };
  for (const { id, league } of seriesIds(PM_INTL, sport, leagues)) {
    if (ctx.late()) break;
    try {
      const data = await gammaEvents({ fetchJson, st, late: ctx.late, id, now });
      st.series++; st.state = 'ok';
      for (const ev of data) {
        st.events++;
        const g = matchVenueEvent(gammaTeams(ev), ev?.startTime || ev?.gameStartTime || ev?.endDate, games, sport, { ...opts, league });
        if (!g) continue;
        st.matched++;
        const bets = [];
        let vol = null;
        for (const m of Array.isArray(ev.markets) ? ev.markets : []) { bets.push(...gammaBets(m, g, sport, { ...opts, league: league || g.league })); const x = num(m?.volumeNum); if (x != null) vol = (vol || 0) + x; }
        addBets(out, 'polymarket_intl', g, bets, { volume: vol, url: ev?.slug ? `https://polymarket.com/event/${encodeURIComponent(ev.slug)}` : null });
      }
    } catch (err) { st.error = errKind(err); }
  }
}
// Polymarket International (gamma) game events of one series, soonest first,
// in pages of VENUE_RULES.gammaPage (also read by venue-props' NBA ladders).
export function gammaEvents({ fetchJson, st, late, id, now }) {
  return venuePages({ fetchJson, st, late, limit: VENUE_RULES.gammaPage, maxEvents: VENUE_RULES.gammaLimit,
    until: now + (VENUE_RULES.hoursAhead + VENUE_RULES.matchHours) * 3600000, startOf: (ev) => Date.parse(ev?.startTime || ev?.gameStartTime || ev?.endDate || ''),
    url: (n, off) => `${GAMMA_BASE}?series_id=${id}&active=true&closed=false&limit=${n}&offset=${off}&end_date_min=${encodeURIComponent(new Date(now - 6 * 3600000).toISOString())}&order=endDate&ascending=true` });
}
const errKind = (err) => (Number.isInteger(err?.status) ? 'http_' + err.status : err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout'
  : isTooLarge(err) ? 'too_large' : 'network');

// Read every venue for the stored games starting within hoursAhead. Never
// throws. `fetchJson(url)` returns parsed JSON or throws; `teams` is soccer's
// club registry (the players record's `teams`).
export async function readVenueGames({ sport, games, teams = null, now = Date.now(), fetchJson, env = process.env, venues = VENUE_KEYS }) {
  const out = { version: VENUE_GAMES_VERSION, sport, fetched_utc: new Date(now).toISOString(), state: 'unavailable', venues: {}, games: {} };
  if (!venueGamesOn(env)) return { ...out, state: 'off' };
  const ahead = (games || []).filter((g) => g && g.status === 'scheduled' && Date.parse(g.start_utc) > now - 3 * 3600000 && Date.parse(g.start_utc) < now + VENUE_RULES.hoursAhead * 3600000);
  if (!ahead.length) return { ...out, state: 'no_games' };
  const leagues = sport === 'soccer' ? [...new Set(ahead.map((g) => g.league).filter(Boolean))] : null;
  const started = Date.now();
  const ctx = { sport, games: ahead, leagues, fetchJson, out, now, opts: { teams }, late: () => Date.now() - started > VENUE_RULES.budgetMs };
  const readers = { kalshi: readKalshi, polymarket_us: readPmUs, polymarket_intl: readGamma };
  let timer;
  const late = await Promise.race([
    Promise.all(venues.filter((v) => readers[v]).map((v) => readers[v](ctx).catch(() => {}))).then(() => false),
    new Promise((r) => { timer = setTimeout(() => r(true), VENUE_RULES.budgetMs + 2000); }),
  ]);
  clearTimeout(timer);
  if (late) out.timed_out = true;
  for (const [id, g] of Object.entries(out.games)) {
    const dropped = dropOddTotals(g, ahead.find((x) => x.game_id === id) || null);
    if (dropped) out.odd_totals_dropped = (out.odd_totals_dropped || 0) + dropped;
    for (const [key, v] of Object.entries(g.venues)) v.main = venueMainLine(sport, g, key, v.bets);
  }
  out.state = Object.values(out.venues).some((s) => s.state === 'ok') ? 'ok' : 'unavailable';
  return JSON.parse(JSON.stringify(out)); // a snapshot: a late reader cannot change it after the return
}

// A game total far from the game's own total is a team total read as a game
// total (Polymarket US labels its team totals inconsistently): drop it. The
// yardstick is Kalshi's main game total, else the stored game total, else the
// venue's own upper group of total lines. Kept: 0.7x to 1.4x of it. Kalshi's
// own totals are never dropped (2026-12-31): its game and team totals are
// separate series, and the band threw out real ones (a soccer match at 1.5 or
// 4.5 goals, a 30.5 NFL total).
export const ODD_TOTAL_BAND = Object.freeze([0.7, 1.4]);
export function dropOddTotals(row, game = null) {
  const totals = (v) => (v?.bets || []).filter((b) => b.market === 'total' && isNum(b.line));
  const ref = nearestHalf(totals(row?.venues?.kalshi).filter((b) => b.side === 'over'))?.line
    ?? num(game?.lines?.total) ?? num(game?.total_line) ?? null;
  let dropped = 0;
  for (const [key, v] of Object.entries(row?.venues || {})) {
    const list = key === 'kalshi' ? [] : totals(v);
    if (!list.length) continue;
    let r = ref;
    if (!isNum(r) || r <= 0) {
      const top = Math.max(...list.map((b) => b.line));
      const upper = list.filter((b) => b.line >= 0.75 * top && b.side === 'over');
      r = nearestHalf(upper)?.line ?? top;
    }
    const keep = (b) => b.market !== 'total' || !isNum(b.line) || (b.line >= ODD_TOTAL_BAND[0] * r && b.line <= ODD_TOTAL_BAND[1] * r);
    const before = v.bets.length;
    v.bets = v.bets.filter(keep);
    dropped += before - v.bets.length;
  }
  return dropped;
}

// Counts for a public log line (no team, line or price).
export function venueGamesLine(rec) {
  if (!rec || rec.state === 'off') return 'prediction markets off';
  if (rec.state === 'no_games') return 'prediction markets: no game ahead';
  const parts = VENUE_KEYS.filter((k) => rec.venues?.[k]).map((k) => { const s = rec.venues[k]; return `${k}=${s.state}${s.error ? `(${s.error})` : ''} events=${s.events} matched=${s.matched}`; });
  const bets = Object.values(rec.games || {}).reduce((a, g) => a + Object.values(g.venues).reduce((b, v) => b + v.bets.length, 0), 0);
  return `prediction markets: ${parts.join(' ')}; ${Object.keys(rec.games || {}).length} games, ${bets} priced bets${rec.odd_totals_dropped ? `, ${rec.odd_totals_dropped} odd totals dropped` : ''}${rec.timed_out ? ' (time limit reached)' : ''}`;
}

// ---- main line and book grid rows ---------------------------------------------

// Ties (two rungs the same distance from 50%, as 219.5 at 52.5% and 221.5 at
// 47.5%) go to the tighter quote: the rung people trade (Kalshi CHI-ORL
// 2026-12-10: 221.5 at 47-48c with $8K traded, 219.5 at 51-54c with none).
const gapOf = (b) => Math.round(Math.abs(b.p - 0.5) * 1000);
const widthOf = (b) => (isNum(b.ask) && isNum(b.bid) ? b.ask - b.bid : 1);
const nearestHalf = (list) => list.slice().sort((a, b) => gapOf(a) - gapOf(b) || widthOf(a) - widthOf(b) || (a.line ?? 0) - (b.line ?? 0))[0] || null;
// Each venue's main line: the moneyline, the home spread and the game total
// whose chance sits nearest 50%, with the other side of each.
export function venueMainLine(sport, g, key, bets) {
  const find = (f) => bets.find(f) || null;
  const out = {};
  const ml = { home: find((b) => b.market === 'moneyline' && b.team === g.home), away: find((b) => b.market === 'moneyline' && b.team === g.away), draw: find((b) => b.market === 'moneyline' && b.team === 'draw') };
  if (ml.home || ml.away) out.moneyline = Object.fromEntries(Object.entries(ml).filter(([, b]) => b).map(([k, b]) => [k, { p: b.p, cost: b.cost, american: b.american }]));
  const hs = nearestHalf(bets.filter((b) => b.market === 'spread' && b.team === g.home));
  if (hs) {
    const as = find((b) => b.market === 'spread' && b.team === g.away && Math.abs(b.line + hs.line) < 1e-9);
    out.spread = { home_line: hs.line, home: { p: hs.p, cost: hs.cost, american: hs.american }, ...(as ? { away: { p: as.p, cost: as.cost, american: as.american } } : {}) };
  }
  const ov = nearestHalf(bets.filter((b) => b.market === 'total' && b.side === 'over'));
  if (ov) {
    const un = find((b) => b.market === 'total' && b.side === 'under' && b.line === ov.line);
    out.total = { line: ov.line, over: { p: ov.p, cost: ov.cost, american: ov.american }, ...(un ? { under: { p: un.p, cost: un.cost, american: un.american } } : {}) };
  }
  return Object.keys(out).length ? out : null;
}
// A venue's main line in the book grid's game row shape (prop-sources.mjs
// `byBook`): home margin = minus the home spread, chances from the mids,
// American prices after the fee. Marked extra (never a pick or median).
export function venueBookRow(sport, g, key, main) {
  if (!main) return null;
  const row = { book: key, extra: true, venue: true };
  if (main.spread) {
    const m = -main.spread.home_line;
    Object.assign(row, sport === 'mlb' ? { home_margin: null, run_line: m } : { home_margin: m }, { spread_home_price: main.spread.home.american, ...(main.spread.away ? { spread_away_price: main.spread.away.american } : {}), home_cover: main.spread.home.p });
  }
  if (main.total) Object.assign(row, { total: main.total.line, over_price: main.total.over.american, ...(main.total.under ? { under_price: main.total.under.american } : {}), over: main.total.over.p });
  const ml = main.moneyline;
  if (ml && ml.home && ml.away) {
    row.ml = { home: ml.home.american, away: ml.away.american, ...(ml.draw ? { draw: ml.draw.american } : {}) };
    const parts = [ml.home.p, ml.away.p, ...(ml.draw ? [ml.draw.p] : [])], sum = parts.reduce((a, b) => a + b, 0);
    if (sum > 0.85 && sum < 1.2) {
      row.home_win = r4(ml.home.p / sum);
      if (ml.draw) { row.away_win = r4(ml.away.p / sum); row.draw = r4(ml.draw.p / sum); }
    }
    row.ml_hold = r4([ml.home.cost, ml.away.cost, ...(ml.draw ? [ml.draw.cost] : [])].reduce((a, b) => a + b, 0) - 1);
  }
  return Object.keys(row).length > 3 ? row : null;
}
// The props scan's game_book_index ([{ game_id, start_utc, by_book }]) with
// each venue's row added. A PropLine row with the same book key is replaced
// only when it is itself a grid-only (extra) row: a reference book's row
// stays, so the grid row always matches what fed the books' median.
export function mergeVenueRows(index, rec, sport) {
  const list = Array.isArray(index) ? index : [];
  if (!rec || rec.state !== 'ok') return list;
  const byId = new Map(list.map((e) => [String(e.game_id), e]));
  for (const [gameId, g] of Object.entries(rec.games || {})) {
    for (const [key, v] of Object.entries(g.venues || {})) {
      const row = venueBookRow(sport, g, key, v.main);
      if (!row) continue;
      let e = byId.get(gameId);
      if (!e) { e = { game_id: gameId, start_utc: g.start_utc, by_book: [] }; byId.set(gameId, e); list.push(e); }
      if (!Array.isArray(e.by_book)) e.by_book = [];
      const at = e.by_book.findIndex((b) => b?.book === key);
      if (at < 0) e.by_book.push(row);
      else if (e.by_book[at].extra) e.by_book[at] = row;
    }
  }
  return list;
}

// ---- beside the model -----------------------------------------------------------

// One venue's bet priced by the team model: the model's win / push / lose,
// the venue's chance, and the expected return per $1 at the cost after fee.
function priced(fc, game, key, b) {
  const r = priceTeamBet(fc, game, { market: b.market, team: b.team, line: b.line, side: b.side });
  if (!r || r.error) return null;
  const ev = (r.win + r.push * b.cost) / b.cost - 1;
  return { venue: key, tradable: VENUES[key].tradable, label: r.label, market: b.market, team: b.team, line: b.line ?? null, side: b.side ?? null,
    venue_chance: b.p, cost: b.cost, american: b.american, model: r.chance, gap: r4(r.chance - b.p), ev_per_dollar: r4(ev) };
}
// The venues' lines for one game beside the model (`fc` = forecastGame). `row`
// is the record's game row with `as_of`. Pure.
export function venueVsModel(fc, game, row, { now = Date.now() } = {}) {
  if (!row || !row.venues) return null;
  // Records written before the odd-totals check get it here too (a copy).
  row = { ...row, venues: Object.fromEntries(Object.entries(row.venues).map(([k, v]) => [k, { ...v, bets: Array.isArray(v?.bets) ? v.bets.slice() : [] }])) };
  if (dropOddTotals(row, game)) for (const [k, v] of Object.entries(row.venues)) v.main = venueMainLine(game.sport || row.sport, row, k, v.bets);
  const g = { ...game, sport: game.sport || row.sport };
  const asOf = row.as_of || null;
  const stale = asOf ? now - Date.parse(asOf) > VENUE_RULES.staleHours * 3600000 : true;
  const venues = {}, all = [];
  for (const key of VENUE_KEYS) {
    const v = row.venues[key];
    if (!v || !Array.isArray(v.bets) || !v.bets.length) continue;
    const main = v.main || venueMainLine(g.sport, row, key, v.bets);
    const mainRows = [];
    if (fc) for (const b of v.bets) { const p = priced(fc, g, key, b); if (p) all.push(p); }
    if (fc && main) {
      const want = (b) => (b.market === 'moneyline') || (b.market === 'spread' && main.spread && Math.abs(Math.abs(b.line) - Math.abs(main.spread.home_line)) < 1e-9) || (b.market === 'total' && main.total && b.line === main.total.line);
      for (const b of v.bets.filter(want)) { const p = priced(fc, g, key, b); if (p) mainRows.push(p); }
    }
    venues[key] = { name: VENUES[key].name, tradable: VENUES[key].tradable, url: v.url || VENUES[key].url, bets: v.bets.length, ...(isNum(v.volume) ? { volume: v.volume } : {}),
      ...(isNum(v.open_interest) ? { open_interest: v.open_interest } : {}), main, model_vs: mainRows, ...(VENUES[key].note ? { note: VENUES[key].note } : {}) };
  }
  if (!Object.keys(venues).length) return null;
  // Best price for the same bet across the tradable venues (2+ venues post it).
  const groups = new Map();
  for (const p of all) if (p.tradable) { const k = betKey(p); groups.set(k, [...(groups.get(k) || []), p]); }
  const best = [...groups.values()].filter((list) => list.length > 1).map((list) => list.slice().sort((a, b) => a.cost - b.cost)[0])
    .filter((p) => p.market === 'moneyline' || Object.values(venues).some((v) => v.model_vs.some((m) => betKey(m) === betKey(p))));
  // A gap past 30 points is a mismatched bet, not value (the model and the
  // venue read different things); it is never listed as value.
  const value = all.filter((p) => p.tradable && p.ev_per_dollar > 0 && Math.abs(p.gap) <= VENUE_RULES.maxValueGap).sort((a, b) => b.ev_per_dollar - a.ev_per_dollar).slice(0, VENUE_RULES.valueRows);
  return { as_of: asOf, stale, venues, best_prices: best, value, ...(row.signals ? { signals: row.signals } : {}),
    note: 'Prices are what a $1 payout costs after the venue fee, from the mid of tight contracts only (10 cents or less wide). Context: never a pick. Expected return is the model’s, before any edge is proven.' };
}
// The venues' prices for one typed bet (exact market, team, line and side).
export function venuePricesFor(row, game, bet) {
  if (!row?.venues || !bet) return [];
  const t = String(bet.team || '').toLowerCase();
  const team = t === 'home' ? game.home_team : t === 'away' ? game.away_team : t || null;
  const line = bet.line == null || bet.line === '' ? null : Number(bet.line);
  const side = bet.side ? String(bet.side).toLowerCase() : null;
  const out = [];
  for (const key of VENUE_KEYS) {
    for (const b of row.venues[key]?.bets || []) {
      if (b.market !== bet.market) continue;
      if (bet.market !== 'total' && b.team !== team) continue;
      if (bet.market !== 'moneyline' && (line == null || Math.abs(b.line - line) > 1e-9)) continue;
      if ((bet.market === 'total' || bet.market === 'team_total') && b.side !== side) continue;
      out.push({ venue: key, name: VENUES[key].name, tradable: VENUES[key].tradable, chance: b.p, cost: b.cost, american: b.american });
    }
  }
  return out.sort((a, b) => a.cost - b.cost);
}
