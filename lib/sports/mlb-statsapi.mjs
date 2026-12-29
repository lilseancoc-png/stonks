// MLB adapter (2026-12-01): MLB's own free public Stats API
// (statsapi.mlb.com, no key). The schedule is one request per season; the
// game logs come in bulk, 100 players per request (`people?personIds=...
// &hydrate=stats(type=[gameLog])`), so a whole season is about 16 requests.
// Regular season and postseason only (game types R, F, D, L, W); spring
// training and exhibitions are left out.
//
// One row per player per game, holding his batting and his pitching line
// (a two-way player such as Shohei Ohtani has both). Hitters' stats run on
// plate appearances and pitchers' on batters faced (lib/sports/models.mjs),
// so a pitching row has no plate appearances and is never read as a hitter
// game. There are no did-not-play rows: the game logs list only games a
// player appeared in.
import { validateGame, validatePlayer, validatePlayerGame } from './schema.mjs';
import { mlbGameContext } from './game-context.mjs';
import { refreshStatcast, statcastResearch } from './mlb-statcast.mjs';
import { readMlbTeams, withRosterTeams } from './rosters.mjs';
import { localDate } from './time.mjs';

// Version 2 (2026-12-03): rows and players carry the batting side and
// throwing hand (`bats` L / R / S, `throws` L / R) for the platoon input.
export const MLB_ADAPTER_VERSION = 2;
const API = 'https://statsapi.mlb.com/api/v1/';
const GAME_TYPES = 'R,F,D,L,W';
const SEASON_TYPES = { R: 'REG', F: 'POST', D: 'POST', L: 'POST', W: 'POST' };
const LOG_FIELDS = 'people,id,fullName,primaryPosition,abbreviation,batSide,pitchHand,code,stats,group,displayName,splits,date,isHome,gameType,game,gamePk,team,id,opponent,stat,plateAppearances,atBats,hits,doubles,triples,homeRuns,runs,rbi,baseOnBalls,strikeOuts,stolenBases,totalBases,hitByPitch,battersFaced,outs,earnedRuns,gamesStarted,numberOfPitches,wins';
// Since 2026-12-01 the schedule also carries each game's probable starters,
// the posted batting orders and the ballpark weather (lib/sports/game-context.mjs),
// ids only (names come from the players record).
const SCHEDULE_FIELDS = 'dates,games,gamePk,gameType,gameDate,officialDate,status,detailedState,codedGameState,abstractGameState,startTimeTBD,teams,away,home,team,id,abbreviation,score,venue,name,doubleHeader,gameNumber,probablePitcher,lineups,homePlayers,awayPlayers,weather,condition,temp,wind,officials,official,fullName,officialType';
export const MLB_URLS = Object.freeze({
  schedule: (season) => `${API}schedule?sportId=1&season=${season}&gameType=${GAME_TYPES}&hydrate=team,probablePitcher,lineups,weather,officials&fields=${SCHEDULE_FIELDS}`,
  players: (season) => `${API}sports/1/players?season=${season}&fields=people,id,fullName,primaryPosition,abbreviation,currentTeam`,
  teams: (ids) => `${API}people?personIds=${ids.join(',')}&hydrate=currentTeam&fields=people,id,currentTeam,parentOrgId`,
  logs: (season, ids) => `${API}people?personIds=${ids.join(',')}&hydrate=stats(group=[hitting,pitching],type=[gameLog],season=${season},gameType=[${GAME_TYPES}])&fields=${LOG_FIELDS}`,
});
export const LOG_BATCH = 100;

