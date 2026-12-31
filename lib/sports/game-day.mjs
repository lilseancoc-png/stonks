// lib/sports/game-day.mjs — one game's full pre-game report for the MCP's
// sports_game_day (Owner ask, 2026-12-07: "make sure when the MCP is called
// it's very comprehensive. Telling who is out, money lines, odds, player lines,
// variables like rain, snow and etc, depending on the sport, it has sound
// reasoning for everything. I want to begin posting some of these MCP results
// to my cousin since he likes to bet.").
//
// Pure: the tool reads the records and live feeds and passes them in. Every
// claim carries the number behind it: the books' moneyline and no-vig chance,
// the team model's chance and whether that market passed its held-out check,
// who is out from the latest report, the measured weather table, rest, form,
// line moves, and each player's safe over with its hit counts, the model's
// chance, the posted line and the opponent's defense. A "lean" is given only
// where the model and the books part by 3+ points on a market the model passed
// its check on; otherwise the report says there is no edge. `text` is the same
// report in plain lines, ready to paste. No AI. Research only; nothing here is
// a price or a promise.
import { safeOverSentence, statShort, statLabel } from './safe-overs.mjs';
import { tieWords } from './ties.mjs';
import { weatherRead } from './weather.mjs';
import { weatherTag } from './weather-splits.mjs';
import { americanOf } from './prop-sources.mjs';
import { bookChances, leanReady } from './team-model.mjs';

export const GAME_DAY_VERSION = 'game-day-1';
export const LEAN_GAP = 0.03;
const OUT_RE = /^(out|doubtful|suspended|inactive|injured reserve|ir)$/i;
const UNSURE_RE = /questionable|game.time decision|day.to.day/i;
const P = (x) => (x == null ? '?' : x >= 0.995 ? '99%+' : x <= 0.005 ? 'under 1%' : Math.round(x * 1000) / 10 + '%');
const am = (x) => (x == null ? null : x > 0 ? '+' + x : String(x));
const num = (x) => typeof x === 'number' && Number.isFinite(x);
const U = (t) => String(t || '').toUpperCase();
const ord = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

// Start time in US Eastern: "Mon 8:15 PM ET".
export function etTime(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return null;
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET';
}

// Who is out and who is in doubt, per team, from the ESPN report (and the
// NFL's official report when given; it wins for a player it lists).
export function availabilityOf(teams, reports = [], official = null) {
  const out = {};
  for (const team of teams) {
    const t = { out: [], questionable: [] };
    const seen = new Set();
    for (const r of (official?.[team] || [])) {
      const s = String(r.game_status || '');
      const row = { name: r.name, status: s, ...(r.position ? { position: r.position } : {}), ...(r.injury ? { detail: String(r.injury).slice(0, 80) } : {}), source: 'NFL official report' };
      if (OUT_RE.test(s)) t.out.push(row); else if (UNSURE_RE.test(s)) t.questionable.push(row); else continue;
      seen.add(String(r.name).toLowerCase());
    }
    for (const r of reports.filter((x) => x.code === team)) {
      if (seen.has(String(r.name).toLowerCase())) continue;
      const row = { name: r.name, status: r.status, ...(r.position ? { position: r.position } : {}), ...(r.detail ? { detail: String(r.detail).slice(0, 100) } : {}) };
      if (OUT_RE.test(r.status)) t.out.push(row); else if (UNSURE_RE.test(r.status)) t.questionable.push(row);
    }
    out[team] = t;
  }
  return out;
}

