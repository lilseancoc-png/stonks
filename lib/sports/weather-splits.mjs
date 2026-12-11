// lib/sports/weather-splits.mjs — how teams and players did in past weather
// games, and one game's tracked weather as a view (Owner ask, 2026-12-11:
// "evaluate how weather affects the games ... check previous games where
// weather was a factor and see how teams performed in them, as well as
// players").
//
// Each past game gets weather tags:
//   * NFL: the kickoff weather nflverse's play-by-play records for every
//     outdoor game since 2010 (lib/sports/weather-nfl-games.mjs: rain, snow,
//     wind of 15 mph or more, 32°F or colder; an outdoor game up to the last
//     week read and not listed was dry, calm and above freezing), then for
//     newer games what the weather tracker saw fall (<sport>/weather.json);
//   * MLB: the ballpark weather the MLB schedule posts for each game (rain,
//     wind blowing out or in at 10+ mph, under 50°F, 85°F or hotter; a closed
//     roof is indoors);
//   * soccer: only what the tracker saw fall.
// A team's split is its record, points for and against, total and result
// against the closing total and spread in each kind of game, beside its
// normal outdoor games; a player's is his average per stat in each kind of
// game beside his normal outdoor games. Small samples say so. Read only from
// stored records: no request, no AI. Context only, never a forecast input.
import LABELS from './weather-nfl-games.mjs';
import RESEARCH from './weather-nfl-totals.mjs';
import { statValue } from './schema.mjs';
import { unpackRows } from './rows.mjs';
import { bucketOf, precipLines } from './weather.mjs';

export const SPLIT_RULES = Object.freeze({ nflWindy: 15, nflCold: 32, mlbWind: 10, mlbCold: 50, mlbHot: 85, trackWindy: 15, trackCold: 32, fewGames: 5, playersPerTeam: 8 });
export const CONDITIONS = Object.freeze({
  nfl: ['rain', 'snow', 'wind', 'cold'],
  mlb: ['rain', 'wind_out', 'wind_in', 'cold', 'hot'],
  soccer: ['rain', 'wind', 'cold'],
});
export const CONDITION_LABELS = Object.freeze({
  normal: 'Normal outdoor games', indoors: 'Indoors', rain: 'Rain', snow: 'Snow', wind: 'Wind 15+ mph', cold: '32°F or colder',
  wind_out: 'Wind blowing out 10+ mph', wind_in: 'Wind blowing in 10+ mph', hot: '85°F or hotter',
});
const NORMAL_NOTE = Object.freeze({
  nfl: 'Normal = outdoors, no rain or snow at kickoff, wind under 15 mph and above 32°F (2026 files carry no wind or temperature, so 2026 normal games are dry only).',
  mlb: 'Normal = outdoors with no rain, wind under 10 mph in or out, 50 to 84°F.',
  soccer: 'Normal = a tracked game with no rain, wind under 15 mph and above 32°F (tracked since 2026-12-11 only).',
});

const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const HOUR = 3600e3;

// What the tracker saw fall, by game id (graded rows and games still kept).
export function weatherIndex(rec) {
  const idx = new Map();
  for (const r of Array.isArray(rec?.graded) ? rec.graded : []) if (r?.observed) idx.set(r.game_id, { ...r.observed, temp_f: r.observed.temp_f ?? r.last?.temp ?? null });
  for (const e of Object.values(rec?.games || {})) if (e?.observed && !idx.has(e.game_id)) idx.set(e.game_id, e.observed);
  return idx;
}

const nflSeasonWeek = (game) => {
  const m = /^(\d{4})_(\d{2})_/.exec(String(game?.game_id || ''));
  const season = Number.isInteger(game?.season) ? game.season : m ? Number(m[1]) : null;
  const week = Number.isInteger(game?.week) ? game.week : m ? Number(m[2]) : null;
  return { season, week };
};

