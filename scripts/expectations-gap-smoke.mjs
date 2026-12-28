#!/usr/bin/env node
// The expectations gap and the GPU rental read (look-ahead fix 3, 2026-12-22).
// Offline.  node scripts/expectations-gap-smoke.mjs
import assert from "node:assert/strict";
import { valuationLabFactory } from "../lib/valuation-lab.mjs";
import { consensusGrowth, companyGuide, expectationsGap, gapVerdict, attachOutlook, expectationsGapOn } from "../lib/expectations-gap.mjs";
import { crossing, gpuRentLadders, gpuRentRead } from "../lib/gpu-rent.mjs";
import { linksFor, themeFor, isGpuRentText, gpuRentDirection } from "../lib/prediction/catalog.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const q = (d, v) => ({ date: d, value: v });
const FUND = {
  revenueHistory: [q("2026-01-31", 68e9), q("2026-04-30", 80e9), q("2026-07-31", 95e9), q("2026-10-31", 115.8e9)],
  annualEstimates: { y: { end: "2027-01-31", eps: 8, rev: 420e9, revYearAgo: 216e9 }, n: { end: "2028-01-31", eps: 13.76, rev: 727e9, epsN: 50 } },
};
const call = (guidance, callDate = "2026-11-17") => ({ callDate, summary: { guidance } });

test("analysts' growth: this year's estimate to next year's", () => {
  assert.deepEqual(consensusGrowth(FUND), { eps: 72, sales: 73.1, end: "2028-01-31", analysts: 50 });
  assert.equal(consensusGrowth({ annualEstimates: { y: { eps: -1 }, n: { eps: 2 } } }), null, "no growth from a loss");
  assert.equal(consensusGrowth({}), null);
});

test("the company's guide: next quarter against the same one a year before", () => {
  const g = companyGuide(call([{ metric: "Data Center revenue", value: "$118 billion", period: "Q4 FY2027" }, { metric: "Revenue", value: "$130.0 billion, plus or minus 2%", period: "Q4 FY2027", change: "new" }]), FUND);
  assert.equal(g.growthPct, 91.2); assert.equal(g.basis, "next quarter"); assert.equal(g.callDate, "2026-11-17");
  assert.equal(companyGuide(call([{ metric: "Total revenue", value: "$129 to $131 billion", period: "fourth quarter" }]), FUND).growthPct, 91.2, "the middle of a range");
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$430 billion", period: "FY2027" }]), FUND).basis, "the fiscal year");
  assert.equal(companyGuide(call([{ metric: "Revenue growth", value: "12% to 14%", period: "full year" }]), FUND).growthPct, 13);
  assert.equal(companyGuide(call([{ metric: "Net sales", value: "decline 3% to 5%", period: "Q4" }]), FUND).growthPct, -4);
});

