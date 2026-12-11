// Long history smoke (2026-12-10): the weekly price + SEC store behind the
// 10+ year valuation ranges (lib/long-history.mjs), the long commodity block
// and then-vs-now entries (scripts/build.mjs), the Fear & Greed CNN fill, and
// the key registrations. Offline; no network.
import assert from "node:assert/strict";
import {
  LONG_HISTORY_KEY, LONG_MIN_WEEKS, LONG_BUDGET, emptyLongHistory, readLongHistory, weeklyFromChart,
  quarterRowsFromFacts, longDue, refreshLongHistory, secTextFetcher, longValuationSeries, longBand, longValuation,
} from "../lib/long-history.mjs";
import { buildValuationBands } from "../lib/valuation-band.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { hydrationPolicy } from "../lib/data-hydration.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";
import {
  commodityMonthlyPoints, commodityLongBlock, commodityLongCompare, commodityLongFresh,
  appendFearGreedHistory, FNG_SNAPSHOT_KEEP_DAYS,
} from "./build.mjs";

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// --- Weekly chart reply -------------------------------------------------
const wk = weeklyFromChart({
  quotes: [
    { date: new Date("2020-01-13T05:00:00Z"), close: 11 },
    { date: new Date("2020-01-06T05:00:00Z"), close: 10.123456789 },
    { date: new Date("2020-01-06T05:00:00Z"), close: 99 },
    { date: new Date("2020-01-20T05:00:00Z"), close: null },
  ],
  events: { splits: [{ date: new Date("2022-06-06T13:30:00Z"), numerator: 4, denominator: 1 }, { date: new Date("2021-01-01T00:00:00Z"), numerator: 1, denominator: 1 }] },
});
eq(wk.t, ["2020-01-06", "2020-01-13"], "weeks sorted, duplicates and empty closes dropped");
eq(wk.c, [10.1235, 11], "closes kept to six figures");
eq(wk.splits, [["2022-06-06", 4]], "a 4-for-1 split kept, a 1:1 event dropped");

// --- SEC quarters as first filed -----------------------------------------
const q = (start, end, val, filed, form = "10-Q", fy = 2020, fp = "Q1") => ({ start, end, val, accn: `a-${end}-${filed}`, form, filed, fy, fp });
const facts = { cik: 42, facts: { "us-gaap": {
  Revenues: { units: { USD: [
    q("2019-01-01", "2019-03-31", 100, "2019-05-01"), q("2019-04-01", "2019-06-30", 110, "2019-08-01"),
    q("2019-07-01", "2019-09-30", 120, "2019-11-01"), q("2019-10-01", "2019-12-31", 130, "2020-02-01", "10-K"),
    q("2019-10-01", "2019-12-31", 999, "2021-02-01", "10-K"), // a later restatement of the same quarter
  ] } },
  NetIncomeLoss: { units: { USD: [
    q("2019-01-01", "2019-03-31", 10, "2019-05-01"), q("2019-04-01", "2019-06-30", 11, "2019-08-01"),
    q("2019-07-01", "2019-09-30", 12, "2019-11-01"), q("2019-10-01", "2019-12-31", 13, "2020-02-01", "10-K"),
  ] } },
  WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [
    q("2019-01-01", "2019-03-31", 50, "2019-05-01"), q("2019-04-01", "2019-06-30", 50, "2019-08-01"),
    q("2019-07-01", "2019-09-30", 50, "2019-11-01"), q("2019-10-01", "2019-12-31", 50, "2020-02-01", "10-K"),
  ] } },
} } };
const rows = quarterRowsFromFacts(facts, { symbol: "TEST", nowIso: "2021-06-01T00:00:00Z" }).rows;
ok(rows.length >= 3, `quarters read from company facts (${rows.length})`);
const q4 = rows.find((r) => r[0] === "2019-12-31");
ok(q4, "the restated quarter is present"); eq(q4[2], 130, "the first-filed value wins over a later restatement");
ok(rows.every((r) => r.length === 6 && /^\d{4}-\d{2}-\d{2}$/.test(r[1])), "rows are [end, filed, rev, ni, sh, shFiled]");

