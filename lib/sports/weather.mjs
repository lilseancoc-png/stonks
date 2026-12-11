// lib/sports/weather.mjs — game-time weather for outdoor NFL games, and the
// plain reads the MCP's game-day report gives for every sport (Owner ask,
// 2026-12-07: "variables like rain, snow and etc, depending on the sport, it
// has sound reasoning for everything").
//
// NFL: the forecast at the stadium for kickoff to three hours after, from
// Open-Meteo's free, keyless forecast API (one request for every outdoor game
// on the slate, cached 30 minutes; a failure leaves the weather out). A dome or
// a closed roof gets no read. The reasoning comes from a measured table, not a
// rule of thumb: research/sports/weather/nfl-totals.json (built by
// scripts/sports-weather-research.mjs from nflverse's schedule, 2010 on: how far
// the final total landed from the closing total, by game-time wind and
// temperature). Player stats: weather was tested as an NFL model input and did
// not beat leaving it out, so it is context only (CLAUDE.md, sports-model-7).
// MLB keeps its own weather from the hydrated MLB schedule
// (lib/sports/game-context.mjs). NBA is indoors. Soccer has no stadium
// coordinates stored, so no read.
//
// No AI. Research only.

const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

// Home stadiums by nflverse team code: [lat, lon, name].
export const NFL_STADIUMS = Object.freeze({
  ari: [33.5276, -112.2626, 'State Farm Stadium'], atl: [33.7554, -84.4008, 'Mercedes-Benz Stadium'], bal: [39.278, -76.6227, 'M&T Bank Stadium'],
  buf: [42.7738, -78.787, 'Highmark Stadium'], car: [35.2258, -80.8528, 'Bank of America Stadium'], chi: [41.8623, -87.6167, 'Soldier Field'],
  cin: [39.0955, -84.5161, 'Paycor Stadium'], cle: [41.5061, -81.6995, 'Huntington Bank Field'], dal: [32.7473, -97.0945, 'AT&T Stadium'],
  den: [39.7439, -105.0201, 'Empower Field'], det: [42.34, -83.0456, 'Ford Field'], gb: [44.5013, -88.0622, 'Lambeau Field'],
  hou: [29.6847, -95.4107, 'NRG Stadium'], ind: [39.7601, -86.1639, 'Lucas Oil Stadium'], jax: [30.3239, -81.6373, 'EverBank Stadium'],
  kc: [39.0489, -94.4839, 'Arrowhead Stadium'], lv: [36.0909, -115.1833, 'Allegiant Stadium'], lac: [33.9535, -118.3392, 'SoFi Stadium'],
  la: [33.9535, -118.3392, 'SoFi Stadium'], mia: [25.958, -80.2389, 'Hard Rock Stadium'], min: [44.9737, -93.2581, 'U.S. Bank Stadium'],
  ne: [42.0909, -71.2643, 'Gillette Stadium'], no: [29.9511, -90.0812, 'Caesars Superdome'], nyg: [40.8135, -74.0745, 'MetLife Stadium'],
  nyj: [40.8135, -74.0745, 'MetLife Stadium'], phi: [39.9008, -75.1675, 'Lincoln Financial Field'], pit: [40.4468, -80.0158, 'Acrisure Stadium'],
  sf: [37.403, -121.97, "Levi's Stadium"], sea: [47.5952, -122.3316, 'Lumen Field'], tb: [27.9759, -82.5033, 'Raymond James Stadium'],
  ten: [36.1665, -86.7713, 'Nissan Stadium'], was: [38.9077, -76.8645, 'Northwest Stadium'],
});
// Neutral sites (international games), matched on the venue name.
const NEUTRAL_SITES = [
  [/tottenham/i, 51.6043, -0.0664], [/wembley/i, 51.556, -0.2795], [/allianz arena|munich/i, 48.2188, 11.6247],
  [/frankfurt|deutsche bank park/i, 50.0686, 8.6455], [/olympiastadion|berlin/i, 52.5147, 13.2395], [/bernab/i, 40.4531, -3.6883],
  [/azteca|banorte|mexico/i, 19.3029, -99.1505], [/s[aã]o paulo|corinthians|neo qu/i, -23.5453, -46.4742], [/croke/i, 53.3607, -6.2512],
  [/melbourne|mcg/i, -37.82, 144.9834],
];

