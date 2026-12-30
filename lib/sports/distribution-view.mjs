// Probability ranges read (2026-12-11): one player stat or one game, built from
// stored records only (the player's log and forecast, the line history the
// hourly scan writes, the Kalshi / Polymarket ladders, the team model). No
// PropLine request, no AI. Used by the route op `distribution`, the player
// page's Range tab and the MCP's sports_distribution.
import { loadLineHistory } from './line-history.mjs';
import { gridFromSeries, bookSeenOf } from './book-grid-view.mjs';
import { laddersFor, venuePropsOn } from './venue-props.mjs';
import { MODEL_SPECS } from './models.mjs';
import { localDate } from './time.mjs';
import { playerDistribution, rangeSummary, gameRanges, moneylineMoves, distributionsOn, DISTRIBUTION_VERSION } from './distribution.mjs';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// The line history files a game under its start's ET date (line-history.mjs).
const historyDate = (g) => (g?.start_utc && Number.isFinite(Date.parse(g.start_utc)) ? localDate(Date.parse(g.start_utc), 'America/New_York') : g?.local_date || null);

// His played values for one stat, newest first, from the player view's log
// (`games`, newest first, current and older stored seasons), this season's
// apart, and (NBA) per 36 minutes.
export function statValues(view, stat) {
  const rows = (view?.games || []).filter((g) => g.played && isNum(g.stats?.[stat]));
  const season = isNum(view?.next_game?.season) ? view.next_game.season : rows.reduce((m, g) => (isNum(g.season) && g.season > m ? g.season : m), -Infinity);
  return {
    values: rows.map((g) => g.stats[stat]),
    // The NBA Cup final counts in no season number, as on the player page.
    seasonValues: rows.filter((g) => g.season === season && !(view?.sport === 'nba' && g.season_type === 'CUP')).map((g) => g.stats[stat]),
    season: Number.isFinite(season) ? season : null,
    perMinute: rows.filter((g) => isNum(g.minutes) && g.minutes >= 10).map((g) => Math.round((g.stats[stat] / g.minutes) * 36 * 10) / 10),
  };
}

// The stored line-history series for his next game (null when none yet).
async function nextGameSeries({ store, sport, view, stat }) {
  const g = view?.next_game, pid = view?.player?.player_id;
  const date = historyDate(g);
  if (!g?.game_id || !date || !pid) return { file: null, s: null };
  const file = await loadLineHistory(store, sport, date).catch(() => null);
  return { file, s: file?.series?.[g.game_id + '|' + pid + '|' + stat] || null };
}

// One player stat, all three views. `view`: leagueView('player') output (with
// the injury-aware forecast); `load`: a recordLoader.
export async function playerDistributionView({ store, load, sport, view, stat, now = Date.now(), env = process.env }) {
  if (!distributionsOn(env)) return { version: DISTRIBUTION_VERSION, sport, state: 'off', message: 'Probability ranges are switched off (SPORTS_DISTRIBUTIONS).' };
  const modeled = view?.stats || [];
  const shown = Object.keys(view?.summaries || {});
  if (!shown.includes(stat) && !modeled.includes(stat)) return { version: DISTRIBUTION_VERSION, sport, state: 'unknown_stat', stats: modeled };
  const [model, venue, status] = await Promise.all([load('model', { sport }).catch(() => null), venuePropsOn(env) ? load('venue-props', { sport }).catch(() => null) : null, load('status', { sport }).catch(() => null)]);
  // A fitted market width only for a stat whose graded record shows it beating the league width.
  const trustWidth = (status?.integrity?.distributions?.width_trusted || []).includes(stat);
  const { values, seasonValues, season, perMinute } = statValues(view, stat);
  const { s, file: lineFile } = await nextGameSeries({ store, sport, view, stat });
  const grid = s ? gridFromSeries({ s, sport, stat, model, seen: bookSeenOf(lineFile) }) : null;
  const g = view.next_game;
  const ladders = venue && g?.game_id ? laddersFor(venue, { gameId: g.game_id, name: view.player?.name, stat }) : [];
  const forecast = view.forecast?.forecasts?.[stat] || null;
  const out = playerDistribution({ sport, stat, values, seasonValues, perMinute: sport === 'nba' ? perMinute : null, forecast, model: MODEL_SPECS[sport]?.[stat] ? model : null, grid, ladders, trustWidth, playerId: view.player?.player_id ?? null });
  const upcoming = g && Date.parse(g.start_utc) > now;
  return {
    ...out, state: 'ok',
    player: { player_id: view.player?.player_id, name: view.player?.name, team: view.player?.team || null, position: view.player?.position || null },
    season,
    next_game: g ? { game_id: g.game_id, start_utc: g.start_utc, local_date: g.local_date || null, home_team: g.home_team, away_team: g.away_team, upcoming: Boolean(upcoming) } : null,
    lines_stored: Boolean(s), ladders: ladders.length,
    stats: modeled,
    notes: [
      'Past games are his stored games in every season kept (newest first); the season window is this season only. An sd and skew need 10+ games.',
      'Our model: the forecast’s whole curve; each range says how often it held on the model’s held-out games.',
      'The market: centered on the books’ consensus landing spot, with the league’s usual width at that number. A Kalshi or Polymarket ladder or a fit across books posting different lines (candidate_width) is graded against it and replaces it for a stat only after scoring better on 300+ graded rows.',
      'Display only: nothing here changes a pick or a chance used by a pick.',
    ],
  };
}

// Every modeled stat's short read (player page tiles, sports_get_player).
export function playerRangeSummaries({ sport, view, model }) {
  const out = {};
  for (const stat of view?.stats || []) {
    const { values } = statValues(view, stat);
    if (!values.length) continue;
    out[stat] = rangeSummary({ sport, stat, values, forecast: view.forecast?.forecasts?.[stat] || null, model });
  }
  return out;
}

// One game: the team model's margin / total / team-score bands (from the
// game view's team bets) and the moneyline's moves through the day.
export async function gameDistributionView({ store, sport, view, env = process.env }) {
  if (!distributionsOn(env)) return { version: DISTRIBUTION_VERSION, sport, state: 'off', message: 'Probability ranges are switched off (SPORTS_DISTRIBUTIONS).' };
  const g = view?.game;
  if (!g) return { version: DISTRIBUTION_VERSION, sport, state: 'not_found' };
  const fc = view.team_bets?.forecast || null;
  const date = historyDate(g);
  const file = date ? await loadLineHistory(store, sport, date).catch(() => null) : null;
  const moves = file ? moneylineMoves(file.games?.[g.game_id], file.game_books?.[g.game_id]) : null;
  return {
    version: DISTRIBUTION_VERSION, sport, state: 'ok',
    game: { game_id: g.game_id, start_utc: g.start_utc, line_date: date, home_team: g.home_team, away_team: g.away_team, status: g.status },
    expected: fc?.expected || null,
    ranges: view.team_bets?.ranges || (fc ? gameRanges(fc, sport) : null),
    moneyline: moves,
    final: view.team_bets?.final || null,
    notes: ['Bands come from the team model; moneyline moves from the hourly scan’s line history (the books’ median no-vig chance at each change, and each book’s newest price).'],
  };
}
