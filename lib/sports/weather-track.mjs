// lib/sports/weather-track.mjs — game-window weather for every outdoor NFL,
// MLB and soccer game, tracked from several sources (Owner ask, 2026-12-11:
// "make sure we track the rain too", "add multiple sources if possible so we
// can be more accurate").
//
// Each hourly props scan reads, for games inside the sport's window (NFL 7
// days, MLB 3, soccer 4) and only when a game's last read is old enough (every
// 12 hours a week out, 4 hours inside 3 days, 2 inside a day, hourly inside 6
// hours):
//   * Open-Meteo's free, keyless forecast API, four forecasts at once: its
//     best-match blend plus the American (GFS), European (ECMWF) and German
//     (ICON) models, for the game window (an hour before the start to three
//     after): rain chance, rain and snow amounts, wind and gusts, temperature;
//   * the US National Weather Service (api.weather.gov, free, keyless): the
//     hourly forecast for the stadium's grid square and any active alert
//     (wind advisory, winter storm, flood, thunderstorm) over the window;
//   * the weather prediction markets near the stadium, context only: Kalshi's
//     daily high-temperature ladders and "will it rain" city markets, and
//     Polymarket International's daily high-temperature ladders (reference
//     only, not open to US users). They settle on a whole day at one weather
//     station, so they check the forecasts' day; they are never the game
//     window.
// The sources become one consensus (rain chance = the mean of the best-match
// chance, the Weather Service chance and the share of the four models with
// measurable rain in the window; amounts, wind and temperature the median),
// with how far they disagree. Changes are kept as a history; the read a day
// before and the last read before the start are frozen. After the game the
// weather that actually fell is read (Weather Service station observations in
// the US, else Open-Meteo's own analysis of the past hours), each source's
// rain chance is graded (Brier score) and NFL rain games are set against the
// closing total.
//
// Context only: nothing here changes a forecast, a pick or a best bet's
// chance. Stored in <sport>/weather.json; read by the game view, the game-day
// report, best bets and the MCP (sports_weather, sports_get_game). No AI, no
// key, no paid source. Switch SPORTS_WEATHER (Owner Settings site switch).
import { nflSite, conditionOf } from './weather.mjs';

export const WEATHER_SPORTS = Object.freeze(['nfl', 'mlb', 'soccer']);
export const weatherOn = (env = process.env) => String(env?.SPORTS_WEATHER ?? '').trim() !== '0';

export const WEATHER_RULES = Object.freeze({
  version: 'weather-track-1',
  hoursAhead: Object.freeze({ nfl: 168, mlb: 72, soccer: 96 }),
  // [hours to the start at or above, re-read every N hours]
  refresh: Object.freeze([[72, 12], [24, 4], [6, 2], [-1e9, 1]]),
  windowBefore: 1, windowAfter: 3,
  models: Object.freeze(['best_match', 'gfs_seamless', 'ecmwf_ifs025', 'icon_seamless']),
  sitesPerRequest: 20,
  maxSites: 60,           // forecast sites a scan (nearest starts first)
  nwsMax: 30,             // Weather Service requests a scan
  marketMax: 14,          // Kalshi + Polymarket requests a scan
  marketHours: 48,        // markets only for games this close
  marketEveryHours: 2,
  marketKm: 45,
  geocodeMax: 12,
  observeAfterHours: 4, observeUntilHours: 40,
  historyMax: 40, gradedMax: 800, keepDays: 4,
  wetChance: 50, wetInches: 0.05, measurable: 0.02,
  windy: 15, gusty: 25, cold: 25, hot: 90,
  budgetMs: 50000,
  verdictMin: 30,
});