// --- Weekly multiples with a split ---------------------------------------
// 4 quarters of revenue 100 each, net income 10 each, 1,000 diluted shares filed
// before a 2-for-1 split; the close is split-adjusted, so shares double.
const secRows = [
  ["2019-03-31", "2019-05-01", 100, 10, 1000, "2019-05-01"],
  ["2019-06-30", "2019-08-01", 100, 10, 1000, "2019-08-01"],
  ["2019-09-30", "2019-11-01", 100, 10, 1000, "2019-11-01"],
  ["2019-12-31", "2020-02-01", 100, 10, 1000, "2020-02-01"],
];
const prices = { t: ["2019-12-02", "2020-02-03", "2020-02-10"], c: [5, 5, 5], splits: [["2021-01-04", 2]] };
const series = longValuationSeries(prices, secRows);
eq(series.map((p) => p[0]), ["2020-02-03", "2020-02-10"], "no multiple until four quarters are filed (no look-ahead)");
eq(series[0], ["2020-02-03", 250, 25], "market value = close x shares x the later split (5 x 1000 x 2 = 10,000)");
const gapRows = secRows.slice(); gapRows[1] = ["2019-08-31", "2019-09-15", 100, 10, 1000, "2019-09-15"];
eq(longValuationSeries(prices, gapRows), [], "a quarter gap outside 60-125 days is not a trailing year");
const lossRows = secRows.map((r, i) => (i === 3 ? [r[0], r[1], r[2], -50, r[4], r[5]] : r));
eq(longValuationSeries(prices, lossRows)[0][1], null, "no P/E on a trailing loss; price/sales still shown");

// --- Band ----------------------------------------------------------------
const many = [];
for (let i = 0; i < 300; i++) {
  const d = new Date(Date.UTC(2015, 0, 5) + i * 7 * 86400000).toISOString().slice(0, 10);
  many.push([d, 10 + (i % 20), 2 + (i % 5) / 10]);
}
const band = longBand(many, 1, 30);
ok(band && band.weeks === 300 && band.lo === 10 && band.hi === 29, "band low / high");
ok(band.median > band.p25 && band.p75 > band.median, "band quartiles ordered");
eq(band.pct, 100, "a value above every week sits at the 100th percentile");
ok(band.points.length < 30 && band.points.every((p) => /^\d{4}-(03|06|09|12)$/.test(p[0]) || p[0] === many[many.length - 1][0].slice(0, 7)), "chart points are quarter ends plus the newest month");
eq(longBand(many.slice(0, LONG_MIN_WEEKS - 1), 1, 10), null, "under two years of weeks: no band");

// --- longValuation check against Yahoo -----------------------------------
// A state whose rebuilt multiples are known: flat close 5, 1,000 shares,
// revenue 100 and net income 10 a quarter -> P/E 125, price/sales 12.5.
const t = [], c = [];
for (let i = 0; i < 160; i++) { t.push(new Date(Date.UTC(2017, 0, 2) + i * 7 * 86400000).toISOString().slice(0, 10)); c.push(5); }
const qRows = [];
for (let y = 2016; y <= 2020; y++) for (const [m, d] of [["03", "31"], ["06", "30"], ["09", "30"], ["12", "31"]]) {
  const end = `${y}-${m}-${d}`;
  const filed = new Date(Date.parse(end + "T00:00:00Z") + 35 * 86400000).toISOString().slice(0, 10);
  qRows.push([end, filed, 100, 10, 1000, filed]);
}
const st = { prices: { AAA: { t, c, splits: [] }, BBB: { t, c, splits: [] } }, sec: { AAA: { rows: qRows }, BBB: { rows: qRows } } };
const lastDay = t[t.length - 1];
const nowLv = new Date(Date.parse(lastDay + "T00:00:00Z") + 3 * 86400000).toISOString();
const lv = longValuation(st, ["AAA", "BBB", "CCC"], (s) => (s === "AAA" ? { pe: 120, ps: 12 } : { pe: 400, ps: 40 }), nowLv);
ok(lv.bands.AAA && lv.bands.AAA.pe && lv.bands.AAA.ps, "a name whose rebuilt multiple matches Yahoo's gets both bands");
eq(lv.bands.AAA.ps.median, 12.5, "price/sales median from the rebuilt weeks");
ok(!lv.bands.BBB && /far from Yahoo/.test(lv.skipped.BBB), "a name 1.5x+ off Yahoo's multiple is left out");
ok(!lv.bands.CCC, "a name with no data gets nothing");
const stale = longValuation(st, ["AAA"], () => ({ pe: 120, ps: 12 }), "2030-01-01T00:00:00Z");
ok(!stale.bands.AAA && /not current/.test(stale.skipped.AAA), "an out-of-date series is left out");

