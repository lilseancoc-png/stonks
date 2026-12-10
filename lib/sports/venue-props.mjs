// Player props from the prediction markets' ladders (2026-12-10, build 2 of
// the Kalshi / Polymarket plan). Kalshi lists each player stat as a ladder of
// yes / no contracts ("Franz Wagner: 25+", "30+", "35+"), Polymarket
// International (reference only: not open to US traders) a few NBA Over/Under
// lines. A ladder is read as one curve: each rung's mid is the chance of
// clearing that line; the rungs are kept non-increasing, then a normal curve
// is fitted through them on the probit scale (z = a + b x line). Its middle
// is where the market expects the player to land (`landing`, -a / b) and its
// spread `sd` (-1 / b). The chance at any line comes from the rungs either
// side of it (interpolated on the probit scale), or the fitted curve within
// one rung gap of the ends; further out there is no chance.
//
// Read-only public APIs, no key and no account: nothing is ever ordered.
// Tight rungs only (bid-ask 10 cents or less, priced 3 to 97 cents). Each
// ladder joins the line history as an extra book row at PrizePicks' line
// (book `kalshi` / `polymarket_intl`, `xb`): it counts in the book grid's
// consensus and the book-accuracy grading, never in a pick, the books' median
// or the stale-line flag, and the NBA picks rule (Kalshi counted only on a
// rung equal to the slip's line, kalshi-props.mjs) is unchanged. The record
// `<sport>/venue-props.json` keeps every ladder for the MCP and the Pick
// Builder's combo check. No AI. Switch: Owner Settings site switch
// `SPORTS_PM_PROPS` (0 = off).
import { KALSHI_BASE, matchKalshiEvent } from './win-by.mjs';
import { nbaName } from './nba-market.mjs';
import { americanOf } from './kalshi-props.mjs';
import { VENUE_RULES, VENUES, tightQuote, venueFee, matchVenueEvent } from './venue-games.mjs';
import { normCdf, invNorm } from './normal.mjs';

export const VENUE_PROPS_VERSION = 'venue-props-1';
export const venuePropsOn = (env = process.env) => String(env?.SPORTS_PM_PROPS ?? '').trim() !== '0';
export const LADDER_RULES = Object.freeze({ kalshiPages: 2, gammaLimit: 200, budgetMs: 25000, minFit: 2, pClip: 0.02, maxPlayers: 4000 });