// One past game's weather: { where: 'outdoors' | 'indoors' | 'unknown', tags,
// normal, rain_known, wind_mph, temp_f, src }.
export function gameConditions(sport, game, idx = new Map(), labels = LABELS) {
  const id = String(game?.game_id || '');
  const out = (where, extra = {}) => ({ where, tags: [], normal: false, rain_known: false, wind_mph: null, temp_f: null, src: null, ...extra });
  const tracked = idx.get(id);
  const fromTracked = (windy, cold) => {
    const tags = [];
    if (tracked.wet) tags.push(tracked.snow ? 'snow' : 'rain');
    else if (tracked.snow) tags.push('snow');
    if (num(tracked.wind_mph) != null && tracked.wind_mph >= windy) tags.push('wind');
    if (num(tracked.temp_f) != null && tracked.temp_f <= cold) tags.push('cold');
    return out('outdoors', { tags, normal: !tags.length, rain_known: true, wind_mph: num(tracked.wind_mph), temp_f: num(tracked.temp_f), src: 'tracked' });
  };
  if (sport === 'nfl') {
    const roof = String(game?.roof || '').toLowerCase();
    const lab = labels?.games?.[id];
    if (roof && !/^(outdoors|open)$/.test(roof) && !lab) return out('indoors');
    if (lab) {
      const [k, wind, temp] = lab;
      const tags = [];
      if (k === 'r') tags.push('rain'); else if (k === 's') tags.push('snow');
      if (num(wind) != null && wind >= SPLIT_RULES.nflWindy) tags.push('wind');
      if (num(temp) != null && temp <= SPLIT_RULES.nflCold) tags.push('cold');
      const rainKnown = k === 'r' || k === 's' || k === 'd';
      return out('outdoors', { tags, normal: rainKnown && !tags.length, rain_known: rainKnown, wind_mph: num(wind), temp_f: num(temp), src: 'kickoff' });
    }
    if (tracked) return fromTracked(SPLIT_RULES.trackWindy, SPLIT_RULES.trackCold);
    if (!roof) return out('unknown');
    const { season, week } = nflSeasonWeek(game);
    const last = labels?.covered?.[season];
    if (Number.isInteger(week) && Number.isInteger(last) && week <= last) return out('outdoors', { normal: true, rain_known: true, src: 'kickoff' });
    return out('outdoors', { src: null });
  }
  if (sport === 'mlb') {
    const w = game?.weather;
    if (tracked && !w) return fromTracked(SPLIT_RULES.trackWindy, SPLIT_RULES.trackCold);
    if (!w || typeof w !== 'object') return out('unknown');
    if (w.dome || /dome|roof closed/i.test(String(w.condition || ''))) return out('indoors');
    const tags = [], mph = num(w.wind_mph), t = num(w.temp_f);
    if (/rain|drizzle|shower|storm/i.test(String(w.condition || ''))) tags.push('rain');
    if (w.wind === 'out' && mph != null && mph >= SPLIT_RULES.mlbWind) tags.push('wind_out');
    if (w.wind === 'in' && mph != null && mph >= SPLIT_RULES.mlbWind) tags.push('wind_in');
    if (t != null && t < SPLIT_RULES.mlbCold) tags.push('cold');
    if (t != null && t >= SPLIT_RULES.mlbHot) tags.push('hot');
    return out('outdoors', { tags, normal: !tags.length, rain_known: true, wind_mph: mph, temp_f: t, src: 'posted' });
  }
  if (sport === 'soccer') {
    if (tracked) return fromTracked(SPLIT_RULES.trackWindy, SPLIT_RULES.trackCold);
    return out('unknown');
  }
  return out('indoors');
}

// ---- team splits --------------------------------------------------------------------------

function blank() { return { games: 0, w: 0, l: 0, t: 0, pf: 0, pa: 0, vs: [], ats: [0, 0, 0], ou: [0, 0, 0] }; }
function addGame(b, team, g) {
  const home = g.home_team === team, pf = home ? g.home_score : g.away_score, pa = home ? g.away_score : g.home_score;
  b.games++; b.pf += pf; b.pa += pa;
  if (pf > pa) b.w++; else if (pf < pa) b.l++; else b.t++;
  const L = g.lines || {}, total = num(L.total), hm = num(L.home_margin);
  if (total != null) { const d = pf + pa - total; b.vs.push(d); b.ou[d > 0 ? 0 : d < 0 ? 1 : 2]++; }
  if (hm != null) { const exp = home ? hm : -hm, d = pf - pa - exp; b.ats[d > 0 ? 0 : d < 0 ? 1 : 2]++; }
}
function finish(b) {
  if (!b.games) return null;
  const n = b.games, vs = b.vs.length ? b.vs.reduce((a, x) => a + x, 0) / b.vs.length : null;
  return {
    games: n, record: `${b.w}-${b.l}${b.t ? '-' + b.t : ''}`, win_pct: Math.round(1000 * (b.w + b.t / 2) / n) / 10,
    points_for: r1(b.pf / n), points_against: r1(b.pa / n), total: r1((b.pf + b.pa) / n),
    ...(b.vs.length ? { vs_closing_total: r1(vs), over_under: `${b.ou[0]}-${b.ou[1]}${b.ou[2] ? '-' + b.ou[2] : ''}`, lined: b.vs.length } : {}),
    ...(b.ats[0] + b.ats[1] + b.ats[2] ? { ats: `${b.ats[0]}-${b.ats[1]}${b.ats[2] ? '-' + b.ats[2] : ''}` } : {}),
    ...(n < SPLIT_RULES.fewGames ? { few: true } : {}),
  };
}
const finalGame = (g) => g && g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score);