// MLB's numeric team ids → the Sports team code (the team's own
// abbreviation, lower case). Fixed by id, so a renamed club keeps one code:
// the Athletics are `ath` in every season (OAK until 2025).
export const MLB_TEAM_IDS = Object.freeze({
  108: 'laa', 109: 'az', 110: 'bal', 111: 'bos', 112: 'chc', 113: 'cin', 114: 'cle', 115: 'col', 116: 'det', 117: 'hou',
  118: 'kc', 119: 'lad', 120: 'wsh', 121: 'nym', 133: 'ath', 134: 'pit', 135: 'sd', 136: 'sea', 137: 'sf', 138: 'stl',
  139: 'tb', 140: 'tex', 141: 'tor', 142: 'min', 143: 'phi', 144: 'atl', 145: 'cws', 146: 'mia', 147: 'nyy', 158: 'mil',
});
export const MLB_TEAMS = Object.freeze(Object.values(MLB_TEAM_IDS).sort());
export const MLB_TEAM_NAMES = Object.freeze({
  laa: 'Los Angeles Angels', az: 'Arizona Diamondbacks', bal: 'Baltimore Orioles', bos: 'Boston Red Sox', chc: 'Chicago Cubs',
  cin: 'Cincinnati Reds', cle: 'Cleveland Guardians', col: 'Colorado Rockies', det: 'Detroit Tigers', hou: 'Houston Astros',
  kc: 'Kansas City Royals', lad: 'Los Angeles Dodgers', wsh: 'Washington Nationals', nym: 'New York Mets', ath: 'Athletics',
  pit: 'Pittsburgh Pirates', sd: 'San Diego Padres', sea: 'Seattle Mariners', sf: 'San Francisco Giants', stl: 'St. Louis Cardinals',
  tb: 'Tampa Bay Rays', tex: 'Texas Rangers', tor: 'Toronto Blue Jays', min: 'Minnesota Twins', phi: 'Philadelphia Phillies',
  atl: 'Atlanta Braves', cws: 'Chicago White Sox', mia: 'Miami Marlins', nyy: 'New York Yankees', mil: 'Milwaukee Brewers',
});
const teamOf = (id) => MLB_TEAM_IDS[Number(id)] || null;
const int = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : null);

function statusOf(s) {
  const detailed = String(s?.detailedState || ''), coded = String(s?.codedGameState || ''), abstract = String(s?.abstractGameState || '');
  if (/postponed|suspended/i.test(detailed) || coded === 'D' || coded === 'T' || coded === 'U') return 'postponed';
  if (/cancel/i.test(detailed) || coded === 'C') return 'canceled';
  if (abstract === 'Final' || coded === 'F' || coded === 'O') return 'final';
  if (abstract === 'Live' || coded === 'I') return 'in_progress';
  return 'scheduled';
}

// schedule JSON → games. A postponed game that was played later under the
// same id keeps its final entry.
export function normalizeMlbGames(json, season) {
  const games = new Map(), rejected = [];
  for (const d of Array.isArray(json?.dates) ? json.dates : []) {
    for (const r of Array.isArray(d?.games) ? d.games : []) {
      const type = SEASON_TYPES[r.gameType];
      const home = teamOf(r.teams?.home?.team?.id), away = teamOf(r.teams?.away?.team?.id);
      if (!type || !home || !away) continue;
      const status = statusOf(r.status);
      const final = status === 'final';
      const g = {
        sport: 'mlb', game_id: String(r.gamePk), season, week: null, season_type: type,
        start_utc: Number.isFinite(Date.parse(r.gameDate)) ? new Date(Date.parse(r.gameDate)).toISOString() : null,
        time_tbd: r.status?.startTimeTBD === true,
        local_date: String(r.officialDate || '').slice(0, 10),
        home_team: home, away_team: away, status,
        home_score: final ? int(r.teams?.home?.score) : null,
        away_score: final ? int(r.teams?.away?.score) : null,
        neutral: false,
        venue: r.venue?.name ? String(r.venue.name).slice(0, 80) : null,
        ...(r.doubleHeader && r.doubleHeader !== 'N' ? { game_number: int(r.gameNumber) } : {}),
        provider_ids: { mlb: String(r.gamePk) },
        // Probable starters, batting orders, weather (when the API has them).
        ...mlbGameContext(r),
      };
      const v = validateGame(g);
      if (!v.ok || !/^\d{4}-\d{2}-\d{2}$/.test(g.local_date)) { rejected.push({ id: r.gamePk, errors: v.ok ? ['officialDate is missing'] : v.errors }); continue; }
      const prior = games.get(g.game_id);
      // Keep the played entry over a postponed one, else the later one.
      if (!prior || (g.status === 'final' && prior.status !== 'final') || (prior.status !== 'final' && g.start_utc > prior.start_utc)) games.set(g.game_id, g);
    }
  }
  const out = [...games.values()].sort((a, b) => a.start_utc.localeCompare(b.start_utc) || a.game_id.localeCompare(b.game_id));
  return { games: out, rejected };
}

