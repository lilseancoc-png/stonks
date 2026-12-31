// Offline tests. No Vercel, provider or GitHub calls, even on a cache miss.
import assert from 'node:assert/strict';
import { handleSportsRequest } from '../lib/sports/http.mjs';
import { ownerTag } from '../lib/sports/journal.mjs';
import { BUCKETS } from '../lib/site-storage.mjs';
import { toolsFor, validateArgs, ToolError } from '../lib/mcp/tools.mjs';
import { executeRefresh } from './sports-refresh-worker.mjs';
import { JOB_PREFIX, HEAVY_TOOLS, runJob, requestJob, jobResult, mcpRefresh, cleanJobs } from '../lib/sports/refresh-jobs.mjs';
import { inFlight } from '../lib/in-flight.mjs';
import { publicReader } from '../lib/data-response.mjs';
import { BUDGET_KEY, budgetTier, currentTier } from '../lib/cpu-budget.mjs';
import { collectServerTime, serverTimeForPage } from '../lib/server-time.mjs';

function memory() {
  const entries = new Map(), leases = new Set();
  return {
    backend:'r2', rawGet:async k => entries.get(k) ?? null,
    rawPut:async (k, v) => entries.set(k, Buffer.from(v)),
    rawDel:async k => entries.delete(k),
    rawList:async prefix => [...entries.keys()].filter(k => k.startsWith(prefix)).map(key => ({key,uploadedAt:new Date(0).toISOString()})),
    async withLease(name, fn) {
      if (leases.has(name)) return {busy:true};
      leases.add(name);
      try { return {result:await fn(() => {})}; } finally { leases.delete(name); }
    },
  };
}
const env = {VERCEL_ENV:'production', R2_BUCKET:BUCKETS.sports, SPORTS_DISPATCH_TOKEN:'test', PRIVATE_DATA_ENABLED:'1'};
const store = memory(), owner = ownerTag('fixture');
const original = globalThis.fetch;
try {
  let sent = 0, ticket;
  globalThis.fetch = async (url, init) => {
    assert.equal(url,'https://api.github.com/repos/lilseancoc-png/stonks/actions/workflows/sports-refresh.yml/dispatches');
    assert.equal(init.method, 'POST');
    const body = JSON.parse(init.body);
    ticket = body.inputs.ticket;
    assert.deepEqual(body, {ref:'main', inputs:{ticket}});
    sent++;
    return {ok:true};
  };
  async function page(query, sub='fixture', site='same-origin', config=env) {
    const res = {setHeader(k,v){ if (k === 'Cache-Control') assert.equal(v,'private, no-store'); },
      status(s){this.code=s; return this;}, json(value){this.body=value;}};
    await handleSportsRequest({method:'GET',query,headers:{'sec-fetch-site':site}}, res, {
      env:config, store, getSession:async () => sub && ({sub, tr:true, tp:true}),
      loadPropSources:async () => assert.fail('web request did provider work'),
    });
    return res;
  }
  const query = {sports:'props', sport:'nba', refresh:'1'};
  assert.equal((await page(query, null)).code, 403);
  assert.equal((await page(query, 'fixture','cross-site')).code, 403);
  assert.equal((await page(query, 'fixture','same-origin',{...env,SPORTS_DISPATCH_TOKEN:''})).code, 503);
  assert.equal(sent,0);
  const pair = await Promise.all([page(query),page(query)]);
  assert.equal(sent,1);
  for (const result of pair) {
    assert.equal(result.code,202);
    assert.equal(result.body.ticket,ticket);
  }
  const poll = {sports:'refresh-result',ticket};
  assert.equal((await page(poll,'another')).code,404);
  assert.equal((await page(poll,null)).code,403);
  assert.equal((await page(poll)).code,202);
  await assert.rejects(jobResult(store,owner,ticket,'another-channel'),{status:404});
  const expires = Date.now() + 10000;
  const run = async (task, who) => {
    assert.equal(who,owner);
    assert.equal(task.force,true);
    return {schema_version:1, expires_utc:new Date(expires).toISOString()};
  };
  assert.equal(await runJob(store,ticket,run), true);
  assert.equal(await runJob(store,ticket,run), false);
  assert.equal((await page(poll)).body.expires_utc,new Date(expires).toISOString());
  await assert.rejects(jobResult(store,owner,ticket,'page',()=>expires),{status:409});
  assert.notEqual((await page(query)).body.ticket,poll.ticket);
  assert.equal(sent,2);
  assert.equal(await runJob(store,ticket,run,()=>Date.now()+250000),false);
  await assert.rejects(jobResult(store,owner,ticket,'page',()=>Date.now()+250000),{status:504});
  const rejected = {op:'page',kind:'lines'};
  const reject = async () => { throw Object.assign(Error('secret'), {rejected:true}); };
  await assert.rejects(requestJob(store, owner, rejected, env,{send:reject}),{status:503});
  const next = await requestJob(store, owner, rejected, env);
  await assert.rejects(runJob(store,next,async()=>{throw Error('secret');}));
  await assert.rejects(jobResult(store,owner,next,'page'), {status:502,message:'Could not refresh current data. Please retry.'});
  await assert.rejects(executeRefresh({name:'save-entry',op:'save-entry:'},owner,store,env));
  const principal = {owner:true,sub:'fixture'};
  const catalog = toolsFor(principal,env,'sports');
  for (const name of HEAVY_TOOLS) {
    const tool = catalog.find(t=>t.name===name);
    assert.ok(tool?.inputSchema.properties.refresh_id, name);
    const args = {sport:'nba',fresh:true,...(name==='sports_build_entry'?{picks:2,payouts:{2:3},format:'power'}:{})};
    const pending = await tool.run({env,principal,sportsStore:store,background:()=>42},validateArgs(tool.inputSchema,args));
    assert.equal(pending,42,name);
  }
  globalThis.fetch = async (_, init) => {
    ticket = JSON.parse(init.body).inputs.ticket;
    await runJob(store,ticket,async input => ({tool:input.name,results:{live:true}}));
    return {ok:true};
  };
  const tool = 'sports_get_board', args = {sport:'nba',fresh:true};
  const live = await mcpRefresh(store,'fixture',tool,args,env,ToolError);
  const retry = {...args,refresh_id:ticket};
  assert.deepEqual(await mcpRefresh(store,'fixture',tool,retry,env,ToolError),live);
  await assert.rejects(mcpRefresh(store,'fixture',tool,{...retry,sport:'nfl'},env,ToolError));
  await assert.rejects(mcpRefresh(store,'another',tool,retry,env,ToolError));
  await cleanJobs(store,Date.now());
  assert.ok((await store.rawList(JOB_PREFIX)).every(o=>o.key.includes('active-')));
} finally { globalThis.fetch = original; }