// One team's record in each kind of weather game, beside its normal ones.
const seasonSpan = ([a, b]) => (a === b ? String(a) : `${a}-${b}`);

export function teamSplits({ sport, games, team, idx = new Map(), labels = LABELS }) {
  const by = { normal: blank(), indoors: blank() };
  for (const c of CONDITIONS[sport] || []) by[c] = blank();
  let seasons = [Infinity, -Infinity], counted = 0;
  for (const g of games || []) {
    if (!finalGame(g) || (g.home_team !== team && g.away_team !== team)) continue;
    const c = gameConditions(sport, g, idx, labels);
    if (c.where === 'unknown' || (c.where === 'outdoors' && !c.normal && !c.tags.length)) continue;
    counted++;
    const y = Number(g.season); if (Number.isInteger(y)) seasons = [Math.min(seasons[0], y), Math.max(seasons[1], y)];
    if (c.where === 'indoors') { addGame(by.indoors, team, g); continue; }
    if (c.normal) addGame(by.normal, team, g);
    for (const t of c.tags) if (by[t]) addGame(by[t], team, g);
  }
  const splits = {};
  for (const [k, b] of Object.entries(by)) { const f = finish(b); if (f) splits[k] = { label: CONDITION_LABELS[k], ...f }; }
  return { team, games: counted, seasons: counted ? seasonSpan(seasons) : null, splits, note: NORMAL_NOTE[sport] || null };
}

// Every stored game in each kind of weather (both teams): average total,
// against the closing total, home win rate. MLB and soccer measure only from
// what is stored; NFL also carries the 2010-2026 table.
export function leagueSplits({ sport, games, idx = new Map(), labels = LABELS }) {
  const by = {};
  const add = (k, g) => {
    const b = by[k] || (by[k] = { games: 0, total: 0, home_w: 0, vs: [] });
    b.games++; b.total += g.home_score + g.away_score; if (g.home_score > g.away_score) b.home_w++;
    const t = num(g.lines?.total); if (t != null) b.vs.push(g.home_score + g.away_score - t);
  };
  for (const g of games || []) {
    if (!finalGame(g)) continue;
    const c = gameConditions(sport, g, idx, labels);
    if (c.where === 'unknown' || (c.where === 'outdoors' && !c.normal && !c.tags.length)) continue;
    if (c.where === 'indoors') { add('indoors', g); continue; }
    if (c.normal) add('normal', g);
    for (const t of c.tags) add(t, g);
  }
  const out = {};
  for (const [k, b] of Object.entries(by)) {
    const vs = b.vs.length ? b.vs.reduce((a, x) => a + x, 0) / b.vs.length : null;
    const sd = b.vs.length > 1 ? Math.sqrt(b.vs.reduce((a, x) => a + (x - vs) ** 2, 0) / (b.vs.length - 1)) : null;
    out[k] = { label: CONDITION_LABELS[k], games: b.games, avg_total: r1(b.total / b.games), home_win_pct: Math.round(1000 * b.home_w / b.games) / 10,
      ...(b.vs.length ? { vs_closing_total: r1(vs), se: sd ? r2(sd / Math.sqrt(b.vs.length)) : null, lined: b.vs.length } : {}), ...(b.games < SPLIT_RULES.fewGames ? { few: true } : {}) };
  }
  return out;
}

// ---- player splits --------------------------------------------------------------------------

const NFL_STATS = Object.freeze({ QB: ['passing_yards', 'completions', 'attempts', 'passing_tds', 'interceptions', 'rushing_yards'], RB: ['rushing_yards', 'carries', 'receptions', 'receiving_yards'], FB: ['rushing_yards', 'receptions'], WR: ['receiving_yards', 'receptions', 'targets'], TE: ['receiving_yards', 'receptions', 'targets'] });
const MLB_PITCH = new Set(['P', 'SP', 'RP']);
export function splitStats(sport, position) {
  if (sport === 'nfl') return NFL_STATS[String(position || '').toUpperCase()] || ['touchdowns', 'receiving_yards', 'rushing_yards'];
  if (sport === 'mlb') return MLB_PITCH.has(String(position || '').toUpperCase()) ? ['pitcher_strikeouts', 'pitching_outs', 'earned_runs', 'hits_allowed', 'walks_allowed'] : ['hits', 'total_bases', 'home_runs', 'runs', 'rbis', 'batter_strikeouts', 'walks'];
  if (sport === 'soccer') return ['shots', 'shots_on_target', 'goals', 'assists', 'fouls'];
  return [];
}

