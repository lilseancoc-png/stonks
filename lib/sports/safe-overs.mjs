// lib/sports/safe-overs.mjs — "safe overs" for a slate (Owner ask, 2026-12-07:
// "go through every player that is playing that day. Determine what is their
// best line and say they should go over this expected line. ... For example
// Steph Curry past 10 games has made at least 4 3pts. So take the over ...
// And then I'll check my book/app and see if there is a line for that.").
//
// For every player on a team that plays, and every main or combo stat, the
// safe line is the highest .5 line he cleared in at least `minHits` of his
// last `window` played games with his current team (default: every one of the
// last 10). It does not need a posted line: the Owner checks the app. Each
// line carries how often he cleared it in his last 5, 10, 20 and 50 games
// (current team), his typical (median) game over the window, the model's
// chance of the over and the PrizePicks line when one is posted.
//
// A player's best line is the one with the highest score: the share of his
// last 50 games (current team) that cleared the line, discounted for a small
// sample (the same one-standard-error Wilson bound the props board uses),
// times how close the line sits to his typical game (floor / median), times
// line / (line + 1). A line far below his typical game (over 7.5 points for a
// 25-point scorer) is safe but scores low, because no book posts it and it
// pays little; so does an over 0.5 (one steal, one turnover), where one quiet
// game decides it (0.5 counts a third, 3.5 about four fifths, 20.5 nearly all).
//
// Pure: no reads, no AI. Research only; "cleared every game" is not a price.
import { SPORTS_STATS, statValue } from './schema.mjs';
import { forecastStat, gameEnvironment, gamesMissed, MODEL_SPECS, positionGroup, teamFinalDates, teamRestDays } from './models.mjs';
import { fresh } from './prop-sources.mjs';
import { localDate } from './time.mjs';
import { liveDepthFlag } from './nfl-advanced.mjs';
import { hitText } from './ties.mjs';
import { currentTeam, reportFor, restricted, playerFor, lineMatchesGame, teamAbsence, OUT, UNCERTAIN, ROLE_FRESH_DAYS, MODEL_FRESH_DAYS } from './props.mjs';

export const SAFE_OVERS_VERSION = 'safe-overs-1';
export const SAFE_WINDOWS = Object.freeze([5, 10, 20, 50]);
const DAY = 86400000;
const r2 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);

// Main and combo stats a book can post as an over (no yes / no milestones).
export function safeStats(sport) {
  return (SPORTS_STATS[sport] || []).filter((s) => (s.group === 'main' || s.group === 'combo') && !s.tens).map((s) => s.id);
}
const LABEL = Object.fromEntries(Object.entries(SPORTS_STATS).map(([sp, list]) => [sp, Object.fromEntries(list.map((s) => [s.id, s.label]))]));
const SHORT = Object.fromEntries(Object.entries(SPORTS_STATS).map(([sp, list]) => [sp, Object.fromEntries(list.map((s) => [s.id, s.short || s.label]))]));
export const statShort = (sport, stat) => SHORT[sport]?.[stat] || stat;
// Short form for sentences: "Fantasy score (PrizePicks scoring)" -> "fantasy score".
export const statLabel = (sport, stat) => String(LABEL[sport]?.[stat] || stat).replace(/\s*\(.*\)$/, '');

// The value at least `minHits` of these games reached, and the .5 line under
// it (ceil(floor - 0.5) - 0.5: 4 -> 3.5, 23.7 -> 23.5). Null when that value
// is 0 or less (no over line to take).
export function safeLineFor(values, minHits) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!v.length || !(minHits >= 1) || minHits > v.length) return null;
  const floor = [...v].sort((a, b) => b - a)[minHits - 1];
  if (!(floor > 0)) return null;
  const line = Math.ceil(floor - 0.5) - 0.5;
  return line >= 0.5 ? { floor, line } : null;
}
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// One-standard-error Wilson lower bound (lib/sports/props.mjs lowerRate).
export function lowerRate(hits, games) {
  if (!games) return 0;
  const p = hits / games;
  return (p + 0.5 / games - Math.sqrt(p * (1 - p) / games + 0.25 / games ** 2)) / (1 + 1 / games);
}
const cleared = (values, line) => ({ hits: values.filter((v) => v > line).length, games: values.length });
// The posted line can be a whole number: games that landed on it are left out
// and counted apart (our own safe lines always end in .5).
const clearedPosted = (values, line) => {
  const pushes = values.filter((v) => v === line).length;
  return { cleared_prizepicks_line: hitText({ ...cleared(values, line), pushes }), ...(pushes ? { prizepicks_line_ties: pushes } : {}) };
};

