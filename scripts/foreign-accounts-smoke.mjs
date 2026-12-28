#!/usr/bin/env node
// Foreign companies' accounts in US dollars (lib/foreign-accounts.mjs,
// 2027-01-05). Offline.  node scripts/foreign-accounts-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  accountsInDollars, reportedAccounts, reportedCurrency, rateOn, convertForeignAccounts, historyInDollars, pointInDollars, reportedPoint,
  foreignAccountsOn, FOREIGN_MONEY_KEYS, FOREIGN_ACCOUNTS_VERSION, FOREIGN_RATE_MAX_DAYS,
} from "../lib/foreign-accounts.mjs";
import { evToSales, currentMetrics, historyMetrics } from "../lib/valuation-band.mjs";
import { valuationRow, valuationLabFactory } from "../lib/valuation-lab.mjs";
import { companyGuide } from "../lib/expectations-gap.mjs";
import { mertonCredit } from "../lib/history-rhymes.mjs";
import { quantValuesOf, fundFactor } from "../lib/labs/factors.mjs";
import { retainCompanyHistory } from "../lib/company-research.mjs";
import { buildInvestmentPerspective } from "../lib/investment-perspective.mjs";
import { archiveEstimates } from "../lib/estimate-history.mjs";
import { archiveConsensus } from "../lib/earnings-forecast-lab.mjs";

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`ok - ${name}`); };
const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a / b - 1) <= tol, `${a} is not ${b}`);
const Q = (vs) => ["2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"].map((date, i) => ({ date, value: vs[i] }));

// Yahoo's figures for Taiwan Semiconductor on Dec 24, 2026: accounts in Taiwan
// dollars beside a market value and a price in US dollars.
const TSM = Object.freeze({
  name: "Taiwan Semiconductor", quoteType: "EQUITY", financialCurrency: "TWD", marketCap: 1805463060480, trailingPE: 22.5606, forwardPE: 14.8609, pegRatio: 0.66,
  priceToBook: 66.8655, priceToSales: 0.36512, debtToEquity: 15.188, returnOnEquity: 41.86, profitMargin: 51.116, operatingMargin: 57.961, revenueGrowthYoy: 50.9, payoutRatio: 24.46, beta: 1.236,
  revenue: 4944817553408, freeCashFlow: 1042594725888, operatingCashFlow: 3127625383936, totalCash: 4016968302592, totalDebt: 1069741834240,
  targetMeanPrice: 592.093, targetLowPrice: 440, targetHighPrice: 1000, revenueEstimateCurQ: 1711868195920, revenueEstimateCurY: 5589903689440, growthEstimateCurY: 64.36,
  revenueHistory: Q([933791869000, 989918318000, 1046090449000, 1134103440000, 1270380250000, 1494243284000]), netIncomeHistory: Q([398273102000, 452301407000, 485465363000, 572479752000, 706561938000, 763064422000]),
  fcfHistory: Q([199838000000, 138385742000, 364041064000, 347270237000, 274969894000, 471303088000]), grossProfitHistory: [], operatingCostsHistory: [], stockPayHistory: [], capexHistory: Q([297226000000, 288443339000, 361467698000, 351706028000, 508395083000, 448472395000]),
  operatingCashFlowHistory: Q([497064000000, 426829081000, 725508762000, 698976265000, 783364977000, 919775483000]),
  stockPay: { asOf: "2026-09-30", ttm: 513361000, fcfTtm: 1457584283000, fcfAfter: 1457070922000, pctRevenue: 0, pctFcf: 0 },
  capitalAllocation: { asOf: "2026-09-30", quarters: 4, buybackTtm: null, dividendsTtm: 570516285000, capexTtm: 1670041204000, debtRepayTtm: 81746563000 },
  annualEstimates: { y: { end: "2026-12-31", eps: 17.5043, epsYearAgo: 10.65, rev: 5589903689440, revLow: 5157000000000, revHigh: 5771003463000, revYearAgo: 3809054000000 }, n: { end: "2027-12-31", eps: 23.4245, epsYearAgo: 17.5043, rev: 7720999411120, revLow: 6879000000000, revHigh: 8534416432000, revYearAgo: 5589903689440 } },
  epsForwardEstimates: [{ date: "2027-12-31", period: "+1y", value: 23.4245 }], revenueForwardEstimates: [{ date: "2027-12-31", period: "+1y", value: 7720999411120 }],
  segments: { asOf: "2025-12-31", unit: "TWD", rows: [{ name: "Wafer", value: 3e12 }] },
});
const RATE = 33.14, AT = { rate: RATE, rateDate: "2026-12-18" };
const USD = Object.freeze({ financialCurrency: "USD", revenue: 361808003072, marketCap: 3403919917056, totalDebt: 38712999936, priceToSales: 9.41, priceToBook: 12.8, debtToEquity: 14.517, revenueHistory: Q([1, 2, 3, 4, 5, 6]) });

