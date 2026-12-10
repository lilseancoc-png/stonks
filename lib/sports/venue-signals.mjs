// Market signals from the prediction markets (2026-12-10, build 4 of the
// Kalshi / Polymarket plan): how much money is in each venue's game lines,
// how their prices moved before the game, and whether "the money moved"
// called the result.
//
// The hourly props scan already reads every venue's game lines
// (venue-games.mjs). After each read it keeps one small dated point per game
// and venue (traded volume, open interest, the main moneyline, spread and
// total chances, Kalshi's volume per kind of bet), only when something
// changed, in `<sport>/venue-signals.json`. From those points:
//
//   money     a venue's chance on one side moved 5 points or more since the
//             first read (or in the last 3 hours) with 1,000+ contracts
//             (Kalshi) or dollars (Polymarket International) traded in that
//             market meanwhile. Spreads and totals compare the same line.
//   thin      the same move on less volume than that.
//   price     the same move on a venue that reports no volume (Polymarket US).
//   line      the main spread or total itself moved.
//
// After the game the scan grades each open-to-start move ("did the side the
// money moved toward win?") against the venue's own chance at the start: a
// side that wins more often than its closing price says beats the close.
// Only after 30+ graded money moves is there a verdict, and it is context:
// nothing here reaches a pick, a grade, the books' median or a model.
// No AI, no new request. Switch: Owner Settings site switch
// `SPORTS_PM_SIGNALS` (0 = off; the prior record is kept).
import { wilsonRange } from './payout.mjs';
import { VENUES } from './venue-games.mjs';
import { localDate } from './time.mjs';

export const VENUE_SIGNALS_VERSION = 'venue-signals-1';
export const venueSignalsOn = (env = process.env) => String(env?.SPORTS_PM_SIGNALS ?? '').trim() !== '0';
export const SIGNAL_RULES = Object.freeze({
  minMove: 0.05,          // 5 points of chance (the plan's starting bar; graded by size below)
  minVolume: 1000,        // contracts (Kalshi) or dollars (Polymarket International) traded in the window
  recentHours: 3,
  maxPoints: 96,          // per game and venue
  keepHoursAfter: 72,     // a series is kept this long after its start, graded or not
  keepDays: 180, maxEntries: 20000,
  verdictMin: 30,
  sizes: Object.freeze([[0.05, 0.08], [0.08, 0.12], [0.12, 1]]),
});
const MARKETS = Object.freeze(['moneyline', 'spread', 'total']);
export const VENUE_SIGNALS_RULES_TEXT = `Money moved: a venue's chance on one side moved ${SIGNAL_RULES.minMove * 100}+ points (since the first read, or in the last ${SIGNAL_RULES.recentHours} hours) with ${SIGNAL_RULES.minVolume.toLocaleString('en-US')}+ contracts (Kalshi) or dollars (Polymarket International) traded in that market meanwhile; thin = the same move on less; price = Polymarket US, which reports no volume; line = the main spread or total moved. Graded after the game against the venue's own chance at the start, a verdict from ${SIGNAL_RULES.verdictMin} graded money moves. Context only, never a pick.`;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const r4 = (v) => (isNum(v) ? Math.round(v * 10000) / 10000 : null);
const r2 = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
const two = (a, b) => (isNum(a) && isNum(b) && a + b > 0 ? a / (a + b) : isNum(a) ? a : null);

// One venue's game row (venue-games.mjs record) as a dated point:
// [iso, volume, open interest, home win, home spread line, home cover,
//  total line, over, volume moneyline, volume spread, volume total].
export function pointOf(iso, v) {
  const m = v?.main || {};
  const ml = m.moneyline;
  let home = null;
  if (ml?.home && ml?.away) {
    const sum = ml.home.p + ml.away.p + (ml.draw ? ml.draw.p : 0);
    if (sum > 0.85 && sum < 1.2) home = ml.home.p / sum;
  }
  const sp = m.spread ? [m.spread.home_line, two(m.spread.home?.p, m.spread.away?.p)] : [null, null];
  const tot = m.total ? [m.total.line, two(m.total.over?.p, m.total.under?.p)] : [null, null];
  const vb = v?.volume_by || {};
  return [iso, r2(v?.volume ?? null), r2(v?.open_interest ?? null), r4(home), sp[0], r4(sp[1]), tot[0], r4(tot[1]),
    r2(vb.moneyline ?? null), r2(vb.spread ?? null), r2(vb.total ?? null)];
}
const samePoint = (a, b) => a && b && a.slice(1).every((x, i) => x === b[i + 1]);

