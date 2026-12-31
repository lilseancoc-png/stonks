#!/usr/bin/env node
// The event desk's ideas traded by the engines (lib/engines/event-desk-trades.mjs,
// 2026-12-04): node scripts/engines-event-desk-smoke.mjs. No network, no
// store, no AI: synthetic ideas and option chains through the real book code.
//
// Covers: protect -> Earnings (a bought put), after -> Macro (SPY shares with
// a stop, or a bought call / put), the visibility gate, Skip, "approved"
// mode, off, the trial's slots and the day limit, sizing to the risk budget
// and the hedge, the Owner controls, the never-trade list, the same-contract
// rule, stale files, the time exit at the 11:00 ET run after the event, the
// stock stop on a share trade, no short stock, the switch and the registry,
// and the reaction trade logged but not traded since 2026-12-30.
import assert from "node:assert/strict";
import { stepBook, emptyRecord, emptyState } from "../lib/engines/book.mjs";
import { ENGINES, CLOSE_LABEL, engineSwitches, engineSpecs, ENGINE_TRIALS, contractFor } from "../lib/engines/config.mjs";
import { quoteContract, pickContract } from "../lib/engines/contracts.mjs";
import { EVENT_TRADES, LOG_ONLY_WHY, logOnlyKinds, deskGate, eventDeskMode, eventExitDue, deskTradesById, isEventDeskTrade } from "../lib/engines/event-desk-trades.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { navPlan } from "../lib/engines/nav-sizing.mjs";

let passed = 0, failed = 0;
function ok(name, fn) {
  try { fn(); passed++; }
  catch (err) { failed++; console.log(`FAIL ${name}\n  ${String(err?.stack || err).split("\n").slice(0, 6).join("\n  ")}`); }
}

// Tuesday 2026-12-01 15:30 ET (20:30 UTC); the report after the close (16:00
// ET); the next session's 11:00 ET run (2026-12-02 16:00 UTC).
const PM_RUN = "2026-12-01T20:30:00.000Z", REPORT = Date.parse("2026-12-01T21:00:00.000Z");
const NEXT_AM = "2026-12-02T16:00:00.000Z", NEXT_EXIT = Date.parse(NEXT_AM);
// CPI on 2026-12-02 08:30 ET; the 11:00 run trades it; exit 2026-12-03 11:00 ET.
const CPI_START = Date.parse("2026-12-02T13:30:00.000Z"), CPI_EXIT = Date.parse("2026-12-03T16:00:00.000Z");
const expSec = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 1000;
const FRI2 = expSec("2026-12-11"), FRI3 = expSec("2026-12-18");

function rows(spot, { wide = false } = {}) {
  const c = [], p = [];
  for (let K = Math.round(spot * 0.9); K <= Math.round(spot * 1.1); K += 1) {
    const d = K - spot, cm = Math.max(0.4, 3 - d * 0.5), pm = Math.max(0.4, 3 + d * 0.5), sp = wide ? 0.5 : 0.04;
    c.push({ s: K, b: +(cm * (1 - sp / 2)).toFixed(2), a: +(cm * (1 + sp / 2)).toFixed(2), iv: 0.35, oi: 900, v: 120 });
    p.push({ s: K, b: +(pm * (1 - sp / 2)).toFixed(2), a: +(pm * (1 + sp / 2)).toFixed(2), iv: 0.35, oi: 900, v: 120 });
  }
  return { c, p };
}
const chainOf = (spot, o) => ({ spot, chains: { [FRI2]: rows(spot, o), [FRI3]: rows(spot, o) } });
const CHAINS = { AAPL: chainOf(100), SPY: chainOf(600), UVXY: chainOf(20) };

