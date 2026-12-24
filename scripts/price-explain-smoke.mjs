// Smoke test for lib/price-explain.mjs (the Valuation lab's "Why it trades
// here" breakdown) and the valuation-input fixes of 2026-12-01 (share class,
// build-out cash margin, one-off EPS swings, peer P/E for profitable names).
// Offline, made-up data shaped like the build's. Run:
//   node scripts/price-explain-smoke.mjs
import { buildPriceExplain, explainHoles, returnAttribution, closesOf, NOT_COLLECTED, PRICE_EXPLAIN_VERSION } from "../lib/price-explain.mjs";
import { valuationRow, valuationLabFactory, cashIntensity, epsGrowthNextYear } from "../lib/valuation-lab.mjs";
import { valuationUmbrellaFactory, umbrellaExposure } from "../lib/valuation-umbrella.mjs";

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.error(`FAIL: ${msg}`); } };

// Seeded random walk.
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const gauss = () => { const u = Math.max(rnd(), 1e-9), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const N = 320;
const dates = [];
{ let t = Date.parse("2025-08-01T00:00:00Z"); while (dates.length < N) { const d = new Date(t); if (d.getUTCDay() % 6) dates.push(d.toISOString().slice(0, 10)); t += 86400000; } }
const mkt = [], grp = [];
for (let i = 0; i < N; i++) { mkt.push(gauss() * 0.01); grp.push(gauss() * 0.008); }
const series = (beta, gload, idio, start) => { const c = [start]; for (let i = 1; i < N; i++) c.push(c[i - 1] * (1 + beta * mkt[i] + gload * grp[i] + gauss() * idio)); return c; };
const bars = (c) => c.map((x, i) => ({ t: dates[i], c: Math.round(x * 100) / 100 }));
const spyC = series(1, 0, 0, 500);
const stockC = series(1.2, 1, 0.012, 250);
const peerCs = [series(1.1, 1, 0.01, 100), series(0.9, 1, 0.01, 80), series(1.3, 1, 0.01, 60)];
const spy = { _bars: bars(spyC) };
const peers = peerCs.map((c) => ({ data: { _bars: bars(c) } }));

// Closes and the return split.
ok(closesOf(spy).length === N, "closesOf reads _bars");
ok(closesOf({ priceSeries: { t: dates.slice(0, 3), c: [1, 2, 3] } }).length === 3, "closesOf reads priceSeries");
const stockData0 = { _bars: bars(stockC) };
const at = returnAttribution({ data: stockData0, spy, peers, lastReportDate: dates[N - 30], groupLabel: "Test group" });
ok(at && Math.abs(at.beta - 1.2) < 0.15, `beta near 1.2 (got ${at?.beta})`);
ok(at.groupLoad > 0.5, `group load positive (got ${at.groupLoad})`);
ok(at.windows.length === 5, "five windows incl. since-report and 1y");
for (const w of at.windows) ok(Math.abs(w.market + w.group + w.specific - w.stock) < 0.25, `parts add to the move (${w.key})`);
const vsum = at.variance.market + at.variance.group + at.variance.specific;
ok(Math.abs(vsum - 100) < 0.5, "variance shares add to 100");
ok(returnAttribution({ data: { _bars: bars(stockC).slice(0, 10) }, spy }) === null, "too few bars = null");

// The valuation fixes.
const f = {
  name: "Testco", marketCap: 3.6e12, trailingPE: 15.4, forwardPE: 19.3, profitMargin: 50, operatingMargin: 33.3, grossMargin: 60, returnOnEquity: 44,
  revenueGrowthYoy: 24.7, earningsGrowthYoy: -25, debtToEquity: 22, freeCashFlow: -1.1e9, operatingCashFlow: 1.8e11, totalCash: 2.65e11, totalDebt: 1.5e11,
  financialCurrency: "USD", revenue: 4.71e11, dividendYield: 0.32, beta: 1.2, targetMeanPrice: 394, targetHighPrice: 500, targetLowPrice: 300, numberOfAnalystOpinions: 54,
  growthEstimateCurY: 19.1, sharesOutstanding: 5.89e9,
  epsRevisions: { yPath: { current: 19.54 }, y: { up30: 2, down30: 9 } }, fyEpsRevision: { pct30: -0.8, pct90: -5.2 },
  revenueHistory: [["2025-06-30", 96.4], ["2025-09-30", 102.3], ["2025-12-31", 113.8], ["2026-03-31", 109.9], ["2026-06-30", 119.8], ["2026-09-30", 127.6]].map(([date, v]) => ({ date, value: v * 1e9 })),
  netIncomeHistory: [["2025-06-30", 28.2], ["2025-09-30", 35], ["2025-12-31", 34.5], ["2026-03-31", 62.6], ["2026-06-30", 112.2], ["2026-09-30", 26.5]].map(([date, v]) => ({ date, value: v * 1e9 })),
  fcfHistory: [["2025-06-30", 5.3], ["2025-09-30", 24.5], ["2025-12-31", 24.6], ["2026-03-31", 10.1], ["2026-06-30", -5.9], ["2026-09-30", -9.1]].map(([date, v]) => ({ date, value: v * 1e9 })),
  capexHistory: [["2025-06-30", 22.4], ["2025-09-30", 24], ["2025-12-31", 27.9], ["2026-03-31", 35.7], ["2026-06-30", 44.9], ["2026-09-30", 51.4]].map(([date, v]) => ({ date, value: v * 1e9 })),
  operatingCashFlowHistory: [["2025-06-30", 27.7], ["2025-09-30", 48.4], ["2025-12-31", 52.4], ["2026-03-31", 45.8], ["2026-06-30", 39.1], ["2026-09-30", 42.3]].map(([date, v]) => ({ date, value: v * 1e9 })),
  epsForwardEstimates: [{ date: "2027-12-31", period: "+1y", value: 14.9 }], revenueForwardEstimates: [{ date: "2027-12-31", period: "+1y", value: 6.36e11 }], revenueEstimateCurY: 5.0e11,
  fiftyTwoWeekHigh: 349, fiftyTwoWeekLow: 160,
  shortInterest: { percentFloat: 1.2, daysToCover: 1.8, changePct: 8, settlementDate: "2026-11-14" },
  analystRevisions: { upgrades: 1, downgrades: 2, net: -1, windowDays: 90, latest: { firm: "Some Bank", action: "down", fromGrade: "Buy", toGrade: "Hold", date: "2026-11-20" } },
};
const spot = 295.16;
// Cash intensity and EPS growth helpers.
const ci = cashIntensity(f);
ok(ci && ci.capexIntensity > ci.capexIntensityPrior + 4, "capex intensity rose");
ok(Math.abs(epsGrowthNextYear(f) - (14.9 / 19.54 - 1) * 100) < 0.2, "next-year EPS growth from +1y vs this year");
const band = { peers: { label: "Test group", n: 4, members: ["P1", "P2", "P3"] }, fpe: { value: 19.3, peers: { median: 20.1 }, own: { median: 18.7, days: 32, pct: 68 } }, evs: { value: 7.5, peers: { median: 10 }, own: { median: 7.3, days: 32 } }, ps: { value: 7.7, peers: { median: 10.2 }, own: { median: 7.5, days: 32 } } };
const row = valuationRow({ sym: "TEST", data: { spot, fundamentals: f }, sectorLabel: "Internet", band, market: { tenY: 4.9, recessionOdds: 27 }, peerPeg: 1 });
ok(row.facts.sharesSource && /market value/.test(row.facts.sharesSource), "share count switched to market value / price when classes differ");
ok(Math.abs(row.facts.shares - 3.6e12 / spot) / row.facts.shares < 0.01, "shares = market cap / price");
const lab = valuationLabFactory();
const def = lab.defaults(row);
ok(def.inputs.marginDrift >= 1 && /investment phase/.test(def.sources.marginDrift || ""), "investment-phase margin drift set");
ok(/one-off/.test(def.sources.epsGrowth || ""), "EPS growth source names the one-off swing");
{
  // This year's growth is the outlier (a one-off gain): the middle wins.
  const fx = { ...f, growthEstimateCurY: 60, epsForwardEstimates: [{ date: "2027-12-31", period: "+1y", value: 19.54 * 1.05 }], revenueGrowthYoy: 15, revenueForwardEstimates: [] };
  const dx = lab.defaults(valuationRow({ sym: "TX", data: { spot, fundamentals: fx }, band }));
  ok(Math.abs(dx.inputs.epsGrowth - 15) < 0.6, `one-off year replaced by the middle (got ${dx.inputs.epsGrowth})`);
}
const a = lab.analyze(row, def.inputs);
ok(/forward P\/E only/.test(a.result.methods.peers.rule || "") && a.result.methods.peers.parts.filter((x) => x.counted).length === 1, "profitable name valued on peer forward P/E only");

// Same-share-count rows stay on Yahoo's count.
const row2 = valuationRow({ sym: "T2", data: { spot: 100, fundamentals: { ...f, marketCap: 5.89e9 * 100 } }, band });
ok(!/market value/.test(row2.facts.sharesSource || ""), "matching share counts keep the reported count");

// The umbrella on the row.
row.umbrella = umbrellaExposure({ row, ctx: { pricedPts: 0.3, aiStage: { id: "late", label: "Late boom" } }, credit: { role: "spender", roleLabel: "Spender" } });
const U = valuationUmbrellaFactory(lab);

// The full breakdown.
const lastRep = dates[N - 30];
const data = {
  ...stockData0, spot,
  fundamentals: f,
  technicals: { rsi: 58, rsi5d: 66, asOfClose: spot, sma: { sma20: 280, sma50: 300, sma100: 310, sma200: 260 }, sr: { s20: 270, r20: 302, s50: 255, r50: 320, s100: 240, r100: 349, s200: 200, r200: 349 }, macd: { hist: 1.2 }, volRegime: { rv30: 0.42, rv30Pctile: 90 }, volume: { rvol: 2.1, priceMove1dPct: 7.1, conviction: "high" } },
  ivRank: { iv: 0.36, pctile: 70 },
  ivSurface: { skew25: 0.06, skewZ: 1.8, termSlope: 0.01, termZ: 0.4 },
  oiTrackerRow: { spot, callWall: { strike: 300, oi: 41000, expSec: Date.parse("2026-12-05") / 1000 }, putWall: { strike: 280, oi: 30000, expSec: Date.parse("2026-12-05") / 1000 }, cpRatio: 1.4, score: 2, scannedAt: "2026-12-01T13:30:00Z" },
  signedFlow: { balance: 0.42, bullUsd: 3.2e7, bearUsd: 1.1e7, contracts: 12, opened: 7, flags: 15 },
  news: { paragraph: "Shares jumped after reports that a large customer will buy its chips; investors also weighed heavier spending.", sentiment: "bullish", builtAt: "2026-12-01T14:00:00Z", headlines: [{ publisher: "Yahoo" }, { publisher: "Reuters" }] },
  social: { msgCount24h: 900, bullishPct: 61, bearishPct: 22, trend: "rising", sources: { stocktwits: 1 } },
  earningsHx: { events: [{ date: lastRep, epsActual: 2.1, epsEstimate: 2.3, surprisePct: -8.7, movePct: -0.061, gapPct: -0.04, closeBefore: stockC[N - 31], revenueActual: 1.276e11, impliedMovePct: 0.07, guidance: "held" }], next: { date: "2027-02-03" } },
};
const grade = { side: "call", pillars: { narrative: { signals: [{ key: "sectorNarrative", available: true, score: 1, value: "AI chips and data centers" }] } }, timing: { call: { headline: "Wait for a pullback toward the 20-day.", state: "wait" } } };
const crowd = { shortPct: 41.2, shortAvg20Pct: 38, shortZ20: 1.1, shortDate: "2026-11-28", redditRank: 9, redditMentions: 120, redditVsAvg7: 2.4, wikiRatio30: 1.3 };
const odds = { asOf: "2026-12-01", contracts: [{ title: "Will Testco be the largest company by Dec 31?", p: 14, ch7: 5 }] };
const callBrief = { quarter: "Q3 2026", callDate: lastRep, headline: "Cloud backlog doubled; capex outlook raised again", mgmtTone: "confident", analystTone: "probing on returns" };
const f13 = { period: "Q3 2026", periodEndIso: "2026-09-30", perFirm: { "Fund A": { topBought: [{ ticker: "TEST", shareChange: 2e6, valueChange: 5e8, isNew: false }] }, "Fund B": { topSold: [{ ticker: "TEST", shareChange: -1e6, valueChange: -2e8, isExit: false }] } }, insiderTransactions: { lookbackDays: 60, transactions: [{ symbol: "TEST", direction: "sell", openMarket: true, value: 4e6, ownerName: "A Director", transactionDate: "2026-11-10" }] } };
row.news = [{ type: "guidance", label: "Guidance", at: "2026-11-25T12:00:00Z", detail: "Raised its capital spending outlook", priced: { state: "partly", afterSpyPct: 2.1 } }];

const ex = buildPriceExplain({ row, lab, U, data, spy, peers, grade, crowd, odds, callBrief, f13, aiStage: { id: "late", label: "Late boom" }, nowMs: Date.parse("2026-12-01T18:00:00Z") });
ok(ex && ex.v === PRICE_EXPLAIN_VERSION, "breakdown built");
ok(ex.attribution && ex.attribution.windows.some((w) => w.key === "report"), "attribution has a since-report window");
for (const k of ["fundamental", "mechanical", "technical", "narrative"]) {
  const L = ex.lenses[k];
  ok(L && L.factors.length >= 3, `${k}: at least three factors (got ${L?.factors.length})`);
  ok(["supports", "weighs", "mixed", "neutral"].includes(L.stance), `${k}: stance set`);
  ok(L.coverage && L.coverage.of > 0 && L.coverage.have <= L.coverage.of, `${k}: coverage counted`);
  ok(Array.isArray(L.blind), `${k}: blind spots listed`);
  for (const x of L.factors) {
    ok(["up", "down", "mixed", "context"].includes(x.pull), `${k}.${x.key}: pull valid`);
    ok(typeof x.text === "string" && x.text.length > 20, `${k}.${x.key}: has a reading`);
    ok(!/undefined|NaN|\[object/.test(`${x.text} ${x.evidence || ""}`), `${k}.${x.key}: no undefined/NaN in text (${x.text.slice(0, 120)})`);
  }
}
const keys = (k) => ex.lenses[k].factors.map((x) => x.key);
ok(keys("narrative").includes("news") && keys("narrative").includes("report") && keys("narrative").includes("call") && keys("narrative").includes("crowd") && keys("narrative").includes("odds") && keys("narrative").includes("story"), `narrative reads news, the report, the call, crowd, odds and the story (got ${keys("narrative")})`);
ok(keys("mechanical").includes("options") && keys("mechanical").includes("oi") && keys("mechanical").includes("flow") && keys("mechanical").includes("short") && keys("mechanical").includes("f13") && keys("mechanical").includes("insiders"), `mechanical reads options, OI, flow, shorts, 13F, insiders (got ${keys("mechanical")})`);
ok(keys("fundamental").includes("implied") && keys("fundamental").includes("quality") && keys("fundamental").includes("worry"), `fundamental reads the implied path, quality and the umbrella (got ${keys("fundamental")})`);
ok(ex.lenses.fundamental.factors.find((x) => x.key === "quality").pull === "down", "capex surge weighs on quality");
ok(ex.lenses.mechanical.factors.find((x) => x.key === "options").pull === "down", "rich put skew weighs");
ok(ex.lenses.narrative.factors.find((x) => x.key === "news").pull === "up", "bullish news read holds it up");
ok(/sells|uses|borrows|pays/.test(ex.lenses.narrative.factors.find((x) => x.key === "story").text), "story names the build-out role in words");
ok(ex.summary.length >= 3 && ex.summary.every((s) => typeof s === "string" && !/undefined|NaN/.test(s)), "summary lines written");
ok(JSON.stringify(ex).length < 40000, `breakdown stays small (${JSON.stringify(ex).length} bytes)`);

// A bare stock: no news, no options, no crowd. Still explains, lists holes.
const bare = buildPriceExplain({ row, lab, U: null, data: { _bars: bars(stockC), fundamentals: {} }, spy, peers: [], nowMs: Date.now() });
ok(bare && bare.lenses.narrative.coverage.have < bare.lenses.narrative.coverage.of, "bare stock shows missing narrative inputs");
ok(bare.lenses.narrative.blind.some((b) => /No news read/.test(b)), "bare stock: no-news hole named");
// No option flow direction, for three different reasons: said as they are.
{
  const none = { balance: 0, bullUsd: 0, bearUsd: 0, n: 0, contracts: 0, src: "trades" };
  const hole = (signedFlow) => buildPriceExplain({ row, lab, U: null, data: { _bars: bars(stockC), fundamentals: {}, signedFlow }, spy, peers: [], nowMs: Date.now() }).lenses.mechanical;
  const said = (L) => L.blind.filter((b) => /option print/i.test(b));
  ok(said(hole(null)).length === 1 && /No unusual option prints flagged/.test(said(hole(null))[0]), "no flags at all");
  ok(said(hole({ ...none, unread: 2, even: 1 })).length === 1 && /still waiting for their trades/.test(said(hole({ ...none, unread: 2, even: 1 }))[0]), "flags whose trades are not read yet");
  const even = hole({ ...none, unread: 0, even: 3 });
  ok(said(even).length === 1 && /none had a clear side/.test(said(even)[0]) && even.coverage.missing.includes("Signed options flow"), "flags read, none with a clear side");
}

// Site-wide holes.
const holes = explainHoles({ TEST: { explain: ex }, BARE: { explain: bare }, NONE: {} });
ok(holes.names === 2, "holes count names with a breakdown");
ok(holes.missing.narrative && holes.missing.narrative["News read"] === 1, "holes count the missing news read");
ok(NOT_COLLECTED.length >= 12 && NOT_COLLECTED.every((x) => x.lens && x.what && x.why && x.free), "not-collected list complete");
ok(buildPriceExplain({ row: null, lab, data }) === null, "no row = null");
{
  const c = buildPriceExplain({ row, lab, data, spy, peers, credit: { rating: "BB+", outlook: "negative", spreadBp: 410, spreadChg30dBp: 120, spreadPctile: 95, asOf: "2026-11-30", source: "test" }, nowMs: Date.now() });
  const cf = c.lenses.fundamental.factors.find((x) => x.key === "credit");
  ok(cf && cf.pull === "down" && /410 basis points/.test(cf.text) && /up 120/.test(cf.text), "a fast-widening spread weighs on the price");
  ok(ex.lenses.fundamental.blind.some((b) => /bond spread/.test(b)) && ex.lenses.fundamental.coverage.missing.includes("Company bond spread and rating"), "no credit feed = a named hole");
}

// Audit fixes (2026-12-01).
{
  // Group part is the peers' move beyond their own market beta: a high-beta
  // group riding a market rally is market, not group.
  const hiPeers = [series(1.6, 0, 0.004, 50), series(1.5, 0, 0.004, 70), series(1.7, 0, 0.004, 90)].map((c) => ({ data: { _bars: bars(c) } }));
  const pure = returnAttribution({ data: { _bars: bars(series(1.0, 0, 0.004, 40)) }, spy, peers: hiPeers });
  const m1 = pure.windows.find((w) => w.key === "3m");
  ok(Math.abs(m1.group) < Math.max(1, Math.abs(m1.market) * 0.2), `high-beta peers do not show up as group move (group ${m1.group}, market ${m1.market})`);
  // A before-the-open report starts from the close before the report date.
  const amAt = returnAttribution({ data: stockData0, spy, peers, lastReportDate: dates[N - 30], lastReportSession: "AM" });
  const pmAt = returnAttribution({ data: stockData0, spy, peers, lastReportDate: dates[N - 30], lastReportSession: "PM" });
  const amW = amAt.windows.find((w) => w.key === "report"), pmW = pmAt.windows.find((w) => w.key === "report");
  const expAm = (stockC[N - 1] / stockC[N - 31] - 1) * 100, expPm = (stockC[N - 1] / stockC[N - 30] - 1) * 100;
  ok(Math.abs(amW.stock - expAm) < 0.2 && Math.abs(pmW.stock - expPm) < 0.2, `AM report counts the reaction day (am ${amW.stock} vs ${expAm.toFixed(1)}, pm ${pmW.stock} vs ${expPm.toFixed(1)})`);
  // Webull backup targets never reach the text.
  const wRow = { ...row, street: { mean: 999, low: 900, high: 1100, n: 5, source: "webull-backup" } };
  const wx = buildPriceExplain({ row: wRow, lab, data, spy, peers, nowMs: Date.now() });
  ok(!wx.lenses.fundamental.factors.some((x) => x.key === "street") && !/999|1,100/.test(JSON.stringify(wx)), "a Webull backup target is left out of the breakdown");
  // Gamma, news volume, cp ratio under 1, negative funding, missing percentiles.
  const d2 = { ...data, ivRank: { iv: 0.36 }, technicals: { ...data.technicals, volRegime: { rv30: 0.42 } }, oiTrackerRow: { ...data.oiTrackerRow, cpRatio: 0.5 } };
  const g = { net: -4.2e8, flip: 305, callWall: { strike: 310 }, putWall: { strike: 270 } };
  const nx = buildPriceExplain({ row, lab, data: d2, spy, peers, crowd: { perpFundingAnnualPct: -22, perpVsClosePct: -0.4, perpOiUsd: 2e7 }, gex: g, newsVol: { vol24: 18, base: 6, ratio: 3, ntn: -1.2, src: "own" }, nowMs: Date.now() });
  const gf = nx.lenses.mechanical.factors.find((x) => x.key === "gamma");
  ok(gf && /negative/.test(gf.text) && gf.pull === "context" && !nx.lenses.mechanical.blind.some((b) => /Dealer gamma/.test(b)), "gamma read from the saved chain, as context");
  const nv = nx.lenses.narrative.factors.find((x) => x.key === "newsvol");
  ok(nv && /3x its normal/.test(nv.text) && /more negative/.test(nv.text), "news volume against its normal read");
  ok(/Put open interest is 2x call/.test(nx.lenses.mechanical.factors.find((x) => x.key === "oi").text), "cp ratio under 1 says puts outnumber");
  ok(/shorts pay 22/.test(nx.lenses.mechanical.factors.find((x) => x.key === "perp").text), "negative funding: shorts pay");
  ok(!/0th percentile|nullth|undefinedth/.test(JSON.stringify(nx)), "no fake 0th percentile");
  const dark = buildPriceExplain({ row, lab, data, spy, peers, ats: { darkPoolPct: 13.6, priorDarkPoolPct: 12.94, weekStartDate: "2026-11-30", publishedDate: "2026-12-14", atsVolume: 1.2e8 }, nowMs: Date.now() }).lenses.mechanical;
  const df = dark.factors.find((x) => x.key === "ats");
  ok(df && df.pull === "context" && /13\.6% of its volume in the week of 2026-11-30, against 12\.9% the week before/.test(df.text) && !dark.coverage.missing.includes("Dark-pool share of volume") && !dark.blind.some((b) => /not yet read|No dark-pool share/.test(b)), "the FINRA dark-pool share is shown, as context");
  ok(ex.lenses.mechanical.coverage.missing.includes("Dark-pool share of volume") && ex.lenses.mechanical.blind.some((b) => /No dark-pool share/.test(b)), "no FINRA row = a named hole");
  ok(!NOT_COLLECTED.some((x) => /dark pool/i.test(x.what)), "dark-pool volume is no longer listed as not collected");
  ok(!NOT_COLLECTED.some((x) => /gamma|News volume against/.test(x.what)), "gamma and news volume are no longer listed as not collected");
  ok(!/GOOGL|META|SpaceX/.test(JSON.stringify(NOT_COLLECTED)), "no named stock in the static holes list");
  // RSI extremes are context, not a vote.
  const hot = buildPriceExplain({ row, lab, data: { ...data, technicals: { ...data.technicals, rsi: 78 } }, spy, peers, nowMs: Date.now() });
  ok(hot.lenses.technical.factors.find((x) => x.key === "momentum").pull === "context", "overbought RSI is context");
  // Short interest rise on a tiny short base is context.
  const lowSi = buildPriceExplain({ row, lab, data: { ...data, fundamentals: { ...f, shortInterest: { percentFloat: 0.8, changePct: 12 } } }, spy, peers, nowMs: Date.now() });
  ok(lowSi.lenses.mechanical.factors.find((x) => x.key === "short").pull === "context", "short rise on a tiny base is context");
}

if (process.env.SHOW) { console.log(ex.summary.join("\n")); for (const [k, L] of Object.entries(ex.lenses)) { console.log(`\n== ${L.label}: ${L.stance} (${L.coverage.have}/${L.coverage.of})`); for (const x of L.factors) console.log(`- [${x.pull}] ${x.label}: ${x.text}`); for (const b of L.blind) console.log(`  hole: ${b}`); } }
console.log(`price-explain-smoke: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
