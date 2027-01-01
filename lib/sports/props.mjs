// One player prop from each team, ranked from live lines and the same
// stored history/matchup/model used elsewhere in Sports. Ranking is an
// experimental research score, never an entry win probability or payout.
import { buildBoard, buildGame, storedSeasons, foldName } from './read.mjs';
import { unpackRows } from './rows.mjs';
import { statValue } from './schema.mjs';
import { forecastStat, gameEnvironment, gameLinesView, gamesMissed, MODEL_SPECS, positionGroup, regularMinutes, regularVolume, teamFinalDates, teamRecentGames, teamRestDays, teamVolume, vacatedShares, VACATED } from './models.mjs';
import { fresh, LINE_MAX_AGE_MS, INJURY_MAX_AGE_MS, teamCode } from './prop-sources.mjs';
import { localDate } from './time.mjs';
import { archivedGameLine } from './line-archive.mjs';
import { NBA_ALPHA_VERSION, NFL_MARKET_VERSION, nbaPicksExpiry, selectNBAProps, selectNBAOpportunities, selectNFLProps } from './nba-market.mjs';
import { nbaRoleScenario, nbaTeamOpportunity } from './nba-role.mjs';
import { nbaSlateComparisons } from './nba-slate.mjs';
import { nbaTeamMatchup } from './nba-team-context.mjs';
import { nbaConfirmedLineup, nbaLineupMiss, nbaLineupRole } from './nba-lineups.mjs';
import { indexNBATracking, nbaOpportunityForecast } from './nba-tracking.mjs';
import { MLB_TEAM_NAMES } from './mlb-statsapi.mjs';
import { soccerTeamByName } from './espn-soccer.mjs';
import { liveDepthFlag } from './nfl-advanced.mjs';
import { nbaSelectiveVersion, nbaMarketFloor, nbaOpportunityEligible, nbaUsesLineupFallback, NBA_FEED_MISS } from './nba-selection.mjs';
import { swingTag, distributionsOn } from './distribution.mjs';
import { hitText, tiesOut } from './ties.mjs';
import { sleeperOn } from './sleeper.mjs';
import { absentFrom, currentTeam, finalsByTeam, nflRosterAbsence } from './rosters.mjs';
export { currentTeam } from './rosters.mjs';