await test("every money figure is divided by one rate; growth, margins and per-share figures stay", () => {
  const f = accountsInDollars(TSM, AT);
  for (const k of ["revenue", "freeCashFlow", "operatingCashFlow", "totalCash", "totalDebt", "revenueEstimateCurQ", "revenueEstimateCurY"]) assert.equal(f[k], Math.round(TSM[k] / RATE), k);
  for (const k of ["revenueHistory", "netIncomeHistory", "fcfHistory", "capexHistory", "operatingCashFlowHistory", "revenueForwardEstimates"]) assert.deepEqual(f[k].map((r) => r.value), TSM[k].map((r) => Math.round(r.value / RATE)), k);
  assert.deepEqual([f.revenueForwardEstimates[0].period, f.revenueHistory[0].date], ["+1y", "2025-06-30"]);
  assert.equal(f.stockPay.fcfAfter, Math.round(TSM.stockPay.fcfAfter / RATE)); assert.equal(f.stockPay.pctRevenue, 0);
  assert.equal(f.capitalAllocation.dividendsTtm, Math.round(570516285000 / RATE)); assert.equal(f.capitalAllocation.buybackTtm, null, "no figure stays no figure, never zero"); assert.equal(f.capitalAllocation.quarters, 4);
  assert.equal(f.annualEstimates.n.rev, Math.round(7720999411120 / RATE)); assert.equal(f.annualEstimates.n.eps, 23.4245, "estimates per share are not money here");
  for (const y of ["y", "n"]) for (const k of ["revLow", "revHigh", "revYearAgo"]) assert.equal(f.annualEstimates[y][k], Math.round(TSM.annualEstimates[y][k] / RATE), `${y}.${k}`);
  for (const k of ["marketCap", "trailingPE", "forwardPE", "pegRatio", "debtToEquity", "returnOnEquity", "profitMargin", "operatingMargin", "revenueGrowthYoy", "payoutRatio", "targetMeanPrice", "epsForwardEstimates"]) assert.deepEqual(f[k], TSM[k], k);
  near(f.revenueHistory[5].value / f.revenueHistory[1].value, TSM.revenueHistory[5].value / TSM.revenueHistory[1].value, 1e-9);
  assert.equal(f.financialCurrency, "USD"); assert.deepEqual({ ...f.reported, figures: 0 }, { currency: "TWD", rate: RATE, rateDate: "2026-12-18", figures: 0 });
});

await test("the ratios that mixed two currencies are rebuilt", () => {
  const f = accountsInDollars(TSM, AT);
  near(f.priceToSales, 1805463060480 / (4944817553408 / RATE)); near(f.priceToSales, 12.1, 2e-3);
  near(f.priceToBook, 8.49, 2e-3); // Yahoo gave 66.87
  assert.equal(evToSales({ mcap: TSM.marketCap, debt: TSM.totalDebt, cash: TSM.totalCash, rev: TSM.revenue }), null, "the old read: more cash than market value");
  near(currentMetrics(f).evs, 11.5, 2e-3); near(f.totalDebt / f.marketCap, 0.0179, 5e-3);
  // The model default read on debt against market value: 13% to nothing.
  const pd = (x) => mertonCredit({ equity: x.marketCap, debt: x.totalDebt, sigmaE: 0.473, r: 0.04 }).pdPct;
  assert.ok(pd(TSM) > 10 && pd(f) < 1, `${pd(TSM)} then ${pd(f)}`);
  // No debt-to-equity ratio, no book value: left out, never Yahoo's mixed one.
  assert.equal(accountsInDollars({ ...TSM, debtToEquity: null }, AT).priceToBook, null);
});

