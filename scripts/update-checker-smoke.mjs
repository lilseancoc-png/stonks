import { describeUpdateFeature } from '../lib/update-checker-catalog.mjs';
import { publicChainFilePayload } from './build.mjs';
import { publishedTickerError } from '../lib/published-ticker-contract.mjs';
import assert from 'node:assert/strict';
import { readFile,readdir } from 'node:fs/promises';
import vm from 'node:vm';
import { cancelledByDesign,UPDATE_FEATURES,UPDATE_STATUS_KEY,MONITORED_WORKFLOWS,inspectFeature,summarizeWorkflowRun,mergeWorkflowReports,assessWorkflows,expectedBuildSlot,heartbeatLimitMinutes,inspectPublishedFeatures,checkFeatureCadence } from '../lib/update-checker.mjs';
import { inspectWorkflowLog,scanPublishedArtifacts,DIAGNOSTICS_VERSION } from '../lib/update-checker-diagnostics.mjs';
import { handleUpdateChecker } from '../lib/update-checker-http.mjs';
import { collectUpdateStatus,RESCAN_PER_PASS,stockDeploymentStatus } from './collect-update-status.mjs';
import { signSession,SESSION_COOKIE } from '../lib/session.mjs';
import handler from '../api/auth/[action].js';
import { serveDataKey } from '../lib/data-response.mjs';
import { renderAppJs } from './render/app-js.mjs';
import { SITE_SECTIONS } from './render/site-map.mjs';
import { OWNER_PAGE_IDS } from '../lib/owner-access-policy.mjs';
import { SOURCE_KEYS } from '../lib/site-catalog/feature-sources.mjs';
import { fixtureRun,fixtureReport,fixtureArtifacts,healthyPayload,CHECKER_REPO as repo,CHECKER_FIXTURE_TIME as clock } from './fixtures/update-checker.mjs';
const now=Date.parse(clock),failed=fixtureRun(),fail=summarizeWorkflowRun(failed.run,failed.jobs,repo);
assert.equal(fail.siteBuild,'skipped');assert.equal(fail.publication,'skipped');assert.equal(fail.failures[0].steps[0],'Verify party control history');
assert.equal(summarizeWorkflowRun({...failed.run,head_branch:'other'},failed.jobs,repo),null);
assert.equal(summarizeWorkflowRun({...failed.run,head_repository:{full_name:'fork/stonks'}},failed.jobs,repo),null);
const report=fixtureReport(),healthy=fixtureReport(true);
const transcript=fixtureRun({id:11,conclusion:'success',jobs:[{name:'build',conclusion:'skipped'}],created:'2026-10-30T23:00:00Z'});
let merged=mergeWorkflowReports(report,[summarizeWorkflowRun(transcript.run,transcript.jobs,repo)],clock);
assert.equal(assessWorkflows(merged,now).status,'failed','router success cannot hide full failure');
assert.equal(assessWorkflows(healthy,now).status,'available','Friday close satisfies weekend');
assert.deepEqual(mergeWorkflowReports(merged,merged.runs,clock),merged,'idempotent');
{ // 2026-12-08: the engines clock cancels its own sleeping run on every hand-off (cancel-in-progress).
  const at=(m)=>new Date(now-m*60000).toISOString();
  const mk=(id,path,conclusion,created)=>{const f=fixtureRun({id,path,conclusion,created,jobs:[{id:id*10,name:'clock',status:'completed',conclusion,steps:[]}]});return {...summarizeWorkflowRun(f.run,f.jobs,repo),logsChecked:true,diagnosticsVersion:DIAGNOSTICS_VERSION};};
  const ok=mergeWorkflowReports(healthy,[mk(901,'engines-clock.yml','success',at(240)),mk(902,'engines-clock.yml','cancelled',at(120)),mk(903,'engines-clock.yml','cancelled',at(60))],clock);
  const a=assessWorkflows(ok,now);assert.equal(a.status,'available','a cancelled engines-clock hand-off is not a failure');
  assert.equal(a.workflows.find(w=>w.path==='engines-clock.yml').latestCompleted.conclusion,'success','its latest result skips the cancelled hand-offs');
  const many=mergeWorkflowReports(healthy,[mk(910,'engines-clock.yml','success',at(600)),...Array.from({length:10},(_,i)=>mk(911+i,'engines-clock.yml','cancelled',at(500-i*30)))],clock);
  assert(many.runs.some(r=>r.id===910),'the newest real result is kept past eight cancelled hand-offs');
  assert.equal(assessWorkflows(many,now).status,'available');
  const bad=mergeWorkflowReports(healthy,[mk(920,'engines-clock.yml','failure',at(120)),mk(921,'engines-clock.yml','cancelled',at(60))],clock);
  assert.equal(assessWorkflows(bad,now).status,'failed','a real engines-clock failure still shows behind a cancelled hand-off');
  const other=mergeWorkflowReports(healthy,[mk(930,'unusual-flow.yml','cancelled',at(30))],clock);
  assert.equal(assessWorkflows(other,now).status,'failed','a cancelled run of any other workflow still counts');
}
const retry={...healthy.runs[0],attempt:2};merged=mergeWorkflowReports(report,[retry],clock);
assert.equal(mergeWorkflowReports(merged,[fail],clock).runs[0].attempt,2,'old retry cannot regress');
assert.equal(assessWorkflows(null,now).status,'unknown');
assert.equal(assessWorkflows({...healthy,checkedAt:'2026-11-01T17:00:00Z'},now).status,'available','a quiet weekend afternoon is not a missed heartbeat');
assert.equal(assessWorkflows({...healthy,checkedAt:'2026-11-01T06:30:00Z'},now).status,'stale','12-hour heartbeat outside market hours');
assert.equal(heartbeatLimitMinutes(Date.parse('2026-11-02T17:00:00Z')),90,'90-minute heartbeat during a trading day');
assert.equal(heartbeatLimitMinutes(Date.parse('2026-11-03T08:00:00Z')),720,'overnight uses the long window');
assert.equal(heartbeatLimitMinutes(Date.parse('2026-11-26T17:00:00Z')),720,'market holiday uses the long window');
assert.deepEqual(expectedBuildSlot(Date.parse('2026-11-02T15:50:00Z')),{date:'2026-11-02',minute:600},'winter-time due slot');
assert.deepEqual(expectedBuildSlot(Date.parse('2026-10-30T14:50:00Z')),{date:'2026-10-30',minute:600},'summer-time due slot');
// No 15:30 ET build runs after an early close (December 24, 2026).
assert.deepEqual(expectedBuildSlot(Date.parse('2026-12-24T21:50:00Z'),[660,930]),{date:'2026-12-24',minute:660},'early close: the 15:30 build is not expected');
assert.deepEqual(expectedBuildSlot(Date.parse('2026-12-28T15:00:00Z'),[660,930]),{date:'2026-12-24',minute:660},'nor the next trading morning');
assert.deepEqual(expectedBuildSlot(Date.parse('2026-12-23T21:50:00Z'),[660,930]),{date:'2026-12-23',minute:930},'a full day still expects it');
assert.equal(assessWorkflows(healthy,Date.parse('2026-11-02T15:50:00Z')).status,'overdue','missing morning dispatch detected before end of day');
const active={...healthy.runs[0],id:20,status:'in_progress',conclusion:'pending',startedAt:'2026-11-01T15:00:00Z'};
assert.equal(assessWorkflows({...healthy,runs:[active,...healthy.runs]},now).status,'stuck');
assert.notEqual(assessWorkflows({...healthy,runs:[{...active,id:21,workflow:'sports-sunday.yml'},...healthy.runs]},now).status,'stuck','the Sunday keeper sleeps for hours by design');
assert.equal(cancelledByDesign('sports-sunday.yml','cancelled'),true,'replaced Sunday triggers are cancelled by design');
assert.equal(assessWorkflows({...healthy,deployment:{state:'error'}},now).status,'deployment');
assert.equal(assessWorkflows({...healthy,runs:[{...healthy.runs[0],logsChecked:false}]},now).status,'unknown');
assert.equal(assessWorkflows({...healthy,runs:[{...healthy.runs[0],diagnostics:inspectWorkflowLog('AI health: DOWN')}]},now).status,'degraded');
const spec=UPDATE_FEATURES.find(f=>f.id==='heatmap');
assert.equal(inspectFeature(spec,healthyPayload(spec),now).status,'available');
assert.equal(inspectFeature(spec,{builtAtIso:clock,tickers:'bad'},now).status,'invalid');
assert.equal(inspectFeature(spec,null,now).status,'missing');
assert.equal(inspectFeature(spec,{tickers:[]},now).status,'undated');
// prediction-odds.json, ai-disruption.json and quant-labs.json stamp `builtAt` (2026-11-20).
for(const id of ['prediction-markets','ai-disruption','quant-labs']){const f=UPDATE_FEATURES.find(x=>x.id===id);const p=healthyPayload(f);delete p.builtAtIso;p.builtAt=clock;assert.equal(inspectFeature(f,p,now).status,'available',id);}
assert.equal(inspectFeature(spec,{tickers:[],builtAtIso:'2026-10-01T00:00:00Z'},now).status,'stale');
assert.equal(inspectFeature(spec,{tickers:[],builtAtIso:'2026-11-02T00:00:00Z'},now).status,'invalid');
assert.equal(inspectFeature(spec,{tickers:[],builtAtIso:clock,coverage:{complete:false}},now).status,'degraded');
const calendar=UPDATE_FEATURES.find(f=>f.id==='calendar');assert.equal(inspectFeature(calendar,{events:[],builtAtIso:clock,coverage:{officialSources:{bls:false}}},now).status,'degraded','fresh output cannot hide a failed official feed');
const brief=UPDATE_FEATURES.find(f=>f.id==='brief');
assert.equal(inspectFeature(brief,{builtAtIso:clock,current:{generatedAtIso:'2026-10-01T00:00:00Z'}},now).status,'stale','fresh wrapper cannot hide old narrative');
const desk=UPDATE_FEATURES.find(f=>f.id==='grade'),deskPayload={grades:{},builtAtIso:'2026-10-29T20:10:00Z'};
const desks=await checkFeatureCadence([inspectFeature(desk,deskPayload,now)],new Map([[desk.key,Promise.resolve({payload:deskPayload})]]),healthy,now);assert.equal(desks[0].status,'stale','one omitted desk detected inside a green build');
const sensitive='secret-token-123';const diagnostic=inspectWorkflowLog('AI health: DOWN '+sensitive+'\nReferenceError: '+sensitive+'\n##[error]bad');
assert.equal(diagnostic.findings.length,3);assert(!JSON.stringify(diagnostic).includes(sensitive),'raw logs and secrets never persisted');
assert.equal(inspectWorkflowLog('AI health: OK\nno matches (normal empty result)').findings.length,0);
for (const line of ['Data freshness: FAIL (owner)','Pre-AI freshness gate failed; skipping paid AI','refusing to publish stale data']) assert.deepEqual(inspectWorkflowLog(line).findings.map(f=>f.kind),['publication'],'a real publication failure is flagged: '+line);
for (const line of ['WARN data.freshness pages=62 fail=0 warn=1','PASS data.freshness pages=63 fail: 0','Data freshness: PASS (bake)']) assert.equal(inspectWorkflowLog(line).findings.length,0,'a count or a pass is not a publication failure: '+line);
assert.deepEqual(inspectWorkflowLog('Left out 1 ticker(s) whose input cannot publish; 79 / 80 remain.').findings.map(f=>f.kind),['ticker-left-out'],'a covered stock left out of a build is flagged');
const entries=fixtureArtifacts();let reads=0,writes=0,saved=report;
const store={backend:'r2',async rawGet(key){reads++;return key===UPDATE_STATUS_KEY?Buffer.from(JSON.stringify(saved)):null;},async list(){return [...entries.keys()].map(key=>({key}));},async get(key){reads++;return entries.get(key) || null;},async rawPut(key,bytes){assert.equal(key,UPDATE_STATUS_KEY);writes++;saved=JSON.parse(bytes);},async withLease(_name,fn){return {result:await fn(()=>{})};}};
entries.set('bad-log.json',Buffer.from('{bad'));entries.set('webull-paper-ledger.json',Buffer.from(JSON.stringify({reconciliation:{status:'attention'}})));
const scan=await scanPublishedArtifacts(store,new Map(),now);assert(scan.issues.some(i=>i.key==='bad-log.json'));assert(scan.issues.some(i=>i.key==='webull-paper-ledger.json'));
entries.delete('bad-log.json');entries.delete('webull-paper-ledger.json');
const publicTicker=publicChainFilePayload({spot:100,quoteAsOf:clock,technicals:{},chains:{one:{c:[{}],p:[{}]}},_bars:Array.from({length:30},(_,i)=>({t:new Date(Date.parse('2026-09-01T00:00:00Z')+i*86400000).toISOString().slice(0,10),c:100+i,o:100,h:110,l:90,v:1000}))});
assert(!('_bars' in publicTicker));assert(publicTicker.priceSeries.c.every(Number.isFinite));assert.equal(publishedTickerError(publicTicker),null,'actual public writer shape passes without transient bars');
entries.set('TEST.json',Buffer.from(JSON.stringify(publicTicker)));
let publicScan=await scanPublishedArtifacts(store,new Map(),now);assert(!publicScan.issues.some(i=>i.key==='TEST.json'),'published ticker has no false alarm');
const brokenTicker={...publicTicker,priceSeries:{t:[1],c:[]}};assert(publishedTickerError(brokenTicker));entries.set('TEST.json',Buffer.from(JSON.stringify(brokenTicker)));publicScan=await scanPublishedArtifacts(store,new Map(),now);assert(publicScan.issues.some(i=>i.key==='TEST.json'),'broken stored series is detected');entries.delete('TEST.json');
const manifestSpec=UPDATE_FEATURES.find(f=>f.id==='home');assert.equal(inspectFeature(manifestSpec,{_meta:{dataBuiltAtIso:clock},unusual:{}},now).status,'available','actual manifest sidecar uses provenance; symbol universe stays in the HTML shell');

