// Read-side views over stored Sports records, shared by every league: the
// Today / Tomorrow board, one game's likely players, player search and a
// player's game log with plain averages. Pure given a `load(kind, opts)`
// reader, so tests run without a store. No model lives here: summaries are
// counts, averages and medians of what happened; forecasts come from
// lib/sports/models.mjs and are labeled as such.
import { sportsDayWindow, activeDayOf, seasonFor, localDate } from './time.mjs';
import { statIds, statValue } from './schema.mjs';
import { unpackRows } from './rows.mjs';
import { forecastStat, gameEnvironment, gameLinesView, gamesMissed, positionGroup, RETURN, teamFinalDates, teamRestDays } from './models.mjs';
import { archivedGameLine, LINE_ARCHIVE_START } from './line-archive.mjs';
import { mlbInputs, opposingStarter, soccerRole, withLiveContext } from './game-context.mjs';
import { teamBetsView } from './team-bets.mjs';
import { advancedSummary, liveDepthFlag } from './nfl-advanced.mjs';
import { statcastSummary } from './mlb-statcast.mjs';
import { forecastGame, restDaysFor } from './team-model.mjs';
import { gameSignals, venueSignalsOn } from './venue-signals.mjs';
import { sleeperGame, sleeperPlayer, sleeperOn, SLEEPER_SPORTS } from './sleeper.mjs';
import { weatherOn, WEATHER_SPORTS } from './weather-track.mjs';
import { gameWeatherView, weatherIndex, teamSplits, teamSplitLines, focusOf } from './weather-splits.mjs';
import { boxLines, currentTeam, finalsByTeam, missedGames, missedRow, rosterTeam, rostersOn } from './rosters.mjs';

export const LOG_LIMIT = 40;
// The Sports page asks for every stored game (two seasons) so its charts can
// show a whole season; the MCP keeps the shorter default.
export const CHART_LIMIT = 200;
export const LEADER_WINDOWS = Object.freeze(['season', 'last50', 'last20', 'last10', 'last5']);
const WINDOW_GAMES = { last50: 50, last20: 20, last10: 10, last5: 5 };
const RECENT_VALUES = 10;
const SEARCH_LIMIT = 20;
const TEAM_PLAYER_LIMIT = 14;
// MLB and soccer use more players a game (a lineup plus a staff, eleven plus
// substitutes), so a game panel lists more of them.
const TEAM_PLAYER_LIMITS = { mlb: 22, soccer: 20 };
const MLB_PITCHERS = new Set(['P', 'SP', 'RP']);
// A starting pitcher pitches every fifth game or so: the panel keeps a
// starter whose last start is within the team's last eight games.
const MLB_ROTATION_GAMES = 8;
const RECENT_TEAM_GAMES = 3;
// A player who joined a team shows on its next game when he played for
// another one in the last three weeks.
const NEW_TEAM_DAYS = 21;
const UPCOMING_LIMIT = 5;
// The stats the player page's Upcoming tab shows each opponent allowing to
// the player's position group.
const KEY_STATS = Object.freeze({
  nba: { G: ['points', 'assists', 'threes'], F: ['points', 'rebounds', 'threes'], C: ['points', 'rebounds', 'blocks'] },
  nfl: { QB: ['passing_yards', 'passing_tds', 'rushing_yards'], RB: ['rushing_yards', 'receptions', 'receiving_yards'], WR: ['receptions', 'receiving_yards', 'receiving_tds'], TE: ['receptions', 'receiving_yards', 'receiving_tds'] },
  mlb: { all: ['hits', 'total_bases', 'pitcher_strikeouts'] },
  soccer: { G: ['saves', 'goals_conceded'], D: ['shots', 'fouls', 'yellow_cards'], M: ['shots', 'shots_on_target', 'assists'], F: ['shots', 'shots_on_target', 'goals'] },
});
export const MEETINGS_LIMIT = 10;

// Every stat a page shows, from the catalog in lib/sports/schema.mjs: the
// modeled stats first, NBA minutes next, then the rest in catalog order
// (main, combos, more). Combos are summed from stored stats as rows are read.
export function shownStats(sport) {
  const modeled = statIds(sport, { modeledOnly: true });
  return [...modeled, ...(sport === 'nba' || sport === 'soccer' ? ['minutes'] : []), ...statIds(sport).filter((s) => !modeled.includes(s))];
}
// The shown stats that have no forecast (history only).
export function contextStats(sport) {
  const modeled = statIds(sport, { modeledOnly: true });
  return shownStats(sport).filter((s) => !modeled.includes(s));
}
// MLB has none: hitting and pitching stats are separate already, so a
// team's "allowed" numbers are its whole-staff totals (`against`).
export const POSITION_GROUPS = Object.freeze({ nba: ['G', 'F', 'C'], nfl: ['QB', 'RB', 'WR', 'TE'], mlb: [], soccer: ['G', 'D', 'M', 'F'] });
// Spreads and totals for leagues whose schedule carries none (every league
// but the NFL) come from the props scan's line archive for that day.
const ARCHIVED_LINES = (sport) => sport !== 'nfl';

// Letters that do not come apart into a plain letter and an accent (2026-12-29:
// 27 soccer players such as Ødegaard, Højlund and Weiß could not be found by
// their plain spelling).
const PLAIN = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ə: 'e', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h', ŋ: 'n' };
const plainLetters = (s) => String(s ?? '').replace(/[øæœßəłđðþıħŋ]/gi, (c) => PLAIN[c.toLowerCase()] || c);
export function foldName(s) {
  return plainLetters(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const round1 = (n) => Math.round(n * 10) / 10;
// Places are worked out on the exact averages, not on the one decimal shown:
// near-ties all took the better place before (Dec 29 data check: Memphis was
// 13th at threes allowed to centers, really 19th). A symbol key, so the exact
// figures never leave the server. Six decimals, so 0.1 + 0.2 still ties 0.3.
const EXACT = Symbol('exact');
const exact6 = (n) => Math.round(n * 1e6) / 1e6;
function median(xs) {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : round1((s[m - 1] + s[m]) / 2);
}
const mean = (xs) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

// Averages of one stat over a player's rows (newest first). DNP rows and
// missing values are left out and counted, never treated as zero.
export function summarizeStat(rows, stat) {
  const vals = playedValues(rows, stat);
  return {
    games: vals.length,
    last5: mean(vals.slice(0, 5)),
    last10: mean(vals.slice(0, 10)),
    last20: mean(vals.slice(0, 20)),
    last50: mean(vals.slice(0, 50)),
    average: mean(vals),
    median: median(vals),
    low: vals.length ? Math.min(...vals) : null,
    high: vals.length ? Math.max(...vals) : null,
  };
}

// A player's summary for the page: season numbers (games, average, median,
// range) without the NBA Cup final, last-N windows over every game played.
export function seasonSummary(sport, rows, stat) {
  const s = summarizeStat(rows, stat);
  const seasonRows = sport === 'nba' ? rows.filter((r) => !outOfSeason(sport, r)) : rows;
  if (seasonRows.length === rows.length) return s;
  const y = summarizeStat(seasonRows, stat);
  return { ...s, games: y.games, average: y.average, median: y.median, low: y.low, high: y.high, ...(s.games > y.games ? { cup_left_out: s.games - y.games } : {}) };
}

function playedValues(rows, stat) {
  const out = [];
  for (const r of rows) {
    if (!r.played) continue;
    const v = statValue(r, stat);
    if (v != null) out.push(v);
  }
  return out;
}

// Keep the game identity beside each observation. Different stats can have
// different ten-game windows when a box score is missing a value.
function recentChartGames(rows, stats) {
  const games = new Map();
  const recent = {};
  for (const stat of stats) {
    const values = [];
    for (const row of rows) {
      if (!row.played) continue;
      const value = statValue(row, stat);
      if (value == null) continue;
      if (!games.has(row.game_id)) games.set(row.game_id, {
        game_id: row.game_id, date: row.date, opponent: row.opponent, home: row.home, stats: {},
      });
      games.get(row.game_id).stats[stat] = value;
      values.push(value);
      if (values.length === RECENT_VALUES) break;
    }
    recent[stat] = values;
  }
  return { recent, recent_games: [...games.values()].sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id)) };
}

// The player chart can show 20 games, a season or every game, so the player
// route looks up lines for the played games since the archive began, not
// only each stat's last ten (2026-12-13 UI audit). Capped at the newest 50
// games so a long season stays a bounded number of archive reads.
const CHART_LINE_GAMES = 50;
function archiveChartGames(rows, stats) {
  const recent_games = [];
  for (const row of rows) {
    if (recent_games.length >= CHART_LINE_GAMES || row.date < LINE_ARCHIVE_START) break;
    if (!row.played) continue;
    const game = { game_id: row.game_id, date: row.date, stats: {} };
    for (const stat of stats) {
      const value = statValue(row, stat);
      if (value != null) game.stats[stat] = value;
    }
    if (Object.keys(game.stats).length) recent_games.push(game);
  }
  return { recent_games };
}

