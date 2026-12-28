import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { liquidationTrigger,distanceToLiquidation,liquidationVelocity,assessLiquidationObservation,buildForcedLiquidationPayload,forcedLiquidationContext,mergeLiquidationObservations,liquidationMarketFromChain,LIQUIDATION_KEY } from '../lib/forced-liquidation.mjs';
import { extractLiquidationFiling,resolveCollateralIssuer,liquidationRecentFilings,collectLiquidationSec,secArchiveUrl,LIQUIDATION_SEARCHES,LIQUIDATION_PARSER_VERSION } from '../lib/forced-liquidation-sec.mjs';
import { collectLiquidationMarkets } from './refresh-forced-liquidation.mjs';
import { isPremiumKey,roleClaimForKey } from '../lib/premium-keys.mjs';
import { isBakeOwnedKey } from '../lib/data-ownership.mjs';
import { serveDataKey } from '../lib/data-response.mjs';
import { store } from '../lib/datastore.mjs';
import { signSession } from '../lib/session.mjs';
import { liquidationFixture,liquidationFixtureBase as b,liquidationFixtureNow as now,liquidationFixtureChain } from './fixtures/forced-liquidation.mjs';
import { buildTopPicks,scoreAllTickers,buildGradesIndex,buildThesisUserMessage,publicChainFilePayload,thesisDecisionGuardSig } from './build.mjs';
import { renderAppJs } from './render/app-js.mjs';

let checks=0;
const eq=(a,e,msg)=>{assert.deepEqual(a,e,msg);checks++;};
const ok=(v,msg)=>{assert(v,msg);checks++;};
eq(liquidationTrigger(100e6,10e6,.5),20);
for(const [d,n,m] of [[0,1,.5],[1,0,.5],[1,1,0],[1,1,1],[1,1,-.5],[null,1,.5],[1,NaN,.5],[1,1,Infinity],['100',10,.5]])eq(liquidationTrigger(d,n,m),null);
eq(distanceToLiquidation(25,20),20);eq(distanceToLiquidation(10,20),-100);eq(distanceToLiquidation(0,20),null);
const fixture=liquidationFixture(),row=fixture.payload.rows.find(r=>r.symbol==='ATLS');
eq(row.triggerPrice,20);ok(Math.abs(row.distancePct-100/11)<1e-10);eq(row.vetoLong,true);eq(row.velocity.collateralTopUp,true);eq(row.pledgedToAdvPct,500);eq(row.pledgedToFloatPct,20);
eq(fixture.payload.rows.find(r=>r.symbol==='SCEN').triggerPrice,null);eq(fixture.payload.rows.find(r=>r.symbol==='SCEN').vetoLong,false);
const market=liquidationMarketFromChain(liquidationFixtureChain(),now), assess=(change={},m=market)=>assessLiquidationObservation({...b,...change},{market:m,now,scanHealthy:true});
for(const change of [{principalBasis:'capacity'},{principalBorrowed:null},{sharesPledged:null},{shareBasis:'incremental-only'},{issuerVerified:false},{splitUnresolved:true}]){eq(assess(change).triggerPrice,null);eq(assess(change).vetoLong,false);}
eq(assess({maintenanceLtv:null}).scenarios.length,3);eq(assess({collateralBasis:'mixed'}).scenarios.length,0);eq(assess({collateralBasis:'unspecified'}).triggerPrice,null);
eq(assess({}, {...market,quoteAsOf:null}).distancePct,null);eq(assess({}, {...market,quoteAsOf:'2026-10-18T20:00:00Z'}).vetoLong,false);
eq(assess({}, {...market,quoteAsOf:'2026-10-26T20:00:00Z'}).vetoLong,false);
for(const price of [null,undefined,0,-1,NaN,Infinity]){const unknown=assess({}, {...market,price});eq(unknown.engineEligible,false);eq(unknown.state,'stale-quote');eq(unknown.distancePct,null,'missing price is not a modeled breach');}
eq(assess({asOfDate:'2026-01-01'}).vetoLong,false);eq(assess({asOfDate:'2024-01-01'}).state,'stale');eq(assess({asOfDate:null}).vetoLong,false);
eq(assess({sharesPledged:400000},market).liquidityWarning,false);eq(assess({sharesPledged:400001},market).liquidityWarning,true);
eq(liquidationVelocity({...b,facilityKey:'different',asOfDate:'2026-09-01'},b),null);
eq(liquidationVelocity({...b,asOfDate:'2026-09-01',splitUnresolved:true},b),null);
eq(liquidationVelocity({...b,asOfDate:'2026-09-01',principalBorrowed:null},b),null);
eq(liquidationVelocity({...b,asOfDate:'2026-10-24'},b),null);
eq(mergeLiquidationObservations([b],[b]).length,1);
const built=observations=>buildForcedLiquidationPayload({observations,chains:fixture.chains,coverage:fixture.coverage,builtAtIso:now});
eq(built([b,{...b,accessionNumber:'0000000001-26-000002',asOfDate:'2026-10-24',filingDate:'2026-10-24',status:'released'}]).rows[0].vetoLong,false);
eq(built([b,{...b,accessionNumber:'0000000001-26-000002',facilityKey:'second-loan'}]).rows.length,2);
eq(built([b,{...b,accessionNumber:'0000000001-26-000002',filingDate:'2027-01-01'}]).rows.length,1);
const forged={...fixture.payload,rows:[{...row,vetoLong:true,engineEligible:true}],coverage:{status:'unavailable',lastSuccessAt:now}};
eq(forcedLiquidationContext(forged,'ATLS',fixture.chains.ATLS,now).vetoLong,false,'persisted eligibility cannot override source state');
eq(forcedLiquidationContext(fixture.payload,'ATLS',liquidationFixtureChain(100),now).vetoLong,false,'decision uses the new quote');
eq(forcedLiquidationContext(fixture.payload,'ATLS',fixture.chains.ATLS,'2027-01-01T20:00:00Z').vetoLong,false,'old payload cannot stay eligible');
const intraday={...fixture.chains.ATLS,_bars:[...fixture.chains.ATLS._bars,{t:'2026-10-25',v:100000000}]};
eq(liquidationMarketFromChain(intraday,now).averageDailyVolume,2000000,'unfinished bar excluded');
const persisted=publicChainFilePayload(fixture.chains.ATLS);eq(liquidationMarketFromChain(persisted,now).averageDailyVolume,2000000,'regen uses the same persisted volume series');

