// Existing bake only. Reads free SEC disclosures, never Gemini or a broker.
import { readFile, writeFile, mkdir, link, unlink, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { attachCompanyResearch, buildIndustryEvidence } from '../lib/company-research.mjs';
import { LAB_VERSION, companyOrigins, originsKey, buildHistoryLab, archiveConsensus, forecastBands } from '../lib/earnings-forecast-lab.mjs';
import { archiveEstimates } from '../lib/estimate-history.mjs';
import { currencySplit, keepSplit, isChipCompany } from '../lib/forecast-currency.mjs';
import { quarterlyFacts, FORECAST_KEY, FORECAST_STATE_KEY, contentHash, makeObservation, normalizeCompanyFacts, mergeObservations, selectCohort, forecastQuarter, evaluateRuns, buildForecastPayload, businessMix, finite, conservativePublication, reconstructedBacktest, knownReportedPeriod, cohortDue, acceptCohort, rerankCohort, segmentInputMix, reconcileBusinessMix } from '../lib/earnings-forecast.mjs';

const DAY=86400000;
export async function readForecastState(dataDir) {
  try {const s=JSON.parse(await readFile(resolve(dataDir,FORECAST_STATE_KEY),'utf8'));if(s.version!==1||!s.observations||!Array.isArray(s.runs)||!s.current)throw Error('Invalid existing forecast state; refusing to reset the ledger');return s;}
  catch(e){if(e.code==='ENOENT')return {version:1,cohort:null,observations:{},runs:[],current:{},evaluations:[],mix:{},sourceStatus:{},sourceDocuments:{}};throw e;}
}

// The bake keeps the previous snapshot when this feature fails, so a forecast
// problem cannot stop every other page from refreshing.
export async function readForecastFiles(dataDir){
  const files={};
  for(const key of [FORECAST_KEY,FORECAST_STATE_KEY]){try{files[key]=await readFile(resolve(dataDir,key),'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}}
  return files;
}
export async function restoreForecastFiles(dataDir,files){
  for(const[key,text]of Object.entries(files||{}))await writeFile(resolve(dataDir,key),text,'utf8');
  return Object.keys(files||{}).length;
}

export function parseTsmRelease(html, {url,accession,filed,firstSeenAt,rawHash}) {
  const clean=x=>x.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi,'').replace(/<[^>]+>/g,' ').replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n))).replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
  const text=clean(html), header=/\b([1-4])Q(\d{2})\s+Amount/i.exec(text);
  if(!header || !/NT\$ million, except for EPS/i.test(text) || !/TIFRS/i.test(text))throw Error('Unsupported TSM quarterly earnings-release table');
  const quarter=Number(header[1]),year=2000+Number(header[2]);
  const period=(y,q)=>({start:new Date(Date.UTC(y,(q-1)*3,1)).toISOString().slice(0,10),end:new Date(Date.UTC(y,q*3,0)).toISOString().slice(0,10)});
  const periods=[period(year,quarter),period(year-1,quarter),quarter===1?period(year-1,4):period(year,quarter-1)];
  const map={'net sales':'revenue','gross profit':'grossProfit','income from operations':'operatingIncome','income before tax':'pretaxIncome','net income':'netIncome','eps (nt$)':'eps'};
  const observations=[];
  for(const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const cells=[...match[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(m=>clean(m[1]));
    const metric=map[cells[0]?.toLowerCase()];if(!metric||cells.length!==6)continue;
    for(const [i,col] of [1,2,4].entries()){
      const m=/^\(?(-?[\d,]+(?:\.\d+)?)\)?(?:\s+[a-z])?$/.exec(cells[col]);if(!m)continue;
      const scalar=Number(m[1].replaceAll(',',''));
      const value=(cells[col].startsWith('(')?-Math.abs(scalar):scalar)*(metric==='eps'?1:1e6);
      observations.push(makeObservation({issuerId:'0001046179',symbol:'TSM',metric,...periods[i],value,unit:metric==='eps'?'TWD/shares':'TWD',currency:'TWD',basis:'TIFRS',tag:'TSMC earnings release: '+metric,priority:0,accession,filed,form:'6-K',availableAt:conservativePublication(filed),publicationPrecision:'filing date; conservative next-day cutoff',firstSeenAt,rawHash,sourceUrl:url}));
    }
  }
  if(!observations.some(o=>o.metric==='revenue'&&o.end===periods[0].end)||!observations.some(o=>o.metric==='eps'&&o.end===periods[0].end))throw Error('TSM release failed revenue/EPS validation');
  return observations;
}

// The history test's summary and each shown forecast's ranges join the page
// file here, so a disabled or failed refresh still shows the last test.
function attachHistoryTest(state,payload){
  const lab=state.lab;
  if(!lab?.summary)return payload;
  payload.historyTest={...lab.summary,...(lab.error?{stale:true}:{})};
  for(const c of payload.companies||[]){
    const bands=forecastBands(lab.bands,c.symbol,c.forecast?.outputs);if(bands)c.forecast={...c.forecast,bands};
    // Shown only beside the forecast it was worked out for.
    const step=lab.currencySteps?.[c.symbol];if(step&&step.targetEnd===c.forecast?.target?.end)c.currencyStep={...step,inUse:!!(c.forecast.history?.active&&c.forecast.history.id==='currency')};
  }
  payload.methodology?.push('History test: every stored quarter is forecast again from what was public seven days before its filing, by a fixed set of revenue rules. A rule replaces the current one only when it is closer in both halves of the history by more than chance allows for the number of rules tried.',
    'Ranges: the 50% and 80% ranges come from how far reported results landed from past forecasts, the company\'s own misses shrunk toward every company\'s. They are checked on quarters the range never saw; the History test view shows how often results landed inside.',
    'Analyst estimates: free sources keep no past revenue estimates, so today\'s are archived from this build on and compared once each quarter is reported. Past EPS estimates stored with each earnings report are compared on their own (adjusted) basis.');
  if(lab.summary.models?.some(m=>m.id==='currency'))payload.methodology?.push('Own currencies: a company that sells abroad reports in dollars, so its growth moves with the currencies it sells in. The step adds this quarter\'s currency move minus last quarter\'s, each against a year earlier and weighted by the company\'s sales by place from its SEC filings (Federal Reserve monthly average rates). It is used only while it beats Latest growth alone in both halves of the history. Chip companies and companies with no usable split are left out, and hedges are not counted.');
  return payload;
}

// Each company's sales by currency, one row per period, kept from the split its
// filings already gave us (no download). Only companies the currency step may
// touch: not chips, reporting in dollars, with a split that adds up.
function currencySplits(state,{chains,sectors,industries,cutoffAt}){
  state.currencySplits ||= {};
  const out={};
  for(const c of [...(state.cohort?.companies||[]),...Object.values(state.former||{})]){
    const sym=c.symbol,obs=state.observations[sym]||[];
    if(out[sym]||!obs.length||obs.some(o=>o.metric==='revenue'&&o.currency!=='USD'))continue;
    if(isChipCompany({sector:sectors?.[sym],industry:industries?.[sym]||chains?.[sym]?.fundamentals?.industry}))continue;
    if(state.mix?.[sym]?.geographic){
      const mix=reconcileBusinessMix(state.mix[sym],obs,cutoffAt,'USD'),g=mix.geographic;
      const split=currencySplit({rows:g.rows,total:g.reconciliation.reportedTotal,end:g.reconciliation.sourcePeriodEnd,filed:mix.filed||null});
      if(split)state.currencySplits[sym]=keepSplit(state.currencySplits[sym],split);
    }
    if(state.currencySplits[sym]?.length)out[sym]=state.currencySplits[sym];
  }
  return out;
}

// fred(id) returns [{date,value}] from the shared long-history cache;
// earningsEvents is {SYMBOL: stored earnings reports}. Both are optional and
// already in memory: the history test adds no download.
export async function prepareEarningsForecast({previous,chains,universe,sectors,cikMap=null,fetchImpl=fetch,now=()=>new Date().toISOString(),maxRequests=48,maxBytes=120e6,enabled=true,macroContext=null,fred=null,earningsEvents=null,historyTest=true,promoteWinner=true,currencyStep=true,industries=null}) {
  const state=structuredClone(previous),startedAt=now(),today=startedAt.slice(0,10),artifacts=new Map();
  state.collectionError=null;
  state.reconstructed ||= {};
  if(macroContext)state.context=[['tenY','US 10-year Treasury yield','Percent','https://finance.yahoo.com/quote/%5ETNX/'],['dxy','US dollar index','Index points','https://finance.yahoo.com/quote/DX-Y.NYB/'],['crude','WTI crude futures','USD per barrel','https://finance.yahoo.com/quote/CL%3DF/']].filter(([key])=>finite(macroContext[key]?.value)).map(([key,label,unit,url])=>({label,value:macroContext[key].value,unit,url,asOf:macroContext[key].asOf||null,collectedAt:startedAt}));
  state.dailyCost=state.dailyCost?.date===today?state.dailyCost:{date:today,requests:0,bytes:0};
  const initialRequests=state.dailyCost.requests;
  let lastRequestAt=0;
  if(!enabled)return {state,artifacts,payload:{...attachHistoryTest(state,buildForecastPayload({state,chains,builtAtIso:startedAt})),enabled:false}};
  // Re-rank once per calendar quarter (and until a complete ranking lands).
  if(cohortDue(state.cohort,startedAt)){const cohort=selectCohort(chains,universe,sectors,startedAt);if(acceptCohort(state.cohort,cohort,startedAt))rerankCohort(state,cohort,startedAt);}
  // Former members keep collecting filings until their last frozen forecast
  // can be scored (about four months past its target quarter).
  const inCohort=new Set((state.cohort?.companies||[]).map(c=>c.symbol));
  const tracked=[...(state.cohort?.companies||[]),...Object.values(state.former||{}).filter(c=>{if(inCohort.has(c.symbol))return false;const run=state.runs.find(r=>r.id===state.current[c.symbol]);return run&&Date.parse(run.target.end)+120*DAY>Date.parse(startedAt);})];
  async function get(url){
    const u=new URL(url);if(u.protocol!=='https:'||!['data.sec.gov','www.sec.gov'].includes(u.hostname))throw Error('Source host not permitted');
    if(state.dailyCost.requests>=maxRequests||state.dailyCost.bytes>=maxBytes)throw Error('Daily free-source request/byte limit reached');
    const pause=150-(Date.now()-lastRequestAt);if(pause>0)await new Promise(r=>setTimeout(r,pause));lastRequestAt=Date.now();
    state.dailyCost.requests++;
    const r=await fetchImpl(url,{headers:{'User-Agent':process.env.SEC_USER_AGENT||'Mingstreet research (mingstreet.app)','Accept':'application/json, text/html'},signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw Error('SEC HTTP '+r.status);
    const chunks=[];let bytes=0;
    if(r.body?.getReader){const reader=r.body.getReader();try{while(true){const{done,value}=await reader.read();if(done)break;bytes+=value.byteLength;state.dailyCost.bytes+=value.byteLength;if(bytes>12e6||state.dailyCost.bytes>maxBytes){await reader.cancel();throw Error('SEC source exceeds byte limit');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}}
    else{const b=Buffer.from(await r.text());bytes=b.length;state.dailyCost.bytes+=bytes;if(bytes>12e6||state.dailyCost.bytes>maxBytes)throw Error('SEC source exceeds byte limit');chunks.push(b);}
    return Buffer.concat(chunks).toString('utf8');
  }
  const preserve=(body,metadata)=>{const hash=contentHash(body);if(!state.sourceDocuments[hash]){const record={version:1,hash,firstSeenAt:now(),...metadata,body},key='earnings-forecast/sources/'+contentHash(record)+'.json';artifacts.set(key,record);state.sourceDocuments[hash]={key,firstSeenAt:record.firstSeenAt,url:metadata.url};}return hash;};
  let map=cikMap;
  if(!map&&tracked.length&&tracked.every(c=>state.sourceStatus[c.symbol]?.issuerId))map=new Map(tracked.map(c=>[c.symbol,state.sourceStatus[c.symbol].issuerId]));
  if(!map&&tracked.length){try{const url='https://www.sec.gov/files/company_tickers.json',body=await get(url);preserve(body,{url});const j=JSON.parse(body);map=new Map(Object.values(j).map(v=>[v.ticker,String(v.cik_str).padStart(10,'0')]));}catch(e){state.collectionError=e.message;}}
  for(const c of tracked){
    const sym=c.symbol,old=state.sourceStatus[sym]||{},accessions=chains[sym]?.fundamentals?.segments?.sourceAccessions||null;
    const issuerId=map?.get(sym)||old.issuerId;
    if(issuerId){const f={...chains[sym]?.fundamentals,cik:issuerId};const mix=businessMix(f);if(mix.product||mix.geographic)state.mix[sym]=mix;}
    if(!issuerId){state.sourceStatus[sym]={...old,error:'No verified SEC issuer mapping is available'};continue;}
    const age=Date.parse(startedAt)-Date.parse(old.checkedAt||'');
    if(old.checkedAt?.slice(0,10)===today&&old.accessions===accessions)continue;
    if(sym!=='TSM'&&!old.error&&old.rawHash&&old.accessions===accessions&&age<7*DAY)continue;
    try{
      let incoming=[];
      if(sym==='TSM'){
        const url='https://data.sec.gov/submissions/CIK'+issuerId+'.json',body=await get(url);preserve(body,{url});const j=JSON.parse(body),f=j.filings?.recent;
        if(!f)throw Error('Missing issuer filing history');
        const releases=[];
        for(let i=0;i<f.form.length;i++)if(f.form[i]==='6-K'&&/tsm-\d{8}x6k\.htm/i.test(f.primaryDocument[i])&&Number(f.filingDate[i].slice(0,4))>=Number(today.slice(0,4))-3)releases.push({accession:f.accessionNumber[i],filed:f.filingDate[i],document:f.primaryDocument[i]});
        for(const r of releases.slice(0,6)){
          const marker='tsm:'+r.accession;if(state.sourceDocuments[marker])continue;
          const base='https://www.sec.gov/Archives/edgar/data/'+Number(issuerId)+'/'+r.accession.replaceAll('-','')+'/';
          const primary=await get(base+r.document);preserve(primary,{url:base+r.document});
          const links=[...primary.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map(m=>m[1]);
          const exhibit=links.find(l=>/a[1-4]q\d{2}e[^/]*\.htm/i.test(l));
          if(!exhibit)continue;
          const releaseUrl=new URL(exhibit,base).href,html=await get(releaseUrl),rawHash=preserve(html,{url:releaseUrl,accession:r.accession,filed:r.filed});
          const batch=parseTsmRelease(html,{...r,url:releaseUrl,firstSeenAt:now(),rawHash});
          state.observations[sym]=mergeObservations(state.observations[sym],batch);
          artifacts.set('earnings-forecast/observations/'+contentHash(batch)+'.json',{version:1,symbol:sym,observations:batch});
          incoming.push(...batch);state.sourceDocuments[marker]={rawHash,url:releaseUrl};
        }
        if(!incoming.length&&!state.observations[sym]?.length)throw Error('No supported quarterly issuer release found');
        state.sourceStatus[sym]={issuerId,accessions,checkedAt:now(),error:null,provider:'SEC issuer earnings-release exhibits'};
      }else{
        const url='https://data.sec.gov/api/xbrl/companyfacts/CIK'+issuerId+'.json',body=await get(url),rawHash=preserve(body,{url});
        const normalized=normalizeCompanyFacts(JSON.parse(body),{symbol:sym,firstSeenAt:now(),rawHash});
        if(normalized.issuerId!==issuerId)throw Error('Source issuer identity mismatch');
        incoming=normalized.observations;
        if(!incoming.length)throw Error('No supported financial observations');
        state.sourceStatus[sym]={issuerId,rawHash,accessions,checkedAt:now(),error:null,quarantined:normalized.quarantined.length,provider:'SEC company facts'};
      }
      const priorIds=new Set((state.observations[sym]||[]).map(o=>o.id));
      state.observations[sym]=mergeObservations(state.observations[sym],incoming);
      const added=state.observations[sym].filter(o=>!priorIds.has(o.id));
      if(added.length)artifacts.set('earnings-forecast/observations/'+contentHash(added)+'.json',{version:1,symbol:sym,observations:added});
    }catch(e){state.sourceStatus[sym]={...old,issuerId,accessions,checkedAt:now(),error:String(e.message).slice(0,200)};}
  }
  const cutoffAt=now();
  // Both fiscal years' EPS and sales estimates for every covered stock, kept
  // when they change (lib/estimate-history.mjs, 2026-12-22): free sources keep
  // no history of the sales estimate.
  state.estimates ||= {};
  for(const [sym,data] of Object.entries(chains||{})){try{archiveEstimates(state.estimates,sym,data?.fundamentals,cutoffAt.slice(0,10));}catch{/* one stock's bad row never stops the forecast */}}
  state.evaluations=evaluateRuns(state.runs,state.observations,cutoffAt);
  // History test (lib/earnings-forecast-lab.mjs): each company's replay is
  // reused until its public facts change. A failure keeps the last test.
  let lab=null;
  if(historyTest){
    try{
      const cache=state.lab?.origins||{},origins={},kept={};
      for(const c of [...(state.cohort?.companies||[]),...Object.values(state.former||{})]){
        const obs=state.observations[c.symbol]||[];
        if(!obs.length||origins[c.symbol])continue;
        const key=originsKey(obs,cutoffAt),old=cache[c.symbol];
        kept[c.symbol]=old?.key===key&&Array.isArray(old.rows)?old:{key,rows:companyOrigins(c.symbol,obs,cutoffAt)};
        origins[c.symbol]=kept[c.symbol].rows;
      }
      state.consensus ||= {};
      for(const c of state.cohort?.companies||[])archiveConsensus(state.consensus,c.symbol,chains[c.symbol]?.fundamentals,cutoffAt.slice(0,10));
      lab=buildHistoryLab({origins,fred,earningsEvents,evaluations:state.evaluations,consensus:state.consensus,asOf:cutoffAt,prior:state.lab,promote:promoteWinner,
        currency:currencyStep?{splits:currencySplits(state,{chains,sectors,industries,cutoffAt})}:null});
      state.lab={version:LAB_VERSION,builtAt:cutoffAt,origins:kept,winner:lab.winner,summary:lab.summary,bands:lab.bands,calibration:lab.calibration,...(currencyStep?{currencySteps:{}}:{})};
    }catch(e){lab=null;state.lab={...(state.lab||{}),error:String(e?.message||e).slice(0,200)};}
  }
  for(const c of state.cohort?.companies||[]){
    const announcement=chains[c.symbol]?.fundamentals?.nextEarningsDate,remaining=announcement?(Date.parse(announcement)-Date.parse(cutoffAt))/DAY:null;
    // Yahoo gives a date with no time, read as UTC midnight, so a report later
    // the same ET day looked past and was labelled 'unscheduled' (NVDA,
    // 2026-11-17). A same-day date is the next report.
    const sameDay=remaining!==null&&remaining<0&&/^\d{4}-\d{2}-\d{2}$/.test(String(announcement))&&String(announcement)===new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date(cutoffAt));
    const horizon=remaining===null||(remaining<0&&!sameDay)?'unscheduled':remaining>30?'T30plus':remaining>14?'T30':remaining>7?'T14':remaining>1?'T7':'T1';
    const args={symbol:c.symbol,observations:state.observations[c.symbol]||[],cutoffAt,liveEvaluations:state.evaluations,horizon,reportedPeriodEnd:knownReportedPeriod(chains[c.symbol]?.fundamentals),segmentMix:segmentInputMix(state.mix[c.symbol])};
    let run=forecastQuarter(args);
    // A rule that passed the history test supplies the revenue; forecastQuarter
    // decides whether it is used (see `historyModel` there).
    if(lab&&run.target&&finite(run.comparison?.baseRevenue)){
      const known=quarterlyFacts(args.observations,cutoffAt).filter(q=>q.currency===run.currency&&q.basis===run.basis),targetEnd=run.target.end;
      const step=lab.liveCurrency({symbol:c.symbol,known,targetEnd,cutoffAt});
      if(step)state.lab.currencySteps[c.symbol]=step;
      const historyModel=lab.liveRevenue({symbol:c.symbol,known,targetEnd,baseRevenue:run.comparison.baseRevenue,cutoffAt});
      if(historyModel)run=forecastQuarter({...args,historyModel});
    }
    if(['ready','partial'].includes(run.status)&&finite(run.outputs?.revenue)){
      const old=state.runs.find(r=>r.inputKey===run.inputKey);if(!old){state.runs.push(run);artifacts.set('earnings-forecast/runs/'+run.id+'.json',run);}state.current[c.symbol]=old?.id||run.id;
    }else delete state.current[c.symbol];
    state.reconstructed[c.symbol]=reconstructedBacktest(c.symbol,state.observations[c.symbol]||[],cutoffAt);
  }
  const payload=buildForecastPayload({state,chains,builtAtIso:cutoffAt,collection:{requestsThisRun:state.dailyCost.requests-initialRequests,requestsToday:state.dailyCost.requests,bytesToday:state.dailyCost.bytes,requestLimitPerDay:maxRequests,collectionError:state.collectionError||null}});
  payload.enabled=true;
  attachHistoryTest(state,payload);
  attachCompanyResearch({state,payload,chains,asOf:cutoffAt,industryInputs:{universe}});
  for(const c of payload.companies){const q=chains[c.symbol];c.valuationReference={spot:q?.spot??null,quoteAsOf:q?.quoteAsOf||null,currency:q?.quoteProvenance?.currency||null,forwardPE:q?.fundamentals?.forwardPE??null,reportedPeriodEnd:knownReportedPeriod(q?.fundamentals),asOf:cutoffAt};}
  return {state,payload,artifacts,industryUniverse:universe};
}

export async function writeEarningsForecast({dataDir,prepared}){
  // Both the full bake and the standalone refresh use the same collected
  // snapshots. Publication never initiates another source scan.
  const industryInputs={};
  for(const[key,file]of [['memory','ram-prices.json'],['gpu','accelerator-prices.json'],['capex','ai-capex.json']]){
    try{industryInputs[key]=JSON.parse(await readFile(resolve(dataDir,file),'utf8'));}
    catch{industryInputs[key]=null;}
  }
  prepared.payload.industryEvidence=buildIndustryEvidence({...industryInputs,asOf:prepared.payload.builtAtIso,universe:prepared.industryUniverse||[]});
  const stateText=JSON.stringify(prepared.state);
  if(prepared.payload.companyStorage)Object.assign(prepared.payload.companyStorage,{
    stateBytes:Buffer.byteLength(stateText),
    pendingArchiveBytes:[...prepared.artifacts.values()].reduce((sum,value)=>sum+Buffer.byteLength(JSON.stringify(value)),0),
    payloadBytes:0,
  });
  let text=JSON.stringify(prepared.payload);
  if(prepared.payload.companyStorage)for(let i=0;i<3;i++){prepared.payload.companyStorage.payloadBytes=Buffer.byteLength(text);text=JSON.stringify(prepared.payload);}
  // Validate the complete UI snapshot before writing any new archive objects.
  if(Buffer.byteLength(text)>3_000_000)throw Error('Forecast UI payload exceeds budget');
  // Publish the pathname only after bytes are complete. Exclusive hard links
  // make concurrent identical puts idempotent without exposing partial JSON.
  for(const[key,value]of prepared.artifacts){
    const path=resolve(dataDir,key);await mkdir(dirname(path),{recursive:true});const text=JSON.stringify(value),temp=path+'.'+randomUUID()+'.tmp';
    await writeFile(temp,text,{flag:'wx'});
    try{try{await link(temp,path);}catch(e){if(e.code!=='EEXIST')throw e;if(await readFile(path,'utf8')!==text)throw Error('Immutable forecast artifact collision: '+key);}}finally{await unlink(temp);}
  }
  for(const[key,body]of [[FORECAST_STATE_KEY,stateText],[FORECAST_KEY,text]]){const path=resolve(dataDir,key),temp=path+'.'+randomUUID()+'.tmp';await writeFile(temp,body,{flag:'wx'});await rename(temp,path);}
  return {companies:prepared.payload.companies.length,forecasts:prepared.payload.companies.filter(c=>finite(c.forecast.outputs?.revenue)&&c.forecast.status!=='stale').length,bytes:Buffer.byteLength(text)};
}

export async function refreshEarningsForecast({dataDir,chains,universe,sectors,cikMap,fetchImpl,now}){
  const previous=await readForecastState(dataDir),prepared=await prepareEarningsForecast({previous,chains,universe,sectors,cikMap,fetchImpl,now});
  return {...await writeEarningsForecast({dataDir,prepared}),prepared};
}

export async function runEarningsForecastCli(){
  const root=fileURLToPath(new URL('../',import.meta.url)),dataDir=resolve(root,'data');
  const {TICKERS,SECTORS}=await import('./build.mjs');const chains={};
  for(const s of TICKERS){try{chains[s]=JSON.parse(await readFile(resolve(dataDir,s+'.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}}
  // A local public heatmap can fill ranking-only market caps without fabricating financials.
  try{const h=JSON.parse(await readFile(resolve(dataDir,'earnings-launch-ranking.json'),'utf8'));for(const r of h.rows||[])if(!chains[r.t])chains[r.t]={quoteAsOf:h.asOf,fundamentals:{name:r.n,marketCap:r.mc}};}catch(e){if(e.code!=='ENOENT')throw e;}
  const result=await refreshEarningsForecast({dataDir,chains,universe:TICKERS,sectors:SECTORS});
  console.log(JSON.stringify({companies:result.companies,forecasts:result.forecasts,bytes:result.bytes,cost:result.prepared.payload.cost,status:result.prepared.payload.companies.map(c=>({symbol:c.symbol,status:c.forecast.status,reason:c.forecast.reason,error:c.collectionError,target:c.forecast.target,outputs:c.forecast.outputs}))},null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)runEarningsForecastCli().catch(e=>{console.error(e);process.exitCode=1;});
