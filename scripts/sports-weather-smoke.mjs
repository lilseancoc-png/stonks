// Game-day weather smoke (lib/sports/weather-track.mjs, 2026-12-11). Offline:
// made-up replies from Open-Meteo (four models), the Weather Service (grid
// point, hourly forecast, alerts, station observations), Kalshi and
// Polymarket. Checks where each game is played, the game window, the
// consensus of the sources, the market reads, the cadence, what fell, the
// grading and the wiring. Run by sports-best-bets-smoke.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  trackWeather, weatherTrackLine, weatherOn, siteFor, placeFromSearch, forecastUrl, modelWindows, nwsWindow, nwsAlerts, consensusOf,
  kalshiDate, kalshiHighs, kalshiRain, pmHigh, pmLabelBucket, pmSlug, nearestCity, observedFromNws, observedFromModel, gradeSummary, weatherJson,
  WEATHER_RULES, WEATHER_SPORTS, MLB_PARKS,
} from '../lib/sports/weather-track.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import {
  gameConditions, teamSplits, leagueSplits, playerSplits, weatherIndex, SPLIT_RULES, weatherTotal, gameWeatherView, weatherTag, weatherView, focusOf, rowsForPlayers,
} from '../lib/sports/weather-splits.mjs';
import { packRows } from '../lib/sports/rows.mjs';
import { tagWeather } from '../lib/sports/best-bets.mjs';
import { attachWeatherTags } from '../lib/sports/weather-splits.mjs';
import { deepFreeze } from '../lib/sports/read-cache.mjs';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const HOUR = 3600e3;

const NOW = Date.parse('2026-12-12T12:00:00Z');
const KICK = Date.parse('2026-12-13T18:00:00Z'); // KC at CIN, Sunday 1 PM ET
const NYG = Date.parse('2026-12-13T21:25:00Z');
const PAST = Date.parse('2026-12-11T18:00:00Z'); // a game 18 hours ago

// ---- where games are played
const cin = { game_id: '2026_15_kc_cin', sport: 'nfl', start_utc: new Date(KICK).toISOString(), status: 'scheduled', home_team: 'cin', away_team: 'kc', venue: 'Paycor Stadium', roof: 'outdoors', lines: { total: 47.5, home_margin: -2.5 } };
const nyg = { game_id: '2026_15_phi_nyg', sport: 'nfl', start_utc: new Date(NYG).toISOString(), status: 'scheduled', home_team: 'nyg', away_team: 'phi', venue: 'MetLife Stadium', roof: 'outdoors', lines: { total: 41.5 } };
const det = { game_id: '2026_15_gb_det', sport: 'nfl', start_utc: new Date(KICK).toISOString(), status: 'scheduled', home_team: 'det', away_team: 'gb', venue: 'Ford Field', roof: 'dome' };
const s = siteFor('nfl', cin);
ok(s.lat === 39.0955 && s.lon === -84.5161 && s.us && s.roof === 'open', 'NFL: the home stadium, in the US');
eq([siteFor('nfl', det).skip, siteFor('nfl', { ...cin, roof: undefined }).skip, siteFor('nfl', { ...cin, roof: 'open' }).roof], ['indoors', 'unknown', 'retractable (open)'], 'NFL: domes skipped, an open roof tracked');
ok(siteFor('nfl', { ...cin, neutral: true, venue: 'Allianz Arena', home_team: 'kc' }).us === false, 'NFL: a game abroad is read without the Weather Service');
eq([siteFor('mlb', { home_team: 'tb' }).skip, siteFor('mlb', { home_team: 'nyy' }).roof, siteFor('mlb', { home_team: 'tor' }).us, siteFor('mlb', { home_team: 'nyy', venue: 'London Stadium' }).skip, siteFor('mlb', { home_team: 'tb', venue: 'George M. Steinbrenner Field' }).roof], ['indoors', 'open', false, 'away-site', 'open'], 'MLB: dome, open park, Toronto off the Weather Service, games abroad, the Rays at Steinbrenner');
ok(Object.keys(MLB_PARKS).length === 30, 'MLB: all 30 parks');
const sg = { game_id: 'eng1', start_utc: new Date(KICK).toISOString(), home_team: 'ars', away_team: 'che', venue: 'Emirates Stadium', venue_city: 'London', venue_country: 'England' };
eq([siteFor('soccer', sg).skip, siteFor('soccer', sg).place], ['needs-place', 'london|england'], 'soccer: the city is looked up first');
const lon = placeFromSearch({ results: [{ name: 'London', latitude: 42.98, longitude: -81.23, country_code: 'CA', population: 400000 }, { name: 'London', latitude: 51.50853, longitude: -0.12574, country_code: 'GB', population: 8961989 }] }, 'England');
eq(lon, { lat: 51.509, lon: -0.126, name: 'London', cc: 'GB' }, 'soccer: the place in the game’s own country');
ok(siteFor('soccer', sg, { 'london|england': lon }).us === false && siteFor('soccer', { ...sg, venue_indoor: true }).skip === 'indoors', 'soccer: a looked-up city; an indoor ground skipped');

