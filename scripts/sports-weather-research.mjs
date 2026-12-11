// scripts/sports-weather-research.mjs — the measured weather table behind the
// Sports weather reads (lib/sports/weather.mjs, lib/sports/weather-track.mjs):
// how far NFL final totals landed from the closing total by game-time wind and
// temperature, outdoor and open-roof games since 2010, from nflverse's
// schedule file (games.csv: total, total_line, roof, temp, wind). Aggregates
// only.
//
// Rain and snow (2026-12-11): the schedule keeps no precipitation, so with
// `--pbp DIR` the script also reads nflverse's play-by-play files
// (play_by_play_<season>.csv.gz, 2010 on), whose `weather` column carries the
// kickoff weather text ("Rain, Temp: 45° F, Wind: 12 mph"). Each outdoor game
// is called dry, rain, snow, maybe (a chance) or unknown from that text, and
// the script measures (1) the final total against the closing total by kind,
// (2) a walk-forward test of a rain shift (fit on earlier seasons only, scored
// on each later season by squared error against the closing total, clustered
// by week) and (3) team stats in rain and snow against the two teams' own
// season averages. It is the weather the stadium reported at kickoff, not a
// forecast, so the live reads use it as context, not as a model input.
//
//   curl -L -o /tmp/games.csv https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv
//   for y in $(seq 2010 2025); do curl -L -o /tmp/pbp/play_by_play_$y.csv.gz \
//     https://github.com/nflverse/nflverse-data/releases/download/pbp/play_by_play_$y.csv.gz; done
//   node --max-old-space-size=4096 scripts/sports-weather-research.mjs /tmp/games.csv --pbp /tmp/pbp
//
// Writes research/sports/weather/nfl-totals.json and the same table as
// lib/sports/weather-nfl-totals.mjs (a module, so Vercel packs it with the
// MCP function). No AI, run by hand.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { csvColumns } from '../lib/sports/csv.mjs';