// Safe overs for one game. `rows`: stored player-game rows (any order);
// `lines`: the PrizePicks feed's lines (optional, only to show the posted
// line); `injuries`: the prop-sources injury read (optional).
// `matchup` (optional, lib/sports/read.mjs matchupView): adds how much the
// opponent allows of each stat to the player's position (`opp_allows`).
// `sleeper` (NFL, 2026-12-13): the Sleeper record for same-day depth (liveDepthSource).
export function gameSafeOvers({ sport, game, players = [], rows = [], model = null, allGames = [], injuries = null, lines = [], now, window = 10, minHits = null, stats = null, minLine = 0.5, matchup = null, sleeper = null }) {
  const sleeperRec = sport === 'nfl' ? sleeper : null;
  const need = Math.max(1, Math.min(window, Number.isInteger(minHits) ? minHits : window));
  const out = { game_id: game.game_id, matchup: game.away_team + '@' + game.home_team, start_utc: game.start_utc, players: [], skipped: {} };
  const skip = (why) => { out.skipped[why] = (out.skipped[why] || 0) + 1; };
  const date = game.local_date || localDate(Date.parse(game.start_utc), 'America/New_York');
  const byPlayer = new Map(), prior = rows.filter((r) => r.date < date);
  for (const r of prior) {
    if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []);
    byPlayer.get(r.player_id).push(r);
  }
  for (const rs of byPlayer.values()) rs.sort((a, b) => b.date.localeCompare(a.date));
  const teams = [game.home_team, game.away_team];
  const reportRead = injuries?.state === 'ok', reports = reportRead ? injuries.reports || [] : [];
  const modelFresh = model && (!MODEL_FRESH_DAYS[sport] || fresh(model.as_of_date + 'T00:00:00Z', now, MODEL_FRESH_DAYS[sport] * DAY));
  const finals = new Map(), absences = new Map();
  const finalsOf = (team) => { if (!finals.has(team)) finals.set(team, teamFinalDates(allGames, team)); return finals.get(team); };
  const absenceOf = (team) => {
    if (!absences.has(team)) absences.set(team, reports.length ? teamAbsence({ sport, team, date, reports, players, rows: prior }) : { minutes: 0, vacated: null });
    return absences.get(team);
  };
  // The posted PrizePicks line per player and stat (standard, and the
  // lowest Goblin), matched the same way the props board matches.
  const posted = new Map();
  for (const l of lines || []) {
    if (l.side && l.side !== 'over') continue;
    if (!lineMatchesGame(l, game, sport) || (l.observed_utc && !fresh(l.observed_utc, now, 6 * 3600000))) continue;
    const found = playerFor(l, players, byPlayer, game, sport);
    if (!found || found.team_changed) continue;
    const key = found.player.player_id + '|' + l.stat, cur = posted.get(key) || {};
    if (l.offer_type === 'goblin') cur.goblin = cur.goblin == null ? l.threshold : Math.min(cur.goblin, l.threshold);
    else if (l.offer_type === 'demon') continue;
    else cur.standard = l.threshold;
    posted.set(key, cur);
  }
  const statList = (stats && stats.length ? stats : safeStats(sport)).filter((s) => safeStats(sport).includes(s));
  for (const p of players) {
    const rs = byPlayer.get(p.player_id);
    if (!rs?.length) continue;
    const team = currentTeam(p, rs, sport);
    if (!teams.includes(team)) continue;
    if (sport === 'nfl' && p.status && !/^ACT$/i.test(p.status)) { skip('not_on_active_roster'); continue; }
    const report = reports.length ? reportFor(p, reports, team, sport) : null;
    if (report && OUT.test(report.status)) { skip('out_or_doubtful'); continue; }
    const latestPlayed = rs.find((r) => r.played);
    if (!latestPlayed || !fresh(latestPlayed.date + 'T00:00:00Z', now, (ROLE_FRESH_DAYS[sport] || 21) * DAY)) { skip('no_recent_game'); continue; }
    if (rs[0].team !== team) { skip('team_changed'); continue; }
    const stint = [];
    for (const r of rs) { if (r.team !== team) break; stint.push(r); }
    const played = stint.filter((r) => r.played);
    if (played.length < window) { skip('fewer_games_than_window'); continue; }
    const home = team === game.home_team, opponent = home ? game.away_team : game.home_team;
    const group = positionGroup(sport, latestPlayed.position || p.position);
    const lineList = [];
    for (const stat of statList) {
      const vals = played.map((r) => statValue(r, stat)).filter((v) => v != null);
      if (vals.length < window) continue;
      const win = vals.slice(0, window);
      const safe = safeLineFor(win, need);
      if (!safe || safe.line < minLine) continue;
      const typical = median(win);
      const counts = Object.fromEntries(SAFE_WINDOWS.map((n) => [n, cleared(vals.slice(0, n), safe.line)]));
      const long = counts[50];
      const tight = typical > 0 ? Math.min(1, safe.floor / typical) : 0;
      let fc = null;
      if (modelFresh && MODEL_SPECS[sport]?.[stat]) {
        const f = forecastStat({ sport, stat, history: stint, home, opponent, group, model, side: 'over', threshold: safe.line, season: game.season ?? null,
          absent: absenceOf(team).minutes || 0, env: gameEnvironment(game, team), missed: gamesMissed(stint, team, date, finalsOf(team)),
          vacated: absenceOf(team).vacated || null, restDays: teamRestDays(finalsOf(team), date), depth: sport === 'nfl' ? liveDepthFlag(p, date, sleeperRec) : null,
          redistributed: absenceOf(team).redistributed?.[p.player_id] || null });
        if (f?.status === 'ok') fc = f;
      }
      const pp = posted.get(p.player_id + '|' + stat) || null;
      const opp = oppAllows(matchup, opponent, group, stat);
      lineList.push({
        stat, stat_label: statLabel(sport, stat), line: safe.line, floor: safe.floor, typical: r2(typical), average: r2(win.reduce((a, b) => a + b, 0) / win.length),
        cleared: Object.fromEntries(SAFE_WINDOWS.map((n) => ['last' + n, counts[n].hits + '/' + counts[n].games])),
        score: r2(100 * lowerRate(long.hits, long.games) * tight * (safe.line / (safe.line + 1))),
        model_chance: fc && fc.probability != null ? r2(fc.probability) : null, ...(fc?.chance_hidden ? { model_chance_hidden: true } : {}), model_mean: fc ? fc.mean : null, model_quality: fc ? fc.quality : null,
        model_trailing: !!fc?.real_lines_check?.trailing,
        ...(pp?.standard != null ? { prizepicks_line: pp.standard, ...clearedPosted(win, pp.standard) } : {}),
        ...(pp?.goblin != null ? { prizepicks_goblin: pp.goblin } : {}),
        ...(opp ? { opp_allows: opp } : {}),
      });
    }
    if (!lineList.length) { skip('no_safe_line'); continue; }
    lineList.sort((a, b) => b.score - a.score || (b.model_chance ?? -1) - (a.model_chance ?? -1) || a.stat.localeCompare(b.stat));
    out.players.push({
      player_id: p.player_id, name: p.name, team, opponent, home,
      status: report ? report.status : reportRead ? 'not listed' : 'unknown',
      ...(report && (UNCERTAIN.test(report.status) || restricted(report.detail)) ? { availability_risk: String(report.detail || report.status).slice(0, 120) } : {}),
      position: latestPlayed.position || p.position || null, games_in_window: window, last_game: latestPlayed.date,
      ...(absenceOf(team).minutes > 0 ? { teammates_out_minutes: Math.round(absenceOf(team).minutes) } : {}),
      best: lineList[0], lines: lineList,
    });
  }
  out.players.sort((a, b) => b.best.score - a.best.score || a.player_id.localeCompare(b.player_id));
  return out;
}