// Read each archive day once per request and retain only matched thresholds.
// A missing archive must never prevent the box scores from being shown.
async function addChartLines(load, sport, players, schedule) {
  // The archive is keyed by the game's Eastern date, so a game without a
  // local date falls back to its start in New York, not the UTC day.
  const gameDates = new Map(schedule.map((g) => [g.game_id, g.local_date || (g.start_utc ? localDate(Date.parse(g.start_utc), 'America/New_York') : null)]));
  const days = new Map();
  for (const player of players) {
    for (const game of player.recent_games) {
      const date = gameDates.get(game.game_id) || game.date;
      if (!date || date < LINE_ARCHIVE_START) continue;
      if (!days.has(date)) days.set(date, []);
      days.get(date).push({ game, playerId: player.player_id });
    }
  }
  const entries = [...days];
  for (let i = 0; i < entries.length; i += 6) {
    await Promise.all(entries.slice(i, i + 6).map(async ([date, matches]) => {
      const file = await load('lines', { sport, date }).catch(() => null);
      if (!file?.lines) return;
      for (const { game, playerId } of matches) {
        // Looked up: an empty prop_lines means no line was recorded, while a
        // game without prop_lines was never looked up (the page says nothing).
        game.prop_lines ??= {};
        for (const stat of Object.keys(game.stats)) {
          const entry = file.lines[game.game_id + '|' + playerId + '|' + stat];
          if (!Number.isFinite(entry?.[2])) continue;
          game.prop_lines[stat] = entry[2];
          if (sport === 'nba' && Number.isFinite(entry[0])) (game.opening_lines ??= {})[stat] = entry[0];
        }
      }
    }));
  }
}

async function seasonRecords(load, sport, kind, seasons) {
  const out = [];
  for (const season of [...new Set(seasons)].sort()) {
    const rec = await load(kind, { sport, season });
    if (rec) out.push({ season, rec });
  }
  return out;
}

export function storedSeasons(status, sport, nowMs) {
  const current = seasonFor(sport, localDate(nowMs, 'America/New_York'));
  const listed = Array.isArray(status?.seasons) ? status.seasons.filter(Number.isInteger) : [];
  return listed.length ? listed : [current - 1, current];
}

// `sport` rides the view because the team-bet pricer reads it from the game
// (the soccer draw, and the away win chance); a stripped copy priced a draw
// as a push (found 2026-12-07).
function gameView(g, day) {
  return {
    game_id: g.game_id, sport: g.sport || null, day, start_utc: g.start_utc, time_tbd: !!g.time_tbd,
    home_team: g.home_team, away_team: g.away_team, status: g.status,
    home_score: g.home_score ?? null, away_score: g.away_score ?? null,
    week: g.week ?? null, season_type: g.season_type || null, venue: g.venue || null,
    ...(g.league ? { league: g.league } : {}), ...(g.extra_time ? { extra_time: true } : {}),
  };
}

// Games starting today or tomorrow in `tz`, plus the next game after the
// window so an empty board can say when play resumes.
export async function buildBoard({ load, sport, nowMs, tz }) {
  const window = sportsDayWindow(nowMs, tz);
  const seasons = [seasonFor(sport, window.today), seasonFor(sport, window.tomorrow)];
  const recs = await seasonRecords(load, sport, 'games', [...seasons, seasons[1] + 1]);
  const all = recs.flatMap((r) => (Array.isArray(r.rec.games) ? r.rec.games : []));
  const games = [];
  let next = null;
  for (const g of all) {
    const day = activeDayOf(g.start_utc, nowMs, window.time_zone);
    if (day) games.push(gameView(g, day));
    else if (g.start_utc >= window.end_utc && (!next || g.start_utc < next.start_utc)) next = g;
  }
  games.sort((a, b) => a.start_utc.localeCompare(b.start_utc) || a.game_id.localeCompare(b.game_id));
  // Spread and total on each upcoming game: NFL from the stored schedule,
  // NBA from the props scan's line archive for that day (sportsbooks' median).
  const rawById = new Map(all.map((g) => [g.game_id, g]));
  const archive = new Map();
  if (ARCHIVED_LINES(sport)) {
    for (const d of new Set(games.map((v) => rawById.get(v.game_id)?.local_date).filter(Boolean))) archive.set(d, await load('lines', { sport, date: d }).catch(() => null));
  }
  const teamModel = games.some((v) => v.status === 'scheduled') ? await load('team-model', { sport }).catch(() => null) : null;
  for (const v of games) {
    const raw = rawById.get(v.game_id);
    if (!raw || raw.status !== 'scheduled') continue;
    const lines = raw.lines || (ARCHIVED_LINES(sport) ? archivedGameLine(archive.get(raw.local_date), raw.game_id) : null);
    const view = lines ? gameLinesView({ ...raw, lines }) : null;
    if (view) v.game_lines = view;
    // Each side's chance to win from the team game model.
    const fc = teamModel ? forecastGame(teamModel, lines ? { ...raw, lines } : raw, { rest: restDaysFor(all, raw) }) : null;
    if (fc) v.team_win = { home: fc.win.home, away: fc.win.away, tie: fc.win.tie, ...(fc.win.draw != null ? { draw: fc.win.draw } : {}), mode: fc.mode };
  }
  return { sport, window, games, next_game: next ? gameView(next, null) : null, seasons_loaded: recs.map((r) => r.season) };
}

function playersIndex(rec) {
  return new Map((Array.isArray(rec?.players) ? rec.players : []).map((p) => [p.player_id, p]));
}

function primaryStat(sport, position, summaries) {
  if (sport === 'nfl') return position === 'QB' ? 'passing_yards' : 'receptions';
  if (sport === 'mlb') return MLB_PITCHERS.has(position || '') ? 'pitcher_strikeouts' : 'hits';
  if (sport === 'soccer') return position === 'G' ? 'saves' : 'shots';
  return 'points';
}