const VIS = { ok: true, why: "report after the close, 8 past prints" };
const protect = (over = {}) => ({
  id: "protect|earn:AAPL:2026-12-01", kind: "protect", sym: "AAPL", event: "earn:AAPL:2026-12-01", eventLabel: "AAPL earnings",
  startMs: REPORT, exitMs: NEXT_EXIT, exitDay: "2026-12-02", vehicle: "option", placedBy: "earnings", visibility: VIS, why: "the book holds 400 AAPL",
  trade: { vehicle: "option", side: "put", optionType: "put", strike: 100, expiry: FRI2, qty: 4, hedgeQty: 4 }, ...over,
});
const afterShares = (over = {}) => ({
  id: "after|cpi:2026-12-02", kind: "after", sym: "SPY", event: "cpi:2026-12-02", eventLabel: "CPI", dir: "up",
  startMs: CPI_START, exitMs: CPI_EXIT, exitDay: "2026-12-03", vehicle: "shares", placedBy: "macro", visibility: { ok: true, why: "measured rule" },
  trade: { vehicle: "shares", side: "call", stopPct: 1.2 }, ...over,
});
const afterPut = (over = {}) => afterShares({ id: "after|jobs:2026-12-02", event: "jobs:2026-12-02", eventLabel: "Jobs report", dir: "down", vehicle: "option",
  trade: { vehicle: "option", side: "put", optionType: "put", strike: 600, expiry: FRI2 }, ...over });

const SIZING = { mode: "risk", budget: 2000, conviction: true };
const CTX = { regime: { cell: "up-calm" }, macroState: "neutral", env: {} };
function input(live, { nowIso = PM_RUN, decisions = null, mode = "auto", builtAtIso = null, chains = CHAINS, engines = ["earnings", "macro"], ...rest } = {}) {
  const ms = Date.parse(nowIso);
  return {
    nowIso, today: nowIso.slice(0, 10), late: true, views: {}, ctx: { ...CTX, date: nowIso.slice(0, 10), byId: {} }, engines, sizing: SIZING, fillBasis: true,
    quote: (t) => (chains[t.symbol] ? quoteContract(chains[t.symbol], t.contract, { nowMs: ms }) : null),
    pick: (v, side, spec, c) => pickContract(chains[v.sym], side, contractFor(spec, c?.setup), { nowMs: ms }),
    eventDesk: { live, decisions, builtAtIso: builtAtIso || new Date(ms - 60 * 60000).toISOString(), chains, mode }, ...rest,
  };
}
const run = (live, o) => { const rec = emptyRecord(), st = emptyState(); const out = stepBook(st, rec, input(live, o)); return { rec, st, out }; };
// The reaction trade is logged, not traded, since 2026-12-30: the switch off
// brings the trade back.
const TRADED = engineSpecs({ ...engineSwitches({}).fixes, reactionLogged: false });
const whyOf = (out, engine, sym) => (out.candidates?.[engine] || []).find((r) => r.symbol === sym)?.why || null;

ok("registry: two paper-trial setups on the engines whose subject they are, an Owner setting, no AI", () => {
  assert.equal(ENGINES.earnings.setups["event-protect"].trial, true);
  assert.equal(ENGINES.earnings.setups["event-protect"].eventDesk, true);
  assert.equal(ENGINES.macro.setups["event-after"].trial, true);
  assert.deepEqual(EVENT_TRADES.kinds.protect, { engine: "earnings", setup: "event-protect" });
  assert.deepEqual(EVENT_TRADES.kinds.after, { engine: "macro", setup: "event-after" });
  assert.ok(ENGINE_TRIALS.some((t) => t.id === "eventProtect") && ENGINE_TRIALS.some((t) => t.id === "eventAfter"));
  assert.match(CLOSE_LABEL["after-event"], /11:00 ET/);
  const def = ownerSettingDef("ENGINES_EVENT_DESK");
  assert.equal(def?.default, "auto"); assert.equal(def?.kind, "choice");
  assert.deepEqual(def.options.map((o) => o[0]), ["auto", "approved", "off"]);
});

ok("switch: auto by default, approved, off; off retires both setups for new trades", () => {
  assert.equal(eventDeskMode({}), "auto");
  assert.equal(eventDeskMode({ ENGINES_EVENT_DESK: "approved" }), "approved");
  assert.equal(eventDeskMode({ ENGINES_EVENT_DESK: "off" }), "off");
  assert.equal(eventDeskMode({ ENGINES_EVENT_DESK: "0" }), "off");
  assert.equal(engineSwitches({}).trials.eventProtect, true);
  assert.equal(engineSwitches({ ENGINES_EVENT_DESK: "off" }).trials.eventAfter, false);
  assert.equal(engineSwitches({ ENGINES_EVENT_DESK: "off" }).eventDesk, "off");
  const off = engineSpecs(undefined, { ...engineSwitches({}).trials, eventProtect: false, eventAfter: false });
  assert.equal(off.earnings.setups["event-protect"].retired, true);
  assert.equal(off.macro.setups["event-after"].retired, true);
  // A retired setup opens nothing.
  const { rec } = run([protect()], { specs: off });
  assert.equal(rec.open.length, 0);
});

