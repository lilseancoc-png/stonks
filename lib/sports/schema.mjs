// Sports record contracts (roadmap V4 §3.2 / §4). Every adapter (nflverse,
// hoopR, an owner CSV) normalizes into these shapes before anything is stored,
// so the boards, Pick Builder, models and MCP read one format. Validators
// return { ok, errors } and never throw on bad input.
import { createHash } from 'node:crypto';

export const SPORTS_SCHEMA_VERSION = 1;
// MLB and soccer joined on 2026-12-01 (owner ask): same records, pages,
// forecasts, game bets, Pick Builder and MCP tools as NBA and NFL.
export const SPORTS = Object.freeze(['nba', 'nfl', 'mlb', 'soccer']);
export const SPORT_LABELS = Object.freeze({ nba: 'NBA', nfl: 'NFL', mlb: 'MLB', soccer: 'Soccer' });
// Soccer is one Sports league made of these competitions (ESPN league
// codes), chosen 2026-12-01: the Premier League and the other four big
// European leagues (the ones PrizePicks and the books post the most player
// lines for), MLS (the US league) and the Champions League (where those
// clubs meet). Every soccer game and player row carries `league`.
export const SOCCER_LEAGUES = Object.freeze([
  { id: 'eng.1', label: 'Premier League', short: 'EPL', country: 'England' },
  { id: 'esp.1', label: 'LaLiga', short: 'LaLiga', country: 'Spain' },
  { id: 'ger.1', label: 'Bundesliga', short: 'BUN', country: 'Germany' },
  { id: 'ita.1', label: 'Serie A', short: 'SA', country: 'Italy' },
  { id: 'fra.1', label: 'Ligue 1', short: 'L1', country: 'France' },
  { id: 'usa.1', label: 'MLS', short: 'MLS', country: 'USA' },
  { id: 'uefa.champions', label: 'Champions League', short: 'UCL', country: 'Europe' },
]);
export const SOCCER_LEAGUE_IDS = Object.freeze(SOCCER_LEAGUES.map((l) => l.id));

