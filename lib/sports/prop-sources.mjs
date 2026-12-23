// Read-only feeds for the Owner prop board. Keys stay on the server; no
// sportsbook account, proxy, captcha bypass or AI call is involved.
// Provider contract: https://prop-line.com/docs (bulk odds / timestamps).
import { foldName } from './read.mjs';
import { normalizeNBALineups } from './nba-lineups.mjs';
import { nbaOfficialOn, normalizePropLineInjuries, overlayOfficial, readNbaReportPdf, PROPLINE_INJURIES_URL } from './nba-official.mjs';
import { normCdf, invNorm } from './normal.mjs';
import { readKalshiProps } from './kalshi-props.mjs';
import { gridExtraBooks, afterFeeAmerican, PROPLINE_FEE_BOOKS } from './book-grid.mjs';
import { normalizePickemLines, pickemCounts } from './pickem-apps.mjs';
import { PICKEM_APPS } from './pickem-list.mjs';
import { NBA_BOOKS, REFERENCE_BOOKS, REQUEST_BOOKS, REFERENCE_MARKETS, normalizeQuotes, nbaLineCurrent, quoteFresh, shinProbabilities } from './nba-market.mjs';

export const PROP_MARKETS = Object.freeze({
  nba: {
    player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists', player_threes: 'threes',
    player_steals: 'steals', player_blocks: 'blocks', player_turnovers: 'turnovers', player_blocks_steals: 'blk_stl',
    player_points_rebounds_assists: 'pra', player_points_rebounds: 'pts_reb', player_points_assists: 'pts_ast',
    player_rebounds_assists: 'reb_ast', player_fantasy_score: 'fantasy', player_field_goals_made: 'field_goals_made',
    player_field_goals_attempted: 'field_goals_attempted', player_threes_attempted: 'three_attempts',
    player_free_throws_made: 'free_throws_made', player_free_throws_attempted: 'free_throws_attempted',
    player_offensive_rebounds: 'offensive_rebounds', player_defensive_rebounds: 'defensive_rebounds',
  },
  nfl: {
    player_pass_yds: 'passing_yards', player_receptions: 'receptions', player_rush_yds: 'rushing_yards',
    player_reception_yds: 'receiving_yards', player_pass_tds: 'passing_tds', player_pass_interceptions: 'interceptions',
    player_pass_completions: 'completions', player_pass_attempts: 'attempts', player_rush_attempts: 'carries',
    player_rush_tds: 'rushing_tds', player_reception_tds: 'receiving_tds',
    player_pass_rush_yds: 'pass_rush_yards', player_rush_reception_yds: 'rush_rec_yards',
  },
  // MLB and soccer (2026-12-01): PropLine's PrizePicks market keys. The
  // sportsbooks post no shots, shots on target or saves prices there, so
  // those soccer lines carry no book reference price.
  mlb: {
    pitcher_strikeouts: 'pitcher_strikeouts', pitcher_earned_runs: 'earned_runs', pitcher_hits_allowed: 'hits_allowed',
    pitcher_outs: 'pitching_outs', pitcher_walks: 'walks_allowed', batter_hits: 'hits', batter_total_bases: 'total_bases',
    batter_walks: 'walks', batter_home_runs: 'home_runs', batter_stolen_bases: 'stolen_bases', batter_singles: 'singles',
    batter_rbis: 'rbis', batter_doubles: 'doubles', batter_runs: 'runs', batter_hits_runs_rbis: 'hits_runs_rbis',
    batter_strikeouts: 'batter_strikeouts',
  },
  soccer: {
    player_fouls: 'fouls', player_fouls_drawn: 'fouls_drawn', player_assists: 'assists', goal_or_assist: 'goals_assists',
    player_shots: 'shots', player_shots_on_target: 'shots_on_target', player_saves: 'saves',
  },
});
export const LINE_MAX_AGE_MS = 10 * 60 * 1000;
export const INJURY_MAX_AGE_MS = 30 * 60 * 1000;
const PATH = { nba: 'basketball/nba', nfl: 'football/nfl', mlb: 'baseball/mlb' };
const SPORT_KEY = { nba: 'basketball_nba', nfl: 'football_nfl', mlb: 'baseball_mlb', soccer: 'soccer' };
// Soccer is one PropLine sport key per league (no Champions League key).
export const SOCCER_PROPLINE_KEYS = Object.freeze({ 'eng.1': 'soccer_epl', 'esp.1': 'soccer_la_liga', 'ger.1': 'soccer_bundesliga', 'ita.1': 'soccer_serie_a', 'fra.1': 'soccer_ligue_1', 'usa.1': 'soccer_mls' });
const LEAGUE_OF_KEY = Object.fromEntries(Object.entries(SOCCER_PROPLINE_KEYS).map(([l, k]) => [k, l]));
// The PropLine sport keys one read covers: soccer the leagues asked for (each
// is a request of its own), every other sport its one key.
export function proplineKeys(sport, leagues = null) {
  if (sport !== 'soccer') return SPORT_KEY[sport] ? [SPORT_KEY[sport]] : [];
  const want = Array.isArray(leagues) ? leagues.filter((l) => SOCCER_PROPLINE_KEYS[l]) : Object.keys(SOCCER_PROPLINE_KEYS);
  return want.map((l) => SOCCER_PROPLINE_KEYS[l]);
}
const keyMatches = (eventKey, sport) => !eventKey || (sport === 'soccer' ? !!LEAGUE_OF_KEY[eventKey] : eventKey === SPORT_KEY[sport]);
export const leagueOfEvent = (event) => LEAGUE_OF_KEY[event?.sport_key] || null;
const cache = new Map();
// PropLine keys refused by the injury feed (nba-market-6), by key: until when.
const OFFICIAL_REFUSED = new Map(), OFFICIAL_REFUSED_STATUS = new Map();
const OFFICIAL_REFUSED_MS = 6 * 3600000;

export function fresh(iso, now, maxAge) {
  const age = now - Date.parse(iso);
  return Number.isFinite(age) && age >= -60000 && age <= maxAge;
}
export function teamCode(value, sport) {
  const t = String(value || '').toLowerCase();
  const aliases = sport === 'nba' ? { gsw: 'gs', nyk: 'ny', nop: 'no', sas: 'sa', uta: 'utah' }
    : sport === 'mlb' ? { chw: 'cws', kcr: 'kc', sdp: 'sd', sfg: 'sf', tbr: 'tb', wsn: 'wsh', was: 'wsh', oak: 'ath', ari: 'az' }
    : sport === 'soccer' ? {}
    : { wsh: 'was', ws: 'was', jac: 'jax', lar: 'la' };
  return aliases[t] || t;
}

