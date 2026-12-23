// Per-engine sizing in units of the account (lib/engines/nav-sizing.mjs,
// 2026-12-02): the account value choice, the record factor, the plan, the
// registry and sizing it hands the book, the report-gap risk, the book caps,
// the Webull mirror's side, and two short walks of the real engine code on
// made-up prices (with and without an account value). Offline; exits 1 on a
// failed check.
import assert from "node:assert/strict";
import {
  NAV, navSizingOn, navRiskScale, navFallback, chooseNav, tradeRiskUsd, recordTarget, isoWeek, stepFactors,
  navPlan, navSpecs, navSizing, typicalReportMove, reportRiskPerShare, navLimitWhy, navView,
} from "../lib/engines/nav-sizing.mjs";
import { ENGINES, engineSpecs, engineSwitches } from "../lib/engines/config.mjs";
import { adoptRules } from "../lib/engines/learn.mjs";
import { sizeOption } from "../lib/engines/contracts.mjs";
import { navForMirror, navMirrorSizing, parseAccountValue, mirrorQty, LIVE_SIZING } from "../lib/webull-mirror.mjs";
import { accountLimits } from "../lib/owner-controls.mjs";
import { enginesFixture } from "./engines-fixture.mjs";

let passed = 0, failed = 0;
async function ok(name, fn) {
  try { await fn(); passed++; } catch (err) { failed++; console.error(`FAIL ${name}\n  ${String(err?.stack || err).split("\n").slice(0, 6).join("\n  ")}`); }
}
const DAY = 86400000, NOW = Date.parse("2026-12-02T16:00:00Z");

await ok("switches read the environment", () => {
  assert.equal(navSizingOn({}), true);
  assert.equal(navSizingOn({ ENGINES_NAV_SIZING: "0" }), false);
  assert.equal(navRiskScale({ ENGINES_NAV_RISK_SCALE: "1.5" }), 1.5);
  assert.equal(navRiskScale({ ENGINES_NAV_RISK_SCALE: "9" }), 1, "out of range = 1");
  assert.equal(navFallback({ ACCOUNT_NAV_USD: "30000000" }), 30000000);
  assert.equal(navFallback({ ACCOUNT_NAV_USD: "0" }), null);
});

await ok("account value: fresh read, stale read, fallback, none", () => {
  const fresh = chooseNav({ account: { nav: 9990000, asOf: new Date(NOW - DAY).toISOString() }, nowMs: NOW, today: "2026-12-02" });
  assert.equal(fresh.nav, 9990000); assert.equal(fresh.source, "webull");
  const stale = chooseNav({ account: { nav: 9990000, asOf: new Date(NOW - 4 * DAY).toISOString() }, nowMs: NOW, today: "2026-12-02" });
  assert.equal(stale.nav, 9990000, "a Friday read is used at a Tuesday bake after a Monday holiday");
  const old = chooseNav({ account: { nav: 9990000, asOf: new Date(NOW - (NAV.holdDays + 1) * DAY).toISOString() }, nowMs: NOW, today: "2026-12-02" });
  assert.equal(old.nav, null); assert.match(old.why, new RegExp(`more than ${NAV.holdDays} days old`));
  // Thursday 2026-12-31 15:30 ET read, Monday 2027-01-04 10:00 ET bake (New Year's Day closed).
  const ny = chooseNav({ account: { nav: 9990000, asOf: "2026-12-31T20:30:00Z" }, nowMs: Date.parse("2027-01-04T15:00:00Z"), today: "2027-01-04" });
  assert.equal(ny.nav, 9990000, "Thursday to Monday over a holiday keeps the account value");
  const fb = chooseNav({ account: null, fallback: 30000000, nowMs: NOW, today: "2026-12-02" });
  assert.equal(fb.nav, 30000000); assert.equal(fb.source, "setting");
  assert.equal(chooseNav({ nowMs: NOW }).nav, null);
});

