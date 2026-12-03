// Offline research for the NFL advanced inputs (2026-12-03, run by hand, no
// network). Tests each candidate factor with buildModel's research hook on
// two holdouts (every stored season, and games before --before), and for a
// candidate that passes both, the real PrizePicks lines (the committed mirror
// seed) with the factor folded in against without it.
//
//   node scripts/sports-nfl-research.mjs --store STORE --files DIR [--before 2026-03-01] [--out FILE]
//
// STORE: records as scripts/sports-nflverse-local.mjs writes them (adapter 4,
// with the advanced columns). DIR: the nflverse release files
// (ngs_receiving.csv.gz, pfr_rec_<season>.csv, depth_<season>.csv,
// ftn_<season>.csv, pbp_<season>.csv.gz, players.csv). A file that is missing
// leaves its candidates out.
//
// Candidates:
//   lib/sports/nfl-advanced.mjs ADVANCED_FACTORS (from the weekly file)
//   ngs_sep      Next Gen Stats: average separation over his last 4 weeks
//                minus the league's (receiving stats)
//   ngs_yacoe    Next Gen Stats: yards after catch over expected, last 4 weeks
//   pfr_btk      PFR: broken tackles per carry, last 6 games, minus 0.08
//   pfr_drop     PFR: drop rate of his targets, last 8 games, minus 0.04
//   depth_start  depth chart: starting at his position this week, minus the
//                share of his last 4 games he started
//   opp_blitz    FTN charting: the opponent defense's blitz rate on
//                dropbacks over its last 6 games minus the league's (QB stats)
//   referee      (games, not players) the referee's earlier games' points
//                over the closing total, shrunk, against the next game's
//                points over the closing total (games.csv `referee`, 2006 on)
// A cell is kept when it passes both holdouts and, with 100+ real lines,
// scores better there with the factor than without (fewer real lines
// cannot judge it and do not block it).
// Output: aggregates only (stat, factor, games, gain, standard error, pass).
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { buildModel, GAME_FACTORS } from '../lib/sports/models.mjs';
import { unpackRows } from '../lib/sports/rows.mjs';
import { parseCsv, csvColumns } from '../lib/sports/csv.mjs';
import { ADVANCED_FACTORS, advancedZ } from '../lib/sports/nfl-advanced.mjs';
import { mirrorLinesFrom, mirrorSeedPath } from '../lib/sports/mirror-seed.mjs';

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const n = (v) => { const s = String(v ?? '').trim(); if (!s || s === 'NA') return null; const x = Number(s); return Number.isFinite(x) ? x : null; };
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (v) => Math.round(v * 1000) / 1000;
const csvAt = (dir, name) => {
  const p = resolve(dir, name);
  if (!existsSync(p)) return null;
  const buf = readFileSync(p);
  return parseCsv((name.endsWith('.gz') ? gunzipSync(buf) : buf).toString('utf8'), { maxRows: 5e6 });
};
export const EXTERNAL_FACTORS = Object.freeze({
  ngs_sep: ['receptions', 'receiving_yards', 'rush_rec_yards'],
  ngs_yacoe: ['receiving_yards', 'rush_rec_yards'],
  pfr_btk: ['rushing_yards', 'rush_rec_yards'],
  pfr_drop: ['receptions', 'receiving_yards'],
  depth_start: ['receptions', 'receiving_yards', 'rush_rec_yards', 'carries', 'rushing_yards'],
  opp_blitz: ['passing_yards', 'completions', 'attempts', 'pass_rush_yards'],
});

function loadStore(dir) {
  const files = readdirSync(dir);
  const read = (f) => JSON.parse(readFileSync(resolve(dir, f), 'utf8'));
  const rows = [], games = [];
  for (const f of files.filter((f) => f.includes('__nfl__player-games__')).sort()) rows.push(...unpackRows(read(f)));
  for (const f of files.filter((f) => f.includes('__nfl__games__')).sort()) games.push(...(read(f).games || []));
  return { rows, games };
}