// --- Bands file carries the long range -----------------------------------
const vb = buildValuationBands({ chains: { AAA: { fundamentals: { trailingPE: 120, priceToSales: 12 } } }, symbols: ["AAA"], long: lv.bands, builtAtIso: nowLv });
ok(vb.rows.AAA.pe.long && vb.rows.AAA.ps.long && vb.longNames === 1, "valuation-bands rows carry pe.long / ps.long");
ok(!vb.rows.AAA.fpe || !vb.rows.AAA.fpe.long, "forward P/E has no long range");

// --- Refresh: budgets, failures keep the stored copy ---------------------
const due = longDue({ A: { fetchedAt: "2020-01-01T00:00:00Z" }, B: { fetchedAt: "2020-02-10T00:00:00Z" } }, ["A", "B", "C"], "2020-02-12T00:00:00Z", 7, 5);
eq(due, ["C", "A"], "missing first, then the oldest; fresh names wait");
const chartCalls = [];
const chart = async (sym) => {
  chartCalls.push(sym);
  if (sym === "BAD") throw new Error("Yahoo down");
  return { quotes: t.map((d, i) => ({ date: new Date(d + "T05:00:00Z"), close: 5 + i / 100 })), events: {} };
};
const prev = { version: 1, prices: { BAD: { fetchedAt: null, t: ["2019-01-07"], c: [1], splits: [] } }, sec: {} };
const syms = ["BAD", ...Array.from({ length: 30 }, (_, i) => `S${i}`)];
const secCalls = [];
const fetchText = async (url) => { secCalls.push(url); return JSON.stringify(facts); };
const res = await refreshLongHistory({ prev, symbols: syms, secSymbols: ["S0", "S1"], cikMap: new Map([["S0", 1], ["S1", 2]]), chart, fetchText, nowIso: "2020-02-12T00:00:00Z" });
eq(chartCalls.length, LONG_BUDGET.prices, "a normal build reads at most the price budget");
eq(res.state.prices.BAD.t, ["2019-01-07"], "a failed name keeps its stored weeks");
ok(/Yahoo down/.test(res.state.prices.BAD.error), "and records the error");
ok(secCalls.length === 2 && secCalls[0].includes("CIK0000000001.json"), "SEC companyfacts by padded CIK");
chartCalls.length = 0; secCalls.length = 0;
await refreshLongHistory({ prev: null, symbols: syms, secSymbols: ["S0"], cikMap: new Map([["S0", 1]]), chart, fetchText, nowIso: "2020-02-12T00:00:00Z", decisionRun: true });
ok(chartCalls.length === LONG_BUDGET.decisionPrices && secCalls.length === 0, "Top Picks runs take fewer prices and no SEC reads");
{
  let tick = 0;
  chartCalls.length = 0;
  const r = await refreshLongHistory({ prev: null, symbols: syms, chart, nowIso: "2020-02-12T00:00:00Z", maxMs: 25, clock: () => (tick += 10) });
  ok(chartCalls.length === 2 && r.counts.outOfTime, "the time cap stops the refresh; the rest wait");
}
eq(readLongHistory({ version: 99, prices: { A: {} } }), emptyLongHistory(), "an unknown version starts empty");
await assert.rejects(secTextFetcher({ userAgent: "x", fetchImpl: async () => ({ ok: true, text: async () => "" }) })("https://example.com/x"), /SEC host only/);
checks++;

// --- Registrations ------------------------------------------------------
ok(OPTIONAL_BAKE_KEYS.includes(LONG_HISTORY_KEY), "store key is an optional bake key");
ok(isPremiumKey(LONG_HISTORY_KEY), "store key is private");
ok(hydrationPolicy({ owner: "bake" })(LONG_HISTORY_KEY) && !hydrationPolicy({ owner: "unusual" })(LONG_HISTORY_KEY), "only the bake pulls the store");
ok(OWNER_SETTINGS.some((s) => s.key === "VALUATION_LONG_HISTORY" && s.default === true), "Owner Settings switch");