const BAT = { plate_appearances: 'plateAppearances', at_bats: 'atBats', hits: 'hits', doubles: 'doubles', triples: 'triples', home_runs: 'homeRuns',
  runs: 'runs', rbis: 'rbi', walks: 'baseOnBalls', batter_strikeouts: 'strikeOuts', stolen_bases: 'stolenBases', total_bases: 'totalBases', hit_by_pitch: 'hitByPitch' };
const PIT = { batters_faced: 'battersFaced', pitching_outs: 'outs', earned_runs: 'earnedRuns', hits_allowed: 'hits', walks_allowed: 'baseOnBalls',
  pitcher_strikeouts: 'strikeOuts', home_runs_allowed: 'homeRuns', pitches_thrown: 'numberOfPitches' };
export const MLB_BATTING_STATS = Object.freeze(Object.keys(BAT));
export const MLB_PITCHING_STATS = Object.freeze([...Object.keys(PIT), 'pitcher_wins', 'quality_starts']);
const PITCHER_POSITIONS = new Set(['P', 'SP', 'RP']);
// MLB's hand codes: L / R, plus S (switch) for batting only.
const handCode = (v, batting) => { const c = String(v || '').toUpperCase(); return c === 'L' || c === 'R' || (batting && c === 'S') ? c : null; };

