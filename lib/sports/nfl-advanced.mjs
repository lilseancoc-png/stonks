// NFL advanced inputs (2026-12-03): the weekly file's advanced columns kept
// since nflverse adapter 4 (lib/sports/nflverse.mjs `NFL_ADVANCED`), read
// from a player's own earlier games. Pure: rows in, numbers out.
//
// `advancedZ(name, history)` is a candidate game factor for the stat model:
// a number near 0 when the input says "nothing new" and positive when it
// points to more than the player's own history already shows. The stat model
// tests each one per stat on its holdouts (scripts/sports-nfl-research.mjs)
// and serves only the ones that pass (`ADVANCED_SERVED` in models.mjs).
// `advancedSummary(history)` is the read-out the player page and the MCP
// show (shares, aDOT, RACR, EPA per play, CPOE), whether or not a factor is
// served.
//
// `history` is newest first (the model's convention); rows without the
// advanced columns (seasons stored before adapter 4) are skipped.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
const has = (r, k) => r && r.played !== false && r.stats && num(r.stats[k]) != null;
const sum = (rows, k) => rows.reduce((a, r) => a + (num(r.stats?.[k]) || 0), 0);
// Average over the rows that carry the column (null when none do).
const avg = (rows, k) => { const c = rows.filter((r) => has(r, k)); return c.length ? sum(c, k) / c.length : null; };
// The player's games that carry the advanced columns, newest first.
// `k` is one column or a list (a row counts when it carries any of them).
const advRows = (history, k = 'target_share') => {
  const keys = Array.isArray(k) ? k : [k];
  return (Array.isArray(history) ? history : []).filter((r) => r.source !== 'snaps' && keys.some((x) => has(r, x)));
};
// Any advanced column a row of any position carries (a quarterback with no
// targets has no target share; a receiver no passing EPA).
const ANY_ADV = ['target_share', 'passing_epa', 'rushing_epa', 'receiving_epa', 'sacks_suffered'];

// The candidates. Each entry: the stats it is meant for (the research script
// reads only those cells) and how to compute it.
export const ADVANCED_FACTORS = Object.freeze({
  // Target share, air-yards share and WOPR in his last 3 games against the 7
  // before (a role growing or shrinking faster than the volume average shows).
  share_trend: { stats: ['receptions', 'receiving_yards', 'rush_rec_yards'], z: (h) => trend(h, 'target_share') },
  air_trend: { stats: ['receptions', 'receiving_yards', 'rush_rec_yards'], z: (h) => trend(h, 'air_yards_share') },
  wopr_trend: { stats: ['receptions', 'receiving_yards', 'rush_rec_yards'], z: (h) => trend(h, 'wopr') },
  // Average depth of target, last 4 games against the 12 before (in 10-yard units).
  adot_trend: { stats: ['receptions', 'receiving_yards', 'rush_rec_yards'], z: (h) => adotTrend(h) },
  // Air yards not turned into yards over the last 8 games (1 − RACR): a
  // receiver whose catches lagged his air yards.
  racr_gap: { stats: ['receiving_yards', 'rush_rec_yards'], z: (h) => racrGap(h) },
  // Efficiency per play over the last 8 games.
  rec_epa: { stats: ['receptions', 'receiving_yards', 'rush_rec_yards'], z: (h) => perPlay(h, 'receiving_epa', 'targets', 15, 1) },
  rush_epa: { stats: ['carries', 'rushing_yards', 'rush_rec_yards'], z: (h) => perPlay(h, 'rushing_epa', 'carries', 30, 0.6) },
  // Quarterbacks over the last 6 games: completion % over expected (/10),
  // EPA per dropback, and sack rate against the league's 6.5%.
  qb_cpoe: { stats: ['completions', 'passing_yards', 'attempts', 'pass_rush_yards'], z: (h) => cpoe(h) },
  qb_epa: { stats: ['passing_yards', 'completions', 'attempts', 'pass_rush_yards'], z: (h) => qbEpa(h) },
  sack_rate: { stats: ['attempts', 'completions', 'passing_yards', 'pass_rush_yards'], z: (h) => sackRate(h) },
});