await ok("account value: the last read stands while the site is down", () => {
  // The site was paused on 2026-12-17; the mirror's last read was that afternoon.
  const asOf = "2026-12-17T20:30:00Z", prev = { used: 9990000, source: "webull", asOf };
  const at = (iso, extra = {}) => chooseNav({ account: { nav: 9990000, asOf }, prev, nowMs: Date.parse(iso), today: iso.slice(0, 10), ...extra });
  const day6 = at("2026-12-23T15:00:00Z");
  assert.equal(day6.nav, 9990000, "day six: same sizing, not the fixed dollars"); assert.equal(day6.held, true); assert.equal(day6.source, "webull"); assert.equal(day6.asOf, asOf);
  assert.match(day6.why, /No new Webull account read for 5 days/);
  assert.equal(at("2027-01-04T15:00:00Z").nav, 9990000, "January's core reads too");
  assert.equal(at("2027-02-01T15:00:00Z").nav, null, "not for ever");
  const set = at("2026-12-23T15:00:00Z", { fallback: 12000000 });
  assert.equal(set.nav, 12000000, "an Owner Settings value comes before an old read"); assert.equal(set.source, "setting");
  // A jump that never got its second day does not slip in as the held value.
  const pend = chooseNav({ account: { nav: 30000000, asOf }, prev: { ...prev, pending: { nav: 30000000, day: "2026-12-17" } }, nowMs: Date.parse("2026-12-23T15:00:00Z"), today: "2026-12-23" });
  assert.equal(pend.nav, 9990000);
  // Back up: a fresh read takes over at once.
  const back = chooseNav({ account: { nav: 10100000, asOf: "2027-01-16T15:05:00Z" }, prev: day6.state, nowMs: Date.parse("2027-01-16T16:00:00Z"), today: "2027-01-16" });
  assert.equal(back.nav, 10100000); assert.equal(back.held, undefined); assert.equal(back.why, undefined);
  // The mirror's first run after the pause sizes from the same value.
  const nav = { on: true, scale: 1, fallback: null };
  const m = navForMirror({ account: { nav: 9990000, asOf } }, nav, Date.parse("2027-01-15T15:00:00Z"));
  assert.equal(m.nav, 9990000); assert.equal(m.held, true);
  assert.equal(navForMirror({ account: { nav: 9990000, asOf } }, nav, Date.parse("2027-02-15T15:00:00Z")), null);
});

await ok("account value: a big jump waits for a second day", () => {
  const prev = { used: 10000000, source: "webull", asOf: "2026-12-01T20:00:00Z" };
  const a = { nav: 30000000, asOf: new Date(NOW).toISOString() };
  const d1 = chooseNav({ account: a, prev, nowMs: NOW, today: "2026-12-02" });
  assert.equal(d1.nav, 10000000, "the jump is held"); assert.ok(d1.state.pending);
  const d1b = chooseNav({ account: a, prev: d1.state, nowMs: NOW + 3600000, today: "2026-12-02" });
  assert.equal(d1b.nav, 10000000, "same day: still held");
  const d2 = chooseNav({ account: { ...a, asOf: new Date(NOW + DAY).toISOString() }, prev: d1b.state, nowMs: NOW + DAY, today: "2026-12-03" });
  assert.equal(d2.nav, 30000000, "read again on a later day: used");
  const small = chooseNav({ account: { nav: 11000000, asOf: new Date(NOW).toISOString() }, prev, nowMs: NOW, today: "2026-12-02" });
  assert.equal(small.nav, 11000000, "a normal move is used at once");
});

