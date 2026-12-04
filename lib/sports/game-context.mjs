// Game context for MLB and soccer (2026-12-01, owner ask: "soccer and MLB
// like NBA and NFL: injuries, matchups, game variables, and why a line is
// good or not"). Pure helpers plus two small live reads, no AI and no key.
//
// MLB, from MLB's own free Stats API schedule (`hydrate=probablePitcher,
// lineups,weather`): each game's probable starting pitchers, the posted
// batting orders and the ballpark weather. Stored on the game records by the
// data job (lib/sports/mlb-statsapi.mjs) and read live for the next two days
// by the MCP (one cached request).
//   opp_starter    a hitter's game against the opposing starter: the
//                  starter's last 10 starts allowed per batter faced, for
//                  the pitching stat that matches the hitter's stat, over the
//                  league's (shrunk toward the league with 150 batters).
//   park           the ballpark's runs per game over the home team's runs per
//                  game on the road (both teams' runs), from earlier finals,
//                  shrunk toward 1 with 40 games.
//   weather        temperature (70°F = 0) and wind blowing out (+) or in (−);
//                  a dome or closed roof reads 0.
//   batting_order  the hitter's spot in the posted lineup (5th = 0, leadoff
//                  −1, 9th +1): earlier spots bat more often.
//   platoon        (2026-12-03) the hitter's batting side against the
//                  opposing starter's throwing hand: 1 when they are opposite
//                  (a left-handed hitter facing a right-hander), 0 when the
//                  same, centred on how often hitters of that side get the
//                  edge (the league's share of starts thrown right-handed).
//                  A switch hitter or an unknown hand reads nothing.
//   umpire         (2026-12-03) the plate umpire's strikeouts and walks per
//                  batter faced in his earlier games over the league's,
//                  shrunk toward the league with 30 games; strikeout and walk
//                  stats only. The live forecast reads his rates from the
//                  table the model stores at the refit.
// Soccer, from ESPN's free match summary: the posted starting eleven and the
// substitutes (about an hour before kickoff), read live by the MCP for a
// match starting within three hours. The model's `lineup` input then knows
// whether the player starts, as the NBA one does.
// Every factor is fitted and kept only where it beats leaving it out on later
// games (lib/sports/models.mjs buildModel); otherwise it is shown as context.

const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// ---- MLB ---------------------------------------------------------------------------

// A hitter's stat → the pitching stats that measure the same thing allowed
// (weights add the stats up per batter faced). Pitchers' own stats: none.
export const ALLOWED_FOR = Object.freeze({
  hits: { hits_allowed: 1 },
  total_bases: { hits_allowed: 1, home_runs_allowed: 2 },
  home_runs: { home_runs_allowed: 1 },
  runs: { hits_allowed: 1, walks_allowed: 1, home_runs_allowed: 2 },
  rbis: { hits_allowed: 1, walks_allowed: 1, home_runs_allowed: 2 },
  hits_runs_rbis: { hits_allowed: 1, walks_allowed: 1, home_runs_allowed: 2 },
  batter_strikeouts: { pitcher_strikeouts: 1 },
  walks: { walks_allowed: 1 },
});
const ALLOWED_STATS = ['hits_allowed', 'home_runs_allowed', 'walks_allowed', 'pitcher_strikeouts', 'earned_runs'];
export const STARTER_WINDOW = 10;     // a starter's last 10 starts
export const STARTER_SHRINK_BF = 150; // pulled toward the league with 150 batters faced
export const PARK_SHRINK = 40;        // park factor pulled toward 1 with 40 games
const PARK_MIN_GAMES = 10;

const isStart = (r) => r && r.played !== false && r.starter === true && (r.stats?.batters_faced ?? 0) > 0;

// A pitcher's last STARTER_WINDOW starts before a date (rows in any order):
// starts, batters faced and what he allowed. Null with fewer than 2 starts.
export function starterSums(rows, beforeDate = null) {
  const starts = (rows || []).filter((r) => isStart(r) && (!beforeDate || r.date < beforeDate))
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.game_id).localeCompare(String(a.game_id))).slice(0, STARTER_WINDOW);
  if (starts.length < 2) return null;
  const sums = Object.fromEntries(ALLOWED_STATS.map((k) => [k, 0]));
  let bf = 0;
  for (const r of starts) { bf += r.stats.batters_faced; for (const k of ALLOWED_STATS) sums[k] += r.stats[k] || 0; }
  return bf > 0 ? { starts: starts.length, bf, sums } : null;
}