// One player's average per stat in each kind of game (played games only),
// with the gap to his normal outdoor games.
export function playerSplits({ sport, rows, gamesById = new Map(), idx = new Map(), stats = null, labels = LABELS }) {
  const played = (rows || []).filter((r) => r && r.played !== false);
  const position = played[0]?.position || null;
  const list = stats || splitStats(sport, position);
  const acc = {};
  const add = (k, r) => {
    const b = acc[k] || (acc[k] = { games: 0, sums: {}, ns: {} });
    b.games++;
    for (const st of list) { const v = statValue(r, st); if (typeof v === 'number' && Number.isFinite(v)) { b.sums[st] = (b.sums[st] || 0) + v; b.ns[st] = (b.ns[st] || 0) + 1; } }
  };
  let seasons = [Infinity, -Infinity];
  for (const r of played) {
    const g = gamesById.get(r.game_id) || { game_id: r.game_id, season: r.season, week: r.week };
    const c = gameConditions(sport, g, idx, labels);
    if (c.where === 'unknown' || (c.where === 'outdoors' && !c.normal && !c.tags.length)) continue;
    const y = Number(r.season); if (Number.isInteger(y)) seasons = [Math.min(seasons[0], y), Math.max(seasons[1], y)];
    if (c.where === 'indoors') { add('indoors', r); continue; }
    if (c.normal) add('normal', r);
    for (const t of c.tags) add(t, r);
  }
  const avg = (b, st) => (b?.ns[st] ? r1(b.sums[st] / b.ns[st]) : null);
  const splits = {};
  for (const [k, b] of Object.entries(acc)) {
    splits[k] = { label: CONDITION_LABELS[k], games: b.games, ...(b.games < SPLIT_RULES.fewGames ? { few: true } : {}), avg: Object.fromEntries(list.map((st) => [st, avg(b, st)])) };
    if (k !== 'normal' && k !== 'indoors' && acc.normal) {
      splits[k].vs_normal = Object.fromEntries(list.map((st) => { const a = avg(b, st), n = avg(acc.normal, st); return [st, a == null || n == null ? null : r1(a - n)]; }));
    }
  }
  return { position, stats: list, seasons: Number.isFinite(seasons[0]) ? seasonSpan(seasons) : null, splits, note: NORMAL_NOTE[sport] || null };
}

// Packed player-game rows for a set of players only (cheap before unpacking).
export function rowsForPlayers(rec, ids) {
  if (!rec || !Array.isArray(rec.rows) || !ids?.size) return [];
  if (!Array.isArray(rec.columns)) return unpackRows(rec).filter((r) => ids.has(r.player_id));
  const pid = rec.columns.indexOf('player_id');
  return unpackRows({ ...rec, rows: rec.rows.filter((a) => ids.has(a[pid])) });
}

const GAME_WORDS = Object.freeze({ rain: 'rain games', snow: 'snow games', wind: 'games with wind of 15+ mph', cold: 'games at 32°F or colder', wind_out: 'games with wind blowing out 10+ mph', wind_in: 'games with wind blowing in 10+ mph', hot: 'games at 85°F or hotter' });
// One sentence per team and condition the forecast points at: its record,
// points and result against the closing total in those games, beside its
// normal outdoor games.
export function teamSplitLines(teams, focus) {
  const out = [];
  for (const T of teams || []) {
    const code = String(T.team || '').toUpperCase(), n = T.splits?.normal;
    for (const k of focus || []) {
      const s = T.splits?.[k];
      if (!s) { if (T.games) out.push(`${code}: no stored ${GAME_WORDS[k] || k} (${T.seasons}).`); continue; }
      const vs = Number.isFinite(s.vs_closing_total) ? `, ${s.vs_closing_total === 0 ? 'right on' : Math.abs(s.vs_closing_total) + (s.vs_closing_total < 0 ? ' under' : ' over')} the closing total on average (over-under ${s.over_under})` : '';
      out.push(`${code} in ${GAME_WORDS[k] || k} (${T.seasons}): ${s.record}, ${s.points_for} points for and ${s.points_against} against${vs}${n ? `; in normal outdoor games ${n.record}, ${n.points_for} for and ${n.points_against} against` : ''}${s.few ? ' (too few games to read much into)' : ''}.`);
    }
  }
  return out;
}

// ---- one game's tracked weather ----------------------------------------------------------------