// Every stat the Sports pages show and the Pick Builder takes, per league,
// in picker order. `group` sorts the pickers and table column sets (main,
// combo, more). `model: true` marks the stats with a fitted forecast; the
// list must match MODEL_SPECS in lib/sports/models.mjs (sports-smoke checks
// it). `parts` makes a combo: a weighted sum of stored stats, worked out when
// a row is read (statValue), so stored seasons never need a new download.
// `zeroMissing` counts a blank part as 0 while at least one part is present:
// nflverse leaves a column blank when a player had none of that stat. An NBA
// combo needs every part (a blank there means the player did not play).
// The fantasy score uses PrizePicks' published NBA scoring.
export const STAT_GROUPS = Object.freeze([['main', 'Main'], ['combo', 'Combos'], ['more', 'More']]);
export const SPORTS_STATS = Object.freeze({
  nba: Object.freeze([
    { id: 'points', label: 'Points', short: 'Pts', group: 'main', model: true },
    { id: 'rebounds', label: 'Rebounds', short: 'Reb', group: 'main', model: true },
    { id: 'assists', label: 'Assists', short: 'Ast', group: 'main', model: true },
    { id: 'threes', label: '3-pointers made', short: '3PM', group: 'main', model: true },
    { id: 'steals', label: 'Steals', short: 'Stl', group: 'main', model: true },
    { id: 'blocks', label: 'Blocks', short: 'Blk', group: 'main', model: true },
    { id: 'turnovers', label: 'Turnovers', short: 'TO', group: 'main', model: true },
    { id: 'pra', label: 'Points + rebounds + assists', short: 'PRA', group: 'combo', model: true, parts: [['points', 1], ['rebounds', 1], ['assists', 1]] },
    { id: 'pts_reb', label: 'Points + rebounds', short: 'P+R', group: 'combo', model: true, parts: [['points', 1], ['rebounds', 1]] },
    { id: 'pts_ast', label: 'Points + assists', short: 'P+A', group: 'combo', model: true, parts: [['points', 1], ['assists', 1]] },
    { id: 'reb_ast', label: 'Rebounds + assists', short: 'R+A', group: 'combo', model: true, parts: [['rebounds', 1], ['assists', 1]] },
    { id: 'blk_stl', label: 'Blocks + steals', short: 'B+S', group: 'combo', model: true, parts: [['blocks', 1], ['steals', 1]] },
    { id: 'fantasy', label: 'Fantasy score (PrizePicks scoring)', short: 'Fan', group: 'combo', parts: [['points', 1], ['rebounds', 1.2], ['assists', 1.5], ['steals', 3], ['blocks', 3], ['turnovers', -1]] },
    // Yes / no milestones (Kalshi-style): 1 when two (three) of points,
    // rebounds, assists, steals and blocks reach 10, else 0. Bet as over 0.5.
    { id: 'double_double', label: 'Double-double (1 = yes)', short: 'DD', group: 'combo', tens: ['points', 'rebounds', 'assists', 'steals', 'blocks'], need: 2 },
    { id: 'triple_double', label: 'Triple-double (1 = yes)', short: 'TD3', group: 'combo', tens: ['points', 'rebounds', 'assists', 'steals', 'blocks'], need: 3 },
    { id: 'field_goals_made', label: 'Field goals made', short: 'FGM', group: 'more' },
    { id: 'field_goals_attempted', label: 'Field goals attempted', short: 'FGA', group: 'more' },
    { id: 'three_attempts', label: '3-pointers attempted', short: '3PA', group: 'more' },
    { id: 'free_throws_made', label: 'Free throws made', short: 'FTM', group: 'more' },
    { id: 'free_throws_attempted', label: 'Free throws attempted', short: 'FTA', group: 'more' },
    { id: 'offensive_rebounds', label: 'Offensive rebounds', short: 'OReb', group: 'more' },
    { id: 'defensive_rebounds', label: 'Defensive rebounds', short: 'DReb', group: 'more', parts: [['rebounds', 1], ['offensive_rebounds', -1]] },
  ]),
  nfl: Object.freeze([
    { id: 'passing_yards', label: 'Passing yards', short: 'Pass yds', group: 'main', model: true },
    { id: 'receptions', label: 'Receptions', short: 'Rec', group: 'main', model: true },
    { id: 'rushing_yards', label: 'Rushing yards', short: 'Rush yds', group: 'main', model: true },
    { id: 'receiving_yards', label: 'Receiving yards', short: 'Rec yds', group: 'main', model: true },
    { id: 'touchdowns', label: 'Rush + rec TDs', short: 'TD', group: 'main' },
    { id: 'rush_rec_yards', label: 'Rush + rec yards', short: 'R+R yds', group: 'combo', model: true, parts: [['rushing_yards', 1], ['receiving_yards', 1]], zeroMissing: true },
    { id: 'pass_rush_yards', label: 'Pass + rush yards', short: 'P+R yds', group: 'combo', model: true, parts: [['passing_yards', 1], ['rushing_yards', 1]], zeroMissing: true },
    { id: 'completions', label: 'Pass completions', short: 'Cmp', group: 'more', model: true },
    { id: 'attempts', label: 'Pass attempts', short: 'Att', group: 'more', model: true },
    { id: 'passing_tds', label: 'Passing TDs', short: 'Pass TD', group: 'more' },
    { id: 'interceptions', label: 'Interceptions thrown', short: 'INT', group: 'more' },
    { id: 'carries', label: 'Rush attempts', short: 'Car', group: 'more', model: true },
    { id: 'targets', label: 'Targets', short: 'Tgt', group: 'more' },
    { id: 'rushing_tds', label: 'Rushing TDs', short: 'Rush TD', group: 'more' },
    { id: 'receiving_tds', label: 'Receiving TDs', short: 'Rec TD', group: 'more' },
  ]),
  // MLB (2026-12-01): hitters' stats run on plate appearances, pitchers' on
  // batters faced (lib/sports/models.mjs). Stat ids never repeat another
  // sport's combo id (statValue finds combos by id). Fantasy scores use
  // PrizePicks' published MLB scoring; a quality start (6+ innings, 3 or
  // fewer earned runs) and a win are stored per pitching row for it.
  mlb: Object.freeze([
    { id: 'hits', label: 'Hits', short: 'H', group: 'main', model: true },
    { id: 'total_bases', label: 'Total bases', short: 'TB', group: 'main', model: true },
    { id: 'runs', label: 'Runs', short: 'R', group: 'main', model: true },
    { id: 'rbis', label: 'RBIs', short: 'RBI', group: 'main', model: true },
    { id: 'batter_strikeouts', label: 'Hitter strikeouts', short: 'K (bat)', group: 'main', model: true },
    { id: 'walks', label: 'Walks', short: 'BB', group: 'main', model: true },
    { id: 'pitcher_strikeouts', label: 'Pitcher strikeouts', short: 'K', group: 'main', model: true },
    { id: 'pitching_outs', label: 'Pitching outs', short: 'Outs', group: 'main', model: true },
    { id: 'hits_allowed', label: 'Hits allowed', short: 'HA', group: 'main', model: true },
    { id: 'earned_runs', label: 'Earned runs allowed', short: 'ER', group: 'main', model: true },
    { id: 'walks_allowed', label: 'Walks allowed', short: 'BBA', group: 'main', model: true },
    { id: 'hits_runs_rbis', label: 'Hits + runs + RBIs', short: 'H+R+RBI', group: 'combo', model: true, parts: [['hits', 1], ['runs', 1], ['rbis', 1]] },
    { id: 'singles', label: 'Singles', short: '1B', group: 'combo', parts: [['hits', 1], ['doubles', -1], ['triples', -1], ['home_runs', -1]] },
    { id: 'hitter_fantasy', label: 'Hitter fantasy score (PrizePicks scoring)', short: 'H Fan', group: 'combo', parts: [['hits', 3], ['doubles', 2], ['triples', 5], ['home_runs', 7], ['runs', 2], ['rbis', 2], ['walks', 2], ['hit_by_pitch', 2], ['stolen_bases', 5]], zeroMissing: true, needs: ['hits'] },
    { id: 'pitcher_fantasy', label: 'Pitcher fantasy score (PrizePicks scoring)', short: 'P Fan', group: 'combo', parts: [['pitcher_wins', 6], ['quality_starts', 4], ['earned_runs', -3], ['pitcher_strikeouts', 3], ['pitching_outs', 1]], zeroMissing: true, needs: ['pitching_outs'] },
    { id: 'home_runs', label: 'Home runs', short: 'HR', group: 'more' },
    { id: 'doubles', label: 'Doubles', short: '2B', group: 'more' },
    { id: 'triples', label: 'Triples', short: '3B', group: 'more' },
    { id: 'stolen_bases', label: 'Stolen bases', short: 'SB', group: 'more' },
    { id: 'hit_by_pitch', label: 'Hit by pitch', short: 'HBP', group: 'more' },
    { id: 'at_bats', label: 'At bats', short: 'AB', group: 'more' },
    { id: 'plate_appearances', label: 'Plate appearances', short: 'PA', group: 'more' },
    { id: 'pitches_thrown', label: 'Pitches thrown', short: 'Pitches', group: 'more', model: true },
    { id: 'batters_faced', label: 'Batters faced', short: 'BF', group: 'more' },
    { id: 'home_runs_allowed', label: 'Home runs allowed', short: 'HRA', group: 'more' },
    { id: 'pitcher_wins', label: 'Pitcher win (1 = yes)', short: 'W', group: 'more' },
    { id: 'quality_starts', label: 'Quality start (1 = yes)', short: 'QS', group: 'more' },
  ]),
  // Soccer (2026-12-01): every stat runs on minutes played. ESPN's match
  // files carry no passes, tackles or clearances, so those PrizePicks lines
  // cannot be checked here.
  soccer: Object.freeze([
    { id: 'shots', label: 'Shots', short: 'Sh', group: 'main', model: true },
    { id: 'shots_on_target', label: 'Shots on target', short: 'SoT', group: 'main', model: true },
    { id: 'goals', label: 'Goals', short: 'G', group: 'main', model: true },
    { id: 'assists', label: 'Assists', short: 'Ast', group: 'main', model: true },
    { id: 'saves', label: 'Goalie saves', short: 'Sv', group: 'main', model: true },
    { id: 'fouls', label: 'Fouls committed', short: 'Fls', group: 'main', model: true },
    { id: 'fouls_drawn', label: 'Fouls drawn', short: 'FD', group: 'main', model: true },
    { id: 'goals_assists', label: 'Goals + assists', short: 'G+A', group: 'combo', model: true, parts: [['goals', 1], ['assists', 1]] },
    { id: 'yellow_cards', label: 'Yellow cards', short: 'YC', group: 'more' },
    { id: 'red_cards', label: 'Red cards', short: 'RC', group: 'more' },
    { id: 'offsides', label: 'Offsides', short: 'Off', group: 'more' },
    { id: 'goals_conceded', label: 'Goals allowed (goalkeepers)', short: 'GA', group: 'more' },
  ]),
});

