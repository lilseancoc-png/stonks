// nflverse adapter (https://github.com/nflverse/nflverse-data, CC BY 4.0).
// Pure functions: CSV rows in, Sports records out (lib/sports/schema.mjs).
// The schedule file also carries sportsbook numbers. Since adapter 2
// (2026-11-11, owner OK) the game spread and total are kept as `lines` (the
// stat model tests them as an input and keeps them only when they beat its
// holdout). Since 2026-11-12 the moneylines and spread / total prices are
// kept too, for the team game model's book comparison (lib/sports/team-model.mjs).
//
// Adapter 2 also reads the snap counts (games where a player was on the field
// but recorded no stat are missing from the weekly stats file, which inflated
// over hit rates) and the official injury and practice report.
//
// Adapter 3 (2026-11-20) keeps two-way players: a player listed on defense or
// special teams (Travis Hunter, CB) who had a target or carry in 3+ games of
// the season file is stored like a receiver or back (`twoWayPlayers`), with
// his offensive snaps. One-off trick plays (a punter's fake) stay out.
//
// Adapter 4 (2026-12-03) keeps the weekly file's advanced columns it used to
// drop (`NFL_ADVANCED`: air yards, target share, air-yards share, WOPR,
// RACR / PACR, EPA, CPOE, yards after catch, first downs, sacks). They ride in
// `stats` beside the box score; none is a pick'em stat, so they are not in
// SPORTS_STATS. lib/sports/nfl-advanced.mjs reads them (the stat model's
// `air_trend` and `qb_epa` inputs, and the averages the player view shows).
// Adapter 4 also reads the team depth charts (`depth_charts_<season>.csv`):
// each row gets `depth_starter` (1 when he was listed as a starter at his
// position before the game, 0 when listed lower, missing when not listed),
// and the players record carries the newest chart (`depth`).
import { zonedTimeUtc } from './time.mjs';
import { parseCsv, csvColumns } from './csv.mjs';
import { validateGame, validatePlayer, validatePlayerGame } from './schema.mjs';

export const NFL_ADAPTER_VERSION = 4;
const RELEASES = 'https://github.com/nflverse/nflverse-data/releases/download/';
export const NFLVERSE_URLS = Object.freeze({
  games: RELEASES + 'schedules/games.csv',
  players: RELEASES + 'players/players.csv',
  weekly: (season) => RELEASES + 'stats_player/stats_player_week_' + season + '.csv',
  snaps: (season) => RELEASES + 'snap_counts/snap_counts_' + season + '.csv',
  injuries: (season) => RELEASES + 'injuries/injuries_' + season + '.csv',
  depth: (season) => RELEASES + 'depth_charts/depth_charts_' + season + '.csv',
});

// The weekly file's advanced columns kept since adapter 4, stored under the
// same names in `stats` (`passing_interceptions` style renames are not
// needed: every name is new). Shares are 0-1; EPA, CPOE, air yards and yards
// after catch can be negative.
export const NFL_ADVANCED = Object.freeze(['sacks_suffered', 'passing_air_yards', 'passing_yards_after_catch', 'passing_first_downs',
  'passing_epa', 'passing_cpoe', 'pacr', 'rushing_first_downs', 'rushing_epa', 'receiving_air_yards', 'receiving_yards_after_catch',
  'receiving_first_downs', 'receiving_epa', 'racr', 'target_share', 'air_yards_share', 'wopr']);
// Whole-number columns (the rest keep up to three decimals).
const NFL_ADVANCED_INT = new Set(['sacks_suffered', 'passing_air_yards', 'passing_yards_after_catch', 'passing_first_downs',
  'rushing_first_downs', 'receiving_air_yards', 'receiving_yards_after_catch', 'receiving_first_downs']);
const advancedOf = (r) => Object.fromEntries(NFL_ADVANCED.map((k) => {
  const v = numOrNull(r[k]);
  return [k, v == null ? null : NFL_ADVANCED_INT.has(k) ? Math.round(v) : Math.round(v * 1000) / 1000];
}));

