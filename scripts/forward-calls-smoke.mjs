#!/usr/bin/env node
// Forward calls log (fix 8 of the look-ahead review): samples of one stock
// never overlap, each is graded in the units it was said in, and the
// Calibration lab rows. No network. Run: node scripts/forward-calls-smoke.mjs
import assert from "node:assert/strict";
import { updateForwardCalls, forwardCallSources, eventMoveRows, macroMoveRows, forwardCallsOn, FORWARD_CALLS_KEY } from "../lib/forward-calls.mjs";
import { scoreSource } from "../lib/labs/calibration.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };
const add = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const T0 = "2027-01-06";
// Weekday bars from `from`, `n` of them, price by index.
const series = (from, to, f) => { const out = []; for (let d = from, i = 0; d <= to; d = add(d, 1)) { const w = new Date(`${d}T12:00:00Z`).getUTCDay(); if (w === 0 || w === 6) continue; const c = f(d, i++); out.push({ t: d, h: c * 1.01, l: c * 0.99, c }); } return out; };
const curve = (days) => ({ date: add(T0, days), days, at: (q) => ({ 0.1: 80, 0.5: 99, 0.9: 122 })[q], below: (K) => (K < 60 ? null : Math.max(0, Math.min(1, (K - 60) / 80))) });
const flat = { ABC: series("2026-12-01", "2027-01-05", () => 100), SPY: series("2026-12-01", "2027-01-05", () => 600) };
const ctx = (over = {}) => ({
  today: T0, nowIso: `${T0}T16:00:00Z`, symbols: ["ABC", "SPY"], sessionOn: true,
  barsOf: (s) => flat[s] || [], spotOf: (s) => ({ ABC: 100, SPY: 600 })[s] ?? null,
  curvesOf: (s) => (s === "ABC" ? [curve(9), curve(30), curve(93)] : null), levelsOf: () => [{ price: 88 }, { price: 130 }, { price: 50 }],
  viewOf: (s) => (s === "ABC" ? { gapPts: 12, valueGapPct: -5, demandWorse: 30 } : null), estimateOf: () => ({ end: "2028-01-31", eps: 5 }), estimateAt: () => 5, ...over,
});