// The odds block: the books' prices beside the team model, per market, and the
// one lean (or none). `fc`: the team model forecast; `ladder`: its priced
// bets; `check`: market -> held-out status; `prices`: { home_ml, away_ml,
// draw_ml } as posted (with the books' margin) when known.
export function oddsBlock({ sport, game, fc, ladder = [], check = {}, prices = null, source = null, books = null }) {
  const H = game.home_team, A = game.away_team;
  const lad = (market, team, line = null, side = null) => ladder.find((p) => p.market === market && (team == null || p.team === team) && (line == null || p.line === line) && (side == null || p.side === side)) || null;
  // Without a fitted team forecast the posted lines still show: the books'
  // chances from the stored prices (Shin) and the line from the schedule.
  const L = game?.lines || null;
  const B = fc?.book || bookChances(game) || null;
  const M = fc?.market || (L && (num(L.home_margin) || num(L.total)) ? { ...(num(L.home_margin) ? { home_margin: L.home_margin } : {}), ...(num(L.total) ? { total: L.total } : {}) } : null);
  const out = { source: source || (B ? B.source : 'none'), ...(books ? { books } : {}) };
  // Moneyline.
  const homeWin = fc?.win?.home ?? null, awayWin = fc?.win?.away ?? null, draw = fc?.win?.draw ?? fc?.win?.tie ?? null;
  const bookHome = B?.home_win ?? null, bookAway = B?.away_win ?? (bookHome != null && B?.draw == null ? 1 - bookHome : null);
  out.moneyline = {
    [H]: { american: am(prices?.home_ml ?? null), books_no_vig: bookHome, books_fair: am(americanOf(bookHome)), model: homeWin },
    [A]: { american: am(prices?.away_ml ?? null), books_no_vig: bookAway, books_fair: am(americanOf(bookAway)), model: awayWin },
    ...(sport === 'soccer' ? { draw: { american: am(prices?.draw_ml ?? null), books_no_vig: B?.draw ?? null, model: draw } } : {}),
    check: check.moneyline || null,
  };
  // Spread (the books' line) and total.
  if (M && num(M.home_margin)) {
    const fav = M.home_margin >= 0 ? H : A, line = -Math.abs(M.home_margin);
    const homeLine = -M.home_margin;
    const p = lad('spread', H, homeLine);
    out.spread = { line: U(fav) + ' ' + (M.home_margin === 0 ? 'pick' : line), home_line: homeLine, books_home_cover: B?.home_cover ?? null, model_home_cover: p ? p.chance : null, check: check.spread || null, ...(M.run_line != null ? { run_line: M.run_line } : {}) };
  }
  if (M && num(M.total)) {
    const p = lad('total', null, M.total, 'over');
    out.total = { line: M.total, books_over: B?.over ?? null, model_over: p ? p.chance : null, check: check.total || null };
  }
  out.model_expected = fc?.expected ? { [H]: fc.expected.home_points, [A]: fc.expected.away_points, total: fc.expected.total, home_margin: fc.expected.home_margin } : null;
  // The lean: the biggest model-minus-books gap on a validated market where
  // the model holds a view of its own. A model that starts from the books'
  // spread (or total) and keeps it (expected within 1 point of the line, 1.5
  // for a total) differs from the books only by the width of its curve, which
  // is not a forecast; such a gap is shown but never called a lean.
  const E = fc?.expected || null;
  const ownView = {
    moneyline: !M || !E || !num(M.home_margin) || Math.abs(E.home_margin - M.home_margin) >= 1,
    spread: !M || !E || !num(M.home_margin) || Math.abs(E.home_margin - M.home_margin) >= 1,
    total: !M || !E || !num(M.total) || Math.abs(E.total - M.total) >= 1.5,
  };
  const cands = [];
  const add = (label, model, book, market) => { if (num(model) && num(book)) cands.push({ label, model, book, gap: model - book, market, validated: check[market] === 'validated', own: ownView[market] !== false }); };
  add(U(H) + ' to win', homeWin, bookHome, 'moneyline'); add(U(A) + ' to win', awayWin, bookAway, 'moneyline');
  if (out.spread?.model_home_cover != null && out.spread.books_home_cover != null) {
    add(U(H) + ' ' + fmtLine(out.spread.home_line), out.spread.model_home_cover, out.spread.books_home_cover, 'spread');
    add(U(A) + ' ' + fmtLine(-out.spread.home_line), 1 - out.spread.model_home_cover, 1 - out.spread.books_home_cover, 'spread');
  }
  if (out.total?.model_over != null && out.total.books_over != null) {
    add('Over ' + out.total.line, out.total.model_over, out.total.books_over, 'total'); add('Under ' + out.total.line, 1 - out.total.model_over, 1 - out.total.books_over, 'total');
  }
  cands.sort((a, b) => b.gap - a.gap);
  const best = cands.find((c) => c.validated && c.own && c.gap >= LEAN_GAP) || null;
  out.lean = best ? { bet: best.label, model: round4(best.model), books: round4(best.book), gap_pts: Math.round(best.gap * 1000) / 10,
    why: `The team model gives ${P(best.model)} against the books' ${P(best.book)} (no-vig), and this market passed its held-out check. The books are usually the better forecaster, so size it small.` } : null;
  const biggest = cands[0] || null;
  out.read = [];
  if (bookHome != null) {
    const favT = bookHome >= 0.5 ? H : A, favP = Math.max(bookHome, bookAway ?? 1 - bookHome);
    const mlFav = favT === H ? prices?.home_ml : prices?.away_ml;
    out.read.push(`${U(favT)} favored: books ${P(favP)} to win${mlFav != null ? ` (${am(mlFav)})` : ''}${modelPart(favT === H ? homeWin : awayWin)}.`);
  } else if (homeWin != null) {
    out.read.push(`No sportsbook moneyline yet; the team model alone gives ${U(H)} ${P(homeWin)} and ${U(A)} ${P(awayWin)}.`);
    if (E && num(E.home_margin) && num(E.total)) out.read.push(`Model expects ${U(E.home_margin >= 0 ? H : A)} by ${Math.abs(round1(E.home_margin))}, about ${round1(E.total)} total${sport === 'nba' ? ' points' : ''} (from team ratings; compare with your book's spread and total).`);
  }
  if (out.spread) out.read.push(`Spread ${out.spread.line}: ${out.spread.books_home_cover != null ? `books ${P(out.spread.books_home_cover)} for ${U(H)} to cover` : 'no book price stored'}${modelPart(out.spread.model_home_cover)}.`);
  if (out.total) out.read.push(`Total ${out.total.line}: ${out.total.books_over != null ? `books ${P(out.total.books_over)} over` : 'no book price stored'}${modelPart(out.total.model_over)}${out.model_expected?.total != null ? ` (model expects ${round1(out.model_expected.total)})` : ''}.`);
  if (out.lean) out.read.push(`Lean: ${out.lean.bet} (${out.lean.gap_pts} points over the books).`);
  else if (biggest && biggest.gap >= LEAN_GAP && !biggest.own) out.read.push(`No lean: the model starts from the books' ${biggest.market === 'total' ? 'total' : 'spread'} here, so its ${Math.round(biggest.gap * 1000) / 10}-point gap on ${biggest.label} comes from the width of its curve, not a different read of the game.`);
  else if (biggest && biggest.gap >= LEAN_GAP) out.read.push(`No lean: the biggest gap (${biggest.label}, ${Math.round(biggest.gap * 1000) / 10} points) is on a market the model has not passed its check on${check[biggest.market] ? ' (' + String(check[biggest.market]).replace('_', ' ') + ')' : ''}.`);
  else if (cands.length) out.read.push('No lean: the model and the books agree within 3 points on every market, so there is no edge on the game lines.');
  else if (bookHome != null && homeWin == null) out.read.push('No lean: the team model has no forecast for this game, so these are the books\' prices only, not a pick.');
  out.read.push('Breakeven: a -110 bet needs 52.4% to win; -150 needs 60%, +150 needs 40%.');
  return out;
}
const modelPart = (x) => (num(x) ? `, model ${P(x)}` : '');
const round4 = (x) => Math.round(x * 10000) / 10000;
const round1 = (x) => Math.round(x * 10) / 10;
const fmtLine = (x) => (x > 0 ? '+' + x : x === 0 ? 'pick' : String(x));