// The prior record with the newest venue read added. Pure.
export function updateSignals(prior, rec, now = Date.now()) {
  const out = { version: VENUE_SIGNALS_VERSION, sport: rec?.sport || prior?.sport || null, updated_utc: new Date(now).toISOString(),
    series: { ...(prior?.series || {}) }, entries: Array.isArray(prior?.entries) ? prior.entries.slice() : [], summary: prior?.summary || null };
  const iso = rec?.fetched_utc || new Date(now).toISOString();
  if (rec && rec.state === 'ok') {
    for (const [gameId, g] of Object.entries(rec.games || {})) {
      if (Date.parse(g.start_utc) <= Date.parse(iso)) continue; // before the game only
      for (const [venue, v] of Object.entries(g.venues || {})) {
        const key = `${gameId}|${venue}`;
        const s = out.series[key] ? { ...out.series[key], pts: out.series[key].pts.slice() } : { game_id: gameId, venue, home: g.home, away: g.away, start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}), pts: [] };
        s.start_utc = g.start_utc;
        const p = pointOf(iso, v);
        if (!samePoint(s.pts[s.pts.length - 1], p)) s.pts.push(p);
        if (s.pts.length > SIGNAL_RULES.maxPoints) s.pts = [s.pts[0], ...s.pts.slice(-(SIGNAL_RULES.maxPoints - 1))]; // the first read stays: it anchors the open move
        out.series[key] = s;
      }
    }
  }
  for (const [k, s] of Object.entries(out.series)) if (now - Date.parse(s.start_utc) > SIGNAL_RULES.keepHoursAfter * 3600000) delete out.series[k];
  return out;
}

const VOL_AT = { moneyline: 8, spread: 9, total: 10 };
const sideOf = (market, up, soccer) => (market === 'total' ? (up ? 'over' : 'under') : up ? 'home' : market === 'moneyline' && soccer ? 'away_or_draw' : 'away');
// One window's moves: from point `a` to point `b`.
function windowMoves(a, b, venue, window, soccer) {
  const out = [];
  const pick = { moneyline: [3, null], spread: [5, 4], total: [7, 6] };
  for (const market of MARKETS) {
    const [at, lineAt] = pick[market];
    if (lineAt != null && isNum(a[lineAt]) && isNum(b[lineAt]) && a[lineAt] !== b[lineAt]) {
      out.push({ venue, window, market, flag: 'line', from_line: a[lineAt], to_line: b[lineAt], since_utc: a[0], at_utc: b[0] });
      continue;
    }
    if (!isNum(a[at]) || !isNum(b[at])) continue;
    const d = b[at] - a[at];
    if (Math.abs(d) < SIGNAL_RULES.minMove - 1e-9) continue;
    const up = d > 0;
    const side = sideOf(market, up, soccer);
    const vi = VOL_AT[market];
    const scope = isNum(a[vi]) && isNum(b[vi]) ? 'market' : isNum(a[1]) && isNum(b[1]) ? 'game' : null;
    const added = scope === 'market' ? b[vi] - a[vi] : scope === 'game' ? b[1] - a[1] : null;
    const flag = added == null ? 'price' : added >= SIGNAL_RULES.minVolume ? 'money' : 'thin';
    out.push({ venue, window, market, side, ...(lineAt != null ? { line: b[lineAt] } : {}), from: r4(up ? a[at] : 1 - a[at]), to: r4(up ? b[at] : 1 - b[at]), move: r4(Math.abs(d)),
      ...(added != null ? { volume_added: r2(added), volume_scope: scope } : {}), flag, since_utc: a[0], at_utc: b[0] });
  }
  return out;
}
// Every move of one series as of `at` (ms): since the first read and over the
// last 3 hours. Pure.
export function movesOf(s, { at = Infinity, sport = null } = {}) {
  const pts = (s?.pts || []).filter((p) => Date.parse(p[0]) <= at);
  if (pts.length < 2) return [];
  const last = pts[pts.length - 1], soccer = sport === 'soccer' || !!s.league;
  const out = windowMoves(pts[0], last, s.venue, 'open', soccer);
  const cut = Date.parse(last[0]) - SIGNAL_RULES.recentHours * 3600000;
  let ref = null;
  for (const p of pts) if (Date.parse(p[0]) <= cut) ref = p;
  if (ref && ref !== pts[0]) out.push(...windowMoves(ref, last, s.venue, 'recent', soccer));
  return out;
}
const FLAG_ORDER = { money: 0, line: 1, thin: 2, price: 3 };
const order = (a, b) => (FLAG_ORDER[a.flag] - FLAG_ORDER[b.flag]) || ((b.move || 0) - (a.move || 0));

