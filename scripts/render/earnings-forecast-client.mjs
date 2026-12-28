// Serialized into app.js. Private financial data stays in memory only.
export function earningsForecastFactory(host,doc,options,scenarioFactory,researchFactory,valuationFactory){
  const scenarios=scenarioFactory();
  const research=researchFactory?researchFactory(host,doc,{owner:options.owner,download:(value,name)=>download(value,name)},valuationFactory):null;
  const state={data:null,pending:false,error:null,symbol:null,view:'forecast',drafts:{},scenarioMessage:null,bound:false};
  const root=()=>doc.getElementById('earnings-forecast-root');
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const fmt=(n,ccy='USD',eps=false)=>finite(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:ccy,maximumFractionDigits:eps?2:2,...(eps?{}:{notation:'compact'})}).format(n):'Unavailable';
  const pct=n=>finite(n)?(n*100).toFixed(1)+'%':'Unavailable';
  const stamp=x=>x&&Number.isFinite(Date.parse(x))?new Date(x).toISOString().replace('T',' ').slice(0,16)+' UTC':'Unknown';
  const url=x=>typeof x==='string'&&/^https:\/\//.test(x)?esc(x):null;
  function valid(j){
    const list=(x,check)=>Array.isArray(x)&&x.every(check),optional=(x,check)=>x===undefined||x===null||check(x);
    const axis=a=>optional(a,a=>list(a.rows,r=>r&&typeof r.name==='string'&&finite(r.value)&&optional(r.isNew,v=>typeof v==='boolean'))&&typeof a.period?.currentPeriod?.endDate==='string'&&['quarter','annual'].includes(a.period.periodType)&&(a.currency==null||/^[A-Z]{3}$/.test(a.currency)));
    const metric=m=>m&&optional(m.value,finite)&&typeof m.unit==='string'&&optional(m.sourceUrl,u=>typeof u==='string');
    const companyRecord=r=>r&&r.version===1&&r.years===3&&typeof r.windowStart==='string'&&list(r.quarters,q=>q&&typeof q.end==='string'&&typeof q.start==='string'&&typeof q.currency==='string'&&q.metrics&&Object.values(q.metrics).every(metric))&&list(r.vendorFacts,x=>x&&typeof x.metric==='string'&&typeof x.currency==='string'&&finite(x.value)&&typeof x.firstSeenAt==='string')&&finite(r.retainedVendorVersions)&&optional(r.financialCoverage,f=>f&&optional(f.latestAgeDays,finite)&&list(f.missingLatestMetrics,x=>typeof x==='string')&&list(f.vendorMetrics,x=>x&&typeof x.metric==='string'&&finite(x.periods)&&optional(x.latestEnd,d=>typeof d==='string')));
    const industry=e=>e&&['memory','gpu','capex'].includes(e.id)&&['ram-prices','accelerator-prices','ai-capex'].includes(e.tab)&&typeof e.name==='string'&&typeof e.limit==='string'&&list(e.rows,r=>r&&typeof r.label==='string'&&optional(r.value,finite)&&typeof r.unit==='string'&&typeof r.status==='string'&&optional(r.date,d=>typeof d==='string'))&&list(e.connections,r=>r&&/^[A-Z0-9.]{1,6}$/.test(r.symbol)&&['role','mechanism','confirm'].every(k=>typeof r[k]==='string'));
    const issuer=c=>c&&typeof c.symbol==='string'&&/^[A-Z0-9.]{1,6}$/.test(c.symbol)&&optional(c.former,x=>Number.isFinite(Date.parse(x.leftAt)))&&optional(c.joinedAt,x=>Number.isFinite(Date.parse(x)))&&c.forecast&&typeof c.forecast.status==='string'&&(!c.forecast.currency||['USD','TWD'].includes(c.forecast.currency))&&optional(c.forecast.warnings,w=>list(w,v=>typeof v==='string'))&&c.profile&&list(c.profile.drivers,d=>d&&typeof d.name==='string')&&optional(c.profile.boundaries,b=>list(b,v=>typeof v==='string'))&&list(c.sources,s=>s&&typeof s.metric==='string')&&list(c.evaluations,e=>e&&['revenue','eps'].includes(e.metric)&&['USD','TWD'].includes(e.currency))&&axis(c.mix?.product)&&axis(c.mix?.geographic)&&optional(c.historical,h=>list(h.horizons,r=>r&&r.revenue))&&optional(c.companyRecord,companyRecord)&&optional(c.valuationReference,r=>r&&optional(r.spot,finite)&&optional(r.forwardPE,finite))&&optional(c.currencyStep,x=>finite(x.shift)&&finite(x.amount)&&finite(x.abroad)&&typeof x.splitEnd==='string'&&list(x.parts,r=>r&&typeof r.code==='string'&&finite(r.share)));
    return j?.version===1&&Number.isFinite(Date.parse(j.builtAtIso))&&Array.isArray(j.companies)&&j.companies.length<=60&&new Set(j.companies.map(c=>c?.symbol)).size===j.companies.length&&j.companies.every(issuer)&&list(j.methodology,m=>typeof m==='string')&&optional(j.context,c=>list(c,x=>x&&finite(x.value)))&&optional(j.industryEvidence,e=>list(e,industry))&&optional(j.historyTest,t=>t&&typeof t.read==='string'&&typeof t.verdict==='string'&&list(t.models,m=>m&&typeof m.id==='string'&&typeof m.label==='string'));
  }
  function save(){try{host.localStorage.setItem('stonks-earnings-forecast-view',JSON.stringify({symbol:state.symbol,view:state.view}));}catch{}}
  function restore(){try{const s=JSON.parse(host.localStorage.getItem('stonks-earnings-forecast-view')||'{}');if(typeof s.symbol==='string')state.symbol=s.symbol;if(['forecast','assumptions','business','record','history','kalshi','sources','valuation','company','industry'].includes(s.view))state.view=s.view;}catch{}}
  function table(headers,rows){return '<div class="ef-table-scroll"><table class="ef-table"><thead><tr>'+headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';}
  function metric(label,value,caption){return '<div class="ef-metric"><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(caption)+'</small></div>';}
  function notice(text){return '<p class="ef-notice" role="status">'+esc(text)+'</p>';}
  const company=()=>state.data?.companies.find(c=>c.symbol===state.symbol);
  function draft(c){const key=scenarios.basis(c),old=state.drafts[c.symbol];if(!old||old.basis!==key){state.drafts[c.symbol]={basis:key,value:scenarios.defaults(c)};if(old)state.scenarioMessage='The forecast or mix source changed. A fresh scenario now uses the new snapshot.';}return state.drafts[c.symbol].value;}
  function download(value,name){const blob=new host.Blob([JSON.stringify(value,null,2)],{type:'application/json'}),href=host.URL.createObjectURL(blob),a=doc.createElement('a');a.href=href;a.download=name;a.click();host.setTimeout(()=>host.URL.revokeObjectURL(href),1000);}
  function numberInput(label,key,value,{row=null,min=-200,max=100,placeholder='Unknown',step='any'}={}){return '<label>'+esc(label)+'<input type="number" step="'+esc(step)+'" min="'+min+'" max="'+max+'" '+(row===null?'data-ef-field="'+key+'"':'data-ef-row="'+row+'" data-ef-row-field="'+key+'"')+' value="'+(finite(value)?esc(value!==0&&Math.abs(value)<.0001?value:Number(value.toFixed(4))):'')+'" title="'+esc(finite(value)?'Full value: '+value:'Unknown until supplied')+'" placeholder="'+esc(placeholder)+'" aria-label="'+esc(label+(row===null?'':' for revenue line '+(row+1)))+'"></label>';}
  function scenarioSummary(c,d){const r=scenarios.calculate(c,d),o=r.outputs,b=c.forecast.outputs,ccy=c.forecast.currency||'USD';return '<div class="ef-metrics ef-scenario-results">'+metric('Scenario revenue',fmt(o.revenue,ccy),'Base '+fmt(b.revenue,ccy))+metric('Operating income',fmt(o.operatingIncome,ccy),'Base '+fmt(b.operatingIncome,ccy))+metric('Diluted EPS',fmt(o.eps,ccy,true),'Base '+fmt(b.eps,ccy,true))+'</div>'+(r.errors.length?'<p class="ef-summary-error" role="status">'+esc(r.errors[0])+'</p>':'');}
  function scenarioResults(c,d){
    const r=scenarios.calculate(c,d),ccy=c.forecast.currency||'USD',o=r.outputs,base=c.forecast.outputs||{},rows=d.axis==='consolidated'?null:d.splits[d.axis];
    return (state.scenarioMessage?notice(state.scenarioMessage):'')+(rows?'<p class="ef-share-total">Starting shares total '+esc(rows.every(r=>finite(r.weight))?rows.reduce((n,r)=>n+r.weight,0).toFixed(4)+'%':'incomplete')+'</p>':'')+
      r.errors.map(notice).join('')+r.warnings.map(notice).join('')+
      (!r.errors.length?table(['Financial bridge','Frozen forecast','Scenario','Change'],[['Revenue','revenue'],['Gross profit','grossProfit'],['Operating income','operatingIncome'],['Pretax income','pretaxIncome'],['Taxes','taxes'],['Net income','netIncome'],['Diluted EPS','eps']].map(([label,k])=>[esc(label),esc(fmt(base[k],ccy,k==='eps')),esc(fmt(o[k],ccy,k==='eps')),esc(fmt(finite(o[k])&&finite(base[k])?o[k]-base[k]:null,ccy,k==='eps'))])):'')+
      (r.rows.length?table(['Revenue line','Scenario revenue','Resulting share','Operating income'],r.rows.map(x=>[esc(x.name),esc(fmt(x.revenue,ccy)),esc(pct(x.resultShare)),esc(fmt(x.operatingIncome,ccy))])):'');
  }
  function assumptionsView(c){
    if(!finite(c.forecast.outputs?.revenue))return notice('A supported frozen revenue forecast is required to model a scenario.');
    const d=draft(c),a=scenarios.mix(c,d.axis),ccy=c.forecast.currency||'USD',rows=d.axis==='consolidated'?null:d.splits[d.axis];
    return '<section class="ef-workbench"><div class="ef-section-head"><h3>Adjust the quarter</h3><button type="button" data-ef-reset>Reset scenario</button></div><p>Each company keeps its own working scenario while this page is open. Export a scenario to keep it or compare alternatives later. Original forecasts and track records stay frozen.</p>'+
      '<div class="ef-live-summary" data-ef-summary aria-live="polite">'+scenarioSummary(c,d)+'</div>'+
      '<div class="ef-controls"><label>Scenario name<input maxlength="80" data-ef-name value="'+esc(d.name)+'"></label><label>Revenue mix<select data-ef-axis aria-label="Revenue mix">'+[['consolidated','Consolidated revenue'],['product','Products & business lines'],['geographic','Regions'],['custom','Custom hypothetical mix']].map(([v,l])=>'<option value="'+v+'"'+(d.axis===v?' selected':'')+(['product','geographic'].includes(v)&&!scenarios.mix(c,v)?' disabled':'')+'>'+l+'</option>').join('')+'</select></label>'+numberInput('Overall revenue change (%)','revenueDelta',d.revenueDelta,{min:-100,max:500})+'</div>'+
      '<p class="ef-subtle">Choose one mix. Product and regional effects are not stacked. Overall revenue change applies once to the entire scenario.</p>'+
      (['product','geographic'].some(axis=>!scenarios.mix(c,axis))?'<p class="ef-subtle">A reconciled product or regional disclosure is unavailable for some mix choices. Use a custom hypothetical mix to supply your own split.</p>':'')+
      (a?notice('Starting disclosure: '+a.period.currentPeriod.endDate+' · '+a.period.periodType+' · '+a.currency+'. The disclosed total matches same-period revenue within 1%. Shares use the disclosed total; these weights may differ from the upcoming quarter.'):'')+
      (rows?'<div class="ef-section-head"><h3>'+(d.axis==='custom'?'Your hypothetical revenue lines':'Mix assumptions')+'</h3><div><button type="button" data-ef-normalize>Normalize shares to 100%</button>'+(d.axis==='custom'?'<button type="button" data-ef-add>Add revenue line</button>':'')+'</div></div><p class="ef-subtle">Starting share allocates the frozen revenue forecast. Each line then changes by demand × '+(d.axis==='geographic'?'currency translation':'price')+'. Blank line margins inherit the consolidated operating margin below. They are assumptions, not reported segment margins.</p><div class="ef-mix-lines">'+rows.map((r,i)=>'<article><div class="ef-section-head">'+(d.axis==='custom'?'<label>Line name<input data-ef-row="'+i+'" data-ef-row-field="name" maxlength="100" value="'+esc(r.name)+'"></label>':'<h4>'+esc(r.name)+'</h4>')+(d.axis==='custom'?'<button type="button" data-ef-remove="'+i+'" aria-label="Remove '+esc(r.name)+'"'+(rows.length===1?' disabled':'')+'>Remove</button>':'')+'</div><div class="ef-row-controls">'+numberInput('Starting share (%)','weight',r.weight,{row:i,min:0,max:100})+numberInput(d.axis==='geographic'?'Local sales change (%)':'Demand / volume change (%)','demand',r.demand,{row:i,min:-100,max:500})+numberInput(d.axis==='geographic'?'FX translation change (%)':'Price / monetization change (%)','price',r.price,{row:i,min:-100,max:500})+numberInput('Operating margin (%)','margin',r.margin,{row:i,placeholder:'Inherit consolidated'})+'</div></article>').join('')+'</div>':'')+
      '<details class="ef-method" open><summary>Profit, tax and share assumptions</summary><p class="ef-subtle">Amounts below use '+esc(ccy)+' millions; shares use millions of local diluted shares. Blank values stay unknown. Enter 0 only when you intend zero. Gross margin checks the resulting operating income. Values display up to four decimals; full precision is retained until edited.</p><div class="ef-controls">'+numberInput('Consolidated operating margin (%)','operatingMargin',d.operatingMargin)+numberInput('Consolidated gross margin (%)','grossMargin',d.grossMargin)+numberInput('Effective tax rate (%)','taxRate',d.taxRate,{min:0,max:100})+numberInput('Net nonoperating items ('+ccy+' millions)','nonoperating',d.nonoperating,{min:-1e9,max:1e9})+numberInput('Common-income adjustment ('+ccy+' millions)','commonIncomeAdjustment',d.commonIncomeAdjustment,{min:-1e9,max:1e9})+numberInput('Diluted shares (millions)','dilutedShares',d.dilutedShares,{min:0,max:1e9})+'</div></details>'+
      '<div data-ef-results>'+scenarioResults(c,d)+'</div><div class="ef-scenario-actions"><button type="button" data-ef-scenario-export>Export scenario JSON</button><label class="ef-import">Import scenario JSON<input type="file" data-ef-import accept=".json,application/json"></label></div><p class="ef-subtle">Import requires the same company and frozen forecast/source snapshot. Files stay on your device. Scenario assumptions do not train the engine.</p></section>';
  }
  function forecastView(c){
    const f=c.forecast,ccy=f.currency||'USD',o=f.outputs||{},a=f.assumptions||{};
    if(!finite(o.revenue))return notice(f.reason||'Financial inputs are incomplete. A forecast has not been manufactured.');
    return '<div class="ef-metrics">'+metric('Revenue',fmt(o.revenue,ccy),'In-house point forecast')+metric('Operating income',fmt(o.operatingIncome,ccy),'Recent operating-margin assumption')+metric('Net income',fmt(o.netIncome,ccy),'After tax and common-income adjustment')+metric('Diluted EPS',fmt(o.eps,ccy,true),ccy==='TWD'?'TWD per local share, not USD per ADR':'GAAP · per diluted share')+'</div>'+
      rangeLine(f,ccy)+
      (f.history?.active?'<p class="ef-subtle">Revenue rule in use: <b>'+esc(f.history.label)+'</b>, which missed by less than the earlier rule in both halves of the stored history, by more than chance allows (see History test). The earlier rule would say '+esc(fmt(f.history.prior?.revenue,ccy))+'.</p>':'')+
      currencyLine(c,ccy)+
      kalshiCard(c)+
      '<p class="ef-subtle">'+esc(f.bands?'Point forecast with ranges from past misses; scenario ranges are not probability intervals':f.uncertainty||'Uncalibrated forecast')+'. Target end date is estimated from the issuer’s fiscal calendar.</p>'+
      '<div class="ef-columns"><section><h3>How the forecast is built</h3>'+table(['Financial bridge','Forecast'],[
        ['Revenue',fmt(o.revenue,ccy)],['Gross profit',fmt(o.grossProfit,ccy)],['Operating income',fmt(o.operatingIncome,ccy)],['Net nonoperating items',fmt(a.nonoperating,ccy)],['Pretax income',fmt(o.pretaxIncome,ccy)],['Taxes',fmt(o.taxes,ccy)],['Common-income adjustment',fmt(a.commonIncomeAdjustment,ccy)],['Net income',fmt(o.netIncome,ccy)],['Forecast diluted shares',finite(a.dilutedShares)?esc(new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2}).format(a.dilutedShares)):'Unavailable'],['Diluted EPS',fmt(o.eps,ccy,true)]
      ].map(r=>r.map(esc)))+'</section><section><h3>Baseline and assumptions</h3>'+table(['Assumption','Value'],[
        ['Seasonal or run-rate revenue baseline',fmt(f.baseline?.revenue,ccy)],['Prior-year reported EPS baseline',fmt(f.baseline?.eps,ccy,true)],[f.history?.active?'Revenue growth (earlier rule; revenue above uses the history-test winner)':'Revenue growth assumption',pct(a.growthRate)],['Comparable growth observations',String(a.growthSample??0)],['Gross margin',pct(a.grossMargin)],['Operating margin',pct(a.operatingMargin)],['Effective tax rate',pct(a.taxRate)],['Shares source quarter',a.sharesSourceEnd||'Unavailable']
      ].map(r=>r.map(esc)))+'<p class="ef-subtle">'+esc(a.growthRule||'')+'</p><p class="ef-subtle">'+esc(a.sharesRule||'')+'</p></section></div>'+
      '<section class="ef-scenario"><h3>Model a different mix</h3><p>Adjust product or regional shares, demand, pricing, margins, taxes and dilution in your own scenario.</p><button type="button" data-ef-view="assumptions">Adjust assumptions</button></section>';
  }
  function businessView(c){
    const mix=c.mix||{},axis=(name,a)=>'<section><h3>'+name+'</h3>'+(!a?'<p class="ef-subtle">This breakdown is not available from the accepted disclosure. No split has been estimated.</p>':'<p class="ef-subtle">Period ended '+esc(a.period.currentPeriod.endDate)+' · '+esc(a.period.periodType)+' · '+esc(a.currency||'unknown currency')+'</p>'+table(['Reported revenue line','Revenue','Share of disclosed breakdown'],a.rows.map(r=>{const total=a.rows.reduce((v,x)=>v+x.value,0);return [esc(r.name)+(r.isNew?' <span class="ef-badge">New since last filing</span>':''),esc(a.currency?fmt(r.value,a.currency):finite(r.value)?new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2}).format(r.value):'Unavailable'),esc(total>0?pct(r.value/total):'Unavailable')];})))+'</section>';
    return '<h3>'+esc(c.profile.archetype)+'</h3><p>'+esc(mix.note||(mix.product||mix.geographic?'':'Disclosed business mix is unavailable.'))+'</p><div class="ef-columns">'+axis('Products and business lines',mix.product)+axis('Regions',mix.geographic)+'</div><h3>Factors to investigate</h3><p>'+(c.profile.source==='reported-lines'?'No written profile exists for this company yet. These prompts list its largest reported revenue lines and regions.':'These relationships explain the research questions.')+' Their numerical effect remains uncalibrated.</p><div class="ef-drivers">'+c.profile.drivers.map(d=>'<article><small>'+esc(d.channel)+'</small><h4>'+esc(d.name)+'</h4><p>'+esc(d.rationale)+'</p><span>'+esc(d.exposure)+' · '+esc(d.status)+'</span></article>').join('')+'</div><p class="ef-subtle">'+(c.profile.boundaries||[]).map(esc).join(' ')+'</p>'+
      (state.data.context?.length?'<h3>Current external context</h3><p class="ef-subtle">Reused from the existing market snapshot. These readings are research context and do not add an unvalidated multiplier to revenue.</p>'+table(['Indicator','Reading','Source date','Evidence'],state.data.context.map(x=>[esc(x.label),esc(new Intl.NumberFormat('en-US',{maximumFractionDigits:3}).format(x.value)+' '+x.unit),esc(stamp(x.asOf)),url(x.url)?'<a href="'+url(x.url)+'" target="_blank" rel="noopener noreferrer">Source</a>':'Unavailable'])):'')+
      (url(c.profile.investorUrl)?'<a href="'+url(c.profile.investorUrl)+'" target="_blank" rel="noopener noreferrer">Issuer investor relations</a>':'');
  }
  // Forecast vs actual: one bar per quarter for the frozen forecast, a dot
  // for the reported value (green when it came in at or above the forecast).
  function fvaChart(rows,metric,title,note){
    const byQ=new Map();
    [...rows].filter(r=>r.metric===metric&&finite(r.forecast)&&finite(r.actual)).sort((a,b)=>String(a.cutoffAt).localeCompare(String(b.cutoffAt))).forEach(r=>byQ.set(r.targetEnd,r));
    const pts=[...byQ.values()].sort((a,b)=>String(a.targetEnd).localeCompare(String(b.targetEnd))).slice(-8);
    if(!pts.length)return '';
    const W=560,H=200,L=64,R=12,T=14,B=30,vals=pts.flatMap(r=>[r.forecast,r.actual]);
    let lo=Math.min(0,...vals),hi=Math.max(...vals);if(hi===lo)hi=lo+1;hi+= (hi-lo)*.08;
    const y=v=>T+(hi-v)/(hi-lo)*(H-T-B),band=(W-L-R)/pts.length,eps=metric==='eps';
    const ccy=pts[0].currency||'USD';
    const ticks=[lo,(lo+hi)/2,hi].map(v=>'<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y(v).toFixed(1)+'" y2="'+y(v).toFixed(1)+'" class="ef-fva-grid"/><text x="'+(L-6)+'" y="'+(y(v)+4).toFixed(1)+'" text-anchor="end" class="ef-fva-axis">'+esc(fmt(v,ccy,eps))+'</text>').join('');
    const marks=pts.map((r,i)=>{const cx=L+band*i+band/2,w=Math.min(34,band*.5),beat=r.actual>=r.forecast,tip=r.targetEnd+' · forecast '+fmt(r.forecast,r.currency,eps)+' · reported '+fmt(r.actual,r.currency,eps)+' ('+(r.error>=0?'+':'')+fmt(r.error,r.currency,eps)+')';
      return '<g><title>'+esc(tip)+'</title><rect x="'+(cx-w/2).toFixed(1)+'" y="'+Math.min(y(r.forecast),y(0)).toFixed(1)+'" width="'+w.toFixed(1)+'" height="'+Math.abs(y(0)-y(r.forecast)).toFixed(1)+'" rx="2" class="ef-fva-bar"/><circle cx="'+cx.toFixed(1)+'" cy="'+y(r.actual).toFixed(1)+'" r="5" class="ef-fva-dot '+(beat?'is-beat':'is-miss')+'"/><text x="'+cx.toFixed(1)+'" y="'+(H-10)+'" text-anchor="middle" class="ef-fva-axis">'+esc(String(r.targetEnd).slice(0,7))+'</text></g>';}).join('');
    const beats=pts.filter(r=>r.actual>=r.forecast).length;
    return '<figure class="ef-fva"><figcaption>'+esc(title)+'</figcaption><svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(title+': '+beats+' of '+pts.length+' quarters came in at or above the forecast')+'">'+ticks+marks+'</svg><p class="ef-subtle"><span class="ef-fva-key is-bar"></span>Frozen forecast <span class="ef-fva-key is-beat"></span>Reported at or above <span class="ef-fva-key is-miss"></span>Reported below · '+beats+' of '+pts.length+' at or above'+(note?' · '+esc(note):'')+'</p></figure>';
  }
  function recordView(c){
    const rows=c.evaluations||[],ccy=c.forecast.currency||'USD',sc=c.score||{},candidate=c.forecast.candidate;
    return '<div class="ef-metrics">'+metric('Resolved revenue quarters',String(sc.revenue?.n||0),'One forecast per target quarter')+metric('Revenue MAE',fmt(sc.revenue?.mae,ccy),'Mean absolute error')+metric('Revenue WAPE',pct(sc.revenue?.wape),'Absolute error ÷ reported revenue')+metric('EPS MAE',fmt(sc.eps?.mae,ccy,true),(sc.eps?.n||0)+' comparable quarters')+'</div>'+
      (()=>{const hist=(c.historical?.rows||[]).filter(r=>r.horizonDays===7);const chart=rows.length?fvaChart(rows,'revenue','Revenue: frozen forecast vs reported'):fvaChart(hist,'revenue','Revenue: retrospective check, 7 days before filing','not live history');
        const body=!rows.length?notice('Forward results are collecting. A forecast can be scored only after a comparable quarter is reported. No backfilled live accuracy is shown.'):
        table(['Target end','Metric','Frozen forecast','Actual','Actual − forecast','Cutoff'],rows.map(r=>[esc(r.targetEnd),esc(r.metric),esc(fmt(r.forecast,r.currency,r.metric==='eps')),esc(fmt(r.actual,r.currency,r.metric==='eps')),esc(fmt(r.error,r.currency,r.metric==='eps')),esc(stamp(r.cutoffAt))]));
        return chart?'<div class="ef-fva-grid-wrap">'+chart+'<div>'+body+'</div></div>':body;})()+
      '<h3>Learning candidate</h3><p>'+(candidate?'The '+(candidate.active?'active corrected':'shadow')+' revenue candidate is '+esc(fmt(candidate.revenue,ccy))+', using '+esc(String(candidate.sample))+' previously resolved quarters and a shrunk bias correction of '+esc(pct(candidate.biasFraction))+'.':'No supported correction candidate is available.')+'</p><p class="ef-subtle">'+esc(candidate?.promotionRule||'Candidate corrections remain experimental until independent forward comparisons justify promotion.')+'</p>'+segmentView(c)+(c.forecast.history?'<h3>History test rule</h3><p>'+esc(c.forecast.history.label)+': '+esc(fmt(c.forecast.history.revenue,ccy))+' revenue. '+esc(c.forecast.history.status)+'. '+esc(String(c.forecast.history.sample))+' resolved forward quarters so far.</p><p class="ef-subtle">'+esc(c.forecast.history.rule||'')+'</p>':'')+'<p class="ef-subtle">Signed error is actual minus forecast. Positive means we forecast too low. Revenue and EPS are evaluated separately; restatements do not rewrite the original run.</p>'+
      (c.historical?'<details class="ef-method"><summary>Retrospective filing-date checks</summary><p>'+esc(c.historical.label)+'</p><p class="ef-subtle">'+esc(c.historical.limits)+'</p>'+table(['Days before observed filing','Revenue quarters','Matched model MAE','Matched naive MAE'],c.historical.horizons.map(h=>[esc(h.horizonDays),esc(h.revenue.matchedN),esc(fmt(h.revenue.matchedModelMae,ccy)),esc(fmt(h.revenue.naiveMae,ccy))]))+'</details>':'');
  }
  // Ranges from the history test: how far reported results landed from past
  // forecasts for this company, shrunk toward every company's.
  function rangeLine(f,ccy){
    const b=f.bands;if(!b)return '';
    const span=(r,eps)=>esc(fmt(r[0],ccy,eps))+' to '+esc(fmt(r[1],ccy,eps));
    const row=(name,x,eps)=>x?'<div class="ef-range-row"><span>'+name+'</span><span><b>'+span(x.p50,eps)+'</b><small>half the time</small></span><span><b>'+span(x.p80,eps)+'</b><small>four times in five</small></span></div>':'';
    return '<section class="ef-range" aria-label="Forecast ranges"><h3>Where the result is likely to land</h3>'+row('Revenue',b.revenue,false)+row('Diluted EPS',b.eps,true)+'<p class="ef-subtle">From '+esc(String((b.revenue||b.eps).own))+' of this company’s past quarters and '+esc(String((b.revenue||b.eps).pool))+' across the list. The History test view shows how often results landed inside ranges built this way.</p></section>';
  }
  // The company's own currencies: how this quarter's move differs from last
  // quarter's, and what that adds to the forecast when the rule is in use.
  function currencyLine(c,ccy){
    const x=c.currencyStep;
    if(!x)return '';
    const p1=n=>finite(n)?(n>0.0005?'+':'')+(Math.abs(n)<0.0005?0:n*100).toFixed(1)+'%':'n/a',money=fmt(Math.abs(x.amount),ccy),names=state.data.historyTest?.currencyNames||{},up=x.shift>0;
    const read='Currencies change its revenue by '+p1(x.now)+' against a year ago, after '+p1(x.before)+' last quarter. '+
      (x.shift===0?'That is no real change, so the forecast stays as it is.':x.inUse?'The difference '+(up?'adds '+money+' to':'takes '+money+' off')+' this forecast.':'The difference would '+(up?'add '+money+' to':'take '+money+' off')+' the forecast, but the rule is not in use, so it is left out.');
    return '<section class="ef-currency" aria-label="Currencies"><h3>Currencies</h3><p>'+esc(p1(x.abroad).replace('+',''))+' of sales are outside the US. '+esc(read)+'</p>'+
      '<details class="ef-method"><summary>Currency by currency</summary>'+table(['Currency','Share of sales','This quarter against a year ago','Last quarter against a year ago'],x.parts.map(r=>[esc(names[r.code]||r.code),esc(p1(r.share).replace('+','')),esc(p1(r.now)),esc(p1(r.before))]))+
      '<p class="ef-subtle">Plus means the currency rose against the dollar, which lifts sales reported in dollars. Shares come from the split the company filed for the period ending '+esc(x.splitEnd)+'; places it does not name use the broad dollar.'+(x.partial?' Months that are not over yet use the latest full month.':'')+' Hedges are not counted.</p></details></section>';
  }
  // Kalshi's contracts on company results (earnings-odds.json): today's
  // ladders beside analysts and our own forecast. Context only.
  const KALSHI_KIND={revenue:'Revenue',eps:'Profit per share','guidance-revenue':'Revenue guidance','guidance-capex':'Capital spending guidance','guidance-ebitda':'EBITDA guidance'};
  const kalshiMoney=(n,eps)=>!finite(n)?'n/a':(n<0?'−':'')+(eps?'$'+Math.abs(n).toFixed(2):'$'+(Math.abs(n)>=1e9?(Math.abs(n)/1e9).toFixed(Math.abs(n)>=1e11?1:2)+'B':(Math.abs(n)/1e6).toFixed(1)+'M'));
  const kalshiMid=(x,eps)=>finite(x.mid)?kalshiMoney(x.mid,eps):x.bound?(x.bound.side==='below'?'Below ':'Above ')+kalshiMoney(x.bound.k,eps):'No middle';
  function kalshiList(symbol){return state.odds?.companies?.[symbol]||[];}
  // Our frozen forecast for the same quarter, when there is one.
  function ourFor(symbol,x){
    const f=state.data.companies.find(c=>c.symbol===symbol)?.forecast;
    if(!f?.target?.end||!x.period?.end||x.period.type!=='quarter'||f.currency&&f.currency!=='USD'||Math.abs(Date.parse(f.target.end)-Date.parse(x.period.end))>16*86400000)return null;
    return x.kind==='revenue'?f.outputs?.revenue??null:x.kind==='eps'?f.outputs?.eps??null:null;
  }
  function kalshiRow(symbol,x,named){
    const eps=x.kind==='eps',ours=ourFor(symbol,x);
    return [...(named?['<b>'+esc(symbol)+'</b>']:[]),
      '<a href="'+esc(x.url)+'" target="_blank" rel="noopener">'+esc(KALSHI_KIND[x.kind]||x.kind)+'</a><small>'+esc((x.period?.label||'')+(x.basis?' · '+x.basis:''))+'</small>',
      esc(kalshiMid(x,eps))+(finite(x.lo)&&finite(x.hi)?'<small>'+esc(kalshiMoney(x.lo,eps)+' to '+kalshiMoney(x.hi,eps))+'</small>':''),
      esc(finite(x.analysts)?kalshiMoney(x.analysts,eps):'n/a')+(eps&&finite(x.analysts)&&x.basis==='GAAP'?'<small>adjusted</small>':''),
      esc(finite(ours)?kalshiMoney(ours,eps):'n/a'),
      esc(Number(x.volume||0).toLocaleString('en-US'))+(x.thin?'<small>thin</small>':'')];
  }
  const KALSHI_HEAD=['Contract','Kalshi’s middle','Analysts','Our forecast','Contracts traded'];
  function kalshiCard(c){
    const rows=kalshiList(c.symbol).filter(x=>x.period?.type==='quarter'&&['revenue','eps'].includes(x.kind)&&ourFor(c.symbol,x)!==null);
    if(!rows.length)return '';
    return '<section class="ef-kalshi" aria-label="Kalshi contracts"><h3>What Kalshi traders expect</h3>'+table(KALSHI_HEAD,rows.map(x=>kalshiRow(c.symbol,x,false)))+'<p class="ef-subtle">Prices seen '+esc(stamp(rows[0].asOf))+'. They are shown for comparison and change nothing in this forecast.</p><button type="button" data-ef-view="kalshi">All contracts</button></section>';
  }
  function kalshiView(c){
    const o=state.odds;
    if(!o)return notice('Kalshi’s contracts have not been saved yet. They appear after the next full build.');
    const mine=kalshiList(c.symbol),rest=Object.entries(o.companies||{}).filter(([s])=>s!==c.symbol).sort((a,b)=>a[0].localeCompare(b[0])),s=o.score?.revenue||{},p1=n=>finite(n)?(n*100).toFixed(1)+'%':'n/a';
    const old=o.listed?.date&&(Date.parse(o.builtAtIso)-Date.parse(o.listed.date))/86400000>5;
    return '<div class="ef-kalshi-view"><p class="ef-subtle">Kalshi sells contracts that pay $1 if a company reports above a set number. The price is the market’s chance of that, so a row of them gives a middle and a likely range. '+esc(String(o.counts?.events||0))+' are open on '+esc(String(o.counts?.companies||0))+' companies we cover. They change no grade, pick, engine trade or forecast.</p>'+
      (old?notice('Kalshi’s list was last read on '+o.listed.date+'. The prices below may be old.'):'')+
      '<h3>'+esc(c.symbol)+'</h3>'+(mine.length?table(KALSHI_HEAD,mine.map(x=>kalshiRow(c.symbol,x,false)))+
        mine.map(x=>'<details class="ef-method"><summary>'+esc((KALSHI_KIND[x.kind]||x.kind)+', '+(x.period?.label||'period not named'))+': every step</summary>'+table(['Reported above','Chance'],x.steps.map(r=>[esc(kalshiMoney(r.k,x.kind==='eps')),esc(finite(r.p)?Math.round(r.p*100)+'%':'No price')]))+
          '<p class="ef-subtle">'+esc((x.line?'Settles on the line “'+x.line+'”. ':'')+(finite(x.spread)?'Buyers and sellers are '+Math.round(x.spread*100)+' cents apart on average. ':'')+(x.weekAgo&&finite(x.mid)?'A week earlier the middle was '+kalshiMoney(x.weekAgo.mid,x.kind==='eps')+'. ':'')+(String(x.kind).startsWith('guidance')?'These also pay nothing if the company gives no guidance, so there is no middle.':''))+'</p></details>').join('')
        :'<p class="ef-subtle">No open contract on '+esc(c.symbol)+' right now. Kalshi usually lists the next quarter a few weeks before the report.</p>')+
      (rest.length?'<h3>Other companies we cover</h3>'+table(['Company',...KALSHI_HEAD],rest.flatMap(([sym,list])=>list.map(x=>kalshiRow(sym,x,true)))):'')+
      '<h3>How close were they?</h3>'+(s.n?'<div class="ef-metrics">'+metric('Quarters settled',String(s.n),'Revenue, with both numbers saved')+metric('Kalshi’s average miss',p1(s.kalshi),'The day before the contract closed')+metric('Analysts’ average miss',p1(s.analysts),'Saved the same day')+metric('Kalshi was closer',s.kalshiCloser+' of '+s.n,'Judged after February’s reports')+'</div>'+
        table(['Company','Quarter','Kalshi','Analysts','Reported'],(o.settled||[]).filter(r=>r.kind==='revenue').slice(0,40).map(r=>['<b>'+esc(r.symbol)+'</b>',esc(r.period?.label||''),esc(kalshiMoney(r.kalshi))+(r.thin?'<small>thin</small>':''),esc(kalshiMoney(r.analysts)),esc(kalshiMoney(r.actual))])):'<p class="ef-subtle">No saved contract has settled yet. The comparison with analysts starts with the January reports and is judged after February’s.</p>')+
      '<details class="ef-method"><summary>How to read these</summary>'+(o.limits||[]).map(m=>'<p>'+esc(m)+'</p>').join('')+'</details></div>';
  }
  function historyView(c){
    const t=state.data.historyTest;
    if(!t)return notice('The history test has not run yet. It appears after the next full build.');
    const p1=n=>finite(n)?(n*100).toFixed(1)+'%':'n/a',pts=n=>finite(n)?(n>0?'+':'')+(n*100).toFixed(2)+' pts':'n/a';
    const kind={baseline:'Simple baseline',live:'Current rule',candidate:'Candidate',check:'Check only'};
    const status=m=>m.id===t.inUse?'In use':m.vsCurrent?.pass?'Passed':m.role==='candidate'?'Did not pass':'';
    const mine=t.byCompany?.[c.symbol],label=id=>(t.models.find(m=>m.id===id)||{}).label||id||'n/a';
    const cover=(name,x)=>[esc(name),esc(Math.round(x.claimed*100)+'%'),esc(x.n?p1(x.hit):'Collecting'),esc(String(x.n||0))];
    const e=t.eps||{},a=e.analysts||{},cf=t.consensus||{},step=t.models.find(m=>m.id==='currency')?.vsLatest;
    return (t.stale?notice('The history test could not run on the last build. This is the last good copy.'):'')+
      '<p class="ef-verdict" data-ef-verdict="'+esc(t.verdict)+'">'+esc(t.read)+'</p>'+
      '<div class="ef-metrics">'+metric('Company-quarters replayed',String(t.rows),t.companies+' companies over '+t.quarters+' quarters')+metric('History covered',t.from?t.from.slice(0,4)+' to '+t.to.slice(0,4):'None yet','Quarter ends '+(t.from||'n/a')+' to '+(t.to||'n/a'))+metric('Rule in use',t.inUseLabel||'Current rule',t.winner?'Since '+String(t.winner.since).slice(0,10):'No rule has beaten it')+metric('Bar to replace it','t '+t.tBar,t.trials+' rules were tried')+'</div>'+
      '<h3>Revenue: every rule on every stored quarter</h3><p class="ef-subtle">Each forecast uses only what was public '+esc(String(t.horizonDays))+' days before the results were filed. A miss is the gap to reported revenue, as a share of it.</p>'+
      '<div class="ef-history-rules">'+table(['Rule','Quarters','Typical miss','Average miss','Beats last year’s quarter','Against the current rule','Status'],t.models.map(m=>['<span title="'+esc(m.hint)+'">'+esc(m.label)+'</span><small>'+esc(kind[m.role]||'')+'</small>',esc(String(m.n)),esc(p1(m.typical)),esc(p1(m.average)),esc(m.id==='seasonal'?'':p1(m.beatsSeasonal)),esc(m.vsCurrent?pts(m.vsCurrent.diff)+(finite(m.vsCurrent.t)?' (t '+m.vsCurrent.t.toFixed(2)+')':''):''),esc(status(m))]))+'</div>'+
      '<p class="ef-subtle">“Against the current rule” is how much smaller the average miss was, in points of revenue (plus means closer). A candidate replaces the current rule only when it is closer in both halves of the history and its t value clears the bar. “Pick the best so far” is a check on the choosing itself and is never used.</p>'+
      (step?'<p class="ef-subtle" data-ef-currency-test="'+(step.pass?'pass':'no')+'">Own currencies must also beat “Latest growth” alone. On the '+esc(String(step.companies))+' companies with a usable sales split ('+esc(String(step.n))+' quarters), the average miss went from '+esc(p1(step.latest))+' to '+esc(p1(step.withStep))+' (t '+esc(finite(step.t)?step.t.toFixed(2):'n/a')+', '+esc(String(t.tBar))+' needed): '+(step.pass?'it passed.':'it did not pass.')+'</p>':'')+
      (mine&&mine.n?'<h3>'+esc(c.symbol)+' in the test</h3><div class="ef-metrics">'+metric('Quarters replayed',String(mine.n),(mine.from||'')+' to '+(mine.to||''))+metric('Typical miss, rule in use',p1(mine.inUse),'Current rule '+p1(mine.current))+metric('Same quarter last year',p1(mine.seasonal),'Typical miss of the simple baseline')+metric('Closest rule here',label(mine.closest),'Smallest average miss for this company')+'</div><p class="ef-subtle">One company’s history is short, so the rule in use is chosen across every company, not per company.</p>':'<p class="ef-subtle">'+esc(c.symbol)+' has no replayed quarters yet (it needs at least five reported quarters).</p>')+
      '<h3>Do the ranges hold?</h3><p class="ef-subtle">'+esc(t.ranges?.note||'')+'</p>'+
      table(['Range','Claimed','Results inside','Forecasts checked'],[cover('Revenue, likely range',t.ranges.revenue.p50),cover('Revenue, wide range',t.ranges.revenue.p80),cover('EPS, likely range',t.ranges.eps.p50),cover('EPS, wide range',t.ranges.eps.p80)])+
      '<h3>Earnings per share</h3>'+table(['Rule','Quarters','Typical miss','Average miss'],(e.models||[]).map(m=>[esc(m.label),esc(String(m.n)),esc(p1(m.typical)),esc(p1(m.average))]))+
      '<h3>Against analysts</h3>'+(a.n?table(['EPS, past quarters','Quarters','Typical miss','Average miss'],[['Our forecast (GAAP)',esc(String(a.n)),esc(p1(a.ours)),esc(p1(a.oursAverage))],['Analyst estimate (adjusted)',esc(String(a.n)),esc(p1(a.analysts)),esc(p1(a.analystsAverage))]])+'<p class="ef-subtle">'+esc(a.note||'')+'</p>':'<p class="ef-subtle">No stored analyst EPS estimates could be matched to replayed quarters yet.</p>')+
      '<p class="ef-subtle">Revenue: free sources keep no past analyst revenue estimates, so the estimates are saved from now on'+(cf.since?' (since '+esc(cf.since)+', '+esc(String(cf.companies))+' companies)':'')+'. '+(cf.revenue?.n?esc(String(cf.revenue.n))+' reported quarters so far: our average miss '+esc(p1(cf.revenue.ours))+', analysts '+esc(p1(cf.revenue.analysts))+'.':'The comparison starts when the first saved quarter is reported.')+'</p>'+
      '<h3>What the drivers rule learned</h3>'+(t.drivers?.fitted?table(['Input','Effect on revenue per typical move'],t.drivers.inputs.map(x=>[esc(x.label),esc(finite(x.weight)?(x.weight>0?'+':'')+(x.weight*100).toFixed(2)+'%':'n/a')]))+'<p class="ef-subtle">'+esc(t.drivers.note||'')+(t.drivers.macro?'':' Factory output and the dollar were not available on this build, so only the companies that already reported are used.')+'</p>':'<p class="ef-subtle">Not fitted yet: it needs more reported quarters.</p>')+
      '<details class="ef-method"><summary>Limits of this test</summary>'+(t.limits||[]).map(m=>'<p>'+esc(m)+'</p>').join('')+'</details>';
  }
  function segmentView(c){
    const g=c.forecast.segment,ccy=c.forecast.currency||'USD';
    if(!g)return '<h3>Business-line model</h3><p class="ef-subtle">Unavailable for this quarter. It needs a quarterly breakdown of at least two reported lines that adds up to revenue and compares with the same quarter a year earlier.</p>';
    return '<h3>Business-line model</h3><p>The '+(g.active?'active':'shadow')+' business-line forecast is '+esc(fmt(g.revenue,ccy))+' revenue'+(finite(g.eps)?' and '+esc(fmt(g.eps,ccy,true))+' EPS':'')+', from '+esc(String(g.lines))+' reported lines with a combined year-over-year change of '+esc(pct(g.growth))+', weighted by their latest share (quarter ended '+esc(g.periodEnd)+'). '+esc(String(g.sample))+' resolved quarters so far.</p>'+(g.newLines?.length?'<p>New line'+(g.newLines.length>1?'s':'')+' since the prior-year quarter: '+esc(g.newLines.join(', '))+' ('+esc(pct(g.newShare))+' of revenue), added at '+esc(fmt(g.newRevenue,ccy))+'.</p>':'')+'<p class="ef-subtle">'+esc(g.rule||'')+' '+esc(g.status||'')+(g.status?'.':'')+'</p>';
  }
  function sourcesView(c){return '<p>Source facts preserve fiscal periods, currency, accounting basis, source documents and ingestion time. Unknown values are withheld.</p>'+table(['Metric','Period end','Reported value','Source basis','Filed / ingested','Evidence'],c.sources.map(s=>[esc(s.metric),esc(s.periodEnd),esc(finite(s.value)?new Intl.NumberFormat('en-US',{maximumFractionDigits:3}).format(s.value)+' '+s.unit:'Unavailable'),esc(s.basis+' · '+s.quality),esc((s.filed||'Unknown')+' / '+stamp(s.firstSeenAt)),url(s.url)?'<a href="'+url(s.url)+'" target="_blank" rel="noopener noreferrer">SEC source</a>':'Unavailable']))+'<details class="ef-method"><summary>Methodology and limits</summary>'+state.data.methodology.map(m=>'<p>'+esc(m)+'</p>').join('')+'</details>';}
  function nav(companies,c){
    const button=x=>'<button type="button" data-ef-company="'+esc(x.symbol)+'" aria-pressed="'+(x.symbol===c.symbol)+'"'+(x.former?' class="ef-former"':'')+'><span><small>'+(x.former?'—':esc(String(x.rank).padStart(2,'0')))+'</small><span class="ef-co-id"><b>'+esc(x.symbol)+'</b>'+(x.name&&x.name!==x.symbol?'<i class="ef-co-name" title="'+esc(x.name)+'">'+esc(x.name)+'</i>':'')+'</span>'+(x.joinedAt&&!x.former&&x.joinedAt===state.data?.cohort?.selectedAt?'<em class="ef-badge">New</em>':'')+'</span><span'+(x.rankedMarketCap!=null&&x.rankedMarketCap!==x.marketCap?' title="Market cap now. The list was ranked on '+esc(fmt(x.rankedMarketCap))+' at the quarterly re-rank."':'')+'>'+esc(fmt(x.marketCap))+'</span></button>';
    const current=companies.filter(x=>!x.former),former=companies.filter(x=>x.former);
    return current.map(button).join('')+(former.length?'<p class="ef-divider" role="separator">Left the list · frozen record</p>'+former.map(button).join(''):'');
  }
  function render(){
    const el=root();if(!el)return;
    if(!options.owner()){reset();return;}
    if(state.pending&&!state.data){el.innerHTML='<p>Loading the private forecast snapshot…</p>';return;}
    if(!state.data){el.innerHTML=notice(state.error||'No forecast snapshot has been published yet.')+'<button type="button" data-ef-retry>Retry snapshot</button>';bind();return;}
    const j=state.data;if(j.enabled===false){el.innerHTML=notice('Earnings Forecast collection is disabled by the operator. No new predictions are being published.');return;}
    const c=j.companies.find(c=>c.symbol===state.symbol)||j.companies[0];
    if(!c){el.innerHTML=notice('Market-cap coverage is not ready. The company list has not been invented.')+'<button type="button" data-ef-retry>Retry snapshot</button>';bind();return;}
    state.symbol=c.symbol;const current=j.companies.filter(x=>!x.former),f=c.forecast,age=(Date.now()-Date.parse(j.builtAtIso))/86400000;
    el.innerHTML='<div class="ef-topline"><span>Snapshot '+esc(stamp(j.builtAtIso))+' · market caps as of '+esc(stamp(j.marketCapsAsOf||j.cohort?.rankingAsOf))+(j.marketCapsAsOf&&j.cohort?.selectedAt?' · list ranked '+esc(String(j.cohort.selectedAt).slice(0,10))+', re-ranked each quarter':'')+'</span><button type="button" data-ef-retry>Refresh snapshot</button></div>'+
      (age>4?notice('This published snapshot is more than four days old. Forecast cutoffs remain unchanged; newer inputs may be missing.'):'')+
      (j.cohort?.missing?.length?notice('Ranking excludes '+j.cohort.missing.length+' companies with unavailable market caps. The list may change once they are ranked.'):'')+
      '<div class="ef-layout"><nav class="ef-companies" aria-label="Companies">'+nav(j.companies,c)+'</nav><div class="ef-detail"><div class="ef-company-head"><div><p class="ef-kicker">'+(c.former?'Left the list on '+esc(c.former.leftAt.slice(0,10))+' · was rank '+esc(c.rank):'Rank '+esc(c.rank)+' of '+current.length+(c.joinedAt?' · joined '+esc(c.joinedAt.slice(0,10)):''))+'</p><h3>'+esc(c.name)+'</h3><p>'+esc(state.view==='valuation'?'Next four fiscal quarters · approximately twelve months':state.view==='company'?'Rolling three-year reported company history':state.view==='industry'?'Industry observations and company research connections':f.target?.label||'Target period unavailable')+'</p></div><span class="ef-status">'+esc(f.status==='ready'?'Unproven forecast':f.status)+'</span></div>'+
      '<div class="ef-tabs" aria-label="Company research views">'+[['forecast','Forecast'],['assumptions','Assumptions'],['business','Business & factors'],['record','Track record'],['history','History test'],['kalshi','Kalshi contracts'],['sources','Sources'],['company','Company record'],['valuation','Full year & value'],['industry','Industry evidence']].map(([v,l])=>'<button type="button" data-ef-view="'+v+'" aria-pressed="'+(state.view===v)+'">'+l+'</button>').join('')+'</div>'+
      (f.status==='stale'?notice('Financial coverage is stale. Treat the values below as historical assumptions until sources recover.'):'')+
      (c.collectionError?notice('Source refresh incomplete: '+c.collectionError+'. The last accepted observations remain intact.'):'')+
      (f.warnings||[]).map(notice).join('')+
      (research&&['valuation','company','industry'].includes(state.view)?research.render(c,j,state.view):state.view==='forecast'?forecastView(c):state.view==='assumptions'?assumptionsView(c):state.view==='business'?businessView(c):state.view==='record'?recordView(c):state.view==='history'?historyView(c):state.view==='kalshi'?kalshiView(c):sourcesView(c))+
      '<footer class="ef-foot"><span>Frozen cutoff '+esc(stamp(f.cutoffAt))+' · '+esc(f.modelVersion||'No supported model')+'</span><button type="button" data-ef-export>Export forecast JSON</button></footer></div></div>';
    bind();
  }
  function bind(){const el=root();if(!el||state.bound)return;state.bound=true;
    el.addEventListener('click',e=>{const button=e.target.closest('button');if(!button||!el.contains(button))return;
      if(!options.owner()){reset();return;}
      if(research?.onClick(button,company())){render();return;}
      if(button.hasAttribute('data-ef-retry'))load(true);
      else if(button.hasAttribute('data-ef-company')){state.symbol=button.dataset.efCompany;state.scenarioMessage=null;save();render();}
      else if(button.hasAttribute('data-ef-view')){state.view=button.dataset.efView;save();render();}
      else if(button.hasAttribute('data-ef-reset')){delete state.drafts[state.symbol];state.scenarioMessage=null;render();}
      else if(button.hasAttribute('data-ef-normalize')){const d=draft(company()),rows=d.splits[d.axis],sum=rows.reduce((n,r)=>n+r.weight,0);if(rows.every(r=>finite(r.weight)&&r.weight>=0)&&sum>0){rows.forEach(r=>r.weight=r.weight/sum*100);state.scenarioMessage=null;}else state.scenarioMessage='Enter nonnegative starting shares with a positive total before normalizing.';render();}
      else if(button.hasAttribute('data-ef-add')){const d=draft(company()),rows=d.splits.custom;let id=0;while(rows.some(r=>r.id===String(id)))id++;if(rows.length<40)rows.push({id:String(id),name:'New revenue line',weight:0,demand:0,price:0,margin:null});render();}
      else if(button.hasAttribute('data-ef-remove')){const rows=draft(company()).splits.custom;if(rows.length>1)rows.splice(Number(button.dataset.efRemove),1);render();}
      else if(button.hasAttribute('data-ef-scenario-export')){const c=company();try{const d=draft(c);if(!d.name.trim())throw Error('Name the scenario before exporting.');download(scenarios.pack(c,d),c.symbol+'-earnings-scenario.json');state.scenarioMessage='Scenario exported. The frozen forecast is unchanged.';}catch(e){state.scenarioMessage=e.message;}updateResults();}
      else if(button.hasAttribute('data-ef-export')){const c=company();if(c)download({exportedAt:new Date().toISOString(),company:c,methodology:state.data.methodology},c.symbol+'-earnings-forecast.json');}
    });
    el.addEventListener('input',e=>{if(!options.owner()){reset();return;}const x=e.target,c=company();if(!c)return;if(research?.onInput(e,c))return;const d=draft(c);state.scenarioMessage=null;
      if(x.hasAttribute('data-ef-name'))d.name=x.value;
      else if(x.hasAttribute('data-ef-field'))d[x.dataset.efField]=x.value.trim()===''?null:x.valueAsNumber;
      else if(x.hasAttribute('data-ef-row-field')){const r=d.splits[d.axis]?.[Number(x.dataset.efRow)];if(!r)return;const k=x.dataset.efRowField;r[k]=k==='name'?x.value:x.value.trim()===''?null:x.valueAsNumber;}
      else return;updateResults();
    });
    el.addEventListener('change',async e=>{if(!options.owner()){reset();return;}const x=e.target,c=company();if(!c)return;
      if(x.hasAttribute('data-ef-axis')){draft(c).axis=x.value;state.scenarioMessage=null;render();}
      else if(x.hasAttribute('data-ef-import')){const file=x.files?.[0];if(!file)return;const key=scenarios.basis(c);try{if(file.size>200000)throw Error('Scenario files must be smaller than 200 KB.');const j=JSON.parse(await file.text());if(!options.owner())return reset();if(company()?.symbol!==c.symbol||scenarios.basis(company())!==key)return;const d=scenarios.unpack(c,j);state.drafts[c.symbol]={basis:key,value:d};state.scenarioMessage='Scenario imported. The original forecast and track record are unchanged.';}catch(e){state.scenarioMessage='Import failed: '+e.message;}render();}
    });
  }
  function updateResults(){const c=company(),target=root()?.querySelector('[data-ef-results]'),summary=root()?.querySelector('[data-ef-summary]');if(c&&target)target.innerHTML=scenarioResults(c,draft(c));if(c&&summary)summary.innerHTML=scenarioSummary(c,draft(c));}
  // The contracts are a second, optional file: the page works without it.
  async function loadOdds(){
    try{
      const r=await host.fetch('/api/auth/me?data=earnings-odds.json',{credentials:'same-origin',cache:'no-store'});if(!r.ok)return null;
      const j=await r.json(),rows=x=>Array.isArray(x)&&x.every(r=>r&&typeof r.kind==='string'&&Array.isArray(r.steps)&&typeof r.url==='string'&&r.url.startsWith('https://kalshi.com/'));
      return options.owner()&&j?.version===1&&j.companies&&typeof j.companies==='object'&&Object.values(j.companies).every(rows)?j:null;
    }catch{return null;}
  }
  async function load(force=false){
    if(!options.owner()){reset();return;}
    if(state.pending)return;if(state.data&&!force){render();return;}
    state.pending=true;state.error=null;render();
    try{const r=await host.fetch('/api/auth/me?data=earnings-forecast.json',{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error(r.status===401?'Owner access is required.':'The forecast snapshot is unavailable.');const j=await r.json();if(!valid(j))throw Error('The forecast snapshot failed validation.');if(options.owner())state.data=j;state.odds=await loadOdds();}
    catch(e){state.error=e.message;state.data=null;state.odds=null;research?.reset();state.drafts={};state.scenarioMessage=null;}finally{state.pending=false;render();}
  }
  function reset(){research?.reset();state.data=null;state.odds=null;state.drafts={};state.scenarioMessage=null;state.error=null;const el=root();if(el)el.textContent='Owner access is required to open Earnings Forecast.';}
  restore();return {load,reset};
}