// Offensive players only: the stats Sports covers come from these groups.
export const NFL_POSITION_GROUPS = Object.freeze(['QB', 'RB', 'WR', 'TE']);
// A player outside those groups with a target or carry in this many games of
// one season file is a two-way player and is kept.
export const TWO_WAY_MIN_GAMES = 3;
const POST_TYPES = new Set(['WC', 'DIV', 'CON', 'SB', 'POST']);

const lower = (v) => String(v ?? '').trim().toLowerCase();
// Moved franchises under today's code (2026-12-07): nflverse's schedule still
// says OAK for the 2019 Raiders while its player stats say LV, which put
// those rows on neither team of their games. Older seasons only.
const MOVED_TEAMS = Object.freeze({ oak: 'lv', sd: 'lac', stl: 'la' });
export const nflTeam = (v) => { const t = lower(v); return MOVED_TEAMS[t] || t; };
const numOrNull = (v) => {
  const s = String(v ?? '').trim();
  if (s === '' || s === 'NA') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const intOrNull = (v) => { const n = numOrNull(v); return n == null ? null : Math.round(n); };
const textOrNull = (v, max = 80) => {
  const s = String(v ?? '').trim();
  return s && s !== 'NA' ? s.slice(0, max) : null;
};

export function nflGameId(raw) {
  return lower(raw).replace(/[^a-z0-9_]/g, '');
}

// The game total and the expected home margin (nflverse `spread_line`: a
// positive number means the home team is favored by that many points). A
// finished game keeps its closing numbers; an upcoming game has them about a
// week ahead and they move until kickoff.
// Since 2026-11-12 (team bets) the schedule's American prices ride along as
// `prices` (moneylines, spread and total odds) so the team game model can
// show the books' own no-vig chance beside its own; a price outside ±100 to
// ±100000 is left out.
const americanOrNull = (v) => { const n = intOrNull(v); return n != null && Math.abs(n) >= 100 && Math.abs(n) <= 100000 ? n : null; };
function gamePrices(r) {
  const p = { home_ml: americanOrNull(r.home_moneyline), away_ml: americanOrNull(r.away_moneyline), home_spread: americanOrNull(r.home_spread_odds), away_spread: americanOrNull(r.away_spread_odds), over: americanOrNull(r.over_odds), under: americanOrNull(r.under_odds) };
  return Object.values(p).some((v) => v != null) ? { prices: Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)) } : {};
}
function gameLines(r) {
  const total = numOrNull(r.total_line), margin = numOrNull(r.spread_line);
  if (total == null || margin == null || !(total > 0 && total <= 150) || Math.abs(margin) > 60) return {};
  return { lines: { total, home_margin: margin, source: 'nflverse', ...gamePrices(r) } };
}
// Days since each team's previous game (nflverse `home_rest` / `away_rest`).
function gameRest(r) {
  const home = intOrNull(r.home_rest), away = intOrNull(r.away_rest);
  return home == null && away == null ? {} : { rest_days: { home, away } };
}

// games.csv → one record per game in `seasons` (all seasons when omitted).
export function normalizeNflGames(rows, { seasons } = {}) {
  const want = seasons ? new Set(seasons) : null;
  const games = [], rejected = [];
  for (const r of rows) {
    const season = intOrNull(r.season);
    if (want && !want.has(season)) continue;
    const homeScore = intOrNull(r.home_score), awayScore = intOrNull(r.away_score);
    const timeKnown = /^\d{1,2}:\d{2}$/.test(String(r.gametime || '').trim());
    let start = null;
    try { start = new Date(zonedTimeUtc(String(r.gameday || '').trim(), timeKnown ? r.gametime.trim() : '13:00', 'America/New_York')).toISOString(); } catch { start = null; }
    const g = {
      sport: 'nfl',
      game_id: nflGameId(r.game_id),
      season,
      week: intOrNull(r.week),
      season_type: POST_TYPES.has(String(r.game_type || '').trim()) ? 'POST' : 'REG',
      start_utc: start,
      time_tbd: !timeKnown,
      local_date: String(r.gameday || '').trim(),
      home_team: nflTeam(r.home_team),
      away_team: nflTeam(r.away_team),
      status: homeScore != null && awayScore != null ? 'final' : 'scheduled',
      home_score: homeScore,
      away_score: awayScore,
      overtime: String(r.overtime || '').trim() === '1',
      neutral: String(r.location || '').trim() === 'Neutral',
      venue: textOrNull(r.stadium),
      roof: textOrNull(r.roof, 20),
      ...gameLines(r),
      ...gameRest(r),
      provider_ids: { nflverse: textOrNull(r.game_id, 40), espn: textOrNull(r.espn, 20), pfr: textOrNull(r.pfr, 20) },
    };
    const v = validateGame(g);
    if (v.ok) games.push(g); else rejected.push({ id: r.game_id, errors: v.errors });
  }
  games.sort((a, b) => a.start_utc.localeCompare(b.start_utc) || a.game_id.localeCompare(b.game_id));
  return { games, rejected };
}