await test("no rate: the money is blank, never the foreign number, and nothing reads zero", () => {
  const f = accountsInDollars(TSM, {});
  for (const k of ["revenue", "freeCashFlow", "operatingCashFlow", "totalCash", "totalDebt", "stockPay", "capitalAllocation", "annualEstimates", "priceToSales", "priceToBook"]) assert.equal(f[k], null, k);
  assert.deepEqual([f.revenueHistory, f.fcfHistory, f.revenueForwardEstimates], [[], [], []]);
  assert.equal(f.financialCurrency, "USD"); assert.deepEqual([f.reported.currency, f.reported.rate, f.reported.rateDate], ["TWD", null, null]);
  assert.equal(f.operatingMargin, 57.961); assert.equal(currentMetrics(f).evs, null);
  for (const bad of [0, -3, NaN, Infinity, "33"]) assert.equal(accountsInDollars(TSM, { rate: bad }).revenue, null, String(bad));
});

await test("converting twice, restoring and a new rate all start from the reported figures", () => {
  const f = accountsInDollars(TSM, AT);
  assert.deepEqual(reportedAccounts(f), TSM); assert.deepEqual(accountsInDollars(f, AT), f, "a second pass changes nothing");
  assert.equal(accountsInDollars(f, { rate: 30, rateDate: "2026-12-21" }).revenue, Math.round(TSM.revenue / 30), "the new rate, not a rate on a rate");
  assert.deepEqual(reportedAccounts(accountsInDollars(TSM, {})), TSM, "blank figures come back too");
  assert.deepEqual([reportedCurrency(f), reportedCurrency(TSM), reportedCurrency(USD), reportedCurrency({}), reportedCurrency(null)], ["TWD", "TWD", "USD", null, null]);
  assert.deepEqual(Object.keys(f.reported.figures).sort(), FOREIGN_MONEY_KEYS.filter((k) => k in TSM).sort());
  assert.equal(f.segments, TSM.segments, "the SEC segment split carries its own unit");
});

await test("a company that reports in dollars, a fund and an empty block come back as the same object", () => {
  for (const x of [USD, { quoteType: "ETF" }, {}, null, undefined, { financialCurrency: "usd?" }]) { assert.equal(accountsInDollars(x, AT), x); assert.equal(reportedAccounts(x), x); }
});

await test("the rate: the newest close on or before the day, a week old at most, never a bad tick", () => {
  const bars = Array.from({ length: 20 }, (_, i) => ({ t: `2026-12-${String(i + 1).padStart(2, "0")}`, c: 33 + i / 100 }));
  assert.deepEqual(rateOn(bars, "2026-12-20"), { rate: 33.19, date: "2026-12-20" }); assert.deepEqual(rateOn(bars, "2026-12-10"), { rate: 33.09, date: "2026-12-10" });
  assert.deepEqual(rateOn(bars, "2026-12-27"), { rate: 33.19, date: "2026-12-20" }); assert.equal(rateOn(bars, "2026-12-28"), null, `more than ${FOREIGN_RATE_MAX_DAYS} days`);
  assert.equal(rateOn(bars, "2026-11-30"), null); assert.equal(rateOn([], "2026-12-20"), null); assert.equal(rateOn(null, "2026-12-20"), null); assert.equal(rateOn(bars, "today"), null);
  assert.deepEqual(rateOn([...bars, { t: "2026-12-21", c: 0.0303 }], "2026-12-21"), { rate: 33.19, date: "2026-12-20" }, "the rate upside down");
  assert.deepEqual(rateOn([...bars, { t: "2026-12-21", c: null }, { t: "2026-12-22", c: 0 }], "2026-12-22"), { rate: 33.19, date: "2026-12-20" });
});