// What the opponent gives up of a stat: to the player's position group when
// stored, else to everyone. `rank_most`: 1 = allows the most in the league.
export function oppAllows(matchup, opponent, group, stat) {
  if (!matchup || !opponent) return null;
  const n = matchup.teams_ranked;
  const byPos = matchup.allowed_by?.[opponent]?.[group]?.[stat], byPosRank = matchup.allowed_by_rank?.[opponent]?.[group]?.[stat];
  const all = matchup.stats?.[opponent]?.allowed?.[stat], allRank = matchup.stats?.[opponent]?.allowed_rank?.[stat];
  const [value, rank, to] = byPos != null && byPosRank != null ? [byPos, byPosRank, group] : all != null && allRank != null ? [all, allRank, null] : [null, null, null];
  if (value == null || !(n > 1)) return null;
  const league = to ? matchup.league?.allowed_by?.[to]?.[stat] ?? null : matchup.league?.allowed?.[stat] ?? null;
  return { per_game: r2(value), league: r2(league), rank_most: n + 1 - rank, teams: n, ...(to ? { to } : {}) };
}

// One plain sentence for a line: "Stephen Curry (GS vs NO): over 3.5
// 3-pointers made. Cleared in 10 of his last 10 (18/20, 44/50)."
export function safeOverSentence(player, l, { window = 10 } = {}) {
  const [h, g] = l.cleared['last' + window].split('/');
  const longer = [...new Set(SAFE_WINDOWS.filter((n) => n > window).map((n) => l.cleared['last' + n]).filter((c) => c !== h + '/' + g))].join(', ');
  return `${player.name} (${player.team.toUpperCase()} ${player.home ? 'vs' : '@'} ${player.opponent.toUpperCase()}): over ${l.line} ${l.stat_label.toLowerCase()}. Cleared in ${h} of his last ${g}${longer ? ` (${longer} over longer stretches)` : ''}` +
    (l.model_chance != null ? `; model ${Math.round(l.model_chance * 100)}%${l.model_trailing ? ' (untested at real lines)' : ''}` : '') + '.';
}
