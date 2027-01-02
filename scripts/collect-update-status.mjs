// Trusted default-branch code only. No provider calls, broker operations,
// messages, issue writes, or raw log/payload contents in the saved report.
// Two deliberate red runs, each at most once per ET day: the site-down alarm
// (the live site answers 402 or 500+; lib/update-checker-alarm.mjs) and the
// server time warning (the free plan's 4 hours; lib/server-time.mjs).
import { readFile,appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { MONITORED_WORKFLOWS, UPDATE_STATUS_KEY, summarizeWorkflowRun, mergeWorkflowReports, inspectPublishedFeatures, isOutputIssue, completed, CANCEL_BY_DESIGN, checkFeatureCadence, assessWorkflows } from '../lib/update-checker.mjs';
import { probeEndpoints } from '../lib/update-checker-endpoints.mjs';
import { nextSiteAlarm, carrySiteAlarm, siteAlarmLine } from '../lib/update-checker-alarm.mjs';
import { BUDGET_KEY } from "../lib/cpu-budget.mjs";
import { collectServerTime, measuredToday, serverTimeLine } from '../lib/server-time.mjs';
import { DIAGNOSTICS_VERSION, inspectWorkflowLog, readBoundedText, scanPublishedArtifacts } from '../lib/update-checker-diagnostics.mjs';
export const RESCAN_PER_PASS=10;
// How old the last site check may get before any run makes a new one.
export const PROBE_EVERY_MS=60*60000;
// GitHub can report deployments for both sites on one commit, in either order.
// A bare legacy status is trustworthy only when it is the sole Vercel context.
export function stockDeploymentStatus(statuses) {
  const vercel = statuses.filter(s => /^vercel(?:$|[ /–—-])/i.test(s.context));
  return vercel.find(s => /^vercel(?:\s*[-/–—]\s*|\s+)stonks$/i.test(s.context))
    ?? (vercel.length === 1 && /^vercel$/i.test(vercel[0].context) ? vercel[0] : null);
}
export async function collectUpdateStatus({repo,token,fetchImpl=fetch,now=()=>new Date().toISOString(),store,sportsStore,dryRun=false,currentRunId=null,probe=false,probeAll=false,retryDelayMs=3000}) {
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || '') || !token)throw new Error('GitHub repository and token required');
  const headers={Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
  // A GitHub 5xx on a metadata read is retried once after a short wait (a 502
  // failed the 2026-12-04 Update checker run); a log read is not retried.
  async function response(path,tries=1){for(let left=tries;;left--){const res=await fetchImpl('https://api.github.com/repos/'+repo+path,{headers,signal:AbortSignal.timeout(25000)});if(res.ok)return res;if(left>1 && res.status>=500){await new Promise(r=>setTimeout(r,retryDelayMs));continue;}throw Object.assign(new Error('GitHub metadata request failed: '+res.status),{status:res.status});}}
  async function get(path){return (await response(path,2)).json();}
  let previous=null;
  if(!dryRun){if(store.backend!=='r2')throw new Error('Checker requires existing R2 storage');const bytes=await store.rawGet(UPDATE_STATUS_KEY);if(bytes)previous=JSON.parse(bytes.toString('utf8'));}
  const chosen=new Map();
  for(const path of MONITORED_WORKFLOWS){
    const data=await get('/actions/workflows/'+path+'/runs?branch=main&per_page='+(path==='daily.yml'?20:CANCEL_BY_DESIGN.includes(path)?10:3));
    for(const run of data.workflow_runs){if(String(run.id)!==String(currentRunId))chosen.set(run.id,run);}
  }
  // A rule change (DIAGNOSTICS_VERSION) re-reads the older runs the report
  // still keeps, not only the newest few listed above, a few a pass, so a
  // finding the old rule made does not linger on the page and in the audit
  // (an audit.yml run kept a "publication" match on "fail=0" on 2026-12-04).
  for(const r of (previous?.runs || []).filter(r=>!chosen.has(r.id) && completed(r) && r.diagnosticsVersion!==DIAGNOSTICS_VERSION).slice(0,RESCAN_PER_PASS)){
    try{const run=await get('/actions/runs/'+r.id);if(run && run.id===r.id)chosen.set(run.id,run);}catch{}
  }
  const incoming=[];
  for(const run of chosen.values()){
    const saved=previous?.runs.find(r=>r.id===run.id && r.attempt===(run.run_attempt || 1) && r.updatedAt===run.updated_at && completed(r) && r.diagnosticsVersion===DIAGNOSTICS_VERSION && r.logsChecked===true);
    if(saved){incoming.push(saved);continue;}
    const jobs=[];
    for(let page=1;page<=5;page++){const batch=await get('/actions/runs/'+run.id+'/jobs?filter=latest&per_page=100&page='+page);jobs.push(...batch.jobs);if(jobs.length>=batch.total_count)break;if(page===5)throw new Error('Job metadata exceeds checker limit');}
    const summary=summarizeWorkflowRun(run,jobs,repo);if(!summary)continue;
    summary.logsChecked=true;summary.diagnostics={findings:[],unavailableJobs:0,expiredJobs:0};summary.diagnosticsVersion=DIAGNOSTICS_VERSION;
    for(const job of jobs.filter(j=>j.status!=='queued' && j.conclusion && j.conclusion!=='skipped')){
      try{const text=await readBoundedText(await response('/actions/jobs/'+job.id+'/logs'));summary.diagnostics.findings.push(...inspectWorkflowLog(text).findings);}
      // GitHub answers 410 Gone once a completed run's logs pass the retention
      // window. Nothing can be checked again, so that is a known end state,
      // not missing coverage (it kept old manual runs "unknown" forever).
      catch(e){if(e?.status===410 && completed(summary))summary.diagnostics.expiredJobs++;else{summary.logsChecked=false;summary.diagnostics.unavailableJobs++;}}
    }
    incoming.push(summary);
  }
  const report=mergeWorkflowReports(previous,incoming,now());
  const commit=await get('/commits/main'),statuses=await get('/commits/'+commit.sha+'/status');
  const vercel=stockDeploymentStatus(statuses.statuses);
  report.deployment={sha:commit.sha,state:vercel?.state || 'unknown',createdAt:vercel?.created_at || commit.commit?.committer?.date || now(),checkedAt:now()};
  // Ask the live site a few signed-out questions (no AI, no provider call):
  // a deployed function that crashes on load answers 500 here even when
  // every workflow and stored file looks fine.
  // Each probe wakes a Vercel function, so it runs about once an hour: on the
  // :17 scheduled run, and on any other run once the last probe is an hour
  // old (GitHub starts most :17 runs hours late or not at all). The runs in
  // between keep the last probe's rows, which carry their own checkedAt time.
  // Of the hourly checks, only every third wakes the functions (2026-12-24;
  // FUNCTION_PROBE_EVERY_MS); a run started by hand asks everything.
  const probedAt=Date.parse(previous?.endpoints?.checkedAt || '');
  const asked=probe || (!dryRun && !(Date.parse(now())-probedAt<PROBE_EVERY_MS));
  if(asked){try{report.endpoints=await probeEndpoints({fetchImpl,now,tier:previous?.serverTime?.estimate?.tier,previous:probeAll?null:previous?.endpoints});}catch{report.endpoints=null;}}
  else if(previous?.endpoints)report.endpoints=previous.endpoints;
  // Site-down alarm (lib/update-checker-alarm.mjs, 2026-12-22): only a run
  // that asked the site moves it; `fail` ends it red so GitHub sends an email.
  const alarm=asked?nextSiteAlarm(previous?.siteAlarm,report.endpoints,report.checkedAt):carrySiteAlarm(previous?.siteAlarm,report.checkedAt);
  if(alarm)report.siteAlarm=alarm;
  if(dryRun)return report;
  // Server time used in the last 30 days (lib/server-time.mjs). A failed read
  // keeps the last sums and never fails the run.
  try{report.serverTime=await collectServerTime({store,sportsStore,previous:previous?.serverTime,now:report.checkedAt});}
  catch{if(previous?.serverTime)report.serverTime={...previous.serverTime,fail:false};}
  const cache=new Map();
  try{report.artifacts=await scanPublishedArtifacts(store,cache,Date.parse(now()));}
  catch{report.artifacts={checked:0,total:0,issues:[{key:'inventory',status:'unavailable',detail:'The published inventory could not be read.'}],issueCount:1,complete:false};}
  report.features=await checkFeatureCadence(await inspectPublishedFeatures(store,Date.parse(now()),cache),cache,report,Date.parse(now()));
  report.featureSummary={checkedAt:report.checkedAt,issues:report.features.filter(isOutputIssue).length,total:report.features.length};
  const result=await store.withLease('update-checker',async guard=>{
    // Merge again under the lease: an event-triggered scan can overlap a manual
    // run. Older observations never erase a newer attempt or newer heartbeat.
    const bytes=await store.rawGet(UPDATE_STATUS_KEY),latest=bytes?JSON.parse(bytes.toString('utf8')):null;
    if(latest?.checkedAt>report.checkedAt)return latest;
    report.runs=mergeWorkflowReports(latest,report.runs,report.checkedAt).runs;
    if (sportsStore && report.serverTime?.checkedAt === report.checkedAt) {
      guard();
      await sportsStore.rawPut(BUDGET_KEY,Buffer.from(JSON.stringify({v:1,checkedAt:report.checkedAt,tier:report.serverTime.estimate.tier})));
    }
    guard();await store.rawPut(UPDATE_STATUS_KEY,Buffer.from(JSON.stringify(report)));return report;
  });
  if(result.busy)throw new Error('Another checker collection is in progress');return result.result;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.env.GITHUB_EVENT_NAME==='workflow_run'){
    const event=JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH,'utf8'));
    if(event.workflow_run?.head_branch!=='main' || event.workflow_run?.head_repository?.full_name!==process.env.GITHUB_REPOSITORY)throw new Error('Untrusted workflow event');
  }
  const {store,createStore}=await import('../lib/datastore.mjs');
  let sportsStore;
  if (!process.argv.includes('--dry-run')) {
    const {requireBucket}=await import('../lib/site-storage.mjs');
    const {SPORTS_R2_BUCKET:r2Bucket,SPORTS_R2_ACCESS_KEY_ID:r2AccessKeyId,SPORTS_R2_SECRET_ACCESS_KEY:r2SecretAccessKey,SPORTS_R2_ACCOUNT_ID:r2AccountId}=process.env;
    requireBucket('stocks');
    requireBucket('sports',{R2_BUCKET:r2Bucket,R2_ACCESS_KEY_ID:r2AccessKeyId,R2_SECRET_ACCESS_KEY:r2SecretAccessKey,R2_ACCOUNT_ID:r2AccountId});
    sportsStore=createStore({r2Bucket,r2AccessKeyId,r2SecretAccessKey,r2AccountId});
    if (process.env.PROBE_SITE === '1') {
      const {cleanJobs}=await import('../lib/sports/refresh-jobs.mjs');
      await cleanJobs(sportsStore, Date.now()).catch(()=>console.warn('Sports refresh ticket cleanup deferred'));
    }
  }
  const report=await collectUpdateStatus({repo:process.env.GITHUB_REPOSITORY,token:process.env.GH_TOKEN,store,sportsStore,dryRun:process.argv.includes('--dry-run'),currentRunId:process.env.GITHUB_RUN_ID,probe:!process.argv.includes('--no-probe'),probeAll:process.env.GITHUB_EVENT_NAME==='workflow_dispatch'});
  if(process.argv.includes('--dry-run'))console.log(JSON.stringify(report,null,2));
  // Fail only on the run that raised the alarm (report.siteAlarm is this
  // run's own; a newer report returned from the lease never re-fails).
  const alarm=report.siteAlarm,alarmNow=alarm?.fail===true && alarm.lastAlertAt===report.checkedAt,alarmLine=siteAlarmLine(alarm);
  const time=report.serverTime,timeNow=time?.fail===true && time.lastAlertAt===report.checkedAt,timeLine=serverTimeLine(time);
  if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,'### Update Checker\n\nStatus: '+assessWorkflows(report).status+'\n\n'+report.runs.length+' workflow observations; '+(report.features?.length ?? 0)+' features; '+(report.artifacts?.checked ?? 0)+' published artifacts.\n'+(alarmLine?'\n'+alarmLine+(alarmNow?' This run fails once today so GitHub sends an email; the next runs stay green until tomorrow.':'')+'\n':'')+(timeLine?'\n'+timeLine+'\n':''));
  console.log('Update Checker saved: '+report.runs.length+' runs, '+(report.features?.length ?? 0)+' features, '+(report.artifacts?.checked ?? 0)+' stored artifacts; feature issues '+(report.featureSummary?.issues ?? 'not scanned')+', artifact issues '+(report.artifacts?.issueCount ?? 'not scanned')+'.');
  if(alarmLine)console.log(alarmLine);
  if(alarmNow){console.log('::error title=Site down::'+alarmLine);process.exitCode=1;}
  if(timeLine)console.log(timeLine+' '+measuredToday(time));
  if(timeNow){console.log('::error title=Server time::'+timeLine);process.exitCode=1;}
}