const NWS_LINK = (lat, lon) => `https://forecast.weather.gov/MapClick.php?lat=${lat}&lon=${lon}`;
const WINDY_LINK = (lat, lon) => `https://www.windy.com/${lat}/${lon}`;
const pct = (x) => (Number.isFinite(x) ? Math.round(x) + '%' : '?');

// Closing total moved by the measured rain shift times the rain chance
// (NFL, rain only; a labeled history read, never a pick).
export function weatherTotal(total, rainChance, research = RESEARCH) {
  const t = num(total), c = num(rainChance), shift = num(research?.rain_shift);
  if (t == null || c == null || shift == null || c < 30) return null;
  const move = r1(shift * c / 100);
  return { closing_total: t, rain_chance: c, shift_if_rain: shift, adjusted_total: r1(t + move), move,
    note: `History read, not a pick: the closing total moved by ${shift} points (rain games against dry games since ${research.from}, both against the closing total, shrunk toward zero; the same rule beat leaving rain out when each season was scored on earlier ones only) times the ${c}% rain chance. The books already lower rain totals about ${r1((research.precip?.closing_total_avg?.dry ?? 0) - (research.precip?.closing_total_avg?.rain ?? 0))} points; this is on top of that.` };
}

// Plain sentences for a tracked game.
export function weatherLines(sport, v, research = RESEARCH) {
  const out = [];
  const f = v.forecast;
  if (f) {
    const src = (v.sources || []).map((s) => `${s.label} ${pct(s.rain_chance)}`).join(', ');
    out.push(`Game window (an hour before the start to three after): ${pct(f.rain_chance)} chance of rain${src ? ` (${src})` : ''}` +
      (f.snow_in >= 0.1 ? `, about ${f.snow_in} in of snow` : f.precip_in >= 0.02 ? `, about ${f.precip_in} in` : '') +
      `; wind ${f.wind_mph ?? '?'} mph${f.gust_mph >= (f.wind_mph ?? 0) + 8 ? `, gusts ${f.gust_mph}` : ''}; ${f.temp_f ?? '?'}°F${f.feels_f != null && f.temp_f != null && Math.abs(f.feels_f - f.temp_f) >= 5 ? ` (feels ${f.feels_f}°F)` : ''}` +
      (f.agreement === 'split' ? '. The sources disagree; read again closer to the start.' : f.agreement === 'agree' ? '. The sources agree.' : '.'));
  }
  for (const a of v.alerts || []) out.push(`Weather Service alert: ${a.event}${a.ends ? ` until ${String(a.ends).slice(0, 16).replace('T', ' ')} UTC` : ''}.`);
  if (sport === 'nfl' && f && research?.precip) {
    out.push(...precipLines(research, { snow: !!f.flags?.snow, wet: !!f.flags?.wet, chance: f.rain_chance }));
    const wind = bucketOf(research.wind, f.wind_mph), temp = bucketOf(research.temp, f.temp_f);
    for (const b of [wind, temp]) {
      if (!b || b.label === 'wind under 10 mph' || b.min >= 50) continue;
      out.push(`Since ${research.from}, ${b.games} outdoor games with ${b.label} finished ${b.avg_vs_total === 0 ? 'right on' : Math.abs(b.avg_vs_total) + ' points ' + (b.avg_vs_total < 0 ? 'under' : 'over')} the closing total on average (${b.under_pct}% unders)${Math.abs(b.avg_vs_total) >= 2 * b.se ? '' : '; within normal noise'}.`);
    }
    if (v.weather_total) out.push(`Weather-adjusted total (history read, not a pick): ${v.weather_total.adjusted_total} against the closing ${v.weather_total.closing_total}.`);
    out.push('The NFL player and team forecasts do not read weather (kickoff wind and temperature did not test better as player inputs; rain has not been tried as one); this is context.');
  }
  if (sport === 'mlb' && f && (f.rain_chance ?? 0) >= 40) out.push('Rain in the window: a delay or postponement is possible; check the posted lineups and the roof.');
  const m = v.markets;
  if (m) {
    const bits = [];
    if (m.kalshi_high) bits.push(`Kalshi prices the day's high at about ${m.kalshi_high.median}°F`);
    if (m.polymarket_high) bits.push(`Polymarket International at about ${m.polymarket_high.median_f}°F`);
    if (m.kalshi_rain) bits.push(`Kalshi's rain market ${m.kalshi_rain.chance}% for any rain that day`);
    if (bits.length) out.push(`${m.city} weather markets: ${bits.join('; ')}${v.day?.high_f != null ? ` (forecast high ${v.day.high_f}°F)` : ''}. They settle on the whole day at one station, so they check the forecast, not the game window.`);
  }
  if (v.observed) out.push(`What fell: ${v.observed.wet ? (v.observed.snow ? 'snow' : 'rain') : 'no rain'}${v.observed.precip_in != null ? ` (${v.observed.precip_in} in)` : ''}, wind ${v.observed.wind_mph ?? '?'} mph (${v.observed.src === 'nws-station' ? 'Weather Service station' : 'Open-Meteo analysis'}).`);
  return out;
}