// stats_player_week_<season>.csv → one row per player per game. nflverse
// lists only players who recorded a stat; `snaps` (normalizeNflSnaps) fills
// in the rest: every row gets the player's offensive snaps and snap share,
// and a game where he played offensive snaps with no stat row becomes a zero
// row (`source: 'snaps'`), so averages and hit rates count it.
// Two-way players of one season file: gsis id -> the offensive role his
// touches point to ('WR' when targets lead, else 'RB'), from players outside
// the offensive groups with a target or carry in TWO_WAY_MIN_GAMES+ games.
export function twoWayPlayers(rows) {
  const seen = new Map();
  for (const r of rows) {
    if (NFL_POSITION_GROUPS.includes(String(r.position_group || '').trim())) continue;
    const targets = intOrNull(r.targets) || 0, carries = intOrNull(r.carries) || 0;
    if (!(targets > 0 || carries > 0)) continue;
    const id = lower(r.player_id);
    if (!id) continue;
    const s = seen.get(id) || { games: 0, targets: 0, carries: 0 };
    s.games++; s.targets += targets; s.carries += carries;
    seen.set(id, s);
  }
  const out = new Map();
  for (const [id, s] of seen) if (s.games >= TWO_WAY_MIN_GAMES) out.set(id, s.targets >= s.carries ? 'WR' : 'RB');
  return out;
}