const first = updateForwardCalls(null, ctx());
test("logs one 30-day, one 90-day and one 91-day view; nothing outside a session or when off", () => {
  assert.deepEqual(first.state.open.map((e) => [e.k, e.h ?? null, e.x]), [["o", 30, add(T0, 30)], ["o", 90, add(T0, 93)], ["v", null, add(T0, 91)]]);
  const o = first.state.open[0];
  assert.deepEqual([o.q, o.d, o.u, o.px, o.b, o.sp], [[80, 99, 122], 0.38, 0.37, 100, "2027-01-05", 100]);
  assert.deepEqual(o.lv.map((x) => x.slice(0, 3)), [[88, -1, 0.35], [130, 1, 0.13]], "a price past the quotes is left out");
  assert.equal(updateForwardCalls(null, ctx({ sessionOn: false })).stats.logged, 0);
  assert.equal(updateForwardCalls(null, ctx({ logOn: false })).stats.logged, 0);
  assert.equal(updateForwardCalls(null, ctx({ spotOf: (s) => (s === "ABC" ? 250 : 600) })).stats.logged, 0, "a price far from the last close is not logged");
});
test("no new sample until the last one's date has passed", () => {
  assert.equal(updateForwardCalls(first.state, ctx()).stats.logged, 0, "a second build the same day");
  assert.equal(updateForwardCalls(first.state, ctx({ today: add(T0, 1) })).stats.logged, 0);
  assert.equal(updateForwardCalls(first.state, ctx({ today: add(T0, 29), symbols: ["ABC"], barsOf: (s) => flat[s].map((b) => ({ ...b, t: add(b.t, 28) })) })).stats.logged, 0, "one day before the 30-day sample's expiry");
  const later = add(T0, 30), l = { ABC: series("2026-12-01", add(later, -1), () => 100), SPY: series("2026-12-01", add(later, -1), () => 600) };
  const next = updateForwardCalls(first.state, ctx({ today: later, barsOf: (s) => l[s], curvesOf: () => [{ ...curve(30), date: add(later, 30) }], viewOf: () => null }));
  assert.deepEqual(next.state.open.filter((e) => e.on === later).map((e) => e.h), [30, 30]);
});
test("graded at the expiry close, a 2-for-1 split in between read in the old units", () => {
  const end = add(T0, 100);
  // The stock falls to 85 (old units) by day 30, dips to 80 on the way, and
  // splits: every close, old ones too, now reads half.
  const abc = series("2026-12-01", end, (d) => (d < T0 ? 100 : d === add(T0, 14) ? 82 : d <= add(T0, 31) ? 85 : 125) / 2);
  const bars = { ABC: abc, SPY: series("2026-12-01", end, (d) => (d < T0 ? 600 : 630)) };
  const out = updateForwardCalls(first.state, ctx({ today: end, sessionOn: false, barsOf: (s) => bars[s], estimateAt: () => 2.3 }));
  assert.deepEqual([out.stats.graded, out.state.open.length], [3, 0]);
  const [m1, m3, v] = out.state.done;
  assert.deepEqual([m1.a, m1.d, m1.u], [85, [0.38, 1], [0.37, 0]]);
  assert.deepEqual(m1.lv, [[0.35, 1, 0.7, 1], [0.13, 0, 0.25, 0]]);
  assert.deepEqual([m3.a, m3.u], [125, [0.37, 1]]);
  assert.deepEqual(m3.lv.map((x) => [x[1], x[3]]), [[0, 1], [0, 0]], "touched on the way, not past it at the end");
  assert.deepEqual([v.r, v.m, v.c], [0.25, 0.05, -0.08], "EPS 5 is 2.50 after the split; 2.30 is a cut of 8%");
  const src = Object.fromEntries(forwardCallSources(out.state).map((s) => [s.id, s]));
  assert.deepEqual([src["opt-range-30"].rows[0].actual, src["opt-down-30"].rows[0].y, src["opt-level-touch"].rows.length], [85, 1, 4]);
  assert.deepEqual([src["gap-vs-spy"].rows[0], src["umbrella-vs-spy"].rows[0].s, src["umbrella-demand"].rows[0].y], [{ s: 12, y: 1, t: add(T0, 91) }, -5, 1]);
  for (const s of Object.values(src)) assert.equal(scoreSource(s).verdict, "few");
});
test("waits for the close; a stock that left the data is let go after a month", () => {
  const x = add(T0, 30);
  const before = { ABC: series("2026-12-01", add(x, -1), () => 100), SPY: series("2026-12-01", add(x, -1), () => 600) };
  assert.equal(updateForwardCalls(first.state, ctx({ today: x, sessionOn: false, barsOf: (s) => before[s] })).state.open.length, 3);
  const gone = updateForwardCalls(first.state, ctx({ today: add(T0, 62), sessionOn: false, barsOf: () => [] }));
  assert.deepEqual([gone.state.open.length, gone.state.lapsed], [2, 1]);
});
test("event moves: from the last close before it was said to the expiry named", () => {
  const bars = series("2027-01-04", "2027-01-20", (d) => (d < "2027-01-13" ? 100 : 107));
  const e = { kind: "company", date: "2027-01-13", predictedAt: "2027-01-13T14:00:00Z", predicted: { implied: [{ sym: "ABC", through: "2027-01-15", toDatePct: 5 }] } };
  assert.deepEqual(eventMoveRows([e, { ...e, kind: "earnings" }], () => bars), [{ lo: -5, hi: 5, actual: 7, t: "2027-01-13" }]);
  assert.deepEqual(eventMoveRows([{ ...e, predictedAt: "2027-01-13T21:30:00Z" }], () => bars)[0].actual, 0, "said after the close: that day is already in");
  assert.deepEqual(eventMoveRows([e], () => bars.filter((b) => b.t < "2027-01-15")), []);
});
test("macro moves: the move to expect against SPY that day", () => {
  const e = { kind: "fomc", date: "2027-01-27", predicted: { expected: { pct: 0.75 } }, moves: { SPY: { duringPct: -0.9 } } };
  const old = { kind: "cpi-mom", date: "2026-12-10", predicted: { typicalAbsPct: 0.7 }, moves: { SPY: { duringPct: 1 } } };
  assert.deepEqual(macroMoveRows([e, old, { ...e, moves: undefined }]), [{ lo: -0.75, hi: 0.75, actual: -0.9, t: "2027-01-27" }]);
  const ids = (journal) => forwardCallSources(first.state, { journal }).map((s) => s.id);
  assert.ok(ids([e]).includes("macro-moves")); assert.ok(!ids([old]).includes("macro-moves"), "nothing said yet, no row");
});
test("Owner-only, with a switch", () => {
  assert.ok(isPremiumKey(FORWARD_CALLS_KEY));
  assert.deepEqual([forwardCallsOn({}), forwardCallsOn({ FORWARD_CALLS: "0" })], [true, false]);
});
console.log(`forward-calls-smoke: ${passed} passed`);
