#!/usr/bin/env node
// Core engines in weekly parts (2027-01-11, ENGINES_CORE_WEEKLY;
// lib/engines/core.mjs standParts, docs/engines.md "Core engines in weekly
// parts"). Run: node scripts/core-weekly-smoke.mjs (scripts/engines-smoke.mjs
// runs it too). Made-up prices on the real calendar, no network, no AI.
import assert from "node:assert/strict";
import { ENGINES, CORE_WEEKLY, engineSwitches, engineSpecs } from "../lib/engines/config.mjs";
import { emptyRecord, emptyState, stepBook } from "../lib/engines/book.mjs";
import { quoteContract, openSharesOf, heldUsd } from "../lib/engines/contracts.mjs";
import { monthEnds, addCheckReads } from "../lib/engines/features.mjs";
import { nextCheck, weeklyOn } from "../lib/engines/core.mjs";
import { navPlan, navSpecs, navLimitWhy } from "../lib/engines/nav-sizing.mjs";
import { buildEnginesView, corePeakUsd } from "../lib/engines/index.mjs";
import { tradeUsd } from "../lib/engines/record.mjs";
import { runBacktest } from "../lib/engines/backtest.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { addSessions, previousTradingDate } from "../lib/us-equity-calendar.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };

const DAYS = []; for (let d = "2025-10-01"; d < "2027-06-30"; d = addSessions(d, 1)) DAYS.push(d);
// A view as of the morning of `today`: closes through the session before.
const viewOf = (sym, px, today, { etf = true, spot = null } = {}) => {
  const t = DAYS.slice(0, DAYS.indexOf(previousTradingDate(today)) + 1), c = t.map((d, i) => px(d, i)), P = { S: { t, c }, n: t.length };
  const v = { sym, isEtf: etf, spot: spot ?? px(today, t.length), f: { c: c.at(-1), atr: 2 }, mo: monthEnds(P, P.n - 1, today, 14) };
  Object.defineProperty(v, "closes", { value: (k) => c.slice(-k), enumerable: false });
  return addCheckReads(v, P, P.n - 1, today);
};
// Momentum ranks on the close a month before the check against the one twelve
// months before it. S00 to S24 rose by 100% down to 4% in the summer of 2026
// and sit at $100. A name in `jumps` was at another price from one date to
// another, which moves only the checks whose month-ago close falls in there.
const names = Array.from({ length: 25 }, (_, i) => `S${String(i).padStart(2, "0")}`);
const mom = (today, { jumps = {}, spots = {} } = {}) => {
  const v = { SPY: viewOf("SPY", (d, i) => 400 + i / 5, today), QQQ: viewOf("QQQ", (d, i) => 300 + i / 5, today), TLT: viewOf("TLT", () => 100, today) };
  names.forEach((s, i) => { const lo = 100 / (1 + (25 - i) * 0.04); v[s] = viewOf(s, (d) => { const j = (jumps[s] || []).find(([a, b]) => d >= a && d <= b); return j ? j[2] : d < "2026-07-01" ? lo : 100; }, today, { etf: false, spot: spots[s] ?? null }); });
  return v;
};
const sw = engineSwitches({});
const specsOf = (fixes) => engineSpecs(fixes, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);
const base = specsOf(sw.fixes), monthly = specsOf({ ...sw.fixes, coreWeekly: false });
const plan = navPlan({ nav: 10000000, scale: 1, factors: null, source: "webull", asOf: "2027-01-04T15:00:00Z" });
const flat = (sp) => Object.fromEntries(Object.entries(sp).map(([k, s]) => [k, s.core ? { ...s, volTarget: null } : s]));
const on = flat(navSpecs(base, plan)), off = flat(navSpecs(monthly, plan));
const LOT = on.momentum.lotUsd, FULL = Math.floor(LOT / 100), Q = Math.floor(Math.round(LOT / 4) / 100);
const run = (b, today, over = {}, viewOver = {}) => {
  const views = over.views || mom(today, viewOver), nowIso = over.at || `${today}T16:00:00.000Z`; delete over.views;
  const out = stepBook(b.state, b.record, { nowIso, today, views, ctx: { date: today, byId: views, macro: { cash12: 4 }, regime: { cell: "up-calm" }, macroState: "neutral" },
    quote: (t) => (views[t.symbol] ? quoteContract({ spot: views[t.symbol].spot, chains: {} }, t.contract, { nowMs: Date.parse(nowIso) }) : null),
    pick: () => ({ skip: "no options here" }), flagshipOpen: [], coverage: null, shares: true, engines: ["momentum"], specs: on, navPlan: plan, sizing: { mode: "risk", budget: 10000, conviction: true, nav: plan.nav }, ...over });
  assert.deepEqual(out.errors || [], [], today);
  // Whatever happened, every open lot's parts add up to the shares it has.
  for (const t of b.record.open) if (t.slices) assert.ok(Math.abs(t.slices.reduce((a, x) => a + x, 0) - openSharesOf(t)) < 1e-6 && t.slices.every((x) => x >= 0), `${t.tradeId} ${t.slices} of ${openSharesOf(t)}`);
  return out;
};
const book = () => ({ state: emptyState(), record: emptyRecord() });
const jan4 = (over, viewOver) => { const b = book(); run(b, "2027-01-04", over, viewOver); return b; };
const held = (b, sym) => b.record.open.filter((t) => t.symbol === sym).reduce((a, t) => a + openSharesOf(t), 0);
const slicesOf = (b, sym) => b.record.open.filter((t) => t.symbol === sym).reduce((a, t) => a.map((x, k) => x + (t.slices?.[k] || 0)), [0, 0, 0, 0]);
const moves = (out) => [out.opened.length, out.closed.length, out.trimmed.length];
// S12 was at $300 around December 7, so only the check at +5 sessions ranks it.
const S12 = { jumps: { S12: [["2026-12-04", "2026-12-09", 300]] } };

