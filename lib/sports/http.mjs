// /api/auth/me?sports=<op> — the one server entry for the Owner Sports
// site, dispatched only by sports/api/auth/[action].js. Every response
// is private and no-store; every op re-checks the signed Owner session.
import { useWorker, jobResult, pageJob } from './refresh-jobs.mjs';
import { currentTier } from '../cpu-budget.mjs';
import { getSession } from '../session.mjs';
import { sportsEnabled, sportsDeniedStatus } from './access.mjs';
import { sportsDayWindow, resolveTimeZone, SPORTS_DEFAULT_TIME_ZONE, SPORTS_TIME_ZONES } from './time.mjs';
import { SPORTS, SPORTS_STATS, SPORTS_SCHEMA_VERSION, SOCCER_LEAGUE_IDS, OPERATORS } from './schema.mjs';
import { compareEntryPayouts, payoutCompareOn } from './payout-compare.mjs';
import { sportsKey, readSportsJson, readSportsJsonShared } from './store.mjs';
import { buildBoard, buildGame, searchPlayers, buildPlayerLog, buildLeaders, buildTeams, storedSeasons, leaguesAhead, CHART_LIMIT } from './read.mjs';
import { startingOf, LINEUP_SPORTS } from './models.mjs';
import { evaluateEntry, saveEntry, reviseEntry, journalView, ownerTag } from './journal.mjs';
import { LEAGUE_SOURCES } from './leagues.mjs';
import { loadPropSources } from './prop-sources.mjs';
import { recommendationsView, teamAbsence, nflBookPicksOn } from './props.mjs';
import { availabilityFor } from './book-price.mjs';
import { unpackRows } from './rows.mjs';
import { capturePropPicks, propRecordView } from './prop-record.mjs';
import { archiveLines } from './line-archive.mjs';
import { recordLineHistory, lineHistoryView } from './line-history.mjs';
import { attachStaleLines } from './stale-line.mjs';
import { attachOutlierBooks } from './outlier-book.mjs';
import { attachSleeperTags, sleeperOn, SLEEPER_SPORTS } from './sleeper.mjs';
import { bookGridView } from './book-grid-view.mjs';
import { linesBoardView } from './lines-board.mjs';
import { loadBookAccuracy, loadBookStudy, accuracyView, bookStudyOn } from './book-accuracy.mjs';
import { futuresView, venueFuturesOn } from './venue-futures.mjs';
import { bestBetsView, bestBetsOn, bestBetsText, nbaRankedPlayers } from './best-bets.mjs';
import { allPicksView } from './all-picks.mjs';
import { distributionsOn } from './distribution.mjs';
import { playerDistributionView, gameDistributionView, playerRangeSummaries } from './distribution-view.mjs';
import { loadDistributionRecord, recordView } from './distribution-record.mjs';
import { weatherOn, WEATHER_SPORTS } from './weather-track.mjs';
import { attachWeatherTags, weatherView } from './weather-splits.mjs';
import { aiNotesOn, loadNotes, noteFor, studyItem, attachPickNotes } from './ai-notes.mjs';
import { readNBAPayouts, saveNBAPayout } from './nba-slate.mjs';
import { loadFeedHealth, FEED_STALE_HOURS } from './feed-health.mjs';
import { SAVED_BOARD, readSavedBoard, savedBoardUsable, savedBoardForPage, needsRefreshBoard, refreshOnly, servedBoard, onPageDays, payoutsUntil, savedBoardOn, boardSavable, boardRecord, writeSavedBoard } from './saved-board.mjs';
import { captureNBAResearch, nbaPairAction, exportNBAResearch, nbaResearchSummary } from './nba-research.mjs';

// What each league's history comes from. Branches 2 and 3 connect these; until
// a job has written a status record the board says "not connected yet".
export const SPORTS_SOURCES = Object.freeze({
  nfl: { provider: 'nflverse', url: 'https://github.com/nflverse/nflverse-data', license: 'CC BY 4.0 (most releases)', refresh: 'Daily in season' },
  nba: { provider: 'hoopR (ESPN box scores)', url: 'https://hoopr.sportsdataverse.org/', license: 'Private research use', refresh: 'Daily in season' },
  mlb: { provider: 'MLB Stats API (box scores)', url: 'https://statsapi.mlb.com/', license: 'Private research use (MLB copyright notice)', refresh: 'Daily in season' },
  soccer: { provider: 'ESPN (scoreboard and match summaries)', url: 'https://www.espn.com/soccer/', license: 'Private research use', refresh: 'Daily in season' },
});

const GET_OPS = new Set(['refresh-result', 'status', 'picks', 'board', 'game', 'players', 'player', 'leaders', 'teams', 'journal', 'props', 'props-record', 'nba-research', 'line-history', 'book-grid', 'book-accuracy', 'book-study', 'futures', 'best-bets', 'distribution', 'weather', 'lines']);
const LEAGUE_OPS = new Set(['board', 'game', 'players', 'player', 'leaders', 'teams', 'props', 'props-record', 'line-history', 'book-grid', 'book-accuracy', 'book-study', 'futures', 'best-bets', 'distribution', 'weather', 'lines']);
const QUERY_ID_RE = /^[a-z0-9][a-z0-9_.:-]{0,95}$/;

// One store reader per request: each record is fetched once even when a view
// asks for it twice. A missing record is null; a broken one is an error.
// Since 2026-12-18 the parsed record is also reused across requests while
// its bytes are unchanged (lib/sports/read-cache.mjs), so it is deep-frozen:
// copy before editing anything a loader returns.
export function recordLoader(store) {
  const cache = new Map();
  return (kind, opts = {}) => {
    const key = sportsKey(kind, opts);
    if (!cache.has(key)) cache.set(key, readSportsJsonShared(store, key));
    return cache.get(key);
  };
}

// The older finished seasons the job keeps (for the model, and since
// 2026-12-07 for history only): the model's count plus any the status
// record lists as stored (a missing record just reads as empty). The game view's
// meetings, the player log and the season pickers read them.
function historySeasons(status, sport, seasons) {
  if (!seasons.length) return [];
  const byCount = Array.from({ length: LEAGUE_SOURCES[sport]?.modelHistory || 0 }, (_, i) => Math.min(...seasons) - 1 - i);
  const listed = Array.isArray(status?.history_seasons) ? status.history_seasons.filter((s) => Number.isInteger(s)) : [];
  return [...new Set([...byCount, ...listed])].filter((s) => !seasons.includes(s)).sort((a, b) => b - a);
}