// Team form, rest and ranks in one line per team.
export function teamsBlock(sport, game, teams = {}) {
  const out = {};
  for (const t of [game.away_team, game.home_team]) {
    const x = teams[t];
    if (!x) continue;
    const R = x.results || {}, rt = x.rating || {};
    const last10 = Array.isArray(R.last10) ? R.last10 : [];
    const w = last10.filter((m) => m > 0).length, l = last10.filter((m) => m < 0).length;
    out[t] = {
      record: R.record || null, last10: last10.length ? `${w}-${l}${last10.length - w - l ? '-' + (last10.length - w - l) : ''}` : null,
      avg_margin: R.avg_margin ?? null, ats: R.ats || null, over_under: R.over_under || null,
      net_rank: rt.net_rank ?? null, offense_rank: rt.offense_rank ?? null, defense_rank: rt.defense_rank ?? null, teams: rt.teams ?? null,
      rest_days: x.rest_days ?? null, ...(x.pace ? { pace: x.pace.possessions } : {}),
    };
  }
  const read = [];
  for (const [t, x] of Object.entries(out)) {
    const ranks = x.net_rank ? ` Ranks ${ord(x.net_rank)} of ${x.teams} by net rating (offense ${ord(x.offense_rank)}, defense ${ord(x.defense_rank)}).` : '';
    const lines = x.ats ? ` ${x.ats} against the spread, overs ${x.over_under}.` : '';
    // No finished game yet (opening day): no record, last 10 or margin to show.
    const form = [x.record, x.last10 && `${x.last10} in the last ${(teams[t]?.results?.last10 || []).length}`,
      x.avg_margin != null && `average margin ${x.avg_margin >= 0 ? '+' : ''}${x.avg_margin}`].filter(Boolean);
    read.push(`${U(t)} ${form.length ? form.join(', ') : 'has no finished games yet'}.${ranks}${lines}`);
  }
  const ra = out[game.away_team]?.rest_days, rh = out[game.home_team]?.rest_days;
  if (num(ra) && num(rh)) {
    if (sport === 'nba' || sport === 'mlb') {
      const b2b = [[game.away_team, ra], [game.home_team, rh]].filter(([, d]) => d === 1).map(([t]) => U(t));
      read.push(b2b.length ? `Back-to-back: ${b2b.join(' and ')} played yesterday.` : `Rest: ${U(game.away_team)} ${ra} days, ${U(game.home_team)} ${rh} days.`);
    } else read.push(`Rest: ${U(game.away_team)} ${ra} days since their last game, ${U(game.home_team)} ${rh}${Math.abs(ra - rh) >= 3 ? ' (a real rest gap)' : ''}.`);
  }
  return { teams: out, read };
}