// ---- the forecasts
const URL0 = forecastUrl([s]);
ok(/latitude=39\.0955/.test(URL0) && /models=best_match%2Cgfs_seamless%2Cecmwf_ifs025%2Cicon_seamless/.test(URL0) && /timezone=GMT/.test(URL0) && /forecast_days=8/.test(URL0), 'Open-Meteo: one URL, four models, GMT');
ok(/past_days=2/.test(forecastUrl([s], { models: ['best_match'], past: true })), 'Open-Meteo: the past hours for what fell');
// A block from 2026-12-11 00:00Z hourly for 10 days. The European model has
// heavy rain in the window, the others some.
const T0 = Date.parse('2026-12-11T00:00:00Z');
const hours = Array.from({ length: 240 }, (_, i) => new Date(T0 + i * HOUR).toISOString().slice(0, 16));
const inWin = (t) => t >= KICK - HOUR && t <= KICK + 3 * HOUR;
const inWinNyg = (t) => t >= NYG - HOUR && t <= NYG + 3 * HOUR;
const MODELS = { best_match: [0.04, 70, 61], gfs_seamless: [0.02, null, 61], ecmwf_ifs025: [0.12, null, 63], icon_seamless: [0.0, null, 3] };
function block(win, { wind = 12, temp = 41, past = false } = {}) {
  const h = { time: hours };
  for (const [m, [pr, pop, code]] of Object.entries(MODELS)) {
    const at = (fn) => hours.map((t) => fn(Date.parse(t + 'Z')));
    h[`temperature_2m_${m}`] = at((t) => (inWin(t) ? temp : temp + 6));
    h[`apparent_temperature_${m}`] = at(() => temp - 6);
    h[`precipitation_probability_${m}`] = at((t) => (pop == null ? null : win(t) ? pop : 10));
    h[`precipitation_${m}`] = at((t) => (win(t) ? pr : 0));
    h[`snowfall_${m}`] = at(() => 0);
    h[`wind_speed_10m_${m}`] = at((t) => (win(t) ? wind + (m === 'gfs_seamless' ? 4 : 0) : 5));
    h[`wind_gusts_10m_${m}`] = at((t) => (win(t) ? wind + 12 : 8));
    h[`weather_code_${m}`] = at((t) => (win(t) ? code : 3));
  }
  if (past) { // one model asked: unsuffixed
    const b = {}; for (const [k, v] of Object.entries(h)) b[k.replace(/_best_match$/, '')] = v;
    return { hourly: b };
  }
  return { latitude: 39.1, longitude: -84.5, hourly: h };
}
const W = modelWindows(block(inWin), KICK);
ok(Object.keys(W).length === 4 && W.best_match.precip_in === 0.2 && W.ecmwf_ifs025.precip_in === 0.6 && W.icon_seamless.precip_in === 0 && W.best_match.pop === 70 && W.gfs_seamless.wind_mph === 16, 'window: an hour before to three after, summed rain, the worst wind, per model');
ok(W.best_match.temp_f === 41 && W.best_match.code === 61, 'window: the kickoff hour’s temperature');

// The Weather Service.
const periods = hours.slice(0, 160).map((t) => { const at = Date.parse(t + 'Z'); return { startTime: new Date(at).toISOString(), temperature: inWin(at) ? 40 : 46, temperatureUnit: 'F', probabilityOfPrecipitation: { value: inWin(at) ? 80 : 15 }, windSpeed: inWin(at) ? '10 to 15 mph' : '5 mph', shortForecast: inWin(at) ? 'Rain Showers Likely' : 'Mostly Cloudy' }; });
const N = nwsWindow({ properties: { periods } }, KICK);
eq(N, { pop: 80, temp_f: 40, wind_mph: 15, short: 'Rain Showers Likely', worst: 'Rain Showers Likely' }, 'Weather Service: the window’s chance, wind and words');
const alerts = { features: [
  { properties: { event: 'Flood Watch', severity: 'Moderate', headline: 'Flood Watch until Sunday evening', onset: '2026-12-13T12:00:00Z', ends: '2026-12-14T00:00:00Z' } },
  { properties: { event: 'Frost Advisory', severity: 'Minor', onset: '2026-12-15T06:00:00Z', ends: '2026-12-15T14:00:00Z' } },
] };
eq(nwsAlerts(alerts, KICK).map((a) => a.event), ['Flood Watch'], 'Weather Service: only alerts over the game window');

// One consensus.
const C = consensusOf(W, N);
ok(C.rain_chance === Math.round((70 + 80 + 75) / 3) && C.sources.rain.length === 3 && C.sources.models === 4, 'consensus: the best-match chance, the Weather Service and the share of models with rain');
ok(C.precip_in === 0.15 && C.wind_mph === 12 && C.temp_f === 41 && C.condition === 'rain', 'consensus: median amount, wind and temperature');
ok(C.flags.wet && !C.flags.snow && !C.flags.windy && C.level === 'notable' && C.agreement === 'agree', 'consensus: a wet game, sources agree');
const D = consensusOf({ ...W, best_match: { ...W.best_match, pop: 10 } }, { ...N, pop: 90 });
ok(D.spread.rain === 80 && D.agreement === 'split', 'consensus: sources far apart are marked split');
const snowy = consensusOf({ best_match: { temp_f: 25, feels_f: 14, wind_mph: 22, gust_mph: 36, pop: 90, precip_in: 0.3, snow_in: 3, code: 75 } }, null);
ok(snowy.flags.snow && !snowy.flags.wet && snowy.flags.windy && snowy.flags.cold && snowy.level === 'heavy', 'consensus: snow, wind and cold; heavy');

