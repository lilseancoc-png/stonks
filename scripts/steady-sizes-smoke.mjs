#!/usr/bin/env node
// Steadier engine sizes (ENGINES_TREND_STEADY, rules step 32;
// lib/engines/nav-sizing.mjs partStep, docs/engines.md "Steadier engine
// sizes"), with the January 4, 2027 check walked through.
// Run: node scripts/steady-sizes-smoke.mjs (scripts/engines-smoke.mjs runs it
// too). Made-up prices, no network, no AI.
import assert from "node:assert/strict";
import { ENGINES, ENGINE_FIXES, TREND_STEADY, engineSwitches, engineSpecs } from "../lib/engines/config.mjs";
import { emptyRecord, emptyState, stepBook } from "../lib/engines/book.mjs";
import { quoteContract, openSharesOf } from "../lib/engines/contracts.mjs";
import { NAV, navPlan, navSpecs, navView } from "../lib/engines/nav-sizing.mjs";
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
const on = siteWith(), noSteady = siteWith({ ENGINES_TREND_STEADY: "off" });
const chain = (rules) => { const out = []; for (let x = rules; x; x = x.before) out.push(x); return out; };
const stepIn = (rules) => chain(rules).find((x) => /steady size/.test(x.note || ""));

ok("an Owner Settings switch, on by default, that moves the Trend follower's lot only", () => {
  const env = "ENGINES_TREND_STEADY", f = ENGINE_FIXES.find((x) => x.id === "trendSteady"); assert.equal(f.env, env); assert.deepEqual(f.engines, ["trend"]);
  assert.equal(on.sw.fixes.trendSteady, true); assert.equal(engineSwitches({ [env]: "0" }).fixes.trendSteady, false);
  const d = ownerSettingDef(env); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.group === "Strategy engines"); assert.match(d.help, /Changes no Top Pick\.$/); assert.ok(d.warn);
  assert.equal(TREND_STEADY, 0.85); assert.equal(ENGINES.trend.steadySize, 0.85); assert.equal(ENGINES.rotation.steadySize ?? null, null);
  // With no registry given the plan is the site's default: steady.
  assert.equal(navPlan({ ...AT }).core.trend.steady, 0.85);
  assert.deepEqual(noSteady.plan.engines, on.plan.engines, "signal engines unchanged"); assert.deepEqual(noSteady.plan.caps, on.plan.caps); assert.equal(noSteady.plan.topPicksUsd, on.plan.topPicksUsd, "Top Picks unchanged");
  for (const id of ["momentum", "rotation"]) assert.deepEqual(noSteady.plan.core[id], on.plan.core[id], id);
});

ok("Trend follower: 8.5% of the account and no volatility target; Rotation and Momentum as before", () => {
  assert.deepEqual([on.sized.trend.lotUsd, on.sized.trend.volTarget ?? null], [849150, null]);
  assert.deepEqual([noSteady.sized.trend.lotUsd, noSteady.sized.trend.volTarget], [999000, 0.15]);
  for (const x of [on, noSteady]) { assert.deepEqual([x.sized.rotation.lotUsd, x.sized.rotation.volTarget], [299700, 0.15]); assert.deepEqual([x.sized.momentum.lotUsd, x.sized.momentum.volTarget], [99900, 0.35]); }
  // No account value: the fixed lots, whatever the switches say.
  assert.equal(navSpecs(on.specs, null), on.specs); assert.equal(on.specs.trend.lotUsd, 50000); assert.equal(on.specs.trend.volTarget ?? null, null);
});

ok("rules: one dated step with its card, logged once, the key moves only when the switch is off", () => {
  const r = on.sized.trend.rules, st = stepIn(r), steps = chain(r);
  assert.ok(st); assert.equal(st.date, NAV.steadyDate); assert.equal(r.key ?? null, on.specs.trend.rules?.key ?? null, "key kept");
  assert.equal(steps.filter((x) => /steady size/.test(x.note || "")).length, 1); assert.ok(cardFor("trend", st), "rule card");
  for (let i = 1; i < steps.length; i++) { assert.equal(steps[i - 1].n, steps[i].n + 1, "numbered one by one"); assert.ok(!(steps[i - 1].date < steps[i].date) || steps[i].date <= NAV.rulesDate, "in date order"); }
  for (const id of [...SIGNALS, "momentum", "rotation"]) { assert.equal(stepIn(on.sized[id].rules), undefined, id); assert.ok(!/steadysize/.test(noSteady.sized[id].rules.key || ""), id); }
  assert.equal(stepIn(noSteady.sized.trend.rules), undefined); assert.match(noSteady.sized.trend.rules.key, /\|steadysize:off$/);
  // The running engine: the step once, then each switch once, nothing in between
  // (the weekly parts of 2027-01-11 sit on top of it).
  const es = { rules: st.n - 1, rulesKey: r.key ?? null, log: [], v: 1 };
  assert.equal(adoptRules(es, on.sized.trend, "2026-12-29")?.kind, "rules"); assert.match(es.log[0].text, /^New rules \(steady size\): /); assert.equal(adoptRules(es, on.sized.trend, "2026-12-30"), null);
  assert.match(adoptRules(es, noSteady.sized.trend, "2027-01-10")?.text, /Steady size switched off: /); assert.equal(adoptRules(es, noSteady.sized.trend, "2027-01-11"), null);
  assert.match(adoptRules(es, on.sized.trend, "2027-01-12")?.text, /Steady size on: /); assert.equal(es.log.length, 3);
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

ok("the page says the steady share, or the volatility target when switched off", () => {
  const tr = (x) => navView(x.plan, { on: true }, FACTORS).core.find((c) => c.id === "trend"), a = tr(on), b = tr(noSteady);
  assert.deepEqual([a.pct, a.steadyPct, a.ofPct, a.volTargetPct], [8.5, 85, 10, null]); assert.deepEqual([b.pct, b.steadyPct, b.volTargetPct], [10, undefined, 15]);
});

console.log(`steady sizes smoke: ${n} checks passed${process.exitCode ? " (with failures)" : ""}`);