// `onHeaders` (optional) sees each good response's headers (PropLine's daily
// quota count, read by loadPropSources since 2026-12-11).
export async function fetchJson(url, headers, fetchImpl, max = 16 * 1024 * 1024, onHeaders = null) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(12000), redirect: 'error' });
  if (!res.ok) throw Object.assign(new Error('provider unavailable'), { status: res.status });
  if (onHeaders && res.headers?.get) { try { onHeaders(res.headers); } catch { /* a quota note never fails a read */ } }
  if (Number(res.headers.get('content-length')) > max) throw new Error('provider response too large');
  const chunks = []; let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) { await res.body.cancel().catch(() => {}); throw new Error('provider response too large'); }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Coalesce simultaneous Owner tabs and reuse for two minutes. Failures expire
// too, and never reuse an old board as if its lines were current.
// A manual "Refresh lines & injuries" click (`force`) re-reads anything older
// than FORCE_REUSE_MS, so the button always fetches without letting repeated
// clicks spend the free PropLine request allowance.
export const FORCE_REUSE_MS = 30000;
async function cached(key, now, fn, fetchImpl, force = false) {
  if (fetchImpl !== fetch) return fn();
  const prior = cache.get(key);
  if (prior && now < prior.until && (!force || now - prior.at < FORCE_REUSE_MS)) return prior.promise;
  if (cache.size > 8) cache.clear();
  const promise = fn();
  cache.set(key, { at: now, until: now + 120000, promise });
  return promise;
}

// `goblins` / `demons`: read PrizePicks' Goblin (a lower line, lower payout)
// or Demon (a higher line, higher payout) More offers instead of the
// standard lines. NBA only, tagged `offer_type`.
export function normalizeOdds(events, sport, now, { goblins = false, demons = false } = {}) {
  const offer = goblins ? 'goblin' : demons ? 'demon' : null;
  if (!Array.isArray(events)) throw new Error('unexpected odds response');
  const lines = [], seen = new Set();
  for (const event of events) {
    if (event.live || !(Date.parse(event.commence_time) > now)) continue;
    if (!keyMatches(event.sport_key, sport)) continue;
    for (const book of event.bookmakers || []) {
      if (book.key !== 'prizepicks') continue;
      for (const market of book.markets || []) {
        const stat = PROP_MARKETS[sport]?.[market.key];
        if (!stat || market.suspended_at || market.period && !['full_game', 'full', 'game'].includes(market.period)) continue;
        if ((offer === 'goblin' ? /promo|discount|flash|demon/i : offer === 'demon' ? /promo|discount|flash|goblin/i : /promo|discount|flash|goblin|demon/i).test(market.description || '')) continue;
        if (market.line_type && !(offer ? ['main', 'alternate'] : ['main']).includes(market.line_type)) continue;
        for (const outcome of market.outcomes || []) {
          const side = ({ over: 'over', more: 'over', under: 'under', less: 'under' })[String(outcome.side || outcome.name).toLowerCase()];
          const at = outcome.last_seen_at || market.last_update || book.last_update;
          if (!side || typeof outcome.point !== 'number' || !Number.isFinite(outcome.point) || outcome.point < 0 || outcome.point > 1000 || !Number.isInteger(outcome.point * 2) || !outcome.description || !fresh(at, now, LINE_MAX_AGE_MS)) continue;
          if (offer) {
            // PrizePicks supplies synthetic Under outcomes on Goblin and Demon
            // markets. Only explicitly tagged, fresh More offers are eligible here.
            if (sport !== 'nba' || outcome.dfs_odds_type !== offer || side !== 'over') continue;
          } else if (outcome.dfs_odds_type && outcome.dfs_odds_type !== 'standard' || sport === 'nba' && outcome.dfs_odds_type !== 'standard') continue;
          if (outcome.line_type && !(offer ? ['main', 'alternate'] : ['main']).includes(outcome.line_type)) continue;
          if (sport === 'nba' && (outcome.suspended_at || outcome.boosted || outcome.is_boosted || outcome.promotional)) continue;
          if (outcome.allowed_wager_types && !['under_or_over', side, side === 'over' ? 'more' : 'less'].includes(outcome.allowed_wager_types)) continue;
          if (sport === 'nba' && !nbaLineCurrent(outcome, market, book, now)) continue;
          const key = [event.id, foldName(outcome.description), stat, outcome.point, side].join('|');
          if (seen.has(key)) continue;
          seen.add(key);
          lines.push({ event_id: String(event.id), espn_event_id: event.espn_event_id ? String(event.espn_event_id) : null,
            ...(sport === 'soccer' && leagueOfEvent(event) ? { league: leagueOfEvent(event) } : {}),
            home_team: event.home_team, away_team: event.away_team, start_utc: event.commence_time,
            player_name: String(outcome.description).slice(0, 120), provider_player_id: outcome.player_id || null,
            ...(offer ? { offer_type: offer } : {}),
            stat, side, threshold: outcome.point, observed_utc: at, projection_id: outcome.book_outcome_id || null,
            ...(sport === 'nba' ? { last_change_at: outcome.last_change_at || null, book_updated_at: outcome.book_updated_at || null } : {}) });
        }
      }
    }
  }
  return lines;
}