const r1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);
const r3 = (x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
const num = (v) => (v === '' || v == null ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const median = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const mean = (xs) => { const v = xs.filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const HOUR = 3600e3;

// ---- where each game is played ---------------------------------------------------

// MLB home parks by stored team code: [lat, lon, name, roof]. Retractable
// roofs are tracked (the roof call depends on the weather); Tropicana Field
// is a dome. A game away from the home park (London, Tokyo, Mexico City, a
// special site) gets no read.
export const MLB_PARKS = Object.freeze({
  az: [33.4455, -112.0667, 'Chase Field', 'retractable'], atl: [33.8908, -84.4678, 'Truist Park', 'open'], bal: [39.284, -76.6217, 'Camden Yards', 'open'],
  bos: [42.3467, -71.0972, 'Fenway Park', 'open'], chc: [41.9484, -87.6553, 'Wrigley Field', 'open'], cws: [41.8299, -87.6338, 'Rate Field', 'open'],
  cin: [39.0975, -84.5066, 'Great American Ball Park', 'open'], cle: [41.4962, -81.6852, 'Progressive Field', 'open'], col: [39.7559, -104.9942, 'Coors Field', 'open'],
  det: [42.339, -83.0485, 'Comerica Park', 'open'], hou: [29.7573, -95.3555, 'Daikin Park', 'retractable'], kc: [39.0517, -94.4803, 'Kauffman Stadium', 'open'],
  laa: [33.8003, -117.8827, 'Angel Stadium', 'open'], lad: [34.0739, -118.24, 'Dodger Stadium', 'open'], mia: [25.7781, -80.2197, 'loanDepot park', 'retractable'],
  mil: [43.028, -87.9712, 'American Family Field', 'retractable'], min: [44.9817, -93.2776, 'Target Field', 'open'], nym: [40.7571, -73.8458, 'Citi Field', 'open'],
  nyy: [40.8296, -73.9262, 'Yankee Stadium', 'open'], ath: [38.5804, -121.5136, 'Sutter Health Park', 'open'], phi: [39.9061, -75.1665, 'Citizens Bank Park', 'open'],
  pit: [40.4469, -80.0057, 'PNC Park', 'open'], sd: [32.7073, -117.1566, 'Petco Park', 'open'], sf: [37.7786, -122.3893, 'Oracle Park', 'open'],
  sea: [47.5914, -122.3325, 'T-Mobile Park', 'retractable'], stl: [38.6226, -90.1928, 'Busch Stadium', 'open'], tb: [27.7682, -82.6534, 'Tropicana Field', 'dome'],
  tex: [32.7473, -97.0847, 'Globe Life Field', 'retractable'], tor: [43.6414, -79.3894, 'Rogers Centre', 'retractable'], wsh: [38.873, -77.0074, 'Nationals Park', 'open'],
});
const MLB_AWAY_SITES = /london|tokyo|seoul|gocheok|mexico|monterrey|puerto rico|san juan|field of dreams|rickwood|williamsport|bristol|speedway|sydney/i;
// Rough box around the lower 48: the Weather Service is read only inside it
// (Toronto sits inside the box and is left out by name).
const inUS = (lat, lon) => lat > 24 && lat < 50 && lon > -125.5 && lon < -66;
// ESPN country names → ISO codes for the place lookup.
const COUNTRY_CODES = Object.freeze({
  england: 'GB', scotland: 'GB', wales: 'GB', 'northern ireland': 'GB', 'united kingdom': 'GB', spain: 'ES', germany: 'DE', italy: 'IT', france: 'FR',
  netherlands: 'NL', portugal: 'PT', belgium: 'BE', turkey: 'TR', 'türkiye': 'TR', austria: 'AT', switzerland: 'CH', denmark: 'DK', norway: 'NO', sweden: 'SE',
  greece: 'GR', 'czech republic': 'CZ', czechia: 'CZ', croatia: 'HR', serbia: 'RS', ukraine: 'UA', poland: 'PL', ireland: 'IE', cyprus: 'CY', hungary: 'HU',
  romania: 'RO', bulgaria: 'BG', slovakia: 'SK', slovenia: 'SI', israel: 'IL', azerbaijan: 'AZ', kazakhstan: 'KZ', russia: 'RU', monaco: 'MC',
  usa: 'US', 'united states': 'US', canada: 'CA', mexico: 'MX', brazil: 'BR', argentina: 'AR', 'saudi arabia': 'SA', qatar: 'QA', japan: 'JP',
});
export const placeKey = (game) => (game?.venue_city ? `${String(game.venue_city).trim().toLowerCase()}|${String(game.venue_country || '').trim().toLowerCase()}` : null);

// Where a stored game is played: { lat, lon, name, how, roof, us } or
// { skip: 'indoors' | 'unknown' | 'away-site' | 'needs-place', place }.
export function siteFor(sport, game, places = {}) {
  if (!game) return { skip: 'unknown' };
  if (sport === 'nfl') {
    if (!/^(outdoors|open)$/i.test(String(game.roof || ''))) return { skip: game.roof ? 'indoors' : 'unknown' };
    const s = nflSite(game);
    if (!s) return { skip: 'unknown' };
    return { lat: s.lat, lon: s.lon, name: game.venue || null, how: 'stadium', roof: String(game.roof).toLowerCase() === 'open' ? 'retractable (open)' : 'open', us: inUS(s.lat, s.lon) };
  }
  if (sport === 'mlb') {
    if (MLB_AWAY_SITES.test(String(game.venue || ''))) return { skip: 'away-site' };
    if (/steinbrenner/i.test(String(game.venue || ''))) return { lat: 27.9803, lon: -82.5067, name: game.venue, how: 'park', roof: 'open', us: true };
    const p = MLB_PARKS[game.home_team];
    if (!p) return { skip: 'unknown' };
    if (p[3] === 'dome') return { skip: 'indoors' };
    return { lat: p[0], lon: p[1], name: game.venue || p[2], how: 'park', roof: p[3], us: game.home_team !== 'tor' && inUS(p[0], p[1]) };
  }
  if (sport === 'soccer') {
    if (game.venue_indoor === true) return { skip: 'indoors' };
    const key = placeKey(game);
    if (!key) return { skip: 'unknown' };
    const p = places?.[key];
    if (!p) return { skip: 'needs-place', place: key };
    if (p.miss) return { skip: 'unknown' };
    return { lat: p.lat, lon: p.lon, name: game.venue || p.name, how: 'city', roof: 'open', us: p.cc === 'US' && inUS(p.lat, p.lon) };
  }
  return { skip: 'indoors' };
}

// Open-Meteo's place search → the best match in the game's country.
export function placeFromSearch(body, country) {
  const cc = COUNTRY_CODES[String(country || '').trim().toLowerCase()] || null;
  const list = (Array.isArray(body?.results) ? body.results : []).filter((r) => Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude)));
  const pool = cc ? list.filter((r) => String(r.country_code || '').toUpperCase() === cc) : list;
  if (!pool.length) return null;
  const best = pool.slice().sort((a, b) => (Number(b.population) || 0) - (Number(a.population) || 0))[0];
  return { lat: r3(Number(best.latitude)), lon: r3(Number(best.longitude)), name: String(best.name || '').slice(0, 60), cc: String(best.country_code || '').toUpperCase() || null };
}

// ---- the forecasts -------------------------------------------------------------------

const VARS = ['temperature_2m', 'apparent_temperature', 'precipitation_probability', 'precipitation', 'snowfall', 'wind_speed_10m', 'wind_gusts_10m', 'weather_code'];
const fmtLat = (x) => String(Number(Number(x).toFixed(4)));
export function forecastUrl(sites, { models = WEATHER_RULES.models, past = false } = {}) {
  const q = new URLSearchParams({
    latitude: sites.map((s) => fmtLat(s.lat)).join(','), longitude: sites.map((s) => fmtLat(s.lon)).join(','), hourly: VARS.join(','),
    models: models.join(','), temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', timezone: 'GMT',
    ...(past ? { past_days: '2', forecast_days: '1' } : { forecast_days: '8' }),
  });
  return 'https://api.open-meteo.com/v1/forecast?' + q.toString();
}
// One model's series: suffixed when several models were asked for.
function series(h, v, model, single) {
  const s = h?.[`${v}_${model}`];
  if (Array.isArray(s)) return s;
  return single || model === 'best_match' ? (Array.isArray(h?.[v]) ? h[v] : null) : null;
}
// One location block → { [model]: window summary } for the window
// [start - before h, start + after h].
export function modelWindows(block, startMs, { models = WEATHER_RULES.models, before = WEATHER_RULES.windowBefore, after = WEATHER_RULES.windowAfter } = {}) {
  const h = block?.hourly, t = h?.time;
  if (!Array.isArray(t)) return {};
  const idx = [];
  for (let i = 0; i < t.length; i++) {
    const at = Date.parse(String(t[i]) + 'Z');
    if (at >= startMs - before * HOUR && at <= startMs + after * HOUR) idx.push(i);
  }
  if (!idx.length) return {};
  const k0 = idx.find((i) => Date.parse(String(t[i]) + 'Z') >= startMs - 1800e3) ?? idx[0];
  const out = {};
  for (const m of models) {
    const get = (v) => series(h, v, m, models.length === 1);
    const vals = (v) => { const s = get(v); return s ? idx.map((i) => num(s[i])).filter(Number.isFinite) : []; };
    const at0 = (v) => { const s = get(v); return s ? num(s[k0]) : null; };
    const pr = vals('precipitation'), sn = vals('snowfall'), wi = vals('wind_speed_10m'), gu = vals('wind_gusts_10m'), po = vals('precipitation_probability'), co = vals('weather_code');
    const temp = at0('temperature_2m');
    if (!pr.length && !wi.length && !Number.isFinite(temp)) continue;
    out[m] = {
      temp_f: r1(temp), feels_f: r1(at0('apparent_temperature')),
      wind_mph: wi.length ? r1(Math.max(...wi)) : null, gust_mph: gu.length ? r1(Math.max(...gu)) : null,
      pop: po.length ? Math.round(Math.max(...po)) : null,
      precip_in: pr.length ? r2(pr.reduce((a, b) => a + b, 0)) : null, snow_in: sn.length ? r2(sn.reduce((a, b) => a + b, 0)) : null,
      code: co.length ? Math.max(...co) : null,
    };
  }
  return out;
}
// The best-match hourly high over one local day (for the market check).
export function dayHigh(block, localDate, tz) {
  const h = block?.hourly, t = h?.time, s = series(h, 'temperature_2m', 'best_match', false);
  if (!Array.isArray(t) || !s || !localDate || !tz) return null;
  let hi = null;
  for (let i = 0; i < t.length; i++) {
    const v = num(s[i]);
    if (Number.isFinite(v) && localDateOf(Date.parse(String(t[i]) + 'Z'), tz) === localDate) hi = hi == null ? v : Math.max(hi, v);
  }
  return r1(hi);
}
export function dayRainChance(block, localDate, tz) {
  const h = block?.hourly, t = h?.time, s = series(h, 'precipitation_probability', 'best_match', false);
  if (!Array.isArray(t) || !s || !localDate || !tz) return null;
  let hi = null;
  for (let i = 0; i < t.length; i++) {
    const v = num(s[i]);
    if (Number.isFinite(v) && localDateOf(Date.parse(String(t[i]) + 'Z'), tz) === localDate) hi = hi == null ? v : Math.max(hi, v);
  }
  return hi;
}
const dtf = new Map();
export function localDateOf(ms, tz) {
  if (!Number.isFinite(ms)) return null;
  let f = dtf.get(tz);
  if (!f) { try { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }); } catch { return null; } dtf.set(tz, f); }
  return f.format(new Date(ms));
}

