import assert from 'node:assert/strict';
import { HISTORICAL_MARKETS, HISTORICAL_CONTEXT, historicalCoverage, cleanSourceRows, buildSourceCoverage } from '../lib/historical-sources.mjs';
import { refreshHistoricalSourceCache, parseFredHistoryCsv, loadFreeFredHistory, loadFreeMarketHistory } from './collect-historical-sources.mjs';
import { historicalFixtureBars } from './fixtures/historical-data.mjs';
import { buildHistoricalData, packHistoricalData } from '../lib/historical-data.mjs';
import { confirmedMarketBars } from '../lib/historical-market-history.mjs';
const bars = historicalFixtureBars(), now = '2026-10-24T22:00:00Z';
assert.equal(HISTORICAL_MARKETS.length, 19); assert.deepEqual(HISTORICAL_MARKETS.filter(s => s.long).map(s => s.id), ['^GSPC', '^IXIC'], 'the long S&P 500 and Nasdaq indexes run the seasonal studies'); assert.equal(HISTORICAL_CONTEXT.length, 20);
assert(HISTORICAL_MARKETS.every(s => s.feeUsd === 0 && s.provider === 'Yahoo Finance'));
assert(HISTORICAL_CONTEXT.every(s => s.feeUsd === 0 && s.provider === 'FRED'));
assert.equal(historicalCoverage(bars).status, 'ready');
assert.equal(historicalCoverage(bars.filter(b=>b.t >= '2017-01-01')).status, 'under-ten-years');
assert.equal(historicalCoverage([{ t:'1900-01-01',v:1 },{ t:'2026-10-23',v:2 }]).status, 'under-ten-years', 'a long calendar span cannot hide a missing history');
const monthly = [];
for(let y=2000;y<=2025;y++) for(let m=1;m<=12;m++) monthly.push({t:`${y}-${String(m).padStart(2,'0')}-01`,v:(y-2013)/10});
assert.equal(historicalCoverage(monthly,'monthly').status,'ready');
assert.deepEqual(parseFredHistoryCsv('observation_date,T10Y2Y\n2026-01-01,.\n2026-01-02,-0.5\n2026-01-03,0\n2026-01-04,\n','T10Y2Y'), [{t:'2026-01-02',v:-.5},{t:'2026-01-03',v:0}]);
assert.throws(()=>parseFredHistoryCsv('<html>login</html>','DGS10'),/schema/);
assert.deepEqual(cleanSourceRows([{t:'2026-02-30',v:1},{t:'2026-01-02',v:null},{t:'2026-01-02',v:'1'}]),[]);
let calls=0; await assert.rejects(loadFreeFredHistory('paid-vendor',()=>{calls++;}),/Unlisted/); assert.equal(calls,0);
await assert.rejects(loadFreeMarketHistory({},'unapproved-market'),/Unlisted/);
let moduleOptions;
await loadFreeMarketHistory({chart:async(_s,_q,opts)=>{moduleOptions=opts;return {quotes:[{date:new Date('2026-10-23'),close:10}]};}},'TLT');
assert(moduleOptions.fetchOptions.signal instanceof AbortSignal,'Yahoo request receives an actual abort signal');
const irregular = [{t:'1990-01-01',v:2}, ...bars.filter(b=>b.t >= '2010-01-01').map(b=>({t:b.t,v:b.c}))];
const quality = historicalCoverage(irregular); assert.equal(quality.status,'ready'); assert.equal(quality.excludedEarlyObservations,1); assert.equal(quality.gapCount,1); assert(quality.firstDate.startsWith('2010'));
const brokenRecent = bars.filter(b=>b.t<'2019-01-01'||b.t>'2021-01-01');
assert.equal(historicalCoverage(brokenRecent).status,'under-ten-years','a recent multi-year hole cannot qualify');
let active=0,maxActive=0, downloads=0;
const fakeLoad=async()=>{active++;maxActive=Math.max(maxActive,active);downloads++; await new Promise(r=>setTimeout(r,1));active--;return bars;};
const cache=await refreshHistoricalSourceCache({builtAtIso:now,loadMarket:fakeLoad,loadContext:fakeLoad});
assert.equal(downloads,78,'17 ETFs, 5 event-study markets, 20 study series, the 2 shared Bottom tracker spreads, the 6 Top Picks macro-context series, the 5 Booms & busts series, the 7 company-credit rating buckets, the 4 long rate-history series and the 12 monthly exchange rates'); assert(maxActive<=2); assert.equal(cache.cost.providerFeeUsd,0); assert.equal(cache.cost.aiCalls,0); assert.equal(cache.cost.newScheduledJobs,0);
assert.equal(cache.version,2); assert.equal(cache.cost.maxRequestsPerDay,126,'the twelve daily shared series can be checked up to three times a day while behind; the weekly, monthly and quarterly ones once');
{ const cut=new Date(Date.parse(now)-5*365.25*86400000).toISOString().slice(0,10); assert(cache.context.T5YIE.rows.length>0 && cache.context.T5YIE.rows.some(r=>r.t<cut),'macro-context series keep their full download (2026-12-10)'); assert(cache.context.BAMLH0A0HYM2.rows.some(r=>r.t<cut),'the Bottom tracker spreads keep their full download'); assert(cache.context.BAA10Y.rows.some(r=>r.t<cut) && cache.context.USSTHPI.rows.some(r=>r.t<cut),'the Booms & busts series keep their full history'); }
assert(cache.context.BAMLH0A0HYM2.rows.length>0 && cache.context.BAMLC0A0CM.rows.length>0,'shared credit spreads are cached with the study series');
assert(!buildSourceCoverage({symbols:cache.symbols,context:cache.context,records:cache.records,cutoff:'2026-10-24'}).context.some(s=>s.id==='BAMLH0A0HYM2'),'shared-only series stay out of Historical Data coverage');
const shortSpread=await refreshHistoricalSourceCache({builtAtIso:now,loadContext:async(id)=>id.startsWith('BAML')?monthly.slice(-30):bars});
assert.equal(shortSpread.context.BAMLC0A0CM.rows.length,30,'a short shared series is kept; it is not held to the ten-year study rule');
const keptSpread=await refreshHistoricalSourceCache({previous:cache,builtAtIso:'2026-10-25T22:00:00Z',loadContext:async()=>{throw new Error('offline');}});
assert.deepEqual(keptSpread.context.BAMLH0A0HYM2.rows,cache.context.BAMLH0A0HYM2.rows,'a failed day keeps the last good spread rows');
// A spread still behind the last completed session is checked again three
// hours later the same day (FRED posts it the next morning); one that is
// current, or checked less than three hours ago, is not.
{
  const morning='2026-10-26T14:00:00.000Z';
  const records=Object.fromEntries(Object.entries(cache.records).map(([k,v])=>[k,{...v,checkedAt:morning}]));
  const seeded={...cache,records,context:{...cache.context,BAMLH0A0HYM2:{rows:bars.slice(0,-3).map(b=>({t:b.t,v:b.c}))},ICSA:{rows:bars.slice(0,-3).map(b=>({t:b.t,v:b.c}))}}};
  assert(seeded.context.BAMLH0A0HYM2.rows.at(-1).t<'2026-10-23','the seeded spread is behind Friday');
  const loadedIds=[];
  const load=async id=>{loadedIds.push(id);return bars;};
  await refreshHistoricalSourceCache({previous:seeded,builtAtIso:'2026-10-26T15:00:00.000Z',loadContext:load});
  assert.deepEqual(loadedIds,[],'no re-check within three hours');
  const rechecked=await refreshHistoricalSourceCache({previous:seeded,builtAtIso:'2026-10-26T17:30:00.000Z',loadContext:load});
  assert.deepEqual(loadedIds,['BAMLH0A0HYM2'],'only the lagging spread is checked again; a weekly series behind the session is not');
  assert.equal(rechecked.context.BAMLH0A0HYM2.rows.at(-1).t,bars.at(-1).t);
}
const warmed=await refreshHistoricalSourceCache({previous:cache,builtAtIso:now,loadMarket:()=>{throw new Error('should not refetch');},loadContext:()=>{throw new Error('should not refetch');}});
assert.equal(warmed.cost.requestsThisRun,0,'warm builds do not repeat same-day downloads');
let tick=0;
const budgeted=await refreshHistoricalSourceCache({builtAtIso:now,loadMarket:async()=>bars,loadContext:async()=>bars,budgetMs:10,clock:()=>tick++*10});
assert(budgeted.cost.deferredSources>0,'slow source refresh defers work instead of extending the market bake indefinitely');
let tock=0;
const tight=await refreshHistoricalSourceCache({builtAtIso:now,loadMarket:async()=>bars,loadContext:async()=>bars,budgetMs:4,clock:()=>tock++});
assert(tight.context.BAMLH0A0HYM2.rows.length>0&&tight.context.BAMLC0A0CM.rows.length>0&&tight.cost.deferredSources>0,'the Bottom tracker credit spreads download before the budget defers the long histories');
const oldStamp=cache.records.DIA.lastSuccessAt;
const failed=await refreshHistoricalSourceCache({previous:cache,builtAtIso:'2026-10-25T22:00:00Z',loadMarket:async()=>{throw new Error('offline');},loadContext:async()=>{throw new Error('offline');}});
assert.deepEqual(failed.symbols.DIA,cache.symbols.DIA); assert.equal(failed.records.DIA.lastSuccessAt,oldStamp); assert.equal(failed.records.DIA.error,'offline');
const tooShort=await refreshHistoricalSourceCache({builtAtIso:now,loadMarket:async()=>bars.slice(-500)});
assert.equal(historicalCoverage(tooShort.symbols.DIA).status,'under-ten-years'); assert(tooShort.symbols.DIA.length>0,'short source dates remain inspectable instead of being discarded');
const zeroSeries=buildSourceCoverage({symbols:{},context:{RRPONTSYD:{rows:monthly.map(r=>({...r,v:0}))}},cutoff:'2026-10-24'}).context.find(s=>s.id==='RRPONTSYD');
assert.equal(zeroSeries.latest,0,'reported zero survives normalization');
const medianRows=monthly.map((r,i)=>({...r,v:i})).filter(r=>r.t!=='2020-06-01');
const medianSeries=buildSourceCoverage({symbols:{},context:{CPIAUCSL:{rows:medianRows}},cutoff:'2026-01-01'}).context.find(s=>s.id==='CPIAUCSL');
assert.equal(medianSeries.median10y,251.5,'an even 120-observation sample averages the two middle values');
const early='2026-10-23T20:12:00Z',late='2026-10-23T20:16:00Z';
const provisional=await refreshHistoricalSourceCache({builtAtIso:early,loadMarket:async()=>bars});
assert.equal(provisional.symbols.SPY.at(-1).t,'2026-10-22');
assert.equal(provisional.records.SPY.confirmedThrough,'2026-10-22');
const retained=await refreshHistoricalSourceCache({previous:provisional,builtAtIso:now});
assert.equal(retained.symbols.SPY.at(-1).t,'2026-10-22','later wall clock cannot promote an unconfirmed tail');
assert.equal(retained.records.SPY.lastSuccessAt,early,'reusing a cache preserves the actual successful source check');
const repaired=await refreshHistoricalSourceCache({previous:provisional,builtAtIso:late,loadMarket:async()=>bars});
assert.equal(repaired.cost.requestsThisRun,22,'a newly completed session permits a same-day source check (17 ETFs + 5 event-study markets)');
assert.equal(repaired.symbols.SPY.at(-1).t,'2026-10-23'); assert.equal(repaired.records.SPY.collectedAtIso,late);
const failedConfirmation=await refreshHistoricalSourceCache({previous:provisional,builtAtIso:late,loadMarket:async()=>{throw Error('offline');}});
assert.equal(failedConfirmation.symbols.SPY.at(-1).t,'2026-10-22'); assert.equal(failedConfirmation.records.SPY.lastSuccessAt,early);
assert.deepEqual(confirmedMarketBars(bars,{lastSuccessAt:now,existingCache:true},1),[],'unverified legacy core reuse requires a fresh download');
const legacy=await refreshHistoricalSourceCache({previous:{version:1,symbols:{SPY:bars},records:{SPY:{lastSuccessAt:now,existingCache:true}}},builtAtIso:now});
assert.deepEqual(legacy.symbols.SPY,[]); assert.equal(legacy.records.SPY.lastSuccessAt,null,'migration cannot describe unverified core reuse as a successful source download');
assert.deepEqual(confirmedMarketBars(bars,{collectedAtIso:early,confirmedThrough:'2026-10-23'},2),[],'a confirmation date cannot exceed the source collection cutoff');
const recovered=buildHistoricalData({symbols:{SPY:bars.slice(-100)},sourceCache:cache,builtAtIso:now});
assert.equal(recovered.indexes.SPY.sessions,bars.length,'the complete confirmed fallback wins over a short core history');
assert.equal(buildHistoricalData({symbols:{SPY:[]},sourceCache:cache,builtAtIso:now}).indexes.SPY.sessions,bars.length);
const payload=buildHistoricalData({symbols:{SPY:bars},builtAtIso:now}),packed=packHistoricalData(payload);
assert.equal(packed.historyEncoding,'shared-observations-v1');
for(const study of packed.indexes.SPY.studies) for(const key of ['20y','10y']) {
  assert.equal(study.ranges[key].years,undefined);
  const restored=study.ranges.all.years.filter(y=>y.year>=study.ranges[key].fromYear);
  assert.deepEqual(restored,payload.indexes.SPY.studies.find(s=>s.id===study.id).ranges[key].years);
}
assert(JSON.stringify(packed).length<JSON.stringify(payload).length);
console.log('Historical source checks passed: ten-year coverage, correct medians, immutable close confirmation, post-close refresh, fallback selection, free-only allowlist, concurrency/budgets, retained-source provenance and lossless payload packing.');