// Game spreads and totals (NBA, 2026-11-11): a sportsbook request of its own
// beside the player prices (`game_lines` in loadPropSources' parts; the two
// were one request until 2026-11-12) asks for `spreads` and `totals`. Per
// book the main row (the book's own,
// else the pair priced closest to even), then the median across books.
// `home_margin` is how many points the home team is favored by (minus the
// home spread), the same sign as nflverse's spread_line. A game total only
// (team totals carry `market.team` and are left out).
// Since 2026-11-12 (team bets) it also asks for `h2h`
// (moneylines), and each game carries the books' no-vig chances (Shin's
// method, the median across books): the home team winning, covering the main
// spread and the game going over the main total.
export const GAME_LINE_MARKETS = Object.freeze(['spreads', 'totals', 'h2h']);
const GAME_LINE_MAX_AGE_MS = 6 * 3600000;
// American odds run from 100 up either way; -50 or +80 is not a price (2026-12-13 audit).
export const impliedFromAmerican = (a) => !Number.isFinite(a) || Math.abs(a) < 100 ? null : a > 0 ? 100 / (a + 100) : -a / (-a + 100);
// An implied chance (0..1) as American odds, rounded to 5 past 200 (books post -300, +245).
export function americanOf(p) {
  if (!(p > 0 && p < 1)) return null;
  const a = p >= 0.5 ? -100 * p / (1 - p) : 100 * (1 - p) / p;
  return Math.abs(a) >= 200 ? Math.round(a / 5) * 5 : Math.round(a);
}
function evenness(pair) {
  const p = pair.map((o) => impliedFromAmerican(Number(o.price)));
  return p.every((x) => x != null) ? Math.abs(p[0] - p[1]) : 1;
}
function mainPair(rows) {
  const main = rows.filter((r) => r.market.line_type === 'main');
  const pool = main.length ? main : rows;
  return pool.sort((a, b) => evenness(a.pair) - evenness(b.pair))[0] || null;
}
const medianOf = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const SHIFT_MAX = 2;
// The spread of MLB final margins around their expected value (runs); used
// only to turn a moneyline into an expected margin.
export const MLB_MARGIN_SD = 4.3;
const SHIFT_SD = { margin: 12.5, total: 18 };
// `gridBooks`: more books whose own game lines are listed per book
// (`by_book`, non-enumerable, for the book grid) but never enter the medians.
export function normalizeGameLines(events, sport, now, books = NBA_BOOKS, { gridBooks = [], feeRates = null } = {}) {
  if (!Array.isArray(events)) return [];
  const out = [];
  for (const event of events) {
    if (event.live || !(Date.parse(event.commence_time) > now)) continue;
    if (!keyMatches(event.sport_key, sport)) continue;
    const totals = [], margins = [], seen = [], fairWin = [], fairCover = [], fairOver = [], fairDraw = [], fairAway = [], runLines = [], rawMl = [], byBook = [];
    const fair = (pair) => {
      const imp = pair.map((o) => impliedFromAmerican(Number(o.price)));
      return imp.every((x) => x != null) ? shinProbabilities(imp)[0] : null;
    };
    for (const book of event.bookmakers || []) {
      const extra = !books.includes(book.key);
      if (extra && !gridBooks.includes(book.key)) continue;
      const spreadRows = [], totalRows = [];
      let h2h = null;
      for (const market of book.markets || []) {
        if (market.suspended_at || market.period && !['full_game', 'full', 'game'].includes(market.period)) continue;
        const at = market.last_update || book.last_update;
        if (at && !fresh(at, now, GAME_LINE_MAX_AGE_MS)) continue;
        const outs = (market.outcomes || []).filter((o) => typeof o.point === 'number' && Number.isFinite(o.point));
        if (market.key === 'spreads') {
          const home = outs.find((o) => o.side === 'home' || o.name === event.home_team);
          const away = outs.find((o) => o.side === 'away' || o.name === event.away_team);
          if (home && away && Math.abs(home.point + away.point) < 1e-9 && Math.abs(home.point) <= 60) spreadRows.push({ market, pair: [home, away], value: -home.point });
        } else if (market.key === 'totals' && market.team == null) {
          const over = outs.find((o) => /^over$/i.test(o.name)), under = outs.find((o) => /^under$/i.test(o.name));
          if (over && under && over.point === under.point && over.point > 0 && over.point <= 400) totalRows.push({ market, pair: [over, under], value: over.point });
        } else if (market.key === 'h2h' && !h2h) {
          const all = market.outcomes || [];
          const home = all.find((o) => o.side === 'home' || o.name === event.home_team), away = all.find((o) => o.side === 'away' || o.name === event.away_team);
          // Soccer's moneyline is three-way (home, draw, away).
          const draw = all.find((o) => o.side === 'draw' || /^(draw|tie)$/i.test(o.name || ''));
          if (home && away && all.length === 2) h2h = [home, away];
          else if (sport === 'soccer' && home && away && draw && all.length === 3) h2h = [home, away, draw];
        }
      }
      const s = mainPair(spreadRows), t = mainPair(totalRows);
      // The book's own row for the book grid (lib/sports/book-grid.mjs).
      {
        const r4b = (x) => (x == null ? null : Math.round(x * 10000) / 10000);
        const mlImp = h2h ? h2h.map((o) => impliedFromAmerican(Number(o.price))) : null;
        const mlFair = mlImp && mlImp.every((x) => x != null) ? shinProbabilities(mlImp) : null;
        // Shown prices carry the venue fee PropLine leaves out (Polymarket
        // US, `afterFeeAmerican`); the chances and the medians stay on the
        // raw prices.
        const fee = !!PROPLINE_FEE_BOOKS[book.key], px = (o) => (fee ? afterFeeAmerican(book.key, Number(o.price), feeRates?.[book.key]) : Number(o.price));
        const row = { book: book.key, ...(extra ? { extra: true } : {}), ...(fee ? { fee_added: true } : {}),
          ...(s ? { home_margin: sport === 'mlb' ? null : s.value, spread_home_price: px(s.pair[0]), spread_away_price: px(s.pair[1]), home_cover: r4b(fair(s.pair)), ...(sport === 'mlb' ? { run_line: s.value } : {}) } : {}),
          ...(t ? { total: t.value, over_price: px(t.pair[0]), under_price: px(t.pair[1]), over: r4b(fair(t.pair)) } : {}),
          ...(h2h ? { ml: { home: px(h2h[0]), away: px(h2h[1]), ...(h2h[2] ? { draw: px(h2h[2]) } : {}) }, ...(mlFair ? { home_win: r4b(mlFair[0]), ...(h2h[2] ? { away_win: r4b(mlFair[1]), draw: r4b(mlFair[2]) } : {}) } : {}),
            ml_hold: mlImp && mlImp.every((x) => x != null) ? r4b(mlImp.reduce((a, b) => a + b, 0) - 1) : null } : {}) };
        if (s || t || h2h) byBook.push(row);
      }
      if (extra) continue;
      // MLB's spread is the run line, almost always 1.5 runs either way, so
      // it says who is favored but not by how much: the expected margin comes
      // from the moneyline instead (below), and the run line is kept apart.
      if (s && sport === 'mlb') runLines.push(s.value);
      else if (s) { margins.push(s.value); const f = fair(s.pair); if (f != null) fairCover.push([s.value, f]); }
      if (t) { totals.push(t.value); const f = fair(t.pair); if (f != null) fairOver.push([t.value, f]); }
      if (h2h) {
        const imp = h2h.map((o) => impliedFromAmerican(Number(o.price)));
        if (imp.every((x) => x != null)) {
          rawMl.push(imp);
          const f = shinProbabilities(imp);
          fairWin.push(f[0]);
          if (h2h.length === 3) { fairAway.push(f[1]); fairDraw.push(f[2]); }
        }
      }
      if (s || t || h2h) seen.push(book.key);
    }
    // MLB: the home margin the moneyline implies, on a normal curve of the
    // usual MLB margin (MLB_MARGIN_SD runs; the miss of a run differential
    // around its expectation).
    if (sport === 'mlb' && fairWin.length) {
      const pw = medianOf(fairWin);
      if (pw > 0.02 && pw < 0.98) margins.push(Math.round(MLB_MARGIN_SD * invNorm(pw) * 100) / 100);
    }
    // Soccer without a handicap line: the goal difference the three-way
    // moneyline implies, on a normal curve fitted to it exactly (home wins
    // when the difference passes +0.5, away when it is below -0.5).
    let soccerFromMl = false;
    if (sport === 'soccer' && !margins.length && fairWin.length && fairAway.length) {
      const pH = medianOf(fairWin), pA = medianOf(fairAway);
      if (pH > 0.02 && pA > 0.02 && pH + pA < 0.98) {
        const z1 = invNorm(1 - pH), z2 = invNorm(pA), sd = 1 / (z1 - z2);
        if (sd > 0 && sd < 5) { margins.push(Math.round((0.5 - sd * z1) * 100) / 100); soccerFromMl = true; }
      }
    }
    if (!totals.length && !margins.length) continue;
    const r4 = (x) => (x == null ? null : Math.round(x * 10000) / 10000);
    const total = medianOf(totals), margin = medianOf(margins);
    // The cover and over chances for the stored (median) line: from the books
    // whose main line is exactly that line when any are; otherwise (NBA, the
    // books split, common on a half-point move) each book within SHIFT_MAX
    // points is moved to the median line along a normal curve of the usual
    // NBA miss (SHIFT_SD), labeled `shifted`.
    const at = (pairs, line) => pairs.filter(([v]) => line != null && Math.abs(v - line) < 1e-9).map(([, f]) => f);
    const shifted = (pairs, line, sd) => sport !== 'nba' || line == null ? [] : pairs.filter(([v]) => Math.abs(v - line) <= SHIFT_MAX)
      .map(([v, f]) => { const mu = v - sd * invNorm(1 - f); return 1 - normCdf((line - mu) / sd); });
    let cover = at(fairCover, margin), over = at(fairOver, total), method = null;
    if (!cover.length && (cover = shifted(fairCover, margin, SHIFT_SD.margin)).length) method = 'shifted';
    if (!over.length && (over = shifted(fairOver, total, SHIFT_SD.total)).length) method = 'shifted';
    // The posted moneylines (with the books' margin), the median book's
    // implied chance per side turned back into American odds (2026-12-07, for
    // the MCP's game-day report: "SEA -300 / DAL +245").
    const mlAt = (i) => { const v = medianOf(rawMl.map((x) => x[i]).filter((x) => x != null)); return v == null ? null : americanOf(v); };
    const ml = rawMl.length ? { home: mlAt(0), away: mlAt(1), ...(rawMl.some((x) => x.length === 3) ? { draw: mlAt(2) } : {}) } : null;
    const book = { home_win: r4(medianOf(fairWin)), home_cover: r4(medianOf(cover)), over: r4(medianOf(over)), books: Math.max(fairWin.length, cover.length, over.length),
      ...(ml ? { ml } : {}),
      ...(fairDraw.length ? { draw: r4(medianOf(fairDraw)), away_win: r4(medianOf(fairAway)) } : {}),
      ...(method ? { method } : {}) };
    out.push({ event_id: String(event.id), home_team: event.home_team, away_team: event.away_team, start_utc: event.commence_time,
      ...(sport === 'soccer' && leagueOfEvent(event) ? { league: leagueOfEvent(event) } : {}),
      total, home_margin: margin, books: seen.length, observed_utc: new Date(now).toISOString(),
      ...(sport === 'mlb' && margin != null ? { margin_from: 'moneyline', ...(runLines.length ? { run_line: medianOf(runLines) } : {}) } : {}),
      ...(soccerFromMl ? { margin_from: 'moneyline' } : {}),
      ...(book.books ? { book } : {}) });
    // Per-book rows ride along for the book grid only: not enumerable, so
    // they never reach the line archive, a response or a deep compare.
    if (byBook.length) Object.defineProperty(out[out.length - 1], 'by_book', { value: byBook });
  }
  return out;
}
// The research copy keeps the reference books only (a guard: the book grid's
// extra books have their own request since 2026-12-10), so it does not grow.
function onlyBooks(events, books) {
  if (!Array.isArray(events)) return events;
  return events.map((e) => ({ ...e, bookmakers: (e.bookmakers || []).filter((b) => books.includes(b.key)) }));
}
// Joins two reads of the same books over different markets (a read split in
// halves after it went over its size cap), by event id and book key. A
// market moved onto the other read's book keeps its own book's update time
// (freshness reads market.last_update, else the book's), so it is judged as
// in one read.
export function mergeMarketReads(a, b) {
  if (!Array.isArray(a)) return b;
  if (!Array.isArray(b)) return a;
  const out = a.map((e) => ({ ...e, bookmakers: (e?.bookmakers || []).map((bk) => ({ ...bk, markets: [...(bk.markets || [])] })) }));
  const byId = new Map(out.filter((e) => e?.id != null).map((e) => [String(e.id), e]));
  for (const e of b) {
    const have = e?.id != null ? byId.get(String(e.id)) : null;
    if (!have) { out.push(e); continue; }
    for (const bk of e.bookmakers || []) {
      const same = have.bookmakers.find((x) => x.key === bk.key);
      if (same) same.markets.push(...(bk.markets || []).map((m) => (m && m.last_update == null && bk.last_update != null ? { ...m, last_update: bk.last_update } : m)));
      else have.bookmakers.push(bk);
    }
  }
  return out;
}
// Joins the extra books' own read into the pricing books' events (by event
// id; an event the pricing books do not carry is left out), keeping only
// `markets` from the extra books.
function withExtraBooks(events, extraEvents, markets) {
  if (!Array.isArray(events) || !Array.isArray(extraEvents)) return events;
  const byId = new Map();
  for (const e of extraEvents) {
    if (!e || e.id == null) continue;
    const books = (e.bookmakers || []).map((b) => ({ ...b, markets: (b.markets || []).filter((m) => markets.includes(m.key)) })).filter((b) => b.markets.length);
    if (books.length) byId.set(String(e.id), [...(byId.get(String(e.id)) || []), ...books]);
  }
  return events.map((e) => {
    const more = byId.get(String(e?.id));
    if (!more) return e;
    const have = new Set((e.bookmakers || []).map((b) => b.key));
    return { ...e, bookmakers: [...(e.bookmakers || []), ...more.filter((b) => !have.has(b.key))] };
  });
}
// The research copy of the sportsbook response keeps the player markets
// only, so stored research records do not grow with the game markets.
function withoutGameMarkets(events) {
  if (!Array.isArray(events)) return events;
  return events.map((e) => ({ ...e, bookmakers: (e.bookmakers || []).map((b) => ({ ...b, markets: (b.markets || []).filter((m) => !GAME_LINE_MARKETS.includes(m.key)) })) }));
}