// League rates allowed per batter faced by starters, from every start.
export function leagueStarterRates(rows) {
  const sums = Object.fromEntries(ALLOWED_STATS.map((k) => [k, 0]));
  let bf = 0;
  for (const r of rows || []) { if (!isStart(r)) continue; bf += r.stats.batters_faced; for (const k of ALLOWED_STATS) sums[k] += r.stats[k] || 0; }
  return bf >= 500 ? Object.fromEntries(ALLOWED_STATS.map((k) => [k, round(sums[k] / bf, 5)])) : null;
}

// The opposing starter's read for one hitter stat: his shrunk rate over the
// league's, as [rate / league − 1], or null.
export function oppStarterZ(stat, s, league) {
  const w = ALLOWED_FOR[stat];
  if (!w || !s || !league) return null;
  let own = 0, lg = 0;
  for (const [k, wt] of Object.entries(w)) {
    if (!(league[k] >= 0)) return null;
    own += wt * s.sums[k]; lg += wt * league[k];
  }
  if (!(lg > 0)) return null;
  const rate = (own + STARTER_SHRINK_BF * lg) / (s.bf + STARTER_SHRINK_BF);
  return [round(clamp(rate / lg - 1, -0.6, 0.8), 4)];
}

// Park factors from finished games in date order: for each game, the factor
// from the games before it (`byGame`), and the factor now for each park
// (`now`, keyed venue|home team). Both teams' runs, so a park that plays
// high reads above 1. A game without a venue is skipped.
export function parkFactors(games) {
  const finals = (games || []).filter((g) => g && g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score) && g.local_date)
    .sort((a, b) => a.local_date.localeCompare(b.local_date) || String(a.game_id).localeCompare(String(b.game_id)));
  const venue = new Map(), road = new Map(), byGame = new Map();
  let lgRuns = 0, lgGames = 0;
  const factorOf = (vk, team) => {
    const v = venue.get(vk), r = road.get(team);
    if (!v || v.n < PARK_MIN_GAMES || !r || r.n < PARK_MIN_GAMES || !(lgGames > 0)) return null;
    const lg = lgRuns / lgGames;
    const at = (v.runs + PARK_SHRINK * lg) / (v.n + PARK_SHRINK), away = (r.runs + PARK_SHRINK * lg) / (r.n + PARK_SHRINK);
    return away > 0 ? round(clamp(at / away, 0.7, 1.4), 3) : null;
  };
  for (const g of finals) {
    const vk = g.venue ? g.venue + '|' + g.home_team : null;
    if (vk) { const f = factorOf(vk, g.home_team); if (f != null) byGame.set(g.game_id, f); }
    const runs = g.home_score + g.away_score;
    lgRuns += runs; lgGames += 1;
    if (vk) { const v = venue.get(vk) || { runs: 0, n: 0 }; v.runs += runs; v.n += 1; venue.set(vk, v); }
    const r = road.get(g.away_team) || { runs: 0, n: 0 }; r.runs += runs; r.n += 1; road.set(g.away_team, r);
  }
  const now = new Map();
  for (const vk of venue.keys()) { const f = factorOf(vk, vk.split('|')[1]); if (f != null) now.set(vk, f); }
  return { byGame, now, league_runs_per_game: lgGames ? round(lgRuns / lgGames, 2) : null };
}
export const parkKey = (game) => (game?.venue && game?.home_team ? game.venue + '|' + game.home_team : null);

// MLB's weather block → { condition, temp_f, wind_mph, wind, dome }. The
// wind text reads like "8 mph, Out To CF", "5 mph, In From LF", "7 mph, L To
// R" or "0 mph, None".
export function parseWeather(w) {
  if (!w || typeof w !== 'object') return null;
  const condition = String(w.condition || '').slice(0, 40) || null;
  const temp = Number(w.temp);
  const windText = String(w.wind || '');
  const mph = Number((/(\d+)\s*mph/i.exec(windText) || [])[1]);
  const dir = /\bout\b/i.test(windText) ? 'out' : /\bin\b/i.test(windText) ? 'in' : mph > 0 ? 'cross' : 'none';
  const dome = /dome|roof closed/i.test(condition || '');
  if (!Number.isFinite(temp) && !dome) return null;
  return { condition, temp_f: Number.isFinite(temp) ? Math.round(temp) : null, wind_mph: Number.isFinite(mph) ? mph : null, wind: dir, dome };
}
export function weatherZ(w) {
  if (!w) return null;
  if (w.dome) return [0, 0];
  if (!Number.isFinite(w.temp_f)) return null;
  const wind = w.wind_mph > 0 ? (w.wind === 'out' ? 1 : w.wind === 'in' ? -1 : 0) * w.wind_mph : 0;
  return [round(clamp((w.temp_f - 70) / 20, -1.5, 1.5)), round(clamp(wind / 10, -2, 2))];
}
export const battingOrderZ = (spot) => (Number.isInteger(spot) && spot >= 1 && spot <= 9 ? [round((spot - 5) / 4)] : null);