ok("the switch, the rules step and the setting", () => {
  assert.equal(sw.fixes.coreWeekly, true); assert.equal(engineSwitches({ ENGINES_CORE_WEEKLY: "0" }).fixes.coreWeekly, false);
  const d = ownerSettingDef("ENGINES_CORE_WEEKLY"); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build"); assert.match(d.help, /January 11, 2027/); assert.match(d.help, /Changes no Top Pick/);
  assert.deepEqual([...CORE_WEEKLY.days], [0, 5, 10, 15]); assert.equal(CORE_WEEKLY.from, "2027-01-11");
  for (const id of ["trend", "momentum", "rotation"]) {
    assert.match(base[id].rules.note, /^New rules \(weekly parts\)/); assert.equal(base[id].rules.date, "2027-01-11"); assert.match(base[id].rules.key, /\|corebal:coreResize\|coreweekly:coreWeekly$/);
    assert.equal(base[id].rules.n, monthly[id].rules.n + 1); assert.equal(monthly[id].weekly, null); assert.match(monthly[id].rules.note, /core rebalance/); assert.notEqual(monthly[id].rules.key, base[id].rules.key);
  }
  for (const id of ["technicals", "reversion", "fundamentals"]) assert.ok(!/coreweekly/.test(ENGINES[id].rules.key || "") && !ENGINES[id].weekly, id);
  assert.equal(weeklyOn(on.momentum, "2027-01-08"), false); assert.equal(weeklyOn(on.momentum, "2027-01-11"), true); assert.equal(weeklyOn(off.momentum, "2027-01-11"), false); assert.equal(weeklyOn(on.trend, "2027-01-11"), true); assert.equal(weeklyOn(off.trend, "2027-01-11"), false);
});

ok("the check days and the days they trade, holidays included", () => {
  const at = (today) => { const v = viewOf("SPY", () => 400, today); return CORE_WEEKLY.days.map((k) => v.checks(k).at(-1).d); };
  assert.deepEqual(at("2027-01-11"), ["2026-12-31", "2027-01-08", "2026-12-14", "2026-12-21"]);
  assert.deepEqual(at("2027-01-26"), ["2026-12-31", "2027-01-08", "2027-01-15", "2027-01-25"]);
  assert.deepEqual(at("2027-02-23"), ["2027-01-29", "2027-02-05", "2027-02-12", "2027-02-22"]);
  // The check at tonight's close is not read before that close is in.
  assert.equal(at("2027-01-08")[1], "2026-12-07");
  assert.deepEqual(CORE_WEEKLY.days.map((k) => nextCheck(k, "2026-12-31", "2027-01-05")), [{ check: "2027-01-29", trade: "2027-02-01" }, { check: "2027-01-08", trade: "2027-01-11" }, { check: "2027-01-15", trade: "2027-01-19" }, { check: "2027-01-25", trade: "2027-01-26" }]);
  assert.deepEqual(nextCheck(5, "2027-01-08", "2027-01-11"), { check: "2027-02-05", trade: "2027-02-08" });
});

ok("January 4 is the whole engine at once, exactly as without the parts", () => {
  const strip = (b) => JSON.stringify([b.record.open, b.state.engines.momentum.core], (k, v) => (k === "rulesVersion" || k === "rulesKey" ? undefined : v));
  const a = jan4({ specs: on }), b = jan4({ specs: off });
  assert.equal(strip(a), strip(b)); assert.equal(a.record.open.length, 10); assert.equal(held(a, "S00"), FULL); assert.equal(a.record.open[0].slices, undefined);
  for (const d of ["2027-01-05", "2027-01-08"]) assert.deepEqual([moves(run(a, d, {}, S12)), moves(run(b, d, { specs: off }, S12))], [[0, 0, 0], [0, 0, 0]], d);
  assert.equal(strip(a), strip(b));
});

ok("January 11: only the part checked on January 8 moves, a quarter out and a quarter in", () => {
  const b = jan4(), out = run(b, "2027-01-11", {}, S12), es = b.state.engines.momentum;
  assert.deepEqual(es.core.parts.map((p) => p.asOf), ["2026-12-31", "2027-01-08", "2026-12-31", "2026-12-31"]);
  assert.deepEqual(es.core.parts.map((p) => [p.hold.includes("S12"), p.hold.includes("S09")]), [[false, true], [true, false], [false, true], [false, true]]);
  assert.equal(es.core.hold.length, 11); assert.equal(es.core.asOf, "2027-01-08");
  // S09 keeps three quarters, in the same lot; S12 opens at a quarter.
  assert.deepEqual(moves(out), [1, 0, 1]);
  const s09 = b.record.open.find((t) => t.symbol === "S09"); assert.equal(s09.scale.why, "resize"); assert.equal(s09.scale.parts[0].drop, true); assert.ok(Math.abs(held(b, "S09") - FULL * 0.75) <= 1); assert.equal(slicesOf(b, "S09")[1], 0);
  const s12 = out.opened[0]; assert.deepEqual([s12.symbol, s12.contract.shares, s12.slices], ["S12", Q, [0, Q, 0, 0]]); assert.match(s12.tradeId, /^MOM:S12-S-01\/11\/27-11:00-P2$/); assert.match(s12.reasons[0], /^Part 2 of 4, checked at the 2027-01-08 close/);
  // What the other parts hold is not touched, nor what part 2 keeps at its size.
  for (const s of names.slice(0, 9)) assert.equal(held(b, s), FULL, s);
  // The log says which part it was; later runs that week do nothing.
  assert.deepEqual([es.coreLog[0].part, es.coreLog[0].in, es.coreLog[0].out], [1, ["S12"], ["S09"]]);
  for (const [d, at] of [["2027-01-11", "2027-01-11T20:30:00.000Z"], ["2027-01-12"], ["2027-01-15"]]) assert.deepEqual(moves(run(b, d, at ? { at } : {}, S12)), [0, 0, 0], d);
  // January 19 (the 18th is a holiday) and 26: their own checks, same names.
  for (const [d, k, asOf] of [["2027-01-19", 2, "2027-01-15"], ["2027-01-26", 3, "2027-01-25"]]) { assert.deepEqual(moves(run(b, d, {}, S12)), [0, 0, 0], d); assert.equal(es.core.parts[k].asOf, asOf); }
  assert.equal(es.coreLog.length, 4);
  // February 1: the month-end part alone. February 8: part 2 lets S12 go again (its close a month back is now January 8's).
  run(b, "2027-02-01", {}, S12); assert.deepEqual(es.core.parts.map((p) => p.asOf), ["2027-01-29", "2027-01-08", "2027-01-15", "2027-01-25"]);
  const feb = run(b, "2027-02-08", {}, S12); assert.deepEqual(feb.closed.map((t) => [t.symbol, t.status]), [["S12", "rotate"]]); assert.deepEqual(feb.opened.map((t) => [t.symbol, t.contract.shares]), [["S09", Q]]);
  assert.ok(Math.abs(held(b, "S09") - FULL) <= 2);
});

