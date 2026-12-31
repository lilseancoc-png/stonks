// The Sports props board (2026-12-13): every current PrizePicks line on the
// slate for the site, one row per line with both sides, so the page can search,
// filter by stat and sort the way the books and pick'em apps lay out props.
// The rows come from the MCP board (slateBoard in lib/mcp/sports-more-tools.mjs,
// the same ranking code with every candidate kept), read on demand; nothing is
// saved here and no pick is chosen. Pure apart from its input.
import { SPORTS_STATS } from './schema.mjs';
import { teamFullName } from './props.mjs';

// The order the stat tabs appear in, following the usual pick'em / sportsbook
// layout: the single stats people bet most first, then the combos, then the
// rest. A stat not listed keeps the catalog order after these.
export const BOOK_STAT_ORDER = Object.freeze({
  nba: Object.freeze(['points', 'rebounds', 'assists', 'pra', 'pts_reb', 'pts_ast', 'reb_ast', 'threes', 'fantasy', 'blk_stl', 'blocks', 'steals', 'turnovers',
    'field_goals_made', 'field_goals_attempted', 'three_attempts', 'free_throws_made', 'free_throws_attempted', 'offensive_rebounds', 'defensive_rebounds', 'double_double', 'triple_double']),
  nfl: Object.freeze(['passing_yards', 'rushing_yards', 'receiving_yards', 'receptions', 'rush_rec_yards', 'pass_rush_yards', 'passing_tds', 'attempts', 'completions', 'carries',
    'interceptions', 'touchdowns', 'targets', 'rushing_tds', 'receiving_tds']),
  mlb: Object.freeze(['pitcher_strikeouts', 'hits_runs_rbis', 'total_bases', 'hits', 'hitter_fantasy', 'pitcher_fantasy', 'runs', 'rbis', 'batter_strikeouts', 'pitching_outs',
    'hits_allowed', 'earned_runs', 'walks', 'walks_allowed', 'singles', 'home_runs', 'stolen_bases']),
  soccer: Object.freeze(['shots', 'shots_on_target', 'goals', 'goals_assists', 'saves', 'fouls', 'fouls_drawn', 'goals_conceded']),
});

export function statOrder(sport) {
  const book = BOOK_STAT_ORDER[sport] || [];
  const catalog = (SPORTS_STATS[sport] || []).map((s) => s.id);
  return [...book.filter((id) => catalog.includes(id)), ...catalog.filter((id) => !book.includes(id))];
}

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const r4 = (x) => (num(x) ? Math.round(x * 10000) / 10000 : null);
// "7/10" -> [7, 10], with the games that landed on the line as a third number
// ("3/5" and 5 ties -> [3, 5, 5]); anything else -> null.
export function hitPair(s, ties = 0) {
  const m = typeof s === 'string' ? /^(\d+)\/(\d+)$/.exec(s) : null;
  if (!m) return null;
  const hits = Number(m[1]), games = Number(m[2]);
  const t = Number.isInteger(ties) && ties > 0 ? ties : 0;
  return games + t > 0 && hits <= games ? (t ? [hits, games, t] : [hits, games]) : null;
}
const side = (c) => ({
  mc: r4(c.model_chance),
  bc: r4(c.book_chance),
  bn: num(c.book_count) ? c.book_count : 0,
  h5: hitPair(c.hit_last5, c.ties_last5), h10: hitPair(c.hit_last10, c.ties_last10), h20: hitPair(c.hit_last20, c.ties_last20), h50: hitPair(c.hit_last50, c.ties_last50),
});
const MAX_ROWS = 6000;

// slateBoard's output -> the page's board. `B` may be null (read failed).
export function linesBoardView(B, { sport, now = Date.now(), hours = 36 } = {}) {
  const order = statOrder(sport);
  const base = { sport, generated_utc: new Date(now).toISOString(), stat_order: order };
  if (!B) return { ...base, state: 'unavailable', message: 'The props board could not be read.', games: [], stats: [], rows: [] };
  const linesState = B.sources?.lines || 'unavailable';
  const games = (B.games || []).map((g) => {
    const [away, home] = String(g.matchup || '').split('@');
    return { game_id: g.game_id, matchup: g.matchup, away_team: away || null, home_team: home || null, start_utc: g.start_utc, ...(g.league ? { league: g.league } : {}),
      state: g.state, message: g.message || null, lines: 0 };
  });
  const byGame = new Map(games.map((g) => [g.game_id, g]));
  const rows = new Map();
  for (const c of B.candidates || []) {
    if (!c || !c.player_id || !c.stat || !num(c.threshold) || (c.side !== 'over' && c.side !== 'under')) continue;
    const offer = c.offer_type || 'standard';
    const key = c.game_id + '|' + c.player_id + '|' + c.stat + '|' + c.threshold + '|' + offer;
    let r = rows.get(key);
    if (!r) {
      r = {
        id: key, g: c.game_id, start: c.start_utc, p: c.player_id, n: c.player_name, t: c.team, o: c.opponent, s: c.stat, l: c.threshold, k: offer,
        ...(c.league ? { lg: c.league } : {}),
        av: { 5: num(c.avg_last5) ? c.avg_last5 : null, 10: num(c.avg_last10) ? c.avg_last10 : null, 20: num(c.avg_last20) ? c.avg_last20 : null },
        ...(c.model_mean != null && num(c.model_mean) ? { mm: c.model_mean } : {}),
        ...(c.model_quality ? { mq: c.model_quality } : {}),
        ...(c.real_lines_trailing ? { trail: true } : {}),
        ...(c.swing ? { sw: c.swing } : {}),
        ...(c.availability ? { q: { state: c.availability.state, status: c.availability.status || null } } : {}),
      };
      rows.set(key, r);
    }
    r[c.side] = side(c);
    if (num(c.rank_score)) r.rank = Math.max(r.rank ?? -Infinity, c.rank_score);
  }
  const list = [...rows.values()].slice(0, MAX_ROWS);
  for (const r of list) { const g = byGame.get(r.g); if (g) g.lines++; }
  const present = new Set(list.map((r) => r.s));
  const stats = order.filter((id) => present.has(id));
  // Full names of the teams on the board, so a search for "Celtics" finds BOS.
  const team_names = {};
  for (const g of games) for (const code of [g.away_team, g.home_team]) { const name = code && teamFullName(sport, code); if (name) team_names[code] = name; }
  const state = linesState === 'ok' ? 'ok' : linesState === 'no_games' ? 'no_games' : 'unavailable';
  return {
    ...base, state,
    ...(state === 'unavailable' ? { message: 'PrizePicks lines could not be read just now.' } : state === 'no_games' ? { message: 'No games in the next ' + hours + ' hours.' } : {}),
    sources: B.sources || {},
    games, stats, rows: list, team_names,
    ...(rows.size > MAX_ROWS ? { truncated: rows.size } : {}),
    stars_missing: (B.stars_missing || []).slice(0, 20).map((x) => ({ game_id: x.game_id, name: x.name, team: x.team, why: x.why })),
  };
}