// One game: the players each team has used in its last three games this
// season, with recent averages of every shown stat.
// `history`: older finished seasons whose games the job keeps for the stat
// model (NFL); they only add to the stored meetings between the two teams.
// `liveLines(game)`: optional, returns a fresher spread and total for the game
// (the MCP passes the live sportsbook read for NBA); used before the stored ones.
export async function buildGame({ load, sport, gameId, seasons = [], history = [], liveLines = null, now = Date.now(), env = process.env, includeChartLines = false }) {
  // NFL ids start with the season ("2026_08_chi_sea"); ESPN NBA ids do not.
  const guess = Number(String(gameId).slice(0, 4));
  const plausible = Number.isInteger(guess) && guess >= 1946 && guess <= 2100 && /^\d{4}_/.test(String(gameId));
  const order = [...new Set([...(plausible ? [guess] : []), ...seasons.slice().reverse()])];
  let game = null, season = null;
  for (const s of order) {
    const rec = await load('games', { sport, season: s });
    game = (rec?.games || []).find((g) => g.game_id === gameId) || null;
    if (game) { season = s; break; }
  }
  if (!game) return null;
  const gameDate = game.local_date || game.start_utc.slice(0, 10);
  const prev = seasons.includes(season - 1) ? season - 1 : null;
  const [pgRec, playersRec, prevRec, gameRecs, teamModel, kalshiRec, venueRec, signalRec, sleeperRec] = await Promise.all([
    load('player-games', { sport, season }), load('players', { sport }),
    prev == null ? null : load('player-games', { sport, season: prev }).catch(() => null),
    Promise.all([...new Set([...history, ...seasons, season])].map((s) => load('games', { sport, season: s }).catch(() => null))),
    load('team-model', { sport }).catch(() => null),
    game.status === 'scheduled' ? load('kalshi-games', { sport }).catch(() => null) : null,
    game.status === 'scheduled' ? load('venue-games', { sport }).catch(() => null) : null,
    game.status === 'scheduled' && venueSignalsOn() ? load('venue-signals', { sport }).catch(() => null) : null,
    // Sleeper's injury news and fantasy adds (lib/sports/sleeper.mjs, 2026-12-10).
    game.status === 'scheduled' && SLEEPER_SPORTS.includes(sport) && sleeperOn() ? load('sleeper', { sport }).catch(() => null) : null,
  ]);
  const rows = unpackRows(pgRec).filter((r) => r.date < gameDate);
  // Last season too, for each player's games against this opponent.
  const prevRows = prevRec ? unpackRows(prevRec) : [];
  const rowsWithPrev = prevRows.length ? rows.concat(prevRows) : rows;
  // Each player's games last season, newest first (the deeper windows).
  const prevByPlayer = new Map();
  for (const r of prevRows) { if (!prevByPlayer.has(r.player_id)) prevByPlayer.set(r.player_id, []); prevByPlayer.get(r.player_id).push(r); }
  for (const list of prevByPlayer.values()) list.sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
  const players = playersIndex(playersRec);
  const shown = shownStats(sport);
  const allGames = gameRecs.flatMap((r) => r?.games || []);
  const teams = {};
  // An upcoming game lists each team's players as of today (2026-12-29): one
  // who was traded, waived or has played for another team since is left out,
  // and one who joined is added before his first game. A past game keeps the
  // players each team used.
  const latest = new Map(), upcoming = game.status === 'scheduled' && rostersOn(env);
  if (upcoming) for (const r of rows) { const l = latest.get(r.player_id); if (!l || l.date < r.date) latest.set(r.player_id, r); }
  const teamNow = (pid) => {
    const p = players.get(pid), last = latest.get(pid), listed = rosterTeam(p, last?.date, env);
    return listed === undefined ? currentTeam(p || {}, last ? [last] : [], sport) : listed;
  };
  const joinedSince = new Date(Date.parse(gameDate + 'T12:00:00Z') - NEW_TEAM_DAYS * DAY_MS).toISOString().slice(0, 10);
  const finals = sport === 'nba' && upcoming ? finalsByTeam(allGames.filter((g) => g.season === season), gameDate) : null;
  const boxed = finals ? boxLines([pgRec]).boxed : null;
  for (const team of [game.away_team, game.home_team]) {
    const teamGameList = [...new Set(rows.filter((r) => r.team === team).map((r) => r.date + '|' + r.game_id))].sort().reverse();
    const teamGames = teamGameList.slice(0, RECENT_TEAM_GAMES).map((k) => k.split('|')[1]);
    const recent = new Set(teamGames);
    const rotation = new Set(teamGameList.slice(0, MLB_ROTATION_GAMES).map((k) => k.split('|')[1]));
    const byPlayer = new Map();
    const joined = new Set();
    if (upcoming) for (const [pid, l] of latest) if (l.team !== team && l.date >= joinedSince && teamNow(pid) === team) joined.add(pid);
    for (const r of rows) {
      if (r.team !== team && !joined.has(r.player_id)) continue;
      if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []);
      byPlayer.get(r.player_id).push(r);
    }
    // NBA: the team's last finished game with a box score, for "out last game"
    // (most injured players have no line in it).
    const lastBoxed = finals ? (finals.get(team) || []).filter((g) => boxed.has(g.game_id + '|' + team)).pop() : null;
    const list = [];
    for (const [pid, prs] of byPlayer) {
      prs.sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
      const p = players.get(pid);
      // MLB: a starting pitcher stays on the panel between his starts.
      const lastStart = sport === 'mlb' ? prs.find((r) => r.played && r.starter === true && MLB_PITCHERS.has(r.position || p?.position || '')) : null;
      const startingPitcher = !!(lastStart && rotation.has(lastStart.game_id));
      if (upcoming && teamNow(pid) !== team) continue;
      if (!joined.has(pid) && !recent.has(prs[0].game_id) && !startingPitcher) continue;
      // last20 / last50 reach back into last season (the rest stay this
      // season), so a 50-game window is there early in a season too.
      const deep = prevByPlayer.has(pid) ? prs.concat(prevByPlayer.get(pid)) : prs;
      const summaries = Object.fromEntries(shown.map((st) => {
        const s = seasonSummary(sport, prs, st);
        if (deep === prs) return [st, s];
        const d = summarizeStat(deep, st);
        return [st, { ...s, last20: d.last20, last50: d.last50 }];
      }));
      // The last ten played values of each stat, newest first, for the
      // small bar charts beside each name.
      const chartGames = includeChartLines ? recentChartGames(prs, shown) : {
        recent: Object.fromEntries(shown.map((st) => [st, playedValues(prs, st).slice(0, RECENT_VALUES)])),
      };
      const position = prs[0].position || p?.position || null;
      const main = primaryStat(sport, position, summaries);
      const vs = vsOpponent(rowsWithPrev, pid, team === game.home_team ? game.away_team : game.home_team, shown);
      list.push({ player_id: pid, name: p?.name || pid, position, games: prs.length, last_game: prs[0].date, out_last_game: !joined.has(pid) && (prs[0].played === false || Boolean(lastBoxed && lastBoxed.local_date > prs[0].date)), main_stat: main, summaries, ...chartGames, vs_opp: vs,
        ...(joined.has(pid) ? { new_team: true } : {}),
        ...(sport === 'mlb' && MLB_PITCHERS.has(position || '') ? { starting_pitcher: startingPitcher } : {}) });
    }
    // Passers first (NFL), starting pitchers first and relievers last (MLB),
    // then everyone else, each by recent average of their main stat.
    const rank = (x) => (x.main_stat === 'passing_yards' || x.starting_pitcher === true ? 0 : x.starting_pitcher === false ? 2 : 1);
    list.sort((a, b) => rank(a) - rank(b) || (b.summaries[b.main_stat]?.last5 ?? -1) - (a.summaries[a.main_stat]?.last5 ?? -1) || a.name.localeCompare(b.name));
    teams[team] = { recent_games: teamGames.length, players: list.slice(0, TEAM_PLAYER_LIMITS[sport] || TEAM_PLAYER_LIMIT) };
  }
  if (includeChartLines) await addChartLines(load, sport, Object.values(teams).flatMap((t) => t.players), allGames);
  const stats = shown.filter((st) => st !== 'minutes');
  const table = teamTable({ sport, rows, games: allGames.filter((g) => g.season === season && (g.local_date || g.start_utc.slice(0, 10)) < gameDate), players, stats });
  const matchup = matchupView({ sport, game, gameDate, allGames, table, stats });
  // Spread and total (who is favored, each team's implied total): NFL from
  // the schedule, NBA from the props scan's archive for that day.
  const lines = (game.status === 'scheduled' && liveLines ? liveLines(game) : null) || game.lines || (ARCHIVED_LINES(sport) ? archivedGameLine(await load('lines', { sport, date: gameDate }).catch(() => null), game.game_id) : null);
  const gameLines = lines ? gameLinesView({ ...game, lines }) : null;
  // Team bets (win, win by X, spread, totals): the team game model's forecast
  // and the team numbers behind it.
  // Kalshi's own winner and win-by prices for this game (the data job's
  // newest read), beside the model.
  const kRow = kalshiRec?.games?.[game.game_id];
  const kalshi = kRow ? { ...kRow, as_of: kalshiRec.fetched_utc || null } : null;
  // Kalshi / Polymarket game lines after fees (the props scan's newest read,
  // lib/sports/venue-games.mjs, 2026-12-10).
  const vRow = venueRec?.games?.[game.game_id];
  // Their volume, open interest and money-moved flags (venue-signals.mjs).
  const signals = signalRec ? gameSignals(signalRec, game.game_id, { now, sport }) : null;
  const venues = vRow ? { ...vRow, as_of: venueRec.fetched_utc || null, ...(signals ? { signals } : {}) } : null;
  const teamBets = teamBetsView({ sport, game: lines ? { ...game, lines } : game, model: teamModel, allGames, table, kalshi, venues, now });
  const sleeper = sleeperRec ? sleeperGame(sleeperRec, game, { now }) : null;
  // Game-day weather (lib/sports/weather-splits.mjs, 2026-12-11): the hourly
  // scan's tracked read for an outdoor game and how both teams did in past
  // weather games (from the stored games); the key players' splits come from
  // the route's `weather` op. Context only.
  let weather = null;
  if (WEATHER_SPORTS.includes(sport) && weatherOn(env)) {
    const wRec = await load('weather', { sport }).catch(() => null);
    weather = gameWeatherView({ sport, game: lines ? { ...game, lines } : game, rec: wRec, now });
    if (weather && weather.state !== 'indoors') {
      const idx = weatherIndex(wRec);
      weather.focus = focusOf(weather);
      weather.teams = [game.away_team, game.home_team].map((team) => teamSplits({ sport, games: allGames, team, idx }));
      weather.read = (weather.read || []).concat(teamSplitLines(weather.teams, weather.focus));
    }
  }
  return { sport, game: gameView(game, null), ...(gameLines ? { game_lines: gameLines } : {}), teams, matchup, team_bets: teamBets, ...(sleeper ? { sleeper } : {}), ...(weather ? { weather } : {}), stats: statIds(sport, { modeledOnly: true }), context_stats: contextStats(sport) };
}