const SOURCE_LABELS = { 'open-meteo': 'Open-Meteo', nws: 'Weather Service', models: 'models with rain' };
// One game's tracked weather for the game panel, the game-day report, best
// bets and the MCP. `game`: the stored game; `rec`: <sport>/weather.json.
export function gameWeatherView({ sport, game, rec, now = Date.now(), research = RESEARCH }) {
  if (!game) return null;
  if (sport === 'nba') return { state: 'indoors', where: 'indoors', read: ['Indoors: weather does not apply.'] };
  if (sport === 'nfl' && game.roof && !/^(outdoors|open)$/i.test(game.roof)) return { state: 'indoors', where: 'indoors', read: [`${game.roof === 'closed' ? 'Roof closed' : 'Dome'}: weather does not apply.`] };
  const e = rec?.games?.[game.game_id];
  const graded = !e && Array.isArray(rec?.graded) ? rec.graded.find((r) => r.game_id === game.game_id) : null;
  if (!e && !graded) {
    const start = Date.parse(game.start_utc), ahead = (start - now) / HOUR;
    return { state: 'none', where: sport === 'nfl' && game.roof ? 'outdoors' : 'unknown',
      read: [ahead > 168 ? 'More than a week out: the weather is read from 7 days before (MLB 3, soccer 4).' : game.status === 'final' ? 'No weather was tracked for this game.' : 'No weather read yet; the hourly scan reads outdoor games inside their window.'] };
  }
  if (graded) {
    const v = { state: 'graded', where: 'outdoors', venue: graded.venue || null, observed: graded.observed, last: graded.last, t24: graded.t24, ...(Number.isFinite(graded.vs_total) ? { vs_total: graded.vs_total, final_total: graded.final_total, total_line: graded.total_line } : {}) };
    return { ...v, read: weatherLines(sport, v, research) };
  }
  const c = e.now || null;
  const v = {
    state: c ? 'ok' : 'none', where: 'outdoors', venue: e.venue || null, roof: e.site?.roof || null, read_at: e.read_at || null,
    hours_to_start: Number.isFinite(Date.parse(e.start_utc)) ? r1((Date.parse(e.start_utc) - now) / HOUR) : null,
    ...(c ? { forecast: { rain_chance: c.rain_chance, precip_in: c.precip_in, snow_in: c.snow_in, wind_mph: c.wind_mph, gust_mph: c.gust_mph, temp_f: c.temp_f, feels_f: c.feels_f, condition: c.condition, level: c.level, flags: c.flags, agreement: c.agreement, spread: c.spread } } : {}),
    sources: (c?.sources?.rain || []).map((s) => ({ src: s.src, label: SOURCE_LABELS[s.src] || s.src, rain_chance: s.chance })),
    models: e.models ? Object.fromEntries(Object.entries(e.models).map(([k, m]) => [k, { rain_chance: m.pop, precip_in: m.precip_in, snow_in: m.snow_in, wind_mph: m.wind_mph, gust_mph: m.gust_mph, temp_f: m.temp_f }])) : null,
    nws: e.nws || null, alerts: e.alerts || [], markets: e.markets || null, day: e.day || null,
    trend: { first: e.first || null, day_before: e.t24 || null, last: e.last || null, changes: Array.isArray(e.history) ? e.history.length : 0 },
    ...(e.observed ? { observed: e.observed } : {}),
    links: e.site ? { weather_service: e.site.us ? NWS_LINK(e.site.lat, e.site.lon) : null, windy: WINDY_LINK(e.site.lat, e.site.lon) } : null,
  };
  if (sport === 'nfl' && c && !c.flags?.snow) { const wt = weatherTotal(game.lines?.total ?? e.total_line, c.rain_chance, research); if (wt) v.weather_total = wt; }
  v.read = weatherLines(sport, v, research);
  return v;
}

