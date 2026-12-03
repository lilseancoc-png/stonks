// Offline research for the NBA shot inputs (2026-12-03, run by hand, no
// network). Builds the NBA rows from hoopR files already downloaded into a
// folder (the same adapter the data job runs), then tests each candidate
// factor with buildModel's research hook on two holdouts (every season read,
// and games before --before), and for a candidate that passes both, the
// real PrizePicks lines (the committed mirror seed) with the factor folded
// in against without it.
//
//   node scripts/sports-nba-research.mjs --files DIR [--seasons 2021-2026] [--before 2026-03-01] [--out FILE]
//
// DIR holds nba_schedule_<season + 1>.csv and player_box_<season + 1>.csv
// (sportsdataverse-data releases espn_nba_schedules / espn_nba_player_boxscores).
//
// The model forecasts NBA stats per minute; these test whether the shots a
// player takes say more than his made shots already do (lib/sports/nba-shots.mjs).
// A cell is kept when it passes both holdouts and, with 100+ real lines,
// scores better there with the factor than without.
// Output: aggregates only (stat, factor, games, gain, standard error, pass).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { buildModel, GAME_FACTORS } from '../lib/sports/models.mjs';
import { NBA_SOURCE } from '../lib/sports/hoopr.mjs';
import { SHOT_FACTORS, shotZ } from '../lib/sports/nba-shots.mjs';
import { mirrorLinesFrom, mirrorSeedPath } from '../lib/sports/mirror-seed.mjs';

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };

export async function loadLocal(dir, seasons) {
  const local = (url) => {
    const m = /(nba_schedule|player_box)_(\d{4})\.csv$/.exec(url);
    const p = m && resolve(dir, m[1] + '_' + m[2] + '.csv');
    return Promise.resolve(p && existsSync(p) ? readFileSync(p, 'utf8') : null);
  };
  const notes = [];
  const bySeason = await NBA_SOURCE.games(local, seasons, notes);
  const rows = [], games = [];
  for (const season of seasons) {
    const g = bySeason.get(season) || [];
    const res = await NBA_SOURCE.rows(local, season, g);
    if (!res) continue;
    const finals = new Set(g.filter((x) => x.status === 'final').map((x) => x.game_id));
    rows.push(...res.rows.filter((r) => finals.has(r.game_id)));
    games.push(...g);
  }
  return { rows, games };
}

// Every candidate input for every row, from the player's earlier games only.
export function nbaShotInputs(rows) {
  const sorted = rows.filter((r) => r?.date && r.player_id).slice().sort((a, b) => a.date.localeCompare(b.date) || String(a.game_id).localeCompare(String(b.game_id)));
  const hist = new Map(), out = new Map();
  let i = 0;
  while (i < sorted.length) {
    const date = sorted[i].date, day = [];
    while (i < sorted.length && sorted[i].date === date) day.push(sorted[i++]);
    for (const r of day) {
      const h = (hist.get(r.player_id) || []).slice().reverse();
      const z = {};
      for (const name of Object.keys(SHOT_FACTORS)) { const v = shotZ(name, h); if (v) z[name] = v; }
      out.set(r.player_id + '|' + r.game_id, z);
    }
    for (const r of day) { if (!r.played) continue; const l = hist.get(r.player_id) || []; l.push(r); if (l.length > 160) l.shift(); hist.set(r.player_id, l); }
  }
  return out;
}

export function runCheck({ rows, games, inputs, names, lines = [], serve = [], drop = names }) {
  const model = buildModel({ sport: 'nba', rows, games, lines, includeJoint: false,
    research: { names, serve, drop, inputs: (row) => inputs.get(row.player_id + '|' + row.game_id) || null } });
  const table = [];
  for (const [stat, ev] of Object.entries(model.evaluation)) {
    for (const name of names) {
      if (!SHOT_FACTORS[name]?.stats.includes(stat)) continue;
      const f = ev.factors?.[name];
      if (!f) continue;
      table.push({ stat, factor: name, games: f.games, gain: f.gain?.brier ?? null, se: f.gain?.se ?? null, pass: Boolean(f.would_apply ?? f.applied), why: f.why });
    }
  }
  return { model, table };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = arg('files'), before = arg('before') || '2026-03-01';
  if (!dir) { console.error('usage: --files DIR [--seasons 2021-2026] [--before YYYY-MM-DD] [--out FILE]'); process.exit(2); }
  const [from, to] = (arg('seasons') || '2021-2026').split('-').map(Number);
  const seasons = Array.from({ length: to - from + 1 }, (_, k) => from + k);
  const { rows, games } = await loadLocal(dir, seasons);
  const inputs = nbaShotInputs(rows);
  const names = Object.keys(SHOT_FACTORS);
  let lines = [];
  try { lines = mirrorLinesFrom(JSON.parse(gunzipSync(readFileSync(mirrorSeedPath('nba'))).toString('utf8')), { sport: 'nba' }); } catch {}
  const all = runCheck({ rows, games, inputs, names, lines });
  const early = runCheck({ rows: rows.filter((r) => r.date < before), games: games.filter((g) => (g.local_date || '') < before), inputs, names });
  const key = (t) => t.stat + '|' + t.factor;
  const earlyBy = new Map(early.table.map((t) => [key(t), t]));
  const both = all.table.filter((t) => t.pass && earlyBy.get(key(t))?.pass);
  const real = [];
  for (const t of both) {
    const withIt = runCheck({ rows, games, inputs, names: [t.factor], lines, serve: [t.factor], drop: [] }).model.evaluation[t.stat]?.real_lines;
    const without = all.model.evaluation[t.stat]?.real_lines;
    real.push({ stat: t.stat, factor: t.factor, n: withIt?.n ?? 0, with: withIt?.brier?.model ?? null, without: without?.brier?.model ?? null,
      pass: (withIt?.n ?? 0) < 100 ? 'too_few_real_lines' : withIt.brier.model < without.brier.model });
  }
  const result = { sport: 'nba', generated_utc: new Date().toISOString(), served: GAME_FACTORS.nba, rows: rows.length, games: games.length, seasons, holdout_before: before,
    real_lines: lines.length, all: all.table, early: early.table, both: both.map(key), real,
    kept: real.filter((x) => x.pass === true || x.pass === 'too_few_real_lines').map((x) => x.stat + '|' + x.factor) };
  if (arg('out')) writeFileSync(arg('out'), JSON.stringify(result, null, 1) + '\n');
  console.log('rows', rows.length, 'games', games.length, 'real lines', lines.length);
  for (const t of all.table) { const e = earlyBy.get(key(t)); console.log([t.stat, t.factor, t.games, t.gain, t.se, t.pass ? 'PASS' : '-', e ? (e.pass ? 'PASS' : '-') : 'n/a'].join('\t')); }
  console.log('both holdouts:', JSON.stringify(result.both));
  console.log('real lines:', JSON.stringify(real));
}