// A player's averages in his played games against one opponent (this season
// and last), newest first. Null when he has not played them.
function vsOpponent(rows, playerId, opponent, stats) {
  const mine = rows.filter((r) => r.player_id === playerId && r.played && r.opponent === opponent);
  if (!mine.length) return null;
  mine.sort((a, b) => b.date.localeCompare(a.date));
  return { games: mine.length, last_date: mine[0].date, values: Object.fromEntries(stats.map((st) => [st, mean(playedValues(mine, st))])) };
}

// A team row's figures for placing: the exact ones where teamTable made the
// row, else the row's own.
const placing = (t) => t[EXACT] || t;

// Competition rank (1, 2, 2, 4) of one team's value among the teams with one.
function rankIn(values, team, highFirst) {
  const v = values.get(team);
  if (v == null) return null;
  let ahead = 0;
  for (const x of values.values()) if (x != null && (highFirst ? x > v : x < v)) ahead++;
  return ahead + 1;
}

// The two teams side by side before this game: records and scoring with
// league ranks, each stat scored and allowed (overall and to each position
// group) with ranks, the league averages, and the stored meetings between
// them. Ranks: 1 is the best record, the most scored, and the FEWEST
// allowed (the toughest defense). Pure.
export function matchupView({ sport, game, gameDate, allGames, table: fullTable, stats }) {
  // Soccer ranks a league game within that league; a cup game (Champions
  // League) ranks against every stored club.
  const table = sport === 'soccer' && game.league && game.season_type !== 'CUP' && fullTable.some((t) => t.league === game.league) ? fullTable.filter((t) => t.league === game.league) : fullTable;
  const groups = POSITION_GROUPS[sport] || [];
  const pair = [game.away_team, game.home_team];
  const byTeam = new Map(table.map((t) => [t.team, t]));
  const col = (pick) => new Map(table.map((t) => [t.team, pick(t) ?? null]));
  const diffOf = (t) => (t.points_for != null && t.points_against != null ? round1(t.points_for - t.points_against) : null);
  // Placed on the exact averages; the values shown keep one decimal.
  const exactDiff = (t) => { const x = placing(t); return x.points_for != null && x.points_against != null ? exact6(x.points_for - x.points_against) : null; };
  const cols = { win_pct: col((t) => placing(t).win_pct), points_for: col((t) => placing(t).points_for), points_against: col((t) => placing(t).points_against), diff: col(exactDiff) };
  const leagueMean = (pick) => {
    const xs = table.map(pick).filter((v) => typeof v === 'number');
    return xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
  };
  const statMaps = (pick, highFirst) => {
    const per = Object.fromEntries(stats.map((st) => [st, col((t) => pick(t)?.[st])]));
    const places = Object.fromEntries(stats.map((st) => [st, col((t) => pick(placing(t))?.[st])]));
    return {
      value: (team) => Object.fromEntries(stats.map((st) => [st, per[st].get(team) ?? null])),
      rank: (team) => Object.fromEntries(stats.map((st) => [st, rankIn(places[st], team, highFirst)])),
      league: Object.fromEntries(stats.map((st) => [st, leagueMean((t) => pick(t)?.[st])])),
    };
  };
  const scored = statMaps((t) => t.for, true), allowed = statMaps((t) => t.against, false);
  const byGroup = Object.fromEntries(groups.map((g) => [g, statMaps((t) => t.against_by?.[g], false)]));
  const teams = {}, statsOut = {}, allowedBy = {}, allowedByRank = {};
  for (const team of pair) {
    const t = byTeam.get(team);
    teams[team] = t ? {
      games: t.games, wins: t.wins, losses: t.losses, ties: t.ties, win_pct: t.win_pct,
      points_for: t.points_for, points_against: t.points_against, diff: diffOf(t),
      home: t.home, away: t.away, last10: t.last10, streak: t.streak, stat_games: t.stat_games,
      rank: Object.fromEntries(Object.entries(cols).map(([k, m]) => [k, rankIn(m, team, k !== 'points_against')])),
    } : null;
    statsOut[team] = { for: scored.value(team), for_rank: scored.rank(team), allowed: allowed.value(team), allowed_rank: allowed.rank(team) };
    allowedBy[team] = Object.fromEntries(groups.map((g) => [g, byGroup[g].value(team)]));
    allowedByRank[team] = Object.fromEntries(groups.map((g) => [g, byGroup[g].rank(team)]));
  }
  const both = new Set(pair);
  const meetings = allGames
    .filter((g) => g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score) && both.has(g.home_team) && both.has(g.away_team) && g.home_team !== g.away_team && (g.local_date || g.start_utc.slice(0, 10)) < gameDate)
    .sort((a, b) => b.start_utc.localeCompare(a.start_utc))
    .slice(0, MEETINGS_LIMIT)
    .map((g) => ({ game_id: g.game_id, date: g.local_date || g.start_utc.slice(0, 10), season: g.season ?? null, season_type: g.season_type || null, week: g.week ?? null, home_team: g.home_team, away_team: g.away_team, home_score: g.home_score, away_score: g.away_score }));
  const wins = Object.fromEntries(pair.map((t) => [t, 0]));
  let ties = 0, total = 0;
  for (const m of meetings) {
    total += m.home_score + m.away_score;
    if (m.home_score === m.away_score) ties++;
    else wins[m.home_score > m.away_score ? m.home_team : m.away_team]++;
  }
  return {
    teams_ranked: table.length,
    teams, stats: statsOut, allowed_by: allowedBy, allowed_by_rank: allowedByRank,
    league: {
      points_for: leagueMean((t) => t.points_for), points_against: leagueMean((t) => t.points_against),
      for: scored.league, allowed: allowed.league, allowed_by: Object.fromEntries(groups.map((g) => [g, byGroup[g].league])),
    },
    meetings,
    meeting_summary: { games: meetings.length, wins, ties, avg_total: meetings.length ? round1(total / meetings.length) : null },
  };
}

export async function searchPlayers({ load, sport, query }) {
  const q = foldName(query);
  if (q.length < 2) return { sport, query: q, players: [] };
  const terms = q.split(' ');
  const rec = await load('players', { sport });
  const fits = (n) => terms.every((t) => n.split(' ').some((w) => w.startsWith(t)) || n.includes(t));
  // "deaaron", "oneill" and "cj" find De'Aaron, O'Neill and C.J. too.
  const hits = (Array.isArray(rec?.players) ? rec.players : []).filter((p) => fits(foldName(p.name)) || (/['’‘.]/.test(p.name) && fits(foldName(p.name.replace(/['’‘.]/g, '')))));
  hits.sort((a, b) => (b.last_season || 0) - (a.last_season || 0) || a.name.localeCompare(b.name));
  return { sport, query: q, players: hits.slice(0, SEARCH_LIMIT).map((p) => ({ player_id: p.player_id, name: p.name, position: p.position || null, team: (rosterTeam(p) === undefined ? p.team : rosterTeam(p)) || null, last_season: p.last_season ?? null })) };
}

// The next game a team has not started yet, from the stored schedule. The
// Pick Builder attaches a pick to this game.
export async function nextTeamGame({ load, sport, seasons, team, nowMs }) {
  if (!team) return null;
  const recs = await Promise.all(seasons.map((season) => load('games', { sport, season })));
  const next = recs.flatMap((r) => r?.games || [])
    .filter((g) => (g.home_team === team || g.away_team === team) && g.status === 'scheduled' && Date.parse(g.start_utc) > nowMs)
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc))[0];
  if (!next) return null;
  // The spread and total: NFL from the stored schedule (nflverse); NBA from
  // the line archive the props scan writes every half hour (sportsbooks'
  // median), when it has this game.
  const lines = next.lines || (ARCHIVED_LINES(sport) && next.local_date
    ? archivedGameLine(await load('lines', { sport, date: next.local_date }).catch(() => null), next.game_id) : null);
  return {
    game_id: next.game_id, season: next.season ?? null, start_utc: next.start_utc, time_tbd: !!next.time_tbd, local_date: next.local_date,
    home_team: next.home_team, away_team: next.away_team, week: next.week ?? null, season_type: next.season_type || null,
    ...(next.league ? { league: next.league } : {}),
    ...(lines ? { lines } : {}),
    // MLB / soccer game context (lib/sports/game-context.mjs) when stored.
    status: next.status, ...(next.venue ? { venue: next.venue } : {}),
    ...(next.probables ? { probables: next.probables } : {}), ...(next.lineups ? { lineups: next.lineups } : {}), ...(next.weather ? { weather: next.weather } : {}),
  };
}