// Where a stored NFL game is played: { lat, lon } or null (indoors, unknown).
export function nflSite(game) {
  if (!game || !/^(outdoors|open)$/i.test(String(game.roof || ''))) return null;
  for (const [re, lat, lon] of NEUTRAL_SITES) if (re.test(String(game.venue || ''))) return { lat, lon };
  if (game.neutral) return null;
  const s = NFL_STADIUMS[game.home_team];
  return s ? { lat: s[0], lon: s[1] } : null;
}

const WMO = [
  [[0], 'clear'], [[1, 2], 'partly cloudy'], [[3], 'cloudy'], [[45, 48], 'fog'], [[51, 53, 55, 56, 57], 'drizzle'],
  [[61, 63, 65, 66, 67], 'rain'], [[71, 73, 75, 77], 'snow'], [[80, 81, 82], 'rain showers'], [[85, 86], 'snow showers'], [[95, 96, 99], 'thunderstorms'],
];
// The worst weather code in the window (higher = worse) as words.
export function conditionOf(code) {
  for (const [codes, word] of WMO) if (codes.includes(code)) return word;
  return null;
}

const HOURLY = 'temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,wind_speed_10m,wind_gusts_10m,weather_code';
export function openMeteoUrl(sites) {
  const q = new URLSearchParams({
    latitude: sites.map((s) => s.lat).join(','), longitude: sites.map((s) => s.lon).join(','), hourly: HOURLY,
    temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', timezone: 'GMT', forecast_days: '8',
  });
  return 'https://api.open-meteo.com/v1/forecast?' + q.toString();
}

// One location's hourly block → the kickoff window { temp_f, feels_f, wind_mph,
// gust_mph, precip_chance, precip_in, snow_in, condition }; null when the
// forecast does not cover the kickoff.
export function windowOf(block, startUtc, hours = 3) {
  const h = block?.hourly, t = h?.time;
  if (!Array.isArray(t)) return null;
  const start = Date.parse(startUtc);
  const idx = [];
  for (let i = 0; i < t.length; i++) {
    const at = Date.parse(t[i] + 'Z');
    if (at >= start - 3600e3 && at <= start + hours * 3600e3) idx.push(i);
  }
  if (!idx.length) return null;
  const vals = (k) => idx.map((i) => Number(h[k]?.[i])).filter(Number.isFinite);
  const max = (k) => (vals(k).length ? Math.max(...vals(k)) : null), sum = (k) => (vals(k).length ? vals(k).reduce((a, b) => a + b, 0) : null);
  const k0 = idx.find((i) => Date.parse(t[i] + 'Z') >= start - 1800e3) ?? idx[0];
  const codes = vals('weather_code');
  const worst = codes.length ? Math.max(...codes) : null;
  return {
    temp_f: r1(Number(h.temperature_2m?.[k0])), feels_f: r1(Number(h.apparent_temperature?.[k0])),
    wind_mph: r1(max('wind_speed_10m')), gust_mph: r1(max('wind_gusts_10m')),
    precip_chance: max('precipitation_probability'), precip_in: r1(sum('precipitation') * 10) / 10, snow_in: r1(sum('snowfall')),
    condition: conditionOf(worst),
  };
}

