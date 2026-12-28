// Offline contract check for AI CapEx ticker coverage and SEC taxonomy routing.
import assert from "node:assert/strict";
import { accountsInDollars } from "../lib/foreign-accounts.mjs";
import { AI_CAPEX_TICKERS, AI_CAPEX_GUIDANCE, buildAiCapexPayload } from "./build.mjs";
import {
  parseCapexGuidanceValue,
  capexGuidancePeriodYear,
  extractCapexGuidanceFromBrief,
  resolveAiCapexGuidance,
  buildGuidanceTotals,
  quarterlyToUsd,
  secSeriesIsStale,
  capexFiscalYear,
  capexDirectionWords,
  extractNextYearOutlookFromBrief,
  resolveNextYearOutlook,
  outsideForecastRead,
  supplierTape,
  buildCapexOutlook,
} from "../lib/ai-capex.mjs";
import { AI_CAPEX_NEXT_YEAR, AI_CAPEX_OUTSIDE } from "./build.mjs";

for (const symbol of ["ORCL", "TSM", "MU"]) assert.ok(AI_CAPEX_TICKERS.includes(symbol));

const originalFetch = globalThis.fetch;
const urls = [];
const annual = (a, b) => ({
  units: { USD: [
    { start: "2024-01-01", end: "2024-12-31", val: a, form: "10-K", fp: "FY" },
    { start: "2025-01-01", end: "2025-12-31", val: b, form: "10-K", fp: "FY" },
  ] },
});
globalThis.fetch = async (url) => {
  urls.push(String(url));
  const isRevenue = /Revenue/.test(String(url));
  return { ok: true, json: async () => annual(isRevenue ? 100e9 : 10e9, isRevenue ? 120e9 : 14e9) };
};

try {
  const payload = await buildAiCapexPayload(
    new Map([["ORCL", "1"], ["TSM", "2"], ["MU", "3"]]),
    {},
    "2026-08-11T16:00:00.000Z",
  );
  assert.deepEqual(payload.companies.map((row) => row.ticker).sort(), ["MU", "ORCL", "TSM"]);
  assert.ok(urls.some((url) => /\/ifrs-full\/PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities\.json$/.test(url)));
  assert.ok(urls.some((url) => /\/ifrs-full\/Revenue\.json$/.test(url)));
  assert.ok(urls.some((url) => /\/us-gaap\/PaymentsToAcquirePropertyPlantAndEquipment\.json$/.test(url)));
} finally {
  globalThis.fetch = originalFetch;
}