// Model forecasts of each modeled stat for one upcoming game. `rows` are the
// player's stored games, newest first, all before that game.
// `starting`: NBA, true / false when it is known whether he starts (the
// model's lineup input), else null.
// `finalDates`: the team's finished game dates (models.mjs teamFinalDates),
// for the return-from-absence input; null leaves it out.
// `mlb`: MLB game context (game-context.mjs mlbInputs), or null.
// `depth`: NFL, true / false when this week's depth chart lists him as a
// starter or lower (nfl-advanced.mjs liveDepthFlag), else null.
export function nextGameForecasts({ sport, model, rows, team, game, position, stats, absence = null, starting = null, finalDates = null, mlb = null, depth = null }) {
  if (!game || !team) return null;
  const home = team === game.home_team;
  const opponent = home ? game.away_team : team === game.away_team ? game.home_team : null;
  if (!opponent) return null;
  const group = positionGroup(sport, rows[0]?.position || position);
  const env = gameEnvironment(game, team);
  const out = {};
  const missed = finalDates ? gamesMissed(rows, team, game.local_date, finalDates) : null;
  const restDays = finalDates ? teamRestDays(finalDates, game.local_date) : null;
  for (const stat of stats) {
    out[stat] = forecastStat({ sport, stat, history: rows, home, opponent, group, model, lines: true, season: game.season ?? null, absent: absence?.minutes || 0, env, starting,
      missed, vacated: absence?.vacated || null, restDays, mlb, depth, redistributed: absence?.redistributed?.[rows[0]?.player_id] || null });
  }
  return { game_id: game.game_id, home, opponent, forecasts: out, ...(absence?.players?.length ? { teammates_out: absence.players } : {}),
    ...(Number.isInteger(restDays) ? { rest_days: restDays } : {}),
    ...(mlb ? { mlb_context: { opposing_starter: mlb.opp_starter_id ? { id: mlb.opp_starter_id, name: mlb.opp_starter_name, starts: mlb.opp_starter?.starts ?? 0 } : null,
      park: mlb.venue ? { venue: mlb.venue, park_factor: mlb.park } : null, weather: mlb.weather, batting_spot: mlb.batting_spot,
      platoon: mlb.platoon?.bats || mlb.platoon?.vs ? mlb.platoon : null, plate_umpire: mlb.umpire || null } } : {}),
    ...(typeof starting === 'boolean' ? { starting } : {}),
    ...(typeof depth === 'boolean' ? { depth_chart_starter: depth } : {}),
    ...(missed != null && missed >= RETURN.missed ? { games_missed: missed } : {}),
    ...(env ? { game_lines: { total: env.total, team_margin: env.team_margin, team_total: env.team_total, source: env.source } } : {}) };
}

// A player's stored games (newest first, up to LOG_LIMIT) and averages of
// every shown stat over every stored game.
// `absence`: regular teammates listed out for the next game (teamAbsence in
// props.mjs), when the caller read the injury report; null otherwise.
// `gameContext`: live MLB / soccer game context (game-context.mjs
// liveGameContext) for the next game, or null.
// `history`: older finished seasons the job keeps for the model; they add to
// the game log and the averages only (the forecast reads `seasons`).
export async function buildPlayerLog({ load, sport, playerId, seasons, history = [], nowMs = Date.now(), limit = LOG_LIMIT, absence = null, starting = null, gameContext = null, includeChartLines = false }) {
  const [playersRec, model, ...pgRecs] = await Promise.all([load('players', { sport }), load('model', { sport }).catch(() => null), ...seasons.map((season) => load('player-games', { sport, season }))]);
  const player = playersIndex(playersRec).get(playerId) || null;
  const rows = pgRecs.flatMap((rec) => unpackRows(rec, { playerId }));
  const olderRecs = await Promise.all(history.map((season) => Promise.resolve().then(() => load('player-games', { sport, season })).catch(() => null)));
  const logRows = rows.concat(olderRecs.flatMap((rec) => unpackRows(rec, { playerId })));
  logRows.sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
  if (!player && !rows.length) return null;
  rows.sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
  const modeled = statIds(sport, { modeledOnly: true });
  const shown = shownStats(sport);
  // NFL: nflverse's latest roster team; NBA and MLB: today's roster (null: on
  // no team, so no next game), else the team in the latest box score.
  const listed = sport === 'nfl' ? undefined : rosterTeam(player, rows[0]?.date);
  const team = listed !== undefined ? listed : (sport === 'nfl' ? player?.team || rows[0]?.team : rows[0]?.team || player?.team) || null;
  const nextStored = await nextTeamGame({ load, sport, seasons, team, nowMs });
  const nextGame = nextStored ? withLiveContext(nextStored, gameContext) : nextStored;
  const allGames = (await Promise.all(seasons.map((season) => load('games', { sport, season }).catch(() => null)))).flatMap((r) => r?.games || []);
  const finalDates = team ? teamFinalDates(allGames, team) : null;
  // MLB: the opposing probable starter, park, weather, batting spot.
  // Soccer: the posted lineup decides `starting` when the caller gave none.
  let mlb = null, start = starting;
  if (sport === 'mlb' && nextGame && team) {
    const oppId = opposingStarter(nextGame, team);
    const pitcherRows = oppId ? pgRecs.flatMap((rec) => unpackRows(rec, { playerId: oppId })) : [];
    mlb = mlbInputs({ game: nextGame, team, playerId, games: allGames, pitcherRows, players: playersRec?.players || [] });
  }
  if (sport === 'soccer' && typeof start !== 'boolean' && nextGame && team) {
    const role = soccerRole(nextGame.lineups, team, nextGame, playerId);
    if (typeof role === 'boolean') start = role;
  }
  const chartByGame = new Map();
  if (includeChartLines) {
    const chart = archiveChartGames(logRows.slice(0, limit), shown);
    await addChartLines(load, sport, [{ player_id: playerId, ...chart }], allGames);
    for (const game of chart.recent_games) if (game.prop_lines) chartByGame.set(game.game_id,
      { prop_lines: game.prop_lines, ...(game.opening_lines ? { opening_lines: game.opening_lines } : {}) });
  }
  // NBA: the team games he missed, worked out from the schedule (most have no
  // line in the box scores). The page's log shows them beside the newest
  // `limit` stored games; averages, charts and forecasts never read them.
  let missedRows = [];
  if (sport === 'nba' && rostersOn()) {
    const years = seasons.concat(history), gameRecs = await Promise.all(years.map((season) => Promise.resolve().then(() => load('games', { sport, season })).catch(() => null)));
    const lines = boxLines(pgRecs.concat(olderRecs), playerId);
    missedRows = missedGames(lines.byPlayer.get(playerId), { finals: finalsByTeam(gameRecs.flatMap((r) => r?.games || [])), boxed: lines.boxed, now: rosterTeam(player, rows[0]?.date) }).map((m) => missedRow(playerId, m));
  }
  const shownRows = logRows.slice(0, limit), oldest = logRows.length > limit ? shownRows[shownRows.length - 1].date : '';
  if (includeChartLines && missedRows.length) {
    shownRows.push(...missedRows.filter((r) => r.date > oldest));
    shownRows.sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
  }
  const ctx = await teamGameContext({ load, sport, seasons: seasons.concat(history), rows: shownRows });
  // MLB: last finished season's Statcast expected stats (context only).
  const statcast = sport === 'mlb' ? statcastSummary(await load('statcast', { sport }).catch(() => null), playerId) : null;
  const group = positionGroup(sport, rows[0]?.position || player?.position);
  const sleeperRec = SLEEPER_SPORTS.includes(sport) && sleeperOn() ? await load('sleeper', { sport }).catch(() => null) : null;
  const sleeperView = sleeperRec ? sleeperPlayer(sleeperRec, player?.player_id || playerId, { now: nowMs }) : null;
  // His average against each coming opponent covers the same stored games as
  // the Vs teams tab, Head to head and the Card view (the newest CHART_LIMIT,
  // older seasons included), not only this season and last.
  const meetingRows = logRows.slice(0, Math.max(limit, CHART_LIMIT));
  const upcoming = await upcomingGames({ load, sport, seasons, team, group, meetingRows, pgBySeason: new Map(seasons.map((y, i) => [y, pgRecs[i]])), players: playersIndex(playersRec), nowMs });
  return {
    sport,
    next_game: nextGame,
    forecast: nextGameForecasts({ sport, model, rows, team, game: nextGame, position: player?.position, stats: modeled, absence, starting: start, finalDates, mlb,
      depth: sport === 'nfl' ? liveDepthFlag(player, nextGame?.local_date, sleeperRec) : null }),
    // `on_roster: false`: on no team today (`team` stays his last one).
    player: player ? { ...player, ...(listed === null ? { on_roster: false } : team ? { team } : {}) }
      : { player_id: playerId, name: playerId, position: rows[0]?.position || null, team: rows[0]?.team || null },
    ...(missedRows.length ? { games_missed: missedCounts(missedRows, logRows, sport) } : {}),
    stats: modeled,
    context_stats: contextStats(sport),
    // Averages, median and range stay on the two current seasons (as the
    // page labels them); the 20- and 50-game windows reach into older ones.
    // NBA Cup final rows (season_type CUP) are left out of the season
    // numbers (games, average, median, range), as the Player stats table and
    // the NBA's own totals do (Dec 16 check: 25 games here vs 24 there); the
    // last-N windows keep every game played. `cup_left_out` counts them.
    summaries: Object.fromEntries(shown.map((st) => {
      const s = seasonSummary(sport, rows, st);
      if (logRows.length === rows.length) return [st, s];
      const d = summarizeStat(logRows, st);
      return [st, { ...s, last20: d.last20, last50: d.last50 }];
    })),
    // NFL advanced columns (nflverse adapter 4): shares, aDOT, RACR, EPA,
    // CPOE over his last 4 games and the season; and the newest depth chart.
    ...(sport === 'mlb' ? { statcast, hands: { bats: player?.bats || null, throws: player?.throws || null } } : {}),
    ...(sport === 'nfl' ? { advanced: advancedSummary(rows), depth_chart: typeof player?.depth?.starter === 'boolean' ? { starter: player.depth.starter, as_of: player.depth.as_of } : null } : {}),
    games: shownRows.map((r, i) => ({
      game_id: r.game_id, date: r.date, season: r.season, week: r.week ?? null, season_type: r.season_type || null,
      team: r.team, opponent: r.opponent, home: r.home, played: r.played, position: r.position || null,
      ...chartByGame.get(r.game_id),
      minutes: r.minutes ?? null, dnp_reason: r.played ? null : r.dnp_reason || null,
      starter: typeof r.starter === 'boolean' ? r.starter : null, rest_days: ctx[i].rest,
      // The team's game around this row (Game script splits on the player
      // page): final score from the team's side and, where the game file
      // stores one (NFL), the spread from the team's side (+ = favored) and
      // the total.
      team_score: ctx[i].team_score, opp_score: ctx[i].opp_score, line_margin: ctx[i].line_margin, line_total: ctx[i].line_total,
      // NFL offensive snaps and share of the team's snaps (nflverse snap
      // counts, since adapter 2); `zero_stat_game`: he played snaps but
      // recorded no stat (a row added from the snap counts).
      ...(sport === 'nfl' ? { snaps: r.snaps ?? null, snap_pct: r.snap_pct ?? null, ...(r.source === 'snaps' ? { zero_stat_game: true } : {}),
        ...(typeof r.depth_starter === 'number' ? { depth_chart_starter: r.depth_starter === 1 } : {}), ...advancedRow(r) } : {}),
      stats: Object.fromEntries(shown.filter((st) => st !== 'minutes').map((st) => [st, statValue(r, st)])),
    })),
    total_games: logRows.length + (includeChartLines ? missedRows.length : 0),
    upcoming,
    // Sleeper's listing, fantasy adds / drops and news-before-books flags.
    ...(sleeperView ? { sleeper: sleeperView } : {}),
  };
}