export function normalizeNflPlayerGames(rows, gamesById, snaps = null, twoWay = twoWayPlayers(rows)) {
  const out = [], rejected = [];
  let skipped = 0, twoWayRows = 0;
  for (const r of rows) {
    const role = NFL_POSITION_GROUPS.includes(String(r.position_group || '').trim()) ? null : twoWay.get(lower(r.player_id));
    if (!NFL_POSITION_GROUPS.includes(String(r.position_group || '').trim()) && !role) {
      if ((intOrNull(r.targets) || 0) > 0 || (intOrNull(r.carries) || 0) > 0 || (intOrNull(r.attempts) || 0) > 0) skipped++;
      continue;
    }
    const team = nflTeam(r.team), opponent = nflTeam(r.opponent_team);
    let gameId = nflGameId(r.game_id);
    let game = gamesById.get(gameId);
    if (!game) {
      // Older files can miss game_id; recover it from the schedule.
      const season = intOrNull(r.season), week = intOrNull(r.week);
      game = [...gamesById.values()].find((g) => g.season === season && g.week === week &&
        ((g.home_team === team && g.away_team === opponent) || (g.home_team === opponent && g.away_team === team)));
      gameId = game?.game_id || gameId;
    }
    if (!game) { rejected.push({ id: r.player_id + '@' + r.game_id, errors: ['game not in the schedule'] }); continue; }
    const rushTd = intOrNull(r.rushing_tds), recTd = intOrNull(r.receiving_tds);
    const row = {
      sport: 'nfl',
      player_id: lower(r.player_id),
      game_id: gameId,
      season: game.season,
      week: game.week,
      season_type: game.season_type,
      date: game.local_date,
      team,
      opponent,
      home: game.home_team === team,
      played: true,
      position: role || textOrNull(r.position, 8),
      stats: {
        passing_yards: intOrNull(r.passing_yards),
        completions: intOrNull(r.completions),
        attempts: intOrNull(r.attempts),
        passing_tds: intOrNull(r.passing_tds),
        interceptions: intOrNull(r.passing_interceptions),
        carries: intOrNull(r.carries),
        rushing_yards: intOrNull(r.rushing_yards),
        rushing_tds: rushTd,
        receptions: intOrNull(r.receptions),
        targets: intOrNull(r.targets),
        receiving_yards: intOrNull(r.receiving_yards),
        receiving_tds: recTd,
        touchdowns: rushTd == null && recTd == null ? null : (rushTd || 0) + (recTd || 0),
        ...advancedOf(r),
      },
    };
    const snap = snaps?.byKey.get(row.player_id + '|' + gameId);
    if (snap) { row.snaps = snap.snaps; row.snap_pct = snap.snap_pct; }
    // A two-way player's defense-only game (no offensive snap, no touch) is
    // not an offensive game; it stays out of his averages.
    if (role && !(row.snaps > 0) && !((row.stats.targets || 0) > 0 || (row.stats.carries || 0) > 0)) continue;
    const v = validatePlayerGame(row);
    if (v.ok) { out.push(row); if (role) twoWayRows++; } else rejected.push({ id: r.player_id + '@' + r.game_id, errors: v.errors });
  }
  const zero = { added: 0, unmapped: snaps?.unmapped || 0, skipped, two_way_players: twoWay.size, two_way_rows: twoWayRows };
  if (snaps) {
    const have = new Set(out.map((r) => r.player_id + '|' + r.game_id));
    for (const [key, snap] of snaps.byKey) {
      if (have.has(key) || !(snap.snaps > 0)) continue;
      const game = gamesById.get(snap.game_id);
      if (!game || ![game.home_team, game.away_team].includes(snap.team)) continue;
      const row = {
        sport: 'nfl', player_id: snap.player_id, game_id: game.game_id, season: game.season, week: game.week,
        season_type: game.season_type, date: game.local_date, team: snap.team,
        opponent: game.home_team === snap.team ? game.away_team : game.home_team, home: game.home_team === snap.team,
        played: true, position: twoWay.get(snap.player_id) || snap.position, snaps: snap.snaps, snap_pct: snap.snap_pct, source: 'snaps',
        stats: Object.fromEntries(NFL_ZERO_STATS.map((k) => [k, 0])),
      };
      if (validatePlayerGame(row).ok) { out.push(row); zero.added++; }
    }
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.game_id.localeCompare(b.game_id) || a.player_id.localeCompare(b.player_id));
  return { rows: out, rejected, zero };
}
const NFL_ZERO_STATS = ['passing_yards', 'completions', 'attempts', 'passing_tds', 'interceptions', 'carries', 'rushing_yards', 'rushing_tds',
  'receptions', 'targets', 'receiving_yards', 'receiving_tds', 'touchdowns'];
