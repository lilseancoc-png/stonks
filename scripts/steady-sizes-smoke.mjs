#!/usr/bin/env node
// Steadier engine sizes (ENGINES_TREND_STEADY, rules step 32, and
// ENGINES_RECORD_FACTOR_HOLD, step 33; lib/engines/nav-sizing.mjs partStep,
// docs/engines.md "Steadier engine sizes"), with the January 4, 2027 check
// walked through.
// Run: node scripts/steady-sizes-smoke.mjs (scripts/engines-smoke.mjs runs it
// too). Made-up prices, no network, no AI.
import assert from "node:assert/strict";
import { ENGINES, ENGINE_FIXES, TREND_STEADY, engineSwitches, engineSpecs } from "../lib/engines/config.mjs";
import { emptyRecord, emptyState, stepBook } from "../lib/engines/book.mjs";
import { quoteContract, openSharesOf } from "../lib/engines/contracts.mjs";
import { NAV, navPlan, navSpecs, navView, stepFactors } from "../lib/engines/nav-sizing.mjs";
import { adoptRules } from "../lib/engines/learn.mjs";
import { cardFor } from "../lib/engines/rule-cards.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };

const SIGNALS = ["earnings", "reversion", "macro", "technicals", "fundamentals", "flow", "downside"];
const NAV_USD = 9990000, AT = { nav: NAV_USD, source: "webull", asOf: "2027-01-04T15:00:00Z" };
const FACTORS = { week: "2026-W53", by: { reversion: { f: 0.8, target: 0.7, n: 40, t: -1.4 }, macro: { f: 1.3, target: 1.4, n: 55, t: 1.9 }, technicals: { f: 1, target: 1, n: 12, t: null } } };
// The registry for one set of site switches, sized from the account.
const siteWith = (env = {}, { factors = FACTORS, nav = NAV_USD } = {}) => {
  const sw = engineSwitches(env), specs = engineSpecs(sw.fixes, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);
  const plan = navPlan({ ...AT, nav, factors, specs });
  return { sw, specs, plan, sized: navSpecs(specs, plan) };
};
const on = siteWith(), noHold = siteWith({ ENGINES_RECORD_FACTOR_HOLD: "0" }), noSteady = siteWith({ ENGINES_TREND_STEADY: "off" });
const chain = (rules) => { const out = []; for (let x = rules; x; x = x.before) out.push(x); return out; };
const PARTS = { hold: { name: /record factor held at 1x/, tag: "flatrecord", date: NAV.holdDate }, steady: { name: /steady size/, tag: "steadysize", date: NAV.steadyDate } };
const partFor = (id) => (id === "trend" ? PARTS.steady : PARTS.hold);
const stepIn = (rules, id) => chain(rules).find((x) => partFor(id).name.test(x.note || ""));

ok("two Owner Settings switches, on by default, each moving its own part only", () => {
  for (const [id, env, engines] of [["recordHold", "ENGINES_RECORD_FACTOR_HOLD", SIGNALS], ["trendSteady", "ENGINES_TREND_STEADY", ["trend"]]]) {
    const f = ENGINE_FIXES.find((x) => x.id === id); assert.equal(f.env, env); assert.deepEqual([...f.engines].sort(), [...engines].sort());
    assert.equal(on.sw.fixes[id], true); assert.equal(engineSwitches({ [env]: "0" }).fixes[id], false);
    const d = ownerSettingDef(env); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.group === "Strategy engines"); assert.match(d.help, /Changes no Top Pick\.$/); assert.ok(d.warn);
  }
  assert.equal(TREND_STEADY, 0.85); assert.equal(ENGINES.trend.steadySize, 0.85); assert.equal(ENGINES.rotation.steadySize ?? null, null);
  assert.deepEqual(noHold.plan.core, on.plan.core, "the record switch does not touch core lots");
  assert.deepEqual(noSteady.plan.engines, on.plan.engines, "the Trend switch does not touch signal engines");
  for (const x of [noHold, noSteady]) { assert.deepEqual(x.plan.caps, on.plan.caps); assert.equal(x.plan.topPicksUsd, on.plan.topPicksUsd, "Top Picks unchanged"); }
});

