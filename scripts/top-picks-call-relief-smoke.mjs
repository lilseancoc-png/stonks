// Smoke test: the Top Picks call relief (lib/top-picks-call-relief.mjs,
// 2026-12-02). Replays the real market-tape days from Oct 7 to Dec 1 2026
// (regime-history.json axis scores) and checks the relief fires only on
// Dec 1, then checks the wiring into the Top Picks scoring, lanes and the
// Owner Settings row. No network, no AI.
import assert from "node:assert/strict";
import { callRelief, riskOffRun, stockAxesAgainst, reliefApplies, reliefAssessment, callReliefEnabled, callReliefSessions, CALL_RELIEF_VERSION } from "../lib/top-picks-call-relief.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

// date, state, indexes, vix, credit, breadth (the stock votes), from
// regime-history.json as read on 2026-12-02.
const DAYS = [
  ["2026-10-07", "neutral", 0, 1, 0, 0], ["2026-10-08", "risk-off", -1, 1, 0, 0], ["2026-10-09", "neutral", 0, 1, 0, 0],
  ["2026-10-12", "risk-off", 0, 1, 0, 0], ["2026-10-13", "neutral", 0, 0, 0, 0], ["2026-10-14", "severe-risk-off", -1, 0, -1, 0],
  ["2026-10-15", "risk-off", 0, 0, -1, 0], ["2026-10-16", "severe-risk-off", -2, -1, -1, 0], ["2026-10-19", "neutral", 1, -1, 0, 0],
  ["2026-10-20", "risk-off", -1, 0, 0, 0], ["2026-10-21", "risk-on", 0, 1, 0, 0], ["2026-10-22", "severe-risk-off", -2, -1, 0, 0],
  ["2026-10-23", "risk-off", 0, 0, 0, 0], ["2026-10-26", "neutral", 1, 0, 0, 0], ["2026-10-27", "neutral", 1, 0, 0, 0],
  ["2026-10-28", "risk-on", 0, 0, 0, 0], ["2026-10-29", "risk-off", -1, 1, 0, 0], ["2026-11-01", "neutral", -2, 0, 0, 0],
  ["2026-11-02", "risk-off", -1, -1, 0, 0], ["2026-11-03", "risk-off", -1, -1, 0, 0], ["2026-11-04", "risk-on", 1, 1, 0, 0],
  ["2026-11-05", "severe-risk-off", -2, -2, 0, -1], ["2026-11-06", "risk-off", 1, -2, 0, 0], ["2026-11-09", "neutral", 2, 0, 0, 0],
  ["2026-11-10", "severe-risk-off", 0, 0, 0, 0], ["2026-11-11", "risk-off", 2, 1, 0, 0], ["2026-11-12", "severe-risk-off", 0, 0, 0, 0],
  ["2026-11-13", "severe-risk-off", 0, 0, 0, 0], ["2026-11-16", "severe-risk-off", -2, -2, 0, 0], ["2026-11-17", "severe-risk-off", -1, -2, 0, -1],
  ["2026-11-18", "severe-risk-off", -1, -2, 0, -1], ["2026-11-19", "severe-risk-off", -2, -2, 0, -1], ["2026-11-20", "severe-risk-off", -2, -2, -1, -1],
  ["2026-11-23", "risk-off", 2, -2, -1, -1], ["2026-11-24", "severe-risk-off", -1, -2, 0, -1], ["2026-11-25", "severe-risk-off", -1, -2, 0, -1],
  ["2026-11-27", "insufficient-data", 2, null, 0, 0], ["2026-11-29", "risk-off", 2, -1, null, 0], ["2026-11-30", "risk-off", 0, -1, 0, 0],
  ["2026-12-01", "risk-off", 1, 0, 0, 0],
].map(([date, state, indexes, vix, credit, breadth]) => ({ date, state, axisScores: Object.fromEntries(Object.entries({ indexes, vix, credit, breadth }).filter(([, v]) => v != null)) }));
const regimeOf = (d) => ({ state: d.state, axes: Object.fromEntries(Object.entries(d.axisScores).map(([k, v]) => [k, { score: v }])) });
const at = (date) => `${date}T16:05:00.000Z`; // 11:05 ET
const opts = { enabled: true, sessions: 5 };