// Snap-count positions of the offensive groups Sports covers.
const SNAP_GROUP = { QB: 'QB', RB: 'RB', HB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE' };

// snap_counts_<season>.csv (Pro Football Reference ids) → offensive snaps per
// player and game, keyed `gsis id|game id`. `pfrToPlayer` maps a PFR id to the
// players file row (gsis id + position). Rows of other positions are skipped;
// a skill-position row with no gsis match is counted as `unmapped`.
export function normalizeNflSnaps(rows, pfrToPlayer, twoWay = null) {
  const byKey = new Map();
  let unmapped = 0;
  for (const r of rows) {
    const group = SNAP_GROUP[String(r.position || '').trim().toUpperCase()];
    const snaps = intOrNull(r.offense_snaps), pct = numOrNull(r.offense_pct);
    if (snaps == null) continue;
    const person = pfrToPlayer.get(String(r.pfr_player_id || '').trim());
    // Other positions count only for a two-way player (his offensive snaps).
    if (!group && !(person && twoWay?.has(person.player_id))) continue;
    if (!person) { if (snaps > 0) unmapped++; continue; }
    const gameId = nflGameId(r.game_id);
    byKey.set(person.player_id + '|' + gameId, {
      player_id: person.player_id, game_id: gameId, team: nflTeam(r.team),
      position: person.position || String(r.position || '').trim().toUpperCase().slice(0, 8),
      snaps, snap_pct: pct == null ? null : Math.round(Math.max(0, Math.min(1, pct)) * 1000) / 1000,
    });
  }
  return { byKey, unmapped };
}
export function pfrIndex(playerRows) {
  const out = new Map();
  for (const r of playerRows) {
    const pfr = String(r.pfr_id || '').trim(), id = lower(r.gsis_id);
    if (pfr && pfr !== 'NA' && id) out.set(pfr, { player_id: id, position: textOrNull(r.position, 8) });
  }
  return out;
}

// injuries_<season>.csv → the official NFL injury and practice report for the
// newest week in the file, one entry per player (gsis id). A team with no
// rows that week (a bye, or no report filed yet) has no entries. Game status
// is the report's designation (Out, Doubtful, Questionable; blank = no
// designation); practice is the last listed practice participation.
export function normalizeNflInjuries(rows, { season } = {}) {
  const list = rows.filter((r) => intOrNull(r.season) === season || season == null);
  const week = list.reduce((m, r) => Math.max(m, intOrNull(r.week) ?? 0), 0);
  if (!week) return { week: null, reports: [] };
  const reports = [];
  for (const r of list) {
    if (intOrNull(r.week) !== week) continue;
    const id = lower(r.gsis_id);
    if (!id) continue;
    reports.push({
      player_id: id, name: textOrNull(r.full_name) || [r.first_name, r.last_name].filter(Boolean).join(' '),
      team: lower(r.team), position: textOrNull(r.position, 8),
      game_status: textOrNull(r.report_status, 30), injury: textOrNull(r.report_primary_injury, 60) || textOrNull(r.practice_primary_injury, 60),
      practice: textOrNull(r.practice_status, 60),
    });
  }
  reports.sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
  return { week, reports };
}

// depth_charts_<season>.csv → who was listed, and who as a starter, at the
// offensive skill positions. Two layouts: to 2024 one chart per week
// (`week`, `depth_team` 1 = starter); from 2025 dated snapshots (`dt`,
// `pos_rank` 1 = starter at that slot), several a week. A player listed at
// two slots counts as a starter when he starts at either.
const DEPTH_POS = new Set(['QB', 'RB', 'WR', 'TE']);
export function normalizeNflDepth(text, { season } = {}) {
  const weeks = new Map(), days = new Map();
  const add = (map, key, id, starter) => {
    let m = map.get(key);
    if (!m) map.set(key, (m = new Map()));
    m.set(id, Math.max(m.get(id) || 0, starter));
  };
  let rows = 0;
  for (const r of csvColumns(text, ['dt', 'gsis_id', 'pos_abb', 'pos_rank', 'season', 'week', 'formation', 'position', 'depth_team'])) {
    const id = lower(r.gsis_id);
    if (!id) continue;
    if (r.dt) {
      if (!DEPTH_POS.has(r.pos_abb)) continue;
      const day = r.dt.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      add(days, day, id, intOrNull(r.pos_rank) === 1 ? 1 : 0);
    } else {
      if (r.formation !== 'Offense' || !DEPTH_POS.has(r.position) || (season != null && intOrNull(r.season) !== season)) continue;
      const week = intOrNull(r.week);
      if (!(week > 0)) continue;
      add(weeks, week, id, intOrNull(r.depth_team) === 1 ? 1 : 0);
    }
    rows++;
  }
  return { season: season ?? null, weeks, days: [...days].sort((a, b) => a[0].localeCompare(b[0])), rows };
}

// One read and parse of a season's depth chart per run, shared by rows()
// and players() (the current season's file is large). Keyed by the run's
// fetchText, so a new run reads it again.
const depthCache = new WeakMap();
export function loadNflDepth(fetchText, season) {
  let m = depthCache.get(fetchText);
  if (!m) depthCache.set(fetchText, (m = new Map()));
  if (!m.has(season)) m.set(season, Promise.resolve().then(() => fetchText(NFLVERSE_URLS.depth(season)))
    .then((csv) => (csv ? normalizeNflDepth(csv, { season }) : null)).catch(() => null));
  return m.get(season);
}

// His depth-chart flag for one game: that week's chart (to 2024), else the
// newest snapshot dated before game day, at most 10 days old. Null when he
// is not listed.
export function depthStarterFor(depth, playerId, game) {
  if (!depth || !game) return null;
  const week = depth.weeks.get(game.week);
  if (week) return week.has(playerId) ? week.get(playerId) : null;
  const list = depth.days;
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m][0] < game.local_date) lo = m + 1; else hi = m; }
  if (lo === 0) return null;
  if ((Date.parse(game.local_date) - Date.parse(list[lo - 1][0])) / 86400000 > 10) return null;
  const snap = list[lo - 1][1];
  return snap.has(playerId) ? snap.get(playerId) : null;
}

