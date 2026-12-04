// Soccer closing-odds check (2026-12-03): the football-data.co.uk CSV parser,
// the no-vig prices, club name matching, the once-a-day read, matching to the
// frozen win-by forecasts, the paired grade, the score check and the record
// through the soccer ingest. Offline; run by sports-mlb-soccer-smoke.
//   node scripts/sports-soccer-market-check-smoke.mjs
import assert from 'node:assert/strict';
import { FD_LEAGUES, fdSeasonCode, fdUrl, fdTeamCode, parseFootballDataCsv, refreshMarketCheck, marketCheckSummary, MARKET_CHECK_VERSION, MARKET_CHECK_MIN } from '../lib/sports/soccer-market-check.mjs';
import { SOCCER_SOURCE } from '../lib/sports/espn-soccer.mjs';
import { ingestLeague } from '../lib/sports/ingest.mjs';
import { sportsKey } from '../lib/sports/store.mjs';
import { socFiles } from './fixtures/sports-mlb-soccer.mjs';

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// ---- season codes and URLs -------------------------------------------------------------
eq([fdSeasonCode(2025), fdSeasonCode(2026), fdSeasonCode(2099)], ['2526', '2627', '9900'], 'season S is football-data S/S+1');
eq(fdUrl(2026, 'E0'), 'https://www.football-data.co.uk/mmz4281/2627/E0.csv', 'the league file');
eq(Object.values(FD_LEAGUES), ['eng.1', 'esp.1', 'ger.1', 'ita.1', 'fra.1'], 'five leagues; MLS and the Champions League are not in these files');

// ---- parsing ---------------------------------------------------------------------------
// Shaped like the real files: Div first, closing prices far to the right.
const HEAD = 'Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,B365H,B365D,B365A,PSH,PSD,PSA,PSCH,PSCD,PSCA,AvgCH,AvgCD,AvgCA';
const E0 = '﻿' + HEAD + '\n'
  + 'E0,20/10/2026,20:00,Arsenal,Chelsea,2,1,H,1.9,3.6,4.2,1.95,3.7,4.3,1.80,3.90,4.80,1.78,3.80,4.60\n'
  + "E0,21/10/26,15:00,Man City,Nott'm Forest,0,0,D,1.3,6,9,1.3,6.2,10,1.30,6.00,11.00,,,\n"
  + 'E0,22/10/2026,15:00,Wolves,Spurs,1,3,A,,,,,,,,,,2.90,3.40,2.50\n'
  + 'E0,23/10/2026,15:00,Arsenal,Brentford,x,1,H,,,,,,,,,,,,\n'
  + 'E0,24/10/2026,15:00,Arsenal,Fulham,1,0,H,,,,,,,,,,,,\n';
const rows = parseFootballDataCsv(E0);
eq(rows.length, 4, 'a row with a bad score is skipped');
eq([rows[0].date, rows[1].date, rows[0].hg, rows[0].ag], ['2026-10-20', '2026-10-21', 2, 1], 'dd/mm/yyyy and dd/mm/yy dates; full-time goals');
eq(rows[0].odds.source, 'pinnacle', "Pinnacle's closing price first");
ok(Math.abs(rows[0].odds.home + rows[0].odds.draw + rows[0].odds.away - 1) < 0.001 && rows[0].odds.home > 0.5 && rows[0].odds.overround > 0, 'no-vig chances add to one; the margin is kept');
ok(rows[0].odds.home > (1 / 1.8) / (1 / 1.8 + 1 / 3.9 + 1 / 4.8), "Shin's method moves the favourite up from the plain share");
eq(rows[2].odds.source, 'average', 'no Pinnacle closing price: the market average');
eq(rows[3].odds, null, 'no closing price: the score still counts, the odds do not');
eq(parseFootballDataCsv('<html>not here</html>'), null, 'an HTML page is not a results file');
eq(parseFootballDataCsv('Date,HomeTeam\n01/01/2026,X\n'), null, 'missing score columns: refused');
const dear = parseFootballDataCsv(HEAD + '\nE0,20/10/2026,20:00,A,B,1,0,H,,,,,,,1.2,1.2,1.2,,,\n');
eq(dear[0].odds, null, 'a book that adds to far over 100% is not believed');