// 1. Replay: the relief fires on Dec 1 only (the Nov 10-13 rates shock is
//    inside the 5-session wait; every later risk-off day had stocks falling).
const fired = [];
DAYS.forEach((d, i) => {
  const r = callRelief(regimeOf(d), DAYS.slice(0, i), at(d.date), opts);
  if (r?.active) fired.push(d.date);
  if (!["risk-off", "severe-risk-off"].includes(d.state)) assert.equal(r, null, `${d.date}: no read off a risk-off tape`);
});
assert.deepEqual(fired, ["2026-12-01"], `relief fired on ${fired.join(", ")}`);
const dec1 = callRelief(regimeOf(DAYS.at(-1)), DAYS.slice(0, -1), at("2026-12-01"), opts);
// Nov 10-25 (12 weekday rows; Nov 27 too little data, Nov 29 a Sunday) + Nov 30 + Dec 1.
assert.equal(dec1.run, 14, `Dec 1 run ${dec1.run}`);
assert.equal(dec1.version, CALL_RELIEF_VERSION);
assert.ok(/neutral tape/.test(dec1.reason));
const nov13 = callRelief(regimeOf(DAYS[27]), DAYS.slice(0, 27), at("2026-11-13"), opts);
assert.equal(nov13.run, 4); assert.equal(nov13.active, false, "a 4-session rates shock still raises the bar");
assert.ok(/4 of the 5 sessions/.test(nov13.reason));
// With a 3-session wait the Nov 12-13 shock days would have fired (why 5).
const three = DAYS.map((d, i) => callRelief(regimeOf(d), DAYS.slice(0, i), at(d.date), { enabled: true, sessions: 3 })).map((r, i) => r?.active ? DAYS[i].date : null).filter(Boolean);
assert.deepEqual(three, ["2026-11-12", "2026-11-13", "2026-12-01"]);

// 2. Pieces.
assert.equal(stockAxesAgainst({ vix: 0 }), null, "no index read, no relief");
assert.deepEqual(stockAxesAgainst({ indexes: 1, vix: -1, credit: 0 }), ["vix"]);
// The tape's placeholder 0 with no SPY/QQQ read is not a calm stock vote
// (audit 2026-12-04): the relief must not fire on it.
for (const label of ["no index data", "index axis off"]) {
  const blind = { state: "risk-off", axes: { indexes: { score: 0, label }, vix: { score: 0 }, credit: { score: 0 }, breadth: { score: 0 } } };
  const r = callRelief(blind, DAYS.slice(0, -1), at("2026-12-01"), opts);
  assert.equal(r.active, false, `${label}: no relief`); assert.ok(/no index read/.test(r.reason), r.reason);
}
assert.equal(riskOffRun([], "2026-12-01", true), 1);
assert.equal(riskOffRun([{ date: "2026-12-01", state: "risk-off" }], "2026-12-01", true), 1, "today's own history row is not counted twice");
assert.equal(callRelief(regimeOf(DAYS.at(-1)), DAYS.slice(0, -1), at("2026-12-01"), { enabled: false, sessions: 5 }), null, "switch off");
assert.equal(callReliefEnabled({ PICKS_CALL_RELIEF: "0" }), false); assert.equal(callReliefEnabled({}), true);
assert.equal(callReliefSessions({}), 5); assert.equal(callReliefSessions({ PICKS_CALL_RELIEF_SESSIONS: "3" }), 3); assert.equal(callReliefSessions({ PICKS_CALL_RELIEF_SESSIONS: "x" }), 5);
assert.equal(reliefApplies(dec1, "call", 1), true);
assert.equal(reliefApplies(dec1, "put", 1), false, "puts keep the risk-off rules");
assert.equal(reliefApplies(dec1, "call", 0), false, "gold and bond funds have no market side");
assert.equal(reliefApplies(dec1, "call", -1), false, "volatility funds are left alone");
assert.deepEqual(reliefAssessment({ state: "risk-off", base: 0.73, confirmation: 0.05 }, 1), { state: "neutral", base: 1, confirmation: 0.05 });