// The newest chart, for the players record: { as_of, by: Map(id → 0 / 1) } or null.
// Dated snapshots also carry the one before it (`prior_as_of`, `prior_by`):
// on game day the newest is often that morning's, which the model's check
// never reads (it reads charts dated before game day), so the live flag
// falls back to the day before (liveDepthFlag).
export function latestDepth(depth) {
  if (!depth) return null;
  if (depth.days.length) {
    const [day, by] = depth.days[depth.days.length - 1], prior = depth.days[depth.days.length - 2];
    return { as_of: day, by, ...(prior ? { prior_as_of: prior[0], prior_by: prior[1] } : {}) };
  }
  const week = Math.max(0, ...depth.weeks.keys());
  return week ? { as_of: 'week ' + week, by: depth.weeks.get(week) } : null;
}

// players.csv → the players that appear in the stored game logs, plus active
// offensive players of `season` who have not recorded a stat yet.
export function normalizeNflPlayers(rows, { keepIds, season, depth = null }) {
  const players = [];
  for (const r of rows) {
    const id = lower(r.gsis_id);
    if (!id) continue;
    const group = String(r.position_group || '').trim();
    const active = String(r.status || '').trim() === 'ACT' && NFL_POSITION_GROUPS.includes(group) && intOrNull(r.last_season) >= season;
    if (!keepIds.has(id) && !active) continue;
    const p = {
      sport: 'nfl',
      player_id: id,
      name: textOrNull(r.display_name) || [r.first_name, r.last_name].filter(Boolean).join(' '),
      position: textOrNull(r.position, 8),
      team: lower(r.latest_team) || null,
      status: textOrNull(r.status, 12),
      last_season: intOrNull(r.last_season),
      provider_ids: { gsis: textOrNull(r.gsis_id, 20), espn: textOrNull(r.espn_id, 20), pfr: textOrNull(r.pfr_id, 20), nfl: textOrNull(r.nfl_id, 20) },
    };
    // The newest depth chart (adapter 4): listed as a starter or lower.
    if (depth?.by?.has(id) || depth?.prior_by?.has(id)) {
      p.depth = depth.by.has(id) ? { starter: depth.by.get(id) === 1, as_of: depth.as_of } : {};
      if (depth.prior_by?.has(id)) Object.assign(p.depth, { prior_starter: depth.prior_by.get(id) === 1, prior_as_of: depth.prior_as_of });
    }
    if (validatePlayer(p).ok) players.push(p);
  }
  players.sort((a, b) => a.name.localeCompare(b.name) || a.player_id.localeCompare(b.player_id));
  return players;
}