// NBA: team games of the newest season he did not play in (the box scores'
// did-not-play lines and the ones worked out from the schedule), and how many
// of them came after his last game.
function missedCounts(missedRows, logRows, sport) {
  const all = logRows.filter((r) => !r.played).concat(missedRows).filter((r) => !outOfSeason(sport, r));
  const season = Math.max(...logRows.concat(missedRows).map((r) => r.season)), last = logRows.find((r) => r.played)?.date || '';
  const mine = all.filter((r) => r.season === season);
  return { season, games: mine.length, since_last_game: mine.filter((r) => r.date > last).length };
}

// One NFL game's advanced columns (adapter 4), only the ones it carries.
const ADV_ROW = ['target_share', 'air_yards_share', 'wopr', 'receiving_air_yards', 'racr', 'receiving_epa', 'rushing_epa', 'passing_epa', 'passing_cpoe', 'passing_air_yards', 'sacks_suffered'];
function advancedRow(r) {
  if (!r.stats || r.source === 'snaps' || r.stats.target_share == null) return {};
  const adv = {};
  for (const k of ADV_ROW) if (typeof r.stats[k] === 'number') adv[k] = r.stats[k];
  return Object.keys(adv).length ? { advanced: adv } : {};
}

// The player page's Upcoming tab: the team's next few games, each with the
// opponent's record and defense this season (points allowed per game and
// what it allows to this player's position group, with league ranks where
// 1st = fewest allowed, the toughest), the player's own averages against
// that opponent in the stored games, the spread and total where stored, and
// the team game model's win chance.
async function upcomingGames({ load, sport, seasons, team, group, meetingRows, pgBySeason, players, nowMs }) {
  if (!team) return [];
  const recs = await Promise.all(seasons.map((season) => load('games', { sport, season }).catch(() => null)));
  const all = recs.flatMap((r) => r?.games || []);
  const next = all.filter((g) => (g.home_team === team || g.away_team === team) && g.status === 'scheduled' && Date.parse(g.start_utc) > nowMs)
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc)).slice(0, UPCOMING_LIMIT);
  if (!next.length) return [];
  const season = next[0].season;
  const stats = (KEY_STATS[sport] || {})[group] || [];
  const measured = sport === 'nba' ? ['points', 'rebounds', 'assists', 'threes', 'steals', 'blocks', 'pra'] : stats;
  // Opponent numbers: this season's table; an opponent with no final game
  // yet this season (opening week) reads last season's, labeled as such.
  const tables = new Map();
  const allowedMaps = (played, from) => Object.fromEntries(stats.map((st) => [st, new Map(played.map((t) => [t.team, (group === 'all' ? from(t).against : from(t).against_by?.[group])?.[st] ?? null]))]));
  const tableOf = (y) => {
    if (tables.has(y)) return tables.get(y);
    const pgRec = pgBySeason.get(y);
    const table = teamTable({ sport, rows: pgRec ? unpackRows(pgRec) : [], games: all.filter((g) => g.season === y), players, stats: measured });
    const played = table.filter((t) => t.games > 0);
    const T = {
      season: y, byTeam: new Map(table.map((t) => [t.team, t])), ranked: played.length,
      paMap: new Map(played.map((t) => [t.team, placing(t).points_against])),
      allowedMaps: allowedMaps(played, (t) => t), placeMaps: allowedMaps(played, placing),
    };
    tables.set(y, T);
    return T;
  };
  // Use the same box scores and season as the next-opponent summary. A rank
  // compares totals allowed to a position per game, not individual averages.
  const defense = (T, opp) => Object.fromEntries(['all', ...POSITION_GROUPS.nba].map(pos => {
    const columns = {};
    for (const st of measured) {
      const col = new Map(), places = new Map();
      for (const t of T.byTeam.values()) {
        const of = (x) => (pos === 'all' ? x.against : x.against_by[pos])?.[st], v = of(t);
        if (t.games && t.against_games && Number.isFinite(v)) { col.set(t.team, v); places.set(t.team, of(placing(t))); }
      }
      if (col.has(opp)) columns[st] = { value: col.get(opp), average: mean([...col.values()]),
        count: col.size, rank: rankIn(places, opp, false) };
    }
    return [pos, columns];
  }));
  const teamModel = await load('team-model', { sport }).catch(() => null);
  const shown = shownStats(sport);
  const out = [];
  for (const g of next) {
    const home = g.home_team === team, opp = home ? g.away_team : g.home_team;
    let lines = g.lines || null;
    // NBA spreads and totals exist only once the props scan has seen the
    // game (about a day ahead), so only the next two days are looked up.
    if (!lines && ARCHIVED_LINES(sport) && g.local_date && Date.parse(g.start_utc) - nowMs < 2 * DAY_MS) lines = archivedGameLine(await load('lines', { sport, date: g.local_date }).catch(() => null), g.game_id);
    const withLines = lines ? { ...g, lines } : g;
    const rest = restDaysFor(all, g);
    const fc = teamModel?.status === 'ok' ? forecastGame(teamModel, withLines, { rest }) : null;
    const gl = lines ? gameLinesView(withLines) : null;
    let T = tableOf(g.season), o = T.byTeam.get(opp);
    if (!(o && o.games) && seasons.includes(g.season - 1)) { const P = tableOf(g.season - 1), po = P.byTeam.get(opp); if (po && po.games) { T = P; o = po; } }
    const mine = meetingRows.filter((r) => r.played && r.opponent === opp);
    out.push({
      game_id: g.game_id, start_utc: g.start_utc, time_tbd: !!g.time_tbd, local_date: g.local_date || null, week: g.week ?? null, season_type: g.season_type || null,
      home, opponent: opp, rest_days: home ? rest.home : rest.away, opponent_rest_days: home ? rest.away : rest.home,
      ...(gl ? { lines: { team_margin: home ? gl.home_margin : -gl.home_margin, total: gl.total, team_total: home ? gl.home_team_total : gl.away_team_total, source: gl.source } } : {}),
      ...(fc ? { win_chance: home ? fc.win.home : fc.win.away, expected_score: home ? [fc.expected.home_points, fc.expected.away_points] : [fc.expected.away_points, fc.expected.home_points] } : {}),
      opponent_team: o && o.games ? {
        ...(sport === 'nba' && g === next[0] ? { defense: defense(T, opp) } : {}),
        season: T.season, last_season: T.season !== g.season,
        record: o.wins + '-' + o.losses + (o.ties ? '-' + o.ties : ''), last10: o.last10, streak: o.streak,
        points_against: o.points_against, points_against_rank: rankIn(T.paMap, opp, false), teams: T.ranked,
        group, allowed: Object.fromEntries(stats.map((st) => [st, T.allowedMaps[st].get(opp) ?? null])),
        allowed_rank: Object.fromEntries(stats.map((st) => [st, rankIn(T.placeMaps[st], opp, false)])),
      } : null,
      vs: mine.length ? { games: mine.length, last_date: mine[0].date, values: Object.fromEntries(shown.map((st) => [st, mean(playedValues(mine, st))])) } : null,
    });
  }
  return out;
}

