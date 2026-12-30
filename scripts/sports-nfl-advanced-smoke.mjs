// NFL advanced inputs and depth charts (nflverse adapter 4, sports-model-9).
// Offline: small made-up files, no network.
//
//   node scripts/sports-nfl-advanced-smoke.mjs
import assert from 'node:assert/strict';
import { normalizeNflDepth, depthStarterFor, latestDepth, loadNflDepth, normalizeNflPlayers, advancedCheck, NFL_ADVANCED, NFL_ADAPTER_VERSION } from '../lib/sports/nflverse.mjs';
import { advancedZ, advancedSummary, liveDepthFlag, liveDepthSource, ADVANCED_FACTORS } from '../lib/sports/nfl-advanced.mjs';
import { GAME_FACTORS, FACTOR_STATS, depthStartZ, depthStartShare, SPORTS_MODEL_VERSION, QB_STARTS, qbStartsOn, quarterbackGames, forecastStat } from '../lib/sports/models.mjs';
import { readFileSync } from 'node:fs';
import { ownerSettingDef } from '../lib/owner-settings.mjs';
import { MCP_SLATE_RULE_KEYS, slateRules } from '../lib/sports/mcp-slate.mjs';
import { csvColumns } from '../lib/sports/csv.mjs';
import { maxBytesFor } from './sports-ingest.mjs';
import { validatePlayerGame } from '../lib/sports/schema.mjs';
import { packRows, unpackRows } from '../lib/sports/rows.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

eq(NFL_ADAPTER_VERSION, 4, 'adapter 4 re-reads every season once for the advanced columns');
eq(SPORTS_MODEL_VERSION, 'sports-model-13');
ok(['air_trend', 'qb_epa', 'depth_start'].every((f) => GAME_FACTORS.nfl.includes(f)), 'the three kept inputs are NFL game factors');
eq(FACTOR_STATS.nfl.air_trend, ['receptions'], 'air-yards trend only for receptions (where it passed)');
eq(FACTOR_STATS.nfl.qb_epa, ['completions'], 'QB EPA only for completions');
eq(FACTOR_STATS.nfl.depth_start, ['receptions', 'carries', 'rush_rec_yards'], 'depth chart for receptions, carries and rush + rec yards');
ok(!GAME_FACTORS.nba.includes('depth_start'), 'NFL only');

// ---- csvColumns reads quoted fields and only the asked columns ------------------------------
const csv = 'a,b,c\n1,"x, y",3\n"4",5,"he said ""hi"""\n';
eq([...csvColumns(csv, ['a', 'c'])], [{ a: '1', c: '3' }, { a: '4', c: 'he said "hi"' }], 'quoted commas and quotes');