const filing={accessionNumber:b.accessionNumber,filingDate:b.filingDate,url:b.url,form:'4',cik:'1'}, issuer={symbol:b.symbol,company:b.company,issuerVerified:true};
const parse=t=>extractLiquidationFiling('<html><p>'+t+'</p></html>',filing,issuer);
const explicit=parse(b.excerpt.replace('SYNTHETIC TEST DATA. ',''))[0];
eq(explicit.principalBorrowed,100e6);eq(explicit.sharesPledged,10e6);eq(explicit.maintenanceLtv,.5);eq(explicit.asOfDate,'2026-10-23');ok(explicit.facilityKey);
eq(parse('100,000 shares are pledged to secure a credit facility of $50 million.')[0].principalBorrowed,null,'facility capacity is not outstanding debt');
eq(parse('1,000 shares are pledged; outstanding principal of $10 million; outstanding principal of $30 million.')[0].principalBorrowed,null,'ambiguous amounts remain unresolved');
eq(parse('1,000 shares are pledged; maintenance equity margin requirement of 25%.')[0].maintenanceLtv,.75);
eq(parse('1,000 shares are pledged; initial LTV is 50%.')[0].maintenanceLtv,null,'initial LTV is not maintenance LTV');
eq(parse('Our policy prohibits pledging shares.').length,0);
eq(parse('No shares were pledged in a margin account.').length,0);
eq(parse('For example, 100,000 shares are pledged for a hypothetical loan.').length,0);
eq(parse('The borrower pledged an additional 1,000,000 shares as collateral.')[0].sharesPledged,null,'incremental shares are not the facility total');
eq(parse('The company issued secured notes to fund operations.')[0].kind,'debt-context');
eq(parse('Our shares of subsidiaries are pledged as collateral.')[0].issuerVerified,false,'subsidiary stock is not necessarily listed-parent stock');
eq(parse('No Award or other right or interest of a Participant under the Plan shall be pledged, encumbered, or hypothecated to any party.').length,0,'real proxy prohibition language is not an active pledge');
eq(parse('If so, the third party may use shares of Common Stock pledged by the Selling Stockholders or borrowed from others to settle those sales.').length,0,'prospectus permission is not a disclosed pledge');
eq(parse('By: CLO Management LLC, its collateral manager').length,0,'collateral-manager signature is not debt issuance evidence');
eq(parse('None of the shares reflected in the table below have been pledged as security.').length,0,'explicit absence is not a pledge');
eq(parse('Our pledging policy monitors each director who has pledged shares and confirms compliance.').length,0,'policy monitoring is not a separate pledged position');
const proxy='<html><p>The following table shows beneficial ownership as of October 23, 2026.</p><p>First Holder (2)</p><p>(2)</p><p>Includes 1,000,000 shares pledged as collateral.</p></html>';
const proxyRows=extractLiquidationFiling(proxy,{...filing,form:'DEF 14A'},issuer);
eq(proxyRows[0].borrower,'First Holder');eq(proxyRows[0].asOfDate,'2026-10-23','linked proxy footnote inherits its ownership-table date');
eq(assess({borrower:null}).vetoLong,false);
eq(assess({}, {...market,price:23.5295}).vetoLong,false,'raw distance above 15% is not rounded into a veto');
eq(assess({}, {...market,price:23.5294}).vetoLong,true);
eq(assess({currency:'EUR'}).triggerPrice,null);
const released=parse('Borrower: Anchor Holdings; Facility ID: margin-2025; As of October 24, 2026, the shares previously pledged as collateral have been released.')[0];
eq(released.status,'released');eq(released.kind,'equity-pledge');
eq(parse('Borrower: Anchor Holdings; Facility ID: margin-2025; The shares are no longer pledged as collateral.')[0].status,'released');
const directory={0:{ticker:'ADUR',title:'Aduro Clean Technologies Inc.',cik_str:1863934},1:{ticker:'PARENT',title:'Reporting Parent',cik_str:999}};
const xml='<edgarSubmission><issuerInfo><issuerCIK>0001863934</issuerCIK></issuerInfo><reportingPersonCIK>999</reportingPersonCIK><reportingPersonName>Holder Name</reportingPersonName><footnote>500,000 Shares were pledged as collateral.</footnote></edgarSubmission>';
eq(resolveCollateralIssuer(xml,{...filing,cik:'999',form:'SCHEDULE 13D/A'},directory).symbol,'ADUR','resolve collateral issuer rather than reporting-person CIK');
eq(extractLiquidationFiling(xml,filing,issuer)[0].borrower,'Holder Name');
eq(extractLiquidationFiling(xml,filing,issuer)[0].sharesPledged,500000);
eq(secArchiveUrl('1',b.accessionNumber,'../../private.env'),null);ok(secArchiveUrl('1',b.accessionNumber,'xslF345X05/primary_doc.xml')?.endsWith('/primary_doc.xml'));
eq(liquidationRecentFilings({filings:{recent:{form:['DEF 14A','424B5','10-K','4'],filingDate:['2026-10-01','2026-10-01','2026-10-01','2024-01-01'],accessionNumber:Array(4).fill(b.accessionNumber),primaryDocument:Array(4).fill('doc.htm')}}},'1','2026-01-01').length,3);
const response=value=>({ok:true,status:200,headers:new Headers(),json:async()=>value,text:async()=>value});
let calls=0;
const fetchImpl=async url=>{calls++;if(url.includes('company_tickers'))return response({0:{ticker:'ATLS',title:b.company,cik_str:1}});if(url.includes('search-index'))return response({hits:{total:{value:0},hits:[]}});if(url.includes('/submissions/'))return response({filings:{recent:{form:['DEF 14A'],filingDate:['2026-10-23'],accessionNumber:[b.accessionNumber],primaryDocument:['doc.htm']}}});return response('<html><p>'+b.excerpt+'</p></html>');};
const collected=await collectLiquidationSec({universe:['ATLS'],now,fetchImpl,delayMs:0});eq(collected.coverage.status,'ok');eq(collected.observations.length,1);eq(collected.coverage.requestsThisRun,calls);
// A search that answers HTTP 500 once is asked again; one that keeps failing
// still leaves the scan partial, and a 4xx is not asked twice (2026-12-28).
const flaky=(status,times)=>{let left=times,n=0;return {count:()=>n,fetchImpl:async url=>{if(url.includes('search-index')){n++;if(left-->0)return {...response(null),ok:false,status};}return fetchImpl(url);}};};
const scan=f=>collectLiquidationSec({universe:['ATLS'],now,fetchImpl:f.fetchImpl,delayMs:0});
const steady=flaky(500,0);await scan(steady);
const once=flaky(500,1),onceScan=await scan(once);eq(onceScan.coverage.status,'ok','one passing 500 does not leave the scan partial');eq(onceScan.coverage.retriesThisRun,1);eq(once.count(),steady.count()+1);
const twice=flaky(500,2),twiceScan=await scan(twice);eq(twiceScan.coverage.status,'partial');ok(twiceScan.coverage.errors.some(e=>/SEC HTTP 500/.test(e.message)));eq(twice.count(),steady.count()+1,'asked once more, not forever');
const refused=flaky(403,1),refusedScan=await scan(refused);eq(refusedScan.coverage.retriesThisRun,0);eq(refusedScan.coverage.status,'partial');
// EDGAR fails a different search on every build, so a day's scans add up
// (2026-12-28): a search that answered an earlier scan of the same US Eastern
// day may fail now, one with no answer today keeps the scan partial.
eq(LIQUIDATION_SEARCHES.length,8);eq(new Set(LIQUIDATION_SEARCHES.map(x=>x.id)).size,8);eq(new Set(LIQUIDATION_SEARCHES.map(x=>x.forms)).size,8);
const [firstSearch,secondSearch]=LIQUIDATION_SEARCHES;
const dayScan=async({prior=null,at,down=[],universe=['ATLS'],hits={},...options})=>{
  const asked=[];
  const result=await collectLiquidationSec({prior:prior&&{version:1,...prior},universe,now:at,delayMs:0,...options,fetchImpl:async url=>{
    if(!url.includes('search-index'))return fetchImpl(url);
    const forms=new URL(url).searchParams.get('forms');if(asked.at(-1)!==forms)asked.push(forms);
    if(down.includes(forms))return {...response(null),ok:false,status:500};
    return hits[forms]?response({hits:{total:{value:1},hits:[hits[forms]]}}):fetchImpl(url);
  }});
  return {...result,asked};
};
const morning='2026-10-26T14:00:00.000Z',midday='2026-10-26T16:00:00.000Z',lateEt='2026-10-27T03:30:00.000Z',nextDay='2026-10-27T14:00:00.000Z';
const scanA=await dayScan({at:morning,down:[firstSearch.forms]});
eq(scanA.coverage.status,'partial','a search with no answer today leaves the scan partial');eq(scanA.coverage.lastSuccessAt,null);eq(Object.keys(scanA.coverage.searchedAt).length,7);eq(scanA.coverage.searchedAt[firstSearch.id],undefined);
const late={_id:'0000000001-26-000099:doc.htm',_source:{adsh:'0000000001-26-000099',form:'DEF 14A',file_date:'2026-10-26',ciks:['0000000001']}};
const scanB=await dayScan({prior:scanA,at:midday,down:[secondSearch.forms],hits:{'DEF 14A,DEFA14A':late}});
eq(scanB.coverage.status,'ok','the two scans together answered every search');eq(scanB.asked.length,8,'every search is asked again');
eq(scanB.coverage.lastSuccessAt,morning,'a scan completed over two builds is as old as its oldest search');eq(scanB.coverage.errors.length,0);eq(scanB.coverage.coveredSearches.length,1);eq(scanB.coverage.coveredSearches[0].answeredAt,morning);
ok(scanB.coverage.inspected['0000000001-26-000099:https://www.sec.gov/Archives/edgar/data/1/000000000126000099/doc.htm'],'a filing that arrives after the first answer is still read');
eq((await dayScan({prior:scanB,at:'2026-10-26T20:10:00.000Z'})).coverage.requestsThisRun,0,'a complete scan is reused');
eq((await dayScan({prior:scanB,at:'2026-10-27T07:59:00.000Z'})).coverage.requestsThisRun,0,'reused until its oldest answer is 18 hours old');
eq((await dayScan({prior:scanB,at:'2026-10-27T08:00:00.000Z'})).asked.length,8,'read again once its oldest answer is 18 hours old');
const scanC=await dayScan({prior:scanA,at:midday,down:[firstSearch.forms]});eq(scanC.coverage.status,'partial','a search that never answers is never ok');eq(scanC.coverage.lastSuccessAt,null);
eq((await dayScan({prior:scanA,at:lateEt,down:[secondSearch.forms]})).coverage.status,'ok','the day is the US Eastern one, not UTC');
const reset=await dayScan({prior:scanA,at:nextDay,down:[secondSearch.forms]});eq(reset.coverage.status,'partial',"yesterday's answers do not count");eq(Object.keys(reset.coverage.searchedAt).length,7);
eq((await dayScan({prior:scanA,at:midday,down:[secondSearch.forms],universe:['ATLS','OTHR']})).coverage.status,'partial','a changed stock list starts over');
eq((await dayScan({prior:{...scanA,coverage:{...scanA.coverage,parserVersion:LIQUIDATION_PARSER_VERSION-1}},at:midday,down:[secondSearch.forms]})).coverage.status,'partial','a changed parser starts over');
eq((await dayScan({prior:{...scanA,coverage:{...scanA.coverage,searchedAt:{...scanA.coverage.searchedAt,[secondSearch.id]:'2026-10-26T18:00:00.000Z'}}},at:midday,down:[secondSearch.forms]})).coverage.status,'partial','a time ahead of the scan does not count');
eq((await dayScan({prior:{...scanA,coverage:{...scanA.coverage,searchedAt:undefined}},at:midday,down:[secondSearch.forms]})).coverage.status,'partial','a file saved before the change starts over');
const lastSearch=LIQUIDATION_SEARCHES.at(-1),lastMissing=await dayScan({at:morning,down:[lastSearch.forms]});
eq((await dayScan({prior:lastMissing,at:midday,maxRequests:2})).asked[0],lastSearch.forms,'a search with no answer today goes first');
const cut=await dayScan({at:morning,maxRequests:5});eq(cut.coverage.status,'partial','a search the budget never reached is not an answer');eq(Object.keys(cut.coverage.searchedAt).length,4);eq(cut.coverage.requestsThisRun,5);
// The Top Picks check that reads the scan stays off until every search has
// answered, and its three-day limit is unchanged.
const healthy=(coverage,at)=>buildForcedLiquidationPayload({observations:[],coverage,builtAtIso:at}).coverage.scanHealthy;
eq(healthy(scanA.coverage,morning),false);eq(healthy(scanC.coverage,midday),false);eq(healthy(scanB.coverage,midday),true);eq(healthy(scanB.coverage,'2026-10-29T14:30:00.000Z'),false);
const cached=await collectLiquidationSec({prior:{version:1,...collected},universe:['ATLS'],now,fetchImpl:()=>{throw new Error('unexpected fetch');},delayMs:0});eq(cached.coverage.requestsThisRun,0);
const failed=await collectLiquidationSec({prior:fixture.payload,universe:Object.keys(fixture.chains),now:'2026-10-27T20:00:00Z',fetchImpl:async()=>{throw new Error('offline');},delayMs:0});eq(failed.coverage.status,'unavailable');eq(failed.observations.length,fixture.observations.length);eq(failed.coverage.lastSuccessAt,now);
const marketFallback=await collectLiquidationMarkets({observations:[b],previous:{ATLS:market},quoteClient:{quote:async()=>{throw new Error('quote unavailable');},chart:async()=>({quotes:[]}),quoteSummary:async()=>({})},now});eq(marketFallback.markets.ATLS.quoteAsOf,market.quoteAsOf);eq(marketFallback.coverage.errors.length,1);

