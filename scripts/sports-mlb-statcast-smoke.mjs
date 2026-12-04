// MLB Statcast expected stats (2026-12-03): the Baseball Savant CSV parser,
// the per-season cache, the research inputs for the model check, the player
// summary, and the record through the MLB ingest. Offline; run by
// sports-mlb-soccer-smoke.
//   node scripts/sports-mlb-statcast-smoke.mjs
import assert from 'node:assert/strict';
import { SAVANT_URLS, STATCAST_VERSION, parseSavantCsv, refreshStatcast, batGap, pitchGap, oppGap, statcastResearch, statcastSummary } from '../lib/sports/mlb-statcast.mjs';
import { MLB_SOURCE } from '../lib/sports/mlb-statsapi.mjs';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { FACTOR_STATS } from '../lib/sports/models.mjs';
import { mlbFiles } from './fixtures/sports-mlb-soccer.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// Shaped like the leaderboard's csv=true download: a quoted "last, first"
// name column and the expected-stat pairs with their differences.
const BAT_CSV = '﻿"last_name, first_name","player_id","year","pa","bip","ba","est_ba","est_ba_minus_ba_diff","slg","est_slg","est_slg_minus_slg_diff","woba","est_woba","est_woba_minus_woba_diff"\n'
  + '"Ohtani, Shohei",660271,2025,700,450,.282,.300,-.018,.622,.650,-.028,.410,.430,-.020\n'
  + '"Judge, Aaron",592450,2025,680,400,.331,.310,.021,.688,.640,.048,.455,.440,.015\n'
  + '"Bad, Row",abc,2025,10,5,.1,.1,0,.1,.1,0,.1,.1,0\n'
  + '"No, PA",111111,2025,,5,.1,.1,0,.1,.1,0,.1,.1,0\n';
const PIT_CSV = '"last_name, first_name",player_id,year,pa,bip,ba,est_ba,slg,est_slg,woba,est_woba,era,xera,era_minus_xera_diff\n'
  + '"Starter, Toronto",554430,2025,720,500,.240,.255,.390,.420,.300,.320,3.10,3.90,-0.80\n'
  + '"Wild, Era",222222,2025,300,200,.240,.255,.390,.420,.300,.320,55,3.9,0\n';

// ---- parsing -----------------------------------------------------------------------
const bat = parseSavantCsv(BAT_CSV, 'batter');
eq(Object.keys(bat).sort(), ['592450', '660271'], 'two batters; a bad id and a missing PA are skipped');
eq(bat['660271'], { pa: 700, ba: 0.282, xba: 0.3, slg: 0.622, xslg: 0.65, woba: 0.41, xwoba: 0.43 }, 'header-driven, the quoted name column does not shift fields');
const pit = parseSavantCsv(PIT_CSV, 'pitcher');
eq(pit['554430'], { pa: 720, woba: 0.3, xwoba: 0.32, era: 3.1, xera: 3.9 }, 'pitchers: wOBA allowed and ERA beside the expected ones');
eq(pit['222222'], { pa: 300, woba: 0.3, xwoba: 0.32 }, 'an ERA outside 0 to 40 is dropped, the rest kept');
eq(parseSavantCsv('name,year\nx,2025\n', 'batter'), null, 'no player_id column: refused');
eq(parseSavantCsv('player_id,pa,foo\n1234,10,1\n', 'batter'), null, 'no expected-stat pair: refused');
eq(parseSavantCsv('<html>blocked</html>', 'batter'), null, 'an HTML page is not a CSV');
const reordered = 'woba,player_id,est_woba,pa,slg,est_slg\n.3,123456,.33,400,.4,.45\n';
eq(parseSavantCsv(reordered, 'batter')['123456'].xwoba, 0.33, 'columns read by name in any order');

// ---- gaps ---------------------------------------------------------------------------
const bg = batGap(bat['660271']);
ok(bg[0] > 0.13 && bg[0] < 0.2 && bg[1] > 0.2, 'Ohtani ran behind his contact quality: positive gaps, shrunk: ' + bg);
ok(batGap(bat['592450'])[0] < 0, 'Judge ran ahead of his: negative wOBA gap');
eq(batGap({ pa: 0, woba: 0.3, xwoba: 0.3, slg: 0.4, xslg: 0.4 }), null, 'no PA: no read');
const pg = pitchGap(pit['554430']);
ok(pg[0] > 0 && pg[1] > 0, 'a pitcher whose ERA beat his xERA: both gaps positive (worse ahead): ' + pg);
eq(pitchGap(pit['222222'])[0], 0, 'no ERA pair: the ERA part reads 0');
ok(oppGap(pit['554430'])[0] > 0, 'the opposing starter read');