const featureScan=await inspectPublishedFeatures(store,now);assert.equal(featureScan.length,UPDATE_FEATURES.length);assert(!featureScan.some(f=>['missing','invalid','unavailable','undated','degraded'].includes(f.status)),'every page and its second file are healthy in the fixture');
const makeRes=()=>({statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(value){this.body=value;return this;},end(value){this.body=value;return this;}});
reads=0;
for(const session of [null,{}, {tr:true},{tp:true},{tr:true,tp:false}]){const res=makeRes();await handleUpdateChecker({method:'GET',query:{checker:'status'}},res,{env:{PRIVATE_DATA_ENABLED:'1'},getSession:async()=>session,store});assert.equal(res.statusCode,401);assert.equal(reads,0);assert.equal(res.headers['Cache-Control'],'private, no-store');}
const deps={env:{PRIVATE_DATA_ENABLED:'1'},getSession:async()=>({tr:true,tp:true}),store,now};
for(const query of [{checker:'status',data:'grades.json'},{checker:'summary',lab:'sources'}]){const res=makeRes();await handleUpdateChecker({method:'GET',query},res,deps);assert.equal(res.statusCode,400);}
let res=makeRes();await handleUpdateChecker({method:'POST',query:{checker:'status'}},res,deps);assert.equal(res.statusCode,405);
res=makeRes();await handleUpdateChecker({method:'GET',query:{checker:'status'}},res,deps);assert.equal(res.body.features.length,UPDATE_FEATURES.length);assert.equal(writes,0);
{
  // A shared scan can contain a failed Sports run, a stuck job and findings
  // in addition to a healthy Stocks build. Test both the page and boot badge.
  const retired = { id: 'mcp-sports', label: 'Sports', status: 'down', detail: 'HTTP 402.', httpStatus: 402 };
  const mixed = { ...healthy, runs: [
    { ...fail, workflow: 'nba-prop-research.yml', fullBuild: false },
    { ...active, workflow: 'sports-data.yml', fullBuild: false },
    { ...healthy.runs[0], workflow: 'sports-props.yml', fullBuild: false, diagnostics: inspectWorkflowLog('AI health: DOWN') },
    ...healthy.runs,
  ], endpoints: { rows: [retired, { id: 'home', status: 'up' }], down: 1 },
    siteAlarm: { state: 'down', paused: true, rows: [retired] },
    serverTime: { version: 1, estimate: { usedMin: 10, limitMin: 240 }, days: {
      '2026-10-30': { parts: { 'sports board': [1, 1200], 'site data': [1, 900] } },
    } } };
  const getChecker = async (checker, input) => {
    const out = makeRes();
    const isolated = { ...store, rawGet: async () => Buffer.from(JSON.stringify(input)) };
    await handleUpdateChecker({ method: 'GET', query: { checker } }, out, { ...deps, store: isolated });
    assert.equal(out.statusCode, 200);
    return out.body.monitor;
  };
  assert.equal(assessWorkflows(mixed, now).status, 'failed', 'repository still sees the Sports failure');
  for (const kind of ['summary', 'status']) {
    const monitor = await getChecker(kind, mixed);
    assert.equal(monitor.status, 'available');
    assert(!JSON.stringify(monitor).match(/sports|nba-prop-research/i));
    assert(monitor.workflows.some(row => row.path === 'daily.yml'));
    assert.deepEqual(monitor.stuck, []);
    assert.equal(monitor.endpoints.down, 0);
    assert.equal(monitor.siteAlarm, null);
    assert.equal(monitor.serverTime.usedMin, 10);
    assert.equal(monitor.serverTime.parts[0].part, 'site data');
    assert.equal((await getChecker(kind, report)).status, 'failed', 'Stocks failures still alert');
  }
  const home = { ...retired, id: 'home', label: 'Home', httpStatus: 503, detail: 'HTTP 503.' };
  const down = await getChecker('status', { ...mixed, endpoints: { rows: [home, retired] },
    siteAlarm: { ...mixed.siteAlarm, rows: [home, retired] } });
  assert.equal(down.status, 'endpoint');
  assert.equal(down.siteAlarm.paused, false);
  assert.deepEqual(down.siteAlarm.rows, [home]);
  assert.equal(down.endpoints.down, 1);
}
const old={PRIVATE_DATA_ENABLED:process.env.PRIVATE_DATA_ENABLED,SESSION_SECRET:process.env.SESSION_SECRET};process.env.PRIVATE_DATA_ENABLED='1';process.env.SESSION_SECRET='fixture-update-checker-only';
for(const claims of [null,{sub:'test',tr:true},{sub:'test',tp:true}]){res=makeRes();await handler({method:'GET',query:{action:'me',checker:'status'},headers:{cookie:claims?SESSION_COOKIE+'='+await signSession(claims):''}},res);assert.equal(res.statusCode,401);}
res=makeRes();await serveDataKey({headers:{},query:{}},res,UPDATE_STATUS_KEY);assert.equal(res.statusCode,400);
for(const [k,v]of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
{
  const stock = { context: "Vercel – stonks", state: "failure" };
  const other = { context: "Vercel – mingstreet-sports", state: "success" };
  const legacy = { context: "Vercel", state: "pending" };
  for (const rows of [[stock, other], [other, stock], [legacy, other, stock]]) {
    assert.equal(stockDeploymentStatus(rows), stock);
  }
  assert.equal(stockDeploymentStatus([other]), null);
  assert.equal(stockDeploymentStatus([other, legacy]), null);
  assert.equal(stockDeploymentStatus([legacy]), legacy);
}
const fakeFetch=async url=>{
  if(url.endsWith('/logs'))return {ok:true,text:async()=>('AI health: DOWN '+sensitive)};
  const data=url.includes('/jobs?')?{jobs:failed.jobs,total_count:failed.jobs.length}:url.endsWith('/commits/main')?{sha:'abc'}:url.includes('/status')?{statuses:[{context:'Vercel',state:'success',created_at:clock}]}:{workflow_runs:url.includes('/daily.yml/')?[failed.run]:[]};
  return {ok:true,json:async()=>data};
};
saved=null;
const collected=await collectUpdateStatus({repo,token:'fixture',fetchImpl:fakeFetch,store,now:()=>clock});
assert.equal(collected.features.length,UPDATE_FEATURES.length);assert.equal(collected.artifacts.complete,true);assert.equal(writes,1);assert(collected.runs[0].diagnostics.findings.length);assert(!JSON.stringify(collected).includes(sensitive));
await collectUpdateStatus({repo,token:'fixture',fetchImpl:fakeFetch,store,now:()=>clock,dryRun:true});assert.equal(writes,1);
// Logs past GitHub's retention answer 410 Gone: a known end state, not missing coverage.
const expiredFetch=async url=>url.endsWith('/logs')?{ok:false,status:410}:fakeFetch(url);
const expired=await collectUpdateStatus({repo,token:'fixture',fetchImpl:expiredFetch,store,now:()=>clock,dryRun:true});
assert.equal(expired.runs[0].logsChecked,true);assert(expired.runs[0].diagnostics.expiredJobs>0);assert.equal(expired.runs[0].diagnostics.unavailableJobs,0);
const missing=await collectUpdateStatus({repo,token:'fixture',fetchImpl:async url=>url.endsWith('/logs')?{ok:false,status:500}:fakeFetch(url),store,now:()=>clock,dryRun:true});
assert.equal(missing.runs[0].logsChecked,false,'other log failures stay unverified');
{let flaky=0;const once=await collectUpdateStatus({repo,token:'fixture',fetchImpl:async url=>!url.endsWith('/logs') && flaky++===0?{ok:false,status:502}:fakeFetch(url),store,now:()=>clock,dryRun:true,retryDelayMs:1});assert.equal(flaky>1,true);assert(once,'one GitHub 502 on a metadata read is retried');
let calls=0;await assert.rejects(collectUpdateStatus({repo,token:'fixture',fetchImpl:async()=>{calls++;return {ok:false,status:502};},store,dryRun:true,retryDelayMs:1}),/502/);assert.equal(calls,2,'a second 502 fails: one retry only');
calls=0;await assert.rejects(collectUpdateStatus({repo,token:'fixture',fetchImpl:async()=>{calls++;return {ok:false,status:404};},store,dryRun:true,retryDelayMs:1}),/404/);assert.equal(calls,1,'a 4xx is not retried');}
await assert.rejects(collectUpdateStatus({repo,token:'fixture',fetchImpl:async()=>({ok:false,status:403}),store}),/403/);assert.equal(writes,1);
// The live-site check runs about once an hour (2026-12-22): any run makes one
// once the last is an hour old, not only the :17 scheduled run, which GitHub
// often starts hours late.
{const keep=saved,at0=Date.parse(clock)+60000;let hits=0;const siteFetch=async url=>{if(String(url).startsWith('https://api.github.com/'))return fakeFetch(url);hits++;return {ok:true,status:200,headers:{get:()=>'application/json'},text:async()=>'{}',json:async()=>({}),arrayBuffer:async()=>new ArrayBuffer(0)};};
const runAt=async(min,extra={})=>{hits=0;const t=new Date(at0+min*60000).toISOString();const r=await collectUpdateStatus({repo,token:'fixture',fetchImpl:siteFetch,store,now:()=>t,...extra});return {hits,checkedAt:r.endpoints?.checkedAt,t};};
saved={...keep};delete saved.endpoints;
let r=await runAt(0);assert(r.hits>0 && r.checkedAt===r.t,'no stored check: a run without the probe flag makes one');const first=r.t;
r=await runAt(59);assert.equal(r.hits,0,'under an hour old: not asked again');assert.equal(r.checkedAt,first,'and the last rows are kept with their own time');
r=await runAt(60);assert(r.hits>0 && r.checkedAt===r.t,'an hour old: asked again');
r=await runAt(65,{probe:true});assert(r.hits>0,'the scheduled run always asks');
r=await runAt(500,{dryRun:true});assert.equal(r.hits,0,'a dry run without the flag never asks the site');
saved=keep;writes=1;}
// A run kept from before a log-rule change is read again with the current rule
// (2026-12-04: an audit.yml run kept a "publication" match on "fail=0").
{const prev=JSON.parse(JSON.stringify(saved));const oldRun=fixtureRun({id:4242,path:'audit.yml',conclusion:'success',jobs:[{id:4243,name:'audit',status:'completed',conclusion:'success',steps:[]}],created:'2026-10-30T19:00:00Z'});
prev.runs.push({...summarizeWorkflowRun(oldRun.run,oldRun.jobs,repo),logsChecked:true,diagnosticsVersion:DIAGNOSTICS_VERSION-1,diagnostics:{findings:[{code:'publication',detail:'old rule',count:1}],unavailableJobs:0,expiredJobs:0}});
saved=prev;const asked=[];
const rescanFetch=async url=>{asked.push(url);if(url.endsWith('/actions/runs/4242'))return {ok:true,json:async()=>oldRun.run};if(url.includes('/runs/4242/jobs'))return {ok:true,json:async()=>({jobs:oldRun.jobs,total_count:1})};if(url.endsWith('/jobs/4243/logs'))return {ok:true,text:async()=>'WARN data.freshness pages=63 fail=0 warn=2'};return fakeFetch(url);};
const again=await collectUpdateStatus({repo,token:'fixture',fetchImpl:rescanFetch,store,now:()=>clock});
const row=again.runs.find(r=>r.id===4242);assert(row,'the kept older run stays in the report');assert.equal(row.diagnosticsVersion,DIAGNOSTICS_VERSION);assert.deepEqual(row.diagnostics.findings,[],'the old-rule finding is gone after a re-read');
assert(asked.some(u=>u.endsWith('/actions/runs/4242')));
asked.length=0;await collectUpdateStatus({repo,token:'fixture',fetchImpl:rescanFetch,store,now:()=>clock});assert(!asked.some(u=>u.endsWith('/actions/runs/4242')),'a run read under the current rule is not read again');
assert(RESCAN_PER_PASS>0 && RESCAN_PER_PASS<=20);}
assert.throws(()=>describeUpdateFeature({id:'new-unmapped-feature',label:'New'}),/explicit source/,'future features cannot silently become reference pages');
// Guard coverage against future additions instead of relying on a remembered count.
assert.deepEqual(UPDATE_FEATURES.map(f=>f.id).sort(),SITE_SECTIONS.flatMap(s=>s.items.map(i=>i.id)).sort());
for(const [id,key]of Object.entries(SOURCE_KEYS))assert(UPDATE_FEATURES.some(f=>f.id===id && f.key===key),'Feature source covered '+id);
assert.deepEqual([...MONITORED_WORKFLOWS].sort(),(await readdir(new URL('../.github/workflows/',import.meta.url))).filter(f=>f.endsWith('.yml')).sort(),'Every workflow monitored');
const workflow=await readFile(new URL('../.github/workflows/update-checker.yml',import.meta.url),'utf8');
assert(workflow.includes('cron:'));assert(workflow.includes('persist-credentials: false'));assert(workflow.includes('github.event.repository.default_branch'));assert(!workflow.includes('issues: write'));assert(!workflow.includes('DISCORD'));
// The Heatmap's second file (wide-tier.json, data integration 2026-11-19).
{
  const hm=UPDATE_FEATURES.find(f=>f.id==='heatmap');assert.equal(hm.also[0].key,'wide-tier.json','the heat map names its wide file');
  const t0=Date.parse('2026-11-18T19:05:00Z'),fresh=new Date(t0-10*60000).toISOString(),old=new Date(t0-5*86400000).toISOString();
  const heat={tickers:{AAA:{}},builtAtIso:fresh};
  const scanOf=async(wide)=>{const files=new Map([['heatmap.json',heat],['wide-tier.json',wide]]);const st={async get(k){const v=files.get(k);return v===undefined?null:Buffer.from(JSON.stringify(v));}};return (await inspectPublishedFeatures(st,t0)).find(f=>f.id==='heatmap');};
  let row=await scanOf({tickers:[],builtAtIso:old,refreshedAtIso:fresh});assert.equal(row.status,'available','a fresh hourly re-mark counts, not the bake time');assert.equal(row.also[0].status,'available');
  row=await scanOf({tickers:[],builtAtIso:old,refreshedAtIso:old});assert.equal(row.status,'stale','a stale wide file shows on the heat map row');assert(/Wide heat map/.test(row.detail) && /main file is current/.test(row.detail));
  row=await scanOf({tickers:[],builtAtIso:fresh,refreshedAtIso:fresh,stale:true});assert.equal(row.status,'stale','a wide file flagged stale by the bake');
  row=await scanOf(undefined);assert.equal(row.status,'degraded','a missing wide file is an issue, not a missing heat map');
  row=await scanOf({enabled:false,builtAtIso:old});assert.equal(row.status,'available','switched off (WIDE_TIER=0) is not an issue');assert.equal(row.also[0].status,'off');
  // Cadence: the heat map refreshed on time but the wide file missed the 14:00 ET re-mark.
  const at=Date.parse('2026-11-18T19:20:00Z'),onTime=new Date(at-12*60000).toISOString(),late=new Date(at-90*60000).toISOString();
  const rowOf=(w)=>({...hm,status:'available',asOf:onTime,also:[{key:'wide-tier.json',label:hm.also[0].label,status:'available',asOf:w}]});
  let [c]=await checkFeatureCadence([rowOf(late)],new Map(),{runs:[]},at);assert.equal(c.status,'stale','a wide re-mark that fell behind the schedule');assert(/Wide heat map/.test(c.detail));
  [c]=await checkFeatureCadence([rowOf(onTime)],new Map(),{runs:[]},at);assert.equal(c.status,'available');
}
// Site-down alarm (2026-12-22): a paused site (HTTP 402 on every path) on two
// hourly probe runs in a row ends one Update checker run red per ET day; the
// runs that do not probe carry the alarm and never fail on it.
{
  const paused=async url=>url.startsWith('https://mingstreet.app/')?{status:402,text:async()=>'The deployment is disabled. DEPLOYMENT_DISABLED'}:fakeFetch(url);
  const run=async(at,probe=true,f=paused)=>collectUpdateStatus({repo,token:'fixture',fetchImpl:f,store,now:()=>at,probe});
  saved=null;
  let r=await run('2026-12-22T17:17:05.000Z');
  assert.equal(r.siteAlarm.state,'down');assert.equal(r.siteAlarm.streak,1);assert.equal(r.siteAlarm.fail,false,'one probe run is not enough');assert.equal(r.siteAlarm.paused,true);
  assert(r.endpoints.rows.every(x=>x.status==='down'),'every probe reads a 402 as down, the signed-out ones too');
  r=await run('2026-12-22T17:47:05.000Z',false);
  assert.equal(r.siteAlarm.streak,1,'a run without probes does not count');assert.equal(r.siteAlarm.fail,false);
  r=await run('2026-12-22T18:17:05.000Z');
  assert.equal(r.siteAlarm.streak,2);assert.equal(r.siteAlarm.fail,true,'the second probe run in a row raises the alarm');assert.equal(r.siteAlarm.lastAlertAt,r.checkedAt);
  assert.equal(assessWorkflows(r,Date.parse(r.checkedAt)).siteAlarm.state,'down','the Update checker page sees the alarm');
  r=await run('2026-12-22T19:17:05.000Z');
  assert.equal(r.siteAlarm.streak,3);assert.equal(r.siteAlarm.fail,false,'at most one red run per ET day');
  r=await run('2026-12-23T05:17:05.000Z');
  assert.equal(r.siteAlarm.fail,true,'00:17 ET on Dec 23 starts a new ET day: one more alert');
  r=await run('2026-12-23T15:17:05.000Z');
  assert.equal(r.siteAlarm.fail,false,'the alert for the ET day Dec 23 was already sent at 00:17 ET');
  r=await run('2026-12-24T04:17:05.000Z');
  assert.equal(r.siteAlarm.fail,false,'23:17 ET on Dec 23 is still Dec 23 in ET, though Dec 24 in UTC');
  r=await run('2026-12-24T14:17:05.000Z');
  assert.equal(r.siteAlarm.fail,true,'a new ET day sends a new alert while the site stays down');
  // A run without the probe flag that asks the site itself (the last answers
  // are an hour old) moves the alarm too; a second look minutes later, on the
  // flagged :17 run, adds nothing to the count.
  {const kept=saved;saved=null;
  r=await run('2026-12-22T17:10:05.000Z',false);
  assert.equal(r.siteAlarm?.streak,1,'an unflagged run that asked the site counts');
  r=await run('2026-12-22T17:17:05.000Z');
  assert.equal(r.siteAlarm.streak,1,'seven minutes later is the same outage check');assert.equal(r.siteAlarm.fail,false,'so a short blip sends no email');
  r=await run('2026-12-22T18:20:05.000Z',false);
  assert.equal(r.siteAlarm.streak,2);assert.equal(r.siteAlarm.fail,true,'an hour on, the unflagged run raises the alarm');assert.equal(r.siteAlarm.lastAlertAt,r.checkedAt);
  r=await run('2026-12-22T18:40:05.000Z',false);
  assert.equal(r.siteAlarm.fail,false,'the next run did not ask, so it carries the alarm');assert.equal(r.siteAlarm.streak,2);
  saved=kept;}
  r=await run('2026-12-24T15:00:05.000Z',true,fakeFetch);
  assert.equal(r.siteAlarm.state,'down','probes with no answer at all (the runner network) leave the alarm as it was');assert.equal(r.siteAlarm.fail,false);
  const healthy=async url=>url.startsWith('https://mingstreet.app/')?{status:url.endsWith('/')||url.includes('.well-known')?200:401,text:async()=>url.endsWith('/')?'<html>':'{}'}:fakeFetch(url);
  r=await run('2026-12-24T15:17:05.000Z',true,healthy);
  assert.equal(r.siteAlarm.state,'up');assert.equal(r.siteAlarm.recoveredAt,r.checkedAt);assert.equal(r.siteAlarm.fail,false);
  saved=null;
}
for(const file of MONITORED_WORKFLOWS.filter(f=>!['update-checker.yml','update-checker-tests.yml'].includes(f))){const source=await readFile(new URL('../.github/workflows/'+file,import.meta.url),'utf8');assert(workflow.includes('"'+source.match(/^name: (.+)$/m)[1]+'"'));}
assert(OWNER_PAGE_IDS.includes('update-checker'));const app=renderAppJs();new vm.Script(app);assert(app.includes('data-uc-site-alarm'),'the Update checker page shows the site-down alarm');assert.equal(JSON.parse(app.match(/var OWNER_TABS = (\{[^;]+\});/)[1])['update-checker'],1);
console.log('Update Checker passed: all '+UPDATE_FEATURES.length+' features, all '+MONITORED_WORKFLOWS.length+' workflows, logs, artifact integrity, missed/stuck builds, DST, privacy and collection.');