ok("a name every part drops leaves a quarter at a time and the dollars add up", () => {
  // S00 falls out of every check whose month-ago close is after December 5.
  const v = { jumps: { S00: [["2026-12-05", "2027-06-30", 40]] } }, b = jan4({}, v);
  assert.equal(held(b, "S00"), Math.floor(LOT / 40));
  const lot = b.record.open.find((t) => t.symbol === "S00"), whole = lot.contract.shares, px = [50, 44, 36, 30], days = ["2027-01-11", "2027-01-19", "2027-01-26", "2027-02-01"];
  let cash = 0, had = whole;
  days.forEach((d, i) => {
    const out = run(b, d, {}, { ...v, spots: { S00: px[i] } }), left = held(b, "S00"); cash += (had - left) * px[i];
    assert.ok(Math.abs(had - left - whole / 4) <= 1, `${d}: ${had} to ${left}`); had = left;
    assert.deepEqual(out.closed.map((t) => t.status), i === 3 ? ["rotate"] : [], d);
  });
  const t = b.record.closed[0]; assert.equal(had, 0); assert.equal(t.scale.parts.length, 3);
  assert.ok(Math.abs(tradeUsd(t) - (cash - whole * 40)) < whole * 0.05, `${tradeUsd(t)} against ${cash - whole * 40}`);
  assert.equal(corePeakUsd([t]), whole * 40);
});

ok("the size check is by part: each judges its own quarter against its own quarter of the lot", () => {
  // S03 is up 60% on January 11: part 2 cuts its quarter back to a quarter of the lot, the others wait for their checks.
  const b = jan4(); let out = run(b, "2027-01-11", {}, { spots: { S03: 160, S04: 60 } });
  const es = b.state.engines.momentum, want = Math.floor(Math.round(LOT / 4) / 160);
  assert.deepEqual([es.core.parts[1].sized.S03.act, es.core.parts[1].sized.S04.act], ["trim", "add"]); assert.equal(es.core.parts[0].sized.S03.act, "new");
  assert.ok(Math.abs(slicesOf(b, "S03")[1] - want) <= 1, `${slicesOf(b, "S03")} want ${want}`); assert.equal(slicesOf(b, "S03")[0], FULL / 4);
  // S04 is down 40%: a quarter is topped up in its own lot.
  const up = out.opened[0]; assert.deepEqual([up.symbol, up.topUpOf, up.slices[1] === up.contract.shares], ["S04", b.record.open.find((t) => t.symbol === "S04").tradeId, true]); assert.match(up.tradeId, /-P2T$/);
  assert.ok(Math.abs(slicesOf(b, "S04")[1] * 60 - LOT / 4) <= 100); assert.match(up.reasons[0], /^Part 2 of 4 keeps it at its 2027-01-08 check/);
  // The same check again at another price: nothing more.
  assert.deepEqual(moves(run(b, "2027-01-13", {}, { spots: { S03: 220, S04: 40 } })), [0, 0, 0]);
  // Part 3 does its own on the 19th.
  out = run(b, "2027-01-19", {}, { spots: { S03: 160, S04: 60 } }); assert.deepEqual(moves(out), [1, 0, 1]); assert.ok(Math.abs(slicesOf(b, "S03")[2] - want) <= 1);
  // Four checks: the whole holding is back at the full size.
  run(b, "2027-01-26", {}, { spots: { S03: 160, S04: 60 } }); run(b, "2027-02-01", {}, { spots: { S03: 160, S04: 60 } });
  assert.ok(Math.abs(held(b, "S03") * 160 - LOT) < 1000 && Math.abs(held(b, "S04") * 60 - LOT) < 1000, `${held(b, "S03") * 160} ${held(b, "S04") * 60}`);
});

ok("runs that were missed: every part catches up at once, with one sale a lot", () => {
  const v = { jumps: { S00: [["2026-12-05", "2027-06-30", 40]], S12: S12.jumps.S12 } }, b = jan4({}, v), out = run(b, "2027-01-27", {}, v);
  assert.deepEqual(b.state.engines.momentum.core.parts.map((p) => p.asOf), ["2026-12-31", "2027-01-08", "2027-01-15", "2027-01-25"]);
  const t = b.record.open.find((x) => x.symbol === "S00"); assert.equal(t.scale.parts.length, 1); assert.ok(Math.abs(openSharesOf(t) - t.contract.shares / 4) <= 1); assert.equal(out.trimmed.filter((x) => x === t).length, 1);
});