ok("record factor: held at 1x, still counted every week, and back where the count stands when switched off", () => {
  for (const id of SIGNALS) { const e = on.plan.engines[id]; assert.equal(e.factor, 1, id); assert.equal(e.budgetUsd, Math.round((NAV.budgets[id] / 100) * NAV_USD), id); assert.equal(on.sized[id].navBudgetUsd, e.budgetUsd); }
  assert.deepEqual([on.plan.engines.reversion.record, on.plan.engines.macro.record, on.plan.engines.flow.record], [0.8, 1.3, 1]);
  assert.equal(on.plan.engines.reversion.budgetUsd, 19980); assert.equal(noHold.plan.engines.reversion.budgetUsd, 15984); assert.equal(noHold.plan.engines.macro.budgetUsd, 25974);
  assert.equal(noHold.plan.engines.reversion.held, undefined);
  // The Owner's own risk scale still multiplies a held engine.
  assert.equal(navPlan({ ...AT, factors: FACTORS, scale: 0.5, specs: on.specs }).engines.macro.budgetUsd, 9990);
  // With no registry given the plan is the site's default: held.
  assert.equal(navPlan({ ...AT, factors: FACTORS }).engines.macro.factor, 1);
  // The weekly count does not know about the switch.
  const good = Array.from({ length: 40 }, (_, i) => ({ engine: "macro", outcome: "win", optionPnlPct: i % 4 ? 2.5 : -1, contract: { structure: "shares", shares: 100, mid: 50, size: { mode: "risk", riskPerShare: 1 } } }));
  assert.equal(stepFactors({ week: "2026-W53", by: { macro: { f: 1 } } }, good, "2027-01-05").by.macro.f, 1.1);
  // Off is exactly the sizing before this step.
  for (const id of SIGNALS) assert.equal(noHold.plan.engines[id].budgetUsd, Math.round((NAV.budgets[id] * (FACTORS.by[id]?.f ?? 1) / 100) * NAV_USD), id);
});

ok("Trend follower: 8.5% of the account and no volatility target; Rotation and Momentum as before", () => {
  assert.deepEqual([on.sized.trend.lotUsd, on.sized.trend.volTarget ?? null], [849150, null]);
  assert.deepEqual([noSteady.sized.trend.lotUsd, noSteady.sized.trend.volTarget], [999000, 0.15]);
  for (const x of [on, noSteady]) { assert.deepEqual([x.sized.rotation.lotUsd, x.sized.rotation.volTarget], [299700, 0.15]); assert.deepEqual([x.sized.momentum.lotUsd, x.sized.momentum.volTarget], [99900, 0.35]); }
  // No account value: the fixed lots, whatever the switches say.
  assert.equal(navSpecs(on.specs, null), on.specs); assert.equal(on.specs.trend.lotUsd, 50000); assert.equal(on.specs.trend.volTarget ?? null, null);
});