const FROM = 2010;
const file = process.argv[2];
const pbpAt = process.argv.indexOf('--pbp'), pbpDir = pbpAt > 0 ? process.argv[pbpAt + 1] : null;
if (!file || (pbpAt > 0 && !pbpDir)) { console.error('usage: node scripts/sports-weather-research.mjs <games.csv> [--pbp DIR]'); process.exit(1); }
const lines = readFileSync(file, 'utf8').trim().split('\n');
const head = lines[0].split(','), ix = Object.fromEntries(head.map((k, i) => [k, i]));
for (const k of ['season', 'result', 'total', 'total_line', 'roof', 'temp', 'wind']) if (!(k in ix)) throw new Error('missing column ' + k);
const rows = lines.slice(1).map((l) => l.split(',')).filter((r) => +r[ix.season] >= FROM && r[ix.result] !== '' && r[ix.total_line] !== '' && r[ix.total] !== '');
const outdoor = rows.filter((r) => /^(outdoors|open)$/.test(r[ix.roof]));
const r2 = (x) => Math.round(x * 100) / 100;
function stat(list) {
  const d = list.map((r) => +r[ix.total] - +r[ix.total_line]), n = d.length;
  if (n < 2) return { games: n };
  const m = d.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
  const under = list.filter((r) => +r[ix.total] < +r[ix.total_line]).length, over = list.filter((r) => +r[ix.total] > +r[ix.total_line]).length;
  return { games: n, avg_vs_total: r2(m), se: r2(sd / Math.sqrt(n)), under_pct: Math.round(1000 * under / (under + over)) / 10 };
}
const band = (col, edges, label) => edges.map(([min, max]) => ({ min, max, label: label(min, max), ...stat(outdoor.filter((r) => r[ix[col]] !== '' && +r[ix[col]] >= min && +r[ix[col]] < max)) }));
const out = {
  version: pbpDir ? 'nfl-weather-totals-2' : 'nfl-weather-totals-1', source: 'nflverse schedules games.csv (game-time temp and wind; total vs total_line)', from: FROM,
  seasons: [...new Set(rows.map((r) => +r[ix.season]))].sort().join('-').replace(/^(\d+).*-(\d+)$/, '$1-$2'),
  note: 'avg_vs_total = final total minus the closing total; under_pct over games that did not push. The schedule has no precipitation.',
  all: stat(rows), indoors: stat(rows.filter((r) => /^(dome|closed)$/.test(r[ix.roof]))), outdoors: stat(outdoor),
  wind: band('wind', [[0, 10], [10, 15], [15, 20], [20, 99]], (a, b) => (b >= 99 ? `wind of ${a} mph or more` : a === 0 ? `wind under ${b} mph` : `${a} to ${b} mph wind`)),
  temp: band('temp', [[-60, 32], [32, 50], [50, 80], [80, 130]], (a, b) => (a < -50 ? `temperatures below ${b}°F` : b >= 130 ? `temperatures of ${a}°F or more` : `temperatures from ${a} to ${b}°F`)),
};
// ---- rain and snow from the play-by-play kickoff weather text ----
const NOT_WET = /no chance|0% chance|\b(10|20)% chance/i;
const RAIN_RE = /\b(rain|rainy|showers?|drizzle|thunder|storms?|wet)\b/i;
const SNOW_RE = /\b(snow|flurries|sleet|blizzard)\b/i;
const MAYBE_RE = /chance|possible|expected|likely|after \d|ending/i;
// The kickoff text → dry | rain | snow | maybe | unknown (the part before "Temp:").
export function kickoffKind(text) {
  const w = String(text || '').split('Temp:')[0];
  if (NOT_WET.test(w)) return 'dry';
  if (SNOW_RE.test(w)) return /chance of snow/i.test(w) ? 'maybe' : 'snow';
  if (RAIN_RE.test(w)) {
    if (/likely/i.test(w) && !/chance/i.test(w)) return 'rain';
    return MAYBE_RE.test(w) ? 'maybe' : 'rain';
  }
  return w.trim() ? 'dry' : 'unknown';
}
const PBP_COLS = ['game_id', 'season', 'week', 'home_team', 'away_team', 'roof', 'temp', 'wind', 'weather', 'total_line', 'home_score', 'away_score', 'play_type',
  'pass_attempt', 'sack', 'complete_pass', 'passing_yards', 'interception', 'rush_attempt', 'rushing_yards', 'fumble_lost', 'field_goal_attempt',
  'field_goal_result', 'kick_distance', 'extra_point_attempt', 'extra_point_result'];