const DAY = 86400000;
// props-rank-4 (2026-11-11): the model covers 21 stats (was 4) and NBA
// forecasts count regular teammates listed out.
export const PROP_RANK_VERSION = 'props-rank-4';
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const round = (n) => n == null ? null : Math.round(n * 100) / 100;
const nameKey = (n) => foldName(n).replace(/\s+(jr|sr|ii|iii|iv)$/, '');
export const OUT = /^(out|doubtful|suspended|inactive|injured reserve|ir|pup|reserve|physically unable to perform)$/i;
export const UNCERTAIN = /questionable|game.time decision|day.to.day|unknown/i;
const LIMITED = /\b(?:minutes? (?:limit|restriction|cap)s?|limited (?:minutes|snaps)|limited to [\w -]+ (?:minutes|snaps)|snap (?:count|limit)|minutes (?:will be|are|will remain) (?:capped|limited))\b/i;
// A report whose words say he will not play counts as out.
const WONT_PLAY = /\b(?:will not|won't) (?:play|suit up|be available)\b/i;
export function restricted(detail = '') {
  const text = String(detail).replace(/[’‘]/g, "'").replace(/[–—]/g, '-');
  if (/\b(?:will not|won't) (?:play|suit up|be available)\b/i.test(text)) return true;
  // Remove explicit clearances, not arbitrary clauses containing "no".
  const clearance = /\b(?:(?:no|without)\s+(?:(?:a|any|strict|hard|reported|expected)\s+)*|(?:won't|will not|doesn't|does not|isn't expected to|is not expected to)\s+(?:have|face|be on|be under)\s+(?:(?:a|any|strict|hard)\s+)*|not\s+(?:on|under|subject to)\s+(?:(?:a|any)\s+)*)(?:minutes?|snap)\s+(?:limit|restriction|cap|count)s?\b/gi;
  return LIMITED.test(text.replace(clearance, ''));
}
const TEAM_NAMES = {
  nba: ['atl|Atlanta Hawks', 'bkn|Brooklyn Nets', 'bos|Boston Celtics', 'cha|Charlotte Hornets', 'chi|Chicago Bulls', 'cle|Cleveland Cavaliers', 'dal|Dallas Mavericks', 'den|Denver Nuggets', 'det|Detroit Pistons', 'gs|Golden State Warriors', 'hou|Houston Rockets', 'ind|Indiana Pacers', 'lac|Los Angeles Clippers|LA Clippers', 'lal|Los Angeles Lakers', 'mem|Memphis Grizzlies', 'mia|Miami Heat', 'mil|Milwaukee Bucks', 'min|Minnesota Timberwolves', 'no|New Orleans Pelicans', 'ny|New York Knicks', 'okc|Oklahoma City Thunder', 'orl|Orlando Magic', 'phi|Philadelphia 76ers', 'phx|Phoenix Suns', 'por|Portland Trail Blazers', 'sa|San Antonio Spurs', 'sac|Sacramento Kings', 'tor|Toronto Raptors', 'utah|Utah Jazz', 'wsh|Washington Wizards'],
  nfl: ['ari|Arizona Cardinals', 'atl|Atlanta Falcons', 'bal|Baltimore Ravens', 'buf|Buffalo Bills', 'car|Carolina Panthers', 'chi|Chicago Bears', 'cin|Cincinnati Bengals', 'cle|Cleveland Browns', 'dal|Dallas Cowboys', 'den|Denver Broncos', 'det|Detroit Lions', 'gb|Green Bay Packers', 'hou|Houston Texans', 'ind|Indianapolis Colts', 'jax|Jacksonville Jaguars', 'kc|Kansas City Chiefs', 'lv|Las Vegas Raiders', 'lac|Los Angeles Chargers', 'la|Los Angeles Rams', 'mia|Miami Dolphins', 'min|Minnesota Vikings', 'ne|New England Patriots', 'no|New Orleans Saints', 'nyg|New York Giants', 'nyj|New York Jets', 'phi|Philadelphia Eagles', 'pit|Pittsburgh Steelers', 'sea|Seattle Seahawks', 'sf|San Francisco 49ers', 'tb|Tampa Bay Buccaneers', 'ten|Tennessee Titans', 'was|Washington Commanders'],
};
TEAM_NAMES.mlb = Object.entries(MLB_TEAM_NAMES).map(([code, name]) => code + '|' + name + (code === 'ath' ? '|Oakland Athletics' : ''));
// Team code -> full name, for the site's props board search (2026-12-13).
export function teamFullName(sport, code) {
  const row = (TEAM_NAMES[sport] || []).find((r) => r.split('|')[0] === String(code || '').toLowerCase());
  return row ? row.split('|')[1] : null;
}
// Days since a player's last game before his role counts as missing: NBA and
// MLB play most days, NFL weekly, soccer about weekly with international breaks.
export const ROLE_FRESH_DAYS = { nba: 10, nfl: 21, mlb: 10, soccer: 24 };
// Days a stored stat model stays current for ranking (the job refits daily
// in season).
export const MODEL_FRESH_DAYS = { nba: 7, mlb: 7 };
function franchise(name, sport) {
  for (const row of TEAM_NAMES[sport] || []) {
    const [code, ...names] = row.split('|');
    if (names.some((n) => foldName(n) === foldName(name))) return code;
  }
  return teamCode(name, sport);
}
export function lineMatchesGame(line, game, sport) {
  return Math.abs(Date.parse(line.start_utc) - Date.parse(game.start_utc)) <= 10 * 60000 &&
    franchise(line.home_team, sport) === teamCode(game.home_team, sport) && franchise(line.away_team, sport) === teamCode(game.away_team, sport);
}
export function reportFor(player, reports, team, sport) {
  const id = String(player.provider_ids?.espn || '');
  const exact = id ? reports.filter((i) => i.espn_id === id) : [];
  const matches = exact.length ? exact : reports.filter((i) => (!id || !i.espn_id) && nameKey(i.name) === nameKey(player.name) &&
    (!i.team && !i.team_name || teamCode(i.team || franchise(i.team_name, sport), sport) === team));
  // Conflicting reports should never accidentally turn an Out into Active.
  return matches.find((i) => OUT.test(i.status)) || matches.find((i) => UNCERTAIN.test(i.status)) || matches[0] || null;
}
// Regular teammates the injury report lists as Out or Doubtful for a game on
// `date`: players whose latest stored game before that date was with
// `team`, matched to the report the same way as the player himself
// (reportFor). NBA: each with his average minutes as a regular; the stat
// model raises the forecast by the measured share of those minutes. NFL
// (since 2026-11-20): each with his targets and carries as a regular, and
// `vacated`, their share of the team's (models.mjs VACATED).
// `exclude`: the player being forecast. That player's own listing never
// counts as a teammate out (an injured player's forecast would otherwise
// rise by their own minutes).
export function teamAbsence({ sport, team, date, reports, players, rows, exclude = null }) {
  const out = { minutes: 0, players: [] };
  // NFL: the roster file can say someone is out when no report does.
  if (!team || !date || !Array.isArray(reports) || (!reports.length && sport !== 'nfl')) return out;
  if (sport === 'nfl') return nflTeamAbsence({ team, date, reports, players, rows, exclude });
  if (sport !== 'nba') return out;
  const byPlayer = new Map();
  for (const r of rows || []) {
    if (!(r.date < date)) continue;
    const list = byPlayer.get(r.player_id);
    if (list) list.push(r); else byPlayer.set(r.player_id, [r]);
  }
  for (const [pid, list] of byPlayer) {
    if (exclude && pid === exclude) continue;
    list.sort((a, b) => b.date.localeCompare(a.date) || String(b.game_id).localeCompare(String(a.game_id)));
    if (list[0].team !== team) continue;
    const person = (players || []).find((x) => x.player_id === pid);
    if (!person) continue;
    const report = reportFor(person, reports, team, sport);
    if (!report || !OUT.test(report.status)) continue;
    const minutes = regularMinutes(list, team, date);
    if (minutes) out.players.push({ player_id: pid, name: person.name, status: report.status, minutes: round(minutes) });
  }
  out.players.sort((a, b) => b.minutes - a.minutes || a.player_id.localeCompare(b.player_id));
  out.minutes = round(out.players.reduce((a, b) => a + b.minutes, 0)) || 0;
  return out;
}
// A teammate's listing: ESPN's report, or when it says nothing about him the
// roster file (rosters.mjs nflRosterAbsence, since 2026-12-29: ESPN lists 25
// names a team, so Saquon Barkley on injured reserve was on no report and
// nobody was given his carries). "Active" on another team's report is no
// word on this team's game.
function nflListing(person, reports, team) {
  const own = reportFor(person, reports, team, 'nfl'), at = own && !OUT.test(own.status) && (own.team || own.team_name) ? teamCode(own.team || franchise(own.team_name, 'nfl'), 'nfl') : null;
  return (at && at !== team ? null : own) || nflRosterAbsence(person, team);
}
function nflTeamAbsence({ team, date, reports, players, rows, exclude }) {
  const out = { minutes: 0, players: [], vacated: null };
  const before = (rows || []).filter((r) => r.date < date);
  const gameIds = teamRecentGames(before, team, date);
  const byPlayer = new Map();
  for (const r of before) { const l = byPlayer.get(r.player_id); if (l) l.push(r); else byPlayer.set(r.player_id, [r]); }
  // Newest first for every player, the one being forecast too: the handover
  // below reads his last game (until 2026-12-29 his rows stayed oldest first,
  // so his own page, the Pick Builder and the MCP handed him nothing).
  for (const list of byPlayer.values()) list.sort((a, b) => b.date.localeCompare(a.date) || String(b.game_id).localeCompare(String(a.game_id)));
  for (const [pid, list] of byPlayer) {
    if (exclude && pid === exclude) continue;
    if (list[0].team !== team) continue;
    const person = (players || []).find((x) => x.player_id === pid);
    if (!person) continue;
    const report = nflListing(person, reports, team);
    if (!report || !OUT.test(report.status)) continue;
    const v = regularVolume(list, team, date, gameIds);
    if (v) out.players.push({ player_id: pid, name: person.name, status: report.status, targets: v.targets, carries: v.carries, ...(report.from_roster ? { from_roster: true, detail: report.detail } : {}) });
  }
  out.players.sort((a, b) => (b.targets + b.carries) - (a.targets + a.carries) || a.player_id.localeCompare(b.player_id));
  out.vacated = vacatedShares(out.players, teamVolume(before, team, gameIds));
  out.redistributed = redistributeVolume({ team, date, gameIds, byPlayer, players, reports, outs: out.players });
  return out;
}
// Vacated opportunity (2026-12-13 audit: Dylan Sampson's carries over 12.5
// was given 8.5% against the books' 47.8% after his teammate Quinshon Judkins
// was ruled out; the team-level `vacated` factor never moved a backup's own
// carries). For each regular ruled Out (or IR, suspended, inactive; not
// Doubtful), REDISTRIBUTE.keep of his recent carries and targets per game go
// to his teammates in the same position group, split by their own carries
// and targets over the team's last 4 games. Teammates listed Out or Doubtful
// themselves get none. Returns { [player_id]: { carries, targets, from } } for
// models.mjs forecastStat `redistributed`; the forecast then leaves the
// vacated factor out for him so the absence is not counted twice.
// The share handed on is 0.4 since 2026-12-29 (0.8 before): over 75 games this
// season with a rushing teammate officially out, 0.8 projected 55.6 rushing
// yards, 0.4 projects 45.3 and they ran for 46.9 (the rest goes to other
// positions, or the team runs less). SPORTS_NFL_FILL_IN=0 brings 0.8 back.
export const REDISTRIBUTE = Object.freeze({ keep: 0.4, keepBefore: 0.8, ruledOut: /^(out|suspended|inactive|injured reserve|ir|pup|reserve|physically unable to perform)$/i });
export const fillInShare = (env = process.env) => (String(env?.SPORTS_NFL_FILL_IN ?? '').trim() === '0' ? REDISTRIBUTE.keepBefore : REDISTRIBUTE.keep);
function redistributeVolume({ team, date, gameIds, byPlayer, players, reports, outs }) {
  const result = {};
  if (!gameIds?.length) return result;
  const keep = fillInShare(), ids = new Set(gameIds), personOf = (pid) => (players || []).find((x) => x.player_id === pid);
  const groupOf = (pid) => positionGroup('nfl', byPlayer.get(pid)?.[0]?.position || personOf(pid)?.position);
  for (const o of outs || []) {
    if (!REDISTRIBUTE.ruledOut.test(o.status)) continue;
    const group = groupOf(o.player_id);
    if (group === 'other') continue;
    const mates = [];
    for (const [pid, list] of byPlayer) {
      if (pid === o.player_id || list[0].team !== team || groupOf(pid) !== group) continue;
      if (Date.parse(date + 'T12:00:00Z') - Date.parse(list[0].date + 'T12:00:00Z') > VACATED.windowDays * DAY) continue;
      const person = personOf(pid), report = person ? nflListing(person, reports, team) : null;
      if (report && OUT.test(report.status)) continue;
      const played = list.filter((r) => r.played && ids.has(r.game_id));
      if (!played.length) continue;
      const per = (k) => played.reduce((a, r) => a + (r.stats?.[k] || 0), 0) / gameIds.length;
      mates.push({ pid, carries: per('carries'), targets: per('targets') });
    }
    for (const k of ['carries', 'targets']) {
      const total = mates.reduce((a, m) => a + m[k], 0);
      if (!(o[k] > 0) || !(total > 0)) continue;
      for (const m of mates) {
        if (!(m[k] > 0)) continue;
        const r = result[m.pid] ||= { carries: 0, targets: 0, from: [] };
        r[k] = round(r[k] + keep * o[k] * m[k] / total);
        if (!r.from.includes(o.name)) r.from.push(o.name);
      }
    }
  }
  return result;
}
function hitCounts(rows, stat, side, line) {
  const values = rows.filter((r) => r.played).map((r) => statValue(r, stat)).filter((v) => v != null);
  return { games: values.length, hits: values.filter((v) => side === 'over' ? v > line : v < line).length,
    pushes: values.filter((v) => v === line).length, average: round(mean(values)) };
}
// A one-standard-error Wilson lower bound discounts a small run of wins.
function lowerRate(hits, games) {
  if (!games) return 0;
  const p = hits / games;
  return (p + 0.5 / games - Math.sqrt(p * (1 - p) / games + 0.25 / games ** 2)) / (1 + 1 / games);
}
// "C.J." and "CJ" read the same; "Herb" matches "Herbert" on the same last
// name (variant check only, never for two players on one team).
const compactKey = (n) => nameKey(n).replace(/\b([a-z]) (?=[a-z]\b)/g, '$1');
function nameParts(n) {
  const k = compactKey(n).split(' ');
  return { first: k[0] || '', last: k.slice(1).join(' ') };
}
function variantOf(a, b) {
  const x = nameParts(a), y = nameParts(b);
  if (!x.last || x.last !== y.last || !x.first || !y.first) return false;
  const [s, l] = x.first.length <= y.first.length ? [x.first, y.first] : [y.first, x.first];
  return s.length >= 3 && l.startsWith(s);
}
// Matches a PrizePicks line to one stored player: ESPN id when the feed has
// one, else the exact name, else a name variant, always among players whose
// current team is in this game. `team_changed`: the only player of that name
// in the league is on another team in the stored data (a move since his
// last stored game), so his role with this team is not measured yet.
export function playerFor(line, players, historyByPlayer, game, sport = 'nba') {
  const espn = /^espn:(.+)$/.exec(line.provider_player_id || '')?.[1];
  const teams = [game.home_team, game.away_team];
  const team = (p) => currentTeam(p, historyByPlayer.get(p.player_id), sport);
  const byId = espn ? players.filter((p) => String(p.provider_ids?.espn || '') === espn) : [];
  if (byId.length === 1) return teams.includes(team(byId[0])) ? { player: byId[0], how: 'id' } : { player: byId[0], how: 'id', team_changed: true };
  const want = nameKey(line.player_name), compact = compactKey(line.player_name);
  const named = players.filter((p) => nameKey(p.name) === want || compactKey(p.name) === compact);
  const inGame = named.filter((p) => teams.includes(team(p)));
  if (inGame.length === 1) return { player: inGame[0], how: 'name' };
  if (inGame.length > 1) return null;
  const variants = players.filter((p) => teams.includes(team(p)) && variantOf(p.name, line.player_name));
  if (variants.length === 1) return { player: variants[0], how: 'variant' };
  if (variants.length > 1) return null;
  // NBA only: NFL teams come from the current roster file, so a name on
  // neither roster is a different player.
  if (sport === 'nba' && named.length === 1) return { player: named[0], how: 'name', team_changed: true };
  return null;
}
function split(rows, pred, stat, side, threshold) { return hitCounts(rows.filter(pred), stat, side, threshold); }
function workload(sport, stat) {
  if (sport === 'nba' || sport === 'soccer') return { unit: 'minutes', parts: ['minutes'] };
  if (sport === 'mlb') return MODEL_SPECS.mlb?.[stat]?.opportunity === 'batters_faced' || /^(pitcher_|pitching_|hits_allowed|earned_runs|walks_allowed|pitches_thrown)/.test(stat)
    ? { unit: 'batters faced', parts: ['batters_faced'] } : { unit: 'plate appearances', parts: ['plate_appearances'] };
  if (stat === 'pass_rush_yards') return { unit: 'pass attempts + carries', parts: ['attempts', 'carries'] };
  if (stat === 'rush_rec_yards' || stat === 'touchdowns') return { unit: 'carries + targets', parts: ['carries', 'targets'] };
  if (['passing_yards', 'passing_tds', 'interceptions', 'completions', 'attempts'].includes(stat)) return { unit: 'pass attempts', parts: ['attempts'] };
  if (['rushing_yards', 'rushing_tds', 'carries'].includes(stat)) return { unit: 'carries', parts: ['carries'] };
  return { unit: 'targets', parts: ['targets'] };
}

// keepWeak: keep lines under the 0.50 rank bar as candidates (NFL book picks,
// where the books' price, not the rank, chooses).
// keepQuestionable (2026-12-11, the MCP board): a player listed questionable,
// day-to-day or on a minutes limit stays on the list with `availability`
// set, so his lines can be seen; he is never one of the game's picks. Off
// (the scan, the Owner board's picks): he is skipped as `questionable`.
// `sleeper` (NFL, 2026-12-13): the Sleeper record, whose same-day depth order
// wins over an older nflverse chart (nfl-advanced.mjs liveDepthSource).
export function rankGameProps({ sport, game, lines, injuries, players, rows, model, matchup, allGames, now, includeCandidates = false, nbaResearch = false, keepWeak = false, nbaContext = null, keepQuestionable = false, sleeper = null }) {
  const nflDepth = sport === 'nfl' ? sleeper : null;
  const result = { game_id: game.game_id, home_team: game.home_team, away_team: game.away_team, picks: [], candidates: 0, skipped: {}, availability: [], state: 'ready', message: null };
  if (nbaResearch) result.decisions = [];
  // Every current line matched to a stored player, for the line archive
  // (lib/sports/line-archive.mjs). Not enumerable: never in a response.
  const matched = [];
  Object.defineProperty(result, 'matched_lines', { value: matched });
  // How each line was tied to a stored player, and the names that were not
  // (for the job log's counts and the integrity check). Not enumerable.
  const matching = {}, unmatchedNames = new Set();
  Object.defineProperty(result, 'matching', { value: matching });
  Object.defineProperty(result, 'unmatched_names', { value: unmatchedNames });
  // Why lines found no confirmed lineup role (2026-12-05, log only).
  const lineupMiss = {};
  Object.defineProperty(result, 'lineup_miss', { value: lineupMiss });
  // Why each matched player's lines were left out (for the star check on the
  // MCP board). Not enumerable.
  const playerSkips = {};
  Object.defineProperty(result, 'player_skips', { value: playerSkips });
  let currentLine, currentPlayer = null;
  const skip = (reason) => {
    result.skipped[reason] = (result.skipped[reason] || 0) + 1;
    if (currentPlayer) (playerSkips[currentPlayer] ||= {})[reason] = (playerSkips[currentPlayer][reason] || 0) + 1;
    if (nbaResearch) result.decisions.push({ line: currentLine, state: 'rejected', reason });
  };
  if (game.status !== 'scheduled' || game.time_tbd || !(Date.parse(game.start_utc) > now)) return { ...result, state: 'closed', message: 'Pregame picks close when a game starts or is postponed.' };
  if (injuries.state !== 'ok' || !fresh(injuries.observed_utc, now, INJURY_MAX_AGE_MS)) return { ...result, state: 'waiting', message: 'Waiting for a current injury report before ranking picks.' };
  const date = localDate(Date.parse(game.start_utc), 'America/New_York');
  const history = rows.filter((r) => r.date < date);
  const byPlayer = new Map();
  for (const r of history) {
    if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []);
    byPlayer.get(r.player_id).push(r);
  }
  for (const rs of byPlayer.values()) rs.sort((a, b) => b.date.localeCompare(a.date));
  const reports = injuries.reports || [];
  const teams = [game.away_team, game.home_team];
  result.availability = reports.map((i) => ({ name: i.name,
    team: teams.includes(teamCode(i.team, sport)) ? teamCode(i.team, sport) : franchise(i.team_name, sport), status: i.status, detail: i.detail, report_utc: i.report_utc,
    ...(i.status_source ? { status_source: i.status_source, ...(i.espn_status && i.espn_status !== i.status ? { espn_status: i.espn_status } : {}) } : {}) }))
    .filter((i) => teams.includes(i.team));
  const candidates = [];
  const teamTotals = nbaResearch ? nbaTeamOpportunity(history) : null;
  const absences = new Map();
  const absenceOf = (team) => {
    if (!absences.has(team)) absences.set(team, teamAbsence({ sport, team, date, reports, players, rows: history }));
    return absences.get(team);
  };
  // NFL: a regular only the roster file has as out is listed with the reports.
  if (sport === 'nfl') for (const t of teams) for (const x of absenceOf(t).players) if (x.from_roster) result.availability.push({ name: x.name, team: t, status: x.status, detail: x.detail, report_utc: null, status_source: 'roster' });
  // NBA: the team games each teammate missed (rosters.mjs absentFrom), read
  // only for the ones listed out.
  const absentGames = new Map(), absentOf = (pid, team) => {
    const key = pid + '|' + team;
    if (!absentGames.has(key)) absentGames.set(key, absentFrom(players.find((x) => x.player_id === pid), byPlayer.get(pid) || [], team, { finals: teamFinals(), rows }));
    return absentGames.get(key);
  };
  let teamFinalsMap = null;
  const teamFinals = () => (teamFinalsMap ||= sport === 'nba' ? finalsByTeam(allGames, date) : new Map());
  // Return from absence: the team's finished games from the schedule.
  const finals = new Map();
  const finalsOf = (team) => {
    if (!finals.has(team)) finals.set(team, teamFinalDates(allGames, team));
    return finals.get(team);
  };
  for (const line of lines) {
    currentLine = line; currentPlayer = null;
    if (!(Date.parse(line.start_utc) > now) || !lineMatchesGame(line, game, sport) || !fresh(line.observed_utc, now, LINE_MAX_AGE_MS)) continue;
    const found = playerFor(line, players, byPlayer, game, sport);
    if (!found) { skip('unmatched_player'); unmatchedNames.add(line.player_name); continue; }
    const p = found.player;
    currentPlayer = p.player_id;
    matching[found.how] = (matching[found.how] || 0) + 1;
    if (found.team_changed) { skip('team_changed'); continue; }
    // player_name / side / event_id / last_change_at: for the line history
    // (lib/sports/line-history.mjs), which ties book prices and Demon lines
    // to the same stored player by the feed's name and event.
    const matchedLine = { ...(line.offer_type ? { offer_type: line.offer_type } : {}), game_id: game.game_id, player_id: p.player_id, stat: line.stat, threshold: line.threshold, observed_utc: line.observed_utc, start_utc: game.start_utc,
      player_name: line.player_name, side: line.side, event_id: line.event_id || null, feed_start_utc: line.start_utc, last_change_at: line.last_change_at || null };
    matched.push(matchedLine);
    const rs = byPlayer.get(p.player_id) || [], latest = rs[0], nowTeam = currentTeam(p, rs, sport), report = reportFor(p, reports, nowTeam || latest?.team, sport);
    // Out (or "will not play") is skipped. Questionable, day-to-day or a
    // minutes limit: skipped from the picks; kept on the MCP board, tagged.
    const isOut = report && (OUT.test(report.status) || WONT_PLAY.test(String(report.detail || '').replace(/[’‘]/g, "'")));
    if (isOut) { skip('out'); continue; }
    const unsure = report && (UNCERTAIN.test(report.status) || restricted(report.detail));
    if (unsure && !keepQuestionable) { skip('questionable'); continue; }
    if (sport === 'nfl' && p.status && !/^ACT$/i.test(p.status)) { skip('not_on_active_roster'); continue; }
    if (!latest || !latest.played || !fresh(latest.date + 'T00:00:00Z', now, (ROLE_FRESH_DAYS[sport] || 21) * DAY)) { skip('recent_role_missing'); continue; }
    // Moved teams since his last stored game: no measured role here yet.
    if (nowTeam && latest.team !== nowTeam) { skip('team_changed'); continue; }
    const team = latest.team, home = team === game.home_team, opponent = home ? game.away_team : game.home_team;
    const lineup = nbaContext && nbaConfirmedLineup(nbaContext.lineups, line, team, now);
    const lineupRole = lineup && nbaLineupRole(lineup, p.name, line.provider_player_id);
    if (lineupRole === 'inactive') { skip('confirmed_inactive'); continue; }
    const starting = lineupRole === 'starter' ? true : lineupRole === 'bench' ? false : null;
    // nba-market-5 (2026-12-13): a feed-level lineup miss falls back to the
    // ESPN injury report (fresh, checked above; he is not listed Out or
    // questionable or he was skipped). The line is marked lineup-unconfirmed.
    let fallbackLineup = null;
    if (nbaContext && starting === null) {
      const why = nbaLineupMiss(nbaContext.lineups, line, team, now, p.name, line.provider_player_id) || 'other';
      lineupMiss[why] = (lineupMiss[why] || 0) + 1;
      if (nbaContext.fallback && NBA_FEED_MISS.includes(why)) {
        // nba-market-6: `report` says the league's own report was laid over
        // ESPN's for this read (nba_official) or not (espn).
        fallbackLineup = { role: null, confirmed: false, source: 'injury_report', report: injuries.official?.state === 'ok' ? 'nba_official' : 'espn', miss: why, observed_utc: injuries.observed_utc };
        lineupMiss.injury_report_fallback = (lineupMiss.injury_report_fallback || 0) + 1;
      }
    }
    // Trades change role; only use this team's most recent stint for the
    // core ranking. Older teams still contribute to labeled opponent splits.
    const stint = [];
    for (const r of rs) { if (r.team !== team) break; stint.push(r); }
    const recent = stint.filter((r) => r.played && statValue(r, line.stat) != null).slice(0, 20);
    const H = hitCounts(recent, line.stat, line.side, line.threshold);
    if (H.games < 8) { skip('insufficient_history'); continue; }
    const last5 = hitCounts(recent.slice(0, 5), line.stat, line.side, line.threshold);
    const last10 = hitCounts(recent.slice(0, 10), line.stat, line.side, line.threshold);
    // Context only (never in the rank): the last 50 with this team.
    const last50 = hitCounts(stint.filter((r) => r.played && statValue(r, line.stat) != null).slice(0, 50), line.stat, line.side, line.threshold);
    // Steady or swingy (lib/sports/distribution.mjs, 2026-12-11): his spread
    // over the last 50 with this team against the usual spread at his
    // average. A tag on the card only, never in the rank.
    const swing = distributionsOn() ? swingTag({ values: stint.filter((r) => r.played).map((r) => statValue(r, line.stat)).filter((v) => v != null), sport, stat: line.stat, model }) : null;
    const group = positionGroup(sport, latest.position || p.position), dir = line.side === 'over' ? 1 : -1;
    const modelFresh = model && fresh(model.as_of_date + 'T00:00:00Z', now, (MODEL_FRESH_DAYS[sport] || 14) * DAY);
    const fc = MODEL_SPECS[sport]?.[line.stat] && modelFresh
      ? forecastStat({ sport, stat: line.stat, history: stint, home, opponent, group, model, side: line.side, threshold: line.threshold, season: game.season ?? null, absent: absenceOf(team).minutes, env: gameEnvironment(game, team),
        starting, missed: gamesMissed(stint, team, date, finalsOf(team)), vacated: absenceOf(team).vacated || null, restDays: teamRestDays(finalsOf(team), date),
        depth: sport === 'nfl' ? liveDepthFlag(p, date, nflDepth) : null, redistributed: absenceOf(team).redistributed?.[p.player_id] || null }) : null;
    // The model's forecast and his last-10 average, for the line history's
    // book-grid freeze (graded against the books, lib/sports/book-accuracy.mjs).
    if (fc?.status === 'ok' && Number.isFinite(fc.mean)) matchedLine.model_mean = fc.mean;
    if (Number.isFinite(last10.average)) matchedLine.last10_avg = last10.average;
    const defense = matchup?.allowed_by?.[opponent]?.[group]?.[line.stat] ?? matchup?.stats?.[opponent]?.allowed?.[line.stat] ?? null;
    const league = matchup?.league?.allowed_by?.[group]?.[line.stat] ?? matchup?.league?.allowed?.[line.stat] ?? null;
    const defenseRank = matchup?.allowed_by_rank?.[opponent]?.[group]?.[line.stat] ?? matchup?.stats?.[opponent]?.allowed_rank?.[line.stat] ?? null;
    const evidence = [
      { label: 'Recent form', text: `${hitText(last5)} last 5${tiesOut(last5)} and ${hitText(last10)} last 10${tiesOut(last10)} cleared this side; last-10 average ${last10.average}.` },
      { label: 'Availability', text: report ? (report.status_source === 'nba_official' ? `${report.status} on the NBA's official report: ${report.official_reason || report.detail || 'Listed on the latest report.'}` : `${report.status}: ${report.detail || 'Listed on the latest report.'}`)
        : injuries.none ? 'Not checked: there is no free soccer injury report. Check the lineup before the match.'
        : injuries.official?.state === 'ok' ? "Not listed on the latest ESPN injury report or the NBA's official report; starting lineup is not confirmed." : 'Not listed on the latest ESPN injury report; starting lineup is not confirmed.' },
    ];
    let score = lowerRate(H.hits, H.games), modelOut = null;
    // A stat whose live record trails a coin flip (2026-12-13, models.mjs
    // LIVE_RECORD_RULE) gives no chance: ranked on history only.
    if (fc?.status === 'ok' && fc.chance_hidden) {
      modelOut = fc;
      evidence.push({ label: 'Stat model', text: `Forecast ${fc.mean}. ${fc.chance_hidden.note}` });
    } else if (fc?.status === 'ok') {
      const stress = Math.min(fc.probability, fc.sensitivity.opportunity_down_10, fc.sensitivity.opportunity_up_10);
      score = 0.6 * stress + 0.4 * score - (fc.quality === 'validated' ? 0 : 0.025);
      modelOut = fc;
      evidence.push({ label: 'Stat model', text: `Forecast ${fc.mean}; ${Math.round(fc.probability * 100)}% for this side (${fc.quality}). Expected ${fc.expected_opportunity} ${fc.unit}; opponent factor ${fc.opponent_factor}. Chance falls to ${Math.round(stress * 100)}% in the ±10% workload check.` });
      // His own width (sports-model-12): only when it moved this line's chance.
      const pw = fc.player_width;
      if (pw && pw.here !== 1 && Number.isFinite(pw.over) && Number.isFinite(pw.league_over)) {
        const mine = line.side === 'under' ? 1 - pw.over : pw.over, lg = line.side === 'under' ? 1 - pw.league_over : pw.league_over;
        evidence.push({ label: 'Player width', text: `His results swing ×${pw.factor} the league's spread around our forecasts (last ${pw.games} games); this line is far from his forecast, so ${Math.round(mine * 100)}% instead of ${Math.round(lg * 100)}% at the league's spread.` });
      }
    }
    if (modelOut?.redistributed) evidence.push({ label: 'Vacated opportunity', text: `${modelOut.redistributed.from.join(', ')} ruled out: about ${modelOut.redistributed.added} more ${modelOut.unit} a game for him in the forecast (his share of the same position group's recent volume).` });
    const teamContext = sport === 'nba' && modelFresh ? (modelOut?.team_context || nbaTeamMatchup(model.context?.nba_team_context, team, opponent)) : null;
    if (teamContext) {
      const t = teamContext, show = (v) => Number(v.toFixed(1));
      evidence.push({ label: 'Team efficiency', text: `${team.toUpperCase()}: offense ${show(t.own.offensive_rating)}, defense ${show(t.own.defensive_rating)}, net ${show(t.own.net_rating)}. ${opponent.toUpperCase()}: offense ${show(t.opposing.offensive_rating)}, defense ${show(t.opposing.defensive_rating)}, net ${show(t.opposing.net_rating)} per 100 estimated possessions. Lower defensive rating is better. Last ${t.own.games}/${t.opposing.games} complete games, pulled toward league average; through ${t.as_of_date}. ${t.efficiency?.applied ? `This stat's forecast is adjusted ×${t.efficiency.factor}.` : 'Context only: no tested efficiency adjustment for this stat.'}` });
      evidence.push({ label: 'Game pace', text: `${team.toUpperCase()} ${show(t.own.pace)}, ${opponent.toUpperCase()} ${show(t.opposing.pace)}; matchup estimate ${show(t.expected_pace)} possessions per 48 minutes. ${t.pace_adjustment?.applied ? `This stat's forecast is adjusted ×${t.pace_adjustment.factor}.` : 'Context only: no tested pace adjustment for this stat.'}` });
    }
    if (defense != null && league > 0) {
      const bump = Math.max(-0.03, Math.min(0.03, (defense / league - 1) * dir * 0.15));
      // Existing forecasts already include defense; do not count it twice.
      if (!modelOut || modelOut.chance_hidden) score += bump;
      evidence.push({ label: 'Opponent defense', text: `${opponent.toUpperCase()} allows ${defense} to ${group} per game vs ${league} league average${defenseRank ? `; rank ${defenseRank}/${matchup.teams_ranked} (1 = fewest allowed)` : ''}.` });
    } else evidence.push({ label: 'Opponent defense', text: 'Not enough stored team games for this stat and position.' });
    const vs = split(rs, (r) => r.opponent === opponent, line.stat, line.side, line.threshold);
    const location = split(recent, (r) => r.home === home, line.stat, line.side, line.threshold);
    const env = gameEnvironment(game, team);
    if (env) evidence.push({ label: 'Game lines', text: `Spread ${env.team_margin === 0 ? 'pick’em' : `${team.toUpperCase()} ${env.team_margin > 0 ? '−' : '+'}${Math.abs(env.team_margin)}`}, total ${env.total}: implied team total ${env.team_total}${modelOut?.game_lines?.applied ? ' (in the forecast)' : ' (shown only; not used in this stat’s forecast)'}.` });
    evidence.push({ label: 'Matchup & location', text: `${vs.games ? `Vs ${opponent.toUpperCase()}: average ${vs.average}, ${hitText(vs)} cleared${tiesOut(vs)}` : 'No stored meetings for this player'}; ${home ? 'home' : 'away'}: ${hitText(location)} cleared${tiesOut(location)} (average ${location.average ?? '—'}).` });
    const { unit, parts } = workload(sport, line.stat);
    const volume = (r) => {
      const values = parts.map((key) => key === 'minutes' ? r.minutes : r.stats?.[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      return values.length ? values.reduce((a, b) => a + b, 0) : null;
    };
    const vol5 = mean(recent.slice(0, 5).map(volume).filter((n) => typeof n === 'number'));
    const vol10 = mean(recent.slice(0, 10).map(volume).filter((n) => typeof n === 'number'));
    if (vol5 != null && vol10 > 0 && vol5 < vol10 * 0.85 && line.side === 'over') score -= 0.04;
    const prevGame = allGames.filter((g) => g.status === 'final' && [g.home_team, g.away_team].includes(team) && Date.parse(g.start_utc) < Date.parse(game.start_utc)).sort((a, b) => b.start_utc.localeCompare(a.start_utc))[0];
    const rest = prevGame ? Math.round((Date.parse(date + 'T12:00Z') - Date.parse((prevGame.local_date || localDate(Date.parse(prevGame.start_utc), 'America/New_York')) + 'T12:00Z')) / DAY) : null;
    if (sport === 'nba' && rest === 1 && line.side === 'over') score -= 0.015;
    evidence.push({ label: 'Workload & rest', text: `${vol5 == null ? 'Workload unavailable' : `${round(vol5)} ${unit} last 5 vs ${round(vol10)} last 10`}; ${rest == null ? 'prior team game unavailable' : `${rest} calendar day(s) since the previous team game${rest === 1 && sport === 'nba' ? ' (back-to-back)' : ''}`}.` });
    const availability = lineup ? result.availability.filter((i) => i.team !== team || !UNCERTAIN.test(i.status) ||
      !['starter', 'bench', 'inactive'].includes(nbaLineupRole(lineup, i.name))).concat(
      lineup.players.filter((p) => p.role === 'inactive' && !result.availability.some((i) =>
        i.team === team && nameKey(i.name) === p.name && OUT.test(i.status))).map((p) => ({ name: p.name, team, status: 'Inactive' }))) : result.availability;
    const outs = availability.filter((i) => i.team === team && OUT.test(i.status));
    let measured = 0;
    const absenceSplits = [];
    for (const out of outs.slice(0, 8)) {
      const teammate = players.find((x) => nameKey(x.name) === nameKey(out.name));
      if (!teammate) continue;
      const dnp = absentOf(teammate.player_id, team);
      const without = split(recent, (r) => dnp.has(r.game_id), line.stat, line.side, line.threshold);
      if (without.games < 3) continue;
      measured++;
      absenceSplits.push({ player_id: teammate.player_id, name: out.name, ...without });
      // The forecast already raised for teammates out; do not count it twice.
      if (!modelOut?.teammates_out?.applied || modelOut.chance_hidden) score += Math.max(-0.015, Math.min(0.015, (lowerRate(without.hits, without.games) - lowerRate(H.hits, H.games)) * 0.08));
      evidence.push({ label: 'Teammate absence', text: `Without ${out.name}: average ${without.average}, ${hitText(without)} cleared${tiesOut(without)}. Small observational split, not a causal forecast.` });
    }
    if (outs.length && !measured) evidence.push({ label: 'Teammate absence', text: `${outs.map((i) => i.name).join(', ')} out/doubtful. Too few games without them to estimate this player's change in role.` });
    const unresolved = availability.filter((i) => i.team === team && UNCERTAIN.test(i.status) && nameKey(i.name) !== nameKey(p.name));
    if (unresolved.length) { score -= 0.02; evidence.push({ label: 'Lineup risk', text: `Teammate status unresolved: ${unresolved.map((i) => i.name).join(', ')}. Role may change.` }); }
    const opponentReports = result.availability.filter((i) => i.team === opponent);
    if (opponentReports.length) evidence.push({ label: 'Opponent availability', text: `${opponentReports.map((i) => i.name + ': ' + i.status).join('; ')}. Historical defensive rates do not quantify the effect of these absences.` });
    if (report && !/^(active|available|probable)$/i.test(report.status)) score -= 0.03;
    if (unsure) evidence.push({ label: 'His availability', text: `Listed ${report.status}${report.detail ? ': ' + String(report.detail).slice(0, 140) : ''}. Not a pick until he is confirmed.` });
    if (score < 0.50 && !nbaResearch && !keepWeak) { skip('weak_evidence'); continue; }
    const role = nbaResearch ? nbaRoleScenario({ player: { ...p, team, opponent }, history: stint, byPlayer, players, availability, stat: line.stat, teamTotals, starting, absentOf }) : null;
    const opportunity = modelFresh && nbaContext ? nbaOpportunityForecast({ line, index: nbaContext.tracking, history: stint, role, model, starting }) : null;
    if (typeof starting === 'boolean') evidence.push({ label: 'Confirmed lineup', text: starting ? 'Named in the starting five.' : 'Named as a reserve.' });
    if (fallbackLineup) evidence.push({ label: 'Lineup not confirmed', text: `No confirmed lineup (${fallbackLineup.miss.replace(/_/g, ' ')}); the latest injury report does not list him. Starting role unknown.` });
    if (opportunity) evidence.push({ label: 'Tracking model', text: `${round(opportunity.opportunities_per_minute)} ${line.stat === 'rebounds' ? 'rebound chances' : 'potential assists'} per minute; ${Math.round(100 * opportunity.conversion)}% converted over ${opportunity.games} same-role games. Projects ${round(opportunity.mean)} ${line.stat}; ${Math.round(100 * opportunity.stressed_probability)}% for this side with a ±10% minutes check.` });
    candidates.push({ ...line, sport, game_id: game.game_id, player_id: p.player_id, player_name: p.name, team, opponent,
      ...(unsure ? { availability: { state: restricted(report.detail) && !UNCERTAIN.test(report.status) ? 'limited' : 'questionable', status: report.status, ...(report.detail ? { detail: String(report.detail).slice(0, 160) } : {}), report_utc: report.report_utc || null } } : {}),
      ...(role ? { role } : {}), ...(typeof starting === 'boolean' ? { lineup: { role: lineupRole, observed_utc: nbaContext.lineups.observed_utc, confirmed_utc: lineup.updated_utc } } : fallbackLineup ? { lineup: fallbackLineup, lineup_unconfirmed: true } : {}),
      ...(opportunity ? { opportunity } : {}),
      rank_score: round(score * 100), basis: modelOut && !modelOut.chance_hidden ? 'model_and_history' : 'history_only', model: modelOut,
      features: { home, position_group: group, ...(teamContext ? { team_context: teamContext } : {}), opponent_defense: { allowed: defense, league_average: league, rank: defenseRank, teams_ranked: matchup?.teams_ranked ?? null },
        workload: { unit, last5: round(vol5), last10: round(vol10) }, rest_days: rest, opponent_split: vs, location_split: location,
        teammate_absence_splits: absenceSplits, unresolved_teammates: unresolved.map((i) => i.name) },
      history: H, last5, last10, last50, ...(swing?.tag ? { swing: { tag: swing.tag, ratio: swing.ratio, games: swing.games } } : {}), evidence, latest_game_date: latest.date });
    if (nbaResearch) result.decisions.push({ line, state: 'eligible', player_id: p.player_id, history_rank: round(score * 100) });
  }
  candidates.sort((a, b) => b.rank_score - a.rank_score || b.history.games - a.history.games || a.player_id.localeCompare(b.player_id) || a.stat.localeCompare(b.stat));
  result.candidates = candidates.length;
  // Offline research can inspect rejected alternatives using the exact live
  // scorer. HTTP callers never request this potentially large payload.
  if (includeCandidates) result.ranked_candidates = candidates;
  const selected = new Set();
  const selectedTeams = new Set();
  for (const c of candidates) {
    if (c.availability || selected.has(c.player_id) || selectedTeams.has(c.team)) continue;
    selected.add(c.player_id); selectedTeams.add(c.team); result.picks.push(c);
    if (result.picks.length === 2) break;
  }
  if (result.picks.length < 2) { result.state = 'limited'; result.message = result.picks.length ? 'Only one team has an eligible pick. The other team’s slot stays open.' : lines.some((l) => lineMatchesGame(l, game, sport)) ? 'No props have enough current evidence for a pick.' : 'No current PrizePicks lines are posted for this game in the feed.'; }
  return result;
}

// Star check (2026-12-11): each team's top regulars (NBA: 28+ minutes a game
// over his last 10 played games, the 3 highest scorers, a game in the last 14
// days) that have no line on the ranked list, with why. A star listed Out is
// expected to have none and is not flagged; a game with no lines posted yet
// flags nobody. `ranked`: rankGameProps' result
// (with ranked_candidates and player_skips). Pure.
export const STAR_RULE = Object.freeze({ games: 10, minMinutes: 28, perTeam: 3, recentDays: 14 });
const STAR_WHY = {
  questionable: 'listed questionable or day-to-day, so it is kept out of the picks',
  recent_role_missing: 'no recent played game stored for him',
  insufficient_history: 'fewer than 8 recent games with this stat',
  team_changed: 'his stored team does not match this game',
  confirmed_inactive: 'the confirmed lineup lists him inactive',
  weak_evidence: 'his lines scored under the board\'s bar',
};
export function starsWithoutLines({ sport = 'nba', game, rows = [], players = [], ranked, lines = [], reports = [], rule = STAR_RULE }) {
  if (sport !== 'nba' || !game || !ranked) return [];
  // Nothing posted for this game yet: no star is missing anything.
  const gameLines = lines.filter((l) => lineMatchesGame(l, game, sport));
  if (!gameLines.length) return [];
  const date = game.local_date || localDate(Date.parse(game.start_utc), 'America/New_York');
  const cutoff = new Date(Date.parse(date + 'T12:00:00Z') - rule.recentDays * DAY).toISOString().slice(0, 10);
  const byPlayer = new Map();
  for (const r of rows) {
    if (!r || r.date >= date) continue;
    if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []);
    byPlayer.get(r.player_id).push(r);
  }
  const people = new Map(players.map((p) => [p.player_id, p]));
  const onBoard = new Set((ranked.ranked_candidates || []).map((c) => c.player_id));
  const skips = ranked.player_skips || {};
  const out = [];
  for (const team of [game.away_team, game.home_team]) {
    const regs = [];
    for (const [pid, rs] of byPlayer) {
      rs.sort((a, b) => b.date.localeCompare(a.date));
      const played = rs.filter((r) => r.played);
      if (!played.length || played[0].team !== team || played[0].date < cutoff || rs[0].team !== team) continue;
      const last = played.filter((r) => r.team === team).slice(0, rule.games);
      const mins = mean(last.map((r) => r.minutes).filter((v) => typeof v === 'number'));
      if (!(mins >= rule.minMinutes)) continue;
      regs.push({ pid, mins, pts: mean(last.map((r) => statValue(r, 'points')).filter((v) => typeof v === 'number')) || 0 });
    }
    regs.sort((a, b) => b.pts - a.pts || b.mins - a.mins);
    for (const x of regs.slice(0, rule.perTeam)) {
      if (onBoard.has(x.pid)) continue;
      const p = people.get(x.pid) || { player_id: x.pid, name: x.pid };
      const rep = reportFor(p, reports, team, sport);
      // Out, or a report saying he will not play: no line is expected.
      if ((rep && OUT.test(rep.status)) || skips[x.pid]?.out) continue;
      const why = Object.keys(skips[x.pid] || {}), mine = gameLines.filter((l) => nameKey(l.player_name) === nameKey(p.name));
      const reason = why.length ? why[0] : mine.length ? 'unmatched' : 'no_line';
      out.push({ game_id: game.game_id, player_id: x.pid, name: p.name, team, minutes: round(x.mins), points: round(x.pts),
        ...(rep ? { status: rep.status } : {}), reason,
        why: why.length ? why.map((k) => STAR_WHY[k] || k).join('; ') : mine.length ? 'PrizePicks posts his lines, but they did not match him' : 'PrizePicks has no line for him in the feed (not posted yet, or pulled)' });
    }
  }
  return out;
}

// nflBooks (2026-11-30): NFL picks come from the sportsbooks' prices
// (selectNFLProps). SPORTS_NFL_BOOK_PICKS=0 restores the model-ranked picks.
export const nflBookPicksOn = (env = process.env) => env.SPORTS_NFL_BOOK_PICKS !== '0';
// nbaVersion (2026-12-04): nba-market-4 (45% floor) unless the Owner
// Settings switch SPORTS_NBA_LOOSE_FLOOR=0 puts it back on nba-market-3 (50%).
// nba-market-5 (2026-12-13) adds the injury-report lineup fallback
// (SPORTS_NBA_LINEUP_FALLBACK=0 turns it off: nba-market-4).
export async function recommendationsView({ load, sport, now, tz, sources, payouts = [], selective = true, nflBooks = nflBookPicksOn(), nbaVersion = nbaSelectiveVersion() }) {
  const bookNFL = sport === 'nfl' && nflBooks;
  const [board, status, people, model] = await Promise.all([buildBoard({ load, sport, nowMs: now, tz }), load('status', { sport }), load('players', { sport }), load('model', { sport }).catch(() => null)]);
  const seasons = storedSeasons(status, sport, now);
  const records = await Promise.all(seasons.map(async (season) => ({ rows: await load('player-games', { sport, season }), games: await load('games', { sport, season }) })));
  const rows = records.flatMap((r) => unpackRows(r.rows)), games = records.flatMap((r) => r.games?.games || []);
  const nbaSelective = sport === 'nba' && selective;
  const trackingRecord = nbaSelective ? await load('nba-tracking', { sport }).catch(() => null) : null;
  const sleeperRec = sport === 'nfl' && sleeperOn() ? await load('sleeper', { sport }).catch(() => null) : null;
  const nbaContext = nbaSelective ? { lineups: sources.lineups, tracking: indexNBATracking(trackingRecord, now), fallback: nbaUsesLineupFallback(nbaVersion) } : null;
  const slateCandidates = { today: [], tomorrow: [] };
  const injuryExpiry = Date.parse(sources.injuries.observed_utc) + INJURY_MAX_AGE_MS;
  const output = [], lineIndex = [], historyIndex = [], gameLineIndex = [], gameBookIndex = [], matching = {}, unmatched = new Set(), lineupMiss = {};
  // Soccer: the books' and PrizePicks' club names become our team codes
  // (the club registry the data job stores), so lines match stored games.
  const soccerCode = sport === 'soccer' ? (line) => {
    const home = soccerTeamByName(people?.teams, line.home_team, line.league), away = soccerTeamByName(people?.teams, line.away_team, line.league);
    if (!home || !away) return null;
    const out = { ...line, home_team: home, away_team: away };
    // Keep the book grid's per-book rows (not enumerable, so a spread drops them).
    if (line.by_book) Object.defineProperty(out, 'by_book', { value: line.by_book });
    return out;
  } : null;
  const soccerLines = (list) => (soccerCode ? (list || []).map(soccerCode).filter(Boolean) : list || []);
  const liveGameLines = soccerLines(sources.reference?.game_lines);
  const propLines = soccerLines(sources.lines.lines);
  const archiveDays = new Map();
  const archived = async (g) => {
    if (sport === 'nfl' || g.lines || !g.local_date) return null;
    if (!archiveDays.has(g.local_date)) archiveDays.set(g.local_date, await load('lines', { sport, date: g.local_date }).catch(() => null));
    return archivedGameLine(archiveDays.get(g.local_date), g.game_id);
  };
  for (const item of board.games) {
    const stored = games.find((g) => g.game_id === item.game_id) || item;
    // Spread and total: NFL from the stored schedule (nflverse), NBA from the
    // live sportsbook request (median of the books), else the latest line an
    // earlier scan archived (the research collector skips the game request).
    const live = liveGameLines.find((l) => lineMatchesGame(l, stored, sport));
    const kept = live ? null : await archived(stored);
    // NFL keeps the stored schedule's lines for the props model (unchanged);
    // its live sportsbook lines (2026-12-13) go only to the line history,
    // for the best-bets game lists and their grading.
    const full = live && sport !== 'nfl' && Number.isFinite(live.total) && Number.isFinite(live.home_margin)
      ? { ...stored, lines: { total: live.total, home_margin: live.home_margin, source: 'sportsbooks', books: live.books, observed_utc: live.observed_utc, ...(live.book ? { book: live.book } : {}),
        ...(live.margin_from ? { margin_from: live.margin_from } : {}), ...(live.run_line != null ? { run_line: live.run_line } : {}) } }
      : kept ? { ...stored, lines: kept } : stored;
    if (live) gameLineIndex.push({ game_id: stored.game_id, total: live.total, home_margin: live.home_margin, observed_utc: live.observed_utc, start_utc: stored.start_utc, ...(live.book?.home_win != null ? { home_win: live.book.home_win } : {}),
      ...(live.book?.draw != null ? { draw: live.book.draw, away_win: live.book.away_win } : {}), ...(live.margin_from ? { margin_from: live.margin_from } : {}) });
    // Each book's own game lines (book grid, 2026-12-09), for the line history.
    if (live && Array.isArray(live.by_book) && live.by_book.length) gameBookIndex.push({ game_id: stored.game_id, start_utc: stored.start_utc, by_book: live.by_book });
    const base = { game_id: item.game_id, start_utc: full.start_utc, season: full.season, home_team: full.home_team, away_team: full.away_team, picks: [], availability: [], candidates: 0, skipped: {} };
    if (sources.lines.state !== 'ok') { output.push({ ...base, state: sources.lines.state, message: sources.lines.message }); continue; }
    const view = await buildGame({ load, sport, gameId: item.game_id, seasons });
    const ranked = rankGameProps({ sport, game: full, lines: sport === 'nba' ? [...sources.lines.lines, ...(sources.lines.goblin_lines || [])] : propLines, injuries: sources.injuries, players: people?.players || [], rows, model, matchup: view?.matchup, allGames: games, now,
      includeCandidates: sport === 'nba' || bookNFL, nbaResearch: sport === 'nba', keepWeak: bookNFL, nbaContext, sleeper: sleeperRec });
    const { ranked_candidates, decisions, ...publicRanked } = ranked;
    lineIndex.push(...(ranked.matched_lines || []).filter((p) => p.offer_type !== 'goblin'));
    historyIndex.push(...(ranked.matched_lines || []));
    for (const [k, v] of Object.entries(ranked.matching || {})) matching[k] = (matching[k] || 0) + v;
    for (const n of ranked.unmatched_names || []) unmatched.add(n);
    for (const [k, v] of Object.entries(ranked.lineup_miss || {})) lineupMiss[k] = (lineupMiss[k] || 0) + v;
    const entry = { ...publicRanked, start_utc: full.start_utc, season: full.season, ...(full.lines ? { game_lines: gameLinesView(full) } : {}) };
    if (sport === 'nba') {
      const alpha = selectNBAProps(ranked_candidates || [], sources.reference?.quotes || [], model, now, { selective: nbaSelective, floor: nbaMarketFloor(nbaVersion) });
      entry.picks = alpha.picks; entry.pair = alpha.pair;
      const opportunityPicks = nbaSelective ? selectNBAOpportunities(alpha.candidates, model, now).picks : [];
      if (nbaSelective) entry.opportunity = {
        picks: opportunityPicks,
        expires_utc: new Date(nbaPicksExpiry(opportunityPicks, now, { start: full.start_utc, injuryExpiry })).toISOString(),
        message: opportunityPicks.length === 2 ? null : opportunityPicks.length ? 'One rebounds or assists prop cleared the checks.' :
          entry.state === 'waiting' ? entry.message : 'Pass. No rebounds or assists prop cleared the lineup, market and tracking checks.',
      };
      if (nbaSelective && entry.state !== 'closed' && entry.state !== 'waiting' && alpha.picks.length < 2) {
        entry.state = alpha.picks.length ? 'limited' : 'pass';
        entry.message = alpha.picks.length ? 'Only one standard prop cleared the lineup and price checks.' :
          alpha.candidates.some((p) => p.lineup) ? 'Pass. No standard prop cleared the role and price checks.' : nbaContext.fallback ? 'Pass. No lineup or injury-report role and current offers yet.' : 'Pass. Waiting for a confirmed lineup and current offers.';
      }
      entry.expires_utc = new Date(nbaPicksExpiry(alpha.picks, now, { start: full.start_utc, injuryExpiry })).toISOString();
      if (full.status === 'scheduled' && !full.time_tbd && Date.parse(full.start_utc) > now && injuryExpiry > now)
        slateCandidates[item.day]?.push(...alpha.candidates.map((p) => ({ ...p, game_start_utc: full.start_utc })));

      Object.defineProperty(entry, 'research', { value: { game: full, decisions: decisions || [], candidates: alpha.candidates, opportunity_picks: opportunityPicks, matchup: view?.matchup || null } });
    } else if (bookNFL) {
      const chosen = selectNFLProps(ranked_candidates || [], sources.reference?.state === 'ok' ? sources.reference.quotes || [] : [], now);
      entry.picks = chosen.picks; entry.priced = chosen.priced; entry.selection = 'books';
      if (['ready', 'limited'].includes(entry.state)) {
        entry.state = chosen.picks.length === 2 ? 'ready' : 'limited';
        entry.message = chosen.picks.length === 2 ? null : sources.reference?.state !== 'ok' ? 'Sportsbook prices are unavailable right now. NFL picks wait for them; the model does not stand in.'
          : chosen.picks.length ? 'Only one team has a line priced by three or more sportsbooks. The other slot waits for a later scan.'
          : (ranked_candidates || []).length ? 'Waiting for sportsbook prices: a pick needs its line priced by at least three books.' : entry.message;
      }
    }
    output.push(entry);
  }
  const { lines, goblin_lines, demon_lines, raw_events, ...lineMeta } = sources.lines, { reports, ...injuryMeta } = sources.injuries;
  // The grid's extra-book quotes and the pick'em apps' lines are read by the
  // line history from `sources`, never from the board: kept off the view
  // (the board response and the NBA research cases copy `view.sources`), as
  // counts only (2026-12-11 audit: the extra-book quotes had ridden every
  // board and research case since 2026-12-09).
  const { quotes, raw_events: referenceRaw, game_lines: referenceGames, grid_quotes: gridQuotes, pickem_lines: pickemLines, ...referenceMeta } = sources.reference || {};
  if (Array.isArray(gridQuotes)) referenceMeta.grid_count = gridQuotes.length;
  if (Array.isArray(pickemLines)) referenceMeta.pickem_count = pickemLines.length;
  let expiry = Math.min(now + 120000, ...board.games.map((g) => Date.parse(g.start_utc)).filter((ms) => ms > now),
    ...output.flatMap((g) => g.picks.map((p) => Date.parse(p.start_utc))).filter((ms) => ms > now));
  const priceSlates = (quotes, prior = []) => sport === 'nba' ? Object.entries(slateCandidates).flatMap(([day, candidates]) => {
    const row = (key, pool) => {
      // A payout confirmation changes only slates containing that exact pair.
      const old = prior.find(s => s.day === key);
      if (old && !quotes.at(-1).offer_ids.every(id => old.offers.some(p => p.offer_id === id))) return old;
      const slate = nbaSlateComparisons(pool, model, now, { payouts: quotes, injuryExpiry });
      return { ...slate, day: key, date: board.window[day], expires_utc: new Date(Math.min(Date.parse(slate.expires_utc), nbaPicksExpiry(slate.picks, now, { injuryExpiry }))).toISOString() };
    };
    if (!nbaSelective) return [row(day, candidates)];
    return [row(day, candidates.filter((p) => p.pass_reason === null)),
      row('opportunity_' + day, candidates.filter(nbaOpportunityEligible))];
  }) : [];
  const slates = priceSlates(payouts);
  if (sport === 'nba') expiry = Math.min(now + 300000, ...output.filter((g) => g.picks.length).map((g) => Date.parse(g.expires_utc)),
    ...output.filter((g) => g.opportunity?.picks.length).map((g) => Date.parse(g.opportunity.expires_utc)),
    ...slates.filter((s) => s.picks.length).map((s) => Date.parse(s.expires_utc)));
  const result = { sport, rank_version: nbaSelective ? nbaVersion : sport === 'nba' ? NBA_ALPHA_VERSION : bookNFL ? NFL_MARKET_VERSION : PROP_RANK_VERSION, generated_utc: new Date(now).toISOString(), expires_utc: new Date(expiry).toISOString(), window: board.window,
    sources: { lines: { ...lineMeta, count: lines.length, ...(sport === 'nba' ? { goblin_count: goblin_lines?.length || 0, demon_count: demon_lines?.length || 0 } : {}), matched: Object.values(matching).reduce((a, b) => a + b, 0), unmatched_players: unmatched.size },
      injuries: injuryMeta, ...(nbaSelective ? { lineups: { state: sources.lineups?.state || 'unavailable', observed_utc: sources.lineups?.observed_utc, teams: sources.lineups?.teams?.length || 0, miss: lineupMiss }, tracking: { games: Object.values(trackingRecord?.games || {}).filter((g) => g.rows.length > 0).length } } : {}), ...(sport === 'nba' ? { reference: { ...referenceMeta, state: referenceMeta.state || 'unavailable', count: quotes?.length || 0, game_lines_count: liveGameLines.length } }
        : bookNFL ? { reference: { ...referenceMeta, state: referenceMeta.state || 'unavailable', count: quotes?.length || 0 } } : {}) }, games: output,
    ...(sport === 'soccer' ? { note: 'Soccer props settle on the regulation 90 minutes plus stoppage time. There is no free soccer injury report, so availability is not checked.' } : {}),
    methodology: bookNFL ? 'For each team, the current full-game standard PrizePicks line whose lowest no-vig chance across three or more sportsbooks is highest. The model, recent form and the matchup are shown as context and do not choose: on real NFL lines the model scored worse than a coin flip. One player from each team; these are individual picks, not a priced entry, and the record has shown no edge.'
      : 'Experimental ranking of current full-game standard lines, using sample-discounted history, stat models where available, workload sensitivity, opponent defense, location, rest and injury context. One player from each team; these are individual picks, not a priced entry.' };
  // The lines matched to stored players and the game spreads/totals, for the
  // line archive; how lines were matched, for the job log. Not enumerable.
  Object.defineProperty(result, 'line_index', { value: lineIndex });
  Object.defineProperty(result, 'game_line_index', { value: gameLineIndex });
  Object.defineProperty(result, 'game_book_index', { value: gameBookIndex });
  // Every matched line incl. Goblins, plus the Demon lines (not ranked), for
  // the line history (lib/sports/line-history.mjs). Not enumerable.
  Object.defineProperty(result, 'line_history_input', { value: { matched: historyIndex, demons: sources.lines?.demon_lines || [] } });
  Object.defineProperty(result, 'matching', { value: { ...matching, unmatched_players: unmatched.size } });
  // The stat model, for the outlier-book board tags (lib/sports/outlier-book.mjs). Not enumerable.
  Object.defineProperty(result, 'model', { value: model });
  if (sport === 'nba') {
    result.slates = slates;
    // Keep the ranked pool in memory for this request only. Never serialize
    // model inputs or publish an owner's payout to the shared board.
    Object.defineProperty(result, 'applyPayout', { value: (quote) => {
      result.slates = priceSlates([...payouts, quote], slates);
      const end = Math.min(expiry, Date.parse(quote.expires_utc),
        ...result.slates.filter(s => s.picks.length).map(s => Date.parse(s.expires_utc)));
      result.expires_utc = new Date(end).toISOString();
      result.refresh_after_utc = new Date(Math.min(now + 120000, Math.max(now + 30000, end - 30000))).toISOString();
    }});
    result.refresh_after_utc = new Date(Math.min(now + 120000, Math.max(now + 30000, expiry - 30000))).toISOString();
    result.methodology = nbaSelective ? 'NBA passes when confirmed lineup, stable role or supported favorable pricing is missing. The rebounds and assists picker also needs historical opportunity data supporting the side.' : 'Experimental NBA shortlist anchored to fresh two-way sportsbook prices, with measured minutes/absence scenarios. The daily slate includes standard and Goblin More lines and compares two different players from different teams across all scheduled games; per-game pairs remain available. Cross-game pairs assume independence. Expected value uses a current owner-confirmed payout for the exact pair. Unknown payouts are never assumed; market probabilities and copula transfer are not prospectively validated.';
    Object.defineProperty(result, 'research_input', { value: { status, people, model, records, ...(nbaSelective ? { tracking: trackingRecord } : {}) } });
    Object.defineProperty(result, 'research_sources', { value: sources });
  }
  return result;
}