await test("the build's pass: one request a currency, the last build's rate when it fails, blank after that", async () => {
  const today = "2026-12-18", bars = { TWD: 33.14, EUR: 0.9352 };
  const chains = () => ({ TSM: { spot: 348.11, fundamentals: structuredClone(TSM) }, TS2: { spot: 1, fundamentals: structuredClone(TSM) }, ASML: { spot: 1344.54, fundamentals: { financialCurrency: "EUR", revenue: 39473500160, marketCap: 518209568768 } }, NVDA: { spot: 141.83, fundamentals: USD }, SPY: { spot: 690, fundamentals: { quoteType: "ETF" } }, X: { spot: 2, fundamentals: { financialCurrency: null, revenue: 5e9 } }, Y: null });
  let calls = [];
  const barsOf = async (c) => { calls.push(c); return [{ t: "2026-12-17", c: bars[c] }, { t: "2026-12-18", c: bars[c] }]; };
  const a = chains(), others = JSON.stringify([a.NVDA, a.SPY, a.X]), r = await convertForeignAccounts(a, { today, barsOf });
  assert.deepEqual(calls.sort(), ["EUR", "TWD"]); assert.deepEqual([r.companies, r.converted, r.blank, r.saved, r.noCurrency], [3, 3, 0, 0, 1]);
  assert.equal(a.NVDA.fundamentals, USD, "the same object"); assert.equal(JSON.stringify([a.NVDA, a.SPY, a.X]), others);
  assert.equal(a.TSM.fundamentals.revenue, a.TS2.fundamentals.revenue); assert.equal(a.ASML.fundamentals.revenue, Math.round(39473500160 / 0.9352));
  // The request fails: the last build's rate, up to a week old.
  const down = async () => { throw new Error("429"); };
  const b = chains(), s = await convertForeignAccounts(b, { today, barsOf: down, savedRate: (c) => (c === "TWD" ? { rate: 33, rateDate: "2026-12-14" } : { rate: 0.93, rateDate: "2026-12-01" }) });
  assert.deepEqual([s.converted, s.blank, s.saved], [2, 1, 1]); assert.equal(b.TSM.fundamentals.revenue, Math.round(TSM.revenue / 33)); assert.equal(b.TSM.fundamentals.reported.rateDate, "2026-12-14"); assert.equal(b.ASML.fundamentals.revenue, null);
  // Switched off: as reported, a converted block put back, no request.
  calls = []; const o = await convertForeignAccounts(a, { on: false, today, barsOf });
  assert.deepEqual(a.TSM.fundamentals, TSM); assert.deepEqual([o.companies, o.converted, calls.length], [3, 0, 0]);
  assert.deepEqual([foreignAccountsOn({}), foreignAccountsOn({ FOREIGN_ACCOUNTS_USD: "1" }), foreignAccountsOn({ FOREIGN_ACCOUNTS_USD: "0" }), foreignAccountsOn({ FOREIGN_ACCOUNTS_USD: "off" })], [true, true, false, false]);
  assert.match(FOREIGN_ACCOUNTS_VERSION, /^\d{4}-\d{2}-\d{2}-/);
});

await test("the daily history: each point at its own day's rate, put back when switched off", () => {
  const pt = (date, k = 1) => ({ date, version: 2, pe: 22.56, fpe: 14.86, ps: 0.37, pb: 66.87, de: 15.188, mcap: 1805463060480 * k, rev: TSM.revenue, fcf: TSM.freeCashFlow, debt: TSM.totalDebt, cash: TSM.totalCash });
  const rows = [pt("2026-10-01"), pt("2026-12-10"), pt("2026-12-18")], bars = [{ t: "2026-12-10", c: 32 }, { t: "2026-12-17", c: 33 }];
  const out = historyInDollars(rows, { on: true, currency: "TWD", bars, today: "2026-12-18", rate: RATE });
  assert.deepEqual(out.map((p) => p.fx), [undefined, 32, RATE]); assert.equal(out[1].rev, Math.round(TSM.revenue / 32)); assert.equal(out[0].rev, undefined, "no rate that day: left out"); assert.equal(historyMetrics(out[0]).evs, null); assert.equal(out[0].fpe, 14.86);
  near(historyMetrics(out[2]).ps, 12.1, 2e-3); near(historyMetrics(out[2]).evs, 11.5, 2e-3); near(out[2].pb, 8.49, 2e-3);
  // The next build: a converted point keeps its rate, a blank one tries again.
  const next = historyInDollars(out, { on: true, currency: "TWD", bars: [{ t: "2026-10-01", c: 31 }, { t: "2026-12-10", c: 40 }], today: "2026-12-21", rate: 34 });
  assert.deepEqual(next.map((p) => p.fx), [31, 32, RATE]);
  assert.deepEqual(historyInDollars(next, { on: false }), rows, "switched off: every point as it was"); assert.deepEqual(reportedPoint(pointInDollars(rows[0], { currency: "TWD", rate: 32 })), rows[0]);
  assert.equal(historyInDollars(rows, { on: false }), rows); assert.equal(historyInDollars(rows, { on: true, currency: "USD" }), rows); assert.equal(historyInDollars(rows, { on: true, currency: null }), rows);
});