// ---- the markets
eq([kalshiDate('KXHIGHNY-26DEC13'), kalshiDate('KXRAINDNYC-261213'), kalshiDate('KXHIGHNY'), kalshiDate('KXHIGHNY-26XYZ13')], ['2026-12-13', '2026-12-13', null, null], 'Kalshi: dates from the event ticker');
const kHigh = { events: [{ event_ticker: 'KXHIGHNY-26DEC13', markets: [
  { strike_type: 'less', cap_strike: 38, yes_bid_dollars: '0.04', yes_ask_dollars: '0.06' },
  { strike_type: 'between', floor_strike: 38, cap_strike: 39, yes_bid_dollars: '0.10', yes_ask_dollars: '0.12' },
  { strike_type: 'between', floor_strike: 40, cap_strike: 41, yes_bid_dollars: '0.40', yes_ask_dollars: '0.44' },
  { strike_type: 'between', floor_strike: 42, cap_strike: 43, yes_bid_dollars: '0.30', yes_ask_dollars: '0.34' },
  { strike_type: 'greater', floor_strike: 43, yes_bid_dollars: '0.08', yes_ask_dollars: '0.10' },
] }] };
const kh = kalshiHighs(kHigh)['2026-12-13'];
ok(kh && kh.median === 40.5 && kh.buckets === 5 && kh.unit === 'F' && kh.mean > 40 && kh.mean < 42, 'Kalshi: the daily-high ladder’s median and mean: ' + JSON.stringify(kh));
const kRainNyc = { events: [{ event_ticker: 'KXRAINDNYC-261213', markets: [{ ticker: 'KXRAINDNYC-261213-T0.5', floor_strike: 0.5, yes_bid: 20, yes_ask: 24 }, { ticker: 'KXRAINDNYC-261213-T0', floor_strike: 0, yes_bid_dollars: '0.66', yes_ask_dollars: '0.70' }] }] };
eq(kalshiRain(kRainNyc, 'New York')['2026-12-13']['new york'], { chance: 68, ticker: 'KXRAINDNYC-261213-T0' }, 'Kalshi: one city’s rain ladder, "any rain" is the lowest strike');
const kRain = { events: [{ event_ticker: 'KXRAIN-26DEC13', markets: [{ ticker: 'KXRAIN-26DEC13-CHI', yes_sub_title: 'Chicago', yes_bid_dollars: '0.30', yes_ask_dollars: '0.34' }, { ticker: 'KXRAIN-26DEC13-ZZZ', yes_sub_title: 'Somewhere', yes_bid_dollars: '0.5', yes_ask_dollars: '0.6' }] }] };
eq(kalshiRain(kRain)['2026-12-13'], { chicago: { chance: 32, ticker: 'KXRAIN-26DEC13-CHI' } }, 'Kalshi: the multi-city rain market, cities we know only');
eq([pmLabelBucket('39°F or below'), pmLabelBucket('48-49°F'), pmLabelBucket('50°F or higher'), pmLabelBucket('12°C')], [{ v: 38, unit: 'F' }, { v: 48.5, unit: 'F' }, { v: 51, unit: 'F' }, { v: 12, unit: 'C' }], 'Polymarket: bucket labels');
const pm = pmHigh([{ slug: pmSlug('nyc', '2026-12-13'), markets: [
  { groupItemTitle: '37°F or below', bestBid: 0.02, bestAsk: 0.04 }, { groupItemTitle: '38-39°F', bestBid: 0.12, bestAsk: 0.14 },
  { groupItemTitle: '40-41°F', bestBid: 0.45, bestAsk: 0.47 }, { groupItemTitle: '42-43°F', outcomePrices: '["0.3","0.7"]' }, { groupItemTitle: '44°F or higher', bestBid: 0.05, bestAsk: 0.07, closed: true },
] }]);
ok(pm && pm.median_f === 40.5 && pm.buckets === 4 && pm.slug === 'highest-temperature-in-nyc-on-december-13-2026', 'Polymarket: the daily-high ladder, closed buckets left out');
ok(pmHigh([{ markets: [{ groupItemTitle: '9°C', bestBid: 0.3, bestAsk: 0.32 }, { groupItemTitle: '10°C', bestBid: 0.4, bestAsk: 0.42 }, { groupItemTitle: '11°C', bestBid: 0.2, bestAsk: 0.22 }] }]).median_f === 50, 'Polymarket: Celsius ladders in °F');
eq([nearestCity(siteFor('nfl', nyg))?.city, nearestCity(s), nearestCity(siteFor('nfl', { ...cin, home_team: 'chi', venue: 'Soldier Field' }))?.city], ['New York', null, 'Chicago'], 'markets: the nearest market city within 45 km; none for Cincinnati');