// One game's signals for the pages and the MCP. Pure.
export function gameSignals(rec, gameId, { now = Date.now(), sport = null } = {}) {
  if (!rec?.series) return null;
  const venues = {}, moves = [];
  let home = null, away = null;
  for (const s of Object.values(rec.series)) {
    if (String(s.game_id) !== String(gameId)) continue;
    home = s.home; away = s.away;
    const last = s.pts[s.pts.length - 1];
    if (!last) continue;
    const dayAgo = s.pts.filter((p) => Date.parse(p[0]) <= Date.parse(last[0]) - 24 * 3600000).pop();
    venues[s.venue] = { name: VENUES[s.venue]?.name || s.venue, volume: last[1], open_interest: last[2],
      ...(dayAgo && isNum(dayAgo[1]) && isNum(last[1]) ? { volume_24h: r2(last[1] - dayAgo[1]) } : {}),
      first_utc: s.pts[0][0], last_utc: last[0], reads: s.pts.length,
      path: s.pts.map((p) => ({ t: p[0], home_win: p[3], home_line: p[4], home_cover: p[5], total: p[6], over: p[7], volume: p[1] })) };
    moves.push(...movesOf(s, { at: now, sport }));
  }
  if (!Object.keys(venues).length) return null;
  moves.sort(order);
  return { as_of: rec.updated_utc || null, home, away, venues, moves, money_moved: moves.filter((m) => m.flag === 'money'),
    rules: VENUE_SIGNALS_RULES_TEXT };
}
// The slate's biggest signals (scheduled games only). Pure.
export function slateSignals(rec, { now = Date.now(), sport = null, limit = 20 } = {}) {
  if (!rec?.series) return [];
  const out = [];
  for (const s of Object.values(rec.series)) {
    if (Date.parse(s.start_utc) <= now - 3 * 3600000) continue;
    for (const m of movesOf(s, { at: now, sport })) if (m.flag === 'money' || m.flag === 'line') out.push({ game_id: s.game_id, home: s.home, away: s.away, start_utc: s.start_utc, ...m });
  }
  return out.sort(order).slice(0, limit);
}

// One ET game day's signals (the MCP's sports_line_moves): every series whose
// game starts that day, its moves as of the start (or now, if earlier), money
// and line moves first, plus each game's volume. Pure.
export function daySignals(rec, { date, gameId = null, now = Date.now(), sport = null, limit = 30 } = {}) {
  if (!rec?.series) return null;
  const games = new Map(), moves = [];
  for (const s of Object.values(rec.series)) {
    if (gameId ? String(s.game_id) !== String(gameId) : localDate(Date.parse(s.start_utc), 'America/New_York') !== date) continue;
    const at = Math.min(now, Date.parse(s.start_utc));
    const last = s.pts.filter((p) => Date.parse(p[0]) <= at).pop();
    if (!last) continue;
    const g = games.get(s.game_id) || { game_id: s.game_id, home: s.home, away: s.away, start_utc: s.start_utc, venues: {} };
    g.venues[s.venue] = { volume: last[1], open_interest: last[2], home_win: last[3], reads: s.pts.length };
    games.set(s.game_id, g);
    for (const m of movesOf(s, { at, sport })) if (m.flag !== 'price' || gameId) moves.push({ game_id: s.game_id, home: s.home, away: s.away, ...m });
  }
  if (!games.size) return null;
  moves.sort(order);
  return { as_of: rec.updated_utc || null, games: [...games.values()], moves: moves.slice(0, limit), money_moved: moves.filter((m) => m.flag === 'money').length };
}

// ---- grading -----------------------------------------------------------------