const DAY_MS = 86400000;
const dayNumber = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / DAY_MS);

// For each log row, from the stored schedule: days since the player's team
// last played (not from the player's own rows: NFL files leave out games
// with no stat, and a player who sat still had a team game; null for a
// team's first stored game), the final score from the team's side, and the
// game's spread (team's side, + = favored) and total where stored.
async function teamGameContext({ load, sport, seasons, rows }) {
  const recs = await Promise.all(seasons.map((season) => load('games', { sport, season }).catch(() => null)));
  const byTeam = new Map(), byId = new Map();
  for (const g of recs.flatMap((r) => r?.games || [])) {
    if (g.status === 'postponed' || g.status === 'canceled') continue;
    byId.set(g.game_id, g);
    const d = g.local_date || String(g.start_utc || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    for (const t of [g.home_team, g.away_team]) {
      if (!byTeam.has(t)) byTeam.set(t, []);
      byTeam.get(t).push(dayNumber(d));
    }
  }
  for (const list of byTeam.values()) list.sort((a, b) => a - b);
  const fin = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  return rows.map((r) => {
    const list = byTeam.get(r.team);
    let rest = null;
    if (list) {
      const day = dayNumber(r.date);
      let prev = null;
      for (const x of list) { if (x < day) prev = x; else break; }
      rest = prev == null || day - prev > 30 ? null : day - prev;
    }
    const g = byId.get(r.game_id);
    const home = g && r.team === g.home_team ? true : g && r.team === g.away_team ? false : null;
    const final = home != null && g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score);
    const L = home != null ? g.lines : null;
    const lm = fin(L?.home_margin), lt = fin(L?.total);
    return {
      rest,
      team_score: final ? (home ? g.home_score : g.away_score) : null,
      opp_score: final ? (home ? g.away_score : g.home_score) : null,
      line_margin: lm == null || lt == null ? null : home ? lm : -lm,
      line_total: lm == null || lt == null ? null : lt,
    };
  });
}

// The newest stored season with played games, or the one asked for.
async function seasonRows(load, sport, seasons, want) {
  const list = [...new Set(seasons)].filter(Number.isInteger).sort((a, b) => b - a);
  const order = Number.isInteger(want) && list.includes(want) ? [want] : list;
  for (const season of order) {
    const rec = await load('player-games', { sport, season });
    const rows = unpackRows(rec);
    if (rows.some((r) => r.played)) return { season, seasons: list, rows, names: rec?.names || null };
  }
  return { season: order[0] ?? null, seasons: list, rows: [], names: null };
}

// The players file lists only players of the two current seasons; a history
// season's record carries the names of its own players (`names`), used where
// the players file has none (retired players).
function withSeasonNames(players, names) {
  if (!names || typeof names !== 'object') return players;
  const out = new Map(players);
  for (const [id, name] of Object.entries(names)) if (!out.has(id) && typeof name === 'string' && name) out.set(id, { player_id: id, name });
  return out;
}

// The NBA Cup final (season_type CUP): no standings or season stats count it.
// The last-N windows keep it, as the player page does (Dec 16 check: the same
// player showed two last-10 averages, 2026-12-23).
// Longer without a game than any break inside a season (the All-Star week).
const SEASON_BREAK_DAYS = 14;
const outOfSeason = (sport, x) => sport === 'nba' && x?.season_type === 'CUP';

// NBA: how many of a season's team games each player missed beyond the box
// scores' own did-not-play lines (rosters.mjs missedGames), from that season
// and the ones around it (who was with the team before his first game and
// after his last).
async function seasonMissed({ load, season, seasons, players }) {
  const years = [season - 1, season, season + 1].filter((y) => seasons.includes(y));
  const [recs, gameRecs] = await Promise.all(['player-games', 'games'].map((kind) => Promise.all(years.map((y) => Promise.resolve().then(() => load(kind, { sport: 'nba', season: y })).catch(() => null)))));
  const { boxed, byPlayer } = boxLines(recs), finals = finalsByTeam(gameRecs.flatMap((r) => r?.games || []));
  // Today's roster only speaks for the newest season.
  const newest = season === Math.max(...seasons);
  return new Map([...byPlayer].map(([pid, lines]) => {
    const now = newest ? rosterTeam(players.get(pid), lines.reduce((a, r) => (r.date > a ? r.date : a), '')) : undefined;
    return [pid, missedGames(lines, { finals, boxed, now }).filter((m) => m.game.season === season && !outOfSeason('nba', m.game)).length];
  }));
}