// The hitter's spot (1-9) in his team's posted lineup, 0 when a lineup is
// posted without him, null when none is posted.
export function battingSpot(game, team, playerId) {
  const side = game?.home_team === team ? 'home' : game?.away_team === team ? 'away' : null;
  const list = side ? game?.lineups?.[side] : null;
  if (!Array.isArray(list) || list.length < 9) return null;
  const i = list.indexOf(String(playerId));
  return i >= 0 ? i + 1 : 0;
}
// Platoon: L / R for a pitcher, L / R / S for a hitter.
export const handOf = (v) => { const c = String(v || '').toUpperCase(); return c === 'L' || c === 'R' || c === 'S' ? c : null; };
export const PLATOON_MIN_STARTS = 200;
// Share of starts (with a known hand) thrown by right-handers, or null with
// fewer than 200 such starts.
export function rhpShare(rows) {
  let n = 0, r = 0;
  for (const x of rows || []) {
    if (!isStart(x)) continue;
    const h = handOf(x.throws);
    if (h !== 'L' && h !== 'R') continue;
    n++; if (h === 'R') r++;
  }
  return n >= PLATOON_MIN_STARTS ? round(r / n, 4) : null;
}
// { bats, vs } → [advantage − how often a hitter of that side has it], or
// null for a switch hitter, an unknown hand or no league share.
export function platoonZ(p, share) {
  const bats = handOf(p?.bats), vs = handOf(p?.vs);
  if (!(share > 0 && share < 1) || (bats !== 'L' && bats !== 'R') || (vs !== 'L' && vs !== 'R')) return null;
  const adv = bats !== vs ? 1 : 0;
  const expected = bats === 'L' ? share : 1 - share;
  return [round(adv - expected)];
}

// Plate umpire: strikeouts and walks per batter faced in his games.
export const UMPIRE_STATS = Object.freeze({ batter_strikeouts: 'k', pitcher_strikeouts: 'k', walks: 'bb', walks_allowed: 'bb' });
export const UMPIRE_SHRINK_GAMES = 30;
// Walk-forward umpire rates from stored pitching lines: Map game_id →
// { k, bb } per batter faced across both teams' pitchers (each game once).
export function gameRatesById(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const bf = r?.stats?.batters_faced;
    if (!(bf > 0) || r.played === false) continue;
    const g = by.get(r.game_id) || { bf: 0, k: 0, bb: 0 };
    g.bf += bf; g.k += r.stats.pitcher_strikeouts || 0; g.bb += r.stats.walks_allowed || 0;
    by.set(r.game_id, g);
  }
  return by;
}
// Umpire sums before `beforeDate` (exclusive): { games, bf, k, bb }.
export function umpireSums(umpId, games, gameRates, beforeDate = null) {
  if (!umpId) return null;
  const out = { games: 0, bf: 0, k: 0, bb: 0 };
  for (const g of games || []) {
    if (g?.plate_umpire?.id !== umpId || g.status !== 'final' || (beforeDate && !(g.local_date < beforeDate))) continue;
    const r = gameRates.get(g.game_id);
    if (!r || !(r.bf > 0)) continue;
    out.games++; out.bf += r.bf; out.k += r.k; out.bb += r.bb;
  }
  return out;
}
export function leagueUmpRates(gameRates) {
  let bf = 0, k = 0, bb = 0;
  for (const r of gameRates.values()) { bf += r.bf; k += r.k; bb += r.bb; }
  return bf >= 2000 ? { k: k / bf, bb: bb / bf } : null;
}
// [log of the umpire's shrunk rate over the league's] for the stat's kind.
export function umpireZ(stat, sums, league) {
  const kind = UMPIRE_STATS[stat];
  if (!kind || !sums || !league || !(league[kind] > 0) || !(sums.games > 0) || !(sums.bf > 0)) return null;
  const w = sums.games / (sums.games + UMPIRE_SHRINK_GAMES);
  const rate = w * (sums[kind] / sums.bf) + (1 - w) * league[kind];
  return [round(clamp(Math.log(rate / league[kind]), -0.5, 0.5))];
}

// The opposing team's probable starter id, or null.
export function opposingStarter(game, team) {
  const side = game?.home_team === team ? 'away' : game?.away_team === team ? 'home' : null;
  const p = side ? game?.probables?.[side] : null;
  return p && p.id ? String(p.id) : null;
}