// ---- depth charts: weekly (to 2024) and dated snapshots (2025 on) ---------------------------
const weekly = 'season,week,formation,position,depth_team,gsis_id\n2024,3,Offense,WR,1,00-1\n2024,3,Offense,WR,2,00-2\n2024,3,Defense,CB,1,00-9\n2024,3,Offense,QB,1,00-3\n';
const w = normalizeNflDepth(weekly, { season: 2024 });
eq(w.weeks.get(3).get('00-1'), 1, 'first string is a starter');
eq(w.weeks.get(3).get('00-2'), 0, 'second string is not');
ok(!w.weeks.get(3).has('00-9'), 'defense is left out');
eq(depthStarterFor(w, '00-2', { week: 3, local_date: '2024-09-22' }), 0);
eq(depthStarterFor(w, '00-7', { week: 3, local_date: '2024-09-22' }), null, 'not listed = no flag');
const snaps = 'dt,gsis_id,pos_abb,pos_rank\n2025-10-01T12:00:00Z,00-1,WR,1\n2025-10-08T12:00:00Z,00-1,WR,2\n2025-10-08T12:00:00Z,00-4,RB,1\n2025-10-08T12:00:00Z,00-8,LB,1\n';
const d = normalizeNflDepth(snaps, { season: 2025 });
eq(depthStarterFor(d, '00-1', { local_date: '2025-10-05' }), 1, 'the snapshot before game day');
eq(depthStarterFor(d, '00-1', { local_date: '2025-10-12' }), 0, 'the newest snapshot before game day');
eq(depthStarterFor(d, '00-1', { local_date: '2025-10-08' }), 1, 'a chart dated on game day is not read (no look-ahead)');
eq(depthStarterFor(d, '00-1', { local_date: '2025-10-25' }), null, 'a chart more than 10 days old is not read');
ok(!d.days.some(([, m]) => m.has('00-8')), 'defense left out of snapshots');
eq(latestDepth(d).as_of, '2025-10-08');
eq(liveDepthFlag({ depth: { starter: false, as_of: '2025-10-08' } }, '2025-10-12'), false);
eq(liveDepthFlag({ depth: { starter: true, as_of: '2025-10-08' } }, '2025-10-25'), null, 'stale chart: no adjustment');
eq(liveDepthFlag({ depth: { starter: true, as_of: 'week 3' } }, '2025-10-12'), null, 'a week label is never read as a date');
eq(liveDepthFlag({ depth: { starter: true, as_of: '2025-10-12', prior_starter: false, prior_as_of: '2025-10-11' } }, '2025-10-12'), false, 'a game-day chart is skipped live too; the one before it is read');
eq(liveDepthFlag({ depth: { starter: true, as_of: '2025-10-12' } }, '2025-10-12'), null, 'only a game-day chart: no adjustment');
eq(liveDepthFlag({ depth: { prior_starter: true, prior_as_of: '2025-10-08' } }, '2025-10-12'), true, 'listed only on the chart before');
// Sleeper's same-day depth order (2026-12-13 audit: nflverse's chart lagged a
// same-day change) wins when read on or before game day and newer than the chart.
{
  const sleeper = { players_read_utc: '2025-10-12T14:00:00Z', players: { s1: { pid: '00-1', depth_pos: 'RB', depth_order: 1 }, s2: { pid: '00-2', depth_pos: 'RB', depth_order: 2 } } };
  eq(liveDepthFlag({ player_id: '00-1', depth: { starter: false, as_of: '2025-10-08' } }, '2025-10-12', sleeper), true, 'same-day Sleeper depth beats an older nflverse chart');
  eq(liveDepthSource({ player_id: '00-1', depth: { starter: false, as_of: '2025-10-08' } }, '2025-10-12', sleeper).source, 'sleeper');
  eq(liveDepthFlag({ player_id: '00-2' }, '2025-10-12', sleeper), false, 'no nflverse chart: Sleeper alone');
  eq(liveDepthFlag({ player_id: '00-1', depth: { starter: false, as_of: '2025-10-01' } }, '2025-10-07', sleeper), false, 'a Sleeper read after game day is never used (the chart before it is)');
  eq(liveDepthFlag({ player_id: '00-1', depth: { starter: false, as_of: '2025-10-08' } }, '2025-10-12', { ...sleeper, players_read_utc: '2025-10-06T10:00:00Z' }), false, 'an older Sleeper read loses to the newer chart');
  eq(liveDepthFlag({ player_id: '00-9', depth: { starter: false, as_of: '2025-10-08' } }, '2025-10-12', sleeper), false, 'not on Sleeper: the chart');
}
const ld = latestDepth(d);
eq([ld.as_of, ld.prior_as_of, ld.prior_by.get('00-1')], ['2025-10-08', '2025-10-01', 1], 'the players record keeps the chart before the newest');
const pl = normalizeNflPlayers([{ gsis_id: '00-1', display_name: 'A B', position: 'WR', position_group: 'WR', status: 'ACT', last_season: '2025', latest_team: 'BUF' }], { keepIds: new Set(['00-1']), season: 2025, depth: ld });
eq([pl[0].depth.starter, pl[0].depth.prior_starter, pl[0].depth.prior_as_of], [false, true, '2025-10-01']);
ok(maxBytesFor('https://github.com/nflverse/nflverse-data/releases/download/depth_charts/depth_charts_2026.csv') > 200 * 1024 * 1024 && maxBytesFor('https://x/y/stats_player_week_2026.csv') === 80 * 1024 * 1024, 'the depth chart has its own download ceiling');
let reads = 0;
const fetchOnce = async () => { reads++; return snaps; };
const [d1, d2] = await Promise.all([loadNflDepth(fetchOnce, 2025), loadNflDepth(fetchOnce, 2025)]);
ok(reads === 1 && d1 === d2 && d1.days.length === 2, 'one read and parse of a season\'s chart per run');
eq(await loadNflDepth(async () => { throw new Error('too big'); }, 2025), null, 'a failed read is no chart, not a crash');

