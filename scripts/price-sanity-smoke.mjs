// Learned per-stock price checks (lib/price-sanity.mjs, R3 2026-12-04), the
// Webull closes log (lib/webull-data/closes.mjs + jobs/webull-closes.mjs) and
// their row in the engine data checks. Run: node scripts/price-sanity-smoke.mjs
// (also run by data-checks-smoke; no npm script, so verify:risk-cost stays
// green).
import assert from "node:assert/strict";
import { learnBaseline, priceSanityIssues, marketMoves, splitLike, SANITY } from "../lib/price-sanity.mjs";
import { checkEngineFeeds, guardEngineInputs, compactChecks, dataChecksLearnedOn, FEEDS } from "../lib/data-checks.mjs";
import { CLOSES_KEY, closeRow, mergeCloses, closesBySymbol, emptyClosesFile, closesSummary, CLOSES_MAX_SESSIONS } from "../lib/webull-data/closes.mjs";
import closesJob from "../lib/webull-data/jobs/webull-closes.mjs";
import { WEBULL_DATA_JOBS } from "../lib/webull-data/jobs/index.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { REQUEST_TIME_EXCLUSIVE_KEYS } from "../lib/data-ownership.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`ok - ${name}`); };

const TODAY = "2026-11-24"; // a Tuesday
const PRIOR = "2026-11-23";

// Seeded noise so every run is the same.
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function weekdays(lastDate, n) {
  const out = [];
  let d = new Date(lastDate + "T12:00:00Z");
  while (out.length < n) { const w = d.getUTCDay(); if (w !== 0 && w !== 6) out.unshift(d.toISOString().slice(0, 10)); d = new Date(d.getTime() - 86400000); }
  return out;
}
// 300 bars of a name with ~1.5% daily moves, two-decimal prices.
function series(seed = 1, { base = 100, vol = 0.015, n = 300, lastDate = PRIOR } = {}) {
  const r = rng(seed);
  let c = base;
  return weekdays(lastDate, n).map((t) => {
    const g = (r() + r() + r() - 1.5) * 2 * vol; // ~N(0, vol)
    const o = Math.round(c * 100) / 100;
    c = Math.max(1, c * (1 + g));
    const cl = Math.round(c * 100) / 100;
    return { t, o, h: Math.round(Math.max(o, cl) * 1.006 * 100) / 100, l: Math.round(Math.min(o, cl) * 0.994 * 100) / 100, c: cl, v: Math.round(1e6 * (0.7 + r())) };
  });
}
const kinds = (issues) => issues.map((x) => x.kind).sort();

await test("a normal name raises nothing, and the baseline is learned from its own bars", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const b = series(seed);
    assert.deepEqual(priceSanityIssues(b, { spot: b[b.length - 1].c * 1.004 }), [], `seed ${seed}`);
  }
  const base = learnBaseline(series(3).slice(0, 250));
  assert.ok(base.sigma > 0.008 && base.sigma < 0.025, `sigma ${base.sigma}`);
  assert.equal(base.n, 250);
  assert.equal(base.zeroVol, 0);
});

await test("frozen closes: 3+ sessions, and longer than the name's own longest run", () => {
  const b = series(5);
  const n = b.length;
  for (const i of [n - 3, n - 2, n - 1]) b[i] = { ...b[i], c: b[n - 4].c };
  const iss = priceSanityIssues(b, {});
  assert.deepEqual(kinds(iss), ["frozen"]);
  assert.equal(iss[0].date, b[n - 1].t);
  assert.match(iss[0].why, /on 4 sessions in a row/);
  // A name that sat on one close for 4 sessions last year does not warn on 4.
  const c = series(5);
  for (const i of [100, 101, 102]) c[i] = { ...c[i], c: c[99].c };
  for (const i of [n - 3, n - 2, n - 1]) c[i] = { ...c[i], c: c[n - 4].c };
  assert.deepEqual(priceSanityIssues(c, {}), []);
  // Two equal closes in a row are normal.
  const d = series(5);
  d[n - 1] = { ...d[n - 1], c: d[n - 2].c };
  assert.deepEqual(priceSanityIssues(d, {}), []);
});