// --- Commodities long block ----------------------------------------------
const monthly = commodityMonthlyPoints([
  { d: "1989-12-29", v: 5 }, { d: "2000-01-31", v: 20 }, { d: "2000-01-03", v: 10 }, { d: "2000-02-29", v: 30 }, { d: "2000-03-01", v: -1 },
], { shift: false });
eq(monthly, [["2000-01", 20], ["2000-02", 30]], "monthly points: last value per month, from 1990, positive only");
eq(commodityMonthlyPoints([{ d: "2000-01-31", v: 7 }], { shift: true }), [["2000-02", 7]], "a late month-end stamp moves into the month it opens");
const pts = [];
for (let i = 0; i < 180; i++) { const m = new Date(Date.UTC(2011, i, 1)).toISOString().slice(0, 7); pts.push([m, 50 + (i % 30)]); }
const block = commodityLongBlock({ symbol: "CL=F", fetchedAt: "2026-12-07T00:00:00Z", points: pts }, 95, "2026-12-10");
ok(block && block.points[block.points.length - 1][0] === "2026-12" && block.points[block.points.length - 1][1] === 95, "today's reading is the last month");
eq(block.all.pct, 100, "today above every prior month = 100th percentile");
ok(block.all.low.v === 50 && block.all.high.v === 95 && block.y10.months === 120, "low, high and a ten-year window");
eq(commodityLongBlock({ points: pts.slice(0, 10) }, 1, "2026-12-10"), null, "under two years: no block");
const cmp = commodityLongCompare(block, 95, "2026-12-10");
eq(cmp.map((c) => c.key), ["3y", "5y", "10y"], "3 / 5 / 10 year entries");
ok(cmp.every((c) => c.monthly && /^\d{4}-\d{2}$/.test(c.thenDate) && Number.isFinite(c.pct)), "entries are monthly with a % change");
ok(commodityLongFresh({ symbol: "CL=F" }, block, "2026-12-10T00:00:00Z"), "a week-old block is reused");
ok(!commodityLongFresh({ symbol: "CL=F" }, block, "2026-12-20T00:00:00Z"), "an older block is read again");
ok(!commodityLongFresh({ symbol: "BZ=F" }, block, "2026-12-10T00:00:00Z"), "a block for another symbol is not reused");

// --- Fear & Greed: CNN fill and the ten-year keep --------------------------
const fg = appendFearGreedHistory({ snapshots: [{ date: "2026-12-08", score: 40, components: { a: 1 } }] },
  { score: 55, components: { b: 2 }, history: [{ date: "2026-12-07", score: 30 }, { date: "2026-12-08", score: 99 }, { date: "2026-12-10", score: 1 }, { date: "2026-12-05", score: 140 }] },
  "2026-12-10");
eq(fg.snapshots.map((s) => s.date), ["2026-12-07", "2026-12-08", "2026-12-10"], "past CNN days filled, sorted");
eq(fg.snapshots[0], { date: "2026-12-07", score: 30, src: "cnn" }, "a filled day is score only, marked cnn");
eq(fg.snapshots[1], { date: "2026-12-08", score: 99, components: { a: 1 }, build: 40 }, "a saved day takes CNN's close and keeps its components and its own reading");
eq(fg.snapshots[2].score, 55, "today is the build's own snapshot");
// Closed-market days: dropped from the file and never filled (CNN carries a
// point on holidays); a later CNN revision moves a filled day too.
const closed = new Set(["2026-11-26", "2026-11-28", "2026-11-29"]);
const fgs = appendFearGreedHistory({ snapshots: [
  { date: "2026-11-25", score: 21, src: "cnn" }, { date: "2026-11-28", score: 29, components: {} }, { date: "2026-11-27", score: 29.5, components: { c: 3 } },
] }, { score: 30, components: {}, history: [{ date: "2026-11-25", score: 21.34 }, { date: "2026-11-26", score: 21.34 }, { date: "2026-11-27", score: 29.46 }, { date: "2026-11-30", score: 30.03 }] },
"2026-11-30", { isSession: (d) => !closed.has(d) });
eq(fgs.snapshots.map((s) => s.date), ["2026-11-25", "2026-11-27", "2026-11-30"], "holiday and weekend rows dropped, the holiday not filled");
eq(fgs.snapshots[0].score, 21.34, "a filled day follows CNN's latest close");
eq(fgs.snapshots[1].build, 29.5, "the build's reading is kept beside the close");
eq(fgs.snapshots[2], { date: "2026-11-30", score: 30, components: {} }, "today stays the build's reading, never CNN's partial point");
eq(appendFearGreedHistory({ snapshots: [{ date: "2026-12-08", score: 40, components: {} }] }, { score: 41, history: [{ date: "2026-12-08", score: 40 }] }, "2026-12-09").snapshots[0], { date: "2026-12-08", score: 40, components: {} }, "a day already at the close is left alone");
const big = { snapshots: Array.from({ length: FNG_SNAPSHOT_KEEP_DAYS + 5 }, (_, i) => ({ date: new Date(Date.UTC(2000, 0, 1) + i * 86400000).toISOString().slice(0, 10), score: 50 })) };
eq(appendFearGreedHistory(big, { score: 50, history: [] }, "2030-01-01").snapshots.length, FNG_SNAPSHOT_KEEP_DAYS, "capped at ten years");

console.log(`long history smoke passed (${checks} checks)`);