// ---- a listed starting quarterback is read from his own starts (sports-model-13) ----------
{
  // Six games on the bench (3 passes each), then two starts of 34.
  const day = (i) => '2026-' + String(9 + Math.floor(i / 4)).padStart(2, '0') + '-' + String(1 + (i % 4) * 7).padStart(2, '0');
  const qb = (i, attempts, carries = 1) => ({ player_id: 'q1', team: 'nyg', game_id: 'g' + i, date: day(i), season: 2026, played: true, position: 'QB', depth_starter: attempts >= 10 ? 1 : 0,
    stats: { attempts, completions: Math.round(attempts * 0.65), passing_yards: attempts * 7, carries, rushing_yards: carries * 5, targets: 0, receptions: 0, receiving_yards: 0 } });
  const list = [3, 0, 3, 3, 3, 3, 34, 34].map((a, i) => qb(i, a)).reverse();
  const args = { sport: 'nfl', stat: 'passing_yards', group: 'QB', depth: true, history: list };
  eq(QB_STARTS, { attempts: 10, minGames: 2 });
  eq(quarterbackGames({ ...args, env: {} }).map((r) => r.game_id), ['g7', 'g6'], 'only the games he threw 10 or more passes in');
  eq([quarterbackGames({ ...args, depth: 1, env: {} })?.length, quarterbackGames({ ...args, depth: false, env: {} }), quarterbackGames({ ...args, depth: null, env: {} })], [2, null, null], 'only for the listed starter');
  eq([quarterbackGames({ ...args, group: 'WR', env: {} }), quarterbackGames({ ...args, sport: 'nba', env: {} })], [null, null], 'only an NFL quarterback');
  eq(quarterbackGames({ ...args, history: list.slice(1), env: {} }), null, 'one start is not enough: every game counts');
  eq(quarterbackGames({ ...args, history: list.slice(0, 4), env: {} }), null, 'under five stored games: still no forecast');
  eq([qbStartsOn({}), qbStartsOn({ SPORTS_NFL_QB_STARTS: '0' }), quarterbackGames({ ...args, env: { SPORTS_NFL_QB_STARTS: '0' } })], [true, false, null], 'the switch');
  const model = { model_version: 'x', context: { groups: { passing_yards: { QB: { rate: 7, opp_mean: 27 } }, carries: { QB: { rate: 1, opp_mean: 3 } } }, spread: { passing_yards: { a: 6500, b: 0 }, carries: { a: 0, b: 1.2 } }, factors: {} }, evaluation: {} };
  const base = { sport: 'nfl', home: true, opponent: 'dal', group: 'QB', model };
  const now = forecastStat({ ...base, stat: 'passing_yards', history: list, depth: true }), before = forecastStat({ ...base, stat: 'passing_yards', history: list, depth: false });
  ok(now.status === 'ok' && now.mean > 200 && before.mean < 170 && now.expected_opportunity > 30, 'the new starter: ' + before.mean + ' -> ' + now.mean);
  eq([now.starts_only, before.starts_only, now.games], [{ games: 2, attempts: 10 }, undefined, 2], 'and the forecast says which games it read');
  eq(forecastStat({ ...base, stat: 'passing_yards', history: [34, 30, 31, 33, 36, 35].map((a, i) => qb(i, a)).reverse(), depth: true }).starts_only, undefined, 'a season-long starter: nothing left out, nothing said');
  // His own starts already hold a starter's runs: none handed on top.
  const runs = { ...base, stat: 'carries', history: list, redistributed: { carries: 2, targets: 0, from: ['Old Starter'] } };
  eq([forecastStat({ ...runs, depth: true }).redistributed, forecastStat({ ...runs, depth: false }).redistributed?.added], [undefined, 2], 'the old starter\u2019s runs are not added to his own starts');
  process.env.SPORTS_NFL_QB_STARTS = '0';
  try { eq(forecastStat({ ...base, stat: 'passing_yards', history: list, depth: true }).mean, before.mean, 'switched off: the old number'); } finally { delete process.env.SPORTS_NFL_QB_STARTS; }
}
// These switches reach every place that forecasts (site, props scan, saved MCP
// answers). The data job's fit reads none.
for (const key of ['SPORTS_NFL_QB_STARTS', 'SPORTS_NFL_FILL_IN', 'SPORTS_ROSTERS']) {
  const def = ownerSettingDef(key), src = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  ok(def?.scope === 'site' && def.kind === 'switch' && def.default === true, key + ' is an Owner Settings site switch');
  ok(new RegExp(key + ': "0"').test(src('../lib/owner-settings.mjs')), key + ' off means 0');
  ok(src('../sports/api/auth/[action].js').includes('"' + key + '"'), key + ' is on the Sports site');
  ok(new RegExp("SITE_KEYS = \\[[^\\]]*'" + key + "'").test(src('./refresh-sports-props.mjs')), key + ' reaches the props scan');
  ok(MCP_SLATE_RULE_KEYS.includes(key) && slateRules('nfl', { [key]: '0' }) !== slateRules('nfl', {}), key + ' rebuilds the saved MCP answers');
}

// ---- depth_start input --------------------------------------------------------------------
const hist = (flags) => flags.map((f) => ({ played: true, depth_starter: f }));
eq(depthStartZ(0, hist([1, 1, 1, 1])), [-1], 'usual starter listed as a backup');
eq(depthStartZ(1, hist([0, 0, 1, 0])), [0.75], 'backup listed as a starter');
eq(depthStartZ(1, hist([1, 1])), null, 'needs 3 flagged games');
eq(depthStartZ(null, hist([1, 1, 1])), null, 'no flag this game = no input');
eq(depthStartShare(hist([1, 0, 1, 1])), 0.75);