ok("switched off: back on the month-end list at once, at full size; on again: parts start from there", () => {
  const b = jan4(); run(b, "2027-01-11", {}, S12); const es = b.state.engines.momentum;
  const out = run(b, "2027-01-13", { specs: off }, S12);
  assert.deepEqual(out.closed.map((t) => [t.symbol, t.status]), [["S12", "rotate"]]); assert.equal(es.core.parts, undefined); assert.equal(es.core.asOf, "2026-12-31"); assert.ok(b.record.open.every((t) => !t.slices));
  assert.ok(Math.abs(held(b, "S09") - FULL) <= 1, "S09 is bought back to the full size, though it was sized on January 4"); assert.match(es.coreLog[0].why, /^Weekly parts off/);
  assert.deepEqual(moves(run(b, "2027-01-14", { specs: off }, S12)), [0, 0, 0]);
  const back = run(b, "2027-01-15", {}, S12); assert.equal(es.core.parts.length, 4); assert.deepEqual(back.opened.map((t) => [t.symbol, t.contract.shares]), [["S12", Q]]); assert.equal(es.core.parts[1].asOf, "2027-01-08");
  // Off before the first part traded: nothing to undo.
  const c = jan4(); run(c, "2027-01-05"); assert.deepEqual(moves(run(c, "2027-01-11", { specs: off }, S12)), [0, 0, 0]);
});

ok("paused or stopped: a dropped name is still sold, nothing is bought or resized, and it is tried again", () => {
  for (const over of [{ mode: "pause" }, { off: new Set(["momentum"]) }]) {
    const b = jan4(), v = { ...S12, spots: { S03: 160 } }, out = run(b, "2027-01-11", { ...over }, v);
    assert.deepEqual(moves(out), [0, 0, 1]); assert.equal(out.trimmed[0].symbol, "S09"); assert.equal(held(b, "S03"), FULL);
    const next = run(b, "2027-01-12", {}, v); assert.deepEqual(next.opened.map((t) => t.symbol), ["S12"]); assert.deepEqual(next.trimmed.map((t) => t.symbol), ["S03"]);
  }
});

ok("a stock split keeps each part's share, and a holding with no price waits", () => {
  const b = jan4(); run(b, "2027-01-11", {}, S12); const was = slicesOf(b, "S09");
  run(b, "2027-01-12", { splitBars: (s) => [{ t: "2027-01-04", c: s === "S09" ? 25 : 100 }, { t: "2027-01-11", c: s === "S09" ? 25 : 100 }] }, { ...S12, spots: { S09: 25 } });
  assert.deepEqual(slicesOf(b, "S09"), was.map((x) => x * 4)); assert.equal(held(b, "S09"), 4 * was.reduce((a, x) => a + x, 0));
  const c = jan4(), views = mom("2027-01-11", S12); views.S09.spot = null;
  // Its place is not free until it is sold, so the new name waits a run too.
  assert.deepEqual(moves(run(c, "2027-01-11", { views })), [0, 0, 0]); assert.equal(held(c, "S09"), FULL);
  const next = run(c, "2027-01-12", {}, S12); assert.deepEqual([next.trimmed.map((t) => t.symbol), next.opened.map((t) => t.symbol)], [["S09"], ["S12"]]);
});

ok("no SPY history this run: the parts stay as they are", () => {
  const b = jan4(), views = mom("2027-01-11", S12); views.SPY = { ...views.SPY, mo: [] };
  assert.deepEqual(moves(run(b, "2027-01-11", { views })), [0, 0, 0]); assert.equal(b.state.engines.momentum.core.parts[1].asOf, "2026-12-31");
  assert.deepEqual(moves(run(b, "2027-01-12", {}, S12)), [1, 0, 1]);
});

ok("a rules switch re-reads the parts without trading them twice, and the pack's own switch does not", () => {
  const b = jan4(); run(b, "2027-01-11", {}, S12); const es = b.state.engines.momentum, was = es.core.parts.slice(); assert.ok(!/corebal|coreweekly/.test(es.core.parts[1].rulesKey));
  run(b, "2027-01-12", {}, S12); assert.ok(es.core.parts.every((p, k) => p === was[k]));
  es.core.parts.forEach((p) => { p.rulesKey = "other"; }); const log = es.coreLog.length;
  assert.deepEqual(moves(run(b, "2027-01-13", {}, S12)), [0, 0, 0]);
  assert.ok(es.core.parts.every((p, k) => p.rulesKey !== "other" || p.asOf !== was[k].asOf || k > 1), "parts whose check is still the latest are read again"); assert.ok(es.coreLog.length <= log + 1);
  assert.equal(es.core.parts[1].sized.S00.act, "keep");
});