// Every player's averages for one season: the whole season (without the NBA
// Cup final), or each player's last 50, 20, ten or five played games in it
// (every game played). `games` and `missed` count season games only. The
// page sorts and filters.
export async function buildLeaders({ load, sport, seasons, season: want, window = 'season', league = null }) {
  const win = LEADER_WINDOWS.includes(window) ? window : 'season';
  const take = WINDOW_GAMES[win] || Infinity;
  const { season, seasons: list, rows, names } = await seasonRows(load, sport, seasons, want);
  const players = withSeasonNames(playersIndex(await load('players', { sport })), names);
  const stats = shownStats(sport);
  const byPlayer = new Map();
  // Soccer: one league at a time (`league`), else every stored league.
  const lg = sport === 'soccer' && league ? String(league) : null;
  for (const r of rows) {
    if (lg && r.league !== lg) continue;
    if (!byPlayer.has(r.player_id)) byPlayer.set(r.player_id, []);
    byPlayer.get(r.player_id).push(r);
  }
  const missed = sport === 'nba' && season != null && rostersOn() ? await seasonMissed({ load, season, seasons: list, players }) : null;
  // A season still being played shows today's team; a finished one the team he
  // last played for in it.
  const newestDay = rows.reduce((a, r) => (r.date > a ? r.date : a), '');
  const teamOf = (p, last) => {
    const running = newestDay && p?.roster_date && Date.parse(p.roster_date + 'T12:00:00Z') - Date.parse(newestDay + 'T12:00:00Z') <= SEASON_BREAK_DAYS * DAY_MS;
    return (running && rosterTeam(p, last.date)) || last.team;
  };
  const out = [];
  for (const [pid, prs] of byPlayer) {
    prs.sort((a, b) => b.date.localeCompare(a.date) || b.game_id.localeCompare(a.game_id));
    const played = prs.filter((r) => r.played);
    const inSeason = prs.filter((r) => !outOfSeason(sport, r));
    const seasonPlayed = inSeason.filter((r) => r.played);
    const used = win === 'season' ? seasonPlayed : played.slice(0, take);
    if (!used.length) continue;
    const p = players.get(pid);
    const position = prs[0].position || p?.position || null;
    out.push({
      player_id: pid, name: p?.name || pid, team: teamOf(p, prs[0]), position, group: positionGroup(sport, position), ...(prs[0].league ? { league: prs[0].league } : {}),
      games: seasonPlayed.length, missed: inSeason.length - seasonPlayed.length + (missed?.get(pid) || 0), window_games: used.length, last_game: prs[0].date,
      values: Object.fromEntries(stats.map((st) => [st, mean(playedValues(used, st))])),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { sport, season, seasons: list, window: win, ...(lg ? { league: lg } : {}), stats, groups: POSITION_GROUPS[sport] || [], teams: [...new Set(out.map((x) => x.team))].sort(), players: out };
}

// Team records from final scores, and per-game team totals of each stat:
// what a team's players put up, what its opponents put up against it, and
// that split by the opposing player's position group.
export async function buildTeams({ load, sport, seasons, season: want, league = null }) {
  const { season, seasons: list, rows, names } = await seasonRows(load, sport, seasons, want);
  const stats = shownStats(sport).filter((st) => st !== 'minutes');
  const groups = POSITION_GROUPS[sport] || [];
  const gamesRec = season == null ? null : await load('games', { sport, season });
  const players = withSeasonNames(playersIndex(await load('players', { sport })), names);
  const lg = sport === 'soccer' && league ? String(league) : null;
  const all = teamTable({ sport, rows, games: gamesRec?.games || [], players, stats });
  const teams = (lg ? all.filter((t) => t.league === lg) : all).map((t) => ({ ...t, ...allowedPlaces(t, all, groups, stats) }));
  // Soccer standings: points (3 a win, 1 a draw), then goal difference.
  if (sport === 'soccer') teams.sort((a, b) => (b.points ?? -1) - (a.points ?? -1) || ((b.points_for - b.points_against) - (a.points_for - a.points_against)) || a.team.localeCompare(b.team));
  else teams.sort((a, b) => (b.win_pct ?? -1) - (a.win_pct ?? -1) || a.team.localeCompare(b.team));
  return { sport, season, seasons: list, ...(lg ? { league: lg } : {}), stats, groups, teams };
}

// Each defense's place at allowing points and every stat (1 = fewest), among
// the teams with a final game (a soccer club inside its own league). The Card
// view shows these: the averages it gets are rounded. Each list follows the
// view's `stats`, to keep the reply small.
function allowedPlaces(team, all, groups, stats) {
  const peers = all.filter((t) => t.games > 0 && (!team.league || t.league === team.league));
  const place = (pick) => rankIn(new Map(peers.map((t) => [t.team, pick(placing(t)) ?? null])), team.team, false);
  const of = (pick) => stats.map((st) => place((x) => pick(x)?.[st]));
  return { allowed_places: { points: place((x) => x.points_against), all: of((x) => x.against), ...Object.fromEntries(groups.map((g) => [g, of((x) => x.against_by?.[g])])) } };
}

// Team records from final scores and per-game team totals of each stat, from
// the rows and games given (the Team stats view passes a whole season; the
// game panel passes the season before that game). Pure.
export function teamTable({ sport, rows, games, players, stats }) {
  const groups = POSITION_GROUPS[sport] || [];
  const T = new Map();
  const teamOf = (t) => {
    if (!T.has(t)) T.set(t, { team: t, wins: 0, losses: 0, ties: 0, pf: 0, pa: 0, played: 0, home: [0, 0, 0], away: [0, 0, 0], results: [], forGames: new Map(), againstGames: new Map(), leagues: new Map() });
    return T.get(t);
  };
  const finals = games.filter((g) => g.status === 'final' && Number.isInteger(g.home_score) && Number.isInteger(g.away_score) && !outOfSeason(sport, g))
    .sort((a, b) => a.start_utc.localeCompare(b.start_utc));
  for (const g of finals) {
    for (const [t, us, them, where] of [[g.home_team, g.home_score, g.away_score, 'home'], [g.away_team, g.away_score, g.home_score, 'away']]) {
      const x = teamOf(t);
      const res = us > them ? 0 : us < them ? 1 : 2;
      x.played++; x.pf += us; x.pa += them;
      x[['wins', 'losses', 'ties'][res]]++;
      x[where][res]++;
      x.results.push('WLT'[res]);
      // Soccer: the domestic league each club plays most of its games in
      // (cup games such as the Champions League do not count).
      if (g.league && g.season_type !== 'CUP') x.leagues.set(g.league, (x.leagues.get(g.league) || 0) + 1);
    }
  }
  const zero = () => Object.fromEntries(stats.map((st) => [st, 0]));
  const seen = new Set();
  for (const r of rows) {
    if (!r.played || outOfSeason(sport, r)) continue;
    const mine = teamOf(r.team).forGames, theirs = teamOf(r.opponent).againstGames;
    if (!mine.has(r.game_id)) mine.set(r.game_id, zero());
    if (!theirs.has(r.game_id)) theirs.set(r.game_id, { all: zero(), ...Object.fromEntries(groups.map((g) => [g, zero()])) });
    const grp = positionGroup(sport, r.position || players.get(r.player_id)?.position);
    const a = theirs.get(r.game_id);
    // 'all' is the whole-team total below, never a group of its own.
    for (const st of stats) {
      const v = statValue(r, st);
      if (v == null) continue;
      seen.add(st);
      mine.get(r.game_id)[st] += v;
      a.all[st] += v;
      if (grp !== 'all' && a[grp]) a[grp][st] += v;
    }
  }
  const exactAvg = (games, pick) => {
    const list = [...games.values()].map(pick);
    return Object.fromEntries(stats.map((st) => [st, list.length && seen.has(st) ? exact6(list.reduce((s, x) => s + x[st], 0) / list.length) : null]));
  };
  const avg = (games, pick) => {
    const list = [...games.values()].map(pick);
    return Object.fromEntries(stats.map((st) => [st, list.length && seen.has(st) ? round1(list.reduce((s, x) => s + x[st], 0) / list.length) : null]));
  };
  const rec = (a) => a[0] + '-' + a[1] + (a[2] ? '-' + a[2] : '');
  const teams = [...T.values()].map((x) => {
    const last = x.results.slice(-10);
    let streak = null;
    if (x.results.length) {
      const k = x.results[x.results.length - 1];
      let n = 0;
      for (let i = x.results.length - 1; i >= 0 && x.results[i] === k; i--) n++;
      streak = k + n;
    }
    return {
      team: x.team, games: x.played, wins: x.wins, losses: x.losses, ties: x.ties,
      ...(sport === 'soccer' ? { league: [...x.leagues].sort((a, b) => b[1] - a[1])[0]?.[0] || null, points: x.wins * 3 + x.ties } : {}),
      win_pct: x.played ? Math.round(((x.wins + x.ties / 2) / x.played) * 1000) / 1000 : null,
      points_for: x.played ? round1(x.pf / x.played) : null, points_against: x.played ? round1(x.pa / x.played) : null,
      home: rec(x.home), away: rec(x.away),
      last10: rec([last.filter((c) => c === 'W').length, last.filter((c) => c === 'L').length, last.filter((c) => c === 'T').length]), streak,
      stat_games: x.forGames.size, against_games: x.againstGames.size,
      for: avg(x.forGames, (v) => v), against: avg(x.againstGames, (v) => v.all),
      against_by: Object.fromEntries(groups.map((g) => [g, avg(x.againstGames, (v) => v[g])])),
      [EXACT]: {
        win_pct: x.played ? exact6((x.wins + x.ties / 2) / x.played) : null,
        points_for: x.played ? exact6(x.pf / x.played) : null, points_against: x.played ? exact6(x.pa / x.played) : null,
        for: exactAvg(x.forGames, (v) => v), against: exactAvg(x.againstGames, (v) => v.all),
        against_by: Object.fromEntries(groups.map((g) => [g, exactAvg(x.againstGames, (v) => v[g])])),
      },
    };
  }).filter((x) => x.games || x.stat_games);
  return teams;
}

// Soccer leagues with a scheduled match starting within `hours` of now, read
// from the stored schedules: the props reads ask PropLine for these leagues
// only (one request each), and none when no match is near.
export async function leaguesAhead({ load, sport = 'soccer', nowMs = Date.now(), hours = 48 }) {
  if (sport !== 'soccer') return null;
  return [...await upcomingLeagues({ load, sport, nowMs, hours })].sort();
}
// The stored scheduled games starting within `hours` (the props scan's
// prediction-market read, 2026-12-10).
export async function scheduledGamesAhead({ load, sport, nowMs = Date.now(), hours = 48 }) {
  const out = [];
  await upcomingLeagues({ load, sport, nowMs, hours, each: (g) => { out.push(g); } });
  return out;
}
// How many stored games start within `hours` (the scheduled prop scan skips
// a league with none, so an off-season MLB or an empty soccer week spends no
// PropLine request).
export async function gamesAhead({ load, sport, nowMs = Date.now(), hours = 36 }) {
  let n = 0;
  await upcomingLeagues({ load, sport, nowMs, hours, each: () => { n++; } });
  return n;
}
async function upcomingLeagues({ load, sport, nowMs, hours, each = null }) {
  const status = await load('status', { sport }).catch(() => null);
  const seasons = storedSeasons(status, sport, nowMs).slice(-2);
  const out = new Set();
  for (const season of seasons) {
    const rec = await load('games', { sport, season }).catch(() => null);
    for (const g of rec?.games || []) {
      const t = Date.parse(g.start_utc);
      if (g.status !== 'scheduled' || !(t > nowMs - 3 * 3600000 && t < nowMs + hours * 3600000)) continue;
      if (each) each(g);
      if (g.league) out.add(g.league);
    }
  }
  return out;
}