function trend(history, k) {
  const rows = advRows(history, k);
  if (rows.length < 6) return null;
  const recent = avg(rows.slice(0, 3), k), base = avg(rows.slice(3, 10), k);
  if (!(base >= 0.03)) return null;
  return [r3(clip(recent / base - 1, -0.75, 1))];
}
function adotTrend(history) {
  const rows = advRows(history, 'receiving_air_yards');
  const a = rows.slice(0, 4), b = rows.slice(4, 16);
  const ta = sum(a, 'targets'), tb = sum(b, 'targets');
  if (ta < 8 || tb < 20) return null;
  return [r3(clip(sum(a, 'receiving_air_yards') / ta - sum(b, 'receiving_air_yards') / tb, -15, 15) / 10)];
}
function racrGap(history) {
  const rows = advRows(history, 'receiving_air_yards').slice(0, 8);
  const air = sum(rows, 'receiving_air_yards');
  if (sum(rows, 'targets') < 15 || air < 50) return null;
  return [r3(clip(1 - sum(rows, 'receiving_yards') / air, -1, 1))];
}
function perPlay(history, k, per, min, cap) {
  const rows = advRows(history, k).slice(0, 8);
  const n = sum(rows, per);
  if (n < min) return null;
  return [r3(clip(sum(rows, k) / n, -cap, cap))];
}
function cpoe(history) {
  const rows = advRows(history, 'passing_cpoe').slice(0, 6);
  const att = sum(rows, 'attempts');
  if (att < 80) return null;
  const w = rows.reduce((a, r) => a + (r.stats.passing_cpoe || 0) * (r.stats.attempts || 0), 0) / att;
  return [r3(clip(w / 10, -1, 1))];
}
function qbEpa(history) {
  const rows = advRows(history, 'passing_epa').slice(0, 6);
  const plays = sum(rows, 'attempts') + sum(rows, 'sacks_suffered');
  if (plays < 80) return null;
  return [r3(clip(sum(rows, 'passing_epa') / plays, -0.6, 0.6))];
}
function sackRate(history) {
  const rows = advRows(history, 'sacks_suffered').slice(0, 6);
  const sacks = sum(rows, 'sacks_suffered'), plays = sum(rows, 'attempts') + sacks;
  if (plays < 80) return null;
  return [r3(clip(sacks / plays - 0.065, -0.1, 0.1) * 10)];
}

export function advancedZ(name, history) {
  const f = ADVANCED_FACTORS[name];
  return f ? f.z(history) : null;
}

// What the player page and the MCP show: averages over his last `n` games
// with the advanced columns (default 4) and over the season so far.
export function advancedSummary(history, { n = 4, season = null } = {}) {
  const all = advRows(history, ANY_ADV);
  if (!all.length) return null;
  // Each figure reads only the games that carry its column, so a column the
  // feed left blank never shows as zero.
  const only = (rows, k) => rows.filter((r) => has(r, k));
  const ratio = (rows, k, den, plus = null) => {
    const c = only(rows, k), d = sum(c, den) + (plus ? sum(c, plus) : 0);
    return d > 0 ? r3(sum(c, k) / d) : null;
  };
  const block = (rows) => {
    if (!rows.length) return null;
    const fd = rows.filter((r) => has(r, 'receiving_first_downs') || has(r, 'rushing_first_downs') || has(r, 'passing_first_downs'));
    const cp = only(rows, 'passing_cpoe'), cpAtt = sum(cp, 'attempts');
    const air = only(rows, 'receiving_air_yards');
    const out = {
      games: rows.length,
      target_share: r3(avg(rows, 'target_share')),
      air_yards_share: r3(avg(rows, 'air_yards_share')),
      wopr: r3(avg(rows, 'wopr')),
      adot: ratio(rows, 'receiving_air_yards', 'targets'),
      racr: sum(air, 'receiving_air_yards') > 0 ? r3(sum(air, 'receiving_yards') / sum(air, 'receiving_air_yards')) : null,
      yac_per_catch: ratio(rows, 'receiving_yards_after_catch', 'receptions'),
      receiving_epa_per_target: ratio(rows, 'receiving_epa', 'targets'),
      rushing_epa_per_carry: ratio(rows, 'rushing_epa', 'carries'),
      first_downs_per_game: fd.length ? r3((sum(fd, 'receiving_first_downs') + sum(fd, 'rushing_first_downs') + sum(fd, 'passing_first_downs')) / fd.length) : null,
      cpoe: cpAtt > 0 ? r3(cp.reduce((a, r) => a + r.stats.passing_cpoe * (r.stats.attempts || 0), 0) / cpAtt) : null,
      passing_epa_per_dropback: ratio(rows, 'passing_epa', 'attempts', 'sacks_suffered'),
      passing_adot: ratio(rows, 'passing_air_yards', 'attempts'),
    };
    // No targets at all (a quarterback): the shares are zero by definition.
    if (!(sum(rows, 'targets') > 0)) { delete out.target_share; delete out.air_yards_share; delete out.wopr; }
    const sk = only(rows, 'sacks_suffered'), skPlays = sum(sk, 'attempts') + sum(sk, 'sacks_suffered');
    if (sum(sk, 'attempts') > 0) out.sack_rate = r3(sum(sk, 'sacks_suffered') / skPlays);
    for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
    return out;
  };
  const seasonRows = season == null ? all.filter((r) => r.season === all[0].season) : all.filter((r) => r.season === season);
  return { last: block(all.slice(0, n)), season: block(seasonRows), source: 'nflverse weekly stats (advanced columns)' };
}