test("a guide for next year is set against this year, not against last year", () => {
  const one = (value, period, fund = FUND, on = "2026-11-17") => companyGuide(call([{ metric: "Revenue", value, period }], on), fund);
  const next = one("$741 billion", "FY2028");
  assert.deepEqual([next.growthPct, next.basis, next.on], [76.4, "next fiscal year", "what analysts expect for the year before it"], "741 on 420, not on 216");
  assert.deepEqual([one("$741 billion", "next fiscal year").growthPct, one("$741 billion", "fiscal 2028").growthPct, one("$741 billion", "FY28").growthPct], [76.4, 76.4, 76.4]);
  assert.deepEqual([one("growth of about 75%", "fiscal 2028").growthPct, one("growth of about 75%", "fiscal 2028").on], [75, "a year before"]);
  assert.deepEqual([one("$430 billion", "fiscal 2027").growthPct, one("$430 billion", "FY27").basis, one("$430 billion", "full year").basis], [99.1, "the fiscal year", "the fiscal year"]);
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$130 billion", period: "Q4 FY2027" }, { metric: "Revenue", value: "$430 billion", period: "FY2027" }, { metric: "Revenue", value: "$741 billion", period: "FY2028" }]), FUND).basis, "next fiscal year", "the year the analysts' growth is for");
  assert.equal(one("$1.2 trillion", "fiscal 2030"), null, "a far-off aim"); assert.equal(one("$600 billion", "fiscal 2027 to 2029"), null); assert.equal(one("$216 billion", "FY2025"), null);
  // The year ended before the call and the estimates have not moved on.
  assert.deepEqual([one("$741 billion", "full year", FUND, "2027-02-24").growthPct, one("$741 billion", "FY2028", FUND, "2027-02-24").basis], [76.4, "next fiscal year"]);
  // They moved on since the call: "the full year" was the one now over.
  const moved = { ...FUND, annualEstimates: { y: { end: "2028-01-31", rev: 727e9, revYearAgo: 420e9 }, n: { end: "2029-01-31", rev: 900e9 } } };
  assert.equal(one("$430 billion", "full year", moved), null); assert.equal(one("$741 billion", "FY2028", moved).growthPct, 76.4);
  // A shop names the year that ends in January after the one before it.
  const shop = { annualEstimates: { y: { end: "2027-01-31", rev: 107e9, revYearAgo: 105e9 }, n: { end: "2028-01-31", rev: 111e9 } } };
  assert.deepEqual([one("$107 billion", "fiscal 2026", shop).basis, one("$111 billion", "fiscal 2027", shop).basis, one("$111 billion", "fiscal 2027", shop).growthPct], ["the fiscal year", "next fiscal year", 3.7]);
  const dec = { annualEstimates: { y: { end: "2026-12-31", rev: 100e9, revYearAgo: 90e9 }, n: { end: "2027-12-31", rev: 112e9 } } };
  assert.deepEqual([one("$99 billion", "2026", dec).growthPct, one("$110 billion", "2027", dec).growthPct, one("$88 billion", "2025", dec)], [10, 10, null]);
});

test("growth on the quarter before is not read as growth on a year before", () => {
  const one = (value) => companyGuide(call([{ metric: "Revenue", value, period: "Q4" }]), { revenueHistory: [] });
  for (const v of ["up about 3% sequentially", "up 3% quarter over quarter", "up 3% quarter-over-quarter", "3% growth QoQ", "up 3% q/q", "up 3% from the prior quarter", "up 3% versus Q3"]) assert.equal(one(v), null, v);
  for (const v of ["up about 12% year over year", "12% growth", "up 12% from a year ago"]) assert.equal(one(v).growthPct, 12, v);
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$130 billion, up 12% sequentially", period: "Q4" }]), FUND).growthPct, 91.2, "the dollars still count");
});

test("a guide that can not be placed is left out", () => {
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$200 billion", period: "second half" }]), FUND), null, "half a year"); for (const period of ["1H 2027", "2H 2026", "1H FY27", "H1 2027", "H1FY27", "first half of fiscal 2028", "9M 2027"]) assert.equal(companyGuide(call([{ metric: "Revenue", value: "$262 billion", period }]), FUND), null, period); assert.equal(companyGuide(call([{ metric: "Revenue", value: "$300 billion", period: null }]), FUND), null, "no period given");
  assert.equal(companyGuide(call([{ metric: "Data Center revenue", value: "$118 billion", period: "Q4" }]), FUND), null, "a segment");
  assert.equal(companyGuide(call([{ metric: "Gross margin", value: "75%", period: "Q4" }]), FUND), null);
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$130 billion", period: "Q4", change: "withdrawn" }]), FUND), null);
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "in line with the season", period: "Q4" }]), FUND), null);
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$130 billion", period: "Q4" }]), { revenueHistory: FUND.revenueHistory.slice(1) }), null, "no quarter a year before");
  assert.equal(companyGuide(call([{ metric: "Revenue", value: "$130 billion", period: "Q4" }], "2027-05-30"), FUND), null, "history older than the call");
  assert.equal(companyGuide(null, FUND), null);
});

const lab = valuationLabFactory();
const ROW = { symbol: "NVDA", spot: 127.5, facts: {} };
// The lab's own backwards solve is tested in valuation-lab-smoke; here a stub
// whose need rises with the price.
const stub = { ...lab, implied: (row) => ({ epsGrowth: (row.spot - 150) / 1.6, g1: (row.spot - 150) / 2 }) };