const closedRow = (engine, pnlUsd, risk = 1000) => ({ engine, outcome: pnlUsd > 0 ? "win" : "loss", usd: pnlUsd, contract: { structure: "shares", shares: 100, mid: 50, size: { mode: "risk", riskPerShare: risk / 100 } } });
await ok("record factor: none under 30 closes, up on a good record, down on a bad one, 0.1 a week", () => {
  assert.equal(recordTarget([], "reversion").target, 1);
  const good = Array.from({ length: 40 }, (_, i) => ({ ...closedRow("reversion", 0), optionPnlPct: i % 4 === 0 ? -1 : 2.5 }));
  const tg = recordTarget(good, "reversion");
  assert.equal(tg.n, 40); assert.ok(tg.target > 1 && tg.target <= NAV.factor.hi, `good record aims up (${tg.target})`);
  const bad = good.map((t) => ({ ...t, optionPnlPct: -Math.abs(t.optionPnlPct) }));
  const tb = recordTarget(bad, "reversion");
  assert.ok(tb.target < 1 && tb.target >= NAV.factor.lo, `bad record aims down (${tb.target})`);
  const w1 = stepFactors(null, good, "2026-12-02");
  assert.equal(w1.by.reversion.f, 1.1, "first week: +0.1");
  assert.equal(stepFactors(w1, good, "2026-12-03").by.reversion.f, 1.1, "same week: no step");
  assert.equal(stepFactors(w1, good, "2026-12-09").by.reversion.f, Math.min(1.2, tg.target), "next week: +0.1 more");
  assert.equal(w1.by.macro.f, 1, "no record: 1x");
  assert.equal(isoWeek("2026-12-02"), "2026-W49");
});

const plan = navPlan({ nav: 10000000, scale: 1, factors: null, source: "webull", asOf: "2026-12-02T15:00:00Z" });
await ok("plan: each engine's dollars, core lots and caps at $10M", () => {
  assert.equal(plan.engines.reversion.budgetUsd, 20000);
  assert.equal(plan.engines.downside.budgetUsd, 5000);
  assert.equal(plan.engines.technicals.budgetUsd, 12000);
  assert.equal(plan.core.trend.lotUsd, 850000, "a steady 85% of its 10%");
  assert.equal(plan.core.momentum.lotUsd, 100000);
  assert.equal(plan.core.rotation.lotUsd, 300000);
  assert.equal(plan.topPicksUsd, 10000);
  assert.deepEqual([plan.caps.sharePosUsd, plan.caps.optionPremUsd, plan.caps.nameUsd, plan.caps.openRiskUsd, plan.caps.premiumUsd, plan.caps.stockUsd, plan.caps.cashFloorUsd], [300000, 50000, 500000, 600000, 1000000, 7500000, 1500000]);
  const half = navPlan({ nav: 10000000, scale: 0.5, factors: { by: { macro: { f: 1.5 } } } });
  assert.equal(half.engines.macro.budgetUsd, 10000, "0.20% x 0.5: the 1.5x its record would set is held at 1x");
  assert.equal(navPlan({ nav: 5000 }), null, "under the floor = no plan");
});