// `limit` is how many of a player's games come back (newest first). The
// Sports page asks for CHART_LIMIT so its charts can show whole seasons.
// `load`: a record reader to share across calls in one request (each record
// is then fetched once); a fresh one when not given.
export async function leagueView(op, { store, sport, query = {}, now = Date.now(), limit, absence = null, liveLines = null, gameContext = null, load = recordLoader(store), env = process.env, includeChartLines = false }) {
  const tz = typeof query.tz === 'string' ? query.tz : undefined;
  if (op === 'board') return buildBoard({ load, sport, nowMs: now, tz });
  if (op === 'players') return searchPlayers({ load, sport, query: String(query.q || '').slice(0, 60) });
  const status = await load('status', { sport }).catch(() => null);
  const seasons = storedSeasons(status, sport, now);
  const history = historySeasons(status, sport, seasons);
  if (op === 'leaders' || op === 'teams') {
    const season = /^\d{4}$/.test(String(query.season || '')) ? Number(query.season) : undefined;
    // Soccer: one competition's players or table (e.g. eng.1); left out = all.
    const league = sport === 'soccer' && SOCCER_LEAGUE_IDS.includes(String(query.league || '')) ? String(query.league) : null;
    // Past seasons the job lists as stored can be picked too (so the picker
    // never offers an empty season); the newest stays the default.
    const stored = Array.isArray(status?.history_seasons) ? status.history_seasons.filter((s) => Number.isInteger(s)) : [];
    const all = seasons.concat(stored);
    return op === 'leaders' ? buildLeaders({ load, sport, seasons: all, season, window: String(query.window || 'season'), league }) : buildTeams({ load, sport, seasons: all, season, league });
  }
  if (op === 'weather') {
    // Game-day weather and how teams and players did in past weather games
    // (lib/sports/weather-splits.mjs, 2026-12-11): one game (`game`), a team,
    // a player, or the slate's tracked games. Stored records only.
    if (!WEATHER_SPORTS.includes(sport)) return { sport, state: 'indoors', message: 'NBA games are indoors: weather does not apply.' };
    if (!weatherOn(env)) return { sport, state: 'off', message: 'Game-day weather is switched off (SPORTS_WEATHER).' };
    const arg = (k) => (query[k] == null || query[k] === '' ? null : String(query[k]).toLowerCase());
    const gameId = arg('game'), team = arg('team'), playerId = arg('player');
    if ((gameId && !QUERY_ID_RE.test(gameId)) || (playerId && !QUERY_ID_RE.test(playerId)) || (team && !/^[a-z0-9-]{1,12}$/.test(team))) return { error: 400 };
    return weatherView({ load, sport, gameId, team, playerId, seasons, history, now });
  }
  const id = String(query.id || '').toLowerCase();
  if (!QUERY_ID_RE.test(id)) return { error: 400 };
  if (op === 'game') {
    // The older finished seasons the job keeps for the stat model (NFL: three)
    // add to the meetings: most NFL pairs do not meet every season.
    return (await buildGame({ load, sport, gameId: id, seasons, history, liveLines, now, env, includeChartLines })) || { error: 404 };
  }
  // `starting` (yes / no): NBA and soccer, whether he starts the next game,
  // for the model's lineup input; left out = unknown.
  if (op === 'player') return (await buildPlayerLog({ load, sport, playerId: id, seasons, history, nowMs: now, limit, absence, starting: LINEUP_SPORTS.includes(sport) ? startingOf(query.starting) : null, gameContext, includeChartLines })) || { error: 404 };
  return { error: 405 };
}
// Regular teammates the live injury report lists out for one NBA team's game
// on `date` (teamAbsence), read from the stored seasons. Empty when the
// report is not current.
// Whether an absence read changes a forecast: NBA minutes out, NFL targets
// or carries out.
export const absenceMatters = (a) => Boolean(a && (a.minutes > 0 || (Array.isArray(a.vacated) && a.vacated.some((v) => v > 0))));
export async function teamAbsenceFor({ store, sport, team, date, injuries, now = Date.now(), exclude = null, load = recordLoader(store) }) {
  if ((sport !== 'nba' && sport !== 'nfl') || injuries?.state !== 'ok' || !team || !date) return { minutes: 0, players: [] };
  const status = await load('status', { sport }).catch(() => null);
  const seasons = storedSeasons(status, sport, now);
  const [people, ...recs] = await Promise.all([load('players', { sport }).catch(() => null), ...seasons.map((season) => load('player-games', { sport, season }).catch(() => null))]);
  return teamAbsence({ sport, team, date, reports: injuries.reports || [], players: people?.players || [], rows: recs.flatMap((r) => (r ? unpackRows(r) : [])), exclude });
}
// The latest ESPN injury report for one league (free, cached two minutes in
// prop-sources.mjs); `{ state: 'unavailable' }` when it cannot be read.
async function injuryReport(sport, now, env, loadSources) {
  try { return (await loadSources({ sport, now, env, parts: ['injuries'] }))?.injuries || { state: 'unavailable', reports: [] }; }
  catch { return { state: 'unavailable', reports: [] }; }
}

// A player's listing on the injury report for their next game and the
// regular teammates listed out (NBA teammates-out, NFL vacated input).
// Nothing when no game is ahead.
export async function nextGameAvailability({ store, sport, view, now = Date.now(), env = process.env, loadSources = loadPropSources, load = recordLoader(store) }) {
  const next = view?.next_game;
  if (!next || !(Date.parse(next.start_utc) > now)) return { availability: null, absence: null };
  const injuries = await injuryReport(sport, now, env, loadSources);
  const team = view.forecast ? (view.forecast.home ? next.home_team : next.away_team) : view.player?.team || null;
  const people = (await load('players', { sport }).catch(() => null))?.players || [];
  const person = people.find((p) => p.player_id === view.player?.player_id) || view.player || {};
  // NFL: the official injury report the daily ingest stores, beside ESPN's.
  const official = sport === 'nfl' ? { record: await load('injuries', { sport }).catch(() => null), week: next.week ?? null } : null;
  const availability = availabilityFor(person, team, injuries, sport, official);
  const absence = view.forecast && injuries.state === 'ok'
    ? await teamAbsenceFor({ store, sport, team, date: next.local_date, injuries, now, exclude: view.player?.player_id, load }).catch(() => null) : null;
  return { availability, absence: absenceMatters(absence) ? absence : null };
}

// Pick Builder writes. `evaluate` only reads; `save-entry` and
// `revise-entry` append to the paper journal under an R2 lease.
const POST_OPS = new Set(['evaluate', 'save-entry', 'revise-entry', 'nba-pair', 'nba-slate-payout', 'compare-payouts']);
const MAX_BODY_BYTES = 16 * 1024;

function jsonBody(req) {
  let body = req.body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) return { error: 413 };
    try { body = JSON.parse(String(body)); } catch { return { error: 400 }; }
  } else if (body && JSON.stringify(body).length > MAX_BODY_BYTES) return { error: 413 };
  return body && typeof body === 'object' && !Array.isArray(body) ? { body } : { error: 400 };
}