let calls = 0;
const join = inFlight(), get = () => join('live',async()=>++calls);
assert.deepEqual(await Promise.all([get(),get()]),[1,1]);
await assert.rejects(join('live',async()=>{throw Error('retry');}));
assert.equal(await get(),2);
let version = 1, reads = 0;
const free = publicReader({get:async (key, options) => options.immutable(version+'/'+key,async()=>{
  reads++;
  return Buffer.from(JSON.stringify({version,news:'private',autoPick:{secret:1}}));
})});
for (const buf of await Promise.all([free('AAPL.json'),free('AAPL.json')])) assert.deepEqual(JSON.parse(buf),{version});
assert.equal(reads,1);
version++;
assert.equal(JSON.parse(await free('AAPL.json')).version,2);
assert.equal(reads,2);

const stocks = memory(), sports = memory(), now = '2027-02-12T18:00:00Z';
const key = '_stonks/cpu-meter/v1/2027-02-12/box.json';
for (const [source,ms] of [[stocks,60000],[sports,120000]]) await source.rawPut(key,JSON.stringify({v:1,parts:{mcp:[2,ms]}}));
const combined = await collectServerTime({store:stocks,sportsStore:sports,now});
assert.deepEqual(serverTimeForPage(combined).sites,{stocks:1,sports:2});
assert.equal(combined.days['2027-02-12'].ms,180000);
sports.rawGet = async () => {throw Error('offline');};
const failed = await collectServerTime({store:stocks,sportsStore:sports,now,previous:combined});
assert.equal(failed.days['2027-02-12'].ms,180000);
assert.equal(failed.estimate.incomplete,true);
assert.equal(failed.estimate.tier,90);
assert.deepEqual([179,180,203,204,215,216].map(budgetTier),[0,75,75,85,85,90]);
await stocks.rawPut(BUDGET_KEY,JSON.stringify({v:1,checkedAt:now,tier:75}));
assert.equal(await currentTier(stocks,Date.parse(now)),75);
assert.equal(await currentTier(stocks,Date.parse(now)+3*3600000),90);
console.log('Free CPU checks passed for private dispatch, replay, expiry, live reads, public versions and both meters.');