// Opening vs latest game line from the line history (spread, total, win chance).
export function moveBlock(game, points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const first = points[0], last = points[points.length - 1];
  const out = { since_utc: first.time_utc, latest_utc: last.time_utc };
  const read = [];
  if (num(first.home_margin) && num(last.home_margin) && first.home_margin !== last.home_margin) {
    out.home_margin = { open: first.home_margin, now: last.home_margin };
    const mv = last.home_margin - first.home_margin;
    read.push(`Spread moved ${Math.abs(round1(mv))} toward ${U(mv > 0 ? game.home_team : game.away_team)} (${U(game.home_team)} ${fmtLine(-first.home_margin)} -> ${fmtLine(-last.home_margin)}): money or news on that side.`);
  }
  if (num(first.total) && num(last.total) && first.total !== last.total) {
    out.total = { open: first.total, now: last.total };
    read.push(`Total moved ${first.total} -> ${last.total}.`);
  }
  if (num(first.home_win) && num(last.home_win) && Math.abs(first.home_win - last.home_win) >= 0.02) out.home_win = { open: first.home_win, now: last.home_win };
  if (!read.length) read.push('Game lines have held steady since they were first seen.');
  return { ...out, read };
}

const GROUP_NAME = { G: 'guards', F: 'forwards', C: 'centers', QB: 'quarterbacks', RB: 'running backs', WR: 'wide receivers', TE: 'tight ends', D: 'defenders', M: 'midfielders' };