// ---- advanced inputs (history newest first) -----------------------------------------------
const recv = (n, share, air, ayd = 40) => Array.from({ length: n }, () => ({ played: true, stats: { target_share: share, air_yards_share: air, wopr: 1.5 * share + 0.7 * air, targets: 7, receptions: 5, receiving_yards: 55, receiving_air_yards: ayd, receiving_epa: 2, receiving_yards_after_catch: 20 } }));
const rising = [...recv(3, 0.3, 0.4), ...recv(7, 0.2, 0.2)];
eq(advancedZ('air_trend', rising), [1], 'air share doubled = +1 (clipped)');
eq(advancedZ('share_trend', rising), [0.5]);
eq(advancedZ('air_trend', recv(5, 0.2, 0.2)), null, 'needs 6 games');
eq(advancedZ('air_trend', [{ played: true, source: 'snaps', stats: { air_yards_share: 0.5 } }, ...recv(9, 0.2, 0.2)]), [0], 'snap-only rows are skipped');
const qb = (n, epa, att = 35, sacks = 2) => Array.from({ length: n }, () => ({ played: true, stats: { passing_epa: epa, attempts: att, sacks_suffered: sacks, passing_cpoe: 3, completions: 23, passing_air_yards: 250 } }));
eq(advancedZ('qb_epa', qb(6, 7.4)), [0.2], 'EPA per dropback = 7.4 / 37');
eq(advancedZ('qb_epa', qb(2, 7.4)), null, 'needs 80 dropbacks');
eq(advancedZ('nope', qb(6, 1)), null);
ok(Object.values(ADVANCED_FACTORS).every((f) => f.stats.length && typeof f.z === 'function'), 'each candidate names its stats');
const sum = advancedSummary([...qb(3, 7.4), ...recv(3, 0.25, 0.3)].map((r, i) => ({ ...r, season: 2025, stats: { ...r.stats } })));
eq(sum.last.games, 4);
ok(sum.season.cpoe === 3 && sum.season.passing_epa_per_dropback === 0.2, 'QB read-out');
eq(sum.season.adot, 5.714);
ok(sum.season.target_share === 0.25, 'shares average only over the games that carry them');
eq(advancedSummary([]), null, 'no advanced rows = null');
const bare = advancedSummary([{ played: true, season: 2025, stats: { target_share: 0.2, targets: 6, receptions: 4, receiving_yards: 40 } }]);
ok(!('yac_per_catch' in bare.last) && !('receiving_epa_per_target' in bare.last) && !('first_downs_per_game' in bare.last), 'a blank column never shows as zero');

// ---- the row passes the schema and packs with the advanced columns -----------------------
const row = { sport: 'nfl', player_id: '00-1', game_id: '2025_05_buf_nyj', season: 2025, week: 5, season_type: 'regular', date: '2025-10-05',
  team: 'buf', opponent: 'nyj', home: true, played: true, position: 'WR', name: 'Test Player', depth_starter: 1,
  stats: { targets: 8, receptions: 5, receiving_yards: 61, receiving_tds: 0, carries: 0, rushing_yards: 0, rushing_tds: 0,
    ...Object.fromEntries(NFL_ADVANCED.map((k) => [k, null])), target_share: 0.25, air_yards_share: -0.02, wopr: 0.361, receiving_air_yards: -3, receiving_epa: -1.2, racr: -4.5 } };
const errs = validatePlayerGame(row);
eq(errs.errors, [], 'negative air yards, shares and EPA are valid');
eq(validatePlayerGame({ ...row, depth_starter: 2 }).ok, false, 'depth flag is 0 or 1');
const back = unpackRows(packRows([row]))[0];
eq([back.depth_starter, back.stats.racr, back.stats.air_yards_share], [1, -4.5, -0.02], 'packed rows keep the depth flag and signed columns');

// ---- data check counts ----------------------------------------------------------------------
const tg = (team, game, rows) => rows.map((r) => ({ team, game_id: game, source: 'stats', played: true, ...r }));
const checked = advancedCheck([
  ...tg('buf', 'g1', [{ position: 'QB', depth_starter: 1, stats: { attempts: 30 } }, { position: 'WR', depth_starter: 1, stats: { targets: 6, target_share: 0.6 } }, { position: 'TE', depth_starter: 0, stats: { targets: 4, target_share: 0.4 } }]),
  ...tg('nyj', 'g1', [{ position: 'QB', depth_starter: 0, stats: { attempts: 30 } }, { position: 'WR', stats: { targets: 10, target_share: 0.5 } }]),
]);
eq([checked.team_games, checked.team_games_with_depth, checked.team_games_no_qb_starter, checked.target_share_sum_off], [2, 2, 1, 1], 'counts');

console.log(`sports-nfl-advanced-smoke: ${checks} checks passed`);