// ---- The Trend follower: one fund in each part ------------------------------
// SPY is up 20% on the year and QQQ 5%, but QQQ was cheap around January 8,
// 2026, so only the check at +5 sessions reads QQQ as the stronger one.
const NEVER = ["2030-01-01", "2030-01-01"];
const funds = (today, spots = {}, cheap = ["2026-01-06", "2026-01-12"]) => ({
  SPY: viewOf("SPY", (d) => (d < "2026-07-01" ? 500 : 600), today, { spot: spots.SPY ?? null }),
  QQQ: viewOf("QQQ", (d) => (d >= cheap[0] && d <= cheap[1] ? 300 : d < "2026-07-01" ? 475 : 500), today, { spot: spots.QQQ ?? null }),
  TLT: viewOf("TLT", () => 100, today),
});
const runT = (b, today, over = {}, spots, cheap) => run(b, today, { engines: ["trend"], views: funds(today, spots, cheap), ...over });
const TLOT = on.trend.lotUsd, TFULL = Math.floor(TLOT / 600);
ok("Trend: a quarter of the lot moves to the other fund, and back at the next check", () => {
  const b = book(); assert.equal(TLOT, 1000000);
  assert.deepEqual(moves(runT(b, "2027-01-04")), [1, 0, 0]); assert.equal(held(b, "SPY"), TFULL);
  const out = runT(b, "2027-01-11"), es = b.state.engines.trend;
  assert.deepEqual(es.core.parts.map((p) => p.hold), [["SPY"], ["QQQ"], ["SPY"], ["SPY"]]); assert.deepEqual(moves(out), [1, 0, 1]);
  assert.ok(Math.abs(held(b, "SPY") - TFULL * 0.75) <= 1); assert.equal(held(b, "QQQ"), Math.floor(TLOT / 4 / 500)); assert.match(out.opened[0].tradeId, /^TRD:QQQ-S-01\/11\/27-11:00-P2$/);
  for (const d of ["2027-01-12", "2027-01-19", "2027-01-26", "2027-02-01"]) assert.deepEqual(moves(runT(b, d)), [0, 0, 0], d);
  // Two funds are open in an engine with one place: each part fills its own.
  const e = buildEnginesView({ record: b.record, state: b.state, ctx: {}, builtAtIso: "2027-02-01T16:00:00.000Z", specs: on, today: "2027-02-01" }).engines.find((x) => x.id === "trend"); assert.equal(e.slotUse.used, 1); assert.equal(e.holdings.parts.length, 4);
  const feb = runT(b, "2027-02-08"); assert.deepEqual(feb.closed.map((t) => [t.symbol, t.status]), [["QQQ", "rotate"]]); assert.ok(Math.abs(held(b, "SPY") - TFULL) <= 2);
  // Switched off with two funds open: one fund at the full size again.
  const c = book(); runT(c, "2027-01-04"); runT(c, "2027-01-11"); const back = runT(c, "2027-01-13", { specs: off });
  assert.deepEqual(back.closed.map((t) => t.symbol), ["QQQ"]); assert.equal(c.state.engines.trend.core.parts, undefined); assert.ok(Math.abs(held(c, "SPY") - TFULL) <= 2);
});

ok("Trend: a price move tops a quarter up at its check and never cuts one back", () => {
  const b = book(); runT(b, "2027-01-04", {}, {}, NEVER);
  assert.deepEqual(moves(runT(b, "2027-01-11", {}, { SPY: 900 }, NEVER)), [0, 0, 0], "up 50%: left alone"); assert.equal(held(b, "SPY"), TFULL);
  assert.deepEqual(moves(runT(b, "2027-01-19", {}, { SPY: 400 }, NEVER)), [1, 0, 0]); assert.ok(Math.abs(slicesOf(b, "SPY")[2] * 400 - TLOT / 4) <= 400);
  assert.deepEqual(slicesOf(b, "SPY").map((x, k) => k === 2 || Math.abs(x - TFULL / 4) <= 1), [true, true, true, true]);
});

ok("Trend: the size follows the volatility read at each quarter's own check, up and never down", () => {
  // As it runs live: the 15% volatility target. SPY swings 1% a day, with 10%
  // swings on July 6 to 8, 2026 (in the 126 sessions before December 31, out of
  // them by January 8) and again on January 19 to 21, 2027.
  const live = navSpecs(base, plan), wild = [["2026-07-06", "2026-07-08"], ["2027-01-19", "2027-01-21"]]; assert.equal(live.trend.volTarget, 0.15);
  const spy = (d, i) => (d < "2026-07-01" ? 500 : 600) * (i % 2 ? 1 + (wild.some(([a, z]) => d >= a && d <= z) ? 0.1 : 0.01) : 1);
  const go = (b, d, over = {}) => run(b, d, { engines: ["trend"], specs: live, views: { ...funds(d, {}, NEVER), SPY: viewOf("SPY", spy, d, { spot: 600 }) }, ...over });
  const b = book(); go(b, "2027-01-04"); const es = b.state.engines.trend, small = es.core.vol.scale, first = held(b, "SPY");
  assert.ok(small < 0.6, `${small}`); assert.equal(first, Math.floor(Math.round(TLOT * small) / 600));
  // January 11: volatility fell, so part 2 alone is topped up to its quarter of the bigger size.
  const up = go(b, "2027-01-11"), big = es.core.parts[1].vol.scale; assert.ok(big > 0.85, `${big}`); assert.deepEqual(moves(up), [1, 0, 0]);
  const near = (k, scale) => Math.abs(slicesOf(b, "SPY")[k] * 600 - TLOT / 4 * scale) <= 1200;
  assert.deepEqual([near(0, small), near(1, big), near(2, small), near(3, small)], [true, true, true, true]); assert.deepEqual(es.core.parts.map((p) => p.vol.scale), [small, big, small, small]);
  assert.equal(es.core.parts[1].sized.SPY.act, "add"); assert.equal(es.core.parts[1].sized.SPY.lotUsd, Math.round(Math.round(TLOT * big) / 4));
  assert.deepEqual(moves(go(b, "2027-01-12")), [0, 0, 0]);
  // January 19: part 3 the same. January 26: volatility is up again, so part 4 reads a small size and is left alone.
  assert.deepEqual(moves(go(b, "2027-01-19")), [1, 0, 0]); assert.ok(near(2, big));
  assert.deepEqual(moves(go(b, "2027-01-26")), [0, 0, 0]); const again = es.core.parts[3].vol.scale; assert.ok(again < 0.6 && near(3, small), `${again}`);
  // February 8: part 2 holds the big size, its check reads the small one: not cut.
  go(b, "2027-02-01"); const before = held(b, "SPY"); assert.deepEqual(moves(go(b, "2027-02-08")), [0, 0, 0]); assert.equal(held(b, "SPY"), before); assert.ok(es.core.parts[1].vol.scale < 0.6 && near(1, big));
  assert.equal(es.core.parts[1].sized.SPY.act, "keep");
});