// ---- the cache -----------------------------------------------------------------------
const calls = [];
const files = new Map([[SAVANT_URLS.batter(2025), BAT_CSV], [SAVANT_URLS.pitcher(2025), PIT_CSV]]);
const fetchText = async (u) => { calls.push(u); return files.has(u) ? files.get(u) : null; };
const r1 = await refreshStatcast(fetchText, { seasons: [2024, 2025], now: Date.parse('2026-12-03T12:00:00Z') });
eq([r1.counts.requested, r1.counts.read, r1.counts.failed, Object.keys(r1.record.seasons)], [4, 2, 2, ['2025']], 'two requests a season; a missing season stores nothing');
ok(/expected_statistics\?type=batter&year=2025/.test(calls[2]) && /csv=true/.test(calls[2]), 'the leaderboard CSV download');
calls.length = 0;
const r2 = await refreshStatcast(fetchText, { stored: r1.record, seasons: [2025], now: Date.parse('2026-12-04T12:00:00Z') });
eq([calls.length, r2.counts.kept], [0, 1], 'a settled season (read after November 15) is not read again');
const early = await refreshStatcast(fetchText, { seasons: [2025], now: Date.parse('2025-10-01T12:00:00Z') });
calls.length = 0;
await refreshStatcast(fetchText, { stored: early.record, seasons: [2025], now: Date.parse('2025-10-02T12:00:00Z') });
eq(calls.length, 2, 'a season read before November 15 is read again');
const failing = async () => { throw new Error('blocked'); };
const r3 = await refreshStatcast(failing, { stored: early.record, seasons: [2025], now: Date.parse('2025-10-03T12:00:00Z') });
eq([r3.counts.failed, Object.keys(r3.record.seasons['2025'].batters).length], [2, 2], 'a failed read keeps the stored season');
eq((await refreshStatcast(fetchText, { stored: { version: 'old', seasons: { 2025: {} } }, seasons: [], now: 0 })).record.seasons, {}, 'an older record version is dropped');
eq(r1.record.version, STATCAST_VERSION);

// ---- research inputs -------------------------------------------------------------------
const rows = [
  { player_id: '660271', game_id: 'g1', season: 2026, team: 'lad', opponent: 'tor', stats: { plate_appearances: 4 } },
  { player_id: '554430', game_id: 'g1', season: 2026, team: 'tor', opponent: 'lad', starter: true, stats: { batters_faced: 25 } },
  { player_id: '660271', game_id: 'g0', season: 2025, team: 'lad', opponent: 'tor', stats: { plate_appearances: 4 } },
];
const res = statcastResearch(r1.record, rows);
eq(res.names, ['xstats_bat', 'xstats_opp', 'xstats_pitch'], 'three research inputs');
const hz = res.inputs(rows[0]);
eq([hz.xstats_bat, hz.xstats_opp], [bg, oppGap(pit['554430'])], 'a 2026 hitter reads his 2025 gaps and the starter he faced');
eq(res.inputs(rows[1]), { xstats_pitch: pg }, 'a 2026 pitcher reads his own 2025 gaps');
eq(res.inputs(rows[2]), null, 'a 2025 row reads 2024, which is not stored: no input (no look-ahead)');
eq(statcastResearch({ seasons: {} }, rows), null, 'no seasons: no research');
eq([FACTOR_STATS.mlb.xstats_bat.includes('hits'), FACTOR_STATS.mlb.xstats_pitch.includes('pitcher_strikeouts'), FACTOR_STATS.mlb.xstats_bat.includes('pitcher_strikeouts')], [true, true, false], 'each input on the stats it speaks to');

// ---- the player summary -------------------------------------------------------------------
const sm = statcastSummary(r1.record, '660271');
eq([sm.season, sm.batting.pa, sm.batting.woba], [2025, 700, { actual: 0.41, expected: 0.43, gap: 0.02 }], 'the summary for a hitter');
eq(statcastSummary(r1.record, '554430').pitching.era, { actual: 3.1, expected: 3.9, gap: 0.8 }, 'and a pitcher');
eq(statcastSummary(r1.record, '1'), null, 'not on the leaderboard: none');

// ---- through the MLB ingest -------------------------------------------------------------------
{
  const objects = new Map();
  const st = { backend: 'mem', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
  const all = new Map([...mlbFiles, [SAVANT_URLS.batter(2025), BAT_CSV], [SAVANT_URLS.pitcher(2025), PIT_CSV]]);
  const run = await ingestLeague({ adapter: MLB_SOURCE, store: st, fetchText: async (u) => (all.has(u) ? all.get(u) : null), now: Date.parse('2026-12-01T15:00:00Z') });
  const rec = JSON.parse(objects.get(sportsKey('statcast', { sport: 'mlb' })) || 'null');
  ok(rec && rec.seasons['2025'] && rec.seasons['2025'].batters['660271'], 'the ingest writes mlb/statcast.json');
  const status = JSON.parse(objects.get(sportsKey('status', { sport: 'mlb' })));
  ok(status.integrity?.statcast?.read === 2, 'integrity counts the Savant files read: ' + JSON.stringify(status.integrity?.statcast));
  ok(run && run.state !== 'failed', 'the ingest still succeeds');
}

console.log(`sports-mlb-statcast-smoke: ${checks} checks passed`);
