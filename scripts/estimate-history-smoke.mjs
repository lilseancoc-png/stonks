#!/usr/bin/env node
// Next-year estimates and their saved history (look-ahead fix 2, 2026-12-22).
// Offline.  node scripts/estimate-history-smoke.mjs
import assert from "node:assert/strict";
import { annualEstimate, epsRevision, archiveEstimates, thinEstimates, estimateChange } from "../lib/estimate-history.mjs";
import { storyStats, epsGrowthNextYear } from "../lib/valuation-lab.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const node = (over = {}) => ({ endDate: new Date("2028-01-31T00:00:00Z"), earningsEstimate: { avg: 9.5, low: 7, high: 12, numberOfAnalysts: 50, yearAgoEps: 8 }, revenueEstimate: { avg: 700e9, low: 600e9, high: 800e9, numberOfAnalysts: 48, yearAgoRevenue: 500e9 }, epsTrend: { current: 9.5, "7daysAgo": 9.6, "30daysAgo": 10, "60daysAgo": 10.1, "90daysAgo": 0.01 }, ...over });

test("one year read from Yahoo's row; a missing side stays null", () => {
  assert.deepEqual(annualEstimate(node()), { end: "2028-01-31", eps: 9.5, epsLow: 7, epsHigh: 12, epsN: 50, epsYearAgo: 8, rev: 700e9, revLow: 600e9, revHigh: 800e9, revN: 48, revYearAgo: 500e9 });
  assert.equal(annualEstimate(null), null);
  assert.equal(annualEstimate({ endDate: "2028-01-31" }), null);
  const r = epsRevision(node(), "+1y");
  assert.equal(r.period, "+1y"); assert.equal(r.pct30, -5); assert.equal(r.pct7, -1.04); assert.equal(r.pct90, null, "a base within 5 cents of zero has no %");
  assert.equal(epsRevision({ epsTrend: {} }), null);
});

const f = (nEps, nRev, end = "2028-01-31", y = [8, 500e9, "2027-01-31"]) => ({ annualEstimates: { y: { end: y[2], eps: y[0], rev: y[1] }, n: { end, eps: nEps, rev: nRev } } });
test("a row only when a number changes; a same-day rerun replaces; an older day never rewrites", () => {
  const a = {};
  archiveEstimates(a, "NVDA", f(9.5, 700e9), "2026-12-01");
  archiveEstimates(a, "NVDA", f(9.5, 700e9), "2026-12-02");
  assert.equal(a.NVDA.length, 1);
  archiveEstimates(a, "NVDA", f(9.4, 690e9), "2026-12-03");
  archiveEstimates(a, "NVDA", f(9.3, 680e9), "2026-12-03");
  assert.equal(a.NVDA.length, 2); assert.deepEqual(a.NVDA[1].n, ["2028-01-31", 9.3, 680e9]);
  archiveEstimates(a, "NVDA", f(1, 1e9), "2026-12-02");
  assert.equal(a.NVDA.length, 2);
  assert.equal(archiveEstimates(a, "NONE", {}, "2026-12-03"), null); assert.equal("NONE" in a, false);
});
test("changes from the archive, across a fiscal year end, and none before it reaches back", () => {
  const rows = [{ d: "2026-11-01", y: ["2027-01-31", 8, 500e9], n: ["2028-01-31", 10, 750e9] }, { d: "2026-12-10", y: ["2027-01-31", 8, 500e9], n: ["2028-01-31", 9.5, 700e9] }];
  assert.equal(estimateChange(rows, { days: 30, asOf: "2026-12-15T12:00:00Z" }), -6.67);
  assert.equal(estimateChange(rows, { days: 30, asOf: "2026-12-15", field: "eps" }), -5);
  assert.equal(estimateChange(rows, { days: 90, asOf: "2026-12-15" }), null, "the archive does not reach back 90 days");
  const rolled = [...rows, { d: "2027-02-20", y: ["2028-01-31", 9, 690e9], n: ["2029-01-31", 12, 900e9] }];
  assert.equal(estimateChange(rolled, { days: 30, asOf: "2027-02-25" }), null, "a new next year has no past");
  assert.equal(estimateChange(rolled, { days: 30, asOf: "2027-02-25", which: "y" }), -1.43, "the same year under its new label");
});
test("thinning: every change for 120 days, one a week before that", () => {
  const list = []; for (let i = 0; i < 200; i++) list.push({ d: new Date(Date.parse("2026-06-01") + i * 86400000).toISOString().slice(0, 10), y: null, n: ["2028-01-31", i, 1] });
  const out = thinEstimates(list, "2026-12-17");
  const recent = out.filter((r) => r.d >= "2026-08-19").length;
  assert.equal(recent, list.filter((r) => r.d >= "2026-08-19").length);
  assert.ok(out.length - recent <= 13, `${out.length - recent} weekly rows`);
  assert.deepEqual(thinEstimates(out, "2026-12-17"), out, "thinning again changes nothing");
});
test("the Valuation lab's analysts block carries next year", () => {
  const data = { fundamentals: { revenue: 400e9, epsForwardEstimates: [{ period: "+1y", value: 9.5 }], revenueForwardEstimates: [], epsRevisions: { yPath: { current: 8 }, y: { up30: 1, down30: 2 }, n: { up30: 3, down30: 20 } }, fyEpsRevision: { pct30: -0.8, pct90: -1 }, nyEpsRevision: { end: "2028-01-31", pct30: -5, pct90: -9 } } };
  const s = storyStats({ data, spot: 100, estimates: [{ d: "2026-11-01", y: null, n: ["2028-01-31", 10, 750e9] }, { d: "2026-12-10", y: null, n: ["2028-01-31", 9.5, 700e9] }], asOf: "2026-12-15T12:00:00Z" });
  assert.equal(s.analysts.nextRevision30, -5); assert.equal(s.analysts.nextDown30, 20); assert.equal(s.analysts.nextSales30, -6.67); assert.equal(s.analysts.revision30, -0.8);
  assert.ok(epsGrowthNextYear(data.fundamentals) > 18);
});
console.log(`estimate-history-smoke: ${passed} passed`);