// `injuries`: { nba, nfl: <ESPN report> } when the caller read them, so NBA
// forecasts count regular teammates listed out (as the MCP's do) and each
// leg shows the player's listing. Saving uses the same report as checking.
export async function pickBuilderAction(op, { store, body, now = Date.now(), sub, injuries = null }) {
  const load = recordLoader(store);
  if (op === 'evaluate') return evaluateEntry({ load, body, now, injuries });
  if (op === 'save-entry') return { entry: await saveEntry({ store, load, body, now, sub, injuries }) };
  if (op === 'revise-entry') return { event: await reviseEntry({ store, load, body, now, sub }) };
  return { error: 405 };
}

export function sameOrigin(req) {
  const origin = req.headers?.origin, site = req.headers?.['sec-fetch-site'];
  if (!origin) return site === 'same-origin';
  try {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
    return new URL(origin).origin === new URL(proto + '://' + host).origin;
  } catch { return false; }
}

// The newest props scan for this sport (markets/feed-health.json, written
// by every scan): when it ran and what PrizePicks' line feed answered. The
// chip read only the stored games, so it said "Up to date" while the line
// scan was days old (Dec 16 check, 2026-12-23). `stale` past
// FEED_STALE_HOURS, the same bar as Data Health.
// MLB and soccer skip the scan (and its health write) when no game starts
// within 36 hours, so for them only a failed read counts, never age alone.
const SCAN_SKIPS_IDLE = new Set(['mlb', 'soccer']);
export function linesScanStatus(scan, now = Date.now(), sport = null) {
  if (!scan || typeof scan !== 'object') return null;
  const iso = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);
  const at = iso(scan.scanned_utc);
  if (!at) return null;
  const state = typeof scan.states?.lines === 'string' && /^[a-z_]{1,24}$/.test(scan.states.lines) ? scan.states.lines : null;
  return { scanned_utc: at, lines: state, lines_ok_utc: iso(scan.last_ok_utc?.lines), stale: !SCAN_SKIPS_IDLE.has(sport) && now - Date.parse(at) > FEED_STALE_HOURS * 3600000 };
}

function sourceStatus(sport, record, scan = null, now = Date.now()) {
  const base = { sport, ...SPORTS_SOURCES[sport] };
  if (!record || typeof record !== 'object') return { ...base, state: 'not_connected', last_success_utc: null, seasons: [], counts: null, model: null, team_model: null, lines_scan: linesScanStatus(scan, now, sport) };
  return {
    ...base,
    lines_scan: linesScanStatus(scan, now, sport),
    state: ['ok', 'degraded', 'failed'].includes(record.state) ? record.state : 'unknown',
    last_success_utc: typeof record.last_success_utc === 'string' ? record.last_success_utc : null,
    last_attempt_utc: typeof record.last_attempt_utc === 'string' ? record.last_attempt_utc : null,
    seasons: Array.isArray(record.seasons) ? record.seasons.filter(Number.isInteger) : [],
    latest_game_date: typeof record.latest_game_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.latest_game_date) ? record.latest_game_date : null,
    counts: record.counts && typeof record.counts === 'object' ? record.counts : null,
    message: typeof record.message === 'string' ? record.message.slice(0, 300) : null,
    // Finished games the source has no final score for yet (2026-12-05).
    finals_behind: Number.isInteger(record.integrity?.finals_behind?.games) ? { games: record.integrity.finals_behind.games,
      oldest_date: /^\d{4}-\d{2}-\d{2}$/.test(record.integrity.finals_behind.oldest_date || '') ? record.integrity.finals_behind.oldest_date : null } : null,
    model: modelStatus(record.model),
    team_model: teamModelStatus(record.team_model),
  };
}

// The team game model's held-out check (lib/sports/team-model.mjs
// teamModelSummary), as the ingest job last wrote it.
function teamModelStatus(m) {
  if (!m || typeof m !== 'object' || typeof m.version !== 'string') return null;
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const int = (x) => (Number.isInteger(x) ? x : 0);
  const markets = {};
  for (const [k, v] of Object.entries(m.markets || {})) {
    if (!['moneyline', 'spread', 'win_by', 'total', 'team_total'].includes(k) || !v || typeof v !== 'object') continue;
    const b = v.baseline && typeof v.baseline === 'object' ? v.baseline : null;
    markets[k] = {
      status: ['validated', 'not_validated', 'learning', 'no_data'].includes(v.status) ? v.status : 'learning',
      n: int(v.n), ece: num(v.ece), ece_luck: num(v.ece_luck), slope: num(v.slope), brier: num(v.brier),
      baseline: b ? { n: int(b.n), model: num(b.model), baseline: num(b.baseline), name: typeof b.name === 'string' ? b.name.slice(0, 40) : null } : null,
      reliability: (Array.isArray(v.reliability) ? v.reliability : []).slice(0, 12).map((r) => ({ p: num(r?.chance), y: num(r?.happened), n: int(r?.n) }))
        .filter((r) => r.p != null && r.y != null && r.p >= 0 && r.p <= 1 && r.y >= 0 && r.y <= 1 && r.n > 0),
    };
  }
  const h = m.held_out && typeof m.held_out === 'object' ? m.held_out : null;
  const mm = h?.mean_miss && typeof h.mean_miss === 'object' ? h.mean_miss : {};
  return {
    version: m.version.slice(0, 40), status: m.status === 'ok' ? 'ok' : String(m.status || 'unknown').slice(0, 30),
    fitted_utc: typeof m.fitted_utc === 'string' ? m.fitted_utc.slice(0, 30) : null, games: int(m.games),
    blend: m.blend && typeof m.blend === 'object' ? { margin: num(m.blend.margin), total: num(m.blend.total), tested: m.blend.tested === true, games: int(m.blend.games) } : null,
    sd: m.sd && typeof m.sd === 'object' ? { market: m.sd.market ? { margin: num(m.sd.market.margin), total: num(m.sd.market.total), score: num(m.sd.market.score), borrowed: m.sd.market.borrowed === true } : null,
      model: m.sd.model ? { margin: num(m.sd.model.margin), total: num(m.sd.model.total), score: num(m.sd.model.score) } : null } : null,
    held_out: h ? { games: int(h.games), from: typeof h.from === 'string' ? h.from.slice(0, 10) : null,
      mean_miss: { margin: num(mm.margin), total: num(mm.total), market_margin: num(mm.market_margin), market_total: num(mm.market_total), market_games: int(mm.market_games), total_bias: num(mm.total_bias) } } : null,
    markets,
  };
}