// One player's over with the reasons behind it.
export function overWhy(sport, p, l, window) {
  const why = [];
  const [h, g] = (l.cleared['last' + window] || '0/0').split('/');
  why.push(`Cleared ${l.line} in ${h} of his last ${g} (lowest ${round1(l.floor)}, typical ${round1(l.typical)}); ${l.cleared.last50 ? l.cleared.last50.replace('/', ' of his last ') : ''}.`);
  if (l.model_chance != null) why.push(`Model ${P(l.model_chance)} to go over (forecast ${num(l.model_mean) ? round1(l.model_mean) : l.model_mean}, ${l.model_quality}${l.model_trailing ? '; this stat has not beaten a coin flip at real lines, so lean on the counts' : ''}).`);
  if (l.prizepicks_line != null) why.push(`PrizePicks posts ${l.prizepicks_line}${l.cleared_prizepicks_line ? ` (he cleared that ${l.cleared_prizepicks_line.replace('/', ' of ')}${l.prizepicks_line_ties ? `, ${tieWords(l.prizepicks_line_ties)} left out` : ''})` : ''}${l.prizepicks_goblin != null ? `; Goblin ${l.prizepicks_goblin}` : ''}.`);
  if (l.opp_allows) {
    const o = l.opp_allows, soft = o.rank_most <= Math.ceil(o.teams / 3), hard = o.rank_most > Math.floor(2 * o.teams / 3);
    why.push(`${U(p.opponent)} allows ${o.per_game} ${statLabel(sport, l.stat).toLowerCase()} a game${o.to ? ' to ' + (GROUP_NAME[o.to] || o.to + 's') : ''} (${ord(o.rank_most)}-most of ${o.teams}${o.league != null ? `; league average ${o.league}` : ''})${soft ? ': a soft matchup.' : hard ? ': a tough matchup.' : '.'}`);
  }
  if (p.teammates_out_minutes) why.push(`Teammates out free up about ${p.teammates_out_minutes} minutes a game.`);
  if (p.availability_risk) why.push(`Risk: listed ${p.status} (${p.availability_risk}).`);
  return why;
}

// A tracked weather view in the card's shape (numbers kept short).
function trackedWeather(v) {
  const f = v.forecast || {}, tag = weatherTag(v);
  return { where: 'outdoors', tracked: true, level: f.level || null, rain_chance: f.rain_chance ?? null, precip_in: f.precip_in ?? null, snow_in: f.snow_in ?? null, wind_mph: f.wind_mph ?? null, gust_mph: f.gust_mph ?? null, temp_f: f.temp_f ?? null,
    agreement: f.agreement || null, sources: (v.sources || []).map((x) => `${x.label} ${x.rain_chance}%`), alerts: (v.alerts || []).map((a) => a.event), ...(tag ? { tag } : {}),
    ...(v.weather_total ? { weather_total: v.weather_total.adjusted_total } : {}), ...(v.observed ? { observed: v.observed } : {}), read_at: v.read_at || null, read: v.read || [] };
}