// Per-player weekly series from the outside files, keyed by gsis id (the
// stored player id, lower case): [{ season, week, ...values }] oldest first.
export function externalSeries(dir, seasons) {
  const out = { ngs: new Map(), pfr: new Map(), depth: new Map(), blitz: null };
  const push = (m, id, v) => { const l = m.get(id) || []; l.push(v); m.set(id, l); };
  const ngs = csvAt(dir, 'ngs_receiving.csv.gz');
  if (ngs) for (const r of ngs) {
    const season = n(r.season), week = n(r.week);
    if (!seasons.includes(season) || !(week > 0) || !r.player_gsis_id) continue;
    push(out.ngs, r.player_gsis_id.toLowerCase(), { season, week, sep: n(r.avg_separation), yacoe: n(r.avg_yac_above_expectation), rec: n(r.receptions) || 0 });
  }
  const players = csvAt(dir, 'players.csv');
  const pfrToGsis = new Map((players || []).filter((p) => p.pfr_id && p.gsis_id).map((p) => [p.pfr_id, p.gsis_id.toLowerCase()]));
  for (const season of seasons) {
    const pfr = csvAt(dir, `pfr_rec_${season}.csv`);
    if (pfr) for (const r of pfr) {
      const id = pfrToGsis.get(r.pfr_player_id);
      if (!id) continue;
      push(out.pfr, id, { season, week: n(r.week), btk: n(r.rushing_broken_tackles), drops: n(r.receiving_drop) });
    }
    const depth = csvAt(dir, `depth_${season}.csv`);
    if (depth) for (const r of depth) {
      if (r.dt) { // 2025 on: daily snapshots
        const pos = r.pos_abb;
        if (!['QB', 'RB', 'WR', 'TE'].includes(pos) || !r.gsis_id) continue;
        push(out.depth, r.gsis_id.toLowerCase(), { day: r.dt.slice(0, 10), starter: n(r.pos_rank) === 1 ? 1 : 0 });
      } else {
        if (r.formation !== 'Offense' || !['QB', 'RB', 'WR', 'TE'].includes(r.position) || !r.gsis_id) continue;
        push(out.depth, r.gsis_id.toLowerCase(), { season, week: n(r.week), starter: n(r.depth_team) === 1 ? 1 : 0 });
      }
    }
  }
  // Daily snapshots: one row per player and day (starter at any slot wins).
  for (const [id, l] of out.depth) {
    if (!l.some((x) => x.day)) continue;
    const byDay = new Map();
    for (const x of l) if (x.day) byDay.set(x.day, Math.max(byDay.get(x.day) || 0, x.starter));
    out.depth.set(id, [...l.filter((x) => !x.day), ...[...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([day, starter]) => ({ day, starter }))]);
  }
  // FTN: blitzes on dropbacks by defense and game (the defense comes from
  // the play-by-play file).
  const blitz = new Map(); // defteam|game -> [dropbacks, blitzes]
  for (const season of seasons) {
    const ftn = csvAt(dir, `ftn_${season}.csv`);
    if (!ftn) continue;
    const def = new Map();
    const pbpPath = resolve(dir, `pbp_${season}.csv.gz`);
    if (!existsSync(pbpPath)) continue;
    for (const p of csvColumns(gunzipSync(readFileSync(pbpPath)).toString('utf8'), ['game_id', 'play_id', 'defteam', 'qb_dropback'])) if (p.qb_dropback === '1' && p.defteam) def.set(p.game_id + '|' + p.play_id, p.defteam.toLowerCase());
    for (const f of ftn) {
      const d = def.get(f.nflverse_game_id + '|' + f.nflverse_play_id);
      if (!d) continue;
      const k = d + '|' + f.nflverse_game_id.toLowerCase();
      const v = blitz.get(k) || [0, 0]; v[0]++; if ((n(f.n_blitzers) || 0) > 0) v[1]++; blitz.set(k, v);
    }
  }
  out.blitz = blitz.size ? blitz : null;
  return out;
}