// The stat models' holdout check, as the ingest job last wrote it.
function modelStatus(m) {
  if (!m || typeof m !== 'object' || typeof m.model_version !== 'string') return null;
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const obj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const text = (x) => (typeof x === 'string' ? x.slice(0, 160) : null);
  const stats = {};
  for (const [stat, v] of Object.entries(m.stats || {})) {
    if (!/^[a-z_]{1,40}$/.test(stat) || !v || typeof v !== 'object') continue;
    const b = v.brier && typeof v.brier === 'object' ? v.brier : {};
    stats[stat] = {
      status: v.status === 'validated' ? 'validated' : 'experimental',
      reason: typeof v.reason === 'string' ? v.reason.slice(0, 120) : null,
      test_n: Number.isInteger(v.test_n) ? v.test_n : 0,
      split_date: typeof v.split_date === 'string' ? v.split_date.slice(0, 10) : null,
      brier: { model: num(b.model), last10_hit_rate: num(b.last10_hit_rate), plain_average: num(b.plain_average) },
      ece: num(v.ece), over_rate: num(v.over_rate),
      // The per-stat checks the card explains (recalibration, early season,
      // teammates out, game factors, real PrizePicks lines). They were left
      // out here until 2026-11-11, so the card never showed them.
      recalibration: obj(v.recalibration) ? { applied: v.recalibration.applied === true, why: text(v.recalibration.why) } : null,
      early_season: obj(v.early_season) ? { n: Number.isInteger(v.early_season.n) ? v.early_season.n : 0, bias: num(v.early_season.bias) } : null,
      teammates_out: obj(v.teammates_out) ? { applied: v.teammates_out.applied === true, why: text(v.teammates_out.why) } : null,
      factors: obj(v.factors) ? Object.fromEntries(Object.entries(v.factors).filter(([k, f]) => /^[a-z_]{1,30}$/.test(k) && obj(f)).slice(0, 6)
        .map(([k, f]) => [k, { applied: f.applied === true, games: Number.isInteger(f.games) ? f.games : 0, brier_with: num(f.brier_with), brier_without: num(f.brier_without), why: text(f.why) }])) : null,
      // Each player's own width (sports-model-12): where it is used and its
      // held-out score one spread out on each side.
      player_width: obj(v.player_width) ? (() => {
        const w = v.player_width, side = (x) => (obj(x) ? { lines: Number.isInteger(x.lines) ? x.lines : 0, brier_with: num(x.brier_with), brier_without: num(x.brier_without), gain: num(x.gain), se: num(x.se), pass: x.pass === true } : null);
        return { applied: w.applied === true, sides: (Array.isArray(w.sides) ? w.sides : []).filter((x) => x === 'above' || x === 'below'), shrink_games: Number.isInteger(w.shrink_games) ? w.shrink_games : null,
          above: side(w.above), below: side(w.below), why: text(w.why), players: Number.isInteger(w.players) ? w.players : 0 };
      })() : null,
      real_lines: obj(v.real_lines) ? { n: Number.isInteger(v.real_lines.n) ? v.real_lines.n : 0, enough: v.real_lines.enough === true,
        brier: obj(v.real_lines.brier) ? { model: num(v.real_lines.brier.model), last10_hit_rate: num(v.real_lines.brier.last10_hit_rate), even: num(v.real_lines.brier.even) } : {} } : null,
      // Calibration bands for the reliability chart: stated chance, how often it happened, games.
      reliability: (Array.isArray(v.reliability) ? v.reliability : []).slice(0, 20)
        .map((r) => ({ p: num(r?.p), y: num(r?.y), n: Number.isInteger(r?.n) ? r.n : 0 }))
        .filter((r) => r.p != null && r.y != null && r.p >= 0 && r.p <= 1 && r.y >= 0 && r.y <= 1 && r.n > 0),
    };
  }
  const RELATIONS = ['same_player', 'teammate', 'opponent', 'game'];
  const links = (Array.isArray(m.links) ? m.links : []).filter((l) => l && Array.isArray(l.stats) && l.stats.length === 2 && l.stats.every((x) => /^[a-z_]{1,40}$/.test(x)) && RELATIONS.includes(l.relation)).slice(0, 30).map((l) => {
    const bc = l.both_cleared && typeof l.both_cleared === 'object' ? l.both_cleared : {};
    return {
      stats: l.stats.slice(), relation: l.relation, link: num(l.link),
      status: l.status === 'validated' ? 'validated' : 'experimental',
      reason: typeof l.reason === 'string' ? l.reason.slice(0, 120) : null,
      test_pairs: Number.isInteger(l.test_pairs) ? l.test_pairs : 0,
      both_cleared: { observed: num(bc.observed), copula: num(bc.copula), independent: num(bc.independent) },
    };
  });
  return { model_version: m.model_version.slice(0, 40), as_of_date: typeof m.as_of_date === 'string' ? m.as_of_date.slice(0, 10) : null, seasons: Array.isArray(m.seasons) ? m.seasons.filter(Number.isInteger) : [], stats, links };
}

export async function sportsStatus({ store, now = Date.now(), tz } = {}) {
  const zone = resolveTimeZone(tz);
  const records = store && typeof store.rawGet === 'function'
    ? await Promise.all(SPORTS.map((s) => readSportsJson(store, sportsKey('status', { sport: s })).catch(() => null)))
    : SPORTS.map(() => null);
  const scans = (await loadFeedHealth(store).catch(() => null))?.sports || {};
  return {
    schema_version: SPORTS_SCHEMA_VERSION,
    generated_utc: new Date(now).toISOString(),
    window: sportsDayWindow(now, zone),
    default_time_zone: SPORTS_DEFAULT_TIME_ZONE,
    time_zones: SPORTS_TIME_ZONES.map(([id, label]) => ({ id, label })),
    storage: store?.backend || 'unavailable',
    sources: Object.fromEntries(SPORTS.map((s, i) => [s, sourceStatus(s, records[i], scans[s], now)])),
    stats: SPORTS_STATS,
    // This status request never calls an AI model or a sportsbook. The
    // separate props operation reads PrizePicks lines through PropLine.
    ai_requests: 0,
    sportsbook_requests: 0,
  };
}