// The Weather Service hourly forecast → the window { pop, temp_f, wind_mph, short }.
const mphOf = (text) => { const n = String(text || '').match(/\d+(\.\d+)?/g); return n ? Math.max(...n.map(Number)) : null; };
export function nwsWindow(body, startMs, { before = WEATHER_RULES.windowBefore, after = WEATHER_RULES.windowAfter } = {}) {
  const periods = Array.isArray(body?.properties?.periods) ? body.properties.periods : [];
  const inWin = periods.filter((p) => { const a = Date.parse(p.startTime); return a >= startMs - before * HOUR && a <= startMs + after * HOUR; });
  if (!inWin.length) return null;
  const first = inWin.find((p) => Date.parse(p.startTime) >= startMs - 1800e3) || inWin[0];
  const pops = inWin.map((p) => num(p.probabilityOfPrecipitation?.value)).filter(Number.isFinite);
  const winds = inWin.map((p) => mphOf(p.windSpeed)).filter(Number.isFinite);
  const t = num(first.temperature);
  return {
    pop: pops.length ? Math.max(...pops) : null,
    temp_f: Number.isFinite(t) ? (String(first.temperatureUnit || 'F').toUpperCase() === 'C' ? r1(t * 9 / 5 + 32) : t) : null,
    wind_mph: winds.length ? Math.max(...winds) : null,
    short: String(first.shortForecast || '').slice(0, 60) || null,
    worst: String((inWin.find((p) => /rain|snow|shower|storm|drizzle|sleet|freezing/i.test(p.shortForecast || '')) || first).shortForecast || '').slice(0, 60) || null,
  };
}
// Active alerts that overlap the window (kept short).
export function nwsAlerts(body, startMs, { before = WEATHER_RULES.windowBefore, after = WEATHER_RULES.windowAfter } = {}) {
  const feats = Array.isArray(body?.features) ? body.features : [];
  const a = startMs - before * HOUR, b = startMs + after * HOUR;
  const out = [];
  for (const f of feats) {
    const p = f?.properties || {};
    const on = Date.parse(p.onset || p.effective), off = Date.parse(p.ends || p.expires);
    if (Number.isFinite(on) && on > b) continue;
    if (Number.isFinite(off) && off < a) continue;
    if (!p.event) continue;
    out.push({ event: String(p.event).slice(0, 60), severity: p.severity || null, headline: p.headline ? String(p.headline).slice(0, 160) : null, onset: p.onset || p.effective || null, ends: p.ends || p.expires || null });
  }
  return out.slice(0, 4);
}

// ---- one consensus -------------------------------------------------------------------

// The four models and the Weather Service → one read.
export function consensusOf(models, nws, rules = WEATHER_RULES) {
  const list = Object.entries(models || {});
  if (!list.length && !nws) return null;
  const best = models?.best_match || list[0]?.[1] || {};
  const chances = [];
  if (Number.isFinite(best.pop)) chances.push({ src: 'open-meteo', chance: best.pop });
  if (Number.isFinite(nws?.pop)) chances.push({ src: 'nws', chance: nws.pop });
  const amounts = list.filter(([, m]) => Number.isFinite(m.precip_in));
  if (amounts.length >= 2) chances.push({ src: 'models', chance: Math.round(100 * amounts.filter(([, m]) => m.precip_in >= rules.measurable).length / amounts.length) });
  const rain = chances.length ? Math.round(mean(chances.map((c) => c.chance))) : null;
  const winds = [...list.map(([, m]) => m.wind_mph), nws?.wind_mph];
  const temps = [...list.map(([, m]) => m.temp_f), nws?.temp_f];
  const c = {
    rain_chance: rain,
    precip_in: r2(median(list.map(([, m]) => m.precip_in))), snow_in: r2(median(list.map(([, m]) => m.snow_in))),
    wind_mph: r1(median(winds)), gust_mph: r1(median(list.map(([, m]) => m.gust_mph))),
    temp_f: r1(median(temps)), feels_f: r1(median(list.map(([, m]) => m.feels_f))),
    condition: conditionOf(best.code) || (nws?.short ? String(nws.short).toLowerCase() : null),
    sources: chances.length + (list.length > 1 ? list.length - 1 : 0) > 0 ? { rain: chances, models: list.length, nws: !!nws } : null,
    spread: {
      rain: chances.length >= 2 ? Math.max(...chances.map((x) => x.chance)) - Math.min(...chances.map((x) => x.chance)) : null,
      wind: winds.filter(Number.isFinite).length >= 2 ? r1(Math.max(...winds.filter(Number.isFinite)) - Math.min(...winds.filter(Number.isFinite))) : null,
    },
  };
  c.agreement = c.spread.rain == null && c.spread.wind == null ? null : (c.spread.rain ?? 0) <= 25 && (c.spread.wind ?? 0) <= 8 ? 'agree' : 'split';
  const snowy = (c.snow_in ?? 0) >= 0.1 || (/snow/.test(c.condition || '') && (rain ?? 0) >= 40);
  c.flags = {
    wet: !snowy && ((rain ?? 0) >= rules.wetChance || (c.precip_in ?? 0) >= rules.wetInches),
    snow: snowy,
    windy: (c.wind_mph ?? 0) >= rules.windy || (c.gust_mph ?? 0) >= rules.gusty,
    cold: Number.isFinite(c.feels_f ?? c.temp_f) && (c.feels_f ?? c.temp_f) <= rules.cold,
    hot: (c.temp_f ?? 0) >= rules.hot,
  };
  c.level = (c.precip_in ?? 0) >= 0.25 || (c.snow_in ?? 0) >= 1 || (c.wind_mph ?? 0) >= 20 || (c.gust_mph ?? 0) >= 35 ? 'heavy'
    : Object.values(c.flags).some(Boolean) ? 'notable' : 'calm';
  return c;
}
const snap = (c, at) => (c ? { at, rain: c.rain_chance, precip: c.precip_in, snow: c.snow_in, wind: c.wind_mph, gust: c.gust_mph, temp: c.temp_f, by: Object.fromEntries((c.sources?.rain || []).map((x) => [x.src, x.chance])) } : null);
function changed(a, b) {
  if (!a) return true;
  return Math.abs((a.rain ?? -99) - (b.rain ?? -99)) >= 5 || Math.abs((a.wind ?? -99) - (b.wind ?? -99)) >= 2 || Math.abs((a.temp ?? -99) - (b.temp ?? -99)) >= 3
    || Math.abs((a.precip ?? -9) - (b.precip ?? -9)) >= 0.03 || Math.abs((a.snow ?? -9) - (b.snow ?? -9)) >= 0.1;
}