// ---- Prices that come late or not at all (the 2027-01-02 repairs, by part) ----
const HOURS = ["15:00", "16:00", "18:30"], atHour = (day, k) => `${day}T${HOURS[k]}:00.000Z`;
// The same views with a name's newest closes not there yet.
const short = (views, sym, px, today, upTo) => { const t = DAYS.slice(0, DAYS.indexOf(upTo) + 1), c = t.map((d, i) => px(d, i)), P = { S: { t, c }, n: t.length }, v = { ...views[sym], f: { c: c.at(-1), atr: 2 }, mo: monthEnds(P, P.n - 1, today, 14) };
  Object.defineProperty(v, "closes", { value: (k) => c.slice(-k), enumerable: false }); return { ...views, [sym]: addCheckReads(v, P, P.n - 1, today) }; };
const without = (views, sym) => { const { [sym]: gone, ...rest } = views; assert.ok(gone); return rest; };
const lotsOf = (b, k) => b.record.open.filter((t) => t.slices?.[k] > 0), logOf = (es, k, month) => es.coreLog.filter((c) => c.part === k && c.month === month);

ok("Momentum: a weekly check on a run without QQQ waits, and trades once QQQ is there", () => {
  const b = jan4(), es = b.state.engines.momentum, no = () => without(mom("2027-01-11", S12), "QQQ"); assert.ok(es.core.reads.qqqAbove);
  assert.deepEqual(moves(run(b, "2027-01-11", { views: no(), at: atHour("2027-01-11", 0) })), [0, 0, 0]);
  assert.equal(es.core.parts[1].asOf, "2026-12-31"); assert.ok(es.core.parts.every((p) => !p.hold.includes("S12")));
  assert.deepEqual(moves(run(b, "2027-01-11", { at: atHour("2027-01-11", 1) }, S12)), [1, 0, 1]); assert.equal(es.core.parts[1].asOf, "2027-01-08"); assert.ok(es.core.parts[1].hold.includes("S12"));
  // Not there for days: still no stock is bought on a reading without it, the same as the whole engine at a month-end.
  const c = jan4(); for (const d of ["2027-01-11", "2027-01-12", "2027-01-13"]) assert.deepEqual(moves(run(c, d, { views: without(mom(d, S12), "QQQ") })), [0, 0, 0], d);
  assert.deepEqual(moves(run(c, "2027-01-14", {}, S12)), [1, 0, 1]);
});

const qqqPx = (d) => (d >= "2026-01-06" && d <= "2026-01-12" ? 300 : d < "2026-07-01" ? 475 : 500), spyPx = (d) => (d < "2026-07-01" ? 500 : 600);
ok("a part does not trade on a fund's old close: it waits that day, and reads again when the close comes", () => {
  const b = book(), es = () => b.state.engines.trend; runT(b, "2027-01-04");
  const late = (day) => short(funds(day), "QQQ", qqqPx, day, "2027-01-07");
  assert.deepEqual(moves(runT(b, "2027-01-11", { views: late("2027-01-11"), at: atHour("2027-01-11", 0) })), [0, 0, 0]);
  assert.deepEqual(es().core.parts[1].wait, { on: "2027-01-11", for: ["QQQ"] }); assert.equal(es().core.parts[1].asOf, "2026-12-31"); assert.equal(es().core.wait, undefined);
  const page = buildEnginesView({ record: b.record, state: b.state, ctx: {}, builtAtIso: atHour("2027-01-11", 0), specs: on, today: "2027-01-11" }).engines.find((x) => x.id === "trend").holdings.parts; assert.deepEqual(page.map((p) => p.wait), [undefined, ["QQQ"], undefined, undefined]);
  assert.deepEqual(moves(runT(b, "2027-01-11", { at: atHour("2027-01-11", 1) })), [1, 0, 1]); assert.equal(es().core.parts[1].wait, undefined); assert.equal(es().core.parts[1].reads.late, undefined);
  // It never came that day: the next day the reading is taken as it is, and corrected in place when the close is there.
  const c = book(); runT(c, "2027-01-04"); const ec = c.state.engines.trend;
  for (const k of [0, 1, 2]) assert.deepEqual(moves(runT(c, "2027-01-11", { views: late("2027-01-11"), at: atHour("2027-01-11", k) })), [0, 0, 0]);
  runT(c, "2027-01-12", { views: late("2027-01-12") }); assert.equal(ec.core.parts[1].asOf, "2027-01-08"); assert.deepEqual(ec.core.parts[1].reads.late, ["QQQ"]); assert.equal(ec.core.parts[1].wait, undefined);
  runT(c, "2027-01-13"); assert.equal(ec.core.parts[1].reads.late, undefined); assert.equal(ec.core.parts[1].since, "2027-01-12"); assert.equal(logOf(ec, 1, "2027-01").length, 1, "one check, one line");
  assert.deepEqual(ec.core.parts.map((p) => p.hold), [["SPY"], ["QQQ"], ["SPY"], ["SPY"]]); assert.deepEqual(moves(runT(c, "2027-01-14")), [0, 0, 0]);
});