export async function handleSportsRequest(req, res, deps = {}) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const env = deps.env || process.env;
  const session = await (deps.getSession || getSession)(req, { site: "sports" }).catch(() => null);
  if (!sportsEnabled(session, env)) return res.status(sportsDeniedStatus(env)).json({ error: 'Sports is unavailable for this session' });
  const op = req.query?.sports;
  if (typeof op !== 'string' || req.query?.data != null || req.query?.lab != null) return res.status(400).json({ error: 'Ambiguous sports request' });
  if (!['GET', 'POST'].includes(req.method)) { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ error: 'Method not allowed' }); }
  if (req.method === 'POST' && !sameOrigin(req)) return res.status(403).json({ error: 'Same-origin request required' });
  if (!(req.method === 'GET' ? GET_OPS : POST_OPS).has(op)) return res.status(405).json({ error: 'Unknown action or incorrect method' });
  try {
    const store = deps.store || (await import('../datastore.mjs')).store;
    if (op === 'refresh-result') {
      const result = await jobResult(store, ownerTag(session.sub), req.query.ticket, 'page');
      if (!result) return res.status(202).json({ schema_version: SPORTS_SCHEMA_VERSION, ticket:req.query.ticket, retry_ms:5000 });
      return res.status(200).json(result);
    }
    const refresh = async (task) => {
      const owner = ownerTag(session.sub);
      if (useWorker(env)) {
        if (!sameOrigin(req)) return res.status(403).json({error:'Same-origin refresh required'});
        return pageJob(store, owner, { op:'page', ...task }, env, res);
      }
      // Local tests and a standalone install use the same implementation.
      return res.status(200).json(await performPageRefresh(task, owner, store, env, deps));
    };
    if (op === 'nba-research') {
      const season = Number(req.query.season), gameId = req.query.id;
      if (req.query.sport !== 'nba' || !Number.isInteger(season) || season < 1946 || season > 2100 || typeof gameId !== 'string' || !QUERY_ID_RE.test(gameId)) return res.status(400).json({ error: 'Invalid NBA research request' });
      const bytes = await exportNBAResearch({ store, season, gameId });
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', 'attachment; filename="nba-research-' + gameId + '.json.gz"');
      return res.status(200).send(bytes);
    }
    if (op === 'status') {
      const tz = typeof req.query.tz === 'string' ? req.query.tz : undefined;
      return res.status(200).json(await sportsStatus({ store, now: deps.now ? deps.now() : Date.now(), tz }));
    }
    // Every sport's saved picks in one answer (lib/sports/all-picks.mjs,
    // 2026-12-31): four small store reads, no build, no request, no AI.
    if (op === 'picks') return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...(await allPicksView(store, { now: deps.now ? deps.now() : Date.now(), env })) });
    if (LEAGUE_OPS.has(op)) {
      const sport = req.query.sport;
      if (!SPORTS.includes(sport)) return res.status(400).json({ error: 'sport must be one of ' + SPORTS.join(', ') });
      if (op === 'props') {
        const now = deps.now ? deps.now() : Date.now();
        // NFL picks come from the books' prices (2026-11-30), so the NFL board
        // reads them too: one PropLine request per two-minute cache window.
        const load = recordLoader(store);
        // Soccer: only the leagues with a match in the next two days (one
        // PropLine request each); none near = no request.
        const payouts = sport === 'nba' ? await readNBAPayouts(store, ownerTag(session.sub)) : [];
        // The NFL record's verdict (No edge until proven), shown on both boards.
        const nflEdge = () => latestEdge(load, sport, now);
        // The props scan's saved board (lib/sports/saved-board.mjs,
        // 2026-12-22): served while it fits this request (same rules, zone and
        // day, at most 90 minutes old, no current NBA payout); only Refresh
        // builds a new board here. No PropLine request, nothing written. The
        // tags read from records the scan writes after its board (Sleeper,
        // weather, reason paragraphs) are added as before.
        // Refresh only (2026-12-24): a page open or a poll never builds here.
        // It gets the last saved copy with its age, or `needs_refresh`; the
        // Owner's own payout check is the one other live build.
        const pageOnly = refreshOnly(env);
        if (req.query.refresh !== '1' && savedBoardOn(env)) {
          const rec = await (deps.readSavedBoard || readSavedBoard)(store, sport).catch(() => null);
          const fit = (pageOnly ? savedBoardForPage : savedBoardUsable)(rec, { sport, now, env, tz: req.query.tz, payouts });
          if (pageOnly && !fit.ok && fit.why !== 'payout') return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...needsRefreshBoard(sport, fit.why, { now }) });
          if (fit.ok) {
            const view = servedBoard(rec, { now, tz: req.query.tz });
            if (sport === 'nba' && !bestBetsOn(env)) view.rankings = { state:'off' };
            if (sport === 'nfl') view.edge = await nflEdge();
            if (SLEEPER_SPORTS.includes(sport) && sleeperOn(env)) attachSleeperTags(view, await load('sleeper', { sport }).catch(() => null), { now });
            if (WEATHER_SPORTS.includes(sport) && weatherOn(env)) attachWeatherTags(view, await load('weather', { sport }).catch(() => null), { sport, now });
            if (aiNotesOn(env)) attachPickNotes(view, await loadNotes(load, sport));
            return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...view });
          }
        }
        return await refresh({ kind:'props', sport, tz:resolveTimeZone(req.query.tz), force:req.query.refresh === '1' });
      }
      if (op === 'lines') {
        // The props board (lib/sports/lines-board.mjs, 2026-12-13): every
        // current PrizePicks line on the slate with both sides, for search,
        // stat tabs and sorting on the page. The MCP board's code
        // (slateBoard), so it shares the two-minute PropLine cache; nothing
        // is saved and no pick is recorded. Imported here so the MCP module
        // (which imports this file) loads only when the board is asked for.
        const hours = req.query.hours == null ? 36 : Number(req.query.hours);
        if (!(Number.isInteger(hours) && hours >= 1 && hours <= 72)) return res.status(400).json({ error: 'Invalid props board request' });
        const nowL = deps.now ? deps.now() : Date.now();
        // Refresh only (2026-12-24): opening the tab never builds the slate
        // here; it gets the last saved copy with its age, or `needs_refresh`.
        if (req.query.refresh !== '1') {
          const { pageSlate, pageSlateOn } = await import('./mcp-slate.mjs');
          if (pageSlateOn(env)) {
            const kept = await pageSlate(store, sport, { now: nowL, env, hours });
            const checked = { checked_utc: new Date(nowL).toISOString() };
            if (!kept) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...linesBoardView(null, { sport, now: nowL, hours }), state: 'needs_refresh', message: 'No saved props board fits right now. The next props scan saves one, or press Refresh lines to read them now.', ...checked });
            return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...linesBoardView(kept.data, { sport, now: Date.parse(kept.served.saved_utc), hours }), saved: kept.served, ...checked });
          }
        }
        const { fromSavedSlate } = await import('../mcp/sports-more-tools.mjs');
        const ctxL = { now: () => nowL, sportsStore: store, env, loadPropSources: deps.loadPropSources || loadPropSources };
        // The hourly props scan's saved board (lib/sports/mcp-slate.mjs,
        // 2026-12-22) while it holds every game this board would show;
        // Refresh (refresh=1) reads the feeds now.
        const { boardFromSlate } = await import('./mcp-slate.mjs');
        const saved = await fromSavedSlate(ctxL, sport, req.query.refresh === '1', (rec, now) => boardFromSlate(rec, { now, hours })).catch(() => null);
        if (saved) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...linesBoardView(saved.data, { sport, now: Date.parse(saved.served.saved_utc), hours }), saved: saved.served, checked_utc: new Date(nowL).toISOString() });
        return await refresh({ kind:'lines', sport, hours });
      }
      if (op === 'props-record') {
        const now = deps.now ? deps.now() : Date.now(), load = recordLoader(store);
        const seasons = storedSeasons(await load('status', { sport }), sport, now);
        const all = req.query.download === '1';
        const offset = req.query.offset == null ? 0 : /^\d+$/.test(String(req.query.offset)) ? Number(req.query.offset) : NaN;
        const limit = req.query.limit == null ? undefined : /^\d+$/.test(String(req.query.limit)) ? Number(req.query.limit) : NaN;
        if (req.query.as_of != null && typeof req.query.as_of !== 'string' || req.query.snapshot != null && (typeof req.query.snapshot !== 'string' || !/^[a-f0-9]{24}$/.test(req.query.snapshot))) return res.status(400).json({ error: 'Invalid prop record snapshot' });
        const view = await propRecordView({ load, sport, seasons, now, all, offset, limit, asOf: req.query.as_of, snapshot: req.query.snapshot });
        if (sport === 'nba' && !all) view.nba_research = await nbaResearchSummary({ load, seasons, now });
        if (all) res.setHeader('Content-Disposition', 'attachment; filename="' + sport + '-prop-record-page-' + offset + '.json"');
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...view });
      }
      if (op === 'line-history') {
        // Every stored step of one player's lines over recent game days, or
        // of one game's lines on its day (lib/sports/line-history.mjs).
        const player = req.query.player == null ? null : String(req.query.player).toLowerCase(), game = req.query.game == null ? null : String(req.query.game).toLowerCase();
        const date = req.query.date == null ? null : String(req.query.date), days = req.query.days == null ? 7 : Number(req.query.days);
        if ((!player && !game) || (player && !QUERY_ID_RE.test(player)) || (game && !QUERY_ID_RE.test(game)) || (date && !(/^\d{4}-\d{2}-\d{2}$/.test(date))) || !(Number.isInteger(days) && days >= 1 && days <= 14)) return res.status(400).json({ error: 'Invalid line history request' });
        const view = await lineHistoryView({ store, sport, playerId: player, gameId: game, date, days, now: deps.now ? deps.now() : Date.now(), limit: game ? 400 : 120 });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...view });
      }
      if (op === 'book-grid') {
        // Every book's newest line for a player or a game, the consensus
        // landing spot and our model (lib/sports/book-grid-view.mjs); read
        // from the line history, no new request.
        const player = req.query.player == null ? null : String(req.query.player).toLowerCase(), game = req.query.game == null ? null : String(req.query.game).toLowerCase();
        const date = req.query.date == null ? null : String(req.query.date), stat = req.query.stat == null ? null : String(req.query.stat), sort = req.query.sort == null ? 'spread' : String(req.query.sort);
        if ((player && !QUERY_ID_RE.test(player)) || (game && !QUERY_ID_RE.test(game)) || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || (stat && !SPORTS_STATS[sport]?.some((x) => x.id === stat)) || !['spread', 'gap', 'prizepicks'].includes(sort)) return res.status(400).json({ error: 'Invalid book grid request' });
        const view = await bookGridView({ store, sport, playerId: player, gameId: game, date, stat, sort, now: deps.now ? deps.now() : Date.now(), env, limit: player || game ? 120 : 60 });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...view });
      }
      if (op === 'futures') {
        // Kalshi / Polymarket US season markets (lib/sports/venue-futures.mjs,
        // 2026-12-10): every market with its top outcomes, the data job's
        // newest read; no request here.
        if (!venueFuturesOn(env)) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, state: 'off', markets: [], message: 'The futures read is switched off (SPORTS_PM_FUTURES).' });
        const rec = await recordLoader(store)('venue-futures', { sport }).catch(() => null), nowF = deps.now ? deps.now() : Date.now();
        const head = futuresView(rec, { now: nowF });
        const markets = head.state === 'ok' ? Object.keys(rec.markets || {}).flatMap((k) => futuresView(rec, { market: k, limit: 10, now: nowF }).markets) : [];
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, ...head, markets });
      }
      if (op === 'best-bets') {
        // The day's best bets (lib/sports/best-bets.mjs, 2026-12-10): every
        // list ranked from the line history and the stored records, with the
        // injury report (cached, free); no PropLine request, no AI.
        if (!bestBetsOn(env)) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, state: 'off', message: 'The best-bets summary is switched off (SPORTS_BEST_BETS).' });
        const date = req.query.date == null ? null : String(req.query.date);
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'Invalid best-bets request' });
        if (useWorker(env) && await currentTier(store) >= 85) return await refresh({kind:'best', sport, date});
        const nowB = deps.now ? deps.now() : Date.now();
        const injuries = await injuryReport(sport, nowB, env, deps.loadPropSources || loadPropSources);
        const view = await bestBetsView({ load: recordLoader(store), store, sport, date, now: nowB, env, injuries });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...view, ...(view.state === 'ok' ? { share_text: bestBetsText(view) } : {}) });
      }
      if (op === 'distribution') {
        // Probability ranges (lib/sports/distribution*.mjs, 2026-12-11): one
        // player stat (his past spread, our model's curve, the market's curve),
        // one game (score / total bands, the moneyline's moves) or the graded
        // record. Stored records only: no PropLine request, no AI.
        if (!distributionsOn(env)) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, state: 'off', message: 'Probability ranges are switched off (SPORTS_DISTRIBUTIONS).' });
        const player = req.query.player == null ? null : String(req.query.player).toLowerCase(), game = req.query.game == null ? null : String(req.query.game).toLowerCase();
        const stat = req.query.stat == null ? null : String(req.query.stat), record = req.query.record === '1';
        const limitD = req.query.limit == null ? 0 : Number(req.query.limit);
        const bad = (player && !QUERY_ID_RE.test(player)) || (game && !QUERY_ID_RE.test(game)) || (stat && !SPORTS_STATS[sport]?.some((x) => x.id === stat))
          || !(Number.isInteger(limitD) && limitD >= 0 && limitD <= 100) || [player, game, record || null].filter(Boolean).length !== 1 || (player && !stat);
        if (bad) return res.status(400).json({ error: 'Invalid probability-range request: give player and stat, or game, or record=1' });
        if (record) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, ...recordView(await loadDistributionRecord(store, sport), { stat, limit: limitD }) });
        const nowD = deps.now ? deps.now() : Date.now(), load = recordLoader(store);
        if (game) {
          const gv = await leagueView('game', { store, sport, query: { id: game }, now: nowD, load });
          if (gv?.error) return res.status(gv.error).json({ error: gv.error === 404 ? 'Not found' : 'Bad request' });
          return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...(await gameDistributionView({ store, sport, view: gv, env })) });
        }
        const q = { id: player, ...(req.query.starting != null ? { starting: req.query.starting } : {}) };
        let pv = await leagueView('player', { store, sport, query: q, now: nowD, limit: CHART_LIMIT, load });
        if (pv?.error) return res.status(pv.error).json({ error: pv.error === 404 ? 'Not found' : 'Bad request' });
        // The same injury-aware forecast the player page shows.
        const live = await nextGameAvailability({ store, sport, view: pv, now: nowD, env, loadSources: deps.loadPropSources || loadPropSources, load });
        if (live.absence) pv = await leagueView('player', { store, sport, query: q, now: nowD, limit: CHART_LIMIT, absence: live.absence, load });
        const dv = await playerDistributionView({ store, load, sport, view: pv, stat, now: nowD, env });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...dv, ...(live.availability ? { availability: live.availability } : {}) });
      }
      if (op === 'book-accuracy' || op === 'book-study') {
        if (!bookStudyOn(env)) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, state: 'off', message: 'The book study is switched off (SPORTS_BOOK_STUDY).' });
        if (op === 'book-study') {
          const study = await loadBookStudy(store, sport);
          if (study && aiNotesOn(env)) { const n = noteFor(await loadNotes(recordLoader(store), sport), studyItem(sport, study)); if (n) study.ai_note = n; }
          return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...(study || { sport, state: 'empty', note: 'The weekly book study has not run yet.' }) });
        }
        const stat = req.query.stat == null ? null : String(req.query.stat), player = req.query.player == null ? null : String(req.query.player).toLowerCase();
        if ((stat && !SPORTS_STATS[sport]?.some((x) => x.id === stat)) || (player && !QUERY_ID_RE.test(player))) return res.status(400).json({ error: 'Invalid book accuracy request' });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, sport, ...accuracyView(await loadBookAccuracy(store, sport), { stat, player_id: player, env }) });
      }
      const now = deps.now ? deps.now() : Date.now(), load = recordLoader(store);
      let view = await leagueView(op, { store, sport, query: req.query, now, limit: CHART_LIMIT, load, env, includeChartLines: true });
      if (view?.error) return res.status(view.error).json({ error: view.error === 404 ? 'Not found' : 'Bad request' });
      if (op === 'player') {
        // The same injury context the MCP shows: the player's own listing and,
        // for NBA, the forecast raised for regular teammates listed out.
        const live = await nextGameAvailability({ store, sport, view, now, env, loadSources: deps.loadPropSources || loadPropSources, load });
        if (live.absence) view = await leagueView(op, { store, sport, query: req.query, now, limit: CHART_LIMIT, absence: live.absence, load, includeChartLines: true });
        view = { ...view, availability: live.availability };
        // Each modeled stat's short range read (2026-12-11): last-20 spread,
        // steady / swingy tag, the model's 80% range and how often it held.
        if (distributionsOn(env)) view.ranges = playerRangeSummaries({ sport, view, model: await load('model', { sport }).catch(() => null) });
      }
      return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...view });
    }
    const now = deps.now ? deps.now() : Date.now();
    if (op === 'journal') return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...(await journalView({ load: recordLoader(store), now, sub: session.sub })) });
    if (POST_OPS.has(op)) {
      if (op === 'nba-slate-payout') {
        const parsed = jsonBody(req); if (parsed.error) return res.status(parsed.error).json({ error: 'Invalid request body' });
        const body = parsed.body;
        if (body.sport !== 'nba') return res.status(400).json({ error: 'Slate payouts require NBA selections.' });
        const ids = body.offer_ids, value = body.payout_multiplier;
        if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1] ||
            ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) ||
            !Number.isFinite(value) || value <= 1 || value > 100) return res.status(400).json({error:'Invalid offer pair or payout.'});
        return await refresh({kind:'props', sport:'nba', tz:resolveTimeZone(body.tz), force:true, payout:{offerIds:ids, multiplier:value}});
      }
      if (op === 'compare-payouts') {
        // One entry at every venue (lib/sports/payout-compare.mjs): the books'
        // chance from the stored line history, no new request, nothing saved.
        if (!payoutCompareOn(env)) return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, state: 'off', message: 'The payout comparison is switched off (SPORTS_PAYOUT_COMPARE).' });
        const parsed = jsonBody(req); if (parsed.error) return res.status(parsed.error).json({ error: 'Invalid request body' });
        const b = parsed.body, legs = Array.isArray(b.legs) ? b.legs : [];
        const picks = legs.filter((l) => l && l.kind !== 'team' && SPORTS.includes(l.sport) && typeof l.player_id === 'string' && QUERY_ID_RE.test(String(l.player_id).toLowerCase()) && SPORTS_STATS[l.sport]?.some((x) => x.id === l.stat) && (l.side === 'over' || l.side === 'under') && Number.isFinite(Number(l.threshold)))
          .map((l) => ({ sport: l.sport, player_id: String(l.player_id).toLowerCase(), ...(typeof l.game_id === 'string' && QUERY_ID_RE.test(l.game_id.toLowerCase()) ? { game_id: l.game_id.toLowerCase() } : {}), stat: l.stat, side: l.side, threshold: Number(l.threshold) }));
        if (!picks.length || picks.length > 6 || picks.length !== legs.length) return res.status(400).json({ error: 'Payouts compare 1 to 6 player picks (game bets are not compared yet).' });
        // A Kalshi / Polymarket combo may come as its price alone (combo_price, dollars per $1 payout).
        const comboOf = (v) => ((v.operator === 'kalshi' || v.operator === 'polymarket') && Number(v.combo_price) > 0 && Number(v.combo_price) < 1 ? Number(v.combo_price) : null);
        const venues = (Array.isArray(b.venues) ? b.venues : []).slice(0, 8).filter((v) => v && OPERATORS.includes(v.operator) && ((v.payouts && typeof v.payouts === 'object' && !Array.isArray(v.payouts)) || comboOf(v) != null))
          .map((v) => ({ label: typeof v.label === 'string' ? v.label.slice(0, 60) : null, operator: v.operator, format: ['power', 'flex', 'parlay'].includes(v.format) ? v.format : 'power',
            ...(comboOf(v) != null ? { combo_price: comboOf(v) } : {}),
            payouts: Object.fromEntries(Object.entries(v.payouts || {}).filter(([k, x]) => /^[0-6]$/.test(k) && Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 100000).map(([k, x]) => [k, Number(x)])) }));
        const out = await compareEntryPayouts({ store, load: recordLoader(store), picks, venues, includeSynthetic: b.include_synthetic !== false, now });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, state: 'ok', ...out.read, picks: out.picks, warnings: out.warnings });
      }
      if (op === 'nba-pair') {
        const parsed = jsonBody(req); if (parsed.error) return res.status(parsed.error).json({ error: 'Invalid request body' });
        if (parsed.body.sport !== 'nba') return res.status(400).json({ error: 'NBA pair evaluation requires sport nba' });
        return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...(await nbaPairAction({ store, body: parsed.body, now, clock: deps.now || Date.now })) });
      }
      const parsed = jsonBody(req);
      if (parsed.error) return res.status(parsed.error).json({ error: parsed.error === 413 ? 'Entry is too large' : 'Send the entry as JSON' });
      const legs = Array.isArray(parsed.body.legs) ? parsed.body.legs : [];
      // The injury report feeds player lines only; game bets do not read it.
      const leagues = op === 'revise-entry' ? [] : SPORTS.filter((sp) => legs.some((l) => l?.sport === sp && l?.kind !== 'team'));
      const injuries = leagues.length ? Object.fromEntries(await Promise.all(leagues.map(async (sp) => [sp, await injuryReport(sp, now, env, deps.loadPropSources || loadPropSources)]))) : null;
      const out = await pickBuilderAction(op, { store, body: parsed.body, now, sub: session.sub, injuries });
      if (out?.error) return res.status(out.error).json({ error: 'Unknown action' });
      return res.status(200).json({ schema_version: SPORTS_SCHEMA_VERSION, ...out });
    }
    return res.status(405).json({ error: 'Unknown action or incorrect method' });
  } catch (err) {
    // Pick Builder checks throw readable messages the owner can act on.
    if (err?.expose && Number.isInteger(err.status) && err.status >= 400 && err.status < 600) return res.status(err.status).json({ error: String(err.message).slice(0, 300) });
    console.error('[sports] request failed:', err?.message || err);
    return res.status(502).json({ error: 'Sports data unavailable' });
  }
}

