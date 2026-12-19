import assert from "node:assert/strict";
import vm from "node:vm";
import {renderAppJs} from "./render/app-js.mjs";
import { readFile } from "node:fs/promises";
import { parseNewsRss } from "../lib/news-rss.mjs";
import { acceptedPublisher, publisherKind, mergeTickerNewsRows, currentNewsSentiment, matchingSignalHeadline, supportedCatalyst, currentCachedCatalysts, supportedNewsSignals, validNewsFeedPayload } from "../lib/news-policy.mjs";
import { classifyNewsHeadline, buildNewsFeedPayload } from "../lib/news-feed.mjs";
import { ISSUER_NEWS_SOURCES, FDA_SPONSORS, issuerEventClass, parseIssuerNews, parseEiaCrude, parseEiaGas, parseFdaApprovals, collectFreeNewsSources } from "../lib/free-news-sources.mjs";
import { reconcileNewsEvidence, evidenceFeedRows, NEWS_EVIDENCE_KEY } from "../lib/news-evidence.mjs";
import { buildEvidenceRecord } from "../lib/evidence-record.mjs";
import { isPremiumKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { freshMajorContractStatus, scoreAllTickers, tickerJudgmentSignature } from "./build.mjs";

const DAY=86400000;
const now=new Date("2026-10-23T20:00:00Z"), nowMs=now.getTime(), publishedAt="2026-10-23T15:00:00.000Z";
let checks=0;
const eq=(a,b,n)=>{assert.deepEqual(a,b,n);checks++;};
const ir=ISSUER_NEWS_SOURCES.find(s=>s.symbol==="AAPL");
const rss=(title="Apple reports quarterly results",description="Revenue increased to $10 billion and operating earnings improved, according to the company's announced quarterly financial results.",date=publishedAt,link="https://www.apple.com/newsroom/results/")=>`<rss><channel><item><guid>${link}</guid><title><![CDATA[${title}]]></title><pubDate><![CDATA[${date}]]></pubDate><link>${link}</link><description>&lt;p&gt;${description}&lt;/p&gt;</description></item></channel></rss>`;

eq(parseNewsRss(rss())[0].publishedAt,publishedAt,"CDATA dates must survive");
eq(parseNewsRss(rss("Apple reports", "Revenue&amp;nbsp;grew"))[0].description,"Revenue grew");
eq(parseNewsRss(rss())[0].description.includes("<p>"),false,"decode before stripping markup");
eq(parseNewsRss('<!DOCTYPE rss [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss/>'),[],"external entities rejected");
eq(parseNewsRss(`<feed><entry><title>Apple results</title><updated>${publishedAt}</updated><link rel="self" href="https://bad.test/self"/><link rel="alternate" href="https://www.apple.com/results"/></entry></feed>`)[0].link,"https://www.apple.com/results");
for(const p of ["Unrelated Capital Blog","AfterHours Promotions","Reuters Impersonator"])eq(acceptedPublisher(p),false,p);
eq(acceptedPublisher("AP"),true);eq(publisherKind("Business Wire"),"distributed-release");
const headline={title:"Apple announces quarterly results",publisher:"Reuters",publishedAt,link:"https://www.reuters.com/example"};
const merged=mergeTickerNewsRows([{...headline,description:headline.title+" Reuters"},{...headline,publisher:"Yahoo Finance",description:"Revenue grew by 30 percent, while earnings exceeded forecasts and management announced a higher outlook for next year."}],nowMs);
eq(merged.length,1);eq(merged[0].publisher,"Reuters");eq(merged[0].bodyPublisher,"Yahoo Finance");eq(merged[0].bodyLink,headline.link);eq(merged[0].contentKind,"rss-summary");
eq(mergeTickerNewsRows([{...headline,publishedAt:"2020-01-01"}],nowMs),[]);
eq(mergeTickerNewsRows([{...headline,publishedAt:null}],nowMs),[]);
eq(mergeTickerNewsRows([{...headline,publishedAt:"2026-10-24T20:00:00Z"}],nowMs),[]);
const prefix="A company reports a material development whose first sixty characters happen to match ";
eq(mergeTickerNewsRows([{...headline,title:prefix+"one"},{...headline,title:prefix+"two"}],nowMs).length,2,"distinct titles cannot collapse by prefix");
for(const [title,expected] of [["Acme receives no FDA approval","negative"],["Acme recalls product after FDA approval","negative"],["Acme wins dismissal of lawsuit","positive"],["Acme denies acquisition rumor","unclear"],["Acme beats earnings and raises guidance","positive"]])eq(classifyNewsHeadline({title,publishedAt},now).direction,expected,title);
eq(classifyNewsHeadline({...headline,sources:["Reuters"]},now).impactScore,classifyNewsHeadline({...headline,sources:["Reuters","Yahoo Finance"]},now).impactScore,"syndication is not confirmation");
// Impact tiers (Today audit 2026-11-17): a buy-or-sell question or listicle that
// mentions earnings or the Fed is not the catalyst, and a real result written
// without the word "earnings" is.
for(const title of ["Should you buy Acme stock before earnings?","Is Acme stock a buy ahead of its earnings report?","3 AI stocks to buy before the Fed meeting","Acme stock forecast for 2027: what analysts expect"])for(const scope of ["company","market"]){const r=classifyNewsHeadline({title,scope,publishedAt,sources:["Reuters"]},now);eq(r.impact==="high",false,`${scope}: ${title} is not high impact`);}
for(const title of ["Acme reports record revenue of $57 billion, beats estimates","Acme third-quarter profit rises 12%","Acme tops Wall Street expectations"])eq(classifyNewsHeadline({title,publishedAt,sources:["Reuters"]},now).category,"earnings",title);
eq(classifyNewsHeadline({title:"Kalshi prediction markets see 70% odds of a Fed hike",scope:"market",publishedAt,sources:["Reuters"]},now).impact,"high","prediction markets are not a clickbait prediction");
eq(classifyNewsHeadline({title:"Market rout: is this a sell-off or a correction?",publishedAt},now).impactScore>classifyNewsHeadline({title:"Is Acme stock a sell?",publishedAt},now).impactScore,true,"a sell-off is not a buy-or-sell question");
eq(currentNewsSentiment({sentiment:"bullish",builtAt:"2020-01-01",headlines:[headline]},nowMs),null);
eq(currentNewsSentiment({sentiment:"bullish",builtAt:publishedAt,stale:true,headlines:[headline]},nowMs),null);
eq(currentNewsSentiment({sentiment:"uncertain",builtAt:publishedAt,headlines:[headline]},nowMs),null);
eq(currentNewsSentiment({sentiment:"bullish",builtAt:publishedAt,headlines:[headline]},nowMs),"bullish");
const browserJs=renderAppJs({});
const nudgeFunction=browserJs.match(/  function applyNewsNudge\([\s\S]*?\n  }/)[0];
const sharedFunctions=["newsDateIsCurrent","currentNewsSentiment"].map(name=>browserJs.match(new RegExp("function "+name+"\\([\\s\\S]*?\\n}"))[0]).join("\n");
const browserNudge=vm.runInNewContext(sharedFunctions+"\n"+nudgeFunction+"\napplyNewsNudge",{Date:class extends Date {static now(){return nowMs;}}});
eq(browserNudge({cls:"fair"},{sentiment:"bullish",builtAt:publishedAt,headlines:[headline]},"call").nudged,true);
eq(browserNudge({cls:"fair"},{sentiment:"bullish",builtAt:publishedAt,headlines:[headline],stale:true},"call").nudged,undefined);
eq(browserNudge({cls:"fair"},{sentiment:"bullish",builtAt:"2020-01-01",headlines:[headline]},"call").nudged,undefined);
eq(validNewsFeedPayload({items:[],sourceHealth:[],sourceCoverage:{issuerSymbols:[]}}),true);
eq(validNewsFeedPayload({items:[null]}),false);
eq(validNewsFeedPayload({items:[{title:"A headline",symbols:{bad:true}}]}),false);
eq(validNewsFeedPayload({items:[],sourceHealth:[null]}),false);
eq(validNewsFeedPayload({items:[],sourceCoverage:{issuerSymbols:"AAPL"}}),false);
const contract={status:"won",evidence:"Acme wins defense contract"};
eq(matchingSignalHeadline(contract,[{...headline,title:"Acme raises guidance"}],"contract",nowMs),null);
eq(freshMajorContractStatus({aiSignals:{majorContract:contract},news:{headlines:[{...headline,title:"Acme wins defense contract"}]}},nowMs),"won");
eq(freshMajorContractStatus({aiSignals:{majorContract:contract},news:{headlines:[{...headline,title:"Different company wins defense contract"}]}},nowMs),null);
eq(matchingSignalHeadline({status:"won",evidence:"contract"},[{...headline,title:"Acme wins defense contract"}],"contract",nowMs),null);
eq(matchingSignalHeadline({status:"won",evidence:"Acme loses defense contract"},[{...headline,title:"Acme loses defense contract"}],"contract",nowMs),null);
eq(matchingSignalHeadline({direction:"raised",evidence:"Acme cuts revenue guidance"},[{...headline,title:"Acme cuts revenue guidance"}],"guidance",nowMs),null);
eq(supportedNewsSignals({guidance:{direction:"raised",evidence:"Acme revenue guidance above analyst expectations"}},[{...headline,title:"Acme revenue guidance above analyst expectations"}],nowMs),null);
eq(matchingSignalHeadline(contract,[{...headline,title:"Acme wins defense contract for May 2027 delivery"}],"contract",nowMs)?.title,"Acme wins defense contract for May 2027 delivery");
eq(matchingSignalHeadline({status:"won",evidence:"Acme wasn't awarded defense contract"},[{...headline,title:"Acme wasn't awarded defense contract"}],"contract",nowMs),null);
eq(classifyNewsHeadline({title:"FDA hasn't approved Acme treatment",publishedAt},now).direction,"negative");
eq(supportedCatalyst({date:"2026-11-14",title:"Investor day",sourceTitle:headline.title},[{...headline,body:"Investor day isn't scheduled for November 14."}],nowMs),null);
const staleScore=scoreAllTickers({ONE:{spot:100,chains:{},news:{sentiment:"bullish",builtAt:"2020-01-01",headlines:[]},aiSignals:{guidance:{direction:"raised",evidence:"old outlook"}}}},[]);
eq(staleScore.scored[0].pillars.narrative.signals.find(s=>s.key==="catalyst").available,false);
eq(staleScore.scored[0].pillars.fundamentals.signals.find(s=>s.key==="guidance").score,0);
eq(tickerJudgmentSignature([{...headline,body:"reported revenue increased"}],{}).sig===tickerJudgmentSignature([{...headline,body:"correction: reported revenue declined"}],{}).sig,false);
eq(supportedCatalyst({date:"2026-11-14",sourceTitle:headline.title},[{...headline,body:"Investor day will be held November 14."}],nowMs)?.sourceUrl,headline.link);
eq(supportedCatalyst({date:"2026-11-14",sourceTitle:"Invented headline"},[headline],nowMs),null);
// Next-year dates (2026-12-18): a December build keeps a January event the
// article dates, with or without the year written out, up to 400 days ahead.
{
  const decMs = Date.parse("2026-12-18T15:00:00Z"), decHead = {...headline, title:"Acme sets FDA decision date", publishedAt:"2026-12-18T12:00:00.000Z"};
  const cat = (date, body) => supportedCatalyst({date, title:"FDA decision", sourceTitle:decHead.title}, [{...decHead, body}], decMs);
  eq(cat("2027-01-12", "The FDA decision is scheduled for January 12, 2027.")?.sourceUrl, headline.link, "a January date with the year is kept in December");
  eq(cat("2027-01-12", "The FDA decision is scheduled for January 12.")?.sourceUrl, headline.link, "a January date without the year is kept in December");
  eq(cat("2027-01-12", "The FDA decision is scheduled for January 12, 2026."), null, "a stated year that disagrees still fails");
  eq(cat("2026-12-30", "The FDA decision is scheduled for December 30.")?.sourceUrl, headline.link, "this year's dates still pass");
  eq(cat("2026-12-17", "The FDA decision is scheduled for December 17."), null, "a past date still fails");
  eq(cat("2028-02-01", "The FDA decision is scheduled for February 1, 2028."), null, "more than 400 days ahead fails");
  // A month and day with no year is its next occurrence: in December "December 30" is this year, "January 12" next year.
  eq(cat("2027-12-30", "The FDA decision is scheduled for December 30."), null, "no year: not a year later than its next occurrence");
  eq(cat("2027-01-12", "The FDA decision is scheduled for 2027-01-12.")?.sourceUrl, headline.link, "an ISO date carries its own year");
}
eq(supportedCatalyst({date:"2026-11-14",sourceTitle:headline.title},[headline],nowMs),null);
eq(supportedCatalyst({date:"2026-11-14",title:"Investor day",sourceTitle:headline.title},[{...headline,body:"A court hearing will be held November 14."}],nowMs),null,"another event's date is not a catalyst citation");
eq(supportedCatalyst({date:"2026-11-14",title:"Investor day",sourceTitle:headline.title},[{...headline,body:"Investor day will be held 2026-11-140."}],nowMs),null);
eq(buildEvidenceRecord({chains:{ONE:{news:{sentiment:"uncertain",builtAt:publishedAt}}}},{bakeDate:"2026-10-23"}).names.ONE?.some(r=>r.id==="news") || false,false,"unknown must not become numeric neutral");

eq(buildEvidenceRecord({chains:{ONE:{news:{sentiment:"neutral",builtAt:publishedAt,headlines:[]}}}},{bakeDate:"2026-10-23"}).names.ONE?.some(r=>r.id==="news") || false,false,"missing source evidence cannot create neutral zero");
eq(buildEvidenceRecord({chains:{ONE:{news:{sentiment:"bullish",builtAt:"2020-01-01",headlines:[headline]}}}},{bakeDate:"2026-10-23"}).names.ONE?.some(r=>r.id==="news") || false,false);
eq(supportedCatalyst({date:"2026-11-14",title:"Investor day",sourceTitle:headline.title},[{...headline,body:"Investor day on November 14: postponement announced."}],nowMs),null);
const validatedCatalyst={date:"2026-11-14",title:"Investor day",...supportedCatalyst({date:"2026-11-14",sourceTitle:headline.title},[{...headline,body:"Investor day will be held November 14."}],nowMs)};
eq(currentCachedCatalysts([validatedCatalyst],nowMs).length,1);
eq(currentCachedCatalysts([{...validatedCatalyst,evidenceVersion:undefined}],nowMs),[]);
eq(currentCachedCatalysts([{...validatedCatalyst,sourcePublishedAt:"2020-01-01"}],nowMs),[]);
eq(currentCachedCatalysts([{...validatedCatalyst,date:"2026-02-30"}],nowMs),[]);
eq(currentCachedCatalysts([{...validatedCatalyst,date:"2026-10-20"}],nowMs),[]);

eq(issuerEventClass("Lilly Omvoh meets primary endpoint and is first inhibitor to report one-year Phase 3 results"),"clinical");
eq(issuerEventClass("Lilly to announce Phase 3 results at a conference"),null);
eq(issuerEventClass("Acme announces a five-year supply agreement"),"agreement");
eq(issuerEventClass("Acme appoints Jane Doe as chief executive"),"leadership");
eq(issuerEventClass("Acme increases quarterly dividend by 10%"),"financing");
const issuer=parseIssuerNews(rss(),ir,["AAPL"],nowMs);
eq(issuer.events.length,1);
const trackedIssuer=parseIssuerNews(rss(undefined,undefined,undefined,"https://www.apple.com/newsroom/results/?utm_source=feed"),ir,["AAPL"],nowMs);
eq(trackedIssuer.events[0].eventId,issuer.events[0].eventId,"tracking variants cannot mint new events");
const duplicateXml=rss().replace('</channel>',rss().match(/<item>[\s\S]*?<\/item>/)[0]+'</channel>');
eq(parseIssuerNews(duplicateXml,ir,["AAPL"],nowMs).events.length,1);eq(issuer.events[0].symbols,["AAPL"]);
eq(parseIssuerNews(rss(),ir,["NVDA"],nowMs).events,[]);
eq(parseIssuerNews(rss("Apple wins design award"),ir,["AAPL"],nowMs).events,[]);
eq(parseIssuerNews(rss("Apple to report quarterly results"),ir,["AAPL"],nowMs).events,[]);
assert.throws(()=>parseIssuerNews(rss(undefined,undefined,undefined,"https://fake.example/releases"),ir,["AAPL"],nowMs),/official article links/);checks++;
const crude={metadata:{release_date:"2026-10-21"},data:{"U.S.":{sourcekey:"WCESTUS1",units:"thousand barrels",time_series:[{date:"2026-10-09",value:415577,suppression_flag:null},{date:"2026-10-16",value:412517,suppression_flag:null}]}}};
const crudeEvent=parseEiaCrude(crude,["USO"],nowMs).events[0];
eq(crudeEvent.facts.change,-3060);eq(crudeEvent.facts.units,"thousand barrels");eq(crudeEvent.facts.consensus,null);eq(crudeEvent.symbols,["USO"]);
eq(parseEiaCrude(crude,["AAPL"],nowMs).events,[]);
assert.throws(()=>parseEiaCrude({...crude,data:{"U.S.":{...crude.data["U.S."],units:"barrels"}}},["USO"],nowMs));checks++;
assert.throws(()=>parseEiaCrude({...crude,data:{"U.S.":{...crude.data["U.S."],time_series:[{date:"2026-10-16",value:999,suppression_flag:"--"},crude.data["U.S."].time_series[0]]}}},["USO"],nowMs));checks++;
const gas={release_date:"2026-Oct-22 00:00:00",current_week:"2026-10-16",week_ago:"2026-10-09",series:[{series_id:"png.nw2_epg0_swo_r48_bcf.w",units:"billion cubic feet",data:[["2026-10-16",3644],["2026-10-09",3567]]}]};
eq(parseEiaGas(gas,["VST"],nowMs).events[0].facts.change,77);
eq(parseEiaGas(gas,["AAPL"],nowMs).events,[]);
assert.throws(()=>parseEiaCrude({...crude,data:{"U.S.":{...crude.data["U.S."],time_series:[{date:"2026-08-21",value:412517},{date:"2026-08-14",value:415577}]}}},["USO"],nowMs));checks++;
assert.throws(()=>parseEiaCrude({...crude,data:{"U.S.":{...crude.data["U.S."],time_series:[{date:"invalid",value:999},...crude.data["U.S."].time_series]}}},["USO"],nowMs));checks++;
const mapping=FDA_SPONSORS[0];
const fda={meta:{results:{total:1}},results:[{sponsor_name:mapping.sponsor,application_number:"NDA123456",products:[{brand_name:"Example"}],submissions:[{submission_type:"ORIG",submission_number:"1",submission_status:"AP",submission_status_date:"20261022"},{submission_type:"SUPPL",submission_number:"2",submission_status:"AP",submission_status_date:"20261022"}]}]};
eq(parseFdaApprovals(fda,mapping,["LLY"],nowMs).events.length,1);
eq(parseFdaApprovals(fda,mapping,["MRK"],nowMs).events,[]);
eq(parseFdaApprovals({...fda,results:[{...fda.results[0],sponsor_name:"ELI LILLY IMPERSONATOR"}]},mapping,["LLY"],nowMs).events,[]);
eq(parseFdaApprovals({...fda,results:[{...fda.results[0],application_number:"ANDA123456"}]},mapping,["LLY"],nowMs).events,[]);
eq(parseFdaApprovals({...fda,meta:{results:{total:200}}},mapping,["LLY"],nowMs).partial,true);

eq(parseFdaApprovals({...fda,results:[{...fda.results[0],submissions:[{...fda.results[0].submissions[0],submission_status_date:"20261022junk"}]}]},mapping,["LLY"],nowMs).events,[]);
eq(parseFdaApprovals({...fda,results:[{...fda.results[0],submissions:[{...fda.results[0].submissions[0],submission_number:undefined}]}]},mapping,["LLY"],nowMs).events,[]);
const first=reconcileNewsEvidence(null,{[ir.id]:{status:"ok",events:issuer.events}},["AAPL"],now);
const futurePrior={...first,events:[{...first.events[0],publishedAt:"2028-01-01T00:00:00Z"}]};
eq(reconcileNewsEvidence(futurePrior,{[ir.id]:{status:"error",events:[]}},["AAPL"],now).events,[],"future cache rows cannot survive as historical evidence");
const repeat=reconcileNewsEvidence(first,{[ir.id]:{status:"ok",events:issuer.events}},["AAPL"],new Date(nowMs+1000));
eq(repeat.events[0].revisions.length,1);eq(repeat.events[0].firstSeenAt,now.toISOString());
const corrected={...issuer.events[0],title:"Apple reports corrected quarterly results",excerpt:"Corrected earnings declined."};
const correction=reconcileNewsEvidence(first,{[ir.id]:{status:"ok",events:[corrected]}},["AAPL"],new Date(nowMs+1000));
eq(correction.events[0].revisions.length,2);eq(correction.events[0].eventId,first.events[0].eventId);
eq(reconcileNewsEvidence(first,{[ir.id]:{status:"ok",events:[]}},["AAPL"],now).events[0].sourceStatus,"historical");
eq(reconcileNewsEvidence(first,{[ir.id]:{status:"ok",events:issuer.events}},[],now).events,[]);
const reverted=reconcileNewsEvidence(correction,{[ir.id]:{status:"ok",events:issuer.events}},["AAPL"],new Date(nowMs+2000));
eq(reverted.events[0].revisions.length,3,"A to B to A must retain the reversion");
eq(reverted.events[0].revisions.at(-1).revision,reverted.events[0].revision);
const feed=buildNewsFeedPayload({tickerHeadlines:evidenceFeedRows(first),now});
eq(feed.items[0].contextOnly,true);eq(feed.items[0].sourceKind,"issuer");
const macroState=reconcileNewsEvidence(null,{eia:{status:"ok",events:[crudeEvent]}},["USO"],now);
const macroFeed=buildNewsFeedPayload({tickerHeadlines:evidenceFeedRows(macroState),now});
eq(macroFeed.items[0].desk,"macro");eq(macroFeed.items[0].symbols,["USO"]);eq(macroFeed.items[0].direction,"unclear");
const carried=buildNewsFeedPayload({priorItems:macroFeed.items,now:new Date(nowMs+DAY)});
eq(carried.items[0].symbols,["USO"]);eq(carried.items[0].carried,true);
{ // A wire copy of a press release folds into the issuer row (one story, both sources).
  const pr={title:"AMD Completes Acquisition of World Labs",symbol:"AMD",publishedAt,eventId:"ir-amd:57dd7dc04c09",sourceKind:"issuer",recordKind:"issuer-announcement",contextOnly:true,publisher:"AMD · company announcement",link:"https://ir.amd.com/x"};
  const wire={title:"AMD Completes Acquisition of World Labs",symbol:"AMD",publishedAt,publisher:"Yahoo Finance",link:"https://finance.yahoo.com/x"};
  const other={title:"AMD Completes Acquisition of World Labs",symbol:"INTC",publishedAt,publisher:"Yahoo Finance",link:"https://finance.yahoo.com/y"};
  const f=buildNewsFeedPayload({tickerHeadlines:[pr,wire],now});
  eq(f.items.length,1,"press release and its wire copy are one story");
  eq(f.items[0].link,"https://ir.amd.com/x");eq(f.items[0].sources.includes("Yahoo Finance"),true);
  eq(buildNewsFeedPayload({tickerHeadlines:[pr,other],now}).items.length,2,"a same-title row about another company stays apart");
}
eq(buildNewsFeedPayload({priorItems:[{title:"An undated story carried from an old build",scope:"company",symbols:["ONE"]}],now}).items,[]);
eq(buildNewsFeedPayload({priorItems:[{title:"Undated corrupt date",scope:"company",symbols:["ONE"],firstSeenAt:"invalid"}],now}).items,[]);
eq(isPremiumKey(NEWS_EVIDENCE_KEY),true);eq(roleClaimForKey(NEWS_EVIDENCE_KEY),["tr","tp"]);

let requests=0;
const response=(body,status=200)=>new Response(body,{status,headers:{"content-type":"application/xml","etag":"test"}});
const mockFetch=async()=>{requests++;return response(rss());};
const collected=await collectFreeNewsSources({universe:["AAPL"],fetchImpl:mockFetch,now});
eq(requests,1);eq(collected.events.length,1);eq(collected.coverage.fdaSymbols,[]);
await collectFreeNewsSources({universe:["AAPL"],prior:collected,fetchImpl:mockFetch,now:new Date(nowMs+1000)});
eq(requests,1,"cached collection must not refetch");
const corrupt={...collected,events:[null]};
eq((await collectFreeNewsSources({universe:["AAPL"],prior:corrupt,fetchImpl:mockFetch,now})).events.length,1,"corrupt cache must recover");
const corruptSource={...collected,sources:{[ir.id]:{...collected.sources[ir.id],events:[null]}}};
eq((await collectFreeNewsSources({universe:["AAPL"],prior:corruptSource,fetchImpl:mockFetch,now})).events.length,1);
eq((await collectFreeNewsSources({universe:["AAPL"],prior:{...collected,policyVersion:0},fetchImpl:mockFetch,now})).sources[ir.id].status,"ok","policy change must invalidate cached labels");
const outage=await collectFreeNewsSources({universe:["AAPL"],prior:collected,fetchImpl:async()=>{throw new Error("offline");},now:new Date(nowMs+2*3600000)});
eq(outage.sources[ir.id].status,"error");eq(outage.events[0].sourceStatus,"carried");eq(outage.events[0].publishedAt,publishedAt);
const notModified=await collectFreeNewsSources({universe:["AAPL"],prior:collected,fetchImpl:async()=>new Response(null,{status:304}),now:new Date(nowMs+2*3600000)});
const recovered=await collectFreeNewsSources({universe:["AAPL"],prior:outage,fetchImpl:async()=>new Response(null,{status:304}),now:new Date(nowMs+4*3600000)});
eq(recovered.sources[ir.id].error,null,"a successful unchanged response must clear the earlier outage error");
eq(notModified.events[0].revisions.length,1);eq(notModified.sources[ir.id].status,"unchanged");
let unmappedRequests=0;
eq((await collectFreeNewsSources({universe:["MRK"],fetchImpl:async()=>{unmappedRequests++;throw Error("must not fetch unmapped stock");},now})).events,[]);
eq(unmappedRequests,0);
const zero=await collectFreeNewsSources({universe:["LLY"],fetchImpl:async url=>url.includes("api.fda.gov")?response('{"error":{"code":"NOT_FOUND"}}',404):response(rss("Company award")),now});
eq(zero.sources["fda-lly"].status,"ok");
const build=await readFile(new URL("./build.mjs",import.meta.url),"utf8");
assert.ok(build.indexOf("const freeNewsPrior")<build.indexOf("const totalChainBytes = await writeChainFiles"));checks++;
assert.ok(build.indexOf("writeFile(resolve(DATA_DIR, NEWS_EVIDENCE_KEY)")>build.indexOf("const totalChainBytes = await writeChainFiles"));checks++;
assert.ok(!build.includes("BACKGROUND KNOWLEDGE for WIDELY-KNOWN"));checks++;
// News scoring and tagging (2026-11-22).
{
  const pub="2026-10-23T18:00:00.000Z";
  const down={symbol:"ACME",movePct:-6,rvol:2,marketMovePct:-5.5};
  const real={symbol:"ACME",movePct:-12,rvol:2,marketMovePct:-5.5};
  const a=classifyNewsHeadline({title:"Acme cuts annual outlook as demand slows",publishedAt:pub,reaction:down},now);
  const b=classifyNewsHeadline({title:"Acme cuts annual outlook as demand slows",publishedAt:pub,reaction:real},now);
  eq(b.impactScore-a.impactScore,8,"the tape bonus reads the move beyond the market's");
  eq(a.category,"earnings","a guidance cut is an earnings story");
  for(const t of ["Global Widget Platform Market Report 2026: Forecast to 2030 | 13.9% CAGR as Acme Scales","Acme's Outlook, and Who Could Dethrone It?"])eq(classifyNewsHeadline({title:t,publishedAt:pub},now).category==="earnings",false,`not earnings: ${t}`);
  for(const t of ["Acme (ACME) Up 2.2% Since Last Earnings Report: Can It Continue?","Acme (ACME) Q1 2027 Earnings Call Transcript","Earnings Calendar and Analysis for This Week","Acme Stock: 3 Catalysts Beyond Nvidia Earnings","Buy Acme Now: a $115 Billion Giant at 18.5x Forward Earnings"])eq(classifyNewsHeadline({title:t,publishedAt:pub,sources:["Reuters"]},now).impact==="high",false,`recap is not high: ${t}`);
  eq(classifyNewsHeadline({title:"Acme Q1 earnings beat estimates on cloud growth",publishedAt:pub,sources:["Reuters"]},now).impact,"high","a result still reaches high");
  const sectors={SPY:"ETF",ACME:"Software",BETA:"Semis"};
  const aboutSymbol=(t,s)=>s==="ACME"?/acme/i.test(t):s==="BETA"?/beta corp/i.test(t):null;
  const namedSymbols=t=>["ACME","BETA"].filter(s=>aboutSymbol(t,s));
  const f=buildNewsFeedPayload({now,sectors,aboutSymbol,namedSymbols,tickerHeadlines:[
    {symbol:"SPY",title:"Beta Corp defrauded shareholders, lawsuit says",publisher:"Reuters",publishedAt:pub},
    {symbol:"ACME",title:"Beta Corp falls on China risk; Gamma tumbles on guidance",publisher:"Yahoo Finance",publishedAt:pub},
    {symbol:"ACME",title:"Industry roundup for the week ahead in software",publisher:"Yahoo Finance",publishedAt:pub},
    {symbol:"SPY",title:"SPY options traders brace for the Fed decision",publisher:"Reuters",publishedAt:pub},
  ]});
  const by=t=>f.items.find(i=>i.title.startsWith(t));
  eq(by("Beta Corp defrauded").symbols,["BETA"],"a fund tag moves to the company the title names");
  eq(by("Beta Corp falls").symbols,["BETA"],"a stock tag moves to the company the title names");
  eq([by("Industry roundup").scope,by("Industry roundup").symbols],["market",["ACME"]],"a title naming no covered company goes to the market desk");
  eq(by("SPY options").symbols,["SPY"],"a fund named in the title keeps its tag");
  const d=buildNewsFeedPayload({now,tickerHeadlines:[
    {symbol:"ACME",title:"Acme Stock: 3 Catalysts Set to Boost the Widget Maker Beyond Rival Earnings",publisher:"Barron's",publishedAt:pub},
    {symbol:"ACME",title:"3 Catalysts Set to Boost Acme Stock, Beyond Strong Widget Earnings",publisher:"Yahoo Finance",publishedAt:pub},
    {symbol:"ACME",title:"Acme shares fall as report of an accounting probe adds to pressure",publisher:"Yahoo Finance",publishedAt:pub},
  ]});
  eq(d.items.length,2,"a reworded copy of one article folds into one row");
  eq(d.items.find(i=>/Catalysts/.test(i.title)).sources.sort(),["Barron's","Yahoo Finance"],"the folded row keeps both sources");
}
console.log(`news pipeline: ${checks} checks passed`);

// SEC 8-K filing news (lib/sec-filing-news.mjs) rides the same test:news run.
await import("./sec-filing-news-smoke.mjs");