// The whole card for one game.
export function gameDayCard({ sport, game, view = null, prices = null, oddsSource = null, books = null, reports = [], official = null, lineups = null, context = null, weather = null, weatherResearch = null,
  overs = null, lineMoves = null, oversPerGame = 5, window = 10 }) {
  const TB = view?.team_bets || {};
  // A validated market whose held-out Brier does not beat the market's own
  // chances reads `trails_market` and gives no lean (2026-12-13 audit).
  const check = TB.check?.markets ? Object.fromEntries(Object.entries(TB.check.markets).map(([k, v]) => [k, v.status === 'validated' && !leanReady(v) ? 'trails_market' : v.status])) : {};
  const odds = oddsBlock({ sport, game, fc: TB.forecast || null, ladder: TB.ladder || [], check, prices, source: oddsSource, books });
  odds.model_status = TB.status || 'none';
  const kalshi = TB.kalshi?.winner ? { winner: TB.kalshi.winner, as_of: TB.kalshi.as_of || null } : null;
  if (kalshi) {
    const k = Object.entries(kalshi.winner).filter(([, v]) => v?.kalshi != null).map(([t, v]) => `${t === 'draw' ? 'draw' : U(t)} ${Math.round(v.kalshi * 100)}¢`);
    if (k.length) odds.read.splice(1, 0, `Kalshi winner market: ${k.join(', ')} (a $1 contract's price is its chance).`);
  }
  // Kalshi and Polymarket US moneylines after their fees (venue-games.mjs, 2026-12-10).
  const venueMl = Object.values(TB.venues?.venues || {}).filter((v) => v.tradable && v.main?.moneyline).map((v) => {
    const ml = v.main.moneyline, side = (k, t) => (ml[k] ? `${t} ${Math.round(ml[k].cost * 100)}¢` : null);
    return `${v.name} ${[side('away', U(game.away_team)), side('home', U(game.home_team)), side('draw', 'draw')].filter(Boolean).join(', ')}`;
  });
  if (venueMl.length) odds.read.splice(kalshi ? 2 : 1, 0, `Prediction markets, cost of a $1 payout after fees: ${venueMl.join('; ')}.`);
  const teams = teamsBlock(sport, game, TB.teams || {});
  const avail = availabilityOf([game.away_team, game.home_team], reports, official);
  // The hourly scan's tracked read (lib/sports/weather-splits.mjs, on the game
  // view since 2026-12-11) wins: several sources, alerts, each team's record
  // in that weather; else the one-off kickoff forecast / posted ballpark weather.
  const tw = view?.weather && (view.weather.state === 'ok' || view.weather.state === 'graded') ? view.weather : null;
  const wx = tw ? trackedWeather(tw) : weatherRead(sport, game, sport === 'mlb' ? context?.weather || game.weather || null : weather, weatherResearch);
  const moves = moveBlock(game, lineMoves);
  // Fantasy score is a PrizePicks-only market: a player's take is his best
  // line a sportsbook also posts, unless PrizePicks has his fantasy line up.
  const bettable = (l) => !/fantasy/.test(l.stat) || l.prizepicks_line != null;
  const pickOf = (p) => (p.lines || []).find(bettable) || p.best;
  const players = (overs?.players || []).map((p) => ({ p, b: pickOf(p) })).sort((x, y) => (y.b.score ?? 0) - (x.b.score ?? 0) || x.p.player_id.localeCompare(y.p.player_id)).slice(0, oversPerGame).map(({ p, b }) => ({
    player: p.name, player_id: p.player_id, team: p.team, position: p.position || null, status: p.status,
    take: `over ${b.line} ${b.stat_label.toLowerCase()}`, say: safeOverSentence(p, b, { window }), why: overWhy(sport, p, b, window),
    line: { stat: b.stat, line: b.line, cleared: b.cleared, typical: b.typical, model_chance: b.model_chance, ...(b.prizepicks_line != null ? { prizepicks_line: b.prizepicks_line } : {}) },
    also: p.lines.filter((l) => l !== b).slice(0, 3).map((l) => `over ${l.line} ${/fantasy/.test(l.stat) ? 'fantasy score' : statShort(sport, l.stat)} (${l.cleared['last' + window]}${l.model_chance != null ? ', model ' + P(l.model_chance) : ''})`),
  }));
  const availRead = [];
  for (const t of [game.away_team, game.home_team]) {
    const a = avail[t];
    if (a.out.length) availRead.push(`${U(t)} out: ${a.out.map((r) => r.name + (r.status && !/^out$/i.test(r.status) ? ' (' + r.status.toLowerCase() + ')' : '')).join(', ')}.`);
    if (a.questionable.length) availRead.push(`${U(t)} questionable: ${a.questionable.map((r) => r.name).join(', ')}.`);
  }
  if (!availRead.length) availRead.push(sport === 'soccer' ? 'No free soccer injury report: only the posted lineup (about an hour before kickoff) says who plays.' : 'Nobody on either team is listed out or questionable on the latest report.');
  const extra = {};
  if (sport === 'nba' && lineups) {
    for (const t of [game.away_team, game.home_team]) {
      const L = lineups[t];
      extra[t] = L ? { confirmed: true, starters: L.players.filter((x) => x.role === 'starter').map((x) => x.name), inactive: L.players.filter((x) => x.role === 'inactive').map((x) => x.name) } : { confirmed: false };
    }
    const conf = Object.entries(extra).filter(([, v]) => v.confirmed);
    availRead.push(conf.length ? conf.map(([t, v]) => `${U(t)} starters: ${v.starters.join(', ')}.`).join(' ') : 'Starting lineups not posted yet (usually 30 minutes before tip).');
  }
  if (sport === 'mlb') {
    const pr = context?.probables || game.probables || null;
    if (pr) availRead.push(`Probable starters: ${U(game.away_team)} ${pr.away?.name || 'TBD'}, ${U(game.home_team)} ${pr.home?.name || 'TBD'}.`);
  }
  const card = {
    game_id: game.game_id, matchup: U(game.away_team) + ' @ ' + U(game.home_team), start_et: etTime(game.start_utc), start_utc: game.start_utc,
    ...(game.venue ? { venue: game.venue } : {}), ...(game.roof ? { roof: game.roof } : {}), ...(game.league ? { league: game.league } : {}),
    odds, ...(kalshi ? { kalshi } : {}), line_moves: moves,
    availability: avail, ...(Object.keys(extra).length ? { lineups: extra } : {}),
    weather: wx, teams: teams.teams,
    player_overs: players,
    reasons: { odds: odds.read, availability: availRead, teams: teams.read, weather: wx.read, line_moves: moves?.read || ['No line history stored for this game yet.'] },
  };
  // Sentences live once, under reasons (the MCP shortens repeated text).
  const noRead = (o) => { if (o && typeof o === 'object' && 'read' in o) { const { read, ...rest } = o; return rest; } return o; };
  card.odds = noRead(card.odds); card.weather = noRead(card.weather); card.line_moves = noRead(card.line_moves);
  card.text = cardText(sport, card);
  return card;
}