// 3. Wiring in the build: a Dec 1-like tape, one stock call, one stock put.
process.env.PICKS_CALL_RELIEF = "";
const B = await import("./build.mjs");
const mr = { state: "risk-off", stress: -1.7, axes: { indexes: { score: 1 }, vix: { score: 0 }, credit: { score: 0 }, breadth: { score: 0 }, yields: { score: -1 }, fed: { score: -1 }, commodity: { score: -1 }, twoY: { score: -1 } } };
const assessment = { state: "risk-off", ready: true, base: 0.75, confirmation: 0, reasons: ["risk-off market"], asOf: at("2026-12-01"), trajectory: "stable", callRelief: dec1 };
const row = (sym, total) => ({ sym, total, preRegimeTotal: total, base: total, data: { spot: 100, fundamentals: {}, technicals: {} }, pillars: {} });
const prepared = B.prepareTopPicksScoring({ scored: [row("DIS", 11), row("NKE", -9)], regimeBand: "risk-off" }, { macroRegime: mr }, assessment);
const call = prepared.scored.find((r) => r.sym === "DIS"), put = prepared.scored.find((r) => r.sym === "NKE");
assert.equal(call.callRelief, true);
assert.equal(call.marketAdjustment.multiplier, 1, `call multiplier ${call.marketAdjustment.multiplier}`);
assert.equal(call.total, 11, `DIS keeps its 11.0 (got ${call.total}); it was cut to 7.7 on Dec 1`);
assert.equal(call.marketAdjustment.marketState, "risk-off", "the adjustment keeps the real market state");
assert.equal(call.marketAdjustment.callRelief, CALL_RELIEF_VERSION);
assert.ok(call.marketAdjustment.reasons.some((x) => /neutral tape/.test(x)), "the grader is told why");
assert.equal(put.callRelief, undefined);
assert.ok(put.marketAdjustment.multiplier > 1, "the put keeps the risk-off multiplier");
assert.equal(B.marketLaneFor(call, "call", "risk-off"), null, "a relieved call has no lane: the base bar");
assert.equal(B.marketLaneBar(B.marketLaneFor(call, "call", "risk-off"), 7), 7);
assert.equal(B.marketLaneFor(put, "put", "risk-off"), "with");
assert.equal(B.marketLaneFor({ ...call, callRelief: undefined }, "call", "risk-off"), "against", "without the relief the call is against the market");
// Off the relief (no callRelief on the assessment) nothing changes.
const plain = B.prepareTopPicksScoring({ scored: [row("DIS", 11)], regimeBand: "risk-off" }, { macroRegime: mr }, { ...assessment, callRelief: undefined });
assert.equal(plain.scored[0].callRelief, undefined);
assert.ok(plain.scored[0].marketAdjustment.multiplier < 1);
// The market context attaches the read only on a risk-off tape.
const ctx = B.buildTopPicksMarketContext({}, { macroRegime: { ...mr, state: "neutral" } }, at("2026-12-01"), { regimeHistory: { days: DAYS.slice(0, -1) } });
assert.equal(ctx.callRelief, undefined);

// 4. Owner Settings row.
const def = ownerSettingDef("PICKS_CALL_RELIEF");
assert.ok(def && def.kind === "switch" && def.default === true && def.picks === true && def.scope === "build" && def.tab === "Top Picks");

console.log("top-picks-call-relief-smoke: ok (relief fires on Dec 1 only in the Oct 7-Dec 1 replay)");