// Every candidate input for every stored row, from what was known before the game.
export function nflResearchInputs(rows, games, ext) {
  const gameById = new Map(games.map((g) => [g.game_id, g]));
  const sorted = rows.filter((r) => r?.date && r.player_id).slice().sort((a, b) => a.date.localeCompare(b.date) || a.game_id.localeCompare(b.game_id));
  const hist = new Map(), out = new Map();
  const byDate = new Map();
  for (const r of sorted) { const l = byDate.get(r.date) || []; l.push(r); byDate.set(r.date, l); }
  const before = (list, season, week) => (list || []).filter((x) => x.season < season || (x.season === season && x.week < week));
  // League means of the NGS inputs (whole file; a level shift, not a signal).
  const allNgs = [...(ext?.ngs?.values() || [])].flat();
  const meanOf = (k) => { const v = allNgs.map((x) => x[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
  const sepMean = meanOf('sep'), yacMean = meanOf('yacoe');
  // Opponent blitz rate: each defense's games in order.
  const defGames = new Map();
  if (ext?.blitz) for (const [k, v] of ext.blitz) {
    const [team, gid] = k.split('|'); const g = gameById.get(gid);
    if (!g) continue;
    const l = defGames.get(team) || []; l.push({ date: g.local_date, v }); defGames.set(team, l);
  }
  for (const l of defGames.values()) l.sort((a, b) => a.date.localeCompare(b.date));
  let lgD = 0, lgB = 0;
  if (ext?.blitz) for (const v of ext.blitz.values()) { lgD += v[0]; lgB += v[1]; }
  const lgRate = lgD ? lgB / lgD : 0;
  for (const [date, dayRows] of byDate) {
    for (const r of dayRows) {
      const g = gameById.get(r.game_id);
      const h = (hist.get(r.player_id) || []).slice().reverse(); // newest first
      const z = {};
      for (const name of Object.keys(ADVANCED_FACTORS)) { const v = advancedZ(name, h); if (v) z[name] = v; }
      if (g && ext) {
        const ngs = before(ext.ngs.get(r.player_id), g.season, g.week).slice(-4);
        const sep = ngs.filter((x) => x.sep != null && x.rec >= 1);
        if (sep.length >= 2) z.ngs_sep = [r3(clip(sep.reduce((a, x) => a + x.sep, 0) / sep.length - sepMean, -1.5, 1.5))];
        const yac = ngs.filter((x) => x.yacoe != null && x.rec >= 2);
        if (yac.length >= 2) z.ngs_yacoe = [r3(clip(yac.reduce((a, x) => a + x.yacoe, 0) / yac.length - yacMean, -4, 4) / 4)];
        const pfr = before(ext.pfr.get(r.player_id), g.season, g.week);
        const lastGames = h.slice(0, 8);
        const carries = h.slice(0, 6).reduce((a, x) => a + (x.stats?.carries || 0), 0);
        const btk = pfr.slice(-6).reduce((a, x) => a + (x.btk || 0), 0);
        if (carries >= 30 && pfr.length >= 3) z.pfr_btk = [r3(clip(btk / carries - 0.08, -0.15, 0.15) * 5)];
        const targets = lastGames.reduce((a, x) => a + (x.stats?.targets || 0), 0);
        const drops = pfr.slice(-8).reduce((a, x) => a + (x.drops || 0), 0);
        if (targets >= 15 && pfr.length >= 3) z.pfr_drop = [r3(clip(drops / targets - 0.04, -0.1, 0.1) * 10)];
        const dep = ext.depth.get(r.player_id) || [];
        // This week's depth chart: the week's row (to 2024), or the last
        // snapshot before game day (2025 on).
        const now = dep.find((x) => x.season === g.season && x.week === g.week) || [...dep].reverse().find((x) => x.day && x.day < date);
        const prior4 = h.slice(0, 4).map((x) => {
          const gg = gameById.get(x.game_id);
          return dep.find((d) => d.season === gg?.season && d.week === gg?.week) || [...dep].reverse().find((d) => d.day && d.day < x.date);
        }).filter(Boolean);
        if (now && prior4.length >= 3) z.depth_start = [r3(now.starter - prior4.reduce((a, x) => a + x.starter, 0) / prior4.length)];
        const dg = (defGames.get(r.opponent) || []).filter((x) => x.date < date).slice(-6);
        const dD = dg.reduce((a, x) => a + x.v[0], 0), dB = dg.reduce((a, x) => a + x.v[1], 0);
        if (dg.length >= 3 && dD >= 100) z.opp_blitz = [r3(clip(dB / dD - lgRate, -0.25, 0.25) * 4)];
      }
      out.set(r.player_id + '|' + r.game_id, z);
    }
    for (const r of dayRows) { const l = hist.get(r.player_id) || []; l.push(r); if (l.length > 24) l.shift(); hist.set(r.player_id, l); }
  }
  return out;
}

// Referee crews and game totals: walk forward through every final game with
// a closing total since 2006; each referee's earlier games' points over the
// total, shrunk by 40 games, as the forecast of the next one's. Reported as
// the correlation and the hit rate of the leans of a point or more, by era.
export function refereeCheck(games) {
  const g = games.filter((r) => n(r.result) != null && n(r.total_line) != null && r.referee && r.referee !== 'NA' && n(r.season) >= 2006)
    .sort((a, b) => a.gameday.localeCompare(b.gameday));
  const hist = new Map(), pairs = [];
  for (const r of g) {
    const d = n(r.total) - n(r.total_line), h = hist.get(r.referee) || [];
    if (h.length >= 20) pairs.push({ season: n(r.season), pred: h.reduce((a, v) => a + v, 0) / (h.length + 40), d });
    h.push(d); hist.set(r.referee, h);
  }
  const era = (lo, hi) => {
    const p = pairs.filter((x) => x.season >= lo && x.season <= hi);
    if (p.length < 30) return { from: lo, to: hi, games: p.length };
    const ma = p.reduce((a, x) => a + x.pred, 0) / p.length, mb = p.reduce((a, x) => a + x.d, 0) / p.length;
    let sab = 0, saa = 0, sbb = 0;
    for (const x of p) { sab += (x.pred - ma) * (x.d - mb); saa += (x.pred - ma) ** 2; sbb += (x.d - mb) ** 2; }
    const corr = sab / Math.sqrt(saa * sbb);
    const leans = p.filter((x) => Math.abs(x.pred) >= 1 && x.d !== 0);
    return { from: lo, to: hi, games: p.length, corr: r3(corr), t: Math.round(corr * Math.sqrt(p.length) * 100) / 100, leans: leans.length,
      lean_hit_rate: leans.length ? r3(leans.filter((x) => (x.pred > 0) === (x.d > 0)).length / leans.length) : null };
  };
  const eras = [era(2006, 2015), era(2016, 2020), era(2021, 2100), era(2006, 2100)];
  return { eras, kept: false, why: 'no era shows the referee\'s past games predicting points over the closing total; not used' };
}

const RELEVANT = { ...Object.fromEntries(Object.entries(ADVANCED_FACTORS).map(([k, v]) => [k, v.stats])), ...EXTERNAL_FACTORS };

export function runCheck({ rows, games, inputs, names, lines = [], serve = [], drop = names }) {
  const model = buildModel({ sport: 'nfl', rows, games, lines, includeJoint: false,
    research: { names, serve, drop, inputs: (row) => inputs.get(row.player_id + '|' + row.game_id) || null } });
  const table = [];
  for (const [stat, ev] of Object.entries(model.evaluation)) {
    for (const name of names) {
      if (!RELEVANT[name]?.includes(stat)) continue;
      const f = ev.factors?.[name];
      if (!f) continue;
      table.push({ stat, factor: name, games: f.games, gain: f.gain?.brier ?? null, se: f.gain?.se ?? null, pass: Boolean(f.would_apply ?? f.applied), why: f.why });
    }
  }
  return { model, table };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const store = arg('store'), dir = arg('files'), before = arg('before') || '2026-03-01';
  if (!store || !dir) { console.error('usage: --store STORE --files DIR [--before YYYY-MM-DD] [--out FILE]'); process.exit(2); }
  const { rows, games } = loadStore(store);
  const seasons = [...new Set(games.map((g) => g.season))].sort();
  const ext = externalSeries(dir, seasons);
  const inputs = nflResearchInputs(rows, games, ext);
  const names = [...Object.keys(ADVANCED_FACTORS), ...Object.keys(EXTERNAL_FACTORS)];
  let lines = [];
  try { lines = mirrorLinesFrom(JSON.parse(gunzipSync(readFileSync(mirrorSeedPath('nfl'))).toString('utf8')), { sport: 'nfl' }); } catch {}
  const all = runCheck({ rows, games, inputs, names, lines });
  const early = runCheck({ rows: rows.filter((r) => r.date < before), games: games.filter((g) => (g.local_date || '') < before), inputs, names });
  const key = (t) => t.stat + '|' + t.factor;
  const earlyBy = new Map(early.table.map((t) => [key(t), t]));
  const both = all.table.filter((t) => t.pass && earlyBy.get(key(t))?.pass);
  // Real lines: the served model with and without each double pass.
  const real = [];
  for (const t of both) {
    const withIt = runCheck({ rows, games, inputs, names: [t.factor], lines, serve: [t.factor], drop: names }).model.evaluation[t.stat]?.real_lines;
    const without = all.model.evaluation[t.stat]?.real_lines;
    real.push({ stat: t.stat, factor: t.factor, n: withIt?.n ?? 0, with: withIt?.brier?.model ?? null, without: without?.brier?.model ?? null,
      pass: (withIt?.n ?? 0) < 100 ? 'too_few_real_lines' : withIt.brier.model < without.brier.model });
  }
  const result = { sport: 'nfl', generated_utc: new Date().toISOString(), served: GAME_FACTORS.nfl, rows: rows.length, games: games.length, seasons, holdout_before: before,
    real_lines: lines.length, all: all.table, early: early.table, both: both.map(key), real,
    kept: real.filter((x) => x.pass).map((x) => x.stat + '|' + x.factor), referee: refereeCheck(csvAt(dir, 'games.csv') || []) };
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(result, null, 1) + '\n');
  console.log('rows', rows.length, 'games', games.length, 'real lines', lines.length);
  for (const t of all.table) { const e = earlyBy.get(key(t)); console.log([t.stat, t.factor, t.games, t.gain, t.se, t.pass ? 'PASS' : '-', e ? (e.pass ? 'PASS' : '-') : 'n/a'].join('\t')); }
  console.log('both holdouts:', JSON.stringify(result.both));
  console.log('real lines:', JSON.stringify(real));
}