await test("the Valuation lab's cash-flow method works in one currency; the per-share methods never move", () => {
  const lab = valuationLabFactory(), band = { peers: { n: 11, members: [] }, fpe: { peers: { median: 16.06 } } };
  const row = (f) => valuationRow({ sym: "TSM", data: { spot: 348.11, fundamentals: f }, band, market: { tenY: 5.028 }, peerPeg: 0.565, nowMs: Date.parse("2026-12-24") });
  const value = (r) => lab.compute(r, lab.defaults(r).inputs);
  const old = value(row(TSM)), now = value(row(accountsInDollars(TSM, AT)));
  assert.ok(old.methods.dcf.value > 9000, String(old.methods.dcf.value)); assert.ok(now.methods.dcf.value > 150 && now.methods.dcf.value < 350, String(now.methods.dcf.value));
  for (const k of ["earnings", "peers", "peg", "street"]) assert.equal(now.methods[k].value, old.methods[k].value, `${k} is per share and never moved`);
  assert.match(row(accountsInDollars(TSM, AT)).notes.join(" "), /Reports in TWD: .* converted to dollars at 33\.14 TWD to the dollar \(2026-12-18 close\)/);
  const blank = row(accountsInDollars(TSM, {})); assert.match(blank.notes.join(" "), /no exchange rate was on hand/); assert.equal(value(blank).methods.dcf.value, null); assert.equal(value(blank).methods.earnings.value, now.methods.earnings.value);
  assert.match(row(TSM).notes.join(" "), /may mix currencies/, "switched off: the old note");
  // An EPS estimate in the company's own currency never stands in for dollars.
  const dkk = { ...TSM, financialCurrency: "DKK", forwardPE: null };
  assert.equal(row(accountsInDollars(dkk, { rate: 7 })).facts.forwardEps, null); assert.equal(row({ ...dkk, financialCurrency: "USD" }).facts.forwardEps, 23.4245);
});

await test("a sales guide is read against accounts in its own currency", () => {
  const f = accountsInDollars(TSM, AT), at = (metric, value, period, x = f) => companyGuide({ callDate: "2026-10-15", summary: { guidance: [{ metric, value, period }] } }, x);
  const usd = at("Revenue", "$52.3 billion to $54.3 billion", "Q4 2026"), local = at("Revenue", "NT$1.70 trillion to NT$1.76 trillion", "Q4 2026");
  assert.equal(usd.basis, "next quarter"); near(1 + usd.growthPct / 100, 53.3e9 * RATE / 1046090449000, 1e-3);
  assert.deepEqual([usd.growthPct, usd.on], [68.9, "a year before, in TWD at today's exchange rate"]); assert.deepEqual([local.growthPct, local.on], [65.4, "a year before"]);
  assert.equal(at("Revenue", "$52.3 billion to $54.3 billion", "Q4 2026", TSM)?.growthPct ?? null, null, "the old read found no growth that made sense");
});

await test("the Factor lab's cash-flow yield is there in dollars, and only then", () => {
  const read = (f) => quantValuesOf({ fundamentalsOf: () => f, spotOf: () => 348.11 })("TSM", "fcfPay");
  near(fundFactor("sales", accountsInDollars(TSM, AT)), 1 / 12.1, 2e-3); near(fundFactor("sales", TSM), 1 / 0.36512, 1e-6);
  near(read(accountsInDollars(TSM, AT)), TSM.stockPay.fcfAfter / RATE / TSM.marketCap, 1e-6); assert.equal(read(TSM), null); assert.equal(read(accountsInDollars(TSM, {})), null);
});

