// Builds a local copy of the stored NFL Sports records from nflverse files
// already downloaded into a folder (no network), so the offline research
// scripts (sports-factor-research.mjs, sports-nfl-research.mjs) can run
// without the private store. Uses the same adapter code the data job runs.
//
//   node scripts/sports-nflverse-local.mjs --files DIR --out STORE [--seasons 2022-2026]
//
// DIR holds games.csv, players.csv and week_ / snaps_ / depth_<season>.csv
// (the nflverse release files: schedules/games.csv, players/players.csv,
// stats_player/stats_player_week_<season>.csv, snap_counts/snap_counts_<season>.csv,
// depth_charts/depth_charts_<season>.csv).
// STORE gets one file per record key, "/" written as "__".
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NFL_SOURCE } from '../lib/sports/nflverse.mjs';
import { packRows } from '../lib/sports/rows.mjs';
import { sportsKey } from '../lib/sports/store.mjs';

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : null; };
const dir = arg('files'), out = arg('out');
if (!dir || !out) { console.error('usage: --files DIR --out STORE [--seasons 2022-2026]'); process.exit(2); }
const [from, to] = (arg('seasons') || '2022-2026').split('-').map(Number);
const seasons = Array.from({ length: to - from + 1 }, (_, i) => from + i);
const local = (url) => {
  const name = url.endsWith('games.csv') ? 'games.csv' : url.endsWith('players.csv') ? 'players.csv'
    : url.includes('stats_player_week_') ? 'week_' + url.match(/(\d{4})\.csv$/)[1] + '.csv'
      : url.includes('snap_counts_') ? 'snaps_' + url.match(/(\d{4})\.csv$/)[1] + '.csv'
        : url.includes('depth_charts_') ? 'depth_' + url.match(/(\d{4})\.csv$/)[1] + '.csv' : null;
  const p = name && resolve(dir, name);
  return Promise.resolve(p && existsSync(p) ? readFileSync(p, 'utf8') : null);
};
const notes = [];
const bySeason = await NFL_SOURCE.games(local, seasons, notes);
const fileOf = (key) => resolve(out, key.replace(/\//g, '__') + (key.endsWith('.json') ? '' : '.json'));
for (const season of seasons) {
  const games = bySeason.get(season) || [];
  const res = await NFL_SOURCE.rows(local, season, games);
  if (!res) { console.log(season, 'no rows'); continue; }
  const finals = new Set(games.filter((g) => g.status === 'final').map((g) => g.game_id));
  const rows = res.rows.filter((r) => finals.has(r.game_id));
  writeFileSync(fileOf(sportsKey('games', { sport: 'nfl', season })), JSON.stringify({ sport: 'nfl', season, games }));
  writeFileSync(fileOf(sportsKey('player-games', { sport: 'nfl', season })), JSON.stringify({ sport: 'nfl', season, ...packRows(rows) }));
  console.log(season, 'games', games.length, 'rows', rows.length, 'rejected', res.rejected.length);
}