// --- SEC facts are read once per ET day (2026-12-22) ---
{
  const calls = [];
  let refuse = new Set();
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const cik = (String(url).match(/CIK0*(\d+)/) || [])[1];
    if (refuse.has(cik)) return { ok: false, status: 503, json: async () => ({}) };
    const isRevenue = /Revenue/.test(String(url));
    return { ok: true, json: async () => annual(isRevenue ? 100e9 : 10e9, isRevenue ? 120e9 : 14e9) };
  };
  try {
    const ciks = new Map([["ORCL", "1"], ["TSM", "2"], ["MU", "3"]]);
    refuse = new Set(["3"]);
    const morning = await buildAiCapexPayload(ciks, {}, "2026-12-22T15:05:00.000Z");
    assert.equal(morning.secReadDate, "2026-12-22");
    assert.ok(!morning.secReused);
    assert.ok(morning.missing.includes("MU"), "a name SEC refused is missing");
    const first = calls.length;
    refuse = new Set();
    const noon = await buildAiCapexPayload(ciks, {}, "2026-12-22T17:05:00.000Z", morning);
    const noonCalls = calls.slice(first);
    assert.equal(noon.secReused, true, "a later build the same ET day reuses the morning's SEC facts");
    assert.ok(noonCalls.length > 0 && noonCalls.every((u) => /\/CIK0000000003\//.test(u)), "only the missing name is asked again");
    assert.deepEqual(noon.companies.map((c) => c.ticker).sort(), ["MU", "ORCL", "TSM"]);
    assert.equal(noon.totals.count, 3, "totals are rebuilt from the reused and the new companies");
    const second = calls.length;
    await buildAiCapexPayload(ciks, {}, "2026-12-22T20:35:00.000Z", noon);
    assert.equal(calls.length, second, "no SEC call once every name is in");
    const nextDay = await buildAiCapexPayload(ciks, {}, "2026-12-23T15:05:00.000Z", noon);
    assert.ok(!nextDay.secReused && calls.length > second, "the next ET day reads SEC again");
    const stale = await buildAiCapexPayload(ciks, {}, "2026-12-23T17:05:00.000Z", { ...nextDay, stale: true });
    assert.ok(!stale.secReused, "a carried copy is not reused");
    const late = await buildAiCapexPayload(ciks, {}, "2026-12-23T04:30:00.000Z", nextDay);
    assert.ok(!late.secReused, "11:30 PM ET on the 22nd is a different ET day from the 23rd");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// --- Guidance value + period parsing ---
assert.deepEqual(parseCapexGuidanceValue("$130-145 billion"), { low: 130e9, high: 145e9, qualifier: "range" });
assert.deepEqual(parseCapexGuidanceValue("between $60 billion and $64 billion"), { low: 60e9, high: 64e9, qualifier: "range" });
assert.deepEqual(parseCapexGuidanceValue("approximately $220 billion in cash CapEx"), { low: 220e9, high: 220e9, qualifier: "about" });
assert.deepEqual(parseCapexGuidanceValue("US$52B–56B"), { low: 52e9, high: 56e9, qualifier: "range" });
assert.deepEqual(parseCapexGuidanceValue("more than $25 billion"), { low: 25e9, high: null, qualifier: "more than" });
assert.equal(parseCapexGuidanceValue("NT$1.9 trillion"), null);
assert.equal(parseCapexGuidanceValue("grow year-over-year"), null);
assert.equal(parseCapexGuidanceValue("$175"), null, "a bare number without a unit is not trusted");
assert.equal(capexGuidancePeriodYear("FY2026", { calendarFiscal: true }), 2026);
assert.equal(capexGuidancePeriodYear("FY27", { calendarFiscal: false }), null, "a non-calendar fiscal year is not a CY guide");
assert.equal(capexGuidancePeriodYear("calendar year 2026", { calendarFiscal: false }), 2026);
assert.equal(capexGuidancePeriodYear("Q1 FY27", { calendarFiscal: false }), null);
assert.equal(capexGuidancePeriodYear("Q4 2026", { calendarFiscal: true }), null);

// --- Extraction from an earnings-call brief ---
const metaBrief = {
  callDate: "2026-10-28", quarter: "Q3 2026", sourceUrl: "https://example.com/meta-q3", source: "The Motley Fool",
  summary: { guidance: [
    { metric: "Q4 revenue", value: "$58-61 billion", period: "Q4 2026", change: "new" },
    { metric: "Capital expenditures (incl. finance lease principal)", value: "$135-145 billion", period: "FY2026", change: "raised" },
    { metric: "Capital expenditures", value: "$35 billion", period: "Q4 2026", change: "new" },
  ] },
};
const metaGuide = extractCapexGuidanceFromBrief(metaBrief, { calendarFiscal: true, reference: 137.5e9 });
assert.equal(metaGuide.period, "CY2026");
assert.equal(metaGuide.low, 135e9);
assert.equal(metaGuide.high, 145e9);
assert.equal(metaGuide.asOf, "2026-10-28");
assert.equal(metaGuide.auto, true);
const msftBrief = {
  callDate: "2026-10-28", quarter: "Q1 FY2027",
  summary: { guidance: [
    { metric: "Capital expenditures", value: "over $50 billion", period: "Q2 FY2027", change: "new" },
    { metric: "Capital expenditures", value: "grow year-over-year", period: "FY2027", change: "maintained" },
  ] },
};
assert.equal(extractCapexGuidanceFromBrief(msftBrief, { calendarFiscal: false, reference: 175e9 }), null, "MSFT quarterly/fiscal rows must not replace a CY guide");
const wildBrief = { callDate: "2026-10-28", summary: { guidance: [{ metric: "Capex", value: "$14 billion", period: "FY2026" }] } };
assert.equal(extractCapexGuidanceFromBrief(wildBrief, { calendarFiscal: true, reference: 137.5e9 }), null, "implausible figure vs the prior guide is rejected");

// --- Resolution: newer call wins, older guides get flagged, auto guides persist ---
const manual = {
  META: { period: "CY2026", low: 130e9, high: 145e9, qualifier: "range", asOf: "2026-07-29", event: "Q2 2026 earnings", sourceUrl: "x" },
  AMZN: { period: "CY2026", low: 220e9, high: 220e9, qualifier: "about", asOf: "2026-07-30", event: "Q2 2026 earnings", sourceUrl: "y" },
};
const resolved = resolveAiCapexGuidance({
  tickers: ["META", "AMZN", "NVDA"],
  manual,
  briefs: { META: metaBrief },
  lastPrints: { META: "2026-10-28", AMZN: "2026-10-29" },
  calendarFiscal: new Set(["META", "AMZN"]),
  todayIso: "2026-10-30",
});
assert.equal(resolved.META.low, 135e9);
assert.equal(resolved.META.auto, true);
assert.match(resolved.META.change, /^raised from \$130B–\$145B/);
assert.equal(resolved.META.review, undefined);
assert.equal(resolved.AMZN.low, 220e9);
assert.deepEqual(resolved.AMZN.review, { reason: "newer-report", reportDate: "2026-10-29" });
assert.equal(resolved.NVDA, null);
const carried = resolveAiCapexGuidance({
  tickers: ["META"], manual, briefs: {}, prior: { META: resolved.META },
  lastPrints: { META: "2026-10-28" }, calendarFiscal: new Set(["META"]), todayIso: "2026-11-02",
});
assert.equal(carried.META.low, 135e9, "an auto guide survives a missing brief");
const totals = buildGuidanceTotals(resolved);
assert.equal(totals.count, 2);
assert.equal(totals.lowSum, 355e9);
assert.equal(totals.autoCount, 1);
assert.deepEqual(totals.needsReview.map((r) => r.ticker), ["AMZN"]);
for (const [ticker, g] of Object.entries(AI_CAPEX_GUIDANCE)) {
  assert.match(g.period, /^CY\d{4}$/, `${ticker} guide period`);
  assert.match(g.asOf, /^\d{4}-\d{2}-\d{2}$/, `${ticker} guide date`);
  assert.ok(g.low > 0 && (g.high == null || g.high >= g.low), `${ticker} guide range`);
}

// --- Stale-SEC roll-forward from Yahoo quarters (TWD → USD) ---
assert.equal(secSeriesIsStale("2024-12-31", "2026-10-19T12:00:00Z"), true);
assert.equal(secSeriesIsStale("2025-12-31", "2026-10-19T12:00:00Z"), false);
const fxBars = [];
for (let t = Date.parse("2025-01-01"); t <= Date.parse("2026-10-16"); t += 86400000) {
  fxBars.push({ t: new Date(t).toISOString().slice(0, 10), c: 32 });
}
const twdQuarters = ["2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30"]
  .map((date, i) => ({ date, value: (300 + i * 20) * 1e9 })); // NT$ billions
const rolled = quarterlyToUsd(twdQuarters, { currency: "TWD", fxBars, fiscalYearEndMonth: 12 });
assert.equal(rolled.ttm.asOf, "2026-06-30");
assert.equal(rolled.ttm.val, Math.round(((340 + 360 + 380 + 400) * 1e9) / 32));
assert.deepEqual(rolled.annual.map((a) => a.endIso), ["2025-12-31"]);
assert.equal(rolled.annual[0].val, Math.round(((300 + 320 + 340 + 360) * 1e9) / 32));
assert.equal(quarterlyToUsd(twdQuarters, { currency: "TWD", fxBars: null }), null, "no FX, no conversion");

{
  const staleSec = (val) => ({ units: { USD: [
    { start: "2023-01-01", end: "2023-12-31", val: val * 0.9, form: "20-F", fp: "FY" },
    { start: "2024-01-01", end: "2024-12-31", val, form: "20-F", fp: "FY" },
  ] } });
  globalThis.fetch = async (url) => ({ ok: true, json: async () => staleSec(/Revenue/.test(String(url)) ? 88e9 : 29e9) });
  const chains = { TSM: { fundamentals: {
    name: "TSMC", financialCurrency: "TWD", fiscalYearEndMonth: 12,
    capexHistory: twdQuarters,
    revenueHistory: twdQuarters.map((q) => ({ date: q.date, value: q.value * 3 })),
  } } };
  const fxCalls = [];
  const payload = await buildAiCapexPayload(new Map([["TSM", "1046179"]]), chains, "2026-10-19T12:00:00.000Z", null, {
    fetchFxBars: async (cur) => { fxCalls.push(cur); return fxBars; },
  });
  globalThis.fetch = originalFetch;
  const tsm = payload.companies[0];
  assert.deepEqual(fxCalls, ["TWD"]);
  assert.equal(tsm.source, "sec+yahoo");
  assert.equal(tsm.fyLatest.label, "FY2025");
  assert.equal(tsm.fyPrior.label, "FY2024");
  assert.equal(tsm.ttm.asOf, "2026-06-30");
  assert.equal(tsm.rev.fyLatest.label, "FY2025");
  assert.match(tsm.sourceNote, /converted from TWD/);
  assert.equal(tsm.guidance.low, 60e9, "TSM baseline guide attached");
  // The site's block is in dollars at one rate (lib/foreign-accounts.mjs); this
  // page still converts each reported quarter at its own.
  globalThis.fetch = async (url) => ({ ok: true, json: async () => staleSec(/Revenue/.test(String(url)) ? 88e9 : 29e9) });
  const inDollars = { TSM: { fundamentals: accountsInDollars(chains.TSM.fundamentals, { rate: 33.14, rateDate: "2026-10-16" }) } };
  const again = await buildAiCapexPayload(new Map([["TSM", "1046179"]]), inDollars, "2026-10-19T12:00:00.000Z", null, { fetchFxBars: async () => fxBars });
  globalThis.fetch = originalFetch;
  assert.deepEqual(again.companies[0], tsm, "the same figures from a converted block");
}

// --- Mixed fiscal years are labeled as mixed ---
{
  globalThis.fetch = async (url) => {
    const u = String(url);
    const msft = /CIK0000000001/.test(u);
    const end = msft ? "2026-06-30" : "2025-12-31";
    const start = msft ? "2025-07-01" : "2025-01-01";
    const pend = msft ? "2025-06-30" : "2024-12-31";
    const pstart = msft ? "2024-07-01" : "2024-01-01";
    return { ok: true, json: async () => ({ units: { USD: [
      { start: pstart, end: pend, val: 10e9, form: "10-K", fp: "FY" },
      { start, end, val: 12e9, form: "10-K", fp: "FY" },
    ] } }) };
  };
  const payload = await buildAiCapexPayload(new Map([["MSFT", "1"], ["META", "2"], ["GOOGL", "3"]]), {}, "2026-10-19T12:00:00.000Z");
  globalThis.fetch = originalFetch;
  assert.equal(payload.totals.fyMixed, true);
  assert.equal(payload.totals.fyLatestLabel, "FY2025", "modal year, not the first name processed");
  assert.equal(payload.totals.fyRangeLabel, "FY2025–2026");
  assert.deepEqual(payload.totals.fyByLabel.FY2026, ["MSFT"]);
}

// --- A stale latest full year counts in the run-rate only (TSMC, Nov 2026) ---
{
  const staleSec = (val) => ({ units: { USD: [
    { start: "2023-01-01", end: "2023-12-31", val: val * 1.06, form: "20-F", fp: "FY" },
    { start: "2024-01-01", end: "2024-12-31", val, form: "20-F", fp: "FY" },
  ] } });
  const freshSec = (val) => ({ units: { USD: [
    { start: "2024-01-01", end: "2024-12-31", val: val * 0.6, form: "10-K", fp: "FY" },
    { start: "2025-01-01", end: "2025-12-31", val, form: "10-K", fp: "FY" },
  ] } });
  globalThis.fetch = async (url) => {
    const u = String(url);
    const rev = /Revenue/.test(u);
    if (/CIK0001046179/.test(u)) return { ok: true, json: async () => staleSec(rev ? 88e9 : 29.2e9) };
    return { ok: true, json: async () => freshSec(rev ? 400e9 : 90e9) };
  };
  // Yahoo's window starts at Q2 2025, so FY2025 cannot be rebuilt.
  const late = ["2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"]
    .map((date) => ({ date, value: 420e9 }));
  const fx = [];
  for (let t = Date.parse("2025-01-01"); t <= Date.parse("2026-11-16"); t += 86400000) fx.push({ t: new Date(t).toISOString().slice(0, 10), c: 32 });
  const chains = { TSM: { fundamentals: { name: "TSMC", financialCurrency: "TWD", fiscalYearEndMonth: 12, capexHistory: late, revenueHistory: late.map((q) => ({ date: q.date, value: q.value * 3 })) } } };
  const payload = await buildAiCapexPayload(new Map([["TSM", "1046179"], ["GOOGL", "3"]]), chains, "2026-11-16T21:00:00.000Z", null, { fetchFxBars: async () => fx });
  globalThis.fetch = originalFetch;
  const tsm = payload.companies.find((c) => c.ticker === "TSM");
  const googl = payload.companies.find((c) => c.ticker === "GOOGL");
  assert.equal(tsm.fyLatest.label, "FY2024");
  assert.equal(tsm.fyStale, true, "FY2024 against a run-rate through Sept 2026 is stale");
  assert.equal(tsm.ttm.asOf, "2026-09-30");
  assert.ok(!googl.fyStale);
  assert.equal(payload.totals.fyLatestSum, 90e9, "the stale year is not in the latest-year total");
  assert.equal(payload.totals.yoyPct, Math.round((90 / 54 - 1) * 1000) / 10, "growth is GOOGL alone");
  assert.equal(payload.totals.ttmSum, googl.ttm.val + tsm.ttm.val, "the run-rate keeps TSM");
  assert.deepEqual(payload.totals.fyStale, [{ ticker: "TSM", label: "FY2024" }]);
  assert.equal(payload.totals.fyCount, 1);
  assert.equal(payload.totals.fyMixed, false, "FY2024 no longer mixes into the label");
  assert.equal(payload.totals.revenue.count, 1);
  assert.equal(payload.totals.runRateVsFyPct, Math.round((googl.ttm.val / 90e9 - 1) * 1000) / 10, "run-rate vs year compares GOOGL with GOOGL");
}

// --- A skipped year is not "the prior year" (TSMC once Q4 2026 lands) ---
{
  const staleSec = (val) => ({ units: { USD: [
    { start: "2023-01-01", end: "2023-12-31", val: val * 1.06, form: "20-F", fp: "FY" },
    { start: "2024-01-01", end: "2024-12-31", val, form: "20-F", fp: "FY" },
  ] } });
  globalThis.fetch = async (url) => ({ ok: true, json: async () => staleSec(/Revenue/.test(String(url)) ? 88e9 : 29.2e9) });
  const y2026 = ["2026-03-31", "2026-06-30", "2026-09-30", "2026-12-31"].map((date) => ({ date, value: 420e9 }));
  const fx = [];
  for (let t = Date.parse("2025-06-01"); t <= Date.parse("2027-02-10"); t += 86400000) fx.push({ t: new Date(t).toISOString().slice(0, 10), c: 32 });
  const chains = { TSM: { fundamentals: { financialCurrency: "TWD", fiscalYearEndMonth: 12, capexHistory: y2026, revenueHistory: y2026.map((q) => ({ date: q.date, value: q.value * 3 })) } } };
  const payload = await buildAiCapexPayload(new Map([["TSM", "1046179"]]), chains, "2027-02-10T21:00:00.000Z", null, { fetchFxBars: async () => fx });
  globalThis.fetch = originalFetch;
  const tsm = payload.companies[0];
  assert.equal(tsm.fyLatest.label, "FY2026");
  assert.equal(tsm.fyPrior, null, "FY2024 is two years back");
  assert.equal(tsm.yoyPct, null, "no two-year change labeled as one year");
  assert.equal(tsm.rev.fyPrior, null);
  assert.equal(tsm.rev.yoyPct, null);
  assert.ok(!tsm.fyStale);
  assert.equal(payload.totals.yoyPct, null);
}

// ---- Fiscal-year guides and the next-year read (2026-12-10) ----
{
  assert.equal(capexFiscalYear("FY2027"), 2027);
  assert.equal(capexFiscalYear("fiscal 2027"), 2027);
  // ORCL guides its own fiscal year only: kept as FY2027, listed apart.
  const orcl = extractCapexGuidanceFromBrief({ callDate: "2026-09-10", quarter: "Q1 FY2027", summary: { guidance: [
    { metric: "Full Year CapEx", value: "$90B - $95B", period: "FY2027", change: "maintained" },
  ] } });
  assert.ok(orcl && orcl.period === "FY2027" && orcl.fiscal === true && orcl.low === 90e9 && orcl.high === 95e9, "ORCL FY2027 guide read: " + JSON.stringify(orcl));
  // A calendar-year row from the same call wins over a fiscal-year row.
  const both = extractCapexGuidanceFromBrief({ callDate: "2026-10-29", summary: { guidance: [
    { metric: "CapEx", value: "$100B", period: "FY2027" },
    { metric: "CapEx", value: "$170B", period: "calendar 2026" },
  ] } });
  assert.ok(both && both.period === "CY2026" && !both.fiscal, "calendar-year row preferred: " + JSON.stringify(both));
  // Words about next year.
  assert.equal(capexDirectionWords("Significant increase expected relative to 2026"), "up");
  assert.equal(capexDirectionWords("Meaningfully more than 2026"), "up");
  assert.equal(capexDirectionWords("Growth rate to moderate in 2027"), "slowing");
  assert.equal(capexDirectionWords("Expected to decline from 2026 levels"), "down");
  assert.equal(capexDirectionWords("Still developing next year's budget"), "unknown");
  const ny = extractNextYearOutlookFromBrief({ callDate: "2026-10-28", quarter: "Q3 2026", summary: { guidance: [
    { metric: "Capital expenditures", value: "Significant increase expected relative to 2026", period: "2027" },
  ] } }, { calendarFiscal: true });
  assert.ok(ny && ny.year === 2027 && ny.dir === "up" && ny.auto, "next-year words read: " + JSON.stringify(ny));
  const resolved = resolveNextYearOutlook({ tickers: ["GOOGL", "META", "MSFT"], manual: AI_CAPEX_NEXT_YEAR,
    briefs: { GOOGL: { callDate: "2026-10-28", summary: { guidance: [{ metric: "Capital expenditures", value: "Significant increase expected relative to 2026", period: "2027" }] } } },
    calendarFiscal: new Set(["GOOGL"]), todayIso: "2026-12-10" });
  assert.ok(resolved.GOOGL.dir === "up" && resolved.META.dir === "unknown" && resolved.MSFT.dir === "unknown", "brief and hand-checked rows both kept");
  assert.equal(Object.keys(resolveNextYearOutlook({ tickers: ["META"], manual: AI_CAPEX_NEXT_YEAR, todayIso: "2027-12-10" })).length, 0, "a statement about an old year is dropped");
  // The year that just started still counts through February, until its dollar guides are out (2026-12-22).
  const years = (day, briefs = {}) => { const o = resolveNextYearOutlook({ tickers: ["GOOGL", "META", "MSFT"], manual: AI_CAPEX_NEXT_YEAR, briefs, calendarFiscal: new Set(["GOOGL"]), todayIso: day }); return Object.entries(o).map(([k, v]) => `${k}:${v.year}`).sort().join(); };
  const said2027 = { GOOGL: { callDate: "2026-10-28", summary: { guidance: [{ metric: "Capital expenditures", value: "Significant increase expected relative to 2026", period: "2027" }] } } };
  for (const day of ["2026-12-31", "2027-01-01", "2027-02-28"]) assert.equal(years(day, said2027), "GOOGL:2027,META:2027,MSFT:2027", `${day}: every statement about 2027 is kept`);
  assert.equal(years("2027-03-01", said2027), "", "from March the read is about 2028, and nobody has spoken about it");
  // Someone already speaking about 2028 in January does not push the 2027 words out.
  const said2028 = { GOOGL: { callDate: "2027-01-28", summary: { guidance: [{ metric: "Capital expenditures", value: "Significant increase expected relative to 2027", period: "2028" }] } } };
  assert.equal(years("2027-02-01", said2028), "META:2027,MSFT:2027"); assert.equal(years("2027-03-01", said2028), "GOOGL:2028");
  // Outside forecasts: only the last 60 days count.
  const out = outsideForecastRead(AI_CAPEX_OUTSIDE, "2026-12-10");
  assert.ok(out.cuts >= 2 && out.delays >= 2 && out.raises === 0 && out.latestAsOf === "2026-12-09", "outside read: " + JSON.stringify({ c: out.cuts, d: out.delays, r: out.raises }));
  assert.ok(out.items.some((x) => x.dir === "raise" && x.ageDays > 60), "older raise kept as history, not counted");
  assert.ok(AI_CAPEX_OUTSIDE.every((x) => /^https:\/\//.test(x.sourceUrl || "") && x.asOf && x.what), "every outside row is dated and sourced");
  // Supplier tape against SPY.
  const series = (start, end, n = 30) => Array.from({ length: n }, (_, i) => ({ t: `2026-11-${String(i + 1).padStart(2, "0")}`, c: start + ((end - start) * i) / (n - 1) }));
  const tape = supplierTape({ NVDA: series(180, 126), AMD: series(200, 170), AVGO: series(300, 270), MU: series(100, 95) }, series(600, 606));
  assert.ok(tape && tape.rows.length === 4 && tape.medianRelPct < -10, "supplier tape: " + JSON.stringify(tape?.medianRelPct));
  assert.equal(supplierTape({ NVDA: series(1, 2) }, series(1, 1)), null, "fewer than three suppliers: no tape");
  // One forward read.
  const ol = buildCapexOutlook({ nextYear: resolved, outside: out, tape, todayIso: "2026-12-10" });
  assert.ok(ol.year === 2027 && ol.doubt && ol.why.length === 2 && ol.companies.up.join() === "GOOGL" && !ol.companiesDown, "outlook doubt: " + ol.read);
  const calm = buildCapexOutlook({ nextYear: resolved, outside: { ...out, cuts: 0, delays: 0, raises: 1 }, tape: { ...tape, medianRelPct: 2 }, todayIso: "2026-12-10" });
  assert.ok(!calm.doubt && calm.why.length === 0, "no doubt when outside news and the tape agree");
}

console.log("AI CapEx coverage smoke test passed");