export const PERIODS = Object.freeze(['full_game']);
export const SIDES = Object.freeze(['over', 'under']);
export const GAME_STATUSES = Object.freeze(['scheduled', 'in_progress', 'final', 'postponed', 'canceled']);
// Pick'em apps, plus (2026-11-12) a sportsbook and Kalshi for parlays priced in odds.
export const OPERATORS = Object.freeze(['prizepicks', 'underdog', 'betr', 'sportsbook', 'kalshi', 'polymarket', 'other']);
export const SOURCES = Object.freeze(['manual', 'screenshot', 'import', 'provider']);

const ID_RE = /^[a-z0-9][a-z0-9_.:-]{0,95}$/;
const isoOk = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));
const nonNegInt = (v) => Number.isInteger(v) && v >= 0;
const text = (v, max = 120) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

function check(errors, cond, msg) { if (!cond) errors.push(msg); }
function done(errors) { return { ok: errors.length === 0, errors }; }
function sportOk(errors, sport) { check(errors, SPORTS.includes(sport), 'sport must be ' + SPORTS.join(', ')); }

export function statIds(sport, { modeledOnly = false } = {}) {
  return (SPORTS_STATS[sport] || []).filter((s) => !modeledOnly || s.model).map((s) => s.id);
}

const COMBOS = new Map(SPORTS.flatMap((sp) => SPORTS_STATS[sp].filter((s) => s.parts || s.tens).map((s) => [s.id, s])));