// Data checks on the advanced columns and depth charts (adapter 4), per
// season: how many stat rows carry them, team-games whose target shares do
// not add up to about 1, rows whose target share disagrees with targets /
// the team's targets, and team-games with no quarterback listed as a
// starter (a backup who started for an injured or rested starter: 7-9% of
// team games on the 2025-26 dated charts, 13-14% on the 2022-24 weekly ones,
// so only above 20% does it mean a broken chart).
// Counts only.
export function advancedCheck(rows) {
  const stat = rows.filter((r) => r.source !== 'snaps');
  const teamGames = new Map();
  for (const r of stat) {
    const k = r.team + '|' + r.game_id;
    const t = teamGames.get(k) || { share: 0, targets: 0, rows: [], qbStarter: false, depth: 0 };
    if (typeof r.stats?.target_share === 'number') t.share += r.stats.target_share;
    t.targets += r.stats?.targets || 0;
    t.rows.push(r);
    if (typeof r.depth_starter === 'number') { t.depth++; if (r.depth_starter === 1 && r.position === 'QB') t.qbStarter = true; }
    teamGames.set(k, t);
  }
  let shareOff = 0, rowOff = 0, noQb = 0, withDepth = 0;
  for (const t of teamGames.values()) {
    if (t.targets >= 10 && Math.abs(t.share - 1) > 0.1) shareOff++;
    for (const r of t.rows) if (t.targets > 0 && typeof r.stats?.target_share === 'number' && Math.abs(r.stats.target_share - (r.stats.targets || 0) / t.targets) > 0.05) rowOff++;
    if (t.depth) { withDepth++; if (!t.qbStarter) noQb++; }
  }
  return { stat_rows: stat.length, advanced_rows: stat.filter((r) => typeof r.stats?.target_share === 'number').length,
    depth_rows: stat.filter((r) => typeof r.depth_starter === 'number').length, team_games: teamGames.size,
    target_share_sum_off: shareOff, target_share_row_off: rowOff, team_games_with_depth: withDepth, team_games_no_qb_starter: noQb };
}

