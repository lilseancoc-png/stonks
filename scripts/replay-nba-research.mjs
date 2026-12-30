// Verify a saved pregame decision using only its frozen inputs. No network.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { unpackRows } from '../lib/sports/rows.mjs';
import { rankGameProps } from '../lib/sports/props.mjs';
import { NBA_ALPHA_VERSION, selectNBAProps, selectNBAOpportunities } from '../lib/sports/nba-market.mjs';
import { isNbaSelectiveVersion, nbaMarketFloor } from '../lib/sports/nba-selection.mjs';
import { indexNBATracking } from '../lib/sports/nba-tracking.mjs';
const file = process.argv[2]; if (!file) throw new Error('Pass a downloaded nba-research-<game>.json.gz file');
const data = JSON.parse(gunzipSync(await readFile(file), { maxOutputLength: 160 * 1024 * 1024 }).toString('utf8'));
if (data.format !== 'nba-research-export-1' || !Array.isArray(data.research?.points)) throw new Error('Invalid NBA research export');
const results = [];
for (const p of data.research.points) {
  if (p.version !== NBA_ALPHA_VERSION) throw new Error('Use the repository revision for research version ' + p.version);
  const { snapshot_id: snapshotId, ...unsigned } = p;
  // A slim capture gave up its raw feed responses for room (slimForRoom in
  // lib/sports/nba-research.mjs), so its id can no longer be rebuilt; the
  // decision below is still replayed from the lines and prices it kept.
  if (!p.slim && createHash('sha256').update(JSON.stringify(unsigned)).digest('hex') !== snapshotId) throw new Error('Changed decision snapshot');
  const input = data.inputs[p.input_hash];
  if (!input || createHash('sha256').update(JSON.stringify(input)).digest('hex') !== p.input_hash) throw new Error('Missing or changed frozen inputs');
  // The live board stops before scoring when its PrizePicks source fails.
  // Reproduce that gate instead of manufacturing a different empty pair.
  if (p.sources?.lines?.state !== 'ok') {
    const same = p.picks.length === 0 && p.candidates.length === 0 && p.decisions.length === 0 && (p.pair == null || p.pair.state === 'pass');
    results.push({ snapshot_id: p.snapshot_id, evaluated_utc: p.evaluated_utc, matched: same, declined_source: true, ...(p.slim ? { slim: true } : {}) });
    continue;
  }
  const rows = input.records.flatMap((r) => unpackRows(r.rows)), games = input.records.flatMap((r) => r.games?.games || []), now = Date.parse(p.evaluated_utc);
  const selective = isNbaSelectiveVersion(p.selection_version);
  if (p.selection_version && !selective) throw new Error('Unknown NBA selection version');
  const nbaContext = selective ? { lineups: p.lineups, tracking: indexNBATracking(input.tracking, now) } : null;
  const ranked = rankGameProps({ sport: 'nba', game: p.game, lines: p.offered_lines, injuries: p.injuries, players: input.people?.players || [], rows,
    model: input.model, matchup: p.matchup, allGames: games, now, includeCandidates: true, nbaResearch: true, nbaContext });
  const alpha = selectNBAProps(ranked.ranked_candidates || [], p.quotes, input.model, now, { selective, floor: selective ? nbaMarketFloor(p.selection_version) : undefined });
  const opportunity = selective ? selectNBAOpportunities(alpha.candidates, input.model, now).picks : [];
  const same = JSON.stringify(alpha.picks) === JSON.stringify(p.picks) && JSON.stringify(alpha.pair) === JSON.stringify(p.pair) &&
    JSON.stringify(opportunity) === JSON.stringify(p.opportunity_picks || []);
  results.push({ snapshot_id: p.snapshot_id, evaluated_utc: p.evaluated_utc, matched: same, ...(p.slim ? { slim: true } : {}) });
}
console.log(JSON.stringify({ snapshots: results.length, matched: results.filter((r) => r.matched).length, results }, null, 2));
if (results.some((r) => !r.matched)) process.exitCode = 1;
const out = process.argv.find((s) => s.startsWith('--out='))?.slice(6); if (out) await writeFile(out, JSON.stringify({ results }, null, 2));