// Kalshi's player-prop series per sport and our stat id. A series Kalshi does
// not list returns no events and costs one request. Checked live 2026-12-10:
// NBA, NFL and soccer goals had open ladders; MLB was out of season and the
// UCL shots / saves series had no game (left in: they cost one read each).
// NFL `touchdowns` is Kalshi's anytime touchdown (any way the player scores),
// a near match for our rush + receiving touchdowns.
export const LADDER_SERIES = Object.freeze({
  nba: Object.freeze({ KXNBAPTS: 'points', KXNBAREB: 'rebounds', KXNBAAST: 'assists', KXNBA3PT: 'threes', KXNBASTL: 'steals', KXNBABLK: 'blocks',
    KXNBASTOCK: 'blk_stl', KXNBAPRA: 'pra', KXNBAPR: 'pts_reb', KXNBAPA: 'pts_ast', KXNBARA: 'reb_ast', KXNBA2D: 'double_double', KXNBA3D: 'triple_double', KXNBAFTM: 'free_throws_made' }),
  nfl: Object.freeze({ KXNFLPASSYDS: 'passing_yards', KXNFLRSHYDS: 'rushing_yards', KXNFLRECYDS: 'receiving_yards', KXNFLREC: 'receptions', KXNFLPASSTDS: 'passing_tds',
    KXNFLTD: 'touchdowns', KXNFLRRYDS: 'rush_rec_yards', KXNFLPASSINT: 'interceptions', KXNFLPASSCOMP: 'completions', KXNFLPASSATT: 'attempts', KXNFLRSHATT: 'carries' }),
  mlb: Object.freeze({ KXMLBHIT: 'hits', KXMLBHR: 'home_runs', KXMLBTB: 'total_bases', KXMLBKS: 'pitcher_strikeouts', KXMLBHRR: 'hits_runs_rbis', KXMLBRBI: 'rbis',
    KXMLBSB: 'stolen_bases', KXMLBERA: 'earned_runs', KXMLBOUTS: 'pitching_outs', KXMLBHA: 'hits_allowed' }),
});
// Soccer: series by competition (goals in each league; shots, shots on target
// and saves only in the Champions League).
const SOCCER_LADDERS = Object.freeze({
  'eng.1': { KXEPLGOAL: 'goals' }, 'esp.1': { KXLALIGAGOAL: 'goals' }, 'ita.1': { KXSERIEAGOAL: 'goals' }, 'ger.1': { KXBUNDESLIGAGOAL: 'goals' },
  'fra.1': { KXLIGUE1GOAL: 'goals' }, 'usa.1': { KXMLSGOAL: 'goals' },
  'uefa.champions': { KXUCLGOAL: 'goals', KXUCLSHOT: 'shots', KXUCLSOT: 'shots_on_target', KXUCLSAVE: 'saves' },
});
// Polymarket International's NBA series (gamma) and the prop types it lists.
const GAMMA_NBA = 10345;
const GAMMA_STATS = Object.freeze({ points: 'points', rebounds: 'rebounds', assists: 'assists', threes: 'threes' });
const GAMMA_BASE = 'https://gamma-api.polymarket.com/events';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (v == null || v === '' ? null : isNum(Number(v)) ? Number(v) : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const dollars = (m, key) => { const d = num(m?.[key + '_dollars']); if (d != null) return d; const c = num(m?.[key]); return c != null ? c / 100 : null; };
const isHalf = (x) => isNum(x) && Math.abs((Math.abs(x) * 2) % 2 - 1) < 1e-9;
const errKind = (err) => (Number.isInteger(err?.status) ? 'http_' + err.status : err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network');

// [{ ticker, stat, league }] for one sport (soccer: the competitions given).
export function ladderSeries(sport, leagues = null) {
  if (sport === 'soccer') {
    const out = [];
    for (const [league, map] of Object.entries(SOCCER_LADDERS)) if (!leagues || leagues.includes(league)) for (const [ticker, stat] of Object.entries(map)) out.push({ ticker, stat, league });
    return out;
  }
  return Object.entries(LADDER_SERIES[sport] || {}).map(([ticker, stat]) => ({ ticker, stat, league: null }));
}

// Not a player: a team defense, "no goalscorer", "any other player", a tie.
const NOT_A_PLAYER = /\b(d\/st|defense|no\s+goal\w*|any\s*other|other\s+player|field|tie|draw)\b/i;
// One Kalshi contract as { name, line }: "Franz Wagner: 35+" (35+ = over
// 34.5), else the name with floor_strike (a double-double is "Name" with
// floor 0.5), else a whole floor with its strike_type.
export function parseLadderRung(m) {
  for (const text of [m?.yes_sub_title, m?.title, m?.subtitle]) {
    const x = /^(.+?):\s*(\d+(?:\.\d+)?)\+/.exec(String(text || '').trim());
    if (x && !NOT_A_PLAYER.test(x[1]) && nbaName(x[1]).length > 2) {
      const n = Number(x[2]);
      return { name: x[1].trim(), line: Number.isInteger(n) ? n - 0.5 : n };
    }
  }
  const name = String(m?.yes_sub_title || m?.title || '').split(':')[0].trim();
  if (!name || NOT_A_PLAYER.test(name) || nbaName(name).length <= 2 || /\d/.test(name)) return null;
  const fs = num(m?.floor_strike);
  if (fs == null) return null;
  if (isHalf(fs)) return { name, line: fs };
  if (Number.isInteger(fs) && m?.strike_type === 'greater') return { name, line: fs + 0.5 };
  if (Number.isInteger(fs) && m?.strike_type === 'greater_or_equal') return { name, line: fs - 0.5 };
  return null;
}

// ---- the curve ----------------------------------------------------------------

// Rungs [[line, bid, ask, ...]] sorted by line, with the mid kept
// non-increasing (pool-adjacent-violators: a higher line can never be the
// likelier one). Returns [{ line, p }].
export function cleanRungs(rungs) {
  const pts = (rungs || []).filter((r) => isNum(r[0]) && isNum(r[1]) && isNum(r[2])).map((r) => ({ line: r[0], p: (r[1] + r[2]) / 2, w: 1 }))
    .sort((a, b) => a.line - b.line);
  const blocks = [];
  for (const x of pts) {
    blocks.push({ ...x, n: 1, lines: [x.line] });
    while (blocks.length > 1 && blocks[blocks.length - 2].p < blocks[blocks.length - 1].p) {
      const b = blocks.pop(), a = blocks.pop();
      blocks.push({ p: (a.p * a.n + b.p * b.n) / (a.n + b.n), n: a.n + b.n, lines: [...a.lines, ...b.lines] });
    }
  }
  return blocks.flatMap((b) => b.lines.map((line) => ({ line, p: r4(b.p) })));
}
const zOf = (p) => invNorm(Math.min(1 - LADDER_RULES.pClip, Math.max(LADDER_RULES.pClip, p)));
// The normal curve through the rungs (weighted least squares on the probit
// scale; rungs near 50% weigh most). null with under two usable rungs or a
// curve that does not fall.
export function fitLadder(points) {
  const pts = (points || []).filter((x) => x.p > 0.015 && x.p < 0.985);
  if (pts.length < LADDER_RULES.minFit || new Set(pts.map((x) => x.line)).size < 2) return null;
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const x of pts) {
    const w = Math.max(0.05, x.p * (1 - x.p)), z = zOf(x.p);
    sw += w; sx += w * x.line; sy += w * z; sxx += w * x.line * x.line; sxy += w * x.line * z;
  }
  const d = sw * sxx - sx * sx;
  if (!(Math.abs(d) > 1e-12)) return null;
  const b = (sw * sxy - sx * sy) / d, a = (sy - b * sx) / sw;
  if (!(b < 0)) return null;
  return { landing: r2(Math.max(0, -a / b)), sd: r4(-1 / b) };
}
// The Over chance at `line`: the rung itself, the rungs either side
// (interpolated on the probit scale), or the fitted curve within one rung gap
// of the ends. null further out or with nothing to read.
export function ladderChance(ladder, line) {
  const pts = cleanRungs(ladder?.rungs);
  if (!pts.length || !isNum(line)) return null;
  const exact = pts.find((x) => Math.abs(x.line - line) < 1e-9);
  if (exact) return { p: exact.p, source: 'rung' };
  for (let i = 0; i + 1 < pts.length; i++) {
    const lo = pts[i], hi = pts[i + 1];
    if (line > lo.line && line < hi.line) {
      const t = (line - lo.line) / (hi.line - lo.line);
      return { p: r4(normCdf(zOf(lo.p) + t * (zOf(hi.p) - zOf(lo.p)))), source: 'between' };
    }
  }
  const fit = ladder.fit || fitLadder(pts);
  if (!fit) return null;
  const gap = pts.length > 1 ? (pts[pts.length - 1].line - pts[0].line) / (pts.length - 1) : 0;
  if (line < pts[0].line - gap || line > pts[pts.length - 1].line + gap) return null;
  return { p: r4(1 - normCdf((line - fit.landing) / fit.sd)), source: 'curve' };
}
// What one side at a rung costs after the venue fee (null off a rung).
export function rungCost(ladder, line, side = 'over') {
  const r = (ladder?.rungs || []).find((x) => Math.abs(x[0] - line) < 1e-9);
  if (!r) return null;
  const ask = side === 'under' ? 1 - r[1] : r[2], fee = venueFee(ladder.venue, ask);
  return { ask: r4(ask), fee: r4(fee), cost: r4(ask + fee), american: americanOf(ask + fee) };
}

// ---- the read -----------------------------------------------------------------

// Collect rungs into ladders: { [game_id]: Map(venue|key|stat → ladder) }.
function addRung(acc, g, venue, name, stat, rung) {
  const key = nbaName(name);
  if (!key) return;
  const gm = acc.get(g.game_id) || acc.set(g.game_id, { game: g, ladders: new Map() }).get(g.game_id);
  const k = venue + '|' + key + '|' + stat;
  const l = gm.ladders.get(k) || gm.ladders.set(k, { venue, name: name.trim(), key, stat, rungs: [] }).get(k);
  const at = l.rungs.findIndex((r) => Math.abs(r[0] - rung[0]) < 1e-9);
  if (at < 0) l.rungs.push(rung);
  else if (rung[2] - rung[1] < l.rungs[at][2] - l.rungs[at][1]) l.rungs[at] = rung; // the tighter contract
}

async function readKalshiLadders(ctx) {
  const { sport, games, leagues, fetchJson, acc, out, opts } = ctx;
  const st = out.venues.kalshi = { state: 'unavailable', series: 0, events: 0, matched: 0, rungs: 0, wide: 0, requests: 0 };
  for (const { ticker, stat, league } of ladderSeries(sport, leagues)) {
    if (ctx.late()) break;
    let cursor = '', pages = 0, ok = false;
    try {
      do {
        st.requests++;
        const data = await fetchJson(`${KALSHI_BASE}/events?series_ticker=${ticker}&status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        ok = true;
        for (const evt of Array.isArray(data?.events) ? data.events : []) {
          st.events++;
          // The game from the ticker (soccer: the title's two clubs; the
          // market labels are players, so they are left out of the match).
          const probe = sport === 'soccer' ? { ...evt, title: String(evt?.title || '').replace(/:.*$/, '').trim(), markets: [] } : evt;
          const g = matchKalshiEvent(probe, games, sport, { ...opts, league });
          if (!g) continue;
          st.matched++;
          for (const m of Array.isArray(evt.markets) ? evt.markets : []) {
            if (/closed|settled|finalized|determined/i.test(String(m?.status || ''))) continue;
            const who = parseLadderRung(m);
            if (!who || who.line < 0 || who.line > 2000) continue;
            const q = tightQuote(dollars(m, 'yes_bid'), dollars(m, 'yes_ask'));
            if (!q) { st.wide++; continue; }
            addRung(acc, g, 'kalshi', who.name, stat, [who.line, r4(q.bid), r4(q.ask), r2(num(m?.volume_fp ?? m?.volume)) ?? null, r2(num(m?.open_interest_fp ?? m?.open_interest)) ?? null]);
            st.rungs++;
          }
        }
        cursor = data?.cursor || '';
        pages++;
      } while (cursor && pages < LADDER_RULES.kalshiPages && !ctx.late());
    } catch (err) { st.error = errKind(err); }
    if (ok) { st.series++; st.state = 'ok'; }
  }
}
// "Franz Wagner: Points O/U 26.5" with outcomes ["Yes", "No"] (Yes = over).
const jsonList = (v) => { if (Array.isArray(v)) return v; try { const x = JSON.parse(String(v || '[]')); return Array.isArray(x) ? x : []; } catch { return []; } };
export function gammaRung(m) {
  const stat = GAMMA_STATS[String(m?.sportsMarketType || '').toLowerCase()];
  if (!stat || m?.closed === true || m?.acceptingOrders === false || m?.active === false) return null;
  const outs = jsonList(m?.outcomes).map(String);
  if (outs.length !== 2 || !/^yes$/i.test(outs[0]) || !/^no$/i.test(outs[1])) return null;
  const x = /^(.+?):\s*.*?o\/u\s*(\d+(?:\.\d+)?)/i.exec(String(m?.question || ''));
  const line = num(m?.line) ?? (x ? Number(x[2]) : null);
  const name = x ? x[1].trim() : null;
  if (!name || !isHalf(line) || NOT_A_PLAYER.test(name)) return null;
  return { name, stat, line, bid: num(m?.bestBid), ask: num(m?.bestAsk), volume: num(m?.volumeNum) };
}
async function readGammaLadders(ctx) {
  const { sport, games, fetchJson, acc, out, now } = ctx;
  if (sport !== 'nba') return;
  const st = out.venues.polymarket_intl = { state: 'unavailable', series: 0, events: 0, matched: 0, rungs: 0, wide: 0, requests: 1 };
  try {
    const data = await fetchJson(`${GAMMA_BASE}?series_id=${GAMMA_NBA}&active=true&closed=false&limit=${LADDER_RULES.gammaLimit}&end_date_min=${encodeURIComponent(new Date(now - 6 * 3600000).toISOString())}&order=endDate&ascending=true`);
    st.series++; st.state = 'ok';
    for (const ev of Array.isArray(data) ? data : []) {
      st.events++;
      const teams = Array.isArray(ev?.teams) && ev.teams.length === 2 ? ev.teams
        : String(ev?.title || '').replace(/:.*$/, '').split(/\s+(?:vs\.?|v\.?|at|@)\s+/i).map((name) => ({ name: name.trim() })).filter((t) => t.name);
      const g = matchVenueEvent(teams.length === 2 ? teams : null, ev?.startTime || ev?.gameStartTime || ev?.endDate, games, sport, {});
      if (!g) continue;
      st.matched++;
      for (const m of Array.isArray(ev.markets) ? ev.markets : []) {
        const r = gammaRung(m);
        if (!r) continue;
        const q = tightQuote(r.bid, r.ask);
        if (!q) { st.wide++; continue; }
        addRung(acc, g, 'polymarket_intl', r.name, r.stat, [r.line, r4(q.bid), r4(q.ask), r2(r.volume), null]);
        st.rungs++;
      }
    }
  } catch (err) { st.error = errKind(err); }
}

// Read every ladder for the stored games starting within VENUE_RULES.hoursAhead.
// Never throws. `fetchJson(url)` returns parsed JSON or throws; `teams` is
// soccer's club registry (the players record's `teams`).
export async function readVenueProps({ sport, games, teams = null, now = Date.now(), fetchJson, env = process.env }) {
  const out = { version: VENUE_PROPS_VERSION, sport, fetched_utc: new Date(now).toISOString(), state: 'unavailable', venues: {}, games: {} };
  if (!venuePropsOn(env)) return { ...out, state: 'off' };
  const ahead = (games || []).filter((g) => g && g.status === 'scheduled' && Date.parse(g.start_utc) > now - 3 * 3600000 && Date.parse(g.start_utc) < now + VENUE_RULES.hoursAhead * 3600000);
  if (!ahead.length) return { ...out, state: 'no_games' };
  const leagues = sport === 'soccer' ? [...new Set(ahead.map((g) => g.league).filter(Boolean))] : null;
  const acc = new Map(), started = Date.now();
  const ctx = { sport, games: ahead, leagues, fetchJson, acc, out, now, opts: { teams }, late: () => Date.now() - started > LADDER_RULES.budgetMs };
  let timer;
  const late = await Promise.race([
    Promise.all([readKalshiLadders(ctx), readGammaLadders(ctx)].map((p) => p.catch(() => {}))).then(() => false),
    new Promise((r) => { timer = setTimeout(() => r(true), LADDER_RULES.budgetMs + 2000); }),
  ]);
  clearTimeout(timer);
  if (late) out.timed_out = true;
  let count = 0;
  for (const [gameId, { game, ladders }] of [...acc]) {
    const list = [];
    for (const l of ladders.values()) {
      if (count >= LADDER_RULES.maxPlayers) break;
      l.rungs.sort((a, b) => a[0] - b[0]);
      const fit = fitLadder(cleanRungs(l.rungs));
      list.push({ ...l, ...(fit ? { fit } : {}) });
      count++;
    }
    if (list.length) out.games[gameId] = { home: game.home_team, away: game.away_team, start_utc: game.start_utc, ...(game.league ? { league: game.league } : {}), ladders: list };
  }
  out.state = Object.values(out.venues).some((s) => s.state === 'ok') ? 'ok' : 'unavailable';
  return JSON.parse(JSON.stringify(out)); // a snapshot: a late reader cannot change it after the return
}

// Counts for a public log line (no player, line or price).
export function venuePropsLine(rec) {
  if (!rec || rec.state === 'off') return 'prediction-market props off';
  if (rec.state === 'no_games') return 'prediction-market props: no game ahead';
  const parts = Object.entries(rec.venues || {}).map(([k, s]) => `${k}=${s.state}${s.error ? `(${s.error})` : ''} events=${s.events} matched=${s.matched} rungs=${s.rungs} wide=${s.wide}`);
  const ladders = Object.values(rec.games || {}).reduce((a, g) => a + g.ladders.length, 0);
  const fitted = Object.values(rec.games || {}).reduce((a, g) => a + g.ladders.filter((l) => l.fit).length, 0);
  return `prediction-market props: ${parts.join(' ')}; ${ladders} ladders (${fitted} with a curve)${rec.timed_out ? ' (time limit reached)' : ''}`;
}

// ---- reading the record -------------------------------------------------------

// One ladder for reading: rungs with their chance and cost after the fee,
// the curve's landing spot and spread, and the chance at `line` when given.
export function ladderView(l, { line = null } = {}) {
  const rungs = (l.rungs || []).map((r) => {
    const over = rungCost(l, r[0], 'over'), under = rungCost(l, r[0], 'under');
    return { line: r[0], chance: r4((r[1] + r[2]) / 2), over_cost: over?.cost ?? null, under_cost: under?.cost ?? null, over_american: over?.american ?? null, under_american: under?.american ?? null,
      ...(isNum(r[3]) ? { volume: r[3] } : {}), ...(isNum(r[4]) ? { open_interest: r[4] } : {}) };
  });
  const at = isNum(line) ? ladderChance(l, line) : null;
  return { venue: l.venue, venue_name: VENUES[l.venue]?.name || l.venue, tradable: VENUES[l.venue]?.tradable ?? false, name: l.name, stat: l.stat,
    landing: l.fit?.landing ?? null, sd: l.fit?.sd ?? null, rungs,
    ...(at ? { at_line: { line, over_chance: at.p, source: at.source, ...(at.source === 'rung' ? { over_cost: rungCost(l, line, 'over')?.cost ?? null, under_cost: rungCost(l, line, 'under')?.cost ?? null } : {}) } } : {}),
    ...(VENUES[l.venue]?.note ? { note: VENUES[l.venue].note } : {}) };
}
// The ladders for one game (and one player name / stat when given).
export function laddersFor(rec, { gameId = null, name = null, stat = null } = {}) {
  const key = name ? nbaName(name) : null, out = [];
  for (const [g, row] of Object.entries(rec?.games || {})) {
    if (gameId && g !== gameId) continue;
    for (const l of row.ladders || []) if ((!key || l.key === key) && (!stat || l.stat === stat)) out.push({ game_id: g, ...l });
  }
  return out;
}
// Grid rows for the line history (`xb`): each ladder at the player's
// PrizePicks line in this scan, with its chance there and, only on a rung
// equal to the line, its American prices after the fee. `lineOf(gameId,
// key, stat)` returns { game_id, player_id, line } or null.
export function ladderGridRows(rec, lineOf) {
  const rows = [];
  if (!rec || rec.state !== 'ok') return rows;
  for (const [gameId, g] of Object.entries(rec.games || {})) {
    for (const l of g.ladders || []) {
      const w = lineOf(gameId, l.key, l.stat);
      if (!w || !isNum(w.line)) continue;
      const at = ladderChance(l, w.line);
      if (!at || !(at.p > 0 && at.p < 1)) continue;
      const over = at.source === 'rung' ? rungCost(l, w.line, 'over') : null, under = at.source === 'rung' ? rungCost(l, w.line, 'under') : null;
      rows.push({ game_id: w.game_id || gameId, player_id: w.player_id, ...(w.date ? { date: w.date } : {}), stat: l.stat, book: l.venue, line: w.line, p: at.p, over: over?.american ?? null, under: under?.american ?? null });
    }
  }
  return rows;
}

// ---- combo check (Pick Builder) -------------------------------------------------

// What a combo of these legs should cost at one venue from its own single
// prices: each leg's ladder chance at its line (Under = 1 - Over), multiplied,
// then scaled by the books' same-game link (`linkRatio` = the books' linked
// chance all hit / their unrelated one). `typed` = the combo price typed from
// the app (dollars per $1 payout). Pure.
export function comboCheck({ venue, legs, linkRatio = 1, typed = null }) {
  const chances = legs.map((x) => (isNum(x?.over) ? (x.side === 'under' ? 1 - x.over : x.over) : null));
  const known = chances.length > 0 && chances.every((p) => isNum(p) && p > 0 && p < 1);
  const indep = known ? chances.reduce((a, p) => a * p, 1) : null;
  const fair = isNum(indep) ? Math.min(0.99, indep * (isNum(linkRatio) && linkRatio > 0 ? linkRatio : 1)) : null;
  const fee = isNum(typed) ? venueFee(venue === 'polymarket' ? 'polymarket_us' : venue, typed) : null;
  return { venue, legs_priced: chances.filter(isNum).length, legs: legs.length, leg_chances: chances.map(r4), own_chance_all: r4(fair), own_fair_cents: isNum(fair) ? r2(fair * 100) : null,
    ...(isNum(typed) ? { typed_cents: r2(typed * 100), cost_after_fee_cents: r2((typed + fee) * 100), markup: isNum(fair) && fair > 0 ? r4((typed + fee) / fair - 1) : null } : {}),
    note: 'own_fair_cents: the venue’s own single prices multiplied (linked like the books for same-game legs). A combo priced above it costs more than buying the legs’ chances one by one.' };
}