// One schedule game (hydrated) → the context fields kept on a game record.
const MLB_TEAM_SIDES = ['home', 'away'];
export function mlbGameContext(r) {
  const out = {};
  const probables = {};
  for (const side of MLB_TEAM_SIDES) {
    const p = r?.teams?.[side]?.probablePitcher;
    if (p && Number.isInteger(Number(p.id))) probables[side] = { id: String(p.id), ...(p.fullName ? { name: String(p.fullName).slice(0, 80) } : {}) };
  }
  if (Object.keys(probables).length) out.probables = probables;
  const lu = r?.lineups;
  const lineups = {};
  for (const [side, key] of [['home', 'homePlayers'], ['away', 'awayPlayers']]) {
    const list = Array.isArray(lu?.[key]) ? lu[key].map((p) => String(p?.id || '')).filter((id) => /^\d+$/.test(id)) : [];
    if (list.length >= 9) lineups[side] = list.slice(0, 10);
  }
  if (Object.keys(lineups).length) out.lineups = lineups;
  const w = parseWeather(r?.weather);
  if (w) out.weather = w;
  // The plate umpire (hydrate=officials; usually posted on game day).
  const plate = (Array.isArray(r?.officials) ? r.officials : []).find((o) => /home plate/i.test(String(o?.officialType || '')));
  if (plate && Number.isInteger(Number(plate.official?.id))) out.plate_umpire = { id: String(plate.official.id), ...(plate.official.fullName ? { name: String(plate.official.fullName).slice(0, 80) } : {}) };
  return out;
}

// ---- soccer ------------------------------------------------------------------------

// ESPN match summary → the posted lineups { home: { starters, subs }, away }
// when both teams list eleven starters, else null (not posted yet).
export function soccerLineups(json) {
  const rosters = Array.isArray(json?.rosters) ? json.rosters : [];
  if (rosters.length !== 2) return null;
  const out = {};
  for (const ro of rosters) {
    const side = ro.homeAway === 'home' ? 'home' : ro.homeAway === 'away' ? 'away' : null;
    if (!side) return null;
    const list = Array.isArray(ro.roster) ? ro.roster : [];
    const starters = list.filter((p) => p.starter === true).map((p) => String(p.athlete?.id || '')).filter((id) => /^\d+$/.test(id));
    const subs = list.filter((p) => p.starter !== true).map((p) => String(p.athlete?.id || '')).filter((id) => /^\d+$/.test(id));
    if (starters.length !== 11) return null;
    out[side] = { starters, subs };
  }
  return out.home && out.away ? out : null;
}
// Starting (true), on the bench (false), not in the squad ('out') or not
// known (null) for one player.
export function soccerRole(lineups, team, game, playerId) {
  const side = game?.home_team === team ? 'home' : game?.away_team === team ? 'away' : null;
  const l = side ? lineups?.[side] : null;
  if (!l) return null;
  const id = String(playerId);
  return l.starters.includes(id) ? true : l.subs.includes(id) ? false : 'out';
}
// Soccer rest: days since the team's last stored match. Short (3 or fewer)
// and long (10 or more, an international break) against a normal week.
export const SOCCER_REST = Object.freeze({ short: 3, long: 10 });

// ---- live reads (MCP) -------------------------------------------------------------

const cache = new Map();
const LIVE_TTL_MS = 10 * 60 * 1000;
async function readJson(url, fetchImpl, max = 4 * 1024 * 1024) {
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!res.ok) throw Object.assign(new Error('provider unavailable'), { status: res.status });
  const text = await res.text();
  if (text.length > max) throw new Error('provider response too large');
  return JSON.parse(text);
}
async function cachedRead(key, now, fn, fetchImpl) {
  if (fetchImpl !== fetch) return fn();
  const prior = cache.get(key);
  if (prior && now < prior.until) return prior.promise;
  if (cache.size > 40) cache.clear();
  const promise = fn().catch((err) => { cache.delete(key); throw err; });
  cache.set(key, { until: now + LIVE_TTL_MS, promise });
  return promise;
}
const MLB_LIVE_FIELDS = 'dates,games,gamePk,teams,away,home,probablePitcher,id,fullName,lineups,homePlayers,awayPlayers,weather,condition,temp,wind,officials,official,officialType';
export const LIVE_URLS = Object.freeze({
  mlb: (start, end) => `https://statsapi.mlb.com/api/v1/schedule?sportId=1&startDate=${start}&endDate=${end}&hydrate=probablePitcher,lineups,weather,officials&fields=${MLB_LIVE_FIELDS}`,
  soccer: (league, id) => `https://site.api.espn.com/apis/site/v2/sports/soccer/${league}/summary?event=${id}`,
});