const STAT_KEYS = ['pass_yds', 'comp', 'pass_att', 'rush_att', 'rush_yds', 'fum_lost', 'ints', 'fga', 'fgm', 'fg_long_att', 'fg_long_made', 'plays', 'punts'];
function pbpGames(path) {
  const games = new Map(), num = (v) => { const x = Number.parseFloat(v); return Number.isFinite(x) ? x : 0; };
  for (const p of csvColumns(gunzipSync(readFileSync(path)).toString('utf8'), PBP_COLS)) {
    let g = games.get(p.game_id);
    if (!g) {
      g = { game_id: p.game_id, season: +p.season, week: +p.week, home_team: p.home_team, away_team: p.away_team, roof: p.roof, temp: p.temp, wind: p.wind, weather: p.weather,
        total_line: p.total_line, home_score: p.home_score, away_score: p.away_score, xpa: 0, xpm: 0 };
      for (const k of STAT_KEYS) g[k] = 0;
      games.set(p.game_id, g);
    }
    if (!g.weather && p.weather) g.weather = p.weather;
    if (p.play_type === 'pass' || p.play_type === 'run') g.plays++;
    if (num(p.pass_attempt) === 1 && num(p.sack) === 0) { g.pass_att++; g.comp += num(p.complete_pass); g.pass_yds += num(p.passing_yards); g.ints += num(p.interception); }
    if (num(p.rush_attempt) === 1) { g.rush_att++; g.rush_yds += num(p.rushing_yards); }
    g.fum_lost += num(p.fumble_lost);
    if (num(p.field_goal_attempt) === 1) {
      const made = p.field_goal_result === 'made' ? 1 : 0;
      g.fga++; g.fgm += made;
      if (num(p.kick_distance) >= 40) { g.fg_long_att++; g.fg_long_made += made; }
    }
    if (num(p.extra_point_attempt) === 1) { g.xpa++; g.xpm += p.extra_point_result === 'good' ? 1 : 0; }
    if (p.play_type === 'punt') g.punts++;
  }
  return [...games.values()];
}
function precipStudy(dir) {
  const seasons = [];
  for (let y = FROM; y <= 2100; y++) { if (existsSync(`${dir}/play_by_play_${y}.csv.gz`)) seasons.push(y); else if (y > FROM + 1 && !existsSync(`${dir}/play_by_play_${y + 1}.csv.gz`)) break; }
  const all = seasons.flatMap((y) => { const g = pbpGames(`${dir}/play_by_play_${y}.csv.gz`); console.log(`play-by-play ${y}: ${g.length} games`); return g; });
  const fnum = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const G = [];
  for (const g of all) {
    if (!/^(outdoors|open)$/.test(g.roof)) continue;
    const tl = fnum(g.total_line), hs = fnum(g.home_score), as = fnum(g.away_score);
    if (tl == null || hs == null || as == null) continue;
    G.push({ ...g, kind: kickoffKind(g.weather), d: hs + as - tl, tl, wind_n: fnum(g.wind) });
  }
  const st = (list) => {
    const d = list.map((g) => g.d), n = d.length;
    if (n < 2) return { games: n };
    const m = d.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
    const u = list.filter((g) => g.d < 0).length, o = list.filter((g) => g.d > 0).length;
    return { games: n, avg_vs_total: r2(m), se: r2(sd / Math.sqrt(n)), under_pct: Math.round(1000 * u / Math.max(1, u + o)) / 10 };
  };
  const of = (k, f = () => true) => G.filter((g) => g.kind === k && f(g));
  const meanTl = (k) => { const l = of(k); return l.length ? r2(l.reduce((a, g) => a + g.tl, 0) / l.length) : null; };
  const mid = 2017;
  const precip = {
    source: 'nflverse play-by-play weather column (kickoff weather text)', seasons: `${seasons[0]}-${seasons.at(-1)}`,
    rule: 'rain = rain / showers / drizzle / thunder / storms in the kickoff text; snow = snow / flurries / sleet; a "chance" or "possible" reads maybe; "no chance" or a 10-20% chance reads dry',
    dry: st(of('dry')), rain: st(of('rain')), snow: st(of('snow')), maybe: st(of('maybe')), unknown: st(of('unknown')),
    rain_early: { seasons: `${seasons[0]}-${mid}`, ...st(of('rain', (g) => g.season <= mid)) }, rain_late: { seasons: `${mid + 1}-${seasons.at(-1)}`, ...st(of('rain', (g) => g.season > mid)) },
    rain_wind10: st(of('rain', (g) => (g.wind_n || 0) >= 10)), rain_calm: st(of('rain', (g) => (g.wind_n || 0) < 10)), dry_wind15: st(of('dry', (g) => (g.wind_n || 0) >= 15)),
    closing_total_avg: { dry: meanTl('dry'), rain: meanTl('rain'), snow: meanTl('snow') },
  };
  // A shift fit on `train` (wet minus dry, shrunk n/(n+50)) scored on `test`
  // by squared error against the closing total, summed by week (clustered t).
  const shiftOf = (train, kinds) => {
    const wet = train.filter((g) => kinds.includes(g.kind)), dry = train.filter((g) => g.kind === 'dry');
    if (!wet.length || !dry.length) return null;
    return (wet.reduce((a, g) => a + g.d, 0) / wet.length - dry.reduce((a, g) => a + g.d, 0) / dry.length) * wet.length / (wet.length + 50);
  };
  const score = (pairs) => {
    const weeks = new Map(); let n = 0, tot = 0;
    for (const [g, shift] of pairs) { const k = g.season + '-' + g.week, v = (g.d - shift) ** 2 - g.d ** 2; weeks.set(k, (weeks.get(k) || 0) + v); n++; tot += v; }
    const vals = [...weeks.values()], m = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = vals.length > 1 ? Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / (vals.length - 1)) : 0;
    return { games: n, mse_change_per_game: n ? r2(tot / n) : null, clustered_t: sd ? r2(m / (sd / Math.sqrt(vals.length))) : null };
  };
  const holdout = (train, test, kinds, label) => { const s = shiftOf(train, kinds); return { label, shift: r2(s), ...score(test.filter((g) => kinds.includes(g.kind)).map((g) => [g, s])) }; };
  const walk = (kinds) => {
    const pairs = [], shifts = [];
    for (const s of seasons.filter((y) => y >= FROM + 3)) {
      const shift = shiftOf(G.filter((g) => g.season < s), kinds);
      shifts.push({ season: s, shift: r2(shift) });
      for (const g of G) if (g.season === s && kinds.includes(g.kind)) pairs.push([g, shift]);
    }
    return { from: FROM + 3, ...score(pairs), shifts };
  };
  const early = G.filter((g) => g.season <= mid), late = G.filter((g) => g.season > mid), even = G.filter((g) => g.season % 2 === 0), odd = G.filter((g) => g.season % 2 === 1);
  const rainTest = {
    method: 'each season scored with a rain shift fit on earlier seasons only (rain games minus dry games, shrunk n/(n+50)); squared error against the closing total, summed by week; negative = closer to the final total',
    walk_forward: walk(['rain']), snow_walk_forward: walk(['snow']),
    halves: [holdout(early, late, ['rain'], 'early to late'), holdout(late, early, ['rain'], 'late to early'), holdout(even, odd, ['rain'], 'even to odd'), holdout(odd, even, ['rain'], 'odd to even')],
  };
  // Team stats: both teams together against the two teams' season averages in
  // their other games that season (any roof).
  const avg = new Map();
  for (const g of all) {
    if (fnum(g.home_score) == null) continue;
    for (const t of [g.home_team, g.away_team]) {
      const key = g.season + '|' + t; if (!avg.has(key)) avg.set(key, []);
      avg.get(key).push(g);
    }
  }
  const expect = (g, k) => {
    const v = [];
    for (const t of [g.home_team, g.away_team]) { const xs = (avg.get(g.season + '|' + t) || []).filter((x) => x.game_id !== g.game_id); if (xs.length) v.push(xs.reduce((a, x) => a + x[k], 0) / xs.length); }
    return v.length === 2 ? (v[0] + v[1]) / 2 : null;
  };
  const eff = (kind, k) => {
    const ds = []; for (const g of G) { if (g.kind !== kind) continue; const e = expect(g, k); if (e != null) ds.push(g[k] - e); }
    const n = ds.length, m = ds.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(ds.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
    return { n, mean: r2(m), se: r2(sd / Math.sqrt(n)) };
  };
  const rate = (kind, a, b) => { const l = of(kind), B = l.reduce((s, g) => s + g[b], 0); return B ? Math.round(1000 * l.reduce((s, g) => s + g[a], 0) / B) / 1000 : null; };
  const stats = {}, rates = {};
  for (const kind of ['dry', 'rain', 'snow']) {
    stats[kind] = Object.fromEntries(STAT_KEYS.map((k) => [k, eff(kind, k)]));
    rates[kind] = { comp_pct: rate(kind, 'comp', 'pass_att'), fg_pct: rate(kind, 'fgm', 'fga'), fg40_pct: rate(kind, 'fg_long_made', 'fg_long_att'), xp_pct: rate(kind, 'xpm', 'xpa') };
  }
  // Every finished outdoor game's kickoff weather, kept only when flagged.
  // `covered`: the last week read per season (an outdoor game up to it and
  // not listed was dry, under 15 mph and above 32°F); `no_wind`: seasons whose
  // files carry no wind or temperature (only rain and snow are known there).
  const labels = { version: 'nfl-kickoff-weather-2', source: 'nflverse play-by-play weather, temp and wind columns', seasons: precip.seasons, outdoor_games: 0, covered: {}, no_wind: [], games: {} };
  const windSeen = {};
  for (const g of all) {
    if (!/^(outdoors|open)$/.test(g.roof) || fnum(g.home_score) == null) continue;
    labels.outdoor_games++;
    labels.covered[g.season] = Math.max(labels.covered[g.season] || 0, g.week);
    const ws = windSeen[g.season] || (windSeen[g.season] = [0, 0]);
    ws[0]++; if (fnum(g.wind) != null) ws[1]++;
    const kind = kickoffKind(g.weather), wind = fnum(g.wind), temp = fnum(g.temp);
    if (['rain', 'snow', 'maybe', 'unknown'].includes(kind) || wind >= 15 || (temp != null && temp <= 32)) labels.games[String(g.game_id).toLowerCase().replace(/[^a-z0-9_]/g, '')] = [kind[0], wind, temp];
  }
  labels.no_wind = Object.entries(windSeen).filter(([, [n, w]]) => w < n / 2).map(([y]) => +y);
  return { labels, study: {
    precip, rain_test: rainTest, rain_shift: r2(shiftOf(G, ['rain'])),
    stats_note: 'both teams together against the two teams\' season averages in their other games; mean and standard error per game',
    stats, rates,
  } };
}

