// The risk-free rate the page's calculators use. It lives in the inline
// manifest in index.html: { rate, source, asOf, ageDays }. Until 2026-12-22 it
// was baked into app.js, so nearly every data build changed that file and
// every visitor downloaded it again.
const SOURCES=['fresh','cached','fallback'];

// What a build puts in the manifest: a clean copy of the structured rate, or
// null when the caller has none (the page then uses its own marked fallback).
export function shellRiskFreeRate(rate) {
  const n=typeof rate==='number'?rate:Number(rate?.rate??NaN);
  if(!Number.isFinite(n)||n<0||n>=.2)return null;
  return {rate:Number(n.toFixed(5)),source:SOURCES.includes(rate?.source)?rate.source:'cached',asOf:rate?.asOf||null,ageDays:rate?.ageDays!=null?Number(rate.ageDays):null};
}

// The rate a published page carries. Pages rendered before the move still
// have it in app.js, so that is read second.
export function publishedRiskFreeRate({html='',appJs=''}={}) {
  try {
    const r=JSON.parse(html.match(/window\.STONKS_MANIFEST=(\{.*\});<\/script>/)?.[1]).riskFreeRate;
    if(r&&Number.isFinite(r.rate))return r;
  } catch { /* no readable manifest */ }
  try {
    const rate=Number(appJs.match(/\bvar RFR = ([\d.]+);/)?.[1]);
    const meta=JSON.parse(appJs.match(/\bvar RFR_META = (\{[^\n]+\});/)?.[1]);
    if(Number.isFinite(rate))return {rate,...meta};
  } catch { /* unknown generated format is not a rate source */ }
  return null;
}

// Renderer-only rebuilds may have a sparse private-data cache. Preserve a
// newer published rate with its original date, under the usual expiry rule.
export function renderRiskFreeRate({cached=null,published=null,asOf,maxAgeDays,fallback}) {
  const embedded=published&&['fresh','cached'].includes(published.source)?{rate:published.rate,asOf:published.asOf}:null;
  const candidates=[cached,embedded].filter(Boolean).flatMap(r=>{
    const date=r.capturedAt||r.asOf,age=(Date.parse(asOf)-Date.parse(date))/86400000;
    return typeof r.rate==='number'&&Number.isFinite(r.rate)&&r.rate>=0&&r.rate<.2&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(age)&&age>=0&&age<=maxAgeDays
      ?[{rate:r.rate,asOf:r.asOf||date,source:age===0?'fresh':'cached',ageDays:age===0?null:age,date}]:[];
  }).sort((a,b)=>b.date.localeCompare(a.date));
  if(!candidates.length)return {rate:fallback,asOf,source:'fallback',ageDays:null};
  const {date,...selected}=candidates[0];return selected;
}