await test("copied bars: always with the same volume, else only for a name that never repeats a bar", () => {
  const b = series(7);
  const n = b.length;
  b[n - 1] = { ...b[n - 2], t: b[n - 1].t };
  const iss = priceSanityIssues(b, {});
  assert.ok(kinds(iss).includes("copy"));
  assert.match(iss.find((x) => x.kind === "copy").why, /volume included/);
  // Same prices, new volume: a copy for this name (it never repeated a bar).
  const c = series(7);
  c[n - 1] = { ...c[n - 2], t: c[n - 1].t, v: c[n - 2].v + 5 };
  assert.ok(kinds(priceSanityIssues(c, {})).includes("copy"));
  // A T-bill-like fund that repeats bars all year: no warning for a new volume.
  const flat = series(8, { vol: 0 });
  flat[flat.length - 1] = { ...flat[flat.length - 2], t: flat[flat.length - 1].t, v: 123 };
  assert.ok(!kinds(priceSanityIssues(flat, {})).includes("copy"));
});

await test("zero volume: only for a name that traded every session in its baseline", () => {
  const b = series(9);
  b[b.length - 2] = { ...b[b.length - 2], v: 0 };
  assert.ok(kinds(priceSanityIssues(b, {})).includes("zero-volume"));
  const c = series(9);
  c[100] = { ...c[100], v: 0 };
  c[c.length - 2] = { ...c[c.length - 2], v: 0 };
  assert.ok(!kinds(priceSanityIssues(c, {})).includes("zero-volume"));
});

await test("spike then revert: big for the name, undone the next session, market quiet", () => {
  const b = series(11);
  const n = b.length, i = n - 3;
  b[i] = { ...b[i], c: Math.round(b[i - 1].c * 1.12 * 100) / 100 };
  b[i + 1] = { ...b[i + 1], c: Math.round(b[i - 1].c * 1.005 * 100) / 100 };
  const iss = priceSanityIssues(b, {});
  assert.deepEqual(kinds(iss), ["spike"]);
  assert.equal(iss[0].date, b[i].t);
  assert.match(iss[0].why, /\+12% close .* the next session undid/);
  // The market moved the same way that day: a real market day, not a print.
  const market = new Map([[b[i].t, 0.08]]);
  assert.deepEqual(priceSanityIssues(b, { market }), []);
  // Two other names moved at least half as far the same way: a real event
  // (the regional banks on 2023-03-13), not one name's bad print.
  const peers = new Map([[b[i].t, [0.12, 0.09, 0.07, 0.001, -0.002]]]);
  assert.deepEqual(priceSanityIssues(b, { dayMoves: peers }), []);
  const onePeer = new Map([[b[i].t, [0.12, 0.09, 0.001, -0.002, 0.003]]]);
  assert.deepEqual(kinds(priceSanityIssues(b, { dayMoves: onePeer })), ["spike"]);
  // A move that held is a move.
  const c = series(11);
  c[i] = { ...c[i], c: Math.round(c[i - 1].c * 1.12 * 100) / 100 };
  c[i + 1] = { ...c[i + 1], c: Math.round(c[i].c * 1.01 * 100) / 100 };
  assert.deepEqual(priceSanityIssues(c, {}), []);
  // Under 6% never counts, whatever the name's volatility.
  const calm = series(12, { vol: 0.003 });
  calm[i] = { ...calm[i], c: Math.round(calm[i - 1].c * 1.05 * 100) / 100 };
  calm[i + 1] = { ...calm[i + 1], c: calm[i - 1].c };
  assert.deepEqual(priceSanityIssues(calm, {}), []);
  // 50%+ belongs to the fixed bad-print check.
  const big = series(11);
  big[i] = { ...big[i], c: Math.round(big[i - 1].c * 1.6 * 100) / 100 };
  big[i + 1] = { ...big[i + 1], c: big[i - 1].c };
  assert.ok(!kinds(priceSanityIssues(big, {})).includes("spike"));
});