await ok("registry: per-engine budget, whole premium, core lots, one dated rules step", () => {
  const { fixes, trials, inst, maxQty, putMaxQty, caps, leads } = engineSwitches({});
  const base = engineSpecs(fixes, trials, inst, maxQty, putMaxQty, caps, leads);
  const sp = navSpecs(base, plan);
  assert.equal(sp.reversion.navBudgetUsd, 20000);
  assert.equal(sp.downside.navWhole, true);
  assert.equal(sp.reversion.rules.n, (base.reversion.rules?.n || 1) + 3, "the sizing step, the theme-cap-on-the-account step and the record factor held");
  assert.equal(sp.reversion.rules.key ?? null, base.reversion.rules?.key ?? null, "the rules key is kept");
  // The theme cap on the account (2026-12-04): 10% of the account, a dated
  // step on the six signal engines only, none with the switch off.
  assert.equal(plan.caps.themeUsd, Math.round(plan.nav * 0.1));
  assert.match(sp.reversion.rules.note, /record factor held at 1x/, "the newest step"); assert.equal(sp.reversion.rules.date, NAV.holdDate);
  let themeStep = sp.reversion.rules; while (themeStep.date > "2026-12-04") themeStep = themeStep.before; // under the storyline step (2026-12-22) and the held record factor
  assert.match(themeStep.note, /theme cap on the account/, "the newest step of its day (dated 2026-12-04, after the base's 2026-12-04 trial)");
  assert.equal(themeStep.date, "2026-12-04");
  const themeIn = (r) => { for (let x = r; x; x = x.before) if (/theme cap on the account/.test(x.note || "")) return true; return false; };
  for (const id of ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion"]) assert.ok(themeIn(sp[id].rules), `${id} gets the theme step`);
  assert.ok(!themeIn(sp.downside.rules), "Downside (puts) no theme step");
  assert.ok(!themeIn(sp.trend.rules), "core engines no theme step");
  const offBase = engineSpecs({ ...fixes, themeCap: false }, trials, inst, maxQty, putMaxQty, caps, leads);
  assert.ok(!themeIn(navSpecs(offBase, plan).reversion.rules), "switch off: no theme step");
  // The sizing step sits at its own date in the chain: a later step (one
  // budget per signal, 2026-12-03) stays on top of it.
  const steps = []; for (let x = sp.reversion.rules; x; x = x.before) steps.push(x);
  const navStep = steps.find((x) => /per-engine sizing/.test(x.note || ""));
  assert.ok(navStep, "the sizing step is in the chain"); assert.equal(navStep.date, "2026-12-02");
  const navAt = steps.indexOf(navStep);
  assert.ok(navAt > 0, "a later step sits above the sizing step");
  for (const x of steps.slice(0, navAt)) assert.ok(x.date > navStep.date, `only later steps above it (${x.n} ${x.date})`);
  assert.ok(!(steps[navAt + 1]?.date > navStep.date), "no later step under it");
  for (let i = 1; i < steps.length; i++) if (steps[i - 1].n !== steps[i].n) assert.equal(steps[i - 1].n, steps[i].n + 1, "numbered one by one");
  // Downside: the sizing step at its date, only later-dated steps above it.
  const dSteps = []; for (let x = sp.downside.rules; x; x = x.before) dSteps.push(x);
  const dNav = dSteps.find((x) => /per-engine sizing/.test(x.note || ""));
  assert.ok(dNav && dNav.date === "2026-12-02", "Downside: the sizing step is in the chain");
  for (const x of dSteps.slice(0, dSteps.indexOf(dNav))) assert.ok(x.date > dNav.date, `Downside: only later steps above it (${x.n} ${x.date})`);
  assert.equal(sp.trend.lotUsd, 850000); assert.equal(sp.trend.lotUsdBefore, base.trend.lotUsd);
  assert.equal(sp.trend.volTarget ?? null, null, "Trend: a steady size, no volatility target");
  assert.equal(sp.rotation.volTarget, 0.15, "Rotation gets a 15% target (a fraction)");
  assert.equal(sp.momentum.volTarget, base.momentum.volTarget, "Momentum keeps its own");
  assert.equal(navSpecs(base, null), base, "no plan: the registry unchanged");
  // A running engine logs the step once; a later run with no plan (lower n)
  // and the next run with one log nothing more. (An engine at the step
  // before both the sizing step and one budget per signal gets both notes.)
  // Steps are found by note and date, not by position: later dated steps
  // (a paper trial on 2026-12-04) may sit on top of one budget per signal.
  const baseSteps = []; for (let x = base.reversion.rules; x; x = x.before) baseSteps.push(x);
  const oneBudget = baseSteps.find((x) => /one budget per signal/.test(x.note || ""));
  assert.ok(oneBudget, "one budget per signal is in the base chain");
  const preNav = baseSteps.find((x) => x.date <= "2026-12-02");
  assert.ok(preNav && oneBudget.before === preNav, "one budget per signal sits right on the last step the sizing step goes above");
  const es = { rules: preNav.n, rulesKey: preNav.key ?? null, log: [], v: 1 };
  assert.equal(adoptRules(es, sp.reversion, "2026-12-02")?.kind, "rules");
  assert.match(es.log[0].text, /per-engine sizing/); assert.match(es.log[0].text, /one budget per signal/);
  assert.equal(adoptRules(es, base.reversion, "2026-12-03"), null);
  assert.equal(adoptRules(es, sp.reversion, "2026-12-04"), null);
  // Regression (audit 2026-12-03): an engine that ran with the sizing step
  // on top (before one budget per signal existed) logs the new step's own
  // note when it arrives, not the sizing note again.
  // (That engine ran before the theme cap moved to the account, so its chain
  // has no theme step: built with the switch off. Nor had it the held
  // record factor, so its state stands one step under that chain's top.)
  const spY = navSpecs({ reversion: { ...base.reversion, themeCap: false, rules: preNav } }, plan).reversion;
  const esY = { rules: spY.rules.before.n, rulesKey: spY.rules.key ?? null, log: [], v: 1 };
  assert.match(spY.rules.note, /record factor held at 1x/); assert.match(spY.rules.before.note, /per-engine sizing/);
  assert.equal(sp.reversion.rules.n, spY.rules.n + baseSteps.indexOf(preNav) + 1, "one step more for each later base step, and the theme step (both chains have the record factor held)");
  assert.equal(adoptRules(esY, sp.reversion, "2026-12-03")?.kind, "rules");
  assert.match(esY.log[0].text, /one budget per signal/); assert.doesNotMatch(esY.log[0].text, /per-engine sizing/);
  // An engine already at today's number (the live state after 2026-12-03)
  // logs nothing more.
  const esNow = { rules: sp.reversion.rules.n, rulesKey: sp.reversion.rules.key ?? null, log: [], v: 1 };
  assert.equal(adoptRules(esNow, sp.reversion, "2026-12-04"), null);
});

await ok("sizing: % caps, contract caps kept, open-interest cap binds", () => {
  const sz = navSizing({ mode: "risk", budget: 10000, maxQty: 200, maxPremiumUsd: 200000, putMaxQty: 100, putMaxPremiumUsd: 100000, sharesMaxUsd: 250000 }, plan);
  assert.equal(sz.sharesMaxUsd, 300000); assert.equal(sz.maxPremiumUsd, 50000); assert.equal(sz.putMaxPremiumUsd, 50000); assert.equal(sz.maxQty, 200); assert.equal(sz.oiPct, 10);
  const c = { mid: 2, oi: 300, expiry: Math.floor((NOW + 60 * DAY) / 1000) };
  const r = sizeOption({ ...c, dte: 60 }, { sizing: { ...sz, budget: 20000 }, exits: { stopPct: -50 } });
  assert.equal(r.qty, 30, `10% of 300 open interest (got ${r.qty})`);
  assert.equal(r.size.capBy, "open interest");
  assert.deepEqual(navSizing({ mode: "flat" }, plan), { mode: "flat" }, "flat sizing untouched");
  const big = navSizing({ mode: "risk", budget: 10000 }, navPlan({ nav: 50000000 }));
  assert.equal(big.sharesMaxUsd, 1000000, "held inside the book's $1,000,000 share cap range, not back to the default");
  assert.equal(navSizing({ mode: "risk" }, navPlan({ nav: 100000 })).maxPremiumUsd, 1000, "and the $1,000 floor");
});

await ok("report inside the hold: risk a share from the typical report move", () => {
  const earn = { last: { movePct: -6 }, hist: [{ movePct: 4 }, { movePct: 8 }, { movePct: -5 }, { movePct: 20 }], next: { sessionsUntil: 5, date: "2026-12-09" } };
  assert.equal(typicalReportMove(earn), 5.5, "median of the last four");
  const r = reportRiskPerShare({ earn }, 100, 20);
  assert.equal(r.perShare, 6.88); assert.equal(r.movePct, 5.5);
  assert.equal(reportRiskPerShare({ earn }, 100, 3), null, "report after the hold");
  assert.equal(reportRiskPerShare({ earn: { ...earn, next: null } }, 100, 20), null);
});

await ok("book caps: open risk, one name, premium, engine stock (core counted), Owner cap wins", () => {
  const specs = { reversion: { core: false }, trend: { core: true } };
  const shares = (sym, usd, engine = "reversion", riskUsd = usd / 10) => ({ engine, symbol: sym, contract: { structure: "shares", shares: usd / 100, mid: 100, size: { mode: "risk", riskPerShare: riskUsd / (usd / 100) } } });
  const leg = (usd, risk) => ({ contract: { structure: "shares", shares: usd / 100, mid: 100 }, risk });
  assert.equal(navLimitWhy(plan, [], specs, { symbol: "AAA", legs: [leg(100000, 10000)] }), null);
  const heavy = Array.from({ length: 6 }, (_, i) => shares(`N${i}`, 290000, "reversion", 99000));
  assert.match(navLimitWhy(plan, heavy, specs, { symbol: "AAA", legs: [leg(100000, 10000)] }), /open risk/);
  assert.match(navLimitWhy(plan, [shares("AAA", 450000)], specs, { symbol: "AAA", legs: [leg(100000, 1000)] }), /AAA across the engines/);
  const opt = (usd) => ({ engine: "reversion", symbol: "OPT", contract: { structure: "long", mid: usd / 100, qty: 1, size: { mode: "risk", risk1: 1 } } });
  assert.match(navLimitWhy(plan, Array.from({ length: 10 }, () => opt(99000)), specs, { symbol: "ZZZ", legs: [{ contract: { structure: "long", mid: 200, qty: 1 }, risk: 1 }] }), /option premium/);
  const core = Array.from({ length: 8 }, (_, i) => shares(`C${i}`, 900000, "trend", 0));
  assert.match(navLimitWhy(plan, core, specs, { symbol: "SPY", core: true, legs: [leg(1000000, 0)] }), /engine stock/);
  assert.equal(navLimitWhy(plan, core, specs, { symbol: "SPY", core: true, ownerStockCap: true, legs: [leg(1000000, 0)] }), null, "the Owner's own cap is checked elsewhere");
  assert.equal(navLimitWhy(null, core, specs, { symbol: "SPY", legs: [leg(1, 0)] }), null);
});

await ok("trade risk: shares from risk a share, options from risk a contract", () => {
  assert.equal(tradeRiskUsd({ contract: { structure: "shares", shares: 100, mid: 50, size: { riskPerShare: 2 } } }), 200);
  assert.equal(tradeRiskUsd({ contract: { structure: "long", mid: 3, qty: 4, size: { risk1: 150 } } }), 600);
});

await ok("page block", () => {
  const v = navView(plan, { on: true }, null);
  assert.equal(v.nav, 10000000); assert.equal(v.engines.find((e) => e.id === "reversion").budgetUsd, 20000);
  const tr = v.core.find((c) => c.id === "trend");
  assert.deepEqual([tr.pct, tr.steadyPct, tr.ofPct, tr.volTargetPct], [8.5, 85, 10, null]);
  assert.equal(v.core.find((c) => c.id === "rotation").volTargetPct, 15);
  assert.equal(navView(null, { on: true, why: "no value" }).nav, null);
});

await ok("Webull mirror: account value, sizing, Top Picks at 0.10%", () => {
  assert.equal(parseAccountValue({ total_net_liquidation_value: "9990000.12", account_currency_assets: [] }), 9990000.12);
  assert.equal(parseAccountValue({ account_currency_assets: [{ currency: "USD", net_liquidation_value: "5000000" }] }), 5000000);
  assert.equal(parseAccountValue({ total_cash_balance: 1 }), null);
  const ledger = { account: { nav: 10000000, asOf: new Date(NOW - DAY).toISOString() } };
  const nav = { on: true, scale: 1, fallback: null, stockMinSet: false, stockMaxSet: false };
  assert.equal(navForMirror(ledger, nav, NOW).nav, 10000000);
  assert.equal(navForMirror(ledger, { ...nav, on: false }, NOW), null);
  assert.equal(navForMirror({ account: { nav: 1e7, asOf: new Date(NOW - 6 * DAY).toISOString() } }, { ...nav, fallback: 3e7 }, NOW).nav, 3e7);
  const s = navMirrorSizing({ ...LIVE_SIZING, nav }, ledger, NOW);
  assert.equal(s.riskUsd, 10000); assert.equal(s.stockMinUsd, 1000); assert.equal(s.stockMaxUsd, 1100000); assert.equal(s.cashFloorUsd, 1500000); assert.equal(s.picksMaxPremiumUsd, 50000);
  const kept = navMirrorSizing({ ...LIVE_SIZING, stockMinUsd: 5000, stockMaxUsd: 400000, nav: { ...nav, stockMinSet: true, stockMaxSet: true } }, ledger, NOW);
  assert.equal(kept.stockMinUsd, 5000); assert.equal(kept.stockMaxUsd, 400000, "an Owner range stands");
  assert.equal(navMirrorSizing({ ...LIVE_SIZING, nav }, {}, NOW).riskUsd, LIVE_SIZING.riskUsd, "no value: sizing as given");
  assert.equal(navMirrorSizing({ ...LIVE_SIZING, nav }, { account: { nav: 100000, asOf: new Date(NOW).toISOString() } }, NOW).picksMaxPremiumUsd, 1000, "premium cap floor");
  // A Top Pick at 0.10% of $10M: $10,000 over $250 of risk a contract (a $4
  // premium, 60 days, 50% stop x 1.25) = 40 contracts.
  const e = { symbol: "AAA", side: "call", entryDate: new Date(NOW).toISOString(), exitPolicy: { stopPct: -50 }, contract: { structure: "long", mid: 4, netDebit: 4, expiry: Math.floor((NOW + 60 * DAY) / 1000) } };
  assert.equal(mirrorQty(e, s).qty, 40);
  // A Trend holding of $1M at $500 a share fits the order range.
  assert.equal(mirrorQty({ engine: "trend", contract: { structure: "shares", shares: 2000, mid: 500 }, entrySpot: 500 }, s).qty, 2000);
  assert.equal(accountLimits({}).sharesSet, false); assert.equal(accountLimits({ ACCOUNT_LIMIT_SHARES_USD: "2000000" }).sharesSet, true);
});

// The real engine code on made-up prices: with an account value each
// signal trade is sized from its engine's own share of the account; without
// one the fixed budget stands.
await ok("engine walk: per-engine budgets reach the trades", async () => {
  const fixed = await enginesFixture({ end: "2026-11-13", sessions: 12 });
  const sized = await enginesFixture({ end: "2026-11-13", sessions: 12, account: 10000000 });
  assert.equal(fixed.view.navSizing?.nav ?? null, null, "no value: fixed sizing");
  assert.equal(sized.view.navSizing.nav, 10000000);
  const trades = (r) => [...r.record.open, ...r.record.closed].filter((t) => !ENGINES[t.engine]?.core && !t.trial && !t.test && t.contract?.size?.mode === "risk");
  const st = trades(sized);
  assert.ok(st.length > 0, "trades opened");
  for (const t of st) {
    const b = t.contract.size.budget;
    const perEngine = navPlan({ nav: 10000000 }).engines[t.engine]?.budgetUsd;
    assert.ok(perEngine, `${t.engine} has a budget`);
    assert.ok(b <= perEngine * 2 + 1, `${t.engine} trade sized from its own budget (${b} vs ${perEngine})`);
    if (t.contract.structure === "shares") assert.ok(t.contract.shares * t.contract.mid <= 300000 * 1.0001, "share position under 3%");
    else assert.ok(t.contract.mid * 100 * (t.contract.qty || 1) <= 50000 * 1.0001 || t.contract.qty === 1, "premium under 0.5%");
  }
  const sum = (r) => trades(r).reduce((a, t) => a + (t.contract.structure === "shares" ? t.contract.shares * t.contract.mid : t.contract.mid * 100 * (t.contract.qty || 1)), 0);
  assert.ok(sum(sized) > sum(fixed), "bigger book on a $10M account");
  const core = [...sized.record.open, ...sized.record.closed].filter((t) => t.engine === "momentum" && t.contract?.structure === "shares");
  for (const t of core) assert.ok(t.contract.shares * t.contract.mid <= 100000 * 1.01, "Momentum lot at 1% of the account");
});

console.log(`nav sizing: ${passed} checks passed${failed ? `, ${failed} FAILED` : ""}.`);
process.exit(failed ? 1 : 0);