ok("protect: the Earnings engine buys the put, sized to the budget and the hedge, as a paper trial", () => {
  const { rec, out } = run([protect()]);
  assert.equal(rec.open.length, 1, JSON.stringify(out.candidates?.earnings));
  const t = rec.open[0];
  assert.equal(t.engine, "earnings"); assert.equal(t.setup, "event-protect"); assert.equal(t.side, "put");
  assert.equal(t.trial, true); assert.equal(t.contract.structure, "long"); assert.equal(t.contract.optionType, "put");
  assert.equal(t.contract.strike, 100); assert.equal(t.contract.expiry, FRI2);
  // A put near $3.06 ask: the $2,000 budget buys 6, the hedge needs 4.
  assert.equal(t.contract.qty, 4); assert.ok(t.contract.flatQty >= 6);
  assert.match(t.contract.size.why, /the hedge needs 4/);
  assert.ok(isEventDeskTrade(t)); assert.equal(t.eventDesk.id, protect().id); assert.equal(t.eventDesk.mode, "auto");
  assert.match(t.tradeId, /^ERN:AAPL-P-.*-EV$/);
  assert.deepEqual(t.exits, {}); assert.equal(t.stopLevel, null);
  assert.equal(t.fill.basis, "ask-bid"); assert.equal(t.fill.entry, t.contract.ask);
  assert.ok(isEventDeskTrade(t) && !t.contract.shares, "never short stock");
  assert.equal(deskTradesById(rec)[protect().id].tradeId, t.tradeId);
});

ok("after: the Macro engine buys SPY shares with a stock stop, or a bought put on the down side", () => {
  const { rec } = run([afterShares()], { nowIso: "2026-12-02T16:00:00.000Z", specs: TRADED });
  assert.equal(rec.open.length, 1);
  const s = rec.open[0];
  assert.equal(s.engine, "macro"); assert.equal(s.setup, "event-after"); assert.equal(s.side, "call");
  assert.equal(s.contract.structure, "shares");
  // $2,000 at risk to a 1.2% stop = about $166,666 of SPY at $600.
  assert.equal(s.contract.shares, Math.floor((2000 / 0.012) / 600));
  assert.equal(s.stopLevel, +(600 * (1 - 0.012)).toFixed(2));
  assert.match(s.tradeId, /^MAC:SPY-S-.*-EV$/);
  const { rec: r2 } = run([afterPut()], { nowIso: "2026-12-02T16:00:00.000Z", specs: TRADED });
  assert.equal(r2.open.length, 1);
  assert.equal(r2.open[0].side, "put"); assert.equal(r2.open[0].contract.optionType, "put"); assert.ok(r2.open[0].contract.qty >= 1);
});

ok("the reaction trade is logged, not traded, by default; its own switch brings it back and leaves protect alone", () => {
  const at = { nowIso: "2026-12-02T16:00:00.000Z" };
  for (const idea of [afterShares(), afterPut()]) {
    const { rec, st, out } = run([idea], at);
    assert.equal(rec.open.length, 0);
    const row = out.candidates.macro.find((r) => r.symbol === "SPY");
    assert.equal(row.why, LOG_ONLY_WHY); assert.equal(row.logOnly, true);
    assert.equal(Object.values(st.shadow?.open || st.shadow || {}).flat().filter((t) => t?.setup === "event-after").length, 0, "no shadow trade: the desk's own log scores the idea");
  }
  // Even an approved idea is not bought while the switch is on.
  assert.equal(run([afterShares()], { ...at, mode: "approved", decisions: { [afterShares().id]: { act: "approve" } } }).rec.open.length, 0);
  assert.equal(run([protect()]).rec.open.length, 1, "protect ideas still trade");
  assert.equal(ENGINES.macro.setups["event-after"].logOnly, true); assert.ok(!ENGINES.earnings.setups["event-protect"].logOnly);
  assert.deepEqual(logOnlyKinds(ENGINES), ["after"]); assert.deepEqual(logOnlyKinds(TRADED), []);
  assert.equal(engineSwitches({}).fixes.reactionLogged, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES_REACTION_LOG_ONLY: v }).fixes.reactionLogged, false, v);
  assert.ok(!TRADED.macro.setups["event-after"].logOnly); assert.doesNotMatch(TRADED.macro.setups["event-after"].how, /not traded/);
  assert.match(ENGINES.macro.setups["event-after"].how, /^Logged and scored, not traded, since 2026-12-30/);
  assert.equal(ENGINES.macro.rules.date, "2026-12-30"); assert.match(ENGINES.macro.rules.note, /event rules/);
  assert.notEqual(TRADED.macro.rules.key, ENGINES.macro.rules.key); assert.equal(TRADED.earnings.rules.key, engineSpecs(engineSwitches({}).fixes).earnings.rules.key);
  assert.equal(ownerSettingDef("ENGINES_REACTION_LOG_ONLY")?.default, true);
});