// One stat's value in a stored player-game row: a stored stat, a combo worked
// out from its parts, or NBA minutes. Null when the row cannot give one.
export function statValue(row, stat) {
  if (!row) return null;
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  if (stat === 'minutes') return ok(row.minutes) ? row.minutes : null;
  const def = COMBOS.get(stat);
  if (!def) return ok(row.stats?.[stat]) ? row.stats[stat] : null;
  if (def.tens) {
    // Needs points, rebounds and assists; a blank steal or block counts as 0.
    if (!['points', 'rebounds', 'assists'].every((k) => ok(row.stats?.[k]))) return null;
    return def.tens.filter((k) => ok(row.stats?.[k]) && row.stats[k] >= 10).length >= def.need ? 1 : 0;
  }
  // `needs`: parts that must be present (a fantasy score needs the row to be
  // a batting or a pitching line, not a blank one).
  if (def.needs && !def.needs.every((k) => ok(row.stats?.[k]))) return null;
  let sum = 0, present = 0;
  for (const [part, weight] of def.parts) {
    const v = row.stats?.[part];
    if (ok(v)) { sum += weight * v; present++; } else if (!def.zeroMissing) return null;
  }
  return present ? Math.round(sum * 10) / 10 : null;
}

export function validId(v) { return typeof v === 'string' && ID_RE.test(v); }