const cache = new Map();
// The forecast for every outdoor NFL game in `games`: { [game_id]: window }.
// One request, 6 s at most, cached 30 minutes. Never throws.
export async function nflWeather(games, { now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  const want = (games || []).map((g) => ({ g, site: nflSite(g) })).filter((x) => x.site && Date.parse(x.g.start_utc) > now - 4 * 3600e3 && Date.parse(x.g.start_utc) < now + 7 * 86400e3);
  if (!want.length) return { state: 'none', games: {} };
  const url = openMeteoUrl(want.map((x) => x.site));
  const hit = cache.get(url);
  let body = hit && now - hit.at < 30 * 60e3 ? hit.body : null;
  if (!body) {
    try {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), 6000) : null;
      const res = await fetchImpl(url, { headers: { accept: 'application/json' }, ...(ctl ? { signal: ctl.signal } : {}) });
      if (timer) clearTimeout(timer);
      if (!res.ok) return { state: 'http_' + res.status, games: {} };
      body = await res.json();
      cache.set(url, { at: now, body });
    } catch {
      return { state: 'unavailable', games: {} };
    }
  }
  const blocks = Array.isArray(body) ? body : [body];
  const out = {};
  want.forEach((x, i) => { const w = windowOf(blocks[i], x.g.start_utc); if (w) out[x.g.game_id] = w; });
  return { state: 'ok', source: 'open-meteo', games: out };
}