// The live context for stored games about to start: { state, games: { id →
// { probables, lineups, weather } (MLB) or { lineups } (soccer) } }. MLB is
// one request for the dates of the games asked about; soccer one summary per
// match starting within three hours (at most four). A failed read returns
// state 'unavailable' and nothing else; the stored context still stands.
export async function liveGameContext({ sport, games, now = Date.now(), fetchImpl = fetch }) {
  const list = (games || []).filter((g) => g && g.game_id && g.status === 'scheduled' && Date.parse(g.start_utc) > now - 3 * 3600000);
  if (!list.length || (sport !== 'mlb' && sport !== 'soccer')) return { state: 'skipped', games: {} };
  try {
    if (sport === 'mlb') {
      const dates = list.map((g) => g.local_date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      if (!dates.length) return { state: 'skipped', games: {} };
      const url = LIVE_URLS.mlb(dates[0], dates[dates.length - 1]);
      const json = await cachedRead(url, now, () => readJson(url, fetchImpl), fetchImpl);
      const want = new Set(list.map((g) => g.game_id)), out = {};
      for (const d of Array.isArray(json?.dates) ? json.dates : []) for (const r of Array.isArray(d?.games) ? d.games : []) {
        const id = String(r.gamePk || '');
        if (want.has(id)) out[id] = mlbGameContext(r);
      }
      return { state: 'ok', observed_utc: new Date(now).toISOString(), provider: 'MLB Stats API', games: out };
    }
    const soon = list.filter((g) => g.league && Date.parse(g.start_utc) - now < 3 * 3600000).slice(0, 4);
    if (!soon.length) return { state: 'not_yet', games: {}, message: 'Soccer lineups are posted about an hour before kickoff; none of these matches starts within three hours.' };
    const out = {};
    for (const g of soon) {
      const url = LIVE_URLS.soccer(g.league, g.game_id);
      const json = await cachedRead(url, now, () => readJson(url, fetchImpl, 8 * 1024 * 1024), fetchImpl).catch(() => null);
      const lineups = json ? soccerLineups(json) : null;
      out[g.game_id] = lineups ? { lineups } : { lineups: null };
    }
    return { state: 'ok', observed_utc: new Date(now).toISOString(), provider: 'ESPN match summary', games: out };
  } catch (err) {
    return { state: 'unavailable', games: {}, ...(Number.isInteger(err?.status) ? { http_status: err.status } : {}) };
  }
}
// A stored game with its live context laid over it (live wins).
export function withLiveContext(game, live) {
  const c = live?.games?.[game?.game_id];
  if (!c) return game;
  const out = { ...game };
  if (c.probables) out.probables = c.probables;
  if (c.lineups) out.lineups = c.lineups;
  if (c.weather) out.weather = c.weather;
  if (c.plate_umpire) out.plate_umpire = c.plate_umpire;
  return out;
}

// ---- one pick's MLB inputs ----------------------------------------------------------

// What an MLB forecast reads about its game (forecastStat `mlb`): the
// opposing probable starter's recent starts, the park factor, the weather and
// the hitter's batting spot. `games`: stored games (both seasons) for the
// park factor; `pitcherRows`: the opposing starter's stored rows; `players`:
// the players record (his name when the schedule gave none).
export function mlbInputs({ game, team, playerId, games = [], pitcherRows = [], players = [] }) {
  if (!game || !team) return null;
  const oppId = opposingStarter(game, team);
  const sums = oppId && oppId !== String(playerId) ? starterSums(pitcherRows.filter((r) => r.player_id === oppId), game.local_date) : null;
  const side = game.home_team === team ? 'away' : 'home';
  const name = game.probables?.[side]?.name || (oppId ? (players.find((p) => p.player_id === oppId)?.name || null) : null);
  const pk = parkKey(game);
  const park = pk ? parkFactors(games).now.get(pk) ?? null : null;
  const me = players.find((p) => p.player_id === String(playerId));
  const opp = oppId ? players.find((p) => p.player_id === oppId) : null;
  const ump = game.plate_umpire?.id || null;
  return {
    opp_starter: sums ? { ...sums, id: oppId, name } : null,
    opp_starter_id: oppId, opp_starter_name: name,
    park, venue: game.venue || null,
    weather: game.weather || null,
    batting_spot: battingSpot(game, team, playerId),
    platoon: { bats: handOf(me?.bats), vs: handOf(opp?.throws) },
    // His rates come from the model's fitted table (models.mjs `umps`).
    umpire: ump ? { id: ump, name: game.plate_umpire.name || null } : null,
  };
}