export function validateGame(g) {
  const e = [];
  if (!g || typeof g !== 'object') return done(['game must be an object']);
  sportOk(e, g.sport);
  check(e, validId(g.game_id), 'game_id is required');
  check(e, Number.isInteger(g.season) && g.season >= 1946 && g.season <= 2100, 'season must be a year');
  if (g.sport === 'soccer') check(e, SOCCER_LEAGUE_IDS.includes(g.league), 'soccer games need a known league');
  check(e, isoOk(g.start_utc), 'start_utc must be an ISO timestamp');
  check(e, validId(g.home_team) && validId(g.away_team) && g.home_team !== g.away_team, 'home_team and away_team must be two team ids');
  check(e, GAME_STATUSES.includes(g.status), 'status is not recognized');
  if (g.status === 'final') check(e, nonNegInt(g.home_score) && nonNegInt(g.away_score), 'a final game needs both scores');
  if (g.week != null) check(e, Number.isInteger(g.week) && g.week >= 0 && g.week <= 30, 'week must be 0-30');
  // Game spread and total (since 2026-11-11): the total and the expected
  // home margin (positive = home favored).
  if (g.lines != null) check(e, typeof g.lines === 'object' && Number.isFinite(g.lines.total) && g.lines.total > 0 && g.lines.total <= 400 &&
    Number.isFinite(g.lines.home_margin) && Math.abs(g.lines.home_margin) <= 60, 'lines need a total and a home margin');
  return done(e);
}

export function validatePlayer(p) {
  const e = [];
  if (!p || typeof p !== 'object') return done(['player must be an object']);
  sportOk(e, p.sport);
  check(e, validId(p.player_id), 'player_id is required');
  check(e, text(p.name, 80), 'name is required');
  check(e, p.provider_ids && typeof p.provider_ids === 'object' && !Array.isArray(p.provider_ids), 'provider_ids must be an object');
  if (Array.isArray(p.teams)) {
    for (const t of p.teams) check(e, validId(t.team) && /^\d{4}-\d{2}-\d{2}$/.test(t.from) && (t.to == null || /^\d{4}-\d{2}-\d{2}$/.test(t.to)), 'team memberships need team, from and optional to dates');
  }
  return done(e);
}

// One player in one game. `played: false` is a DNP and keeps zero minutes;
// it is stored, never silently dropped, so hit rates can count it.
// Stats that can be below zero: yards (a loss), and since NFL adapter 4 the
// advanced columns (EPA, CPOE, air yards behind the line, RACR / PACR, and
// the air-yards share and WOPR of a catch behind the line).
const NEGATIVE_YARDS = new Set(['passing_yards', 'rushing_yards', 'receiving_yards', 'passing_air_yards', 'receiving_air_yards',
  'passing_yards_after_catch', 'receiving_yards_after_catch']);