// The measured table row for a game-time wind or temperature.
export function bucketOf(rows, v) {
  return Number.isFinite(v) ? (rows || []).find((r) => v >= r.min && v < r.max) || null : null;
}
// What rain and snow did to NFL games since 2010 (nflverse kickoff weather,
// research/sports/weather/nfl-totals.json `precip` / `stats` / `rates`), in
// plain words; empty without the table or when neither is likely.
export function precipLines(research, { snow = false, wet = false, chance = null } = {}) {
  const P = research?.precip, S = research?.stats, R = research?.rates;
  if (!P?.rain || !P?.snow) return [];
  const pc = (x) => Math.round(100 * (x ?? 0));
  const r1 = (x) => Math.round(10 * Math.abs(x ?? 0)) / 10, r0 = (x) => Math.round(Math.abs(x ?? 0));
  if (snow) return [`Snow: ${P.snow.games} outdoor games with snow at kickoff since ${research.from} finished ${r1(P.snow.avg_vs_total)} points ${P.snow.avg_vs_total < 0 ? 'under' : 'over'} the closing total on average (give or take ${r1(P.snow.se)}): no reliable lean on the total. Both teams together ran for about ${r0(S?.snow?.rush_yds?.mean)} more yards and threw for about ${r0(S?.snow?.pass_yds?.mean)} fewer than their season averages; field goals ${pc(R?.snow?.fg_pct)}% against ${pc(R?.dry?.fg_pct)}% in dry games.`];
  if (!wet && !(chance >= 30)) return [];
  const out = [`Rain: ${P.rain.games} outdoor games with rain at kickoff since ${research.from} finished ${r1(P.rain.avg_vs_total)} points under the closing total on average (${P.rain.under_pct}% unders; ${r1(P.rain_late?.avg_vs_total)} under in the ${P.rain_late?.games} since 2018; ${r1(P.rain_wind10?.avg_vs_total)} under with wind 10+ mph). Both teams together threw for about ${r0(S?.rain?.pass_yds?.mean)} fewer yards and ran for about ${r0(S?.rain?.rush_yds?.mean)} more than their season averages; completions ${pc(R?.rain?.comp_pct)}% against ${pc(R?.dry?.comp_pct)}%, field goals ${pc(R?.rain?.fg_pct)}% against ${pc(R?.dry?.fg_pct)}%.`];
  if (!wet && Number.isFinite(chance)) out.push(`Only a chance of rain: the history applies if it rains (${Math.round(chance)}% now).`);
  return out;
}
// Plain sentences for one game's weather. `w`: the NFL window above, or the
// MLB game-context weather { condition, temp_f, wind_mph, wind, dome };
// `research`: research/sports/weather/nfl-totals.json.
export function weatherRead(sport, game, w, research = null) {
  if (sport === 'nba') return { where: 'indoors', read: ['Indoors: weather does not apply.'] };
  if (sport === 'nfl') {
    if (!/^(outdoors|open)$/i.test(String(game?.roof || ''))) return { where: 'indoors', read: [`${game?.roof === 'closed' ? 'Roof expected closed' : 'Dome'}: weather does not apply.`] };
    if (!w) return { where: 'outdoors', read: ['Outdoors: no forecast could be read for kickoff; check the weather before the game.'] };
    const read = [];
    const bits = [w.temp_f != null ? `${Math.round(w.temp_f)}°F${w.feels_f != null && Math.abs(w.feels_f - w.temp_f) >= 5 ? ` (feels ${Math.round(w.feels_f)}°F)` : ''}` : null,
      w.wind_mph != null ? `wind up to ${Math.round(w.wind_mph)} mph${w.gust_mph >= w.wind_mph + 8 ? `, gusts ${Math.round(w.gust_mph)}` : ''}` : null,
      w.precip_chance != null ? `${Math.round(w.precip_chance)}% chance of rain or snow` : null, w.condition || null].filter(Boolean);
    read.push('Kickoff forecast: ' + bits.join(', ') + (w.snow_in >= 0.1 ? `; about ${w.snow_in} in of snow` : w.precip_in >= 0.05 ? `; about ${w.precip_in} in of precipitation` : '') + '.');
    read.push(...precipLines(research, { snow: w.snow_in >= 0.1, wet: w.precip_in >= 0.05, chance: w.precip_chance }));
    const wind = bucketOf(research?.wind, w.wind_mph), temp = bucketOf(research?.temp, w.temp_f);
    for (const [kind, b] of [['wind', wind], ['temperature', temp]]) {
      if (!b) continue;
      const strong = Math.abs(b.avg_vs_total) >= 2 * b.se;
      read.push(`Since ${research.from}, ${b.games} outdoor games with ${b.label} finished ${b.avg_vs_total === 0 ? 'right on' : Math.abs(b.avg_vs_total) + ' points ' + (b.avg_vs_total < 0 ? 'under' : 'over')} the closing total on average (under ${b.under_pct}% of the time)` +
        (strong ? '; the books mostly price weather in already, so treat it as a lean on the under, not a lock.' : '; that is within normal noise, so the weather is no real edge on the total.'));
    }
    read.push('Player stats: weather was tested as a model input for NFL player stats and did not help, so the player numbers here ignore it.');
    return { where: 'outdoors', ...w, read };
  }
  if (sport === 'mlb') {
    if (!w) return { where: 'unknown', read: ['No ballpark weather posted yet (the MLB schedule adds it on game day).'] };
    if (w.dome) return { where: 'indoors', read: ['Roof closed: weather does not apply.'] };
    const dir = w.wind === 'out' ? 'blowing out' : w.wind === 'in' ? 'blowing in' : w.wind === 'cross' ? 'across the field' : 'calm';
    return { where: 'outdoors', ...w, read: [`${w.temp_f != null ? w.temp_f + '°F' : 'Temperature not posted'}, wind ${w.wind_mph ?? 0} mph ${dir}${w.condition ? ', ' + String(w.condition).toLowerCase() : ''}.`,
      w.wind === 'out' && w.wind_mph >= 10 ? 'Wind blowing out carries fly balls (general baseball knowledge, not measured here): a lean toward runs and homers.' : w.wind === 'in' && w.wind_mph >= 10 ? 'Wind blowing in knocks fly balls down (general baseball knowledge, not measured here): a lean toward fewer runs.' : 'Not windy enough to matter much.',
      'The stat model counts weather only for the stats where it tested better.'] };
  }
  return { where: 'unknown', read: ['No weather read for this match yet: the hourly scan looks up each stadium\'s town (12 a scan) and reads outdoor matches from 4 days before.'] };
}