const scoreInput=structuredClone(fixture.chains);
const scored=scoreAllTickers(scoreInput,[],null,null,null,null,{builtAtIso:now,forcedLiquidation:fixture.payload});
const r=scored.scored.find(r=>r.sym==='ATLS');ok(r.forcedLiquidation?.vetoLong);
eq(JSON.stringify(scoreInput.ATLS).includes('forcedLiquidation'),false,'private research is not added to public ticker data');
const grades=buildGradesIndex(fixture.chains,[],null,null,null,null,{builtAtIso:now,forcedLiquidation:fixture.payload});eq('forcedLiquidation' in grades.ATLS,false);
const strong={...r,total:20,preRegimeTotal:20,side:'call'};
const picks=buildTopPicks({},[],null,null,null,null,0.04,{builtAtIso:now,preScored:{...scored,scored:[strong]}});
eq(picks.length,0);eq(picks.rosterMeta.collateralGated,['ATLS']);ok(picks.rosterMeta.forcedLiquidationWatch.length);
ok(buildThesisUserMessage(r,'put',null).includes('SEC COLLATERAL RESEARCH'));
ok(thesisDecisionGuardSig(r,'put','stock',null)!==thesisDecisionGuardSig({...r,forcedLiquidation:null},'put','stock',null),'new collateral evidence invalidates a material thesis-cache reuse');
eq(buildTopPicks({},[],null,null,null,null,0.04,{builtAtIso:now}).length,0,'research does not invent a trade');
new vm.Script(renderAppJs({}));checks++;
eq(isPremiumKey(LIQUIDATION_KEY),true);eq(roleClaimForKey(LIQUIDATION_KEY),['tr','tp']);eq(isBakeOwnedKey(LIQUIDATION_KEY),true);
const oldEnv={enabled:process.env.PRIVATE_DATA_ENABLED,secret:process.env.SESSION_SECRET},originalGet=store.get;let reads=0;
process.env.PRIVATE_DATA_ENABLED='1';process.env.SESSION_SECRET='synthetic-collateral-smoke-secret-not-a-real-key';
store.get=async()=>{reads++;return JSON.stringify(fixture.payload);};
const res=()=>({headers:{},setHeader(k,v){this.headers[k]=v;},status(code){this.statusCode=code;return this;},json(v){this.body=v;return this;},send(v){this.body=v;return this;},end(v){this.body=v;return this;}});
try {
  for(const claims of [null,{tr:false,tp:false},{tr:true,tp:false},{tr:false,tp:true}]) {
    const cookie=claims?'stonks_session='+await signSession({sub:'test',...claims}):'';
    const result=res();await serveDataKey({headers:{cookie}},result,LIQUIDATION_KEY);eq(result.statusCode,401);eq(result.headers['Cache-Control'],'private, no-store');
  }
  eq(reads,0,'unauthorized requests never reach storage');
  const cookie='stonks_session='+await signSession({sub:'test',tr:true,tp:true}),result=res();await serveDataKey({headers:{cookie}},result,LIQUIDATION_KEY);eq(result.statusCode,200);eq(reads,1);eq(result.headers['Cache-Control'],'private, no-store');
} finally {store.get=originalGet;for(const [k,v] of [['PRIVATE_DATA_ENABLED',oldEnv.enabled],['SESSION_SECRET',oldEnv.secret]])if(v==null)delete process.env[k];else process.env[k]=v;}
for(const file of ['scripts/build.mjs','scripts/regen-picks.mjs','lib/premium-keys.mjs','scripts/verify-data-freshness.mjs'])ok((await readFile(new URL('../'+file,import.meta.url),'utf8')).includes(file.endsWith('premium-keys.mjs')||file.endsWith('verify-data-freshness.mjs')?'forced-liquidation.json':'forcedLiquidation'),'wired into '+file);
console.log(`Forced Liquidation Tracker: ${checks} checks passed, including SEC extraction, missing terms, outage retention, formula, volume, decision-time reassessment, Top Picks gates and actual Owner authorization.`);