const isFinal = (g) => g && g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score);
// win / loss / push for one move's side.
// A soccer match that went to extra time settles on 90 minutes: a draw for the
// result and the spread, its total unreadable (null, not graded), as bets.mjs.
export function resultOf(m, g) {
  const extra = g.extra_time === true;
  if (extra && m.market === 'total') return null;
  const margin = extra ? 0 : g.home_score - g.away_score, total = g.home_score + g.away_score;
  if (m.market === 'moneyline') {
    if (m.side === 'home') return margin > 0 ? 'win' : 'loss';
    if (m.side === 'away_or_draw') return margin > 0 ? 'loss' : 'win';
    return margin < 0 ? 'win' : margin === 0 ? 'push' : 'loss';
  }
  if (m.market === 'spread') {
    const home = margin + m.line;
    if (home === 0) return 'push';
    return (home > 0) === (m.side === 'home') ? 'win' : 'loss';
  }
  if (total === m.line) return 'push';
  return (total > m.line) === (m.side === 'over') ? 'win' : 'loss';
}
function groupStats(list) {
  const dec = list.filter((e) => e.result !== 'push');
  const wins = dec.filter((e) => e.result === 'win').length, n = dec.length;
  const y = (e) => (e.result === 'win' ? 1 : 0);
  const mean = (f) => (n ? dec.reduce((a, e) => a + f(e), 0) / n : null);
  const close = mean((e) => e.to), range = wilsonRange(wins, n);
  const verdict = n < SIGNAL_RULES.verdictMin ? 'not_enough' : range.low > close ? 'beats_close' : range.high < close ? 'trails_close' : 'matches_close';
  return { n, wins, losses: n - wins, pushes: list.length - n, win_rate: n ? r4(wins / n) : null, range, avg_open: r4(mean((e) => e.from)), avg_close: r4(close),
    brier_open: r4(mean((e) => (e.from - y(e)) ** 2)), brier_close: r4(mean((e) => (e.to - y(e)) ** 2)), verdict };
}
export function signalsSummary(entries) {
  const by = (f) => { const m = {}; for (const e of entries) (m[f(e)] ||= []).push(e); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, groupStats(v)])); };
  const money = entries.filter((e) => e.flag === 'money');
  const size = (e) => { const b = SIGNAL_RULES.sizes.find(([lo, hi]) => e.move >= lo - 1e-9 && e.move < hi); return b ? `${Math.round(b[0] * 100)}-${b[1] >= 1 ? '' : Math.round(b[1] * 100)}`.replace(/-$/, '+') : 'other'; };
  return { graded: entries.length, money: groupStats(money), by_flag: by((e) => e.flag), money_by_market: Object.fromEntries(Object.entries(by((e) => e.flag + '|' + e.market)).filter(([k]) => k.startsWith('money|')).map(([k, v]) => [k.slice(6), v])),
    money_by_size: Object.fromEntries(Object.entries(by((e) => (e.flag === 'money' ? size(e) : '_'))).filter(([k]) => k !== '_')), money_by_venue: Object.fromEntries(Object.entries(by((e) => e.flag + '|' + e.venue)).filter(([k]) => k.startsWith('money|')).map(([k, v]) => [k.slice(6), v])),
    note: 'Each open-to-start move graded on its side: beats_close = the side won more often than the venue’s own chance at the start says (95% range above it), from 30 graded moves. Brier open vs close: whether the move made the price better. Context only.' };
}
// Grade every series whose game is final and not graded yet (its open move
// frozen at the last read before the start). `games`: stored game rows. Pure.
export function gradeSignals(rec, games, { now = Date.now(), sport = null } = {}) {
  const byId = new Map((games || []).map((g) => [String(g.game_id), g]));
  const done = new Set(rec.entries.map((e) => `${e.game_id}|${e.venue}`));
  let added = 0;
  for (const [key, s] of Object.entries(rec.series)) {
    if (done.has(key)) continue;
    const g = byId.get(String(s.game_id));
    if (!isFinal(g)) continue;
    const date = (g.local_date || s.start_utc.slice(0, 10));
    for (const m of movesOf(s, { at: Date.parse(s.start_utc), sport }).filter((x) => x.window === 'open' && x.flag !== 'line')) {
      const result = resultOf(m, g);
      if (!result) continue;
      rec.entries.push({ game_id: s.game_id, date, venue: s.venue, market: m.market, side: m.side, ...(m.line != null ? { line: m.line } : {}), flag: m.flag, from: m.from, to: m.to, move: m.move,
        ...(m.volume_added != null ? { volume_added: m.volume_added } : {}), result });
      added++;
    }
    rec.entries.push({ game_id: s.game_id, date, venue: s.venue, flag: 'graded' }); // marks the series done, moves or not
    done.add(key);
  }
  const cutoff = new Date(now - SIGNAL_RULES.keepDays * 86400000).toISOString().slice(0, 10);
  rec.entries = rec.entries.filter((e) => e.date >= cutoff).slice(-SIGNAL_RULES.maxEntries);
  rec.summary = signalsSummary(rec.entries.filter((e) => e.flag !== 'graded'));
  return added;
}

// Counts for a public log line (no team, line or price).
export function venueSignalsLine(rec, graded = 0) {
  if (!rec) return 'prediction-market signals off';
  const series = Object.keys(rec.series || {}).length;
  const money = Object.values(rec.series || {}).reduce((a, s) => a + movesOf(s).filter((m) => m.flag === 'money').length, 0);
  return `prediction-market signals: ${series} game series, ${money} money moves open, ${graded} moves graded now, ${rec.summary?.money?.n ?? 0} money moves graded in all`;
}