export function normalizeInjuries(data, sport) {
  if (data?.status !== 'success' || !Array.isArray(data.injuries) || !Number.isFinite(Date.parse(data.timestamp))) throw new Error('unexpected injury response');
  return data.injuries.flatMap((t) => (t.injuries || []).map((i) => {
    const a = i.athlete || {}, href = a.links?.find((l) => l.rel?.includes('playercard'))?.href || '';
    return { name: a.displayName || '', espn_id: String(a.id || href.match(/\/_\/id\/(\d+)/)?.[1] || ''),
      team: teamCode(a.team?.abbreviation, sport), team_name: t.displayName || '', position: a.position?.abbreviation || '',
      status: String(i.status || 'Unknown'), report_utc: i.date || null,
      detail: String(i.shortComment || i.longComment || '').slice(0, 600) };
  })).filter((i) => i.name);
}

// `parts` picks the feeds to read (the MCP's book-price check skips the
// PrizePicks board; 'game_lines' needs 'reference'); every part has the same
// two-minute cache (`force`: a manual refresh, see cached()).
// NFL reads the books' player prices only when a caller asks for 'reference'
// (the MCP, the scheduled scan and, since 2026-11-30, the NFL board, whose
// picks come from those prices unless SPORTS_NFL_BOOK_PICKS=0); the default
// NFL read leaves it out.
// `leagues` (soccer): the leagues to read, one PropLine request each per
// feed; the scheduled scan passes only leagues with a match in the window.
export const DEFAULT_PARTS = Object.freeze({ nfl: ['lines', 'injuries'], nba: ['lines', 'injuries', 'reference', 'game_lines', 'lineups'], mlb: ['lines', 'injuries', 'reference', 'game_lines'], soccer: ['lines', 'injuries', 'reference', 'game_lines'] });
// `skip`: optional reads to leave out ('extra_books': the book grid's extra
// books and the pick'em apps), set by the request budget
// (lib/sports/propline-budget.mjs). `propline_requests` on the result counts
// the PropLine requests this load sent (a two-minute cache hit sends none).
export async function loadPropSources({ sport, now = Date.now(), env = process.env, fetchImpl = fetch, parts = DEFAULT_PARTS[sport] || ['lines', 'injuries'], force = false, leagues = null, feeRates = null, skip = [] }) {
  if (!SPORT_KEY[sport]) throw new Error('unsupported sport');
  const key = env.PROPLINE_API_KEY;
  const keys = proplineKeys(sport, leagues), keyTag = keys.join('+');
  // PropLine's own count of today's requests (X-Daily-Used, reset 00:00
  // UTC), the highest seen in this load, for the scan log (2026-12-11; the
  // free plan allows 1,000 a day and the count was never logged before).
  let quota = null;
  const noteQuota = (h) => {
    const used = Number(h.get('x-daily-used')), limit = Number(h.get('x-daily-limit'));
    if (!h.get('x-daily-used') || !Number.isFinite(used)) return;
    if (!quota || used > quota.used) quota = { used, ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}) };
  };
  let sent = 0;
  // One PropLine read per sport key, joined (soccer: one per league).
  const oddsFor = async (params, maxBytes) => {
    const all = [];
    for (const k of keys) {
      const url = new URL('https://api.prop-line.com/v1/sports/' + k + '/odds');
      url.search = new URLSearchParams(params).toString();
      sent++;
      const data = await fetchJson(url, { 'X-API-Key': key }, fetchImpl, maxBytes, noteQuota);
      if (!Array.isArray(data)) throw new Error('unexpected odds response');
      all.push(...data.map((e) => (e && typeof e === 'object' && !e.sport_key ? { ...e, sport_key: k } : e)));
    }
    return all;
  };
  const failState = (err) => (err?.status === 429 ? 'rate_limited' : 'unavailable');
  const withStatus = (field, err) => (Number.isInteger(err?.status) ? { [field]: err.status } : {});
  // A fixed label for a read that failed without an HTTP status (2026-11-20:
  // the NBA reference read failed with no status and the log could not say
  // whether it timed out or went over the size cap). Safe for a public log.
  const failKind = (field, err) => {
    if (Number.isInteger(err?.status)) return {};
    const kind = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout'
      : err?.message === 'provider response too large' ? 'too_large'
      : err instanceof SyntaxError ? 'bad_json' : 'network';
    return { [field]: kind };
  };
  const linesJob = !parts.includes('lines') ? Promise.resolve({ state: 'skipped', lines: [] }) : !keys.length ? Promise.resolve({ state: 'skipped', lines: [] }) : !key ? Promise.resolve({ state: 'not_configured', lines: [], message: 'Connect the free PropLine feed to load PrizePicks lines.' }) :
    cached('lines:' + keyTag + ':' + key, now, async () => {
      try {
        const data = await oddsFor({ bookmakers: 'prizepicks', markets: Object.keys(PROP_MARKETS[sport]).join(','), max_age: '600', includeBookIds: 'true' });
        return { state: 'ok', lines: normalizeOdds(data, sport, now), fetched_utc: new Date(now).toISOString(), ...(sport === 'nba' ? { raw_events: data, goblin_lines: normalizeOdds(data, sport, now, { goblins: true }), demon_lines: normalizeOdds(data, sport, now, { demons: true }) } : {}) };
      } catch (err) {
        return { state: failState(err), ...withStatus('http_status', err), lines: [], message: err.status === 401 || err.status === 403 ? 'The line provider refused access. Check the feed key and plan.' : err.status === 429 ? 'The line feed reached its request limit. Try again later.' : 'The PrizePicks line feed is unavailable. Try again shortly.' };
      }
    }, fetchImpl, force);
  // Soccer has no free league-wide injury report: the read is marked
  // `none` (nothing listed is not the same as nobody out) and every soccer
  // pick says so.
  const injuryJob = !parts.includes('injuries') ? Promise.resolve({ state: 'skipped', reports: [] }) : sport === 'soccer'
    ? Promise.resolve({ state: 'ok', none: true, observed_utc: new Date(now).toISOString(), reports: [], message: 'No free soccer injury report: availability is not checked until lineups are out.' })
    : cached('injuries:' + sport, now, async () => {
    try {
      const data = await fetchJson('https://site.api.espn.com/apis/site/v2/sports/' + PATH[sport] + '/injuries', {}, fetchImpl);
      return { state: fresh(data.timestamp, now, INJURY_MAX_AGE_MS) ? 'ok' : 'stale', observed_utc: data.timestamp, reports: normalizeInjuries(data, sport) };
    } catch { return { state: 'unavailable', reports: [] }; }
  }, fetchImpl, force);
  // The book grid's extra books (Underdog, Polymarket US, Hard Rock; Owner
  // Settings SPORTS_UNDERDOG): their quotes are kept apart (`grid_quotes`,
  // game-line `by_book`) and never price a pick. Since 2026-12-10 they are
  // read in ONE request of their own (player and game markets together),
  // never in the pricing books' requests: riding the NBA player-price request
  // (2026-12-09, #1035) pushed it past its 64 MB cap on the first full slate
  // (Dec 10, 14 games, ~7,000 lines), and every NBA scan failed with no book
  // prices. An extra-books read that fails only leaves the grid without them.
  // Since 2026-12-11 the same read also asks for the pick'em apps (Sleeper,
  // Dabble, ParlayPlay, DraftKings Pick6; lib/sports/pickem-apps.mjs, switch
  // SPORTS_PICKEM_APPS) and NFL gets its own (Underdog and the apps): their
  // lines are kept apart again (`pickem_lines`), display only.
  const extraBooks = (skip || []).includes('extra_books') ? [] : gridExtraBooks(sport, env, REQUEST_BOOKS[sport]);
  const appBooks = extraBooks.filter((b) => PICKEM_APPS.includes(b)), pricedExtras = extraBooks.filter((b) => !PICKEM_APPS.includes(b));
  const bookOdds = (markets, maxBytes, books = REQUEST_BOOKS[sport]) => oddsFor({ bookmakers: books.join(','), markets: markets.join(','), max_age: '300', includeBookIds: 'true' }, maxBytes);
  // A books read over its size cap is read again as two halves of its
  // markets (every other market each, so the big point / rebound / combo
  // ladders split evenly), a half still over the cap once more as quarters,
  // and the parts are joined by event (2026-12-11). On 2026-12-10's NBA
  // slate the ten pricing books' twelve player markets passed 64 MB and nine
  // scans lost every book price. Costs two more PropLine requests only on a
  // read that went over (six at most); a quarter still too big fails the
  // read as before. `split_reads` names each split read and its part count.
  const SPLIT_DEPTH = 2;
  const splitReads = [];
  const readParts = async (markets, maxBytes, books, depth) => {
    try { return { events: await bookOdds(markets, maxBytes, books), parts: 1 }; } catch (err) {
      if (err?.message !== 'provider response too large' || markets.length < 2 || depth >= SPLIT_DEPTH) throw err;
      const halves = [markets.filter((_, i) => i % 2 === 0), markets.filter((_, i) => i % 2 === 1)];
      const [a, b] = await Promise.all(halves.map((m) => readParts(m, maxBytes, books, depth + 1)));
      return { events: mergeMarketReads(a.events, b.events), parts: a.parts + b.parts };
    }
  };
  const splitOdds = async (markets, maxBytes, books, label = books === REQUEST_BOOKS[sport] ? 'books' : 'extra') => {
    const read = await readParts(markets, maxBytes, books, 0);
    if (read.parts > 1) splitReads.push(label + ':' + read.parts);
    return read.events;
  };
  // NBA keeps the raw response for the research record; NFL stores nothing.
  // Soccer: PropLine has no two-way player markets the books price for the
  // stats we model, so there is no player price read (game lines still are).
  const noPlayerPrices = !Object.keys(REFERENCE_MARKETS[sport] || {}).length;
  // NFL too since 2026-12-13: before, no NFL sportsbook game line was read,
  // so the NFL moneyline, spread and total best-bets lists were always
  // empty and never graded. One request a scan; the NFL props model still
  // takes its spread and total from the stored schedule (props.mjs).
  const wantsGameLines = parts.includes('reference') && parts.includes('game_lines') && !!key && keys.length > 0;
  const extraMarkets = [...(parts.includes('reference') && !noPlayerPrices ? Object.keys(REFERENCE_MARKETS[sport]) : []), ...(wantsGameLines ? GAME_LINE_MARKETS : [])];
  const extrasJob = !extraBooks.length || !key || !keys.length || !extraMarkets.length ? Promise.resolve(null) :
    cached(keyTag + '-extra-books:' + extraBooks.join(',') + ':' + extraMarkets.join(',') + ':' + key, now, async () => {
      try { return { state: 'ok', events: await splitOdds(extraMarkets, 64 * 1024 * 1024, extraBooks) }; }
      catch (err) { return { state: failState(err), ...withStatus('http_status', err), ...failKind('fail_kind', err), events: [] }; }
    }, fetchImpl, force);
  const extrasNote = (x) => (extraBooks.length ? { extra_books: extraBooks, extra_books_state: x?.state || 'skipped', ...(x?.fail_kind ? { extra_books_fail_kind: x.fail_kind } : {}), ...(x?.http_status ? { extra_books_http_status: x.http_status } : {}),
    ...(appBooks.length ? { pickem_apps: appBooks } : {}) } : {});
  // The apps' lines from the extra-books read (never priced, never a pick).
  // A read that came back but could not be parsed is `unreadable`, not an
  // empty `ok` (audit 2026-12-13, SB-6): an empty ok read stepped every app's
  // line to "pulled" in the line history and hid the parser failure.
  const appLinesOf = (extras) => {
    if (!appBooks.length || extras?.state !== 'ok') return { lines: [], state: extras?.state || 'skipped' };
    try { return { lines: normalizePickemLines(withoutGameMarkets(extras.events), now, sport, { books: appBooks }), state: 'ok' }; } catch { return { lines: [], state: 'unreadable' }; }
  };
  const referenceJob = !parts.includes('reference') ? Promise.resolve(null) : !key ? Promise.resolve({ state: 'not_configured', quotes: [], message: 'Connect the PropLine key to compare sportsbook prices.' }) :
    noPlayerPrices ? Promise.resolve({ state: 'skipped', quotes: [], message: 'No sportsbook player prices are read for this league.' }) :
    cached(keyTag + '-references:' + key, now, async () => {
      try {
        // Ten NBA reference books produced a valid 25.6 MB response on
        // 2026-11-13, and a busy Friday slate passed 32 MB on 2026-11-20
        // (four runs read nothing). Keep a bounded read, with room for that
        // one bulk feed; lines, injuries and game markets keep 16 MB. NFL gets
        // the same room since 2026-12-03: its ten books over a full week's
        // props (4,247 lines at the last good read, 2026-12-02 21:00 UTC)
        // stopped reading from the next scan on, most likely at the 16 MB cap
        // as NBA did, and NFL picks are chosen from these prices.
        const data = await splitOdds(Object.keys(REFERENCE_MARKETS[sport]), sport === 'nba' || sport === 'nfl' ? 64 * 1024 * 1024 : undefined, REQUEST_BOOKS[sport]);
        // NBA: Kalshi's own player ladders as one more book, tied to these
        // events (lib/sports/kalshi-props.mjs; never fails the read).
        // A Kalshi read that throws shows as `error` in the run's feed line
        // and in Data Health instead of vanishing (audit 2026-12-13, SB-6).
        const kalshi = sport === 'nba' ? await readKalshiProps({ events: data, now, fetchJson, fetchImpl, teamCode, env }).catch(() => ({ state: 'error', series: null, quotes: [] })) : null;
        const extras = await extrasJob;
        let gridQuotes = [], gridUnreadable = false;
        try { gridQuotes = extras?.state === 'ok' && pricedExtras.length ? normalizeQuotes(withoutGameMarkets(extras.events), now, sport, { books: pricedExtras }) : []; } catch { gridQuotes = []; gridUnreadable = true; }
        const apps = appLinesOf(extras), appLines = apps.lines;
        return { state: 'ok', quotes: [...normalizeQuotes(data, now, sport), ...(kalshi?.quotes || [])], ...(kalshi ? { kalshi: { state: kalshi.state, series: kalshi.series || null, quotes: kalshi.quotes.length } } : {}),
          grid_quotes: gridQuotes, ...extrasNote(extras), ...(gridUnreadable ? { extra_books_state: 'unreadable' } : {}),
          ...(appBooks.length ? { pickem_lines: appLines, pickem_state: apps.state, pickem_seen: pickemCounts(appLines, appBooks), extra_lines_seen: pickemCounts(gridQuotes, pricedExtras) } : {}),
          ...(sport === 'nba' ? { raw_events: withoutGameMarkets(onlyBooks(data, REQUEST_BOOKS[sport])) } : {}), fetched_utc: new Date(now).toISOString() };
      } catch (err) { return { state: failState(err), ...withStatus('http_status', err), ...failKind('fail_kind', err), quotes: [], message: sport === 'nba' ? 'Fresh sportsbook comparisons are unavailable. NBA pairs remain research only.' : 'Fresh sportsbook prices are unavailable right now.' }; }
    }, fetchImpl, force);
  // The game spreads, totals and moneylines are their own request (since
  // 2026-11-12; one combined request with the player prices failed every run
  // after the game markets were added to it), so a refused or oversized game
  // read never takes the player prices down. Callers that do not need them
  // leave 'game_lines' out of `parts` (the NBA research collector,
  // which reads the archived lines instead, and the MCP's player tools).
  // A read that came back but could not be turned into game rows is
  // `unreadable`, not `unavailable` (2026-12-14): a parse error used to be
  // labeled a network failure, so the log could not tell a PropLine outage
  // from a bug in normalizeGameLines (NFL's read, new on 2026-12-13, went
  // `unavailable` with no reason the log could show).
  // NBA and NFL game reads get the reference read's 64 MB room and the same
  // split into market halves (log `split_reads=games:2`) since 2026-12-14:
  // NFL's read failed from the 19:00 UTC scan that day and, once the log
  // showed why, it was over the 16 MB cap (`game_lines=unavailable
  // (too_large)`), so the NFL moneyline, spread and total best bets went
  // empty again. MLB and
  // soccer keep 16 MB; any read still over its cap is split the same way.
  const gameLinesJob = !wantsGameLines ? Promise.resolve(null) :
    cached(keyTag + '-game-lines:' + key, now, async () => {
      let main, extras;
      try { main = await splitOdds(GAME_LINE_MARKETS, sport === 'nba' || sport === 'nfl' ? 64 * 1024 * 1024 : undefined, REQUEST_BOOKS[sport], 'games'); extras = await extrasJob; }
      catch (err) { return { game_lines_state: failState(err), ...withStatus('game_lines_http_status', err), ...failKind('game_lines_fail_kind', err), game_lines: [] }; }
      try {
        const events = extras?.state === 'ok' ? withExtraBooks(main, extras.events, GAME_LINE_MARKETS) : main;
        return { game_lines_state: 'ok', game_lines: normalizeGameLines(events, sport, now, REFERENCE_BOOKS[sport], { gridBooks: extras?.state === 'ok' ? pricedExtras : [], feeRates }) };
      } catch { return { game_lines_state: 'unreadable', game_lines_fail_kind: 'parse', game_lines: [] }; }
    }, fetchImpl, force);
  // The NBA's official injury report (2026-12-22, nba-market-6,
  // lib/sports/nba-official.mjs): PropLine's injury feed first (one request;
  // its `official_status` is the league's own designation), else the
  // league's PDF (free, no key, no PropLine request). Laid over ESPN's list
  // below; a failed read leaves ESPN's list as it was. Owner Settings switch
  // SPORTS_NBA_OFFICIAL_INJURIES.
  const officialJob = sport !== 'nba' || !parts.includes('injuries') || !nbaOfficialOn(env) ? null :
    cached('nba-official:' + (key || 'nokey'), now, async () => {
      let propline = key ? null : { state: 'not_configured' };
      // A key PropLine refuses for this feed (401, 403 or 404) is not asked
      // again for six hours in this process, so a warm Vercel instance does
      // not spend a request on every page or MCP read.
      const refusedUntil = OFFICIAL_REFUSED.get(key) || 0;
      if (key && now < refusedUntil) propline = { state: 'refused', http_status: OFFICIAL_REFUSED_STATUS.get(key) };
      else if (key) {
        try {
          sent++;
          const read = normalizePropLineInjuries(await fetchJson(PROPLINE_INJURIES_URL, { 'X-API-Key': key }, fetchImpl, undefined, noteQuota), teamCode);
          if (read.rows.length) return { state: 'ok', source: 'propline', report_utc: read.report_utc, rows: read.rows, propline_state: 'ok' };
          propline = { state: 'no_official' };
        } catch (err) {
          if ([401, 403, 404].includes(err?.status) && fetchImpl === fetch) { OFFICIAL_REFUSED.set(key, now + OFFICIAL_REFUSED_MS); OFFICIAL_REFUSED_STATUS.set(key, err.status); }
          propline = { state: [401, 403, 404].includes(err?.status) ? 'refused' : failState(err), ...withStatus('http_status', err), ...failKind('fail_kind', err) };
        }
      }
      const pdf = await readNbaReportPdf({ now, fetchImpl }).catch(() => ({ state: 'unavailable', probes: 0, rows: [] }));
      return { ...pdf, source: 'nba_pdf', propline_state: propline.state, ...(propline.http_status ? { propline_http_status: propline.http_status } : {}), ...(propline.fail_kind ? { propline_fail_kind: propline.fail_kind } : {}) };
    }, fetchImpl, force);
  const lineupsJob = sport !== 'nba' || !parts.includes('lineups') ? null : !key ? { state: 'not_configured' } :
    cached('nba-lineups:' + key, now, async () => {
      try {
        sent++;
        const body = await fetchJson('https://api.prop-line.com/v1/sports/basketball_nba/lineups', { 'X-API-Key': key }, fetchImpl, undefined, noteQuota);
        return { state: 'ok', observed_utc: new Date(now).toISOString(), teams: normalizeNBALineups(body, teamCode) };
      } catch (err) { return { state: failState(err), ...withStatus('http_status', err) }; }
    }, fetchImpl, force);
  const [lines, espnInjuries, referencePart, gamePart, lineups, official] = await Promise.all([linesJob, injuryJob, referenceJob, gameLinesJob, lineupsJob, officialJob]);
  const injuries = official ? withOfficialReport(espnInjuries, official, now) : espnInjuries;
  const reference = referencePart ? { ...referencePart, ...(gamePart || { game_lines_state: 'skipped', game_lines: [] }) } : null;
  // Check freshness again on a cache hit, not just when it was downloaded.
  const liveQuote = (q) => Date.parse(q.start_utc) > now && quoteFresh(q.observed_utc, now) && Object.values(q.sides).every((s) => !s.book_updated_at || quoteFresh(s.book_updated_at, now));
  const currentLines = lines.lines.filter((l) => Date.parse(l.start_utc) > now && fresh(l.observed_utc, now, sport === 'nba' ? 300000 : LINE_MAX_AGE_MS));
  return { lines: { ...lines, lines: currentLines, provider: 'PropLine · PrizePicks', url: 'https://prop-line.com/odds-api/book/prizepicks' },
    ...(reference ? { reference: { ...reference, provider: 'PropLine · sportsbook prices', quotes: reference.quotes.filter(liveQuote),
      ...(Array.isArray(reference.grid_quotes) ? { grid_quotes: reference.grid_quotes.filter(liveQuote) } : {}),
      ...(Array.isArray(reference.pickem_lines) ? { pickem_lines: reference.pickem_lines.filter((l) => Date.parse(l.start_utc) > now && quoteFresh(l.observed_utc, now)) } : {}),
      game_lines: (reference.game_lines || []).filter((g) => Date.parse(g.start_utc) > now) } } : {}),
    ...(lineups ? { lineups } : {}),
    ...(quota ? { propline_quota: quota } : {}),
    propline_requests: sent,
    ...((skip || []).includes('extra_books') ? { skipped_reads: ['extra_books'] } : {}),
    ...(splitReads.length ? { split_reads: splitReads } : {}),
    injuries: { ...injuries, state: injuries.state === 'ok' && !fresh(injuries.observed_utc, now, INJURY_MAX_AGE_MS) ? 'stale' : injuries.state,
      provider: injuries.official?.state === 'ok' ? 'ESPN injuries + NBA official report' : 'ESPN injuries', url: 'https://www.espn.com/' + sport + '/injuries' } };
}