// ---- the scan, offline
const calls = [];
const respond = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const stationObs = (wet) => ({ features: [0, 1, 2, 3].map((i) => ({ properties: { timestamp: new Date(PAST + i * HOUR).toISOString(), textDescription: wet && i ? 'Light Rain' : 'Cloudy', precipitationLastHour: { value: wet && i ? 2.54 : 0 }, windSpeed: { value: 16.09 }, temperature: { value: 5 } } })) });
function fakeFetch(url) {
  calls.push(url);
  const u = new URL(url);
  if (u.host === 'api.open-meteo.com') {
    if (u.searchParams.get('past_days')) return respond(block(() => false, { past: true }));
    const lats = u.searchParams.get('latitude').split(',');
    return respond(lats.map((lat) => (lat === '39.0955' ? block(inWin) : block(inWinNyg, { wind: 20 }))));
  }
  if (u.host === 'api.weather.gov') {
    if (u.pathname.startsWith('/points/')) return respond({ properties: { forecastHourly: 'https://api.weather.gov/gridpoints/ILN/30,40/forecast/hourly', observationStations: 'https://api.weather.gov/gridpoints/ILN/30,40/stations', timeZone: 'America/New_York' } });
    if (u.pathname.endsWith('/forecast/hourly')) return respond({ properties: { periods } });
    if (u.pathname === '/alerts/active') return respond(alerts);
    if (u.pathname.endsWith('/stations')) return respond({ features: [{ properties: { stationIdentifier: 'KLUK' } }] });
    if (u.pathname.startsWith('/stations/KLUK/observations')) return respond(stationObs(true));
  }
  if (u.host === 'api.elections.kalshi.com') {
    const series = u.searchParams.get('series_ticker');
    if (series === 'KXHIGHNY') return respond(kHigh);
    if (series === 'KXRAINDNYC') return respond(kRainNyc);
    return respond({ events: [] });
  }
  if (u.host === 'gamma-api.polymarket.com') return respond([{ slug: u.searchParams.get('slug'), markets: [{ groupItemTitle: '39°F or below', bestBid: 0.1, bestAsk: 0.12 }, { groupItemTitle: '40-41°F', bestBid: 0.5, bestAsk: 0.52 }, { groupItemTitle: '42°F or higher', bestBid: 0.3, bestAsk: 0.32 }] }]);
  return respond({}, 404);
}
// A game played 18 hours ago, tracked by an earlier scan.
const prior = { schema_version: 1, sport: 'nfl', games: { '2026_15_den_cle': { game_id: '2026_15_den_cle', sport: 'nfl', start_utc: new Date(PAST).toISOString(), home_team: 'cle', away_team: 'den', venue: 'Huntington Bank Field', site: { lat: 41.506, lon: -81.7, how: 'stadium', roof: 'open', us: true }, total_line: 38.5, read_at: new Date(PAST - HOUR).toISOString(), last: { at: new Date(PAST - HOUR).toISOString(), rain: 70, precip: 0.15, wind: 14, temp: 39, by: { 'open-meteo': 60, nws: 80, models: 70 } }, t24: { at: new Date(PAST - 24 * HOUR).toISOString(), rain: 55, by: { 'open-meteo': 50, nws: 60 } } } }, graded: [] };
const recent = [{ game_id: '2026_15_den_cle', status: 'final', home_score: 13, away_score: 10, lines: { total: 38.5 } }];
const { rec, stats } = await trackWeather({ sport: 'nfl', upcoming: [cin, nyg, det], recent, prior, fetchImpl: async (u) => fakeFetch(u), now: NOW });
ok(stats.tracked === 2 && stats.indoors === 1 && stats.read === 2 && stats.forecasts === 1 && stats.failed === 0, 'scan: two outdoor games read in one forecast request, the dome skipped: ' + JSON.stringify(stats));
const G = rec.games['2026_15_kc_cin'];
ok(G.now.rain_chance === 75 && G.now.flags.wet && G.nws.pop === 80 && G.alerts[0].event === 'Flood Watch' && G.tz === 'America/New_York' && G.local_date === '2026-12-13', 'scan: KC at CIN read as a wet game with the Flood Watch');
ok(G.first && G.history.length === 1 && !G.t24 && G.last && G.total_line === 47.5 && G.markets === null, 'scan: the first read kept; no market near Cincinnati');
ok(G.day.high_f === 47 && G.day.rain_chance === 70, 'scan: the local day’s high and rain chance for the market check');
const NY = rec.games['2026_15_phi_nyg'];
ok(NY.markets?.city === 'New York' && NY.markets.kalshi_high.median === 40.5 && NY.markets.kalshi_rain.chance === 68 && NY.markets.polymarket_high.median_f === 40.5 && NY.now.flags.windy, 'scan: the New York markets beside MetLife; a windy game: ' + JSON.stringify(NY.markets));
ok(stats.markets === 3 && !calls.some((u) => /series_ticker=KXRAIN&/.test(u)), 'scan: Kalshi high, the NYC rain ladder and Polymarket; the multi-city market only when the city has no ladder of its own');
const P = rec.games['2026_15_den_cle'];
ok(P.observed?.src === 'nws-station' && P.observed.wet && P.observed.precip_in === 0.3 && P.observed.wind_mph === 10 && P.observed.analysis && stats.observed === 1, 'scan: what fell at the station after the game');
ok(rec.graded.length === 1 && rec.graded[0].vs_total === -15.5 && rec.graded[0].observed.wet && stats.graded === 1, 'scan: the game graded against the closing total');
ok(rec.summary.games === 1 && rec.summary.brier.consensus.brier === 0.09 && rec.summary.brier.nws.brier === 0.04 && /too few \(1 of 30\)/.test(rec.summary.nfl_rain_vs_total.verdict), 'scan: each source’s rain chance graded; no verdict from one game: ' + JSON.stringify(rec.summary.brier));
ok(calls.every((u) => /^https:\/\/(api\.open-meteo\.com|api\.weather\.gov|api\.elections\.kalshi\.com|gamma-api\.polymarket\.com)\//.test(u)), 'scan: free public hosts only');
ok(!JSON.stringify(rec).match(/@|ericz|mingstreet/i), 'scan: nothing personal stored');

// The next scan an hour later: nothing due a day and a half out (every 4 h),
// points cached, no new request but the observation is done.
calls.length = 0;
const two = await trackWeather({ sport: 'nfl', upcoming: [cin, nyg], recent, prior: rec, fetchImpl: async (u) => fakeFetch(u), now: NOW + HOUR });
ok(two.stats.read === 0 && calls.filter((u) => /open-meteo|weather\.gov\/gridpoints/.test(u)).length === 0 && two.rec.graded.length === 1, 'cadence: nothing re-read inside its window, a graded game not graded twice');
// Seven hours before: due every 2 hours; the read a day before is frozen.
calls.length = 0;
const three = await trackWeather({ sport: 'nfl', upcoming: [cin, nyg], recent, prior: two.rec, fetchImpl: async (u) => fakeFetch(u), now: KICK - 20 * HOUR });
ok(three.stats.read === 2 && three.rec.games['2026_15_kc_cin'].t24 && !calls.some((u) => /\/points\//.test(u)), 'cadence: re-read inside a day, the day-before read frozen, grid points cached');
// The scan reads the prior record through the shared read cache, which hands
// back a deep-frozen copy (lib/sports/read-cache.mjs, 2026-12-18). The pass
// must not edit it in place: on Dec 18 every NFL and soccer pass failed with
// "object is not extensible".
const frozenPrior = deepFreeze(structuredClone(two.rec));
const fromFrozen = await trackWeather({ sport: 'nfl', upcoming: [cin, nyg], recent, prior: frozenPrior, fetchImpl: async (u) => fakeFetch(u), now: KICK - 20 * HOUR });
const laterFrozen = await trackWeather({ sport: 'nfl', upcoming: [], recent, prior: deepFreeze(structuredClone(fromFrozen.rec)), fetchImpl: async (u) => fakeFetch(u), now: KICK + 6 * HOUR });
ok(laterFrozen.stats.failed === 0 && Object.keys(laterFrozen.rec.games).length >= 1, 'a frozen prior record: observing and grading after the game also copy');
ok(fromFrozen.stats.read === 2 && fromFrozen.rec.games['2026_15_kc_cin'].t24 && Object.isFrozen(frozenPrior.games['2026_15_kc_cin']) && !frozenPrior.games['2026_15_kc_cin'].t24, 'a frozen prior record (the shared read cache) is copied, not edited');
// Five days on: forgotten, the graded row stays.
const later = await trackWeather({ sport: 'nfl', upcoming: [], recent: [], prior: three.rec, fetchImpl: async (u) => fakeFetch(u), now: NOW + 6 * 86400e3 });
ok(!Object.keys(later.rec.games).length && later.rec.graded.length === 1, 'old games forgotten, graded rows kept');

// Failures never throw; a provider error counts as failed.
const bad = await trackWeather({ sport: 'nfl', upcoming: [cin], prior: null, fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' }), now: NOW });
ok(bad.stats.failed >= 1 && bad.stats.read === 0 && bad.rec.games['2026_15_kc_cin'] && !bad.rec.games['2026_15_kc_cin'].now, 'a provider outage: nothing read, nothing thrown');
await assert.rejects(weatherJson('https://example.com/x', fakeFetch), /host not allowed/);
passed++;

// Soccer: the city looked up once, then read.
calls.length = 0;
const geo = async (u) => (u.startsWith('https://geocoding-api.open-meteo.com/') ? (calls.push(u), respond({ results: [{ name: 'London', latitude: 51.50853, longitude: -0.12574, country_code: 'GB', population: 8961989 }] })) : fakeFetch(u));
const soc = await trackWeather({ sport: 'soccer', upcoming: [sg], prior: null, fetchImpl: geo, now: NOW });
ok(soc.stats.geocoded === 1 && soc.rec.places['london|england'].cc === 'GB' && soc.stats.read === 1 && !calls.some((u) => /weather\.gov/.test(u)), 'soccer: the place looked up, the game read without the Weather Service');

// What fell from Open-Meteo's own analysis when there is no station.
const mo = observedFromModel(block(inWin, { past: true }), KICK);
ok(mo.src === 'open-meteo-analysis' && mo.wet && mo.precip_in === 0.16, 'what fell: Open-Meteo’s past hours');
ok(observedFromNws({ features: [] }, KICK) === null, 'what fell: too few station reports, no read');
ok(gradeSummary(Array.from({ length: 40 }, (_, i) => ({ sport: 'nfl', observed: { wet: true }, last: { rain: 80 }, vs_total: i % 4 ? -4 : 2 }))).nfl_rain_vs_total.verdict === 'under, like the history', 'grading: a verdict from 30 wet NFL games');

// ---- team and player weather splits (lib/sports/weather-splits.mjs)
const LAB = { covered: { 2025: 18, 2026: 14 }, games: { '2025_10_kc_cin': ['r', 12, 45], '2025_12_cin_buf': ['s', 18, 28], '2025_14_cin_cle': ['d', 20, 30], '2026_03_cin_pit': ['u', null, null] } };
const fin = (id, season, home, away, hs, as, lines = null, roof = 'outdoors') => ({ game_id: id, sport: 'nfl', season, week: Number(id.slice(5, 7)), status: 'final', home_team: home, away_team: away, home_score: hs, away_score: as, roof, ...(lines ? { lines } : {}), start_utc: `${season}-11-01T18:00:00.000Z` });
const past = [
  fin('2025_05_cin_den', 2025, 'den', 'cin', 24, 27, { total: 44, home_margin: 2 }),
  fin('2025_07_cin_det', 2025, 'det', 'cin', 31, 20, { total: 50 }, 'dome'),
  fin('2025_10_kc_cin', 2025, 'cin', 'kc', 17, 13, { total: 47, home_margin: -3 }),
  fin('2025_12_cin_buf', 2025, 'buf', 'cin', 24, 10, { total: 44, home_margin: 6 }),
  fin('2025_14_cin_cle', 2025, 'cle', 'cin', 17, 20, { total: 38, home_margin: -1 }),
  fin('2026_03_cin_pit', 2026, 'pit', 'cin', 20, 23, { total: 42 }),
  fin('2026_15_cin_bal', 2026, 'bal', 'cin', 30, 3, { total: 50 }),
  fin('2026_16_cin_mia', 2026, 'mia', 'cin', 21, 14),
  cin,
];
const IDX = new Map([['2026_16_cin_mia', { wet: true, snow: false, precip_in: 0.2, wind_mph: 16, temp_f: 70, src: 'nws-station' }]]);
eq([gameConditions('nfl', past[2], IDX, LAB).tags, gameConditions('nfl', past[3], IDX, LAB).tags, gameConditions('nfl', past[4], IDX, LAB).tags], [['rain'], ['snow', 'wind', 'cold'], ['wind', 'cold']], 'conditions: nflverse kickoff rain, snow, wind 15+, 32°F or colder');
ok(gameConditions('nfl', past[0], IDX, LAB).normal && gameConditions('nfl', past[1], IDX, LAB).where === 'indoors', 'conditions: an unlisted outdoor game inside the weeks read was normal; a dome is indoors');
const unread = [gameConditions('nfl', past[5], IDX, LAB), gameConditions('nfl', past[6], IDX, LAB)];
ok(unread.every((c) => !c.normal && !c.tags.length), 'conditions: no weather text, or past the last week read, says nothing');
eq(gameConditions('nfl', past[7], IDX, LAB).tags, ['rain', 'wind'], 'conditions: newer games from what the tracker saw fall');
eq([gameConditions('mlb', { weather: { condition: 'Drizzle', temp_f: 48, wind_mph: 12, wind: 'out' } }).tags, gameConditions('mlb', { weather: { dome: true } }).where, gameConditions('mlb', { weather: { condition: 'Sunny', temp_f: 72, wind_mph: 6, wind: 'in' } }).normal, gameConditions('soccer', { game_id: 'x' }).where],
  [['rain', 'wind_out', 'cold'], 'indoors', true, 'unknown'], 'conditions: MLB from the posted ballpark weather; soccer only when tracked');
const TS = teamSplits({ sport: 'nfl', games: past, team: 'cin', idx: IDX, labels: LAB });
ok(TS.games === 6 && TS.seasons === '2025-2026', 'team: six games with a weather read (the unread and the unplayed left out): ' + JSON.stringify([TS.games, TS.seasons]));
eq(TS.splits.normal, { label: 'Normal outdoor games', games: 1, record: '1-0', win_pct: 100, points_for: 27, points_against: 24, total: 51, vs_closing_total: 7, over_under: '1-0', lined: 1, ats: '1-0', few: true }, 'team: the normal games');
eq([TS.splits.rain.games, TS.splits.rain.record, TS.splits.rain.points_for, TS.splits.rain.vs_closing_total, TS.splits.rain.over_under, TS.splits.rain.ats], [2, '1-1', 15.5, -17, '0-1', '1-0'], 'team: rain games, totals and spreads only where lined');
eq([TS.splits.snow.record, TS.splits.snow.ats, TS.splits.wind.games, TS.splits.wind.record, TS.splits.cold.record, TS.splits.indoors.games], ['0-1', '0-1', 3, '1-2', '1-1', 1], 'team: snow, wind, cold, indoors');
ok(SPLIT_RULES.fewGames === 5 && TS.splits.wind.few && TS.splits.snow.few && /2026 files carry no wind/.test(TS.note), 'team: under 5 games marked few (a 3-game split is noise); the note names the 2026 gap');
const TS5 = teamSplits({ sport: 'nfl', games: past.concat([15, 16].map((wk) => fin(`2025_${wk}_x${wk}_cin`, 2025, 'cin', 'x' + wk, 20, 17, { total: 44 }))), team: 'cin', idx: IDX, labels: { ...LAB, games: { ...LAB.games, '2025_15_x15_cin': ['d', 18, 50], '2025_16_x16_cin': ['d', 19, 55] } } });
ok(TS5.splits.wind.games === 5 && !TS5.splits.wind.few, 'team: 5 games is not marked few: ' + JSON.stringify(TS5.splits.wind));
const LS = leagueSplits({ sport: 'nfl', games: past, idx: IDX, labels: LAB });
ok(LS.rain.games === 2 && LS.rain.avg_total === 32.5 && LS.normal.home_win_pct === 0 && LS.indoors.games === 1, 'league: every stored game by weather');
const qb = (id, season, date, py, comp) => ({ player_id: 'q1', game_id: id, date, team: 'cin', opponent: 'x', home: false, played: true, position: 'QB', week: Number(id.slice(5, 7)), season, stats: { passing_yards: py, completions: comp } });
const qbRows = [qb('2025_05_cin_den', 2025, '2025-10-05', 300, 25), qb('2025_07_cin_det', 2025, '2025-10-19', 280, 24), qb('2025_10_kc_cin', 2025, '2025-11-09', 210, 18), qb('2025_12_cin_buf', 2025, '2025-11-23', 150, 14),
  qb('2025_14_cin_cle', 2025, '2025-12-07', 240, 20), qb('2026_03_cin_pit', 2026, '2026-09-20', 400, 30), qb('2026_16_cin_mia', 2026, '2026-12-06', 230, 19), { ...qb('2026_15_cin_bal', 2026, '2026-11-29', 0, 0), played: false }];
const byId = new Map(past.map((g) => [g.game_id, g]));
const PS = playerSplits({ sport: 'nfl', rows: qbRows, gamesById: byId, idx: IDX, labels: LAB });
eq([PS.position, PS.stats[0], PS.splits.normal.avg.passing_yards, PS.splits.rain.avg.passing_yards, PS.splits.rain.vs_normal.passing_yards, PS.splits.snow.vs_normal.passing_yards, PS.splits.wind.avg.passing_yards, PS.splits.cold.vs_normal.completions, PS.splits.indoors.avg.passing_yards],
  ['QB', 'passing_yards', 300, 220, -80, -150, 206.7, -8, 280], 'player: averages by weather beside his normal games (DNP and unread games left out)');
ok(PS.splits.rain.few && PS.splits.wind.few && PS.seasons === '2025-2026', 'player: small samples marked');
const packed = { ...packRows(qbRows.concat([{ ...qb('2025_05_cin_den', 2025, '2025-10-05', 1, 1), player_id: 'w9', position: 'WR' }])), sport: 'nfl', season: 2025 };
ok(rowsForPlayers(packed, new Set(['q1'])).length === 8 && rowsForPlayers(packed, new Set(['w9']))[0].season === 2025, 'player: packed rows filtered before unpacking');

// One game's view: the tracked KC at CIN read.
const wt = weatherTotal(47.5, 75);
ok(wt.adjusted_total === 45.4 && wt.move === -2.1 && wt.shift_if_rain === -2.75 && /not a pick/.test(wt.note) && weatherTotal(47.5, 20) === null && weatherTotal(null, 80) === null, 'weather total: the measured rain shift times the chance, only from 30%');
const V = gameWeatherView({ sport: 'nfl', game: cin, rec, now: NOW });
ok(V.state === 'ok' && V.forecast.rain_chance === 75 && V.sources.length >= 2 && V.alerts[0].event === 'Flood Watch' && V.weather_total.adjusted_total === 45.4, 'view: KC at CIN wet with the Flood Watch and a weather-adjusted total');
ok(V.read.some((l) => /^Rain: 205 outdoor games/.test(l)) && V.read.some((l) => /Weather Service alert: Flood Watch/.test(l)) && V.read.some((l) => /do not read weather/.test(l)), 'view: the measured rain history in plain words: ' + V.read.join(' | '));
ok(V.links.weather_service === 'https://forecast.weather.gov/MapClick.php?lat=39.096&lon=-84.516' && /windy\.com/.test(V.links.windy) && V.trend.first && V.trend.changes >= 1, 'view: links to the Weather Service and Windy, the forecast trend');
eq(focusOf(V), ['rain'], 'view: what to compare (rain)');
const T = weatherTag(V);
ok(T && /^rain 75%/.test(T.text) && /Flood Watch/.test(T.text) && T.adjusted_total === 45.4, 'tag: a short weather tag for the board and best bets');
ok(gameWeatherView({ sport: 'nfl', game: det, rec, now: NOW }).state === 'indoors' && gameWeatherView({ sport: 'nba', game: { game_id: 'n1' } }).state === 'indoors', 'view: domes and the NBA are indoors');
ok(gameWeatherView({ sport: 'nfl', game: { ...cin, game_id: '2026_17_kc_cin', start_utc: new Date(KICK + 14 * 86400e3).toISOString() }, rec, now: NOW }).state === 'none', 'view: an outdoor game not read yet says when it will be');
const GV = gameWeatherView({ sport: 'nfl', game: { game_id: '2026_15_den_cle', roof: 'outdoors' }, rec: later.rec, now: NOW + 6 * 86400e3 });
ok(GV.state === 'graded' && GV.observed.wet && GV.vs_total === -15.5 && GV.read.some((l) => /What fell: rain \(0\.3 in\)/.test(l)), 'view: a finished game shows what fell and the total');
ok(weatherIndex(later.rec).get('2026_15_den_cle')?.wet === true, 'index: graded games feed the splits');

// The whole read through a store (what the route and the MCP call).
const store = new Map([
  ['weather|', rec], ['games|2025', { games: past.filter((g) => g.season === 2025) }], ['games|2026', { games: past.filter((g) => (g.season || 2026) === 2026) }],
  ['player-games|2025', { ...packRows(qbRows.filter((r) => r.season === 2025)), sport: 'nfl', season: 2025 }],
  ['player-games|2026', { ...packRows(qbRows.filter((r) => r.season === 2026)), sport: 'nfl', season: 2026 }],
  ['players|', { players: [{ player_id: 'q1', name: 'Joe Test', team: 'cin', position: 'QB' }] }],
]);
const load = async (kind, { season } = {}) => { const v = store.get(`${kind}|${season ?? ''}`); if (!v) throw new Error('missing'); return v; };
const WG = await weatherView({ load, sport: 'nfl', gameId: '2026_15_kc_cin', seasons: [2025, 2026], now: NOW, labels: LAB });
ok(WG.state === 'ok' && WG.weather.forecast.rain_chance === 75 && WG.focus[0] === 'rain' && WG.teams[1].team === 'cin' && WG.teams[1].splits.rain.games === 1, 'read: one game with both teams’ splits (the Miami game untracked here)');
ok(WG.players.cin?.[0]?.name === 'Joe Test' && WG.players.cin[0].splits.rain.vs_normal.passing_yards === -90 && !WG.players.kc, 'read: the key players’ splits (QB first)');
ok(WG.measured.rain_test.games === 172 && WG.measured.precip.rain.games === 205 && /National Weather Service/.test(WG.sources_note), 'read: the measured 2010-2026 table rides along');
const WT = await weatherView({ load, sport: 'nfl', team: 'cin', seasons: [2025, 2026], now: NOW, labels: LAB });
const WP = await weatherView({ load, sport: 'nfl', playerId: 'q1', seasons: [2025, 2026], now: NOW, labels: LAB });
const WS = await weatherView({ load, sport: 'nfl', seasons: [2025, 2026], now: NOW, labels: LAB });
ok(WT.team.splits.wind.games === 2 && WP.player.name === 'Joe Test' && WP.player.splits.snow.avg.passing_yards === 150, 'read: by team and by player');
ok(WS.tracked === 2 && WS.games[0].level && WS.games.every((g) => g.tag || g.forecast) && WS.games.some((g) => g.game_id === '2026_15_kc_cin' && g.weather_total?.adjusted_total === 45.4), 'read: the slate, worst weather first: ' + JSON.stringify(WS.games.map((g) => [g.game_id, g.level])));
ok((await weatherView({ load, sport: 'nfl', gameId: 'nope', seasons: [2025, 2026], labels: LAB })).state === 'not_found' && (await weatherView({ load, sport: 'nfl', team: 'zzz', seasons: [2025, 2026], labels: LAB })).state === 'not_found', 'read: unknown game or team');

// ---- switch and wiring
ok(weatherOn({}) && !weatherOn({ SPORTS_WEATHER: '0' }) && WEATHER_SPORTS.join() === 'nfl,mlb,soccer', 'switch: on unless 0; NFL, MLB, soccer');
ok(sportsKey('weather', { sport: 'nfl' }) === '_stonks/sports/v1/nfl/weather.json', 'stored in <sport>/weather.json');
ok(WEATHER_RULES.models.length === 4 && WEATHER_RULES.version === 'weather-track-1', 'four models');
ok(/weatherTrackLine/.test(weatherTrackLine.toString()) || typeof weatherTrackLine(stats) === 'string', 'the log line');
ok(!/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(read('../lib/sports/weather-track.mjs')), 'no contact address in the User-Agent');

// Tags on the board and Best bets: context only, never a rank change.
{
  const byGame = new Map([[cin.game_id, cin], [det.game_id, det]]);
  const out = { lists: { total: [{ game_id: cin.game_id, list: 'total', kind: 'total', rank: 1, why: ['Books: under.'] }], player: [{ game_id: cin.game_id, list: 'player', rank: 2 }, { game_id: det.game_id, list: 'player', rank: 3 }] } };
  const n = tagWeather(out, { sport: 'nfl', byGame, weatherRec: rec, now: NOW });
  const [tot] = out.lists.total, [p1, p2] = out.lists.player;
  ok(n === 2 && /^rain 75%/.test(tot.weather.text) && tot.why.length === 2 && /weather-adjusted total is 45\.4/.test(tot.why[1]) && /See the game.s Weather/.test(p1.why[0]) && !p2.weather, 'best bets: the outdoor game tagged with a why line, the dome left alone: ' + JSON.stringify(tot.why));
  ok(tot.rank === 1 && p1.rank === 2, 'best bets: the tag changes no rank');
  const view = { games: [{ game_id: cin.game_id, ...cin }, { game_id: det.game_id, ...det }] };
  attachWeatherTags(view, rec, { sport: 'nfl', now: NOW });
  ok(/^rain 75%/.test(view.games[0].weather?.text) && !view.games[1].weather && view.weather?.tagged === 1, 'board: tracked games carry the tag: ' + JSON.stringify(view.weather));
  attachWeatherTags(view, null, { sport: 'nfl', now: NOW });
  ok(view.games.length === 2, 'board: no record, nothing breaks');
}
// Wiring: the switch, the scan, the route, the readable store, the MCP and the page.
{
  const src = (rel) => read(rel);
  ok(/key: "SPORTS_WEATHER", scope: "site"/.test(src('../lib/owner-settings.mjs')) && /SPORTS_WEATHER: "0"/.test(src('../lib/owner-settings.mjs')), 'switch: an Owner Settings live site switch');
  ok(/"SPORTS_WEATHER"/.test(src('../sports/api/auth/[action].js')), 'switch: synced into the request env');
  const scan = src('./refresh-sports-props.mjs');
  ok(/'SPORTS_WEATHER'/.test(scan) && /readWeatherFor/.test(scan) && scan.indexOf('readWeatherFor') < scan.lastIndexOf('bestBets'), 'scan: the props scan reads weather before Best bets');
  const http = src('../lib/sports/http.mjs');
  ok(/GET_OPS = new Set\([^)]*'weather'/.test(http) && /LEAGUE_OPS = new Set\([^)]*'weather'/.test(http) && /attachWeatherTags\(view/.test(http), 'route: op weather and the props board tags');
  ok(/weather/.test(src('../lib/sports/read.mjs')) && /weatherOn\(env\)/.test(src('../lib/sports/read.mjs')), 'route: the game view carries weather behind the switch');
  ok(/\|weather\|/.test(src('../lib/mcp/read-only-store.mjs')), 'MCP: weather.json is readable');
  const more = src('../lib/mcp/sports-more-tools.mjs');
  ok(/"sports_weather"/.test(more) && /weather_tracked/.test(more), 'MCP: sports_weather and the game day reads the tracked record');
  ok(/weatherRec/.test(src('../lib/sports/best-bets.mjs')) && /WEATHER:/.test(src('../lib/mcp/sports-books-tools.mjs')), 'MCP: Best bets carry weather');
  const client = src('./render/sports-client.mjs');
  ok(/weatherGameHtml\(lg\)/.test(client) && /\['weather', 'Weather'\]/.test(client) && /wxTagHtml\(p\.weather\)/.test(client), 'page: game panel, player Weather tab, Best bets tag');
}

console.log(`sports-weather smoke: ${passed} checks passed`);