// Data checks: DFF is a seven-day series, so weekend rows are not a date slip;
// an old weekend release date is a warning the study already skips, a modern
// one fails.
{
  const { buildQualityChecks } = await import('../lib/historical-quality.mjs');
  const days = [];
  for (let t = Date.parse('2026-09-01'); t <= Date.parse('2026-10-23'); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  const q = buildQualityChecks({ context: { DFF: { rows: days.map(t => ({ t, v: 4.1 })) }, DGS2: { rows: days.map(t => ({ t, v: 3.9 })) } }, cutoff: '2026-10-23',
    releases: { cpi: { dates: ['1953-05-23', '1990-01-17', '2026-10-14'] }, jobs: { dates: ['1990-01-05', '2024-06-08'] } } });
  const by = id => q.checks.find(c => c.id === id);
  assert.equal(by('fred-DFF').status, 'pass', 'DFF weekend rows are published values');
  assert.equal(by('fred-DGS2').status, 'fail', 'a business-day series with weekend rows still fails');
  assert.equal(by('release-cpi').status, 'warn');
  assert.match(by('release-cpi').detail, /1 dated on weekends \(latest 1953-05-23\); the release study skips them/);
  assert.equal(by('release-jobs').status, 'fail', 'a weekend release date since 2000 is a date slip');
  console.log('Historical data checks passed: seven-day DFF, old vs modern weekend release dates.');
}