// people JSON (bulk game logs) → rows. `gamesById`: this season's games.
export function normalizeMlbPlayerGames(json, gamesById) {
  const rows = new Map(), people = new Map(), rejected = [];
  for (const p of Array.isArray(json?.people) ? json.people : []) {
    const pid = String(p.id || '');
    if (!/^\d+$/.test(pid)) continue;
    const position = String(p.primaryPosition?.abbreviation || '').slice(0, 8) || null;
    const bats = handCode(p.batSide?.code, true), throws = handCode(p.pitchHand?.code, false);
    for (const block of Array.isArray(p.stats) ? p.stats : []) {
      const group = String(block?.group?.displayName || '').toLowerCase();
      if (group !== 'hitting' && group !== 'pitching') continue;
      for (const sp of Array.isArray(block.splits) ? block.splits : []) {
        const game = gamesById.get(String(sp.game?.gamePk || ''));
        const team = teamOf(sp.team?.id), opponent = teamOf(sp.opponent?.id);
        if (!game || !team || !opponent) continue;
        const key = pid + '|' + game.game_id;
        let row = rows.get(key);
        if (!row) {
          row = { sport: 'mlb', player_id: pid, game_id: game.game_id, season: game.season, week: null, season_type: game.season_type,
            date: game.local_date, team, opponent, home: sp.isHome === true, played: true, minutes: null, position,
            ...(bats ? { bats } : {}), ...(throws ? { throws } : {}),
            stats: Object.fromEntries([...MLB_BATTING_STATS, ...MLB_PITCHING_STATS].map((k) => [k, null])) };
          rows.set(key, row);
        }
        const s = sp.stat || {};
        if (group === 'hitting') {
          for (const [k, src] of Object.entries(BAT)) row.stats[k] = int(s[src]) ?? 0;
        } else {
          for (const [k, src] of Object.entries(PIT)) row.stats[k] = int(s[src]) ?? 0;
          const started = int(s.gamesStarted) === 1;
          row.stats.pitcher_wins = int(s.wins) > 0 ? 1 : 0;
          row.stats.quality_starts = started && (row.stats.pitching_outs ?? 0) >= 18 && (row.stats.earned_runs ?? 99) <= 3 ? 1 : 0;
          if (started) row.starter = true;
        }
      }
    }
    if (p.fullName) people.set(pid, { pid, name: String(p.fullName).slice(0, 80), position, bats, throws });
  }
  const out = [];
  for (const row of rows.values()) {
    const v = validatePlayerGame(row);
    if (v.ok) out.push(row);
    else rejected.push({ id: row.player_id + '@' + row.game_id, errors: v.errors });
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.game_id.localeCompare(b.game_id) || a.player_id.localeCompare(b.player_id));
  // Newest team per player for the players record.
  const lastTeam = new Map();
  for (const r of out) lastTeam.set(r.player_id, { team: r.team, season: r.season });
  const players = [];
  for (const { pid, name, position, bats, throws } of people.values()) {
    if (!lastTeam.has(pid)) continue;
    const p = { sport: 'mlb', player_id: pid, name, position, team: lastTeam.get(pid).team, status: null, last_season: lastTeam.get(pid).season,
      pitcher: PITCHER_POSITIONS.has(position || '') || undefined, ...(bats ? { bats } : {}), ...(throws ? { throws } : {}), provider_ids: { mlb: pid } };
    if (validatePlayer(p).ok) players.push(p);
  }
  return { rows: out, rejected, people: players };
}

// Box-score runs against the final score: a hitter's runs summed per team
// must equal the team's runs.
export function runsCheck(games, rows) {
  const sums = new Map();
  for (const r of rows) if (typeof r.stats?.runs === 'number') sums.set(r.game_id + '|' + r.team, (sums.get(r.game_id + '|' + r.team) || 0) + r.stats.runs);
  const finals = games.filter((g) => g.status === 'final');
  const off = [];
  for (const g of finals) {
    const home = sums.get(g.game_id + '|' + g.home_team) || 0, away = sums.get(g.game_id + '|' + g.away_team) || 0;
    if (home !== g.home_score || away !== g.away_score) off.push({ game_id: g.game_id, date: g.local_date, box: [away, home], final: [g.away_score, g.home_score] });
  }
  return { games_checked: finals.length, mismatched: off.length, examples: off.slice(-5) };
}

