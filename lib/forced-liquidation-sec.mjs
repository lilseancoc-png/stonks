// Conservative SEC keyword discovery. Extraction is deliberately narrower than
// discovery: ambiguous loan amounts and ordinary secured bonds stay in review.
import { LIQUIDATION_VERSION, LIQUIDATION_EVIDENCE_VERSION, mergeLiquidationObservations } from './forced-liquidation.mjs';

export const LIQUIDATION_PARSER_VERSION = LIQUIDATION_EVIDENCE_VERSION;
export const LIQUIDATION_FORMS = ['4','4/A','SC 13D','SC 13D/A','SC 13G','SC 13G/A','SCHEDULE 13D','SCHEDULE 13D/A','SCHEDULE 13G','SCHEDULE 13G/A','DEF 14A','DEFA14A','10-K','10-K/A','20-F','20-F/A','40-F','40-F/A','424B1','424B2','424B3','424B4','424B5','424B7','424B8','144','144/A','8-K','8-K/A'];
// A reported forced sale, as opposed to a standing pledge. Matched one sentence
// at a time; conditional or negated wording (risk factors, "no margin call")
// never counts. Order sets the label when several patterns match.
const LIQUIDATION_EVENT_PATTERNS = [
  ['margin-call', /\bmargin calls?\b|\bmargin(?:ed)? out\b/i],
  ['pledgee-sale', /\b(?:sold|sales?|disposed of|disposition) (?:of [^.;]{0,80})?by (?:the |a |its |their )?(?:pledgee|secured party|lender)s?\b|\bpledgee(?:'s)? (?:sale|sold|disposition)\b/i],
  ['foreclosure', /\bforeclos(?:ed|ure|ing)\b[^.;]{0,120}\b(?:shares|stock|collateral|pledge)\b|\b(?:shares|stock|collateral|pledge)\b[^.;]{0,120}\bforeclos(?:ed|ure|ing)\b/i],
  ['forced-sale', /\bforced (?:sale|sales|liquidation|selling)\b|\b(?:lender|bank|broker|pledgee|secured party)s?\b[^.;]{0,60}\b(?:sold|liquidated|seized|enforced|exercised (?:its |their )?(?:rights|remedies))\b[^.;]{0,100}\b(?:shares|stock|collateral)\b|\benforce(?:d|ment of)\b[^.;]{0,40}\b(?:pledge|security interest|share charge)\b/i],
];
// Forced-sale reports come from these forms. Annual reports, proxies and
// prospectuses describe margin calls and remedies as business or contract terms.
const EVENT_FORMS = /^(?:4|4\/A|8-K|8-K\/A|SC 13[DG]\/A|SCHEDULE 13[DG]\/A)$/;
// A title's period is not a sentence end; the share patterns stop at periods.
const TITLE_PERIOD = /\b(Mr|Ms|Mrs|Dr|Jr|Sr|Inc|Co|Corp|Ltd|St)\./g;
const NEW_PLEDGE = /\b(?:has|have|had)\s+pledged\b|\bpledged\s+(?:an? (?:additional|aggregate|total) (?:of )?|a total of |approximately |over |about )?\d/i;
const EVENT_CONDITIONAL = /\b(?:may|might|could|would|should|if|unless|whether|in the event|potential(?:ly)?|possible|possibly|risk|risks|cannot assure|no assurance|hypothetical|for example)\b/i;
const EVENT_NEGATED = /\b(?:no|not|never|without|none)\b[^.;]{0,40}\b(?:margin calls?|foreclos\w*|forced sales?|sold by (?:the )?pledgee)\b/i;
export function liquidationEventFacts(excerpt) {
  for (const sentence of String(excerpt||'').split(/(?<=[.;])(?<!\b(?:Mr|Ms|Mrs|Dr|Inc|Co|Corp|Ltd|No|Jr|Sr|St|U\.S)\.)\s+|\n+/)) {
    if (sentence.length<12 || EVENT_CONDITIONAL.test(sentence) || EVENT_NEGATED.test(sentence)) continue;
    const match=LIQUIDATION_EVENT_PATTERNS.find(([,re])=>re.test(sentence));
    if (!match) continue;
    if (!/shares?|stock|collateral|pledge|margin|securities/i.test(sentence)) continue;
    const sold=sentence.match(new RegExp('(?:sold|disposed of|liquidated|foreclosed on|seized|transferred)\\s+(?:an aggregate of |a total of |approximately |about |over )?'+numberToken+'\\s+(?:of (?:our|the|its) )?(?:ordinary |common )?shares\\b','i'))
      || sentence.match(new RegExp(numberToken+'\\s+(?:of (?:our|the|its) )?(?:ordinary |common )?shares\\b[^.;]{0,80}\\b(?:were|was|have been|had been)\\s+(?:sold|disposed of|liquidated|foreclosed|seized|transferred)\\b','i'));
    return { eventType:match[0], sharesSold:sold?amount(sold[1],sold[2]):null, sentence:sentence.trim().slice(0,600) };
  }
  return null;
}
function xmlNumber(raw, tag) { const v=xmlText(raw, tag); const n=v==null?NaN:Number(String(v).replace(/[$,\s]/g,'')); return Number.isFinite(n)&&n>0?n:null; }
// Form 144 is a notice of a proposed sale. It only becomes a forced-sale
// event when the notice itself names a pledge, a pledgee, a margin call or a
// foreclosure; an ordinary insider sale notice yields nothing.
function form144Event(raw, text, filing, issuer, owner) {
  // "pledged" alone also appears in release and lock-up wording; a sale for a
  // lender's account names the pledgee, a margin call, foreclosure or a
  // secured party.
  if (!/pledgee|margin call|foreclos|secured party/i.test(text)) return null;
  const facts=liquidationEventFacts(text);
  const unitsSold=xmlNumber(raw,'noOfUnitsSold'), value=xmlNumber(raw,'aggregateMarketValue');
  const saleDate=xmlText(raw,'approxSaleDate'), m=saleDate&&saleDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const asOfDate=m?`${m[3]}-${m[1]}-${m[2]}`:/^\d{4}-\d{2}-\d{2}$/.test(saleDate||'')?saleDate:null;
  const seller=xmlText(raw,'nameOfPersonForWhoseAccountTheSecuritiesAreToBeSold')||owner||null;
  const sentence=facts?.sentence||text.match(/[^.\n]{0,240}(?:pledg|margin call|foreclos|secured party)[^.\n]{0,240}/i)?.[0]?.trim()||'';
  return { eventType:facts?.eventType||'pledgee-sale-notice', sharesSold:unitsSold??facts?.sharesSold??null, saleValueUsd:value, asOfDate:asOfDate&&Date.parse(asOfDate)<=Date.parse(filing.filingDate)+10*DAY?asOfDate:null, seller, sentence };
}
const DAY = 86400000;
const DOCUMENT_MAX_FAILURES = 3;
const numberToken = '(\\d[\\d,]*(?:\\.\\d+)?)\\s*(million|billion|thousand)?';
function amount(n, unit) { return Number(n.replace(/,/g,'')) * ({thousand:1e3,million:1e6,billion:1e9}[String(unit).toLowerCase()] || 1); }
function unique(values) { return [...new Set(values.filter(v=>Number.isFinite(v) && v>0))]; }
function xmlText(s, tag) { return String(s).match(new RegExp('<(?:\\w+:)?'+tag+'\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?'+tag+'>','i'))?.[1]?.replace(/<[^>]*>/g,' ').trim() || null; }
export function secFilingText(raw) {
  return String(raw).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
    .replace(/<ix:header\b[^>]*>[\s\S]*?<\/ix:header>/gi,' ')
    .replace(/<ix:hidden\b[^>]*>[\s\S]*?<\/ix:hidden>/gi,' ')
    .replace(/<\/(?:p|div|tr|li|footnote|remarks)>/gi,'\n').replace(/<(?:br|hr)\b[^>]*\/?\s*>/gi,'\n')
    .replace(/<[^>]+>/g,' ').replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n)=>{const v=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return v<=0x10ffff?String.fromCodePoint(v):' ';})
    .replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&apos;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
    .replace(/[\u00a0\u200b\u200c\ufeff]/g,' ').replace(/[\t\r ]+/g,' ').replace(/ *\n */g,'\n').trim();
}
function companyNameKey(s) { return String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'').replace(/(?:incorporated|inc|corporation|corp|limited|ltd)$/,''); }
// SEC lists several tickers under one CIK (share classes, preferred series,
// foreign listings). One company is one issuer; prefer its tracked ticker.
function oneIssuer(matched, tracked) {
  if (matched.length === 1) return matched[0];
  if (!matched.length || new Set(matched.map(e=>Number(e.cik_str))).size !== 1) return null;
  return matched.find(e=>tracked?.has(e.ticker)) || null;
}
export function resolveCollateralIssuer(raw, filing, directory, tracked = null) {
  const entries = Object.values(directory || {});
  const cik = xmlText(raw, 'issuerCik');
  const symbol = xmlText(raw,'issuerTradingSymbol');
  if (cik || symbol) {
    const matched=entries.filter(e=>cik ? Number(e.cik_str)===Number(cik) : e.ticker===symbol?.toUpperCase());
    const issuer=matched.find(e=>e.ticker===symbol?.toUpperCase()) || oneIssuer(matched, tracked);
    return issuer ? {symbol:issuer.ticker,company:issuer.title,issuerVerified:true} : {symbol:symbol?.toUpperCase()||null,company:xmlText(raw,'issuerName'),issuerVerified:false};
  }
  const text = secFilingText(raw);
  const cover = text.slice(0,22000);
  // 13D/G filer CIKs can identify the borrower rather than the stock. Resolve
  // the cover's Name of Issuer, not an arbitrary CIK returned by SEC search.
  if (/13[DG]/i.test(filing.form)) {
    const marker = cover.search(/name of issuer/i);
    if(marker>=0) {
      const window = companyNameKey(cover.slice(Math.max(0,marker-240),marker+240));
      const found = oneIssuer(entries.filter(e=>{const k=companyNameKey(e.title);return k.length>=5 && window.includes(k);}), tracked);
      if(found) return {symbol:found.ticker,company:found.title,issuerVerified:true};
    }
    return {symbol:null,company:null,issuerVerified:false};
  }
  const issuer = oneIssuer(entries.filter(e=>Number(e.cik_str)===Number(filing.cik)), tracked);
  return {symbol:issuer?.ticker || null,company:issuer?.title || filing.company || null,issuerVerified:!!issuer};
}
function extractShares(text) {
  // Never attach a prior holding to a later count's pledge or margin clause.
  // A new quantity or "shares" ends the relationship for this candidate.
  const shareClause = '(?:(?!\\bshares\\b|\\d)[^.;])';
  const patterns = [
    new RegExp('\\bsecured (?:initially )?by (?:a |the )?pledge of '+numberToken+'\\s+(?:of (?:our|the|its) )?(?:ordinary |common )?shares\\b','gi'),
    new RegExp(numberToken+'\\s+(?:of (?:our|the|its) )?(?:ordinary |common )?(?:shares(?: of (?:our |the )?(?:Class [A-Z] )?(?:common|ordinary) stock)?)'+shareClause+'{0,100}?\\b(?:are |were |have been |had been |is |was )?pledged\\b','gi'),
    new RegExp('\\bpledged\\s+(?:an? (?:additional|aggregate|total) (?:of )?|a total of |approximately |over |about )?'+numberToken+'\\s+(?:of (?:our|the|its) )?(?:ordinary |common )?shares\\b','gi'),
    new RegExp('\\b'+numberToken+'\\s+shares'+shareClause+'{0,80}?(?:held|maintained) in (?:a |an? )?margin account','gi'),
  ];
  return unique(patterns.flatMap(re=>[...text.matchAll(re)].map(m=>amount(m[1],m[2]))));
}
function extractPrincipal(text) {
  const patterns = [
    new RegExp('(?:outstanding principal(?: (?:amount|balance))?(?: (?:of|was|is))?|principal (?:amount|balance) outstanding(?: (?:of|was|is))?|borrowings? outstanding(?: (?:of|was|is))?|outstanding borrowings?(?: (?:of|was|is))?)\\s*[:=]?\\s*(?:US\\s*)?\\$\\s*'+numberToken,'gi'),
    new RegExp('\\$\\s*'+numberToken+'(?:\\s+(?:in|of))?\\s+(?:outstanding principal|outstanding (?:under|on) (?:the |a )?(?:margin |stock.secured )?loan)','gi'),
  ];
  return unique(patterns.flatMap(re=>[...text.matchAll(re)].map(m=>amount(m[1],m[2]))));
}
function extractMaintenance(text) {
  // A generic maximum can be an origination limit. Only explicitly named
  // maintenance terms can establish an ongoing liquidation threshold.
  const clauses = text.split(/[.;]\s+/).filter(clause=>!/\b(?:initial(?:ly)?|origination|inception)\b/i.test(clause));
  const ltvs = clauses.flatMap(clause=>[...clause.matchAll(/maintenance\s+(?:loan[- ]to[- ]value(?:\s+ratio)?|LTV)(?:[^\d.;]{0,45})(\d+(?:\.\d+)?)\s*%/gi)].map(m=>Number(m[1])/100));
  // Equity maintenance margin is equity / collateral, the complement of LTV.
  const margins = clauses.flatMap(clause=>[...clause.matchAll(/maintenance (?:equity )?margin(?: requirement)?[^\d.;]{0,35}(\d+(?:\.\d+)?)\s*%/gi)].map(m=>1-Number(m[1])/100));
  return unique([...ltvs,...margins]).filter(n=>n<1);
}
function explicitAsOf(text) {
  // "Agreement dated as of <date>" dates the contract, not the facts reported.
  const m = text.match(/(?<!\bdated\s)(?<!\beffective\s)\bas of\s+([A-Z][a-z]+ \d{1,2},? \d{4}|\d{4}-\d{2}-\d{2})\b/i);
  if(!m) return null;
  const raw=m[1],parts=raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const named=raw.match(/^([A-Za-z]+) (\d{1,2}),? (\d{4})$/);
  const month=parts?Number(parts[2])-1:['january','february','march','april','may','june','july','august','september','october','november','december'].indexOf(named?.[1].toLowerCase());
  const year=Number(parts?.[1]||named?.[3]),day=Number(parts?.[3]||named?.[2]);
  if(month<0||month>11)return null;
  const date=new Date(Date.UTC(year,month,day));
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month&&date.getUTCDate()===day?date.toISOString().slice(0,10):null;
}
function pledgeReleaseStatus(text){
  let status='disclosed';
  const clauses=text.split(/[.;]\s+/);
  for(const clause of clauses){
    if(!/releas(?:e|ed)|terminated|discharged|no longer/i.test(clause))continue;
    if(!/pledge|(?:shares?|stock)[^.;]{0,100}collateral|collateral[^.;]{0,100}(?:shares?|stock)/i.test(clause))continue;
    if(/\b(?:not|never|may|might|could|would|will|shall|can|if)\b/i.test(clause))continue;
    const partial=/partial|a portion|part of|some of|certain of/i.test(clause)||(!/\ball\b/i.test(clause)&&/\b[\d,]+\s+shares?\s+(?:were|was|have been|has been)?\s*released/i.test(clause));
    if(partial)return 'partial-release';
    if(/\b(?:released|terminated|discharged|no longer pledged)\b/i.test(clause))status='released';
  }
  // A release of a prior pledge next to a new pledge leaves a pledge in place.
  const releaseWords=/releas(?:e|ed)|terminated|discharged|no longer/i, priorPledge=/\b(?:prior|previous|earlier|another|other|separate)\b[^.;]{0,40}pledge/i;
  if(status==='released'&&clauses.some(clause=>NEW_PLEDGE.test(clause)&&(!releaseWords.test(clause)||priorPledge.test(clause))))return 'partial-release';
  return status;
}
function eventObservation(issuer, filing, fragmentId, facts, borrower) {
  return { ...issuer, accessionNumber:filing.accessionNumber, fragmentId,
    filingDate:filing.filingDate, asOfDate:facts.asOfDate||null, form:filing.form, url:filing.url,
    kind:'liquidation-event', eventType:facts.eventType, status:'reported', borrower:facts.seller||borrower||null, facilityKey:null,
    securityClass:'Common stock', principalBorrowed:null, principalBasis:'undisclosed', disclosedShares:null, disclosedShareBasis:'undisclosed',
    sharesPledged:null, shareBasis:'undisclosed', maintenanceLtv:null, collateralBasis:'unspecified',
    sharesSold:facts.sharesSold??null, saleValueUsd:facts.saleValueUsd??null,
    currency:'unresolved', currencyBasis:'needs-review', issuerVerified:!!issuer.issuerVerified, splitUnresolved:false,
    extractionStatus:'event-sentence', excerpt:facts.sentence, parserVersion:LIQUIDATION_PARSER_VERSION,
    fieldEvidence:{ shares:[], principal:[], maintenanceLtv:[] } };
}
export function extractLiquidationFiling(raw, filing, issuer = {}) {
  const text = secFilingText(raw), observations = [];
  const cover=text.slice(0,22000);
  const adsListed=/American depositary (?:shares|receipts)|\bADSs?\b/i.test(cover);
  const oneSharePerAds=/(?:each|one)\s+(?:ADS|American depositary share)?\s*represent(?:s|ing)\s+(?:the right to\s+)?(?:one|1)\s+ordinary share\b/i.test(cover);
  const documentUsd=/(?:all dollar amounts|dollar amounts|amounts (?:are|shown|presented|expressed))[^\n]{0,100}(?:U\.?S\.? dollars|United States dollars|\bUSD\b)/i.test(text);
  const reporters=[...String(raw).matchAll(/<(?:\w+:)?reportingPersonName\b[^>]*>([\s\S]*?)<\/(?:\w+:)?reportingPersonName>/gi)].map(m=>secFilingText(m[1]));
  const form4Owners=[...String(raw).matchAll(/<(?:\w+:)?rptOwnerName\b[^>]*>([\s\S]*?)<\/(?:\w+:)?rptOwnerName>/gi)].map(m=>secFilingText(m[1]));
  const owner = form4Owners.length===1?form4Owners[0]:reporters.length===1?reporters[0]:null;
  if(/^144/.test(filing.form)){
    const facts=form144Event(raw,text,filing,issuer,owner);
    return facts?[eventObservation(issuer,filing,0,facts,owner)]:[];
  }
  const footnotes = [...String(raw).matchAll(/<(?:\w+:)?footnote\b[^>]*>([\s\S]*?)<\/(?:\w+:)?footnote>/gi)].map(m=>secFilingText(m[1]));
  // Inline XBRL footnotes cover accounting facts, not the whole annual report.
  const ownershipXml=/<(?:\w+:)?(?:ownershipDocument|edgarSubmission)\b/i.test(raw);
  const blocks = ownershipXml && footnotes.length ? footnotes : text.split(/\n+/);
  const proxyOwners=new Map();
  const ownershipStart=blocks.findIndex(line=>/following table[^.]{0,500}beneficial/i.test(line));
  const ownershipDate=ownershipStart>=0?explicitAsOf(blocks[ownershipStart]):null;
  const ownerTable=ownershipStart>=0?blocks.slice(ownershipStart,ownershipStart+200):[];
  if(/^DEF/.test(filing.form))for(const line of ownerTable){
    if(/^\(\d{1,3}\)$/.test(line.trim()))break;
    const m=line.trim().match(/^([A-Z][A-Za-z .'-]{2,70}?)\s+\((\d{1,3})\)\s*$/);
    if(!m || m[1].split(' ').length>6)continue;
    const names=proxyOwners.get(m[2])||new Set();names.add(m[1]);proxyOwners.set(m[2],names);
  }
  // A filing's exhibits share its accession number; their records need their own ids.
  let fragment = filing.exhibitOf ? 1000 * (Number(filing.exhibitOf.index) || 1) : 0;
  for (let blockIndex=0;blockIndex<blocks.length;blockIndex++) {
    const original=blocks[blockIndex];
    const marker=blocks.slice(Math.max(0,blockIndex-3),blockIndex).map(s=>s.trim()).reverse().find(s=>/^\(\d{1,3}\)$/.test(s));
    const ownerCandidates=marker?proxyOwners.get(marker.replace(/[()]/g,'')):null;
    const proxyOwner=blockIndex>=ownershipStart&&blockIndex<ownershipStart+200&&ownerCandidates?.size===1?[...ownerCandidates][0]:null;
    // Very long prose blocks are split into sentence neighborhoods, preserving
    // the local relationship between a share amount and its loan.
    const chunks = original.length > 2400 ? original.match(/[^.!?]+[.!?]?(?:\s|$)/g) || [original] : [original];
    for (const chunk of chunks) {
      // Loan agreements are contracts, not reports of what happened.
      if(!filing.exhibitOf&&EVENT_FORMS.test(filing.form)&&/margin call|pledgee|foreclos|forced (?:sale|liquidation|selling)|secured party|enforce/i.test(chunk)){
        const facts=liquidationEventFacts(chunk.trim().slice(0,2400));
        if(facts){observations.push(eventObservation(issuer,filing,fragment++,facts,owner||proxyOwner));continue;}
      }
      if (!/pledge|pledging|margin account|collateral|secured notes|secured bonds/i.test(chunk)) continue;
      const excerpt = chunk.trim().slice(0,2400);
      const scan = excerpt.replace(TITLE_PERIOD,"$1");
      const releaseStatus=pledgeReleaseStatus(scan),released=releaseStatus==='released',partialRelease=releaseStatus==='partial-release';
      if(/for example|hypothetical|illustrat(?:ion|ive)|assuming that|if (?:the |a )?(?:holder|shareholder|borrower) (?:were to |has )?pledge/i.test(scan)) continue;
      if(!released&&/\bno\b[^.;]{0,600}\bshall be pledged|\b(?:shall not|may not|prohibit(?:s|ed|ing)?|not permitted|prohibition)\b[^.;]{0,500}(?:pledge|pledging|margin account)/i.test(scan)) continue;
      if (!excerpt || !released&&/(?:may|could|permitted to|right to|policy (?:prohibits|restricts))\s+(?:be )?pledge|(?:no|none|not|never|prohibit(?:s|ed)?)\b[^.;]{0,100}\b(?:pledged|pledging|margin account)/i.test(scan)) continue;
      if(/\b(?:not|never)\s+secured\b[^.;]{0,120}\bpledge of|\b(?:may|could|would|will|shall)\s+be secured\b[^.;]{0,120}\bpledge of/i.test(scan))continue;
      const statedShares=extractShares(scan);
      if(!statedShares.length && /\b(?:0|zero)\s+(?:(?:ordinary|common)\s+)?shares\s+(?:are |were |have been |had been )?pledged\b/i.test(scan))continue;
      const initialPledge=/\binitially secured|\bsecured initially|\binitial pledge\b/i.test(scan);
      const currentPledge=/\b(?:has|have|had)\s+pledged\b[^.;]{0,120}(?:shares|stock)|(?:shares|stock)[^.;]{0,80}\b(?:are|were|have been|had been|is|was)\s+pledged\b|(?:shares|stock)[^.;]{0,80}(?:held|maintained) in (?:a |an )?margin account/i.test(scan);
      const equity=statedShares.length>0||(currentPledge&&!/\bpolicy|compliance|each of our directors\b/i.test(scan))||((released||partialRelease)&&/shares?|stock/i.test(scan));
      const debtFunding=/(?:issued|issuance|offering|borrowed|outstanding principal|principal amount of)/i.test(scan)&&/(?:notes|bonds|loan|credit facility)/i.test(scan)&&/(?:fund|finance|working capital|general corporate|operating|repay|refinanc)/i.test(scan);
      if(!equity&&!debtFunding)continue;
      const kind = equity ? 'equity-pledge' : 'debt-context';
      // Corporate debt secured by subsidiary equity is not necessarily a
      // shareholder's margin loan against this listed stock.
      const namedCollateral=scan.match(/\b(?:shares|stock) of ([A-Z][A-Za-z0-9 &.'-]{2,80}?)(?=\s+(?:are|were|held|pledged|as collateral|to secure)|[;,]|$)/)?.[1];
      const namedMismatch=namedCollateral&&!/^(?:the issuer|our company|common stock|ordinary stock|Class [A-Z])/i.test(namedCollateral)&&!companyNameKey(namedCollateral).includes(companyNameKey(issuer.company))&&!companyNameKey(issuer.company).includes(companyNameKey(namedCollateral));
      const thirdParty = !!namedMismatch || /(?:shares|stock) of (?:our |the |its )?(?:subsidiar|affiliate)|(?:subsidiar|affiliate)[^.;]{0,45}(?:stock|shares)/i.test(scan);
      const shareValues = equity && !thirdParty ? statedShares : [];
      const loanValues = equity ? extractPrincipal(scan) : [];
      const maintenanceValues = equity ? extractMaintenance(scan) : [];
      const borrowerMatches=[...scan.matchAll(/(?:borrower|pledgor|reporting person)\s*[:=]\s*([^;\n.]{2,100})/gi)];
      const borrowers=[...new Set(borrowerMatches.map(m=>m[1].trim().toLowerCase()))];
      const borrowerMatch = borrowers.length===1?borrowerMatches[0]:null;
      const namedPledgor=scan.match(/^([A-Z][A-Za-z .,'-]{3,90}?)\s+(?:has|had|have)\s+pledged\b/);
      const borrower = borrowers.length>1?null:borrowerMatch?.[1]?.trim() || owner || proxyOwner || namedPledgor?.[1] || null;
      const facilityMatches=[...scan.matchAll(/(?:facility|loan agreement)\s*(?:id|identifier|name)\s*[:=]\s*([^;\n.]{2,100})/gi)];
      const facilities=[...new Set(facilityMatches.map(m=>m[1].trim().toLowerCase()))];
      const facilityMatch=facilities.length===1?facilityMatches[0]:null;
      const agreement=scan.match(/(?:margin loan|credit|loan|pledge) agreement[^.;]{0,60}?dated(?: as of)?\s+([A-Z][a-z]+ \d{1,2},? \d{4})/i);
      const lender=scan.match(/(?:with|from)\s+([A-Z][A-Za-z &.'-]{2,65}?(?:Bank|N\.A\.|Securities|Capital|Lending|Credit))\b/);
      const naturalFacility=agreement && lender ? `${lender[1]}|${agreement[1]}` : null;
      const facilityKey = borrower && facilities.length<=1 && (facilityMatch || naturalFacility) ? `${borrower.toLowerCase()}|${(facilityMatch?.[1] || naturalFacility).trim().toLowerCase()}` : null;
      const sole = /(?:secured (?:solely|exclusively) by|sole collateral[^.;]{0,40}(?:is|are|consists)|collateral consists (?:solely|only) of)[^.;]{0,180}(?:shares|common stock|ordinary stock)/i.test(scan);
      const mixed = /(?:other|additional) (?:assets|securities|collateral)|(?:shares|stock)[^.;]{0,80}(?:and cash|and other|together with)/i.test(scan);
      const notUsd = /(?:C|A|HK|NZ|SG|NT|MX)\$|\b(?:CAD|AUD|HKD|RMB|EUR|GBP|JPY|CHF|SGD|NZD|CNY|CNH|INR|KRW|TWD|NTD|MXN|BRL|euros?|yen|pounds sterling)\b/i.test(scan);
      const usd=!notUsd&&(documentUsd||/US\s*\$|\bUSD\b|U\.?S\.? dollars|United States dollars/i.test(scan));
      const capacity = /(?:credit (?:line|facility)|loan (?:facility|commitment)|borrowing capacity|up to)\b[^.;]{0,70}\$/i.test(scan);
      const incremental=/pledged\s+(?:an?\s+)?additional|additional\s+[\d,.]+\s*(?:million\s+)?shares[^.;]{0,70}pledged/i.test(scan);
      const maximumShares=/(?:up to|may pledge|can pledge|a maximum of|not to exceed|as many as)[^.;]{0,60}(?:shares|stock)/i.test(scan);
      const percentageHolding=/\d+(?:\.\d+)?\s*%\s+of\s+(?:the\s+)?[\d,.]+\s*(?:million|billion|thousand)?\s+shares/i.test(scan);
      const preferredStock=/\bpreferred (?:stock|shares)\b/i.test(scan);
      const adsUnresolved=adsListed && /ordinary shares/i.test(scan) && !oneSharePerAds;
      const asOfDate = explicitAsOf(scan) || (proxyOwner?ownershipDate:null);
      const unresolved = shareValues.length>1 || loanValues.length>1 || maintenanceValues.length>1 || borrowers.length>1 || facilities.length>1;
      const r = { ...issuer, accessionNumber:filing.accessionNumber, fragmentId:fragment++,
        filingDate:filing.filingDate, asOfDate, form:filing.form, url:filing.url,
        kind, status:releaseStatus, borrower, facilityKey,
        securityClass:preferredStock?'Preferred stock':(()=>{const m=/\bclass\s+([a-z])\b(?=\s+(?:common|ordinary|shares|stock))/i.exec(scan);return m?'CLASS '+m[1].toUpperCase():null;})() || (/ordinary shares/i.test(scan)?'Ordinary shares':'Common stock'),
        principalBorrowed:loanValues.length===1 && !unresolved ? loanValues[0] : null,
        principalBasis:loanValues.length===1 && !unresolved ? 'outstanding' : capacity ? 'capacity' : 'undisclosed',
        // A known quantity remains useful even when unrelated loan terms are
        // ambiguous. It does not supply a model-ready current collateral total.
        disclosedShares:shareValues.length===1 && !partialRelease ? shareValues[0] : null,
        disclosedShareBasis:partialRelease?'unresolved-after-release':percentageHolding?'percentage-only':incremental?'incremental-only':maximumShares?'capacity-only':initialPledge?'initial-only':shareValues.length===1?'stated-current':shareValues.length>1?'ambiguous':'undisclosed',
        sharesPledged:shareValues.length===1 && !unresolved && !incremental && !maximumShares && !percentageHolding && !partialRelease && !initialPledge && !adsUnresolved ? shareValues[0] : null,
        shareBasis:adsUnresolved?'ads-conversion-unresolved':initialPledge?'initial-only':partialRelease?'unresolved-after-release':percentageHolding?'percentage-only':incremental ? 'incremental-only' : maximumShares ? 'capacity-only' : shareValues.length===1 && !unresolved ? 'stated-current' : 'undisclosed',
        maintenanceLtv:maintenanceValues.length===1 && !unresolved ? maintenanceValues[0] : null,
        collateralBasis:mixed ? 'mixed' : sole ? 'sole-listed-equity' : 'unspecified',
        currency:usd?'USD':'unresolved',currencyBasis:usd?'disclosed-dollar-currency':'needs-review', issuerVerified:!!issuer.issuerVerified && !thirdParty && !preferredStock,
        splitUnresolved:/stock split|reverse split|pre.split|post.split/i.test(scan),
        extractionStatus:unresolved || thirdParty ? 'ambiguous' : 'local-explicit-facts',
        excerpt, parserVersion:LIQUIDATION_PARSER_VERSION,
        fieldEvidence:{ shares:shareValues, principal:loanValues, maintenanceLtv:maintenanceValues },
        ...(filing.exhibitOf?{exhibitOf:filing.exhibitOf}:{}),
      };
      // Footnote date must not be later than the disclosure that contains it.
      if(r.asOfDate && r.asOfDate>r.filingDate) { r.asOfDate=null; r.extractionStatus='ambiguous'; r.principalBorrowed=null; }
      observations.push(r);
    }
  }
  // Ordinary corporate borrowing must not consume the per-document cap
  // before a later disclosure of pledged listed stock is retained.
  const priority=r=>r.kind==='liquidation-event'?-1:r.kind==='equity-pledge'?(r.issuerVerified?0:1):2;
  return observations.sort((a,b)=>priority(a)-priority(b)||a.fragmentId-b.fragmentId).slice(0,30);
}

export function secArchiveUrl(cik, accessionNumber, document) {
  const primary = String(document || '').replace(/^xsl[^/]*\//,'');
  if(!/^\d{1,10}$/.test(String(cik)) || !/^\d{10}-\d{2}-\d{6}$/.test(accessionNumber) || !/^[A-Za-z0-9_.-]+\.(?:htm|html|xml|txt)$/i.test(primary)) return null;
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accessionNumber.replace(/-/g,'')}/${primary}`;
}
export function liquidationRecentFilings(submissions, cik, cutoff) {
  const r=submissions?.filings?.recent; if(!r) return [];
  return (r.form||[]).flatMap((form,i)=>{
    const filingDate=r.filingDate?.[i], accessionNumber=r.accessionNumber?.[i];
    const url=secArchiveUrl(cik,accessionNumber,r.primaryDocument?.[i]);
    return LIQUIDATION_FORMS.includes(form) && filingDate>=cutoff && url ? [{form,filingDate,accessionNumber,url,cik}] : [];
  });
}

// The keyword searches a scan needs, by id. A shareholder's filing can name a
// different stock than its own, so these reach what the issuer lists miss.
// trackedOnly: the hit must name a tracked company before a document is read.
const PLEDGE_QUERY='"pledged as collateral" OR "pledged as security" OR "margin account" OR "pledged to secure"';
// Event searches look for a sale already happening (a margin call, a pledgee
// or lender sale, a foreclosure).
const EVENT_QUERY='"margin call" OR "pledgee" OR "foreclosed" OR "foreclosure" OR "forced sale" OR "secured party"';
export const LIQUIDATION_SEARCHES = Object.freeze([
  { id:'pledge-form4', forms:'4,4/A', q:PLEDGE_QUERY },
  { id:'pledge-13dg', forms:'SC 13D,SC 13D/A,SC 13G,SC 13G/A,SCHEDULE 13D,SCHEDULE 13D/A,SCHEDULE 13G,SCHEDULE 13G/A', q:PLEDGE_QUERY },
  { id:'pledge-proxy', forms:'DEF 14A,DEFA14A', q:PLEDGE_QUERY },
  { id:'pledge-annual', forms:'10-K,10-K/A,20-F,20-F/A,40-F,40-F/A', q:PLEDGE_QUERY },
  { id:'pledge-prospectus', forms:'424B1,424B2,424B3,424B4,424B5,424B7,424B8', q:PLEDGE_QUERY },
  { id:'event-144', forms:'144,144/A', q:'"pledgee" OR "pledged" OR "margin call" OR "foreclosure"', trackedOnly:true },
  { id:'event-8k', forms:'8-K,8-K/A', q:PLEDGE_QUERY+' OR '+EVENT_QUERY, trackedOnly:true },
  { id:'event-form4-13dg', forms:'4,4/A,SC 13D/A,SCHEDULE 13D/A,SC 13G/A,SCHEDULE 13G/A', q:EVENT_QUERY, trackedOnly:true },
]);
const ET_DAY=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const etDay=iso=>{const t=Date.parse(iso);return Number.isFinite(t)?ET_DAY.format(t):null;};

export async function collectLiquidationSec({ prior = null, universe = [], cikMap = null, now = new Date().toISOString(),
  fetchImpl = fetch, userAgent = process.env.SEC_USER_AGENT || 'stonks-app build-pipeline contact@example.com',
  delayMs = 250, maxDocuments = 44, maxIssuers = 12, maxRequests = 80, maxExhibitFollows = 3, deadlineMs = 100000,
} = {}) {
  const tracked = new Set(universe), universeSymbols = [...tracked].sort();
  const priorObs = (prior?.version===LIQUIDATION_VERSION && Array.isArray(prior.observations) ? prior.observations : []).filter(r=>tracked.has(r?.symbol));
  const previous = prior?.coverage || {};
  const sameUniverse=JSON.stringify(previous.universeSymbols)===JSON.stringify(universeSymbols);
  const cacheAge=Date.parse(now)-Date.parse(previous.lastSuccessAt);
  if(previous.status==='ok' && previous.parserVersion===LIQUIDATION_PARSER_VERSION && sameUniverse && !(previous.pendingFilings||[]).length && cacheAge>=0 && cacheAge<18*3600000) {
    return { observations:priorObs, coverage:{...previous,requestsThisRun:0,documentsThisRun:0,reusedDailyScan:true} };
  }
  const started=Date.now(), errors=[], exhibitErrors=[], skippedDocuments=[], fresh=[], inspected={...(sameUniverse ? previous.inspected || {} : {})}, issuerChecks={...(previous.issuerChecks||{})}, reparsedUrls=new Set();
  let requests=0, documents=0, discovered=0, discoveryTotal=0, issuersChecked=0, capped=false, exhibitFollows=0, retried=0;
  const cutoff=new Date(Date.parse(now)-400*DAY).toISOString().slice(0,10);
  // When each search last answered, kept for the rest of its US Eastern day.
  const searchedAt={}, coveredSearches=[];
  if(sameUniverse && previous.parserVersion===LIQUIDATION_PARSER_VERSION)for(const {id} of LIQUIDATION_SEARCHES) {
    const at=previous.searchedAt?.[id];
    if(typeof at==='string' && Date.parse(at)<=Date.parse(now) && etDay(at)===etDay(now))searchedAt[id]=at;
  }
  // EDGAR's full-text search answers HTTP 5xx on one or two of the eight
  // searches in most builds, so a 5xx is asked once more (2026-12-28). The
  // second try counts against the same budget. It often fails again a moment
  // later, so the searches that answered are also remembered for the day.
  const get=async(url,json=false,retry=true)=>{
    if(requests>=maxRequests || Date.now()-started>=deadlineMs) { capped=true; throw new Error('SEC scan budget reached'); }
    requests++;
    if(delayMs) await new Promise(resolve=>setTimeout(resolve,delayMs));
    const response=await fetchImpl(url,{headers:{'User-Agent':userAgent,Accept:json?'application/json':'text/html,application/xml,text/plain'},signal:AbortSignal.timeout(Math.min(12000,Math.max(1,deadlineMs-(Date.now()-started))))});
    if(response.status>=500 && retry && requests<maxRequests && Date.now()-started+delayMs*6<deadlineMs) {
      retried++;
      if(delayMs) await new Promise(resolve=>setTimeout(resolve,delayMs*6));
      return get(url,json,false);
    }
    if(!response.ok) throw new Error(`SEC HTTP ${response.status}`);
    if(json) return response.json();
    if(Number(response.headers?.get('content-length'))>12*1024*1024) throw new Error('SEC document exceeds 12 MB limit');
    const body=await response.text(); if(body.length>12*1024*1024) throw new Error('SEC document exceeds 12 MB limit'); return body;
  };
  let directory={};
  try {
    directory=await get('https://www.sec.gov/files/company_tickers.json',true);
    if(!directory || !Object.values(directory).length || !Object.values(directory).every(e=>typeof e?.ticker==='string' && typeof e?.title==='string' && Number(e?.cik_str)>0))throw new Error('Unrecognized SEC issuer directory');
  }
  catch(e) { directory={};errors.push({stage:'directory',message:e.message}); }
  const targets = Object.values(directory).filter(e=>universe.includes(e.ticker));
  const trackedCiks=new Set(targets.map(e=>String(Number(e.cik_str))));
  const filings = new Map();
  const add = f=>{
    const match=String(f?.url||'').match(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/(\d+)\/\d+\/([^/?#]+)$/);
    if(!match || !LIQUIDATION_FORMS.includes(f.form) || typeof f.filingDate!=='string' || f.filingDate<cutoff || f.filingDate>now.slice(0,10))return;
    if(secArchiveUrl(match[1],f.accessionNumber,match[2])!==f.url)return;
    // For issuer reports the archive CIK identifies the stock. Shareholder
    // schedules and Form 4s still need document-level collateral resolution.
    if(Object.keys(directory).length && /^(?:10-K|20-F|40-F|DEF|DEFA|424B|8-K)/.test(f.form) && !trackedCiks.has(String(Number(match[1]))))return;
    const record={accessionNumber:f.accessionNumber,form:f.form,filingDate:f.filingDate,cik:match[1],url:f.url,...(f.exhibitOf?{exhibitOf:f.exhibitOf}:{})};
    filings.set(record.accessionNumber+':'+record.url,record);
  };
  // Keep work discovered before a cap, even after its issuer rotates out of the
  // next submissions sweep. Reparse prior positive evidence on an upgrade.
  for(const filing of previous.pendingFilings||[])add(filing);
  const needsReparse=new Set();
  for(const r of priorObs)if(r.parserVersion!==LIQUIDATION_PARSER_VERSION){add(r);needsReparse.add(r.url);}
  if(Object.keys(directory).length) {
    // Broad keyword discovery supplements issuer submissions, particularly for
    // schedules filed by shareholders. Search is capped and explicitly reported.
    // Every scan asks every search again, those still missing today first. A
    // search that fails now but answered an earlier scan of the same US Eastern
    // day does not hold the scan incomplete; one with no answer today does.
    const searches=[...LIQUIDATION_SEARCHES].sort((x,y)=>Number(!!searchedAt[x.id])-Number(!!searchedAt[y.id]));
    for(const {id,forms,q,trackedOnly} of searches) {
      try {
        const url=new URL('https://efts.sec.gov/LATEST/search-index');
        for(const [k,v] of Object.entries({q,forms,dateRange:'custom',startdt:new Date(Date.parse(now)-30*DAY).toISOString().slice(0,10),enddt:now.slice(0,10),from:'0',size:'25'}))url.searchParams.set(k,v);
        const result=await get(url.toString(),true), hits=result.hits?.hits;
        if(!Array.isArray(hits)) throw new Error('Unrecognized SEC search response');
        const total=typeof result.hits.total==='number'?result.hits.total:result.hits.total?.value;
        discoveryTotal+=Number(total)||0;
        if(total>Math.min(25,hits.length))capped=true;
        for(const hit of hits.slice(0,25)) {
          const s=hit._source || {}, accessionNumber=s.adsh || String(hit._id).split(':')[0], document=String(hit._id).split(':').slice(1).join(':');
          const entityCiks=(Array.isArray(s.ciks)?s.ciks:[]).map(c=>String(Number(c)));
          if(trackedOnly&&!entityCiks.some(c=>trackedCiks.has(c)))continue;
          // Issuer reports live under the issuer's own archive path.
          const cik=String((/^8-K/.test(s.form||s.root_forms?.[0]||'')&&entityCiks.find(c=>trackedCiks.has(c)))||s.ciks?.[0]||'').replace(/^0+/,'');
          const f={accessionNumber,form:s.form || s.root_forms?.[0],filingDate:s.file_date,cik,url:secArchiveUrl(cik,accessionNumber,document)};
          if(LIQUIDATION_FORMS.includes(f.form))add(f);
        }
        searchedAt[id]=now;
      } catch(e) {
        if(searchedAt[id])coveredSearches.push({forms,message:e.message,answeredAt:searchedAt[id]});
        else errors.push({stage:'keyword-search',forms,message:e.message});
      }
    }
    // Rotate the least recently checked tracked issuers. Each form family gets
    // representation before repeated Form 4s can consume the document budget.
    const rotation=[...targets].sort((a,b)=>String(issuerChecks[a.ticker]||'').localeCompare(String(issuerChecks[b.ticker]||'')) || a.ticker.localeCompare(b.ticker)).slice(0,maxIssuers);
    for(const issuer of rotation) {
      if(requests>=maxRequests-1 || Date.now()-started>=deadlineMs) {capped=true;break;}
      try {
        const cik=String(cikMap?.get?.(issuer.ticker) || issuer.cik_str).padStart(10,'0');
        const subs=await get(`https://data.sec.gov/submissions/CIK${cik}.json`,true);
        if(!Array.isArray(subs.filings?.recent?.form)) throw new Error('Unrecognized SEC submissions response');
        const recent=liquidationRecentFilings(subs,String(issuer.cik_str),cutoff);
        const selected=[];
        for(const family of [/^(?:10-K|20-F|40-F)/,/^DEF|^DEFA/,/13[DG]/,/^424B/,/^4(?:\/A)?$/,/^144/,/^8-K/])selected.push(...recent.filter(f=>family.test(f.form)).slice(0,2));
        selected.forEach(add); issuerChecks[issuer.ticker]=now;issuersChecked++;
      } catch(e) { errors.push({stage:'issuer-submissions',symbol:issuer.ticker,message:e.message}); }
    }
  }
  const sorted=[...filings.values()].sort((a,b)=>Number(needsReparse.has(b.url))-Number(needsReparse.has(a.url))||Number(trackedCiks.has(b.cik))-Number(trackedCiks.has(a.cik))||b.filingDate.localeCompare(a.filingDate)||a.url.localeCompare(b.url));
  const family=f=>/^144/.test(f.form)?0:/13[DG]/.test(f.form)?1:/^8-K/.test(f.form)?2:/^(?:10-K|20-F|40-F)/.test(f.form)?3:/^4(?:\/A)?$/.test(f.form)?4:/^DEF/.test(f.form)?5:6;
  const lanes=[0,1,2,3,4,5,6].map(n=>sorted.filter(f=>family(f)===n)),todo=[];
  // Interleave document families. A surge of generic prospectuses must not
  // consume the entire read budget before a shareholder amendment is read.
  for(let i=0;i<Math.max(...lanes.map(a=>a.length),0);i++)for(const lane of lanes)if(lane[i])todo.push(lane[i]);
  discovered=todo.length;
  for(const filing of todo) {
    if(!Object.keys(directory).length)break;
    const cacheKey=filing.accessionNumber+':'+filing.url;
    if(inspected[cacheKey]?.parserVersion===LIQUIDATION_PARSER_VERSION&&!needsReparse.has(filing.url))continue;
    if(documents>=maxDocuments || requests>=maxRequests || Date.now()-started>=deadlineMs) {capped=true;break;}
    try {
      const raw=await get(filing.url); documents++;
      if(!/<(?:html|XML|ownershipDocument|edgarSubmission|\?xml)|<SEC-DOCUMENT|<DOCUMENT/i.test(raw))throw new Error('Unrecognized SEC filing content');
      if(/Your Request Originates from an Undeclared Automated Tool|Request Rate Threshold Exceeded/i.test(raw))throw new Error('SEC access page returned instead of a filing');
      const issuer=filing.exhibitOf?.symbol?{symbol:filing.exhibitOf.symbol,company:filing.exhibitOf.company,issuerVerified:!!filing.exhibitOf.issuerVerified}:resolveCollateralIssuer(raw,filing,directory,tracked);
      // A keyword hit can concern any listed issuer, including a shareholder's
      // filing for a different stock. Restrict the resolved collateral ticker.
      if(tracked.has(issuer.symbol)){
        const extracted=extractLiquidationFiling(raw,filing,issuer);
        fresh.push(...extracted);
        // A 13D usually files the loan agreement as an exhibit. When the cover
        // document names a pledge but not its maintenance terms, read up to two
        // loan-like exhibits from the same filing (capped per scan).
        if(!filing.exhibitOf&&/13D/i.test(filing.form)&&exhibitFollows<maxExhibitFollows&&extracted.some(r=>r.kind==='equity-pledge'&&r.issuerVerified&&r.maintenanceLtv==null)){
          exhibitFollows++;
          try{
            const base=filing.url.replace(/\/[^/]+$/,'');
            const index=await get(base+'/index.json',true);
            const items=(index?.directory?.item||[]).map(i=>String(i?.name||'')).filter(n=>/\.(?:htm|html|txt)$/i.test(n)&&n!==filing.url.split('/').pop()&&/ex|exhibit/i.test(n));
            const ranked=items.sort((a,b)=>Number(/loan|pledge|margin|credit|collateral/i.test(b))-Number(/loan|pledge|margin|credit/i.test(a))||a.localeCompare(b)).slice(0,2);
            ranked.forEach((name,i)=>{const url=secArchiveUrl(filing.cik,filing.accessionNumber,name);if(url)add({...filing,url,exhibitOf:{accessionNumber:filing.accessionNumber,symbol:issuer.symbol,company:issuer.company,issuerVerified:issuer.issuerVerified,index:i+1}});});
            const queued=[...filings.values()].filter(f=>f.exhibitOf?.accessionNumber===filing.accessionNumber&&!inspected[f.accessionNumber+':'+f.url]);
            todo.push(...queued.filter(f=>!todo.includes(f)));
          }catch(e){exhibitErrors.push({stage:'exhibit-index',accessionNumber:filing.accessionNumber,message:e.message});}
        }
      }
      reparsedUrls.add(filing.url);
      inspected[cacheKey]={parserVersion:LIQUIDATION_PARSER_VERSION,checkedAt:now};
    } catch(e) {
      // An unreadable exhibit leaves the cover disclosure intact. It is
      // reported but does not make the scan itself incomplete.
      if(filing.exhibitOf){exhibitErrors.push({stage:'exhibit',accessionNumber:filing.accessionNumber,message:e.message});inspected[cacheKey]={parserVersion:LIQUIDATION_PARSER_VERSION,checkedAt:now,failed:true};}
      else if(capped&&/scan budget reached/.test(e.message))errors.push({stage:'document',accessionNumber:filing.accessionNumber,message:e.message});
      else {
        // A document that keeps failing (or can never be read) is set aside
        // and reported, so it cannot hold the scan "partial" for 400 days.
        const failures=(inspected[cacheKey]?.failures||0)+1, message=String(e.message).slice(0,180);
        if(failures>=DOCUMENT_MAX_FAILURES||/exceeds 12 MB|Unrecognized SEC filing content/.test(message)){
          inspected[cacheKey]={parserVersion:LIQUIDATION_PARSER_VERSION,checkedAt:now,failed:true,failures,message};
          skippedDocuments.push({accessionNumber:filing.accessionNumber,url:filing.url,form:filing.form,message});
        } else {
          inspected[cacheKey]={checkedAt:now,failures,message};
          errors.push({stage:'document',accessionNumber:filing.accessionNumber,message:e.message});
        }
      }
    }
  }
  const status=errors.length ? Object.keys(directory).length ? 'partial' : 'unavailable' : 'ok';
  const pendingFilings=todo.filter(f=>inspected[f.accessionNumber+':'+f.url]?.parserVersion!==LIQUIDATION_PARSER_VERSION);
  return { observations:mergeLiquidationObservations(priorObs.filter(r=>!reparsedUrls.has(r.url)),fresh), coverage:{ status,
    // A scan completed over several builds is as old as its oldest search.
    checkedAt:now,lastSuccessAt:status==='ok'?Object.values(searchedAt).sort((x,y)=>Date.parse(x)-Date.parse(y))[0]||now:previous.lastSuccessAt || null,
    searchedAt,coveredSearches,
    requestsThisRun:requests,retriesThisRun:retried,documentsThisRun:documents,discoveredFilings:discovered,keywordMatches:discoveryTotal,exhibitFollowsThisRun:exhibitFollows,
    capped, maxDocuments,maxIssuers,universeSymbols,universeSize:tracked.size,issuersCheckedThisRun:issuersChecked,
    inspected,issuerChecks,pendingFilings,errors:errors.slice(0,25),exhibitErrors:exhibitErrors.slice(0,10),skippedDocuments:skippedDocuments.slice(0,10),
    scope:'Tracked-universe collateral stocks only. 30-day capped SEC keyword discovery (pledges, plus margin calls, pledgee sales and foreclosures in Forms 4, 144, 8-K and 13D/G amendments) plus rotating tracked-issuer submissions, including annual reports, over 400 days. Up to three 13D loan exhibits are read per scan. A complete scan is reused for 18 hours, so a filing made after it shows on the next trading day. Recent submissions only; other exhibits and older archive pages are not exhaustively scanned. No match does not establish absence of leverage.',
    forms:LIQUIDATION_FORMS,parserVersion:LIQUIDATION_PARSER_VERSION,
  } };
}