ok("visibility: an idea without enough visibility never trades", () => {
  const { rec, out } = run([protect({ visibility: { ok: false, why: "report time not known" } })]);
  assert.equal(rec.open.length, 0);
  assert.match(whyOf(out, "earnings", "AAPL"), /not enough visibility: report time not known/);
  const { rec: r2, out: o2 } = run([protect({ visibility: undefined })]);
  assert.equal(r2.open.length, 0); assert.match(whyOf(o2, "earnings", "AAPL"), /no check on file/);
});

ok("the Owner's choice: Skip always stops it; approved mode waits for Approve; off trades nothing", () => {
  const id = protect().id;
  const sk = run([protect()], { decisions: { [id]: { act: "skip" } } });
  assert.equal(sk.rec.open.length, 0); assert.match(whyOf(sk.out, "earnings", "AAPL"), /skipped by the owner/);
  const wait = run([protect()], { mode: "approved" });
  assert.equal(wait.rec.open.length, 0); assert.match(whyOf(wait.out, "earnings", "AAPL"), /waiting for the owner's approval/);
  const appr = run([protect()], { mode: "approved", decisions: { [id]: { act: "approve" } } });
  assert.equal(appr.rec.open.length, 1); assert.equal(appr.rec.open[0].eventDesk.decision, "approve");
  const off = run([protect()], { mode: "off" });
  assert.equal(off.rec.open.length, 0);
  assert.equal(deskGate(protect(), { mode: "auto", nowMs: REPORT + 1 }), "the event has started");
  assert.equal(deskGate(afterShares(), { mode: "auto", nowMs: CPI_EXIT - 10 * 60000 }), "too close to its exit");
});

ok("guards: stale ideas, the never-trade list, the Owner's stop and avoid, a wide spread, a held contract", () => {
  const stale = run([protect()], { builtAtIso: new Date(Date.parse(PM_RUN) - 7 * 3600000).toISOString() });
  assert.equal(stale.rec.open.length, 0); assert.match(whyOf(stale.out, "earnings", "AAPL"), /too old/);
  const nt = run([protect({ sym: "UVXY", trade: { ...protect().trade, strike: 20 } })]);
  assert.equal(nt.rec.open.length, 0); assert.match(whyOf(nt.out, "earnings", "UVXY"), /never-trade/);
  const stop = run([protect()], { controls: { stop: true } });
  assert.equal(stop.rec.open.length, 0); assert.match(whyOf(stop.out, "earnings", "AAPL"), /stopped by the owner/);
  const avoid = run([protect()], { controls: { avoid: new Set(["AAPL"]) } });
  assert.equal(avoid.rec.open.length, 0); assert.match(whyOf(avoid.out, "earnings", "AAPL"), /avoid list/);
  const lim = run([protect()], { controls: { limits: { any: true, openUsd: 500 } } });
  assert.equal(lim.rec.open.length, 0);
  // The dial: Safer halves the count.
  const safer = run([protect({ trade: { ...protect().trade, hedgeQty: 6 } })], { controls: { dial: { level: "safer", label: "Safer", sizeMult: 0.5 } } });
  assert.equal(safer.rec.open[0].contract.qty, 3);
  const wide = run([protect()], { chains: { ...CHAINS, AAPL: chainOf(100, { wide: true }) } });
  assert.equal(wide.rec.open.length, 0); assert.match(whyOf(wide.out, "earnings", "AAPL"), /spread is too wide/);
  // A contract another trade already holds is not bought twice.
  const held = run([protect()]);
  stepBook(held.st, held.rec, input([protect({ id: "protect|other" })]));
  assert.equal(held.rec.open.length, 1);
  // The same idea twice in one run trades once.
  const twice = run([protect(), protect()]);
  assert.equal(twice.rec.open.length, 1);
});

ok("limits: the trial's own slots and at most three event trades a day", () => {
  const ideas = ["AAPL", "MSFT", "NVDA", "AMZN"].map((sym, k) => protect({ id: `protect|earn:${sym}`, sym, trade: { ...protect().trade, strike: 100 + k } }));
  const chains = { ...CHAINS, MSFT: chainOf(101), NVDA: chainOf(102), AMZN: chainOf(103) };
  const { rec, out } = run(ideas, { chains });
  assert.equal(rec.open.length, 3);
  const why4 = whyOf(out, "earnings", "AMZN");
  assert.ok(/no free slot|day limit/.test(why4), why4);
});

ok("exit: sold at the 11:00 ET run after the event, whatever it shows; a share trade's stop closes it first", () => {
  const { rec, st } = run([protect()]);
  const t = rec.open[0];
  assert.equal(eventExitDue(t, NEXT_EXIT - 31 * 60000), false);
  assert.equal(eventExitDue(t, NEXT_EXIT - 20 * 60000), true);
  // The 10:00 ET run (manage) holds; the 11:00 ET run sells.
  const ten = stepBook(st, rec, { ...input([], { nowIso: "2026-12-02T15:00:00.000Z" }), eventDesk: null });
  assert.equal(rec.open.length, 1, JSON.stringify(ten.closed));
  stepBook(st, rec, { ...input([], { nowIso: NEXT_AM }), eventDesk: null });
  assert.equal(rec.open.length, 0); assert.equal(rec.closed[0].status, "after-event");
  // A share trade whose stop is hit closes as a stock stop before its time exit.
  const s = run([afterShares()], { nowIso: "2026-12-02T16:00:00.000Z", specs: TRADED });
  const down = { ...CHAINS, SPY: chainOf(590) };
  stepBook(s.st, s.rec, { ...input([], { nowIso: "2026-12-02T20:30:00.000Z", chains: down }), eventDesk: null });
  assert.equal(s.rec.closed[0]?.status, "stock-stop");
});

ok("NAV caps: engine stock and open risk hold an event trade back; a protect does not count against its stock's name cap", () => {
  // A $1M account: the name cap ($50,000) is well under the $166K SPY trade.
  const small = navPlan({ nav: 1_000_000 });
  const sh = run([afterShares()], { nowIso: "2026-12-02T16:00:00.000Z", navPlan: small, specs: TRADED });
  assert.equal(sh.rec.open.length, 0, "the share trade passes the name cap");
  assert.match(whyOf(sh.out, "macro", "SPY"), /account cap/);
  // A $10M account takes it, and a protect on a name held $1,000 under its $500,000 cap still opens.
  const big = navPlan({ nav: 10_000_000 });
  const ok1 = run([afterShares()], { nowIso: "2026-12-02T16:00:00.000Z", navPlan: big, specs: TRADED });
  assert.equal(ok1.rec.open.length, 1);
  const rec = emptyRecord(), st = emptyState();
  rec.open.push({ engine: "fundamentals", tag: "FUN", symbol: "AAPL", side: "call", setup: "rank-top", entryDate: "2026-11-20T16:00:00.000Z", contract: { structure: "shares", shares: 4990, mid: 100, usd: 499000 }, stopLevel: 95, tradeId: "FUN:AAPL-S" });
  stepBook(st, rec, input([protect()], { navPlan: big }));
  assert.equal(rec.open.filter((t) => t.setup === "event-protect").length, 1, "the hedge opens beside a name at its cap");
});

ok("the history test and variants never see the desk (no eventDesk input)", () => {
  const rec = emptyRecord(), st = emptyState();
  const inp = input([protect()]); delete inp.eventDesk;
  stepBook(st, rec, inp);
  assert.equal(rec.open.length, 0);
});

console.log(`engines-event-desk-smoke: ${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