// The ingest adapter (lib/sports/ingest.mjs).
export const NFL_SOURCE = Object.freeze({
  sport: 'nfl', source: 'nflverse', version: NFL_ADAPTER_VERSION,
  // Two seasons hold too few passing games to check the model, so three
  // older finished seasons are kept for it (about 6,500 rows each).
  modelHistory: 3,
  // Three more finished seasons for history only (logs, averages, hit
  // counts, matchups; never the model), fetched once each (2026-12-07).
  archiveHistory: 3,
  // The team game model reads eight more seasons of games from the same
  // schedule file (not stored): more games for its favorite-number weights
  // (wins by 3 and 7) and its market check.
  teamHistory: 8,
  async games(fetchText, seasons, notes) {
    const csv = await fetchText(NFLVERSE_URLS.games);
    if (!csv) throw new Error('nflverse schedule file is unavailable');
    const { games, rejected } = normalizeNflGames(parseCsv(csv), { seasons });
    if (rejected.length) notes.push(rejected.length + ' schedule rows failed validation and were skipped');
    return new Map(seasons.map((s) => [s, games.filter((g) => g.season === s)]));
  },
  // The snap counts need the players file (PFR → gsis ids). A missing snap
  // file (not published yet) leaves the stat rows as they are and says so.
  async rows(fetchText, season, seasonGames) {
    const csv = await fetchText(NFLVERSE_URLS.weekly(season));
    if (csv == null) return null;
    const gamesById = new Map(seasonGames.map((g) => [g.game_id, g]));
    let snaps = null;
    const notes = [];
    const [snapCsv, playersCsv] = await Promise.all([fetchText(NFLVERSE_URLS.snaps(season)), fetchText(NFLVERSE_URLS.players)]);
    const weekly = parseCsv(csv), twoWay = twoWayPlayers(weekly);
    if (snapCsv && playersCsv) snaps = normalizeNflSnaps(parseCsv(snapCsv), pfrIndex(parseCsv(playersCsv)), twoWay);
    else notes.push(`${season}: snap counts unavailable; games with no stat line are missing`);
    const out = normalizeNflPlayerGames(weekly, gamesById, snaps, twoWay);
    // Depth charts (adapter 4): a missing file leaves `depth_starter` off.
    const depth = await loadNflDepth(fetchText, season);
    let depthRows = 0;
    if (depth) {
      for (const row of out.rows) {
        const f = depthStarterFor(depth, row.player_id, gamesById.get(row.game_id));
        if (f != null) { row.depth_starter = f; depthRows++; }
      }
    }
    // A missing chart is reported by `check` (the share of rows with a flag),
    // not as a note: the status message has room for one line only.
    // Each player's name, for a history-only season's own record (the
    // players file lists only current players).
    const names = [];
    if (playersCsv) {
      const ids = new Set(out.rows.map((r) => r.player_id));
      for (const r of parseCsv(playersCsv)) {
        const id = lower(r.gsis_id);
        if (ids.has(id)) names.push({ player_id: id, name: textOrNull(r.display_name) || [r.first_name, r.last_name].filter(Boolean).join(' ') });
      }
    }
    return { ...out, names, notes, integrity: { depth_chart: Boolean(depth), depth_chart_rows: depthRows, zero_stat_games_added: out.zero.added, snap_rows_unmatched: out.zero.unmapped, snap_counts: Boolean(snaps),
      two_way_players: out.zero.two_way_players, two_way_rows: out.zero.two_way_rows, other_position_rows_skipped: out.zero.skipped } };
  },
  async players(fetchText, rowsBySeason, current) {
    const csv = await fetchText(NFLVERSE_URLS.players);
    if (!csv) throw new Error('nflverse players file is unavailable');
    const keepIds = new Set([...rowsBySeason.values()].flat().map((r) => r.player_id));
    // The newest depth chart rides on each listed player (`depth`); the file
    // is the one the current season's rows already read.
    const depth = latestDepth(await loadNflDepth(fetchText, current));
    return { players: normalizeNflPlayers(parseCsv(csv), { keepIds, season: current, depth }), notes: depth ? [] : ['current depth chart unavailable'] };
  },
  // Daily checks of the advanced columns and the depth chart (adapter 4).
  async check(fetchText, { rowsBySeason, players, current, now = Date.now(), refreshed = null }) {
    const warnings = [], advanced = {};
    for (const [season, rows] of rowsBySeason) {
      if (refreshed && !refreshed.has(season)) continue;
      const c = advancedCheck(rows);
      advanced[season] = c;
      if (c.stat_rows && c.advanced_rows < c.stat_rows * 0.95) warnings.push(`${season}: ${c.stat_rows - c.advanced_rows} stat rows lack the advanced columns`);
      if (c.target_share_sum_off > c.team_games * 0.02) warnings.push(`${season}: ${c.target_share_sum_off} team games whose target shares do not add up to 1`);
      if (c.target_share_row_off > c.advanced_rows * 0.02) warnings.push(`${season}: ${c.target_share_row_off} rows whose target share disagrees with their targets`);
      if (c.team_games_with_depth && c.team_games_no_qb_starter > c.team_games_with_depth * 0.2) warnings.push(`${season}: ${c.team_games_no_qb_starter} team games with no quarterback listed as a starter`);
      if (c.stat_rows && c.depth_rows < c.stat_rows * 0.6) warnings.push(`${season}: only ${c.depth_rows} of ${c.stat_rows} rows carry a depth-chart flag`);
    }
    // The newest depth chart rides the players record; in season it should
    // be a few days old at most.
    const dates = (players || []).map((p) => p.depth?.as_of).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '')).sort();
    const newest = dates[dates.length - 1] || null;
    const ageDays = newest ? Math.round((now - Date.parse(newest + 'T12:00:00Z')) / 86400000) : null;
    const listed = (players || []).filter((p) => p.depth).length;
    const inSeason = [...(rowsBySeason.get(current) || [])].some((r) => (now - Date.parse(r.date + 'T12:00:00Z')) / 86400000 < 10);
    if (inSeason && (ageDays == null || ageDays > 10)) warnings.push(`current depth chart is ${ageDays == null ? 'missing' : ageDays + ' days old'}`);
    return { advanced, depth_chart: { as_of: newest, age_days: ageDays, players_listed: listed }, warnings };
  },
  // Extra records for the current season: the official injury report. A
  // missing file is noted and never fails the run.
  async extras(fetchText, current, notes) {
    const csv = await fetchText(NFLVERSE_URLS.injuries(current)).catch(() => null);
    if (!csv) { notes.push('official injury report unavailable'); return {}; }
    const { week, reports } = normalizeNflInjuries(parseCsv(csv), { season: current });
    return { injuries: { season: current, week, source: 'nflverse (official NFL injury report)', reports } };
  },
});