ok("rules: one dated step with its card, logged once, the key moves only when a switch is off", () => {
  for (const id of [...SIGNALS, "trend"]) {
    const r = on.sized[id].rules, st = stepIn(r, id);
    assert.ok(st, id); assert.equal(st.date, partFor(id).date); assert.equal(r.key ?? null, on.specs[id].rules?.key ?? null, `${id}: key kept`);
    assert.equal(chain(r).filter((x) => /steady size|record factor held/.test(x.note || "")).length, 1); assert.ok(cardFor(id, st), `${id}: rule card`);
    const steps = chain(r); for (let i = 1; i < steps.length; i++) assert.equal(steps[i - 1].n, steps[i].n + 1, `${id}: numbered one by one`);
    for (let i = 1; i < steps.length; i++) assert.ok(!(steps[i - 1].date < steps[i].date) || !steps[i].date || !steps[i - 1].date || steps[i].date <= NAV.rulesDate, `${id}: in date order`);
  }
  for (const id of ["momentum", "rotation"]) { for (const p of Object.values(PARTS)) assert.ok(!chain(on.sized[id].rules).some((x) => p.name.test(x.note || "")), id); assert.ok(!/steadysize|flatrecord/.test(on.sized[id].rules.key || "")); }
  // Off on one part leaves the other part's step in.
  assert.equal(stepIn(noHold.sized.macro.rules, "macro"), undefined); assert.ok(stepIn(noHold.sized.trend.rules, "trend")); assert.match(noHold.sized.macro.rules.key, /\|flatrecord:off$/);
  assert.equal(stepIn(noSteady.sized.trend.rules, "trend"), undefined); assert.ok(stepIn(noSteady.sized.macro.rules, "macro")); assert.match(noSteady.sized.trend.rules.key, /\|steadysize:off$/);
  // A running engine: the step once, then each switch once, nothing in between.
  for (const [id, off] of [["macro", noHold], ["trend", noSteady]]) {
    const es = { rules: on.sized[id].rules.n - 1, rulesKey: on.sized[id].rules.key ?? null, log: [], v: 1 };
    assert.equal(adoptRules(es, on.sized[id], "2026-12-29")?.kind, "rules"); assert.match(es.log[0].text, partFor(id).name); assert.equal(adoptRules(es, on.sized[id], "2026-12-30"), null);
    assert.match(adoptRules(es, off.sized[id], "2027-01-10")?.text, /(Steady size|Record factor held at 1x) switched off: /); assert.equal(adoptRules(es, off.sized[id], "2027-01-11"), null);
    assert.match(adoptRules(es, on.sized[id], "2027-01-12")?.text, /(Steady size|Record factor held at 1x) on: /); assert.equal(es.log.length, 3);
  }
});

// ---- January 4, 2027, walked through the book ------------------------------
const moSeries = (last, closes) => { const [y, m] = last.split("-").map(Number); return closes.map((c, k) => { const ym = new Date(Date.UTC(y, m - 1 - (closes.length - 1 - k), 1)).toISOString().slice(0, 7); return { m: ym, d: `${ym}-28`, c }; }); };
const ramp = (a, b, k = 14) => Array.from({ length: k }, (_, i) => a + ((b - a) * i) / (k - 1));
// Daily closes that swing `d` a day, so the 126-session volatility is about d x sqrt(252).
const daily = (d, px) => (k) => Array.from({ length: k }, (_, i) => px * (i % 2 ? 1 + d : 1));
const view = (sym, closes, last, spot, d = 0.02) => ({ sym, isEtf: true, spot, f: { c: spot, atr: spot * 0.02 }, mo: moSeries(last, closes), closes: daily(d, spot) });
const views = (last, spy = 680, qqqTop = 330) => ({ SPY: view("SPY", ramp(400, 500), last, spy), QQQ: view("QQQ", ramp(300, qqqTop), last, 620), TLT: view("TLT", ramp(100, 100), last, 90) });
const run = (state, record, v, nowIso, x, over = {}) => stepBook(state, record, {
  nowIso, today: nowIso.slice(0, 10), views: v, ctx: { date: nowIso.slice(0, 10), byId: v, macro: { cash12: 4 }, regime: { cell: "up-calm" }, macroState: "neutral" },
  quote: (t) => (v[t.symbol] ? quoteContract({ spot: v[t.symbol].spot, chains: {} }, t.contract, { nowMs: Date.parse(nowIso) }) : null),
  pick: () => ({ skip: "no options here" }), flagshipOpen: [], coverage: null, shares: true, engines: ["trend"], specs: x.sized, navPlan: x.plan,
  sizing: { mode: "risk", budget: 10000, conviction: true, nav: NAV_USD }, ...over,
});
const held = (record) => record.open.filter((t) => t.engine === "trend").reduce((a, t) => a + openSharesOf(t), 0);
// December's book: about $50,000 of SPY, bought on the fixed lot.
const december = () => { const state = emptyState(), record = emptyRecord(); run(state, record, views("2026-11", 672), "2026-12-01T16:00:00.000Z", { sized: on.specs, plan: null }); return { state, record }; };
const JAN4 = "2027-01-04T16:00:00.000Z";