// ---- prediction markets near the stadium ------------------------------------------------

// Cities with weather markets: the settlement station, its time zone, the
// Kalshi daily-high series, whether Kalshi's daily rain markets name it, and
// Polymarket International's city word.
export const MARKET_CITIES = Object.freeze([
  { city: 'New York', lat: 40.7789, lon: -73.9692, tz: 'America/New_York', high: 'KXHIGHNY', rain: true, rainSeries: 'KXRAINDNYC', pm: 'nyc' },
  { city: 'Chicago', lat: 41.786, lon: -87.752, tz: 'America/Chicago', high: 'KXHIGHCHI', rain: true, pm: 'chicago' },
  { city: 'Miami', lat: 25.7959, lon: -80.287, tz: 'America/New_York', high: 'KXHIGHMIA', pm: 'miami' },
  { city: 'Los Angeles', lat: 33.9416, lon: -118.4085, tz: 'America/Los_Angeles', high: 'KXHIGHLAX', rain: true, pm: 'los-angeles' },
  { city: 'Denver', lat: 39.8561, lon: -104.6737, tz: 'America/Denver', high: 'KXHIGHDEN', pm: 'denver' },
  { city: 'Philadelphia', lat: 39.8744, lon: -75.2424, tz: 'America/New_York', high: 'KXHIGHPHIL' },
  { city: 'Houston', lat: 29.6454, lon: -95.2789, tz: 'America/Chicago', high: 'KXHIGHTHOU', pm: 'houston' },
  { city: 'Phoenix', lat: 33.4342, lon: -112.0116, tz: 'America/Phoenix', high: 'KXHIGHTPHX' },
  { city: 'Minneapolis', lat: 44.8848, lon: -93.2223, tz: 'America/Chicago', high: 'KXHIGHTMIN' },
  { city: 'San Francisco', lat: 37.6213, lon: -122.379, tz: 'America/Los_Angeles', high: 'KXHIGHTSFO', pm: 'san-francisco' },
  { city: 'Washington', lat: 38.8512, lon: -77.0402, tz: 'America/New_York', high: 'KXHIGHTDC' },
  { city: 'Boston', lat: 42.3656, lon: -71.0096, tz: 'America/New_York', high: 'KXHIGHTBOS' },
  { city: 'Dallas', lat: 32.8998, lon: -97.0403, tz: 'America/Chicago', high: 'KXHIGHTDAL', rain: true, pm: 'dallas' },
  { city: 'Seattle', lat: 47.4502, lon: -122.3088, tz: 'America/Los_Angeles', high: 'KXHIGHTSEA', pm: 'seattle' },
  { city: 'Atlanta', lat: 33.6407, lon: -84.4277, tz: 'America/New_York', high: 'KXHIGHTATL', pm: 'atlanta' },
  { city: 'Pittsburgh', lat: 40.4915, lon: -80.2329, tz: 'America/New_York', rain: true },
  { city: 'Detroit', lat: 42.2124, lon: -83.3534, tz: 'America/Detroit', rain: true },
  { city: 'St. Louis', lat: 38.7487, lon: -90.37, tz: 'America/Chicago', rain: true },
  { city: 'Tampa', lat: 27.9755, lon: -82.5332, tz: 'America/New_York', rain: true },
  { city: 'Milwaukee', lat: 42.9472, lon: -87.8966, tz: 'America/Chicago', rain: true },
  { city: 'London', lat: 51.5074, lon: -0.1278, tz: 'Europe/London', pm: 'london' },
  { city: 'Paris', lat: 48.8566, lon: 2.3522, tz: 'Europe/Paris', pm: 'paris' },
  { city: 'Madrid', lat: 40.4168, lon: -3.7038, tz: 'Europe/Madrid', pm: 'madrid' },
  { city: 'Munich', lat: 48.1351, lon: 11.582, tz: 'Europe/Berlin', pm: 'munich' },
  { city: 'Milan', lat: 45.4642, lon: 9.19, tz: 'Europe/Rome', pm: 'milan' },
  { city: 'Amsterdam', lat: 52.3676, lon: 4.9041, tz: 'Europe/Amsterdam', pm: 'amsterdam' },
  { city: 'Toronto', lat: 43.6532, lon: -79.3832, tz: 'America/Toronto', pm: 'toronto' },
]);
export function kmBetween(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function nearestCity(site, km = WEATHER_RULES.marketKm) {
  let best = null;
  for (const c of MARKET_CITIES) { const d = kmBetween(site, c); if (d <= km && (!best || d < best.km)) best = { ...c, km: Math.round(d) }; }
  return best;
}
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// "KXHIGHCHI-26DEC13" or "KXRAINDNYC-261213" → "2026-12-13".
export function kalshiDate(ticker) {
  const tail = String(ticker || '').split('-')[1] || '';
  let m = /^(\d{2})([A-Z]{3})(\d{2})$/.exec(tail);
  if (m && MONTHS.includes(m[2])) return `20${m[1]}-${String(MONTHS.indexOf(m[2]) + 1).padStart(2, '0')}-${m[3]}`;
  m = /^(\d{2})(\d{2})(\d{2})$/.exec(tail);
  return m ? `20${m[1]}-${m[2]}-${m[3]}` : null;
}
const dollars = (m, key) => { const d = num(m?.[key + '_dollars']); if (Number.isFinite(d)) return d; const c = num(m?.[key]); return Number.isFinite(c) ? c / 100 : null; };
function midOf(m) {
  const b = dollars(m, 'yes_bid'), a = dollars(m, 'yes_ask');
  if (Number.isFinite(b) && Number.isFinite(a) && a > 0 && a >= b) return (a + b) / 2;
  const l = dollars(m, 'last_price');
  return Number.isFinite(l) && l > 0 ? l : null;
}
// Buckets [{ lo, hi, p }] → the crowd's median and mean (normalized).
export function ladderRead(buckets) {
  const list = buckets.filter((b) => Number.isFinite(b.p) && b.p > 0 && Number.isFinite(b.v));
  const tot = list.reduce((a, b) => a + b.p, 0);
  if (list.length < 3 || tot <= 0) return null;
  list.sort((a, b) => a.v - b.v);
  let cum = 0, med = null;
  for (const b of list) { cum += b.p / tot; if (med == null && cum >= 0.5) med = b.v; }
  return { median: r1(med), mean: r1(list.reduce((a, b) => a + b.v * b.p, 0) / tot), buckets: list.length, priced: r2(tot) };
}
// Kalshi's daily-high events → { [date]: ladder }.
export function kalshiHighs(body) {
  const out = {};
  for (const e of Array.isArray(body?.events) ? body.events : []) {
    const date = kalshiDate(e.event_ticker);
    if (!date) continue;
    const buckets = [];
    for (const m of Array.isArray(e.markets) ? e.markets : []) {
      const p = midOf(m), lo = num(m.floor_strike), hi = num(m.cap_strike), t = String(m.strike_type || '');
      const v = t === 'between' && Number.isFinite(lo) && Number.isFinite(hi) ? (lo + hi) / 2 : /^greater/.test(t) && Number.isFinite(lo) ? lo + 1 : /^less/.test(t) && Number.isFinite(hi) ? hi - 1 : null;
      buckets.push({ v, p });
    }
    const r = ladderRead(buckets);
    if (r) out[date] = { ...r, unit: 'F', ticker: String(e.event_ticker).slice(0, 40) };
  }
  return out;
}
// Kalshi's daily rain events → { [date]: { [city lower]: chance } }.
export function kalshiRain(body, single = null) {
  const out = {};
  for (const e of Array.isArray(body?.events) ? body.events : []) {
    const date = kalshiDate(e.event_ticker);
    if (!date) continue;
    const day = out[date] || (out[date] = {});
    const markets = Array.isArray(e.markets) ? e.markets : [];
    if (single) {
      // One city's ladder: the lowest strike ("above 0 inches") is "any rain".
      const m = markets.slice().sort((a, b) => (num(a.floor_strike) ?? 0) - (num(b.floor_strike) ?? 0))[0];
      const p = m ? midOf(m) : null;
      if (Number.isFinite(p)) day[single.toLowerCase()] = { chance: Math.round(p * 100), ticker: String(m.ticker || e.event_ticker).slice(0, 48) };
      continue;
    }
    for (const m of markets) {
      const text = `${m.yes_sub_title || ''} ${m.subtitle || ''} ${m.title || ''}`;
      const city = MARKET_CITIES.find((c) => c.rain && new RegExp(c.city.replace('.', '\\.'), 'i').test(text));
      const p = midOf(m);
      if (city && Number.isFinite(p)) day[city.city.toLowerCase()] = { chance: Math.round(p * 100), ticker: String(m.ticker || '').slice(0, 48) };
    }
  }
  return out;
}
// Polymarket's "Highest temperature in <city> on <date>?" → ladder (°F).
export function pmLabelBucket(label) {
  const s = String(label || '').replace(/\s+/g, ' ');
  const unit = /°?\s*C\b/.test(s) ? 'C' : 'F';
  let m = /(-?\d+(?:\.\d+)?)\s*°?\s*[FC]?\s*or (below|lower|less)/i.exec(s);
  if (m) return { v: Number(m[1]) - 1, unit };
  m = /(-?\d+(?:\.\d+)?)\s*°?\s*[FC]?\s*or (higher|above|more)/i.exec(s);
  if (m) return { v: Number(m[1]) + 1, unit };
  m = /(-?\d+(?:\.\d+)?)\s*[-–]\s*(-?\d+(?:\.\d+)?)/.exec(s);
  if (m) return { v: (Number(m[1]) + Number(m[2])) / 2, unit };
  m = /(-?\d+(?:\.\d+)?)\s*°/.exec(s);
  return m ? { v: Number(m[1]), unit } : null;
}
export function pmHigh(body) {
  const ev = (Array.isArray(body) ? body : [body]).find((e) => e && Array.isArray(e.markets) && e.markets.length);
  if (!ev) return null;
  const buckets = [];
  let unit = 'F';
  for (const m of ev.markets) {
    if (m.closed === true) continue;
    const b = pmLabelBucket(m.groupItemTitle || m.question);
    if (!b) continue;
    unit = b.unit;
    const bid = num(m.bestBid), ask = num(m.bestAsk);
    let p = Number.isFinite(bid) && Number.isFinite(ask) && ask > 0 && ask >= bid ? (bid + ask) / 2 : null;
    if (p == null) { try { p = num(JSON.parse(m.outcomePrices || '[]')[0]); } catch { p = null; } }
    buckets.push({ v: b.v, p });
  }
  const r = ladderRead(buckets);
  if (!r) return null;
  const toF = (x) => (unit === 'C' && Number.isFinite(x) ? r1(x * 9 / 5 + 32) : x);
  return { ...r, unit, median_f: toF(r.median), mean_f: toF(r.mean), slug: String(ev.slug || '').slice(0, 90) };
}
const MONTH_WORDS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
export function pmSlug(city, date) {
  const [y, m, d] = String(date).split('-').map(Number);
  return `highest-temperature-in-${city}-on-${MONTH_WORDS[m - 1]}-${d}-${y}`;
}

// ---- what fell ------------------------------------------------------------------------

const WET_TEXT = /rain|drizzle|shower|thunder|storm|snow|sleet|freezing|precip/i;
// Weather Service station observations over [start, start + 3 h].
export function observedFromNws(body, startMs, hours = WEATHER_RULES.windowAfter) {
  const feats = (Array.isArray(body?.features) ? body.features : []).map((f) => f?.properties || {})
    .filter((p) => { const t = Date.parse(p.timestamp); return t >= startMs - 1800e3 && t <= startMs + hours * HOUR + 1800e3; });
  if (feats.length < 2) return null;
  const mm = feats.map((p) => num(p.precipitationLastHour?.value)).filter(Number.isFinite);
  const kmh = feats.map((p) => num(p.windSpeed?.value)).filter(Number.isFinite);
  const tc = feats.map((p) => num(p.temperature?.value)).filter(Number.isFinite);
  const texts = feats.map((p) => String(p.textDescription || '')).filter(Boolean);
  const precip = mm.length ? r2(mm.reduce((a, b) => a + b, 0) / 25.4) : null;
  const snow = texts.some((t) => /snow|sleet/i.test(t));
  return {
    src: 'nws-station', obs: feats.length, wet: texts.some((t) => WET_TEXT.test(t)) || (precip ?? 0) >= WEATHER_RULES.measurable, snow,
    precip_in: precip, wind_mph: kmh.length ? r1(Math.max(...kmh) / 1.609) : null, temp_f: tc.length ? r1(tc[0] * 9 / 5 + 32) : null,
    text: texts.find((t) => WET_TEXT.test(t)) || texts[0] || null,
  };
}
export function observedFromModel(block, startMs, hours = WEATHER_RULES.windowAfter) {
  const w = modelWindows(block, startMs, { models: ['best_match'], before: 0, after: hours }).best_match;
  if (!w) return null;
  return { src: 'open-meteo-analysis', wet: (w.precip_in ?? 0) >= WEATHER_RULES.measurable, snow: (w.snow_in ?? 0) >= 0.1, precip_in: w.precip_in, wind_mph: w.wind_mph, temp_f: w.temp_f, text: conditionOf(w.code) };
}

// ---- grading ---------------------------------------------------------------------------

export function brierOf(rows, pick) {
  const xs = rows.map((r) => [pick(r), r.observed?.wet]).filter(([c, w]) => Number.isFinite(c) && typeof w === 'boolean');
  if (!xs.length) return null;
  return { n: xs.length, brier: r3(xs.reduce((a, [c, w]) => a + (c / 100 - (w ? 1 : 0)) ** 2, 0) / xs.length) };
}
export function gradeSummary(graded, rules = WEATHER_RULES) {
  const rows = graded.filter((r) => r.observed && r.last);
  const by = (src) => brierOf(rows, (r) => (src === 'consensus' ? r.last.rain : r.last.by?.[src]));
  const base = rows.length ? rows.filter((r) => r.observed.wet).length / rows.length : null;
  const nfl = graded.filter((r) => r.sport === 'nfl' && r.observed?.wet && !r.observed?.snow && Number.isFinite(r.vs_total));
  let wetTotals = null;
  if (nfl.length) {
    const d = nfl.map((r) => r.vs_total), m = d.reduce((a, b) => a + b, 0) / d.length;
    const sd = d.length > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (d.length - 1)) : null;
    const u = d.filter((x) => x < 0).length, o = d.filter((x) => x > 0).length;
    wetTotals = { games: d.length, avg_vs_total: r2(m), se: sd ? r2(sd / Math.sqrt(d.length)) : null, under_pct: u + o ? Math.round(1000 * u / (u + o)) / 10 : null,
      verdict: d.length < rules.verdictMin ? `too few (${d.length} of ${rules.verdictMin})` : m < 0 && sd && m / (sd / Math.sqrt(d.length)) <= -1 ? 'under, like the history' : 'no clear under yet' };
  }
  return {
    games: rows.length, wet_games: rows.filter((r) => r.observed.wet).length,
    base_rate: base == null ? null : Math.round(base * 100),
    brier: { consensus: by('consensus'), 'open-meteo': by('open-meteo'), nws: by('nws'), models: by('models'), always_base: base == null ? null : { n: rows.length, brier: r3(base * (1 - base)) } },
    nfl_rain_vs_total: wetTotals,
  };
}