// ESPN's list with the official designations laid over it, and what the
// official read found (`official`, counts only for the public log). The
// official report never replaces a failed ESPN read: ESPN's list also holds
// players out long term and games the day's report does not cover yet, so
// with ESPN down the board still waits as before.
export function withOfficialReport(injuries, official, now) {
  const note = { state: official.state, source: official.source, ...(official.report_utc ? { report_utc: official.report_utc } : {}),
    ...(official.slot ? { slot: official.slot } : {}), ...(Number.isInteger(official.probes) ? { probes: official.probes } : {}),
    ...(official.propline_state ? { propline_state: official.propline_state } : {}), ...(official.propline_http_status ? { propline_http_status: official.propline_http_status } : {}),
    ...(official.propline_fail_kind ? { propline_fail_kind: official.propline_fail_kind } : {}), ...(official.not_submitted?.length ? { not_submitted: official.not_submitted } : {}) };
  if (injuries?.state !== 'ok' || official.state !== 'ok') return { ...injuries, official: note };
  const { reports, counts } = overlayOfficial(injuries.reports || [], official, now);
  return { ...injuries, reports, official: { ...note, ...counts } };
}

// For the scheduled prop jobs: a feed that is briefly down (a timeout or a 5xx
// from PropLine or ESPN) is read once more after `waitMs` before the run counts
// as failed. Every failed scheduled run in Nov 2026 was a one-off blip like
// this that the next run did not repeat. Rate limits and refused keys are not
// retried (a second request would not help and spends the free daily
// allowance). The default wait is longer than FORCE_REUSE_MS, so the re-read
// really goes to the provider. Only the parts that failed are read again.
export const RETRY_WAIT_MS = 35000;
export async function loadPropSourcesWithRetry({ sport, parts, leagues = null, feeRates = null, skip = [], waitMs = RETRY_WAIT_MS, load = loadPropSources, clock = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const skipArg = skip && skip.length ? { skip } : {};
  let now = clock(), sources = await load({ sport, now, parts, ...(leagues ? { leagues } : {}), ...(feeRates ? { feeRates } : {}), ...skipArg });
  const down = (state) => state === 'unavailable';
  // An over-the-cap read (fail_kind too_large) is not a blip: a second read
  // 35 seconds later is just as big and spends another request.
  const tooBig = (kind) => kind === 'too_large';
  const again = [];
  if (parts.includes('lines') && down(sources.lines?.state)) again.push('lines');
  if (parts.includes('injuries') && down(sources.injuries?.state)) again.push('injuries');
  if (sport !== 'nfl' && parts.includes('reference') && (down(sources.reference?.state) && !tooBig(sources.reference?.fail_kind) || sport !== 'nba' && down(sources.reference?.game_lines_state) && !tooBig(sources.reference?.game_lines_fail_kind))) again.push('reference', ...(parts.includes('game_lines') ? ['game_lines'] : []));
  if (parts.includes('lineups') && down(sources.lineups?.state)) again.push('lineups');
  if (!again.length) return { now, sources, retried: '' };
  await sleep(waitMs);
  now = clock();
  const second = await load({ sport, now, parts: again, force: true, ...(leagues ? { leagues } : {}), ...(feeRates ? { feeRates } : {}), ...skipArg });
  sources = { ...sources };
  if (Number.isFinite(second.propline_requests)) sources.propline_requests = (sources.propline_requests || 0) + second.propline_requests;
  for (const part of ['lines', 'injuries', 'reference', 'lineups']) if (again.includes(part)) sources[part] = second[part];
  if ((second.propline_quota?.used || 0) > (sources.propline_quota?.used || 0)) sources.propline_quota = second.propline_quota;
  if (second.split_reads?.length) sources.split_reads = [...(sources.split_reads || []), ...second.split_reads];
  return { now, sources, retried: ` retried=${again.filter((p) => p !== 'game_lines').join('+')}` };
}