await test("the newest bar's spike is judged against today's quote", () => {
  const b = series(13);
  const n = b.length;
  b[n - 1] = { ...b[n - 1], c: Math.round(b[n - 2].c * 0.88 * 100) / 100 };
  const iss = priceSanityIssues(b, { spot: b[n - 2].c * 1.002 });
  assert.deepEqual(kinds(iss), ["spike"]);
  assert.match(iss[0].why, /today's quote undid/);
  assert.deepEqual(priceSanityIssues(b, { spot: b[n - 1].c * 0.99 }), [], "a drop that holds today");
  assert.deepEqual(priceSanityIssues(b, { spot: b[n - 2].c * 1.002, marketToday: 0.06 }), [], "the whole market bounced today");
});

await test("Yahoo vs Webull: learned gap, a 1% line before 5 matches, only the % in the text", () => {
  const b = series(15);
  const n = b.length;
  const wb = new Map();
  for (let i = n - 30; i < n; i++) wb.set(b[i].t, { close: b[i].c * (1 + (i % 2 ? 0.0004 : -0.0003)) });
  assert.deepEqual(priceSanityIssues(b, { webull: wb }), []);
  wb.set(b[n - 2].t, { close: Math.round(b[n - 2].c * 1.012 * 100) / 100 });
  const iss = priceSanityIssues(b, { webull: wb });
  assert.deepEqual(kinds(iss), ["source-gap"]);
  assert.match(iss[0].why, /Yahoo's .* close is -1\.2% from Webull's/);
  assert.ok(!iss[0].why.includes(String(Math.round(b[n - 2].c * 1.012 * 100) / 100)), "no Webull price in the text");
  // Before 5 older matches the line is 1%: 0.8% passes, 1.2% warns.
  const few = new Map([[b[n - 1].t, { close: b[n - 1].c * 1.008 }]]);
  assert.deepEqual(priceSanityIssues(b, { webull: few }), []);
  few.set(b[n - 1].t, { close: b[n - 1].c * 1.012 });
  assert.equal(priceSanityIssues(b, { webull: few }).length, 1);
  // A split ratio is named.
  const sp = new Map([[b[n - 1].t, { close: b[n - 1].c * 4 }]]);
  assert.match(priceSanityIssues(b, { webull: sp })[0].why, /looks like a 4-for-1 stock split/);
  // Stored closes from before a split stay out of the learned usual gap.
  const after = new Map();
  for (let i = n - 30; i < n; i++) after.set(b[i].t, { close: i < n - 15 ? b[i].c * 4 : b[i].c * (1 + (i % 2 ? 0.0004 : -0.0003)) });
  assert.deepEqual(priceSanityIssues(b, { webull: after }), [], "small gaps after the split");
  after.set(b[n - 1].t, { close: b[n - 1].c * 1.008 });
  assert.equal(priceSanityIssues(b, { webull: after }).length, 1, "the learned line still holds after a split");
  assert.equal(splitLike(0.5), "2-for-1");
  assert.equal(splitLike(10.05), "1-for-10");
  assert.equal(splitLike(1.03), null);
});

await test("market moves: the median per date, 5+ names", () => {
  const m = marketMoves({ A: [{ t: "d1", c: 100 }, { t: "d2", c: 101 }], B: [{ t: "d1", c: 100 }, { t: "d2", c: 102 }] });
  assert.equal(m.size, 0);
  const five = Object.fromEntries([1, 2, 3, 4, 5].map((k) => [`N${k}`, [{ t: "d1", c: 100 }, { t: "d2", c: 100 + k }]]));
  assert.ok(Math.abs(marketMoves(five).get("d2") - 0.03) < 1e-9);
});

await test("Webull closes: only a same-day closing read, merged by date, capped", () => {
  const ms = Date.parse("2026-11-23T21:00:00Z"); // 16:00 ET
  assert.deepEqual(closeRow({ symbol: "AAA", close: "101.5", pre_close: "100", volume: "123", last_trade_time: ms }, "2026-11-23"), ["2026-11-23", 101.5, 100, 123]);
  assert.equal(closeRow({ symbol: "AAA", close: "101.5", last_trade_time: ms }, "2026-11-24"), null, "a trade on another day");
  assert.equal(closeRow({ symbol: "AAA", close: "0", last_trade_time: ms }, "2026-11-23"), null);
  const f = emptyClosesFile();
  mergeCloses(f, { AAA: ["2026-11-20", 99, 98, 1] });
  mergeCloses(f, { AAA: ["2026-11-23", 101.5, 99, 1], BBB: ["2026-11-23", 50, 49, 1] });
  mergeCloses(f, { AAA: ["2026-11-23", 101.6, 99, 1] });
  assert.equal(f.rows.AAA.length, 2);
  assert.equal(f.rows.AAA[1][1], 101.6, "a later read of a date replaces it");
  assert.equal(f.lastDate, "2026-11-23");
  assert.deepEqual(closesSummary(f), { names: 2, lastDate: "2026-11-23" });
  const by = closesBySymbol(f);
  assert.equal(by.AAA.get("2026-11-20").close, 99);
  assert.equal(closesBySymbol(emptyClosesFile()), null);
  const big = emptyClosesFile();
  for (const d of weekdays("2026-11-23", CLOSES_MAX_SESSIONS + 10)) mergeCloses(big, { AAA: [d, 1, 1, 1] });
  assert.equal(big.rows.AAA.length, CLOSES_MAX_SESSIONS);
});

await test("the closes job: plans once after the close on the session's own date, saves only closing rows", async () => {
  assert.ok(WEBULL_DATA_JOBS.includes(closesJob));
  const at = Date.parse("2026-11-23T21:45:00Z"); // 16:45 ET Monday
  const ctx = { date: "2026-11-23", phase: "close", nowMs: at, tickers: ["AAA", "BBB", "SPY"], funds: ["SPY"] };
  const state = {};
  const items = closesJob.plan(state, ctx);
  assert.deepEqual(items.map((x) => [x.category, x.symbols]), [["US_STOCK", ["AAA", "BBB"]], ["US_ETF", ["SPY"]]]);
  assert.deepEqual(closesJob.plan(state, ctx), [], "once per date");
  assert.deepEqual(closesJob.plan({}, { ...ctx, nowMs: Date.parse("2026-11-24T13:00:00Z") }), [], "a next-morning read of the prior session is skipped");
  assert.deepEqual(closesJob.plan({}, { ...ctx, phase: "intraday" }), []);
  const ms = Date.parse("2026-11-23T21:00:00Z");
  const client = { get: async (path, q) => {
    assert.equal(path, "/market-data/stocks/snapshots/list");
    if (q.category === "US_STOCK") return [{ symbol: "AAA", close: "10.5", pre_close: "10", volume: "5", last_trade_time: ms }];
    return [{ symbol: "BBB", close: "20", pre_close: "19", last_trade_time: Date.parse("2026-11-20T21:00:00Z") }];
  } };
  const out = await closesJob.run(items[0], client, ctx);
  assert.equal(out.more.length, 1, "a name missing from US_STOCK is asked once in US_ETF");
  assert.equal(out.more[0].category, "US_ETF");
  const again = await closesJob.run(out.more[0], client, ctx);
  assert.equal(again.more.length, 0, "no second retry");
  const mem = new Map(), counts = {};
  const store = { get: async (k) => (mem.has(k) ? Buffer.from(mem.get(k)) : null), put: async (k, v) => { mem.set(k, v); } };
  await closesJob.save([...out.records, ...again.records], store, { ...ctx, count: (k, n = 1) => { counts[k] = (counts[k] || 0) + n; } });
  const saved = JSON.parse(mem.get(CLOSES_KEY));
  assert.deepEqual(Object.keys(saved.rows), ["AAA"]);
  assert.equal(counts["closes-names"], 1);
  assert.equal(counts["closes-skipped"], 1, "BBB's last trade was on another day");
  assert.equal(closesJob.switchKey, "WEBULL_CLOSES_LOG");
  assert.ok(REQUEST_TIME_EXCLUSIVE_KEYS.has(CLOSES_KEY), "no workflow pushes the closes log");
  assert.ok(isPremiumKey(CLOSES_KEY), "Owner-only");
});

await test("the engine data checks carry one warning-only row, never guarded, off by its switch", () => {
  const names = ["A1", "A2", "A3", "A4", "A5", "A6"];
  const barMap = Object.fromEntries(names.map((s, k) => [s, series(20 + k, { lastDate: PRIOR })]));
  // A2 froze for 3 sessions; A3's Yahoo close disagrees with Webull's.
  const n = barMap.A2.length;
  const fc = barMap.A2[n - 4].c;
  for (const i of [n - 3, n - 2, n - 1]) barMap.A2[i] = { ...barMap.A2[i], o: fc, h: fc, l: fc, c: fc, v: 1000 + i };
  const wfile = emptyClosesFile();
  for (const s of names) for (const b of barMap[s].slice(-20)) mergeCloses(wfile, { [s]: [b.t, s === "A3" && b.t === PRIOR ? Math.round(b.c * 1.05 * 100) / 100 : b.c, null, 1] });
  const chains = Object.fromEntries(names.map((s) => [s, { spot: barMap[s][barMap[s].length - 1].c }]));
  const input = { tickers: names, isEtf: () => false, chains, barsOf: (s) => barMap[s], webullCloses: wfile };
  const opts = { today: TODAY, builtAtIso: `${TODAY}T16:00:00Z`, mode: "guard", universe: names, stocks: names };
  const c = checkEngineFeeds(input, opts);
  const row = c.feeds.find((f) => f.id === "price-sanity");
  assert.equal(row.state, "warn");
  assert.equal(row.guarded, false);
  assert.deepEqual(Object.keys(row.names).sort(), ["A2", "A3"]);
  assert.equal(row.crossChecked, 6);
  assert.match(row.detail, /frozen close/);
  assert.match(row.detail, /Yahoo and Webull disagree/);
  assert.ok(!/\d+\.\d{2}\b(?!%)/.test(row.detail.replace(/same close \([^)]*\)/g, "")), "no Webull price in the detail");
  const g = guardEngineInputs(input, c);
  assert.deepEqual(g.dataGuard.names, {}, "warnings never take a name away");
  assert.ok(compactChecks(c).feeds.some((f) => f.id === "price-sanity"));
  assert.ok(FEEDS.some((f) => f.id === "price-sanity"));
  // Without Webull closes the row says the cross-check is not running.
  const noWb = checkEngineFeeds({ ...input, webullCloses: null }, opts).feeds.find((f) => f.id === "price-sanity");
  assert.match(noWb.detail, /no Webull closes saved yet/);
  // A crash in the learned check is a warning, never a fail.
  const boom = checkEngineFeeds({ ...input, barsOf: (sym) => { if (sym === "A1") return [{ get t() { throw new Error("bad bar"); } }]; return barMap[sym]; } }, opts);
  assert.equal(boom.feeds.find((f) => f.id === "price-sanity").state, "warn");
    // The switch: off = no row at all.
  assert.ok(!checkEngineFeeds(input, { ...opts, learned: false }).feeds.some((f) => f.id === "price-sanity"));
  assert.equal(dataChecksLearnedOn({}), true);
  assert.equal(dataChecksLearnedOn({ DATA_CHECKS_LEARNED: "0" }), false);
  assert.equal(dataChecksLearnedOn({ DATA_CHECKS_LEARNED: "false" }), false);
  assert.equal(ownerSettingDef("DATA_CHECKS_LEARNED")?.scope, "build");
  assert.equal(ownerSettingDef("WEBULL_CLOSES_LOG")?.scope, "site");
  assert.ok(SANITY.inspect >= 2);
});

console.log(`price-sanity-smoke: ${passed} passed`);