async function latestEdge(load, sport, now) {
  const status = await load('status', { sport }).catch(() => null);
  return propRecordView({ load, sport, seasons: storedSeasons(status, sport, now), now, limit: 1 }).then(r => r.edge || null, () => null);
}

// Only the three expensive page calculations are available to Actions.
// No session, HTTP request, credential or arbitrary route is forwarded.
export async function performPageRefresh(task, owner, store, env, deps = {}) {
  const { kind, sport, tz, force, payout } = task;
  if (!SPORTS.includes(sport) || (payout && sport !== 'nba')) throw Error('Invalid sport');
  const now = deps.now ? deps.now() : Date.now(), load = recordLoader(store);
  if (kind === 'lines') {
    const { slateBoard } = await import('../mcp/sports-more-tools.mjs');
    const ctx = { now: () => now, sportsStore:store, env, loadPropSources:deps.loadPropSources || loadPropSources };
    const B = await slateBoard(ctx, sport, { hours:task.hours });
    return { schema_version:SPORTS_SCHEMA_VERSION, ...linesBoardView(B, { sport, now, hours:task.hours }) };
  }
  if (kind === 'best' && bestBetsOn(env)) {
    const injuries = await injuryReport(sport, now, env, deps.loadPropSources || loadPropSources);
    const view = await bestBetsView({ load, store, sport, date:task.date, now, env, injuries });
    return { schema_version:SPORTS_SCHEMA_VERSION, ...view, ...(view.state === 'ok' ? { share_text:bestBetsText(view) } : {}) };
  }
  if (kind !== 'props') throw Error('Invalid refresh kind');
  const nflBooks = sport === 'nfl' && nflBookPicksOn(env);
  const pageOnly = refreshOnly(env);
  const payouts = sport === 'nba' ? await readNBAPayouts(store, owner) : [];
  const leagues = sport === 'soccer' ? await leaguesAhead({ load, sport, nowMs: now }) : null;
  const sources = await (deps.loadPropSources || loadPropSources)({ sport, now, env, force: force, ...(nflBooks ? { parts: ['lines', 'injuries', 'reference'] } : {}), ...(leagues ? { leagues } : {}) });
  // Built in the saved zone, so the board is saved and the next poll
  // (any page zone) serves it instead of an older copy.
  const view = await recommendationsView({ load, sport, now, tz: pageOnly ? SAVED_BOARD.timeZone : tz, sources, payouts, nflBooks });
  let quote;
  if (payout) {
    quote = await saveNBAPayout({ store, owner, view, ...payout, now, clock:deps.now || Date.now });
    view.applyPayout(quote);
    payouts.push(quote);
  }
  // The record's verdict on the NFL picks (No edge until proven), read
  // before this view's picks are saved.
  if (sport === 'nfl') view.edge = await latestEdge(load, sport, now);
  // Every step of every line the board read (lib/sports/line-history.mjs),
  // then each pick's stale-line flag from it (lib/sports/stale-line.mjs),
  // before the picks are saved so the record keeps the flag.
  await recordLineHistory({ store, sport, view, sources, now, env });
  await attachStaleLines({ store, sport, view, now, env });
  // One book far from the other books while our model sides with them
  // (lib/sports/outlier-book.mjs): a tag per pick, read from the same
  // line history. Research only; never changes a pick.
  await attachOutlierBooks({ store, sport, view, model: view.model || null, now, env });
  // Sleeper's injury / practice / depth listing, fantasy adds and the
  // news-before-books flags (lib/sports/sleeper.mjs): a tag per pick.
  if (SLEEPER_SPORTS.includes(sport) && sleeperOn(env)) attachSleeperTags(view, await load('sleeper', { sport }).catch(() => null), { now });
  // Game-day weather (lib/sports/weather-splits.mjs): a tag per tracked outdoor game.
  if (WEATHER_SPORTS.includes(sport) && weatherOn(env)) attachWeatherTags(view, await load('weather', { sport }).catch(() => null), { sport, now });
  if (sport === 'nba') view.research_tracking = await captureNBAResearch({ store, view, now, clock: deps.now || Date.now });
  view.tracking = await capturePropPicks({ store, view, lines: sources.lines?.lines || null, now: deps.now ? deps.now() : Date.now(), clock: deps.now || Date.now });
  // The props scan's saved Haiku paragraph on each pick it already
  // recorded (lib/sports/ai-notes.mjs); read only, no AI here.
  if (aiNotesOn(env)) attachPickNotes(view, await loadNotes(load, sport));
  // Run once inside the existing refresh worker, after recording the new
  // lines. Use the same injury read. A ranking failure must not lose a board.
  if (sport === 'nba') {
    view.rankings = bestBetsOn(env)
      ? await bestBetsView({ load, store, sport, now:deps.now ? deps.now() : Date.now(), env, injuries:sources.injuries })
        .then(nbaRankedPlayers).catch(() => null)
      : { state:'off' };
  }
  // A board built here (a Refresh, or no saved copy that fits) is saved
  // too, so the next poll serves it rather than an older scan copy
  // (lib/sports/saved-board.mjs; the Sleeper, weather and paragraph tags
  // are left out and added again at each serve). Best effort.
  if (boardSavable(view, { sport, now, env, payouts })) await (deps.writeSavedBoard || writeSavedBoard)(store, sport, boardRecord(view, { sport, now, env, by: 'page', tracking: view.tracking, researchTracking: view.research_tracking })).catch(() => null);
  // The model check's real lines and the NBA game spreads/totals the
  // page just read (lib/sports/line-archive.mjs); best effort, not in the response.
  await archiveLines({ store, sport, lines: view.line_index, gameLines: view.game_line_index || [], now });
  const hold = pageOnly && sport === 'nba' ? payoutsUntil(payouts, now) : null;
  const board = { schema_version: SPORTS_SCHEMA_VERSION, ...(pageOnly ? onPageDays(view, { now, tz: tz }) : view), ...(hold ? { poll_after_utc: hold } : {}) };
  return quote ? { schema_version: SPORTS_SCHEMA_VERSION, quote, board } : board;
}