// A short tag for the props board and best bets when a game's weather is
// worth a look (wet, snow, windy, cold or an alert), else null.
export function weatherTag(v) {
  const f = v?.forecast;
  if (!f) return null;
  const bits = [];
  if (f.flags?.snow) bits.push('snow');
  else if (f.flags?.wet) bits.push(`rain ${pct(f.rain_chance)}`);
  else if ((f.rain_chance ?? 0) >= 30) bits.push(`rain chance ${pct(f.rain_chance)}`);
  if (f.flags?.windy) bits.push(`wind ${f.wind_mph} mph`);
  if (f.flags?.cold) bits.push(`${f.feels_f ?? f.temp_f}°F`);
  if ((v.alerts || []).length) bits.push(v.alerts[0].event);
  return bits.length ? { level: f.level, text: bits.join(', '), ...(v.weather_total ? { adjusted_total: v.weather_total.adjusted_total } : {}) } : null;
}

// The Owner props board (route op `props`): a weather tag on each tracked
// outdoor game that has weather worth a look. Context only.
export function attachWeatherTags(view, rec, { sport, now = Date.now() } = {}) {
  if (!view || !rec?.games) return 0;
  let n = 0;
  for (const g of view.games || []) {
    const e = rec.games[g.game_id];
    if (!e) continue;
    const t = weatherTag(gameWeatherView({ sport, game: { game_id: g.game_id, start_utc: g.start_utc || e.start_utc, roof: e.site?.roof || null, lines: g.lines || (e.total_line ? { total: e.total_line } : null) }, rec, now }));
    if (t) { g.weather = t; n++; }
  }
  view.weather = { as_of: rec.updated_at || null, tagged: n };
  return n;
}

// ---- the whole read: game, team, player or the slate ---------------------------------------