await test("what is kept for months stays in the company's own currency, whatever the day's rate", () => {
  const asOf = "2026-12-18T21:00:00Z", chains = (f) => ({ TSM: { fundamentals: f } });
  const kept = (f) => retainCompanyHistory({ chains: chains(f), symbols: ["TSM"], asOf }).observations;
  assert.ok(kept(TSM).TSM.length > 5); assert.ok(kept(TSM).TSM.every((r) => r.currency === "TWD"));
  assert.deepEqual(kept(accountsInDollars(TSM, AT)), kept(TSM)); assert.deepEqual(kept(accountsInDollars(TSM, {})), kept(TSM), "and with no rate at all");
  // The two estimate archives add a row only when an estimate changes: read as
  // reported, a new exchange rate adds none.
  const soon = { ...TSM, revenueForwardEstimates: [{ date: "2026-12-31", period: "0q", value: 1711868195920 }] };
  for (const archive of [archiveEstimates, archiveConsensus]) {
    const a = {}, b = {};
    for (const [day, rate] of [["2026-12-17", 33], ["2026-12-18", 33.14]]) { archive(a, "TSM", soon, day); archive(b, "TSM", reportedAccounts(accountsInDollars(soon, { rate, rateDate: day })), day); }
    assert.equal(a.TSM.length, 1); assert.deepEqual(b, a);
  }
  const src = readFileSync(new URL("./refresh-earnings-forecast.mjs", import.meta.url), "utf8");
  assert.match(src, /archiveEstimates\(state\.estimates,sym,reportedAccounts\(data\?\.fundamentals\)/); assert.match(src, /archiveConsensus\(state\.consensus,c\.symbol,reportedAccounts\(chains\[c\.symbol\]\?\.fundamentals\)/);
});

await test("the investment assessment still leaves foreign reporters out: its per-share accounts are not in dollars", () => {
  const asOf = "2026-12-18T21:00:00Z", why = (f) => buildInvestmentPerspective({ symbol: "NVO", chain: { fundamentals: f }, quote: { usable: true, currency: "USD" }, forecast: { enabled: true, builtAtIso: "2026-12-18T20:00:00Z", companies: [{ symbol: "NVO" }] }, chains: {}, asOf }).missing[0];
  const dkk = { ...TSM, financialCurrency: "DKK" };
  assert.match(why(dkk), /comparable USD per-share/); assert.equal(why(accountsInDollars(dkk, { rate: 7 })), why(dkk)); assert.doesNotMatch(why({ ...dkk, financialCurrency: "USD" }), /comparable USD per-share/);
});

await test("the AI grader is no longer told of a default risk that was a currency", async () => {
  const { crowdGraderLines } = await import("./build.mjs");
  const line = (f) => crowdGraderLines({ sym: "TSM" }, "call", null, { epd: mertonCredit({ equity: f.marketCap, debt: f.totalDebt, sigmaE: 0.473, r: 0.04 })?.pdPct ?? null }).join(" ");
  assert.match(line(TSM), /five-year default chance 13\.\d%/); assert.equal(line(accountsInDollars(TSM, AT)), ""); assert.equal(line(accountsInDollars(TSM, {})), "", "and nothing without a rate");
});

await test("the build converts before anything reads, and logs counts only", () => {
  const src = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  const fetched = src.indexOf("const chains = await fetchAllTickerChains();"), pass = src.indexOf("await convertForeignAccounts(chains", fetched);
  assert.ok(fetched > 0 && pass > fetched && pass - fetched < 400, "right after the fetch");
  assert.match(src.slice(pass, pass + 260), /on: foreignAccountsOn\(\), today: etDateKey\(\), barsOf: fetchForeignRateBars, savedRate: \(cur\) => _savedForeignRates\.get\(cur\)/);
  // The last build's file: its quarters go back to the reported currency before
  // this build's are merged in, and its currency stands in for a missing one.
  const fund = src.slice(src.indexOf("async function fetchFundamentals(symbol)"), src.indexOf("async function fetchAllTickerChains()"));
  const back = fund.indexOf("priorFund = reportedAccounts(priorFund);"), merge = fund.indexOf("const mergeQuarterValues");
  assert.ok(back > 0 && merge > back, "restored before the merge"); assert.match(fund, /reportedCurrency\(priorFund\) \|\| "USD"\) !== "USD" \? reportedCurrency\(priorFund\) : null/);
  // The daily history point is taken as reported, then converted at its day's rate.
  assert.match(src, /fundHistoryPoint\(f\?\.reported \? \{ \.\.\.data, fundamentals: reportedAccounts\(f\) \} : data\)/); assert.match(src, /collectFundamentalsHistory\(chains, foreignAccounts\)/);
  // New record trades carry the version, only while the switch is on.
  assert.match(src, /\.\.\.\(foreignAccountsOn\(\) \? \{ foreignUsdVersion: FOREIGN_ACCOUNTS_VERSION \} : \{\}\)/);
  const logs = src.slice(pass, pass + 1600).split("\n").filter((l) => /console\.log\(`Foreign accounts/.test(l));
  assert.equal(logs.length, 2); for (const l of logs) assert.doesNotMatch(l, /\$\{(?:sym|symbol|ticker|cur|currency)\b|currencies\.join/);
});

console.log(`foreign accounts smoke passed (${passed} groups)`);
process.exit(0);