// ---- the scan ---------------------------------------------------------------------------

const HOSTS = /^https:\/\/(api\.open-meteo\.com|geocoding-api\.open-meteo\.com|api\.weather\.gov|api\.elections\.kalshi\.com|gamma-api\.polymarket\.com)\//;
// JSON over HTTPS to the five weather hosts only; follows a redirect (the
// Weather Service normalizes coordinates with one), 10 s, size cap.
export async function weatherJson(url, fetchImpl, { headers = {}, max = 12 * 1024 * 1024 } = {}) {
  if (!HOSTS.test(url)) throw new Error('host not allowed');
  const res = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(10000), redirect: 'follow' });
  if (!res.ok) throw Object.assign(new Error('provider unavailable'), { status: res.status });
  const text = await res.text();
  if (text.length > max) throw new Error('provider response too large');
  return JSON.parse(text);
}
const NWS_HEADERS = { 'User-Agent': 'sports-weather-reader/1.0', Accept: 'application/geo+json' };
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const dueEvery = (hrs, rules) => (rules.refresh.find(([min]) => hrs >= min) || [0, 1])[1];

// A deep copy: the scan reads `prior` through the shared read cache
// (lib/sports/read-cache.mjs, 2026-12-18), which hands back a deep-frozen
// record, and this pass edits games, grid points and history in place.
function freshRecord(sport, prior) {
  const p = prior && typeof prior === 'object' ? structuredClone(prior) : {};
  return {
    schema_version: 1, version: WEATHER_RULES.version, sport,
    games: { ...(p.games || {}) }, places: { ...(p.places || {}) }, nws_points: { ...(p.nws_points || {}) }, markets: { ...(p.markets || {}) },
    graded: Array.isArray(p.graded) ? p.graded.slice() : [], summary: p.summary || null, reads: p.reads || null, updated_at: p.updated_at || null,
  };
}