// The route op `weather` and the MCP's sports_weather. One of: `gameId` (the
// tracked read plus both teams' splits and their key players'), `team`,
// `playerId`, or nothing (every tracked game ahead, worst weather first).
export async function weatherView({ load, sport, gameId = null, team = null, playerId = null, seasons = [], history = [], now = Date.now(), research = RESEARCH, labels = LABELS }) {
  const rec = await load('weather', { sport }).catch(() => null);
  const idx = weatherIndex(rec);
  const all = [...new Set([...seasons, ...history])].sort();
  const gameRecs = await Promise.all(all.map((season) => load('games', { sport, season }).catch(() => null)));
  const games = gameRecs.flatMap((r) => r?.games || []);
  const gamesById = new Map(games.map((g) => [g.game_id, g]));
  const record = rec?.summary || null;
  const base = { sport, state: 'ok', as_of: rec?.updated_at || null, record, sources_note: 'Forecasts: Open-Meteo (best match plus the GFS, ECMWF and ICON models) and, in the US, the National Weather Service; Kalshi and Polymarket city weather markets as a whole-day check. Past games: nflverse kickoff weather (NFL), the MLB schedule’s posted ballpark weather, and what the tracker saw fall.' };
  const league = leagueSplits({ sport, games, idx, labels });
  const measured = sport === 'nfl' ? { from: research.from, seasons: research.seasons, precip: research.precip, rain_test: research.rain_test?.walk_forward ? { games: research.rain_test.walk_forward.games, clustered_t: research.rain_test.walk_forward.clustered_t, mse_change_per_game: research.rain_test.walk_forward.mse_change_per_game } : null, stats: { rain: research.stats?.rain, snow: research.stats?.snow }, rates: research.rates, rain_shift: research.rain_shift } : null;
  const playersFor = async (teamList, condFocus) => {
    // The two current seasons' rows say who plays now; every stored season
    // (history too) gives their past weather games.
    const cur = await Promise.all(seasons.map((season) => load('player-games', { sport, season }).catch(() => null)));
    const curRows = cur.flatMap((r) => unpackRows(r));
    const latest = curRows.reduce((m, r) => (r.date > m ? r.date : m), '');
    const out = {};
    const wanted = new Map();
    for (const t of teamList) {
      const recent = curRows.filter((r) => r.team === t && r.played !== false && r.date >= isoDaysBefore(latest, sport === 'mlb' ? 20 : 40));
      const count = new Map();
      for (const r of recent) count.set(r.player_id, (count.get(r.player_id) || 0) + 1);
      const ranked = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
      const pick = sport === 'nfl' ? pickNfl(ranked, recent) : ranked.slice(0, SPLIT_RULES.playersPerTeam);
      for (const id of pick) wanted.set(id, t);
    }
    if (!wanted.size) return out;
    const ids = new Set(wanted.keys());
    const old = await Promise.all(history.map((season) => load('player-games', { sport, season }).catch(() => null)));
    const rows = cur.concat(old).flatMap((r) => rowsForPlayers(r, ids));
    const names = new Map(((await load('players', { sport }).catch(() => null))?.players || []).map((p) => [p.player_id, p]));
    for (const id of ids) {
      const mine = rows.filter((r) => r.player_id === id);
      const s = playerSplits({ sport, rows: mine, gamesById, idx, labels });
      const t = wanted.get(id);
      (out[t] || (out[t] = [])).push({ player_id: id, name: names.get(id)?.name || id, position: s.position, seasons: s.seasons, focus: condFocus, splits: s.splits, stats: s.stats });
    }
    return out;
  };
  if (gameId) {
    const g = gamesById.get(gameId);
    if (!g) return { ...base, state: 'not_found', message: 'No stored game with that id.' };
    const view = gameWeatherView({ sport, game: g, rec, now, research });
    const focus = focusOf(view);
    const teams = [g.away_team, g.home_team].map((t) => teamSplits({ sport, games, team: t, idx, labels }));
    const players = view.where === 'indoors' ? {} : await playersFor([g.away_team, g.home_team], focus);
    return { ...base, game: { game_id: g.game_id, start_utc: g.start_utc, home_team: g.home_team, away_team: g.away_team, venue: g.venue || null, status: g.status }, weather: view, focus, teams, players, league, measured };
  }
  if (team) {
    const t = String(team).toLowerCase();
    if (!games.some((g) => g.home_team === t || g.away_team === t)) return { ...base, state: 'not_found', message: 'No stored games for that team code.' };
    return { ...base, team: teamSplits({ sport, games, team: t, idx, labels }), league, measured };
  }
  if (playerId) {
    const recs = await Promise.all(all.map((season) => load('player-games', { sport, season }).catch(() => null)));
    const rows = recs.flatMap((r) => unpackRows(r, { playerId }));
    if (!rows.length) return { ...base, state: 'not_found', message: 'No stored games for that player.' };
    const p = ((await load('players', { sport }).catch(() => null))?.players || []).find((x) => x.player_id === playerId);
    const s = playerSplits({ sport, rows, gamesById, idx, labels });
    return { ...base, player: { player_id: playerId, name: p?.name || playerId, team: p?.team || rows[0]?.team || null, ...s }, league, measured };
  }
  // The slate: every tracked game ahead, worst weather first.
  const order = { heavy: 0, notable: 1, calm: 2 };
  const ahead = Object.values(rec?.games || {}).filter((e) => Date.parse(e.start_utc) > now - 3 * HOUR)
    .map((e) => { const g = gamesById.get(e.game_id) || { game_id: e.game_id, start_utc: e.start_utc, home_team: e.home_team, away_team: e.away_team, lines: e.total_line ? { total: e.total_line } : null }; const v = gameWeatherView({ sport, game: g, rec, now, research }); return { game_id: e.game_id, start_utc: e.start_utc, home_team: e.home_team, away_team: e.away_team, venue: e.venue, ...(e.league ? { league: e.league } : {}), level: v.forecast?.level || null, tag: weatherTag(v), forecast: v.forecast || null, alerts: v.alerts, weather_total: v.weather_total || null }; })
    .sort((a, b) => (order[a.level] ?? 3) - (order[b.level] ?? 3) || a.start_utc.localeCompare(b.start_utc));
  return { ...base, state: rec ? 'ok' : 'empty', games: ahead, tracked: ahead.length, reads: rec?.reads || null, league, measured, ...(rec ? {} : { message: 'No weather tracked yet; the hourly props scan reads outdoor games inside their window.' }) };
}

// The conditions a game's forecast points at (what to compare on the panel).
export function focusOf(v) {
  const f = v?.forecast, out = [];
  if (!f) return v?.observed ? [v.observed.snow ? 'snow' : v.observed.wet ? 'rain' : null].filter(Boolean) : [];
  if (f.flags?.snow) out.push('snow'); else if (f.flags?.wet || (f.rain_chance ?? 0) >= 30) out.push('rain');
  if (f.flags?.windy) out.push('wind');
  if (f.flags?.cold) out.push('cold');
  return out;
}
function pickNfl(ranked, rows) {
  const pos = new Map(); for (const r of rows) if (!pos.has(r.player_id)) pos.set(r.player_id, String(r.position || '').toUpperCase());
  const quota = { QB: 1, RB: 2, WR: 3, TE: 1 }, got = {}, out = [];
  for (const id of ranked) { const p = pos.get(id); if (quota[p] && (got[p] || 0) < quota[p]) { out.push(id); got[p] = (got[p] || 0) + 1; } }
  return out;
}
function isoDaysBefore(date, days) {
  const t = Date.parse(String(date) + 'T00:00:00Z');
  return Number.isFinite(t) ? new Date(t - days * 86400e3).toISOString().slice(0, 10) : '';
}