// ---- club names ------------------------------------------------------------------------
const teams = {
  ars: { code: 'ars', name: 'Arsenal', league: 'eng.1' }, che: { code: 'che', name: 'Chelsea', league: 'eng.1' },
  mci: { code: 'mci', name: 'Manchester City', league: 'eng.1' }, nfo: { code: 'nfo', name: 'Nottingham Forest', league: 'eng.1' },
  wol: { code: 'wol', name: 'Wolverhampton Wanderers', league: 'eng.1' }, tot: { code: 'tot', name: 'Tottenham Hotspur', league: 'eng.1' },
  atm: { code: 'atm', name: 'Atlético Madrid', league: 'esp.1' }, rma: { code: 'rma', name: 'Real Madrid', league: 'esp.1' },
  ath: { code: 'ath', name: 'Athletic Club', league: 'esp.1' }, bmg: { code: 'bmg', name: "Borussia Mönchengladbach", league: 'ger.1' },
  koe: { code: 'koe', name: '1. FC Köln', league: 'ger.1' }, psg: { code: 'psg', name: 'Paris Saint-Germain', league: 'fra.1' },
};
eq(['Arsenal', 'Man City', "Nott'm Forest", 'Wolves', 'Tottenham'].map((n) => fdTeamCode(teams, n, 'eng.1')), ['ars', 'mci', 'nfo', 'wol', 'tot'], 'English short names');
eq([fdTeamCode(teams, 'Ath Madrid', 'esp.1'), fdTeamCode(teams, 'Ath Bilbao', 'esp.1'), fdTeamCode(teams, 'Real Madrid', 'esp.1')], ['atm', 'ath', 'rma'], 'Spanish short names');
eq([fdTeamCode(teams, "M'gladbach", 'ger.1'), fdTeamCode(teams, 'FC Koln', 'ger.1'), fdTeamCode(teams, 'Paris SG', 'fra.1')], ['bmg', 'koe', 'psg'], 'German and French short names');
eq(fdTeamCode(teams, 'Arsenal', 'esp.1'), null, 'the league narrows the search');
// Audit 2026-12-04: the live check left 'FC Koln' and 'Rennes' unmatched; ESPN
// names them otherwise. The code or any of ESPN's names now reaches them.
const espnNames = { koe: { code: 'koe', name: 'FC Cologne', league: 'ger.1' }, ren: { code: 'ren', name: 'Stade Rennais', league: 'fra.1' } };
eq([fdTeamCode(espnNames, 'FC Koln', 'ger.1'), fdTeamCode(espnNames, 'Rennes', 'fra.1')], ['koe', 'ren'], 'Koln and Rennes by code');
const otherCodes = { k: { code: 'kol', name: 'FC Cologne', league: 'ger.1' }, r: { code: 'srfc', name: 'Stade Rennais', league: 'fra.1' } };
eq([fdTeamCode(otherCodes, 'FC Koln', 'ger.1'), fdTeamCode(otherCodes, 'Rennes', 'fra.1')], ['kol', 'srfc'], 'Koln and Rennes by name');
eq(fdTeamCode(espnNames, 'Rennes', 'ger.1'), null, 'the league still narrows the search');

// ---- the read and the match --------------------------------------------------------------
const NOW = Date.parse('2026-10-25T14:00:00Z');
const entry = (id, date, home, away, win, final) => ({ game_id: id, date, start_utc: date + 'T19:00:00Z', home, away, win, ...(final ? { final } : {}) });
const entries = {
  g1: entry('g1', '2026-10-20', 'ars', 'che', { home: 0.5, away: 0.22, tie: 0.28 }, { home_score: 2, away_score: 1, margin: 1 }),
  g2: entry('g2', '2026-10-20', 'mci', 'nfo', { home: 0.7, away: 0.1, tie: 0.2 }, { home_score: 1, away_score: 0, margin: 1 }),   // ours says 1-0, theirs 0-0
  g3: entry('g3', '2026-10-22', 'wol', 'tot', { home: 0.4, away: 0.3, tie: 0.3 }, { home_score: 1, away_score: 3, margin: -2 }),
  g9: entry('g9', '2026-10-24', 'ars', 'che', { home: 0.5, away: 0.2, tie: 0.3 }, null),   // same teams, three days later: not the 20th's match
};
const games = Object.values(entries).map((e) => ({ game_id: e.game_id, league: 'eng.1' }));
const calls = [];
const files = new Map([[fdUrl(2026, 'E0'), E0]]);
const fetchText = async (u) => { calls.push(u); return files.get(u) ?? null; };
const r1 = await refreshMarketCheck(fetchText, { season: 2026, entries, games, teams, now: NOW });
eq([r1.counts.requested, r1.counts.read, r1.counts.failed], [5, 1, 4], 'five league files asked for; the missing ones fail');
eq(Object.keys(r1.record.games).sort(), ['g1', 'g2', 'g3'], 'each row matches the frozen forecast within a day (the 21st row to the 20th)');
eq(r1.record.games.g1.market.home, rows[0].odds.home, 'the no-vig price is kept beside the forecast');
eq([r1.record.reads.E0.rows, r1.record.reads.E0.closing, r1.record.reads.E0.matched], [4, 3, 3], 'per-league counts');
eq(r1.record.unmatched.E0, ['Fulham'], 'a club the registry does not hold is listed');
eq(r1.counts.unmatched_rows, 1, 'and counted');
calls.length = 0;
const r2 = await refreshMarketCheck(fetchText, { stored: r1.record, season: 2026, entries, games, teams, now: NOW + 3600000 });
eq(calls.length, 4, 'a league read today is not read again; failed ones are retried');
eq(Object.keys(r2.record.games).length, 3, 'stored matches kept');
const nextDay = await refreshMarketCheck(async () => { throw new Error('blocked'); }, { stored: r2.record, season: 2026, entries, games, teams, now: NOW + 86400000 });
eq([nextDay.counts.failed, Object.keys(nextDay.record.games).length], [5, 3], 'a failed day keeps what was matched');
eq((await refreshMarketCheck(fetchText, { stored: { ...r1.record, season: 2025 }, season: 2026, entries: {}, games: [], teams, now: NOW })).record.games, {}, 'a new season starts fresh');
eq(r1.record.version, MARKET_CHECK_VERSION);