// One sport's pass. `upcoming`: stored scheduled games ahead; `recent`:
// stored games that started in the last two days (any status); `fetchImpl`:
// fetch. Returns { rec, stats }. Never throws for a provider failure.
export async function trackWeather({ sport, upcoming = [], recent = [], prior = null, fetchImpl = globalThis.fetch, now = Date.now(), clock = Date.now, rules = WEATHER_RULES } = {}) {
  const rec = freshRecord(sport, prior);
  const t0 = clock(), late = () => clock() - t0 > rules.budgetMs;
  const stats = { tracked: 0, indoors: 0, unknown: 0, read: 0, forecasts: 0, nws: 0, alerts: 0, markets: 0, observed: 0, graded: 0, failed: 0, geocoded: 0, skipped_budget: 0 };
  const get = async (url, headers) => { try { return await weatherJson(url, fetchImpl, { headers }); } catch { stats.failed++; return null; } };
  const nowIso = new Date(now).toISOString();

  // Soccer: look up the cities this pass needs (a miss is remembered a week).
  if (sport === 'soccer') {
    const keys = [...new Set(upcoming.map((g) => (g.venue_indoor === true ? null : placeKey(g))).filter((k) => k && (!rec.places[k] || (rec.places[k].miss && now - Date.parse(rec.places[k].at || 0) > 7 * 86400e3))))];
    for (const key of keys.slice(0, rules.geocodeMax)) {
      if (late()) { stats.skipped_budget++; break; }
      const [city, country] = key.split('|');
      const body = await get('https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({ name: city, count: '10', language: 'en', format: 'json' }));
      if (!body) continue;
      const p = placeFromSearch(body, country);
      rec.places[key] = p ? { ...p, at: nowIso } : { miss: true, at: nowIso };
      stats.geocoded++;
    }
  }

  // Which games need a forecast read now.
  const ahead = (rules.hoursAhead[sport] || 72) * HOUR;
  const want = [];
  for (const g of upcoming) {
    const start = Date.parse(g.start_utc);
    if (!(start > now - HOUR && start < now + ahead)) continue;
    const site = siteFor(sport, g, rec.places);
    const prev = rec.games[g.game_id];
    if (site.skip) {
      if (site.skip === 'indoors') stats.indoors++; else stats.unknown++;
      if (prev) delete rec.games[g.game_id];
      continue;
    }
    stats.tracked++;
    const entry = rec.games[g.game_id] = {
      ...(prev || {}), game_id: g.game_id, sport, ...(g.league ? { league: g.league } : {}), start_utc: g.start_utc, home_team: g.home_team, away_team: g.away_team,
      venue: g.venue || site.name || null, site: { lat: r3(site.lat), lon: r3(site.lon), how: site.how, roof: site.roof, us: site.us },
      ...(g.lines?.total ? { total_line: g.lines.total } : {}),
    };
    const hrs = (start - now) / HOUR;
    const due = !entry.read_at || now - Date.parse(entry.read_at) >= dueEvery(hrs, rules) * HOUR - 10 * 60e3;
    if (due) want.push({ g, entry, site, start, hrs });
  }
  want.sort((a, b) => a.start - b.start);
  const reading = want.slice(0, rules.maxSites);
  stats.skipped_budget += want.length - reading.length;

  // Open-Meteo: one request per group of sites, four models each.
  const blocks = new Map();
  for (let i = 0; i < reading.length; i += rules.sitesPerRequest) {
    if (late()) { stats.skipped_budget += reading.length - i; break; }
    const part = reading.slice(i, i + rules.sitesPerRequest);
    const body = await get(forecastUrl(part.map((x) => x.site)));
    if (!body) continue;
    const list = Array.isArray(body) ? body : [body];
    part.forEach((x, j) => { if (list[j]) blocks.set(x.g.game_id, list[j]); });
    stats.forecasts++;
  }

  // The Weather Service: grid point (kept 30 days), hourly forecast, alerts.
  let nwsCalls = 0;
  const nwsPoint = async (site) => {
    const key = `${fmtLat(site.lat)},${fmtLat(site.lon)}`;
    const p = rec.nws_points[key];
    if (p && !p.miss && now - Date.parse(p.at) < 30 * 86400e3) return p;
    if (p?.miss && now - Date.parse(p.at) < 7 * 86400e3) return null;
    if (nwsCalls >= rules.nwsMax || late()) return null;
    nwsCalls++;
    const body = await get(`https://api.weather.gov/points/${key}`, NWS_HEADERS);
    const pr = body?.properties;
    const hourly = typeof pr?.forecastHourly === 'string' && pr.forecastHourly.startsWith('https://api.weather.gov/') ? pr.forecastHourly : null;
    const stationsUrl = typeof pr?.observationStations === 'string' && pr.observationStations.startsWith('https://api.weather.gov/') ? pr.observationStations : null;
    rec.nws_points[key] = hourly ? { hourly, stations_url: stationsUrl, tz: pr.timeZone || null, at: nowIso } : { miss: true, at: nowIso };
    return hourly ? rec.nws_points[key] : null;
  };
  for (const x of reading) {
    const models = modelWindows(blocks.get(x.g.game_id), x.start);
    let nws = null, alerts = x.entry.alerts || [];
    if (x.site.us && nwsCalls < rules.nwsMax - 1 && !late()) {
      const p = await nwsPoint(x.site);
      if (p && x.hrs <= 156) {
        nwsCalls++;
        const hb = await get(p.hourly, NWS_HEADERS);
        nws = hb ? nwsWindow(hb, x.start) : null;
        if (nws) stats.nws++;
        if (x.hrs <= 72 && nwsCalls < rules.nwsMax) {
          nwsCalls++;
          const ab = await get(`https://api.weather.gov/alerts/active?point=${fmtLat(x.site.lat)},${fmtLat(x.site.lon)}`, NWS_HEADERS);
          if (ab) { alerts = nwsAlerts(ab, x.start); stats.alerts += alerts.length; }
        }
        if (p.tz) x.entry.tz = p.tz;
      }
    }
    if (!Object.keys(models).length && !nws) continue;
    const c = consensusOf(models, nws, rules);
    if (!c) continue;
    const e = x.entry;
    e.read_at = nowIso;
    e.now = c;
    e.models = models;
    e.nws = nws;
    e.alerts = alerts;
    if (!e.tz) { const city = nearestCity(x.site, 400); if (city) e.tz = city.tz; }
    const s = snap(c, nowIso);
    const hist = Array.isArray(e.history) ? e.history : [];
    if (changed(hist[hist.length - 1], s)) hist.push(s);
    e.history = hist.slice(-rules.historyMax);
    if (!e.first) e.first = s;
    if (x.hrs <= 24 && !e.t24) e.t24 = s;
    if (x.hrs > -0.25) e.last = s;
    // Day high and day rain chance for the market check.
    if (e.tz) {
      const block = blocks.get(x.g.game_id), day = localDateOf(x.start, e.tz);
      e.local_date = day;
      e.day = { high_f: dayHigh(block, day, e.tz), rain_chance: dayRainChance(block, day, e.tz) };
    }
    stats.read++;
  }

  // Prediction markets for games within two days (cached two hours a series).
  let mkt = 0;
  const marketRead = async (key, url, parse) => {
    const m = rec.markets[key];
    if (m && now - Date.parse(m.at) < rules.marketEveryHours * HOUR) return m.data;
    if (mkt >= rules.marketMax || late()) return m?.data || null;
    mkt++;
    const body = await get(url);
    if (!body) return m?.data || null;
    const data = parse(body);
    rec.markets[key] = { at: nowIso, data };
    stats.markets++;
    return data;
  };
  for (const [id, e] of Object.entries(rec.games)) {
    const start = Date.parse(e.start_utc);
    if (!(start > now && start < now + rules.marketHours * HOUR) || !e.site) continue;
    const city = nearestCity(e.site, rules.marketKm);
    if (!city) { e.markets = null; continue; }
    const day = localDateOf(start, city.tz);
    const out = { city: city.city, km: city.km, date: day };
    if (city.high) {
      const highs = await marketRead(`kalshi:${city.high}`, `${KALSHI}/events?series_ticker=${city.high}&status=open&with_nested_markets=true&limit=10`, kalshiHighs);
      if (highs?.[day]) out.kalshi_high = highs[day];
    }
    if (city.rainSeries) {
      const r = await marketRead(`kalshi:${city.rainSeries}`, `${KALSHI}/events?series_ticker=${city.rainSeries}&status=open&with_nested_markets=true&limit=10`, (b) => kalshiRain(b, city.city));
      if (r?.[day]?.[city.city.toLowerCase()]) out.kalshi_rain = r[day][city.city.toLowerCase()];
    }
    if (city.rain && !out.kalshi_rain) {
      const r = await marketRead('kalshi:KXRAIN', `${KALSHI}/events?series_ticker=KXRAIN&status=open&with_nested_markets=true&limit=10`, (b) => kalshiRain(b));
      if (r?.[day]?.[city.city.toLowerCase()]) out.kalshi_rain = r[day][city.city.toLowerCase()];
    }
    if (city.pm) {
      const slug = pmSlug(city.pm, day);
      const h = await marketRead(`pm:${slug}`, `https://gamma-api.polymarket.com/events?slug=${slug}`, pmHigh);
      if (h) out.polymarket_high = h;
    }
    e.markets = out.kalshi_high || out.kalshi_rain || out.polymarket_high ? out : null;
    if (e.markets && e.markets.date && e.local_date !== e.markets.date && e.tz !== city.tz) e.markets.note = 'the market settles on the city\'s own day';
  }
  // Drop market reads no game needs any more.
  for (const [k, m] of Object.entries(rec.markets)) if (now - Date.parse(m.at) > 3 * 86400e3) delete rec.markets[k];

  // What fell: games that started 4 to 40 hours ago.
  const recentById = new Map(recent.map((g) => [g.game_id, g]));
  const toObserve = Object.values(rec.games).filter((e) => { const s = Date.parse(e.start_utc); return !e.observed && now >= s + rules.observeAfterHours * HOUR && now <= s + rules.observeUntilHours * HOUR; });
  const obsBlocks = new Map();
  for (let i = 0; i < toObserve.length; i += rules.sitesPerRequest) {
    if (late()) break;
    const part = toObserve.slice(i, i + rules.sitesPerRequest);
    const body = await get(forecastUrl(part.map((e) => e.site), { models: ['best_match'], past: true }));
    const list = body ? (Array.isArray(body) ? body : [body]) : [];
    part.forEach((e, j) => { if (list[j]) obsBlocks.set(e.game_id, list[j]); });
  }
  for (const e of toObserve) {
    const start = Date.parse(e.start_utc);
    let station = null;
    if (e.site?.us && nwsCalls < rules.nwsMax - 1 && !late()) {
      const p = await nwsPoint(e.site);
      if (p?.stations_url) {
        if (!p.station) {
          nwsCalls++;
          const sb = await get(p.stations_url, NWS_HEADERS);
          const id = sb?.features?.[0]?.properties?.stationIdentifier;
          if (typeof id === 'string' && /^[A-Z0-9]{3,6}$/.test(id)) p.station = id;
        }
        if (p.station && nwsCalls < rules.nwsMax) {
          nwsCalls++;
          const ob = await get(`https://api.weather.gov/stations/${p.station}/observations?` + new URLSearchParams({ start: new Date(start - HOUR).toISOString(), end: new Date(start + 4 * HOUR).toISOString() }), NWS_HEADERS);
          station = ob ? observedFromNws(ob, start) : null;
        }
      }
    }
    const model = observedFromModel(obsBlocks.get(e.game_id), start);
    const best = station || model;
    if (!best) continue;
    e.observed = { ...best, ...(station && model ? { analysis: { wet: model.wet, precip_in: model.precip_in, wind_mph: model.wind_mph } } : {}), at: nowIso };
    stats.observed++;
  }

  // Grade finished games that have both a forecast and an observation.
  const gradedIds = new Set(rec.graded.map((r) => r.game_id));
  for (const e of Object.values(rec.games)) {
    if (!e.observed || gradedIds.has(e.game_id)) continue;
    const g = recentById.get(e.game_id);
    if (!g || g.status !== 'final') continue;
    const total = Number.isFinite(g.home_score) && Number.isFinite(g.away_score) ? g.home_score + g.away_score : null;
    const line = num(g.lines?.total) ?? num(e.total_line);
    rec.graded.push({
      game_id: e.game_id, sport, ...(e.league ? { league: e.league } : {}), start_utc: e.start_utc, home_team: e.home_team, away_team: e.away_team, venue: e.venue,
      t24: e.t24 || null, last: e.last || null,
      observed: { wet: e.observed.wet, snow: e.observed.snow, precip_in: e.observed.precip_in, wind_mph: e.observed.wind_mph, src: e.observed.src },
      ...(Number.isFinite(total) ? { final_total: total } : {}), ...(Number.isFinite(line) ? { total_line: line } : {}),
      ...(Number.isFinite(total) && Number.isFinite(line) ? { vs_total: r1(total - line) } : {}),
    });
    gradedIds.add(e.game_id);
    stats.graded++;
  }
  rec.graded = rec.graded.slice(-rules.gradedMax);
  rec.summary = gradeSummary(rec.graded, rules);

  // Forget games long past (their graded row stays).
  for (const [id, e] of Object.entries(rec.games)) if (Date.parse(e.start_utc) < now - rules.keepDays * 86400e3) delete rec.games[id];
  rec.reads = { at: nowIso, ...stats };
  rec.updated_at = nowIso;
  return { rec, stats };
}

export function weatherTrackLine(stats) {
  if (!stats) return 'weather unavailable';
  return `weather: ${stats.tracked} outdoor games tracked (${stats.read} read now, ${stats.forecasts} forecast requests, ${stats.nws} Weather Service windows, ${stats.alerts} alerts, ${stats.markets} market reads); ${stats.indoors} indoors, ${stats.unknown} with no place; ${stats.observed} observed, ${stats.graded} graded; ${stats.failed} failed requests${stats.geocoded ? `, ${stats.geocoded} places looked up` : ''}${stats.skipped_budget ? `, ${stats.skipped_budget} left for the next scan` : ''}`;
}