test("the gap in points, its words, and the low case at the options' price", () => {
  const odds = { expiries: [{ date: "2027-03-19", lo: 95 }, { date: "2027-12-17", lo: 80 }] };
  const guide = companyGuide(call([{ metric: "Revenue", value: "$130 billion", period: "Q4" }]), FUND);
  const g = expectationsGap({ row: ROW, lab: stub, inputs: {}, fundamentals: FUND, odds, guide });
  assert.equal(g.kind, "eps"); assert.equal(g.needs, -14.1); assert.equal(g.analysts, 72); assert.equal(g.gapPts, 86.1); assert.equal(g.verdict, "much-less");
  assert.deepEqual(g.low, { price: 80, date: "2027-12-17", chancePct: 10, needs: -43.7 });
  assert.equal(g.lines[0], "Today's price needs earnings to shrink about 14% a year for three years; analysts expect +72% next fiscal year. The market is pricing in much less than analysts expect.");
  assert.equal(g.lines[1], "The company's own sales guide for next quarter is +91% on a year before ($130 billion, Nov 17, 2026 call).");
  assert.equal(g.lines[2], "Options leave a 10% chance of a close below $80.00 on Dec 17, 2027; at that price earnings would have to shrink about 44% a year.");
  assert.deepEqual([12, 7, 0, -7, -12].map(gapVerdict), ["much-less", "less", "same", "more", "much-more"]);
  assert.equal(gapVerdict(null), null);
});

test("no profit to grow from: sales instead; nothing to run backwards: no line", () => {
  const f = { annualEstimates: { y: { eps: -1, rev: 100 }, n: { eps: 0.2, rev: 130 } } };
  const g = expectationsGap({ row: ROW, lab: { ...stub, implied: () => ({ g1: 28 }) }, inputs: {}, fundamentals: f });
  assert.equal(g.kind, "sales"); assert.equal(g.analysts, 30); assert.equal(g.verdict, "same");
  assert.match(g.lines[0], /needs sales to grow about 28% in the first year, then fade; analysts expect \+30%/);
  assert.equal(expectationsGap({ row: ROW, lab: { ...stub, implied: () => ({}) }, inputs: {}, fundamentals: f }), null);
  assert.equal(expectationsGapOn({ EXPECTATIONS_GAP: "0" }), false); assert.equal(expectationsGapOn({}), true);
});

const NOW = Date.parse("2026-12-22T20:00:00Z");
const daily = (p, n = 40) => ({ d0: "2026-11-13", dv: Array(n).fill(p), dq: "1".repeat(n) });
const rung = (month, end, k, p, ago = null, over = {}) => ({ id: `P:${month}${k}`, venue: "polymarket", status: "open", eventId: month, eventTitle: `H200 average rental price in ${month}?`, title: `Will the H200 average rental price be above $${k} in ${month}?`, outcome: `$${k}`, kind: "ladder", closeTime: end, last: { p }, volume: 100000, url: `https://polymarket.com/event/${month}`, ...(ago == null ? {} : daily(ago)), ...over });

test("a rental ladder ties to NVIDIA and AMD, with the way it pays", () => {
  const c = rung("January 2027", "2027-01-31T23:59:00Z", "5.50", 0.4);
  assert.equal(isGpuRentText("GPU rental prices (H200) hit___ in 2026? ↓ $5.00"), true);
  assert.equal(isGpuRentText("Will Nvidia sell the H200 to China?"), false);
  assert.equal(themeFor({ ...c, category: "Finance", tags: ["finance"] }, ["NVDA", "AMD"]), "company");
  const links = (x) => linksFor({ ...x, theme: "company" }, ["NVDA", "AMD", "SPY"]).map((l) => [l.sym, l.sign, l.rule]);
  assert.deepEqual(links(c), [["AMD", 1, "gpu-rent-up"], ["NVDA", 1, "gpu-rent-up"]]);
  assert.deepEqual(links({ eventTitle: "GPU rental prices (H200) hit___ in 2026?", title: "Will H200 hit ↓ $5.00?", outcome: "↓ $5.00" }), [["AMD", -1, "gpu-rent-down"], ["NVDA", -1, "gpu-rent-down"]]);
  assert.equal(gpuRentDirection("Price of NVIDIA H200 compute by Dec 31, 2026 - Above $6.09"), 1);
});

