// Serialized into the existing browser bundle. Diagnostics stay Owner-only.
export function updateCheckerClient(window, document, ctx) {
  var data=null, error='', loading=false, generation=0, controller=null, summaryController=null, summaryBusy=false, summarySerial=0;
  function esc(v){ return String(v == null ? '' : v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function time(v){var n=Date.parse(v);return isFinite(n)?new Date(n).toLocaleString():'Not recorded';}
  function link(run){return run && /^https:\/\/github\.com\/lilseancoc-png\/stonks\/actions\/runs\/\d+$/.test(run.url)?'<a href="'+esc(run.url)+'" target="_blank" rel="noopener noreferrer">Open run and logs ↗</a>':'';}
  function issue(row){return ['available','reference','on-demand','monitor'].indexOf(row.status)<0;}
  function badge(status){return '<span class="uc-status" data-status="'+esc(status)+'">'+esc(status)+'</span>';}
  function notice(monitor,issues){
    var el=document.getElementById('update-checker-notice');
    if(!ctx.owner()){if(el)el.remove();return;}
    if(!el){el=document.createElement('a');el.id='update-checker-notice';el.className='uc-notice';el.href='/?tab=update-checker';var host=document.querySelector('#side-nav .nav-tools');var pin=document.getElementById('workspace-pin');if(host&&pin&&pin.parentNode===host)host.insertBefore(el,pin.nextSibling);else if(host)host.appendChild(el);else document.body.appendChild(el);}
    el.hidden=monitor.status==='available' && issues===0;el.setAttribute('data-status',issues>0 && monitor.status==='available'?'review':String(monitor.status||'unknown'));
    el.textContent=issues>0 && monitor.status==='available'?'Update Checker: '+issues+(issues===1?' check needs':' checks need')+' review':monitor.status==='failed'?'Update Checker: a workflow failed':monitor.status==='stuck'?'Update Checker: a workflow is stuck':monitor.status==='degraded'?'Update Checker: degraded output or log errors':monitor.status==='deployment'?'Update Checker: code deployment needs review':monitor.status==='endpoint'?'Update Checker: a live endpoint is failing':monitor.status==='overdue'?'Update Checker: full data build overdue':monitor.status==='stale'?'Update Checker: monitor out of date':'Update Checker: status unavailable';
    // A monitor-level state used to replace the count, hiding feature issues.
    if(issues>0 && monitor.status!=='available')el.textContent+=' · '+issues+(issues===1?' check needs':' checks need')+' review';
    el.title=el.textContent;
  }
  function reset(){generation++;summarySerial++;if(controller)controller.abort();if(summaryController)summaryController.abort();summaryBusy=false;data=null;error='';loading=false;var el=document.getElementById('update-checker-root');if(el)el.innerHTML='';el=document.getElementById('update-checker-notice');if(el)el.remove();}
  function runCard(run){
    if(!run)return '<p class="uc-muted">No recorded run.</p>';
    var html='<p>'+badge(run.conclusion)+' '+esc(run.scope)+' · '+esc(time(run.createdAt))+'</p>';
    if(run.fullBuild && ['skipped','not_reached'].includes(run.siteBuild))html+='<p>This attempt stopped before site generation. Published features may still show the previous build.</p>';
    if(run.fullBuild)html+='<p>Site generation: '+esc(run.siteBuild)+' · Data publication: '+esc(run.publication)+'</p>';
    (run.failures||[]).forEach(function(f){html+='<p class="uc-failure">'+esc(f.job)+': '+esc(f.steps.length?f.steps.join(', '):'Job failed without a step result')+'</p>';});
    if(run.diagnostics){run.diagnostics.findings.forEach(function(f){html+='<p class="uc-failure">'+esc(f.detail)+' ('+f.count+')</p>';});if(run.diagnostics.unavailableJobs)html+='<p class="uc-muted">'+run.diagnostics.unavailableJobs+' job logs unavailable. Coverage is incomplete.</p>';if(run.diagnostics.expiredJobs)html+='<p class="uc-muted">'+run.diagnostics.expiredJobs+' job logs expired on GitHub (kept 90 days). The run result above still counts.</p>';}
    if(run.status && run.status!=='completed')html+='<p>'+esc(run.status)+' since '+esc(time(run.startedAt))+'</p>';
    return html+link(run);
  }
  function tone(w){var r=w.latest,c=w.latestCompleted;if(r&&r.status&&r.status!=='completed')return 'running';if(!c)return 'none';return ['success','neutral','skipped'].indexOf(c.conclusion)>=0?'ok':['failure','timed_out','startup_failure','action_required'].indexOf(c.conclusion)>=0?'bad':'warn';}
  function ago(v){var n=Date.parse(v);if(!isFinite(n))return 'no run';var m=Math.max(0,Math.round((Date.now()-n)/60000));return m<60?m+' min ago':m<2880?Math.round(m/60)+' h ago':Math.round(m/1440)+' d ago';}
  function jobPills(m){var ws=m.workflows||[];if(!ws.length)return '';var word={ok:'Passed',bad:'Failed',warn:'Needs review',running:'Running',none:'No run'};return '<ul class="uc-pills" aria-label="Data jobs">'+ws.map(function(w){var t=tone(w),r=w.latest||w.latestCompleted,name=r&&r.name?r.name:String(w.path).replace(/\.yml$/,'');return '<li class="uc-pill" data-tone="'+t+'" title="'+esc(word[t]+(r?' · '+(r.conclusion||r.status)+' · '+time(r.createdAt):''))+'"><i aria-hidden="true"></i><b>'+esc(name)+'</b><span>'+esc(word[t])+(r?' · '+esc(ago(r.createdAt)):'')+'</span></li>';}).join('')+'</ul>';}
  // Data sources (source-health.json, written by the bake): what each outside
  // feed delivered, with the carry-forward streak and the bad days in 30.
  function sourcesHtml(src){
    if(!src || !Array.isArray(src.sources) || !src.sources.length)return '';
    var word={ok:'Fresh',partial:'Partly carried',carried:'Carried forward',aged:'Aged',missing:'Missing',unreadable:'Unreadable'};
    var review=src.sources.filter(function(r){return r.review;}).length;
    var rows=src.sources.slice().sort(function(a,b){return (b.review?1:0)-(a.review?1:0)||(b.streak||0)-(a.streak||0)||a.label.localeCompare(b.label);}).map(function(r){
      var t=r.state==='ok'?'ok':r.state==='partial'?'warn':r.review?'bad':'warn';
      return '<tr data-uc-review="'+(r.review?'1':'0')+'"><td><b>'+esc(r.label)+'</b><br><span class="uc-muted">'+esc(r.provider)+' · '+esc(r.cadence)+'</span></td>'+
        '<td><span class="uc-source-state" data-tone="'+t+'"><i aria-hidden="true"></i>'+esc(word[r.state]||r.state)+'</span><br><span class="uc-muted">'+esc(r.detail||'')+'</span></td>'+
        '<td class="num">'+(r.at?esc(ago(r.at)):'—')+'</td><td class="num">'+(r.streak||0)+'</td><td class="num">'+(r.badDays30||0)+'</td></tr>';
    }).join('');
    return '<details class="uc-workflows uc-sources"'+(review?' open':'')+'><summary>Data sources · '+src.sources.length+' feeds'+(review?' · '+review+' to review':' · all fresh')+'</summary>'+
      '<p class="uc-muted">From the last full build'+(src.builtAtIso?' at '+esc(time(src.builtAtIso)):'')+'. A feed the build could not read keeps its last-good copy and is marked carried; a carry streak of '+esc(src.reviewStreak||3)+' days or more is worth a look at the source.</p>'+
      '<div class="uc-source-wrap"><table class="uc-source-table"><thead><tr><th scope="col">Source</th><th scope="col">State</th><th scope="col" class="num">Newest data</th><th scope="col" class="num">Carry streak (days)</th><th scope="col" class="num">Bad days in 30</th></tr></thead><tbody>'+rows+'</tbody></table></div></details>';
  }
  // Automatic engine data checks (lib/data-checks.mjs, in source-health.json
  // as engineFeeds): coverage, believable values and freshness of every feed
  // the strategy engines read, and what the guard took away.
  function feedChecksHtml(c){
    if(!c || !Array.isArray(c.feeds) || !c.feeds.length)return '';
    var word={ok:'Passed',warn:'Check',fail:'Failed',missing:'Not read'};
    var failed=c.feeds.filter(function(f){return f.state==='fail';}).length;
    var order={fail:0,warn:1,missing:2,ok:3};
    var rows=c.feeds.slice().sort(function(a,b){return (order[a.state]-order[b.state])||a.label.localeCompare(b.label);}).map(function(f){
      var t=f.state==='ok'?'ok':f.state==='fail'?'bad':'warn';
      var cov=f.coverage&&f.coverage.of?f.coverage.read+' of '+f.coverage.of:'—';
      return '<tr data-uc-feed="'+esc(f.id)+'"><td><b>'+esc(f.label)+'</b><br><span class="uc-muted">'+esc(f.provider)+'</span></td>'+
        '<td><span class="uc-source-state" data-tone="'+t+'"><i aria-hidden="true"></i>'+esc(word[f.state]||f.state)+'</span><br><span class="uc-muted">'+esc(f.detail||'')+'</span>'+(f.guarded?'<br><span class="uc-muted"><b>Engines:</b> '+esc(f.guard)+'</span>':'')+'</td>'+
        '<td class="num">'+esc(cov)+'</td><td><span class="uc-muted">'+esc(f.uses||'')+'</span></td></tr>';
    }).join('');
    return '<details class="uc-workflows uc-sources uc-feed-checks"'+(failed?' open':'')+'><summary>Engine data checks · '+c.feeds.length+' feeds'+(failed?' · '+failed+' failed':' · none failed')+'</summary>'+
      '<p class="uc-muted">Every full build checks each feed the strategy engines read: did it cover most of its names, is every number possible, and is it from the latest session.'+(c.mode==='report'?' Report mode: the engines still read a failed feed.':' A feed that fails is taken away from the engines for that run, so the rules that read it skip it.')+(c.builtAtIso?' Last checked '+esc(time(c.builtAtIso))+'.':'')+'</p>'+
      '<div class="uc-source-wrap"><table class="uc-source-table"><thead><tr><th scope="col">Feed</th><th scope="col">Check</th><th scope="col" class="num">Covered</th><th scope="col">Read by</th></tr></thead><tbody>'+rows+'</tbody></table></div></details>';
  }
  function render(){
    var root=document.getElementById('update-checker-root');if(!root || !ctx.owner())return;
    var html='<div class="uc-toolbar"><button type="button" class="book-more" data-uc-refresh'+(loading?' disabled':'')+'>'+(loading?'Checking…':'Refresh status')+'</button><span class="uc-muted">'+(data?'Observed '+esc(time(data.observedAt)):'')+'</span></div>';
    if(error)html+='<p class="uc-warning" role="status">'+esc(error)+(data?' The snapshot below was not refreshed.':'')+'</p>';
    if(!data){root.innerHTML=html+'<p>'+(loading?'Reading build history and published outputs…':'No status loaded.')+'</p>';bind(root);return;}
    var m=data.monitor;
    html+='<div class="uc-lead"><h3>'+esc(data.status==='available'?'No issues detected':'Updates need attention')+'</h3><p>'+esc(m.detail)+'</p><p>'+data.issues+' of '+data.features.length+' site features need review.</p></div>';
    html+=jobPills(m);
    if(m.monitorStale)html+='<p class="uc-warning">Workflow history is out of date. Newer failures may be missing.</p>';
    html+='<p class="uc-muted">Independent scan '+esc(time(m.checkedAt))+'. Times use your local timezone.</p>';
    html+='<div class="uc-builds"><section><h3>Latest full data build</h3>'+runCard(m.fullBuild)+'</section><section><h3>Last successful full data build</h3>'+runCard(m.lastSuccessfulFullBuild)+'</section></div>';
    if(m.stuck && m.stuck.length)html+='<section class="uc-warning"><h3>Stuck workflows</h3>'+m.stuck.map(runCard).join('')+'</section>';
    if(m.expectedSlot)html+='<p class="uc-muted">Expected full-build slot: '+esc(m.expectedSlot.date)+' '+Math.floor(m.expectedSlot.minute/60)+':'+('0'+m.expectedSlot.minute%60).slice(-2)+' ET, with a 45-minute completion allowance.</p>';
    if(m.deployment)html+='<section class="uc-deployment"><h3>Code deployment</h3>'+badge(m.deployment.state)+' <span>main '+esc(m.deployment.sha.slice(0,8))+'</span></section>';
    // Site-down alarm (2026-12-22, lib/update-checker-alarm.mjs): two hourly
    // probes in a row down turn one Update checker run red per ET day.
    var sa=m.siteAlarm;
    if(sa && sa.state==='down')html+='<p class="uc-warning" data-uc-site-alarm>'+esc(sa.paused?'Vercel has paused the site (HTTP 402).':'The live site is failing.')+' Down on '+esc(sa.streak)+' hourly check'+(sa.streak===1?'':'s')+' in a row, since '+esc(time(sa.downSince))+'. '+(sa.lastAlertAt?'Last alert email (a red Update checker run): '+esc(time(sa.lastAlertAt))+'.':'No alert sent yet: it waits for a second hourly check.')+'</p>';
    else if(sa && sa.recoveredAt && Date.parse(m.checkedAt)-Date.parse(sa.recoveredAt)<86400000)html+='<p class="uc-muted" data-uc-site-alarm>The live site answered again at '+esc(time(sa.recoveredAt))+'.</p>';
    // Live endpoint probes (2026-11-20): signed-out GETs of the site's own
    // functions; 500 or worse means a deployed function is crashing.
    if(m.endpoints && Array.isArray(m.endpoints.rows) && m.endpoints.rows.length){var epDown=m.endpoints.rows.filter(function(r){return r.status==='down';}).length;html+='<details class="uc-workflows uc-endpoints"'+(epDown?' open':'')+'><summary>Live endpoints · '+m.endpoints.rows.length+' checked'+(epDown?' · '+epDown+' failing':' · all answering')+'</summary><p class="uc-muted">Signed-out requests to the site at '+esc(time(m.endpoints.checkedAt))+'. The home page is asked every hour, the functions every three hours (sooner after a failed answer). An Owner endpoint should answer 401 when signed out; 500 or worse means the function is crashing.</p>'+m.endpoints.rows.map(function(r){return '<article><h4>'+esc(r.label)+' <span class="uc-muted">'+esc(r.path)+'</span></h4>'+badge(r.status)+'<p>'+esc(r.detail)+(r.carried?' Asked at '+esc(time(r.checkedAt))+'.':'')+'</p></article>';}).join('')+'</details>';}
    // Server time against the free plan's 4 hours (lib/server-time.mjs).
    var st=m.serverTime;
    if(st)html+='<details class="uc-workflows" data-uc-server-time'+(st.why?' open':'')+'><summary>Server time · about '+esc(Math.round(st.usedMin))+' of '+esc(st.limitMin)+' free minutes used in 30 days'+(st.why?' · needs a look':'')+'</summary><p'+(st.why?' class="uc-warning"':'')+'>'+esc(st.line)+'</p>'+(st.parts&&st.parts.length?'<p class="uc-muted">Largest parts, last '+esc(st.days)+' day'+(st.days===1?'':'s')+': '+st.parts.map(function(r){return esc(r.part)+' '+esc(r.min)+' min ('+esc(r.share)+'%, '+esc(r.requests)+' requests)';}).join(' · ')+'</p>':'')+'<p class="uc-muted">Vercel pauses the site at '+esc(st.limitMin)+' minutes. Measured inside the site’s own functions, so Vercel’s usage page can read a little higher.</p></details>';
    if(st && st.sites && st.sites.sports != null)html+='<p class="uc-muted">Measured over '+esc(st.days)+' days · Stocks '+esc(st.sites.stocks)+' min · Sports '+esc(st.sites.sports)+' min · Combined target '+esc(st.targetMin)+' min/day</p>';
    var a=data.artifacts;html+='<details class="uc-workflows"><summary>Stored data and log integrity'+(a?' · '+a.checked+' artifacts checked':' · awaiting scan')+'</summary>';
    if(a){html+='<p>'+a.issueCount+' integrity or stored-log issues. '+(a.complete?'Inventory scan completed.':'Inventory coverage is incomplete.')+'</p>';(a.issues||[]).forEach(function(row){html+='<article><h4>'+esc(row.key)+'</h4>'+badge(row.status)+'<p>'+esc(row.detail)+'</p></article>';});}html+='</details>';
    html+=feedChecksHtml(data.sources&&data.sources.engineFeeds);
    html+=sourcesHtml(data.sources);
    html+='<details class="uc-workflows"><summary>Monitored workflows</summary>'+(m.workflows||[]).map(function(w){return '<article><h4>'+esc(w.latest?w.latest.name:w.path)+'</h4>'+runCard(w.latest)+'</article>';}).join('')+'</details>';
    html+='<section class="uc-features"><h3>Feature coverage</h3><p class="uc-muted">Every feature has a data check or an explicit reference / request-driven designation. Valid empty results are allowed. Raw log text and private payload values are never included.</p><label>Show <select data-uc-filter><option value="issues">Needs review</option><option value="all">All features</option></select></label><div class="uc-feature-list">';
    data.features.slice().sort(function(a,b){return (!issue(a))-(!issue(b))||a.label.localeCompare(b.label);}).forEach(function(f){html+='<article class="uc-feature" data-uc-available="'+(!issue(f)?'1':'0')+'"'+(!issue(f)?' hidden':'')+'><div><h4>'+esc(f.label)+'</h4>'+badge(f.status)+'</div><p>'+esc(f.detail)+'</p><p class="uc-muted">Content time: '+esc(time(f.asOf))+(f.key?' · '+f.maxHours+'-hour window':'')+'</p></article>';});
    html+='</div><p class="uc-all-clear"'+(data.issues?' hidden':'')+'>No feature output issues found.</p></section><p class="uc-limitation">'+esc(data.limitation)+'</p>';
    root.innerHTML=html;bind(root);
  }
  function bind(root){
    var btn=root.querySelector('[data-uc-refresh]');if(btn)btn.onclick=load;
    var filter=root.querySelector('[data-uc-filter]');if(filter)filter.onchange=function(){root.querySelectorAll('[data-uc-available="1"]').forEach(function(row){row.hidden=filter.value!=='all';});root.querySelector('.uc-all-clear').hidden=filter.value==='all'||data.issues>0;};
  }
  async function request(kind,signal){
    var ready=kind==='summary' && ctx.ready?ctx.ready():null;
    if(ready && ready.version===1 && ready.monitor)return ready;
    var response=await window.fetch('/api/auth/me?checker='+kind,{credentials:'same-origin',cache:'no-store',signal:signal});
    if(response.status===401 || response.status===403){reset();ctx.revoke();return null;}
    if(!response.ok)throw new Error('Status checks are unavailable. Try again.');
    var value=await response.json();
    if(value.version!==1 || !value.monitor || kind==='status' && !Array.isArray(value.features))throw new Error('The status response could not be read. Try again.');
    return value;
  }
  async function load(){
    if(!ctx.owner() || loading)return;
    var current=++generation;loading=true;error='';render();controller=new window.AbortController();var timer=window.setTimeout(function(){if(controller)controller.abort();},20000);
    try{var value=await request('status',controller.signal);if(!value || current!==generation || !ctx.owner())return;data=value;notice(value.monitor,value.attentionCount);}
    catch(e){if(current===generation){error='Status checks are unavailable. Try again.';notice({status:'unknown'});}}
    finally{window.clearTimeout(timer);if(current===generation){loading=false;render();}}
  }
  async function checkSummary(){
    // The notice sits in the page frame, which a pane inside the site does not show.
    if(!ctx.owner() || ctx.pane || document.hidden || summaryBusy)return;
    summaryBusy=true;var current=++summarySerial;summaryController=new window.AbortController();var timer=window.setTimeout(function(){if(summaryController)summaryController.abort();},15000);
    try{var value=await request('summary',summaryController.signal);if(value && current===summarySerial && ctx.owner())notice(value.monitor,value.attentionCount);}
    catch(e){if(current===summarySerial && ctx.owner())notice({status:'unknown'});}
    finally{window.clearTimeout(timer);if(current===summarySerial)summaryBusy=false;}
  }
  window.setInterval(function(){if(ctx.owner() && !document.hidden){var pane=document.getElementById('page-pane-update-checker');if(pane && !pane.hidden)load();else checkSummary();}},300000);
  document.addEventListener('visibilitychange',function(){if(!document.hidden)checkSummary();});
  return {load:load,reset:reset,checkSummary:checkSummary};
}