// The depth-chart flag for an upcoming game from the players record (`depth`,
// the newest chart nflverse published, and the one before it): the newest
// chart dated before game day (as the model's check reads them), at most 10
// days old, else null (no adjustment).
//
// `sleeper` (2026-12-13 audit: nflverse's chart lagged a same-day change, so a
// backup handed the starter's carries was still forecast as a backup): the
// Sleeper record (`<sport>/sleeper.json`, read daily by the props scan). His
// Sleeper depth order (1 = starter at his slot) wins when that file was read
// on or before game day, within 10 days, and is newer than the nflverse chart
// the rule above would use. Only reads the record's existing `pid` match.
const sleeperByPid = new WeakMap();
function sleeperDepth(rec, playerId) {
  if (!rec || typeof rec !== 'object' || !rec.players || !playerId) return null;
  let index = sleeperByPid.get(rec);
  if (!index) { index = new Map(); for (const p of Object.values(rec.players)) if (p?.pid) index.set(p.pid, p); sleeperByPid.set(rec, index); }
  const p = index.get(playerId);
  return p && Number.isInteger(p.depth_order) && p.depth_order > 0 ? { starter: p.depth_order === 1, read_utc: rec.players_read_utc || null } : null;
}
export function liveDepthSource(player, gameDate, sleeper = null) {
  if (typeof gameDate !== 'string') return null;
  const d = player?.depth || {};
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
  const ageOf = (asOf) => (Date.parse(gameDate + 'T12:00:00Z') - Date.parse(asOf + 'T12:00:00Z')) / 86400000;
  let chart = null;
  for (const [starter, asOf] of [[d.starter, day(d.as_of)], [d.prior_starter, day(d.prior_as_of)]]) {
    if (typeof starter !== 'boolean' || !asOf) continue;
    const age = ageOf(asOf);
    if (age >= 1) { chart = age <= 10 ? { starter, as_of: asOf, source: 'nflverse' } : null; break; }
  }
  const sl = sleeperDepth(sleeper, player?.player_id);
  const slDay = sl?.read_utc ? String(sl.read_utc).slice(0, 10) : null;
  if (sl && day(slDay)) {
    const age = ageOf(slDay);
    if (age >= 0 && age <= 10 && (!chart || slDay > chart.as_of)) return { starter: sl.starter, as_of: slDay, source: 'sleeper' };
  }
  return chart;
}
export function liveDepthFlag(player, gameDate, sleeper = null) {
  const s = liveDepthSource(player, gameDate, sleeper);
  return s ? s.starter : null;
}