const study = pbpDir ? precipStudy(pbpDir) : null;
if (study) Object.assign(out, study.study);
mkdirSync('research/sports/weather', { recursive: true });
writeFileSync('research/sports/weather/nfl-totals.json', JSON.stringify(out, null, 2) + '\n');
writeFileSync('lib/sports/weather-nfl-totals.mjs', '// Generated by scripts/sports-weather-research.mjs; do not edit by hand.\n// Aggregates only (research/sports/weather/nfl-totals.json).\nexport default ' + JSON.stringify(out) + ';\n');
if (study) {
  writeFileSync('lib/sports/weather-nfl-games.mjs', '// Generated by scripts/sports-weather-research.mjs; do not edit by hand.\n' +
    '// Kickoff weather of past outdoor NFL games from nflverse play-by-play (public game facts):\n' +
    '// only games with rain, snow, a chance of either, no weather text, wind of 15 mph or more, or 32°F or colder.\n' +
    '// games[id] = [kind, wind_mph, temp_f]; kind r rain, s snow, m maybe, u no weather text, d dry. covered: last week read per season;\n' +
    '// no_wind: seasons with no wind or temperature in the files. Read by lib/sports/weather-splits.mjs.\n' +
    'export default ' + JSON.stringify(study.labels) + ';\n');
  console.log('kickoff weather labels:', Object.keys(study.labels.games).length, 'flagged games of', study.labels.outdoor_games, 'outdoor games');
}
console.log('outdoor games', out.outdoors.games, 'wind', out.wind.map((b) => b.label + ' ' + b.avg_vs_total + ' (' + b.games + ')').join('; '));
if (out.precip) {
  const p = out.precip;
  console.log('kickoff weather:', ['dry', 'rain', 'snow', 'maybe', 'unknown'].map((k) => `${k} ${p[k].games} (${p[k].avg_vs_total}, se ${p[k].se}, under ${p[k].under_pct}%)`).join('; '));
  console.log('rain early', p.rain_early.avg_vs_total, '(' + p.rain_early.games + ') late', p.rain_late.avg_vs_total, '(' + p.rain_late.games + '); rain & wind 10+', p.rain_wind10.avg_vs_total, '(' + p.rain_wind10.games + ')');
  const w = out.rain_test.walk_forward;
  console.log('rain walk-forward', w.games, 'games, squared error change', w.mse_change_per_game, 'a game, clustered t', w.clustered_t, '; shift now', out.rain_shift, '; snow', out.rain_test.snow_walk_forward.mse_change_per_game, 't', out.rain_test.snow_walk_forward.clustered_t);
  console.log('rain passing yards', out.stats.rain.pass_yds.mean, 'se', out.stats.rain.pass_yds.se, '; rush yards', out.stats.rain.rush_yds.mean, '; comp%', out.rates.rain.comp_pct, 'vs', out.rates.dry.comp_pct, '; FG%', out.rates.rain.fg_pct, 'vs', out.rates.dry.fg_pct);
}
