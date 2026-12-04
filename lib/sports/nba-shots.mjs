// NBA shot inputs (2026-12-03): the shots a player takes, stored on every
// NBA row since adapter 2 (field goals and threes attempted, free throws
// attempted), read from his own earlier games. Pure: rows in, numbers out.
//
// The stat model forecasts NBA stats per minute from made shots, so these
// ask whether the attempts say something the makes do not yet:
//   shot_trend         shots per minute (FGA + 0.44 x FTA) in his last 5
//                      games against the 35 before (a bigger or smaller role
//                      in the offense, before the points catch up)
//   three_att_trend    threes attempted per minute, last 5 against the 35 before
//   three_pct_regress  his three-point percentage over the last 40 games
//                      against his long-run rate shrunk toward the league's
//                      (a hot or cold stretch the per-minute rate still holds)
//   ts_regress         points per shot over the last 40 games against his
//                      long-run rate shrunk toward the league's
// Each is a candidate game factor: tested per stat on holdouts
// (scripts/sports-nba-research.mjs) and served only where it passes
// (GAME_FACTORS / FACTOR_STATS in models.mjs).
//
// `history` is newest first (the model's convention); rows without the shot
// columns are skipped.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (v) => Math.round(v * 1000) / 1000;
const LEAGUE_3PT = 0.36;   // league three-point percentage, about
const LEAGUE_PPS = 1.15;   // league points per shot (FGA + 0.44 x FTA), about
const shots = (s) => (num(s?.field_goals_attempted) != null && num(s?.free_throws_attempted) != null ? s.field_goals_attempted + 0.44 * s.free_throws_attempted : null);
// Played games that carry the columns a factor reads, newest first.
const played = (history, keys) => (Array.isArray(history) ? history : [])
  .filter((r) => r && r.played !== false && num(r.minutes) > 0 && keys.every((k) => num(r.stats?.[k]) != null));
const sum = (rows, f) => rows.reduce((a, r) => a + f(r), 0);

function trend(history, keys, value, minBase) {
  const rows = played(history, keys);
  if (rows.length < 15) return null;
  const a = rows.slice(0, 5), b = rows.slice(5, 40);
  const am = sum(a, (r) => r.minutes), bm = sum(b, (r) => r.minutes), bv = sum(b, value);
  if (am < 60 || bm < 200 || bv < minBase) return null;
  return [r3(clip((sum(a, value) / am) / (bv / bm) - 1, -0.5, 0.5))];
}
function regress(history, keys, made, tried, league, k, minRecent) {
  const rows = played(history, keys);
  const recent = rows.slice(0, 40), long = rows.slice(0, 160);
  const rt = sum(recent, tried);
  if (rt < minRecent) return null;
  const rRate = sum(recent, made) / rt;
  const talent = (sum(long, made) + league * k) / (sum(long, tried) + k);
  if (!(rRate > 0)) return null;
  return [r3(clip(talent / rRate - 1, -0.3, 0.3))];
}

export const SHOT_FACTORS = Object.freeze({
  shot_trend: { stats: ['points', 'pra', 'pts_reb', 'pts_ast'],
    z: (h) => trend(h, ['field_goals_attempted', 'free_throws_attempted'], (r) => shots(r.stats), 100) },
  three_att_trend: { stats: ['threes'],
    z: (h) => trend(h, ['three_attempts'], (r) => r.stats.three_attempts, 30) },
  three_pct_regress: { stats: ['threes'],
    z: (h) => regress(h, ['three_attempts', 'threes'], (r) => r.stats.threes, (r) => r.stats.three_attempts, LEAGUE_3PT, 250, 40) },
  ts_regress: { stats: ['points', 'pra', 'pts_reb', 'pts_ast'],
    z: (h) => regress(h, ['field_goals_attempted', 'free_throws_attempted', 'points'], (r) => r.stats.points, (r) => shots(r.stats), LEAGUE_PPS, 300, 150) },
});

export function shotZ(name, history) {
  const f = SHOT_FACTORS[name];
  return f ? f.z(history) : null;
}