test("the price a ladder stands for, and its direction", () => {
  assert.equal(crossing([{ k: 5, p: 0.99 }, { k: 5.25, p: 0.94 }, { k: 5.5, p: 0.49 }, { k: 5.75, p: 0.05 }]).toFixed(2), "5.49");
  assert.equal(crossing([{ k: 5, p: 0.4 }, { k: 6, p: 0.1 }]), null, "the crossing is under the lowest line");
  assert.ok(crossing([{ k: 5, p: 0.9 }, { k: 5.25, p: 0.45 }, { k: 5.5, p: 0.55 }, { k: 6, p: 0.1 }]) > 5.2, "two lines the wrong way round are averaged");
  const st = { contracts: Object.fromEntries([
    rung("January 2027", "2027-01-31T23:59:00Z", "5.00", 0.7, 0.9), rung("January 2027", "2027-01-31T23:59:00Z", "5.50", 0.3, 0.6), rung("January 2027", "2027-01-31T23:59:00Z", "6.00", 0.1, 0.2),
    rung("June 2027", "2027-06-30T23:59:00Z", "4.00", 0.7), rung("June 2027", "2027-06-30T23:59:00Z", "5.00", 0.3),
    { ...rung("2026", "2026-12-31T23:59:00Z", "8.00", 0.55), title: "Will H200 hit ↑ $8.00?", outcome: "↑ $8.00" },
  ].map((c) => [c.id, c])) };
  const l = gpuRentLadders(st, { nowMs: NOW });
  assert.deepEqual(l.map((x) => [x.end, x.price, x.ago30 ?? null, x.lines]), [["2027-01-31", 5.25, 5.63, 3], ["2027-06-30", 4.5, null, 2]]);
  const r = gpuRentRead(st, { nowMs: NOW });
  assert.equal(r.dir, -1); assert.equal(r.aheadPct, -14.3);
  assert.equal(r.line, "GPU demand, from Polymarket: an H200 is priced to rent for $5.25 an hour in Jan 2027 and $4.50 in Jun 2027 (down 14%); the Jan 2027 price is down 7% on 30 days ago.");
  assert.equal(gpuRentRead({ contracts: {} }), null);
});

test("every lab row gets its odds and its gap, and one bad row stops nothing", () => {
  const row = (s) => ({ symbol: s, spot: 100, facts: {}, umbrella: { base: { stress: 60 } } });
  const fake = { ...stub, defaults: () => ({ inputs: {} }), applyScenario: () => ({ bear: 1 }), compute: () => ({ value: 70 }) };
  const curve = { days: 180, date: "2027-06-18", closeSec: 1, T: 0.5, atm: 0.4, strikes: 20, below: (k) => (k < 100 ? 0.2 : 0.7), at: (x) => 50 + 100 * x };
  const file = { rows: { A: row("A"), B: row("B"), C: row("C") } };
  const n = attachOutlook(file, fake, { chains: { A: { spot: 100, fundamentals: FUND }, B: { spot: 100, fundamentals: null } }, curvesOf: (s) => (s === "A" ? [curve] : null), nowMs: NOW });
  assert.deepEqual(n, { odds: 1, gaps: 2 });
  assert.deepEqual(file.rows.A.odds.levels.map((l) => [l.id, l.odds[0].past, l.odds[0].touch]), [["stress", 0.2, 0.4], ["bear", 0.2, 0.4]]);
  assert.equal(file.rows.A.gap.low.price, 60);
  assert.equal(file.rows.B.odds, undefined); assert.equal(file.rows.C.gap, undefined);
  assert.match(file.oddsNote, /Option-implied/);
});
console.log(`expectations-gap-smoke: ${passed} passed`);