// ---- the grade ---------------------------------------------------------------------------
const s = marketCheckSummary(r1.record, entries);
eq([s.matched, s.graded, s.state], [3, 2, 'collecting'], 'a match whose score disagrees is not graded; under 30 matches is collecting');
eq([s.score_check.checked, s.score_check.mismatched, s.score_check.examples[0].game_id], [3, 1, 'g2'], 'a score that differs from football-data is caught');
ok(s.all.model.brier > 0 && s.all.market.brier > 0 && Number.isFinite(s.all.brier_gap) && s.all.model.log_loss > 0, 'both scored on the same matches');
ok(s.by_league['eng.1'].n === 2, 'by league');
// 40 matches where the market was sharper than the model: market_better.
const many = {}, mGames = {};
for (let i = 0; i < 40; i++) {
  const id = 'm' + i, home = i % 3 !== 0;
  many[id] = entry(id, '2026-09-01', 'ars', 'che', { home: 0.4, away: 0.3, tie: 0.3 }, { home_score: home ? 1 : 0, away_score: 0, margin: home ? 1 : 0 });
  mGames[id] = { league: 'eng.1', date: '2026-09-01', score: [home ? 1 : 0, 0], market: { home: 0.66, draw: 0.24, away: 0.1 } };
}
const sharp = marketCheckSummary({ season: 2026, games: mGames, reads: {} }, many);
eq([sharp.graded, sharp.state], [40, 'market_better'], 'a sharper closing price wins once 30+ matches are in');
ok(sharp.all.brier_gap > 0 && sharp.all.t > 2, 'positive gap = the model scored worse');
eq(MARKET_CHECK_MIN, 30);
eq(marketCheckSummary(null, {}), null, 'no record: nothing');

// ---- through the soccer ingest ------------------------------------------------------------
{
  const objects = new Map();
  const st = { backend: 'mem', rawGet: async (k) => (objects.has(k) ? Buffer.from(objects.get(k)) : null), rawPut: async (k, v) => { objects.set(k, String(v)); } };
  const fdFiles = new Map([...socFiles, [fdUrl(2026, 'E0'), E0]]);
  const urls = [];
  await ingestLeague({ adapter: SOCCER_SOURCE, store: st, fetchText: async (u) => { urls.push(u); return fdFiles.has(u) ? fdFiles.get(u) : null; }, now: Date.parse('2026-11-02T15:00:00Z') });
  const status = JSON.parse(objects.get(sportsKey('status', { sport: 'soccer' })));
  const mc = status.integrity?.market_check;
  const rec = JSON.parse(objects.get(sportsKey('market-check', { sport: 'soccer' })) || 'null');
  ok(mc && mc.requested === 5 && mc.read === 1 && mc.rows === 4, 'integrity counts the league files read: ' + JSON.stringify(mc));
  ok(rec && rec.version === MARKET_CHECK_VERSION && rec.summary && rec.summary.state === 'collecting', 'the ingest writes soccer/market-check.json with its summary');
  ok(urls.filter((u) => u.includes('football-data')).length === 5, 'five league files a day');
  const off = new Map();
  const st2 = { backend: 'mem', rawGet: async (k) => (off.has(k) ? Buffer.from(off.get(k)) : null), rawPut: async (k, v) => { off.set(k, String(v)); } };
  const urls2 = [];
  await ingestLeague({ adapter: SOCCER_SOURCE, store: st2, fetchText: async (u) => { urls2.push(u); return fdFiles.get(u) ?? null; }, now: Date.parse('2026-11-02T15:00:00Z'), marketCheck: false });
  ok(!urls2.some((u) => u.includes('football-data')), 'SPORTS_MARKET_CHECK=0: not read');
}

console.log(`sports-soccer-market-check-smoke: ${checks} checks passed`);