ok("a fund with no history at all: the part waits a day, never longer, and one that never had it does not wait again", () => {
  // SPY and QQQ behind T-bills, so the safe fund is asked for.
  const weak = (day) => ({ SPY: viewOf("SPY", (d) => (d < "2026-07-01" ? 600 : d < "2027-01-05" ? 660 : 590), day), QQQ: viewOf("QQQ", (d) => (d < "2026-07-01" ? 500 : 490), day), TLT: viewOf("TLT", (d) => (d < "2026-07-01" ? 80 : 100), day) });
  const go = (b, day, o = {}) => run(b, day, { engines: ["trend"], views: weak(day), ...o }), b = book(); go(b, "2027-01-04"); assert.deepEqual(b.state.engines.trend.core.hold, ["SPY"]);
  assert.deepEqual(moves(go(b, "2027-01-11", { views: without(weak("2027-01-11"), "TLT") })), [0, 0, 0]); assert.deepEqual(b.state.engines.trend.core.parts[1].wait.for, ["TLT"]); assert.equal(Math.round(held(b, "SPY")), Math.floor(TLOT / 660));
  const two = go(b, "2027-01-12", { views: without(weak("2027-01-12"), "TLT") }); assert.deepEqual(moves(two), [0, 0, 1]); assert.deepEqual(b.state.engines.trend.core.parts[1].hold, []); assert.deepEqual(b.state.engines.trend.core.parts[1].reads.missing, ["TLT"]);
  assert.deepEqual(moves(go(b, "2027-01-13")), [1, 0, 0]); assert.deepEqual(b.state.engines.trend.core.parts[1].hold, ["TLT"]); assert.match(b.record.open.find((t) => t.symbol === "TLT").tradeId, /-P2$/);
  const c = book(); go(c, "2027-01-04"); go(c, "2027-01-11", { views: without(weak("2027-01-11"), "TLT") }); go(c, "2027-01-12", { views: without(weak("2027-01-12"), "TLT") });
  go(c, "2027-02-08", { views: without(weak("2027-02-08"), "TLT") }); assert.equal(c.state.engines.trend.core.parts[1].asOf, "2027-02-05", "missing last time too: no wait");
  // Not launched yet and never asked for: the last reading did not name it, and still nothing waits.
  const e = book(); for (const d of ["2027-01-04", "2027-01-11"]) run(e, d, { engines: ["trend"], views: without(funds(d, {}, NEVER), "TLT") }); const pe = () => e.state.engines.trend.core.parts[1]; assert.equal(pe().asOf, "2027-01-08"); assert.equal(pe().reads.missing, undefined); assert.ok(!pe().had.includes("TLT") && pe().had.includes("QQQ"));
  go(e, "2027-02-08", { views: without(weak("2027-02-08"), "TLT") }); assert.equal(pe().asOf, "2027-02-05"); assert.deepEqual(pe().reads.missing, ["TLT"]); assert.equal(e.state.engines.trend.core.had, undefined);
});

ok("SPY's own month-end close is late: the month-end part waits, and a check is never logged twice", () => {
  const b = book(); for (const d of ["2027-01-04", "2027-01-11", "2027-01-19", "2027-01-26"]) runT(b, d, {}, {}, NEVER); const es = b.state.engines.trend, late = (day) => short(funds(day, {}, NEVER), "SPY", spyPx, day, "2027-01-28");
  runT(b, "2027-02-01", { views: late("2027-02-01"), at: atHour("2027-02-01", 0) }); assert.deepEqual(es.core.parts[0].wait, { on: "2027-02-01", for: ["SPY"] }); assert.equal(es.core.parts[0].asOf, "2026-12-31");
  const c = structuredClone(b), ec = c.state.engines.trend;
  runT(b, "2027-02-01", { at: atHour("2027-02-01", 1) }, {}, NEVER); assert.equal(es.core.parts[0].asOf, "2027-01-29"); assert.equal(es.core.parts[0].since, "2027-02-01");
  runT(c, "2027-02-02", { views: late("2027-02-02") }); assert.equal(ec.core.parts[0].asOf, "2027-01-28"); runT(c, "2027-02-03", {}, {}, NEVER); assert.equal(ec.core.parts[0].asOf, "2027-01-29"); assert.equal(ec.core.parts[0].since, "2027-02-02");
  for (const e of [es, ec]) assert.equal(logOf(e, 0, "2027-01").length, 1);
  // At another part's check the last close is simply not there yet: nothing to read, nothing logged, and the next run has it.
  runT(c, "2027-02-08", { views: short(funds("2027-02-08", {}, NEVER), "SPY", spyPx, "2027-02-08", "2027-02-04"), at: atHour("2027-02-08", 0) }); assert.equal(ec.core.parts[1].asOf, "2027-01-08"); assert.notEqual(ec.core.parts[1].readOn, "2027-02-08");
  runT(c, "2027-02-08", { at: atHour("2027-02-08", 1) }, {}, NEVER); assert.equal(ec.core.parts[1].asOf, "2027-02-05"); assert.equal(ec.core.parts[1].readOn, "2027-02-08");
});

ok("a lot carries the day's stamp for Webull's next try only once every part that holds shares of it was read that day", () => {
  const b = jan4(), old = () => b.record.open.filter((t) => t.entryDate.startsWith("2027-01-04")), stamps = (list) => [...new Set(list.map((t) => t.targetOn))];
  const noQ = (day) => without(mom(day, S12), "QQQ");
  run(b, "2027-01-05", {}, S12); assert.deepEqual(stamps(old()), ["2027-01-05"], "before the parts: as the whole engine");
  // January 11, before part 2 is read: its quarter may be about to go, so no old lot is stamped. The read stamps them, without the quarter that left.
  run(b, "2027-01-11", { views: noQ("2027-01-11"), at: atHour("2027-01-11", 0) }); assert.deepEqual(stamps(old()), ["2027-01-05"]);
  run(b, "2027-01-11", { at: atHour("2027-01-11", 1) }, S12); assert.deepEqual(stamps(old()), ["2027-01-11"]); const p2 = b.record.open.find((t) => t.symbol === "S12"); assert.equal(p2.targetOn, undefined, "bought this run");
  // January 19, before part 3 is read: part 2's own lot is stamped, the lots part 3 has shares of are not.
  run(b, "2027-01-19", { views: noQ("2027-01-19"), at: atHour("2027-01-19", 0) }); assert.equal(p2.targetOn, "2027-01-19"); assert.deepEqual(stamps(old()), ["2027-01-11"]); assert.equal(lotsOf(b, 2).includes(p2), false);
  run(b, "2027-01-19", { at: atHour("2027-01-19", 1) }, S12); assert.deepEqual(stamps(old()), ["2027-01-19"]);
  // No SPY closes: nothing is confirmed. Switched off: the whole engine's own stamp again.
  run(b, "2027-01-20", { views: { ...mom("2027-01-20", S12), SPY: { ...mom("2027-01-20", S12).SPY, mo: [] } } }); assert.deepEqual(stamps(old()), ["2027-01-19"]);
  run(b, "2027-01-21", { specs: off }, S12); assert.deepEqual(stamps(old().filter((t) => b.record.open.includes(t))), ["2027-01-21"]); assert.equal(b.state.engines.momentum.core.wait, undefined);
});