// The card as plain lines for pasting.
export function cardText(sport, c) {
  const L = [];
  L.push(`${c.matchup} | ${c.start_et}${c.venue ? ' | ' + c.venue : ''}`);
  L.push(...c.reasons.odds.filter((x) => !/^Breakeven/.test(x)));
  L.push(...c.reasons.availability);
  L.push(...c.reasons.teams);
  if (c.reasons.weather?.length && sport !== 'nba') {
    // Tracked weather worth a look: the forecast, alerts, the measured rain /
    // snow history, the weather-adjusted total and each team's record in it.
    if (c.weather?.tracked) L.push(...(c.weather.tag ? c.reasons.weather.filter((x, i) => i === 0 || /^(Weather Service alert|Rain:|Snow:|Weather-adjusted total|[A-Z0-9]{2,5} in )/.test(x)) : c.reasons.weather.slice(0, 1)));
    else L.push(...c.reasons.weather.slice(0, c.weather?.where === 'outdoors' && sport === 'nfl' ? 2 : 1));
  }
  if (c.reasons.line_moves?.length && c.line_moves && !/held steady|No line history/.test(c.reasons.line_moves[0])) L.push(...c.reasons.line_moves);
  if (c.player_overs.length) {
    L.push('Player overs (lowest line each player cleared in his recent games):');
    for (const p of c.player_overs) {
      const risk = p.why.find((x) => /^Risk:/.test(x));
      L.push(`- ${p.player} (${U(p.team)}) ${p.take}. ${p.why.filter((x) => !/^Risk:/.test(x)).slice(0, 3).join(' ')}${p.also.length ? ' Also: ' + p.also.slice(0, 2).join('; ') + '.' : ''}${risk ? ' ' + risk : ''}`);
    }
  }
  return L.join('\n');
}

export const SHARE_FOOTER = 'Research from stored stats and posted odds, not a guarantee. Lines move and players get scratched: check your book before you bet, and only bet what you can afford to lose.';