export const MLB_SOURCE = Object.freeze({
  sport: 'mlb', source: 'MLB Stats API', version: MLB_ADAPTER_VERSION,
  // One older finished season for the stat model only, like the NBA.
  modelHistory: 1,
  // Two more finished seasons for history only (never the model), 2026-12-07.
  archiveHistory: 2,
  async games(fetchText, seasons, notes) {
    const out = new Map();
    for (const season of seasons) {
      const raw = await fetchText(MLB_URLS.schedule(season));
      if (raw == null) { out.set(season, []); continue; }
      const { games, rejected } = normalizeMlbGames(JSON.parse(raw), season);
      if (rejected.length) notes.push(`${season}: ${rejected.length} schedule rows failed validation and were skipped`);
      out.set(season, games);
    }
    return out;
  },
  async rows(fetchText, season, seasonGames) {
    if (!seasonGames.some((g) => g.status === 'final')) return null;
    const raw = await fetchText(MLB_URLS.players(season));
    if (raw == null) return null;
    const ids = (JSON.parse(raw).people || []).map((p) => p.id).filter((id) => Number.isInteger(id));
    if (!ids.length) return null;
    const gamesById = new Map(seasonGames.map((g) => [g.game_id, g]));
    const rows = [], people = [], rejected = [];
    for (let i = 0; i < ids.length; i += LOG_BATCH) {
      const text = await fetchText(MLB_URLS.logs(season, ids.slice(i, i + LOG_BATCH)));
      if (text == null) throw new Error('MLB game logs unavailable');
      const out = normalizeMlbPlayerGames(JSON.parse(text), gamesById);
      rows.push(...out.rows); people.push(...out.people); rejected.push(...out.rejected);
    }
    rows.sort((a, b) => a.date.localeCompare(b.date) || a.game_id.localeCompare(b.game_id) || a.player_id.localeCompare(b.player_id));
    const box = runsCheck(seasonGames, rows);
    // Coverage of the platoon and umpire inputs (sports-model-11), counts only.
    const finals = seasonGames.filter((g) => g.status === 'final');
    const hands = { rows_with_bats: rows.filter((r) => r.bats).length, starts_with_throws: rows.filter((r) => r.starter === true && r.throws).length,
      starts: rows.filter((r) => r.starter === true).length, final_games_with_plate_umpire: finals.filter((g) => g.plate_umpire?.id).length, final_games: finals.length };
    return { rows, people, rejected, integrity: { players_listed: ids.length, ...hands, box_games_checked: box.games_checked, box_runs_off: box.mismatched, ...(box.mismatched ? { box_examples: box.examples } : {}) } };
  },
  // Each player's club today comes from MLB itself (2026-12-29, rosters.mjs),
  // 100 players a request: a trade or a winter signing shows right away.
  async players(fetchText, rowsBySeason, current, { people, stored, now = null }) {
    const ids = new Set([...rowsBySeason.values()].flat().map((r) => r.player_id));
    const players = [...ids].map((id) => people.get(id) || stored.get(id)).filter(Boolean);
    players.sort((a, b) => a.name.localeCompare(b.name) || a.player_id.localeCompare(b.player_id));
    if (!Number.isFinite(now)) return { players };
    const R = await readMlbTeams(fetchText, players.map((p) => p.player_id), { url: MLB_URLS.teams, teamOf, batch: LOG_BATCH });
    const out = withRosterTeams(players, (p) => R.by.get(p.player_id), { stored, rowsBySeason, date: localDate(now, 'America/New_York') });
    return { players: out.players, integrity: { rosters: { source: 'MLB', players_read: R.by.size, of: players.length, ...out.counts } },
      warnings: R.complete ? [] : [`the current club of ${players.length - R.by.size} players could not be read; they keep the club last known`] };
  },
  // Statcast expected stats (lib/sports/mlb-statcast.mjs): the two seasons
  // before the current one (the model's rows read the season before theirs)
  // and the current one once it has finals; research inputs for the check.
  async records(fetchText, { gamesBySeason, rowsBySeason, current, now, read }) {
    const seasons = [current - 2, current - 1, ...(gamesBySeason.get(current)?.some((g) => g.status === 'final') ? [current] : [])];
    const { record, counts } = await refreshStatcast(fetchText, { stored: await read('statcast'), seasons, now });
    const rows = [...rowsBySeason.values()].flat();
    const research = statcastResearch(record, rows);
    return { writes: Object.keys(record.seasons).length ? [['statcast', record]] : [], integrity: { statcast: counts }, research };
  },
  async check(fetchText, { rowsBySeason, gamesBySeason, refreshed = null }) {
    const warnings = [];
    for (const [s, rows] of rowsBySeason) {
      if (refreshed && !refreshed.has(s)) continue;
      const box = runsCheck(gamesBySeason.get(s) || [], rows);
      // Runs scored on an error or a wild pitch still credit the runner, so
      // every run is in some hitter's line; a mismatch is a lost line.
      if (box.mismatched) warnings.push(`${s}: ${box.mismatched} games where hitters' runs do not add up to the final score`);
    }
    return { warnings };
  },
});