ok("on the fixed lots (no account value): the parts still rotate, nothing is resized", () => {
  const over = { specs: flat(base), navPlan: null }, b = jan4(over), out = run(b, "2027-01-11", { ...over }, { ...S12, spots: { S03: 160 } }), lot = base.momentum.lotUsd;
  assert.deepEqual(moves(out), [1, 0, 1]); assert.equal(out.opened[0].contract.shares, Math.floor(lot / 4 / 100)); assert.equal(held(b, "S03"), Math.floor(lot / 100));
});

ok("the account's stock cap counts what a lot in parts still has", () => {
  const b = jan4(); run(b, "2027-01-11", {}, S12); const t = b.record.open.find((x) => x.symbol === "S09"), C = { ...plan, caps: { ...plan.caps, stockUsd: Math.round(FULL * 100 * 0.9) } };
  const why = (x) => navLimitWhy(C, [x], on, { symbol: "S12", core: true, legs: [{ contract: { structure: "shares", shares: 100, mid: 100, usd: 10000 }, risk: 0 }] });
  assert.equal(why(t), null); const { scale, ...whole } = t; assert.match(why(whole), /engine stock/);
  // One rule for a lot in parts, a lot cut back to its size and both: the shares still open, at what they cost.
  for (const x of [t, { ...t, slices: undefined }, { ...t, scale: { ...t.scale, qty: t.scale.qty + 7 } }]) assert.ok(Math.abs(heldUsd(x) - openSharesOf(x) * x.contract.mid) < 0.01);
  assert.ok(heldUsd(t) < heldUsd(whole));
});

ok("the page's data: each part, its next check and the slots of the fullest part", () => {
  const b = jan4(); run(b, "2027-01-11", {}, S12);
  const e = buildEnginesView({ record: b.record, state: b.state, ctx: {}, builtAtIso: "2027-01-11T16:00:00.000Z", specs: on, today: "2027-01-11" }).engines.find((x) => x.id === "momentum");
  assert.deepEqual(e.holdings.parts.map((p) => [p.day, p.asOf, p.next.trade]), [[0, "2026-12-31", "2027-02-01"], [5, "2027-01-08", "2027-02-08"], [10, "2026-12-31", "2027-01-19"], [15, "2026-12-31", "2027-01-26"]]);
  assert.equal(e.slotUse.used, 10); assert.equal(e.slotUse.ofParts, 4); assert.deepEqual(e.weekly, { from: "2027-01-11", days: CORE_WEEKLY.days, on: true });
  assert.ok(e.open.every((t) => t.slices.length === 4));
  const before = buildEnginesView({ record: b.record, state: b.state, ctx: {}, builtAtIso: "2027-01-08T16:00:00.000Z", specs: on, today: "2027-01-08" }).engines.find((x) => x.id === "momentum"); assert.equal(before.weekly.on, false);
});

ok("the site's history test: a lot sold in part counts for what is left, and one part is the monthly rule", () => {
  // Random walks, so names come and go at every check, through January 11.
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const walk = (up) => { let c = 100; return DAYS.map((t) => { c *= 1 + up + rnd() * 0.05; return { t, o: c, h: c, l: c, c, v: 1e6 }; }); };
  const series = { SPY: walk(0.001), QQQ: walk(0.001), TLT: walk(0) }; for (const s of names) series[s] = walk(0.0005);
  const go = (weekly) => runBacktest({ series, isEtf: (s) => ["SPY", "QQQ", "TLT"].includes(s), from: DAYS[300], engines: ["momentum"], control: 0, fred: { DFF: { t: DAYS, v: DAYS.map(() => 0) } }, specs: { ...ENGINES, momentum: { ...ENGINES.momentum, sectorSwitch: false, volTarget: null, resize: null, weekly } } }).engines.momentum;
  const month = go(null), one = go({ from: CORE_WEEKLY.from, days: [0] }), four = go(CORE_WEEKLY);
  assert.deepEqual(one.core, month.core); assert.ok(month.core.swaps > 10 && four.core.swaps > month.core.swaps, `${month.core.swaps} ${four.core.swaps}`);
  // Years the exchange calendar does not cover (the long history tests): no check is taken for a late one, so part 1 alone is still the monthly rule, trade for trade.
  const OLD = []; for (let d = Date.parse("2010-01-01T12:00:00Z"); OLD.length < DAYS.length; d += 864e5) if (![0, 6].includes(new Date(d).getUTCDay())) OLD.push(new Date(d).toISOString().slice(0, 10));
  assert.equal(previousTradingDate("2010-03-01"), null); const past = Object.fromEntries(Object.entries(series).map(([k, v]) => [k, v.map((b, i) => ({ ...b, t: OLD[i] }))]));
  const old = (weekly) => runBacktest({ series: past, isEtf: (x) => ["SPY", "QQQ", "TLT"].includes(x), from: OLD[300], engines: ["momentum"], control: 0, fred: { DFF: { t: OLD, v: OLD.map(() => 0) } }, specs: { ...ENGINES, momentum: { ...ENGINES.momentum, sectorSwitch: false, volTarget: null, resize: null, weekly } } }).engines.momentum;
  assert.deepEqual(old({ from: "2011-01-03", days: [0] }).core, old(null).core);
  // Counted at its first size, a lot its parts left one by one would read as more money than the engine has.
  assert.ok(four.core.invested > 85 && four.core.invested <= month.core.invested, `${four.core.invested}% invested, ${month.core.invested}% monthly`);
});

console.log(`core weekly smoke: ${n} checks passed${process.exitCode ? " (with failures)" : ""}`);