const SIGNED_STATS = new Set(['passing_epa', 'rushing_epa', 'receiving_epa', 'passing_cpoe', 'racr', 'pacr', 'air_yards_share', 'wopr']);
export function validatePlayerGame(r) {
  const e = [];
  if (!r || typeof r !== 'object') return done(['player game must be an object']);
  sportOk(e, r.sport);
  check(e, validId(r.player_id) && validId(r.game_id), 'player_id and game_id are required');
  check(e, validId(r.team) && validId(r.opponent) && r.team !== r.opponent, 'team and opponent are required');
  check(e, typeof r.home === 'boolean', 'home must be true or false');
  check(e, typeof r.played === 'boolean', 'played must be true or false');
  const stats = r.stats && typeof r.stats === 'object' ? r.stats : null;
  check(e, !!stats, 'stats must be an object');
  if (stats) {
    for (const [k, v] of Object.entries(stats)) {
      check(e, v === null || (typeof v === 'number' && Number.isFinite(v) && v >= (SIGNED_STATS.has(k) ? -999 : NEGATIVE_YARDS.has(k) ? -99 : 0)), `stat ${k} must be a number or null`);
    }
    if (r.sport === 'nba' && r.played) check(e, typeof r.minutes === 'number' && r.minutes >= 0 && r.minutes <= 70, 'NBA rows need minutes when played');
    // Soccer minutes include stoppage and extra time (at most 130).
    if (r.sport === 'soccer' && r.played) check(e, typeof r.minutes === 'number' && r.minutes >= 0 && r.minutes <= 130, 'soccer rows need minutes when played');
    if (r.sport === 'soccer') check(e, SOCCER_LEAGUE_IDS.includes(r.league), 'soccer rows need a known league');
    if (r.sport === 'mlb' && stats.hits != null && stats.at_bats != null) check(e, stats.hits <= stats.at_bats, 'hits cannot exceed at bats');
    if (r.sport === 'nfl' && stats.receptions != null && stats.targets != null) check(e, stats.receptions <= stats.targets, 'receptions cannot exceed targets');
  }
  if (r.snaps != null) check(e, Number.isInteger(r.snaps) && r.snaps >= 0 && r.snaps <= 150, 'snaps must be a whole number');
  if (r.snap_pct != null) check(e, typeof r.snap_pct === 'number' && r.snap_pct >= 0 && r.snap_pct <= 1, 'snap share must be 0-1');
  if (r.depth_starter != null) check(e, r.depth_starter === 0 || r.depth_starter === 1, 'depth_starter must be 0 or 1');
  return done(e);
}

// A line the owner saw on an operator's app (typed in or read from a
// screenshot by Claude/ChatGPT). Observations are appended, never edited.
export function validateMarketObservation(o) {
  const e = [];
  if (!o || typeof o !== 'object') return done(['observation must be an object']);
  sportOk(e, o.sport);
  check(e, OPERATORS.includes(o.operator), 'operator is not recognized');
  check(e, validId(o.game_id) && validId(o.player_id), 'game_id and player_id are required');
  check(e, statIds(o.sport).includes(o.stat), 'stat is not supported for this sport');
  check(e, PERIODS.includes(o.period || 'full_game'), 'period must be full_game');
  check(e, SIDES.includes(o.side), 'side must be over or under');
  check(e, typeof o.threshold === 'number' && Number.isFinite(o.threshold) && o.threshold >= 0 && o.threshold <= 1000 && Math.round(o.threshold * 2) === o.threshold * 2, 'threshold must be a whole or half number');
  check(e, isoOk(o.observed_at), 'observed_at must be an ISO timestamp');
  check(e, SOURCES.includes(o.source), 'source is not recognized');
  return done(e);
}

// Stable id for one market over time (V4 §4): it stays the same when the
// threshold moves from 19.5 to 21.5, so line movement is a series of
// observations under one key. The threshold and side are NOT in the key.
export function marketSeriesKey(o, { comparisonFamily = 'over_under', contractFamily = 'pickem', settlementRuleVersion = 1 } = {}) {
  const parts = [o.operator, o.sport, o.game_id, o.player_id, o.stat, o.period || 'full_game', comparisonFamily, contractFamily, 'v' + settlementRuleVersion];
  if (parts.some((p) => typeof p !== 'string' || !p)) throw new Error('market series key needs operator, sport, game, player and stat');
  return 'ms_' + createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24);
}