ok("January 4: the kept SPY holding is topped up to 85% of the slice, whatever the volatility", () => {
  for (const d of [0.005, 0.02, 0.04]) {
    const { state, record } = december(), was = held(record); assert.equal(was, 74);
    // Merged in December: the month's target is not read again, nothing is bought.
    const tgt = state.engines.trend.core; let out = run(state, record, views("2026-11", 675), "2026-12-30T16:00:00.000Z", on);
    assert.equal(out.opened.length + out.closed.length, 0); assert.equal(state.engines.trend.core, tgt, "December's target stands");
    const v = views("2026-12"); v.SPY.closes = daily(d, 680);
    out = run(state, record, v, JAN4, on);
    assert.equal(held(record), Math.floor(849150 / 680), `volatility ${d}`); assert.equal(out.opened.length, 1); assert.equal(out.opened[0].topUpOf, record.open.find((t) => !t.topUpOf).tradeId);
    assert.equal(state.engines.trend.core.vol, undefined); assert.doesNotMatch(state.engines.trend.core.why, /volatility/);
  }
});

ok("January 4 with the switch off: today's rule, cut by the volatility target", () => {
  const { state, record } = december(), out = run(state, record, views("2026-12"), JAN4, noSteady);
  const sc = state.engines.trend.core.vol.scale; assert.ok(sc > 0.4 && sc < 0.6, `about half size at 2% a day (${sc})`);
  assert.equal(held(record), Math.floor(Math.round(999000 * sc) / 680)); assert.equal(out.opened.length, 1);
});

ok("switched off or on inside a month: the target is read again with the right size, the month's verdict stays", () => {
  const { state, record } = december(); run(state, record, views("2026-12"), JAN4, on);
  const shares = held(record), hold = state.engines.trend.core.hold;
  let out = run(state, record, views("2026-12"), "2027-01-12T16:00:00.000Z", noSteady);
  assert.ok(state.engines.trend.core.vol.scale < 1); assert.deepEqual(state.engines.trend.core.hold, hold); assert.equal(out.opened.length + out.closed.length + out.trimmed.length, 0); assert.equal(held(record), shares);
  out = run(state, record, views("2026-12"), "2027-01-13T16:00:00.000Z", on);
  assert.equal(state.engines.trend.core.vol, undefined); assert.equal(out.opened.length, 0); assert.equal(held(record), shares);
});

ok("a switch to QQQ buys the same steady share", () => {
  const { state, record } = december(), out = run(state, record, views("2026-12", 680, 600), JAN4, on);
  assert.deepEqual(out.closed.map((t) => [t.symbol, t.status]), [["SPY", "rotate"]]); assert.deepEqual(out.opened.map((t) => [t.symbol, t.contract.shares]), [["QQQ", Math.floor(849150 / 620)]]);
});

ok("the page says the factor is held, what the record would set, and the steady share", () => {
  const v = navView(on.plan, { on: true }, FACTORS), rev = v.engines.find((e) => e.id === "reversion"), tr = v.core.find((c) => c.id === "trend");
  assert.deepEqual([rev.factor, rev.held, rev.record, rev.target, rev.n], [1, true, 0.8, 0.7, 40]); assert.deepEqual([tr.pct, tr.steadyPct, tr.ofPct, tr.volTargetPct], [8.5, 85, 10, null]);
  const o = navView(noHold.plan, { on: true }, FACTORS).engines.find((e) => e.id === "reversion"); assert.deepEqual([o.factor, o.held], [0.8, undefined]);
  const t = navView(noSteady.plan, { on: true }, FACTORS).core.find((c) => c.id === "trend"); assert.deepEqual([t.pct, t.steadyPct, t.volTargetPct], [10, undefined, 15]);
});

console.log(`steady sizes smoke: ${n} checks passed${process.exitCode ? " (with failures)" : ""}`);
