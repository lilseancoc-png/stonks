#!/usr/bin/env node
// The Earnings engine's run-ins (2026-12-30): an open run-in trade follows its
// report date (lib/engines/report-reread.mjs, Owner Settings
// ENGINES_RUNIN_REREAD), and very rich options buy shares instead of nothing
// (rules step 37, Owner Settings ENGINES_RUNIN_DEAR_SHARES).
// Runs the live hook itself: a run-in is bought by runEngines, the company
// moves its report, and the next runs must sell before it.
// No network, no store, no AI: made-up bars, reports and option chains.
// Run: node scripts/engines-runin-smoke.mjs (engines-smoke runs it too).
import assert from "node:assert/strict";
import { runEngines } from "../lib/engines/index.mjs";
import { emptyRecord, emptyState, tradeLedger } from "../lib/engines/book.mjs";
import { ENGINES, ENGINE_FIXES, engineSpecs, engineSwitches, isSharesTrade } from "../lib/engines/config.mjs";
import { followReportDate, runInRereadOn } from "../lib/engines/report-reread.mjs";
import { cardFor, cardProblems } from "../lib/engines/rule-cards.mjs";
import { accountLimits } from "../lib/owner-controls.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { bsPrice } from "../lib/greeks.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (err) { process.exitCode = 1; console.log(`FAIL ${name}`); console.log(err?.stack || err); } };

// Monday 2026-11-16; ET is UTC-5; Thanksgiving is the 26th.
const at = (date, hhmm) => { const [h, m] = hhmm.split(":").map(Number); return new Date(Date.parse(`${date}T00:00:00Z`) + ((h + 5) * 60 + m) * 60000).toISOString(); };
const BUY = "2026-11-16", OLD = "2026-11-24";
const days = (end, k) => { const out = [], d = new Date(end + "T12:00:00Z"); while (out.length < k) { const s = d.toISOString().slice(0, 10); if (d.getUTCDay() % 6 && s !== "2026-11-26") out.unshift(s); d.setUTCDate(d.getUTCDate() - 1); } return out; };
const ALL = days("2026-11-25", 430).map((t, i) => { const c = 60 * Math.exp(i * 0.0015) * (1 + 0.002 * Math.sin(i * 0.9)); return { t, o: c * 0.998, h: c * 1.008, l: c * 0.99, c, v: 1e6 }; });
const barsTo = (today) => ALL.filter((b) => b.t < today);
const chainFor = (spot, nowMs, iv = 0.35) => {
  const chains = {};
  for (const dte of [11, 18, 25, 32, 39, 46, 60, 74, 102]) {
    const c = [], p = [];
    for (let k = 0.7; k <= 1.3001; k += 0.025) {
      const K = Math.round(spot * k * 2) / 2;
      for (const [type, col] of [["call", c], ["put", p]]) { const px = bsPrice(type, spot, K, dte / 365, iv, 0.045); if (px > 0.05) col.push({ s: K, b: +(px * 0.98).toFixed(2), a: +(px * 1.02).toFixed(2), l: +px.toFixed(2), iv, oi: 800, v: 60 }); }
    }
    // Whole epoch days, so the same contracts are there on every run.
    chains[(Math.floor(Date.parse(BUY + "T00:00:00Z") / 1000) + dte * 86400)] = { c, p };
  }
  return chains;
};
// Five past reports with a rise into each one, so the run-in rule holds.
const PAST = ["2025-08-20", "2025-11-19", "2026-02-18", "2026-05-20", "2026-08-19"].map((date) => ({ date, session: "PM", epsActual: 1.1, epsEstimate: 1, movePct: 0.02, week1Pct: 0.01, pre10Pct: 0.04 }));
// next: the date our main source has (null = none); reports: what is on file.
const go = (loaded, date, hhmm, { next = { date: OLD, session: "PM" }, extra = [], reportDates = null, env = {}, pctile = 40, rv30 = 0.33, sharesUsd = null } = {}) => {
  const bars = barsTo(date), spot = bars.at(-1).c, events = [...PAST, ...extra];
  const r = runEngines({
    loaded, builtAtIso: at(date, hhmm), tickers: ["AAA"], barsOf: () => bars, env: { ENGINES_VARIANTS: "0", ENGINES_EV_GATE: "0", ...env }, macroState: "neutral", regime: { cell: "up-calm" }, reportDates,
    ...(sharesUsd ? { controls: { stop: false, avoid: new Map(), watch: new Set(), catalysts: [], catalystSyms: new Set(), dial: null, any: false, limits: accountLimits({ ACCOUNT_LIMIT_SHARES_USD: String(sharesUsd) }) } } : {}),
    chains: { AAA: { spot, chains: chainFor(spot, Date.parse(at(date, hhmm))), ivRank: { pctile, iv: 0.35 }, technicals: { volRegime: { rv30 } }, earningsHx: { events, next } } },
    earningsStore: { tickers: { AAA: { events } } },
  });
  assert.ok(!r.skipped, String(r.skipped)); assert.ok(!r.errors?.length, JSON.stringify(r.errors));
  return loaded.record;
};
const runIns = (list) => list.filter((t) => t.setup === "run-in");
const buy = (env = {}) => { const loaded = { record: emptyRecord(), state: emptyState() }; go(loaded, BUY, "12:00", { env }); const got = runIns(loaded.record.open); assert.equal(got.length, 2, `a call and its shares, got ${got.map((t) => t.tradeId)}`); assert.ok(got.some(isSharesTrade) && got.some((t) => !isSharesTrade(t))); return loaded; };
const event = (t) => t.ledger.inv.find((r) => r.kind === "event");

ok("bought ahead of a Nov 24 evening report: sold by Nov 24, unchanged while the date holds", () => {
  const x = buy();
  for (const t of runIns(x.record.open)) { assert.equal(t.exitBy, OLD); assert.equal(t.exitMove, undefined); assert.equal(event(t).text, `closed before the report (by ${OLD})`); }
  go(x, "2026-11-17", "10:00"); go(x, "2026-11-18", "15:30");
  assert.equal(runIns(x.record.open).length, 2); for (const t of runIns(x.record.open)) { assert.equal(t.exitBy, OLD); assert.equal(t.exitMove, undefined); assert.equal(event(t).text, tradeLedger(t).inv.find((r) => r.kind === "event").text); }
});

ok("the report moves up to Nov 19: the call and its shares are both sold before it", () => {
  const x = buy(), moved = { next: { date: "2026-11-19", session: "PM" } };
  go(x, "2026-11-18", "10:00", moved);
  for (const t of runIns(x.record.open)) { assert.equal(t.exitBy, "2026-11-19"); assert.deepEqual(t.exitMove, { from: OLD, at: "2026-11-18", report: { date: "2026-11-19", session: "PM" } }); assert.equal(event(t).at, "2026-11-19"); assert.match(event(t).text, /by 2026-11-19; the report moved up, it was 2026-11-24/); }
  const r = go(x, "2026-11-19", "10:00", moved), done = runIns(r.closed);
  assert.equal(runIns(r.open).length, 0); assert.deepEqual(done.map((t) => t.status), ["event-exit", "event-exit"], "sold in the morning, before the evening report"); assert.ok(done.every((t) => !t.exitLate));
  // Learned of it only that day, with the report before the open next day.
  const y = buy(); go(y, "2026-11-18", "10:00", { next: { date: "2026-11-19", session: "AM" } });
  assert.deepEqual(runIns(y.record.closed).map((t) => t.status), ["event-exit", "event-exit"], "the last session before it is today");
});

ok("switched off: the trade is held through the moved report, as before", () => {
  const env = { ENGINES_RUNIN_REREAD: "0" }, x = buy(env), moved = { next: { date: "2026-11-19", session: "PM" }, env };
  go(x, "2026-11-18", "10:00", moved); const r = go(x, "2026-11-19", "15:30", moved);
  assert.equal(runIns(r.open).length, 2); assert.ok(runIns(r.open).every((t) => t.exitBy === OLD && !t.exitMove));
});

ok("same day, but before the open instead of after the close: sold a session earlier", () => {
  const x = buy(), am = { next: { date: OLD, session: "AM" } };
  go(x, "2026-11-20", "10:00", am); assert.ok(runIns(x.record.open).every((t) => t.exitBy === "2026-11-23")); assert.equal(runIns(x.record.open).length, 2);
  assert.equal(runIns(go(x, "2026-11-23", "10:00", am).closed).length, 2);
  // The time of day only missing this run is not a move.
  const y = buy(); go(y, "2026-11-23", "15:30", { next: { date: OLD, session: "TBD" } });
  assert.equal(runIns(y.record.open).length, 2); assert.ok(runIns(y.record.open).every((t) => t.exitBy === OLD && !t.exitMove));
  // Bought ahead of the next morning's report, now named for this day with no
  // time: it may be out before the open, so it did move.
  const z = { entryDate: at(BUY, "12:00"), exitBy: "2026-11-23", facts: { nextDate: OLD } }, tbd = { next: { date: "2026-11-23", session: "TBD", exitBy: "2026-11-20" } };
  assert.equal(followReportDate(z, tbd, "2026-11-18"), true); assert.equal(z.exitBy, "2026-11-20");
  const slim = { entryDate: at(BUY, "12:00"), exitBy: OLD, signalDate: `pre-${OLD}` }; assert.equal(followReportDate(slim, { next: { date: OLD, session: "TBD", exitBy: "2026-11-23" } }, "2026-11-18"), false, "a slim shadow trade knows its date too");
});

ok("moved up and then back: the first sale day returns; moved later: it never goes past the first", () => {
  const x = buy();
  go(x, "2026-11-17", "10:00", { next: { date: "2026-11-20", session: "PM" } }); assert.ok(runIns(x.record.open).every((t) => t.exitBy === "2026-11-20"));
  // No date at all this run: nothing is known to have moved back.
  go(x, "2026-11-17", "12:00", { next: null }); assert.ok(runIns(x.record.open).every((t) => t.exitBy === "2026-11-20"));
  go(x, "2026-11-17", "15:30"); assert.ok(runIns(x.record.open).every((t) => t.exitBy === OLD && !t.exitMove && event(t).text === `closed before the report (by ${OLD})`));
  go(x, "2026-11-18", "10:00", { next: { date: "2026-12-02", session: "PM" } }); assert.ok(runIns(x.record.open).every((t) => t.exitBy === OLD && !t.exitMove));
  assert.equal(runIns(go(x, OLD, "10:00", { next: { date: "2026-12-02", session: "PM" } }).closed).length, 2);
});

ok("another source has it earlier: the sale day follows that one too", () => {
  const x = buy();
  go(x, "2026-11-17", "10:00", { reportDates: { AAA: [{ date: "2026-11-20", session: "TBD", source: "nasdaq" }] } });
  assert.ok(runIns(x.record.open).every((t) => t.exitBy === "2026-11-19" && t.exitMove.report.date === "2026-11-20"));
  // Naming a later day, or no longer naming the earlier one, changes nothing.
  go(x, "2026-11-18", "10:00", { reportDates: { AAA: [{ date: "2026-12-01", session: "PM", source: "nasdaq" }] } });
  assert.ok(runIns(x.record.open).every((t) => t.exitBy === OLD && !t.exitMove));
});

ok("the report is already out: sold at that run", () => {
  const surprise = { date: "2026-11-17", session: "PM", epsActual: 1.2, epsEstimate: 1 };
  for (const [why, day, over] of [
    ["the morning after, its reaction still to come", "2026-11-18", { next: { date: "2027-02-17", session: "PM" }, extra: [surprise] }],
    ["found two sessions late", "2026-11-20", { next: { date: "2027-02-17", session: "PM" }, extra: [surprise] }],
    ["no row on file yet, but the next date is already the quarter after", "2026-11-18", { next: { date: "2027-02-17", session: "TBD" } }],
    ["this morning, no next date", "2026-11-18", { next: null, extra: [{ ...surprise, date: "2026-11-18", session: "AM" }] }],
  ]) {
    const x = buy(), r = go(x, day, "10:00", over), done = runIns(r.closed);
    assert.deepEqual(done.map((t) => t.status), ["event-exit", "event-exit"], why); assert.equal(runIns(r.open).length, 0, why);
  }
  // The last report before the buy is not ours.
  const x = buy(); go(x, "2026-11-17", "10:00"); assert.equal(runIns(x.record.open).length, 2);
});

ok("shadow trades follow the same way; other trades have no report day to move", () => {
  const x = buy(), sh = runIns(x.record.open).map((t) => ({ ...structuredClone(t), shadow: true }));
  x.state.engines.earnings.shadow = { open: sh, closed: [] };
  go(x, "2026-11-17", "10:00", { next: { date: "2026-11-19", session: "AM" } });
  assert.ok(x.state.engines.earnings.shadow.open.every((t) => t.exitBy === "2026-11-18"));
  go(x, "2026-11-18", "10:00", { next: { date: "2026-11-19", session: "AM" } });
  assert.equal(x.state.engines.earnings.shadow.open.length, 0); assert.ok(x.state.engines.earnings.shadow.closed.length >= 1);
  const earn = { next: { date: "2026-11-19", session: "PM", exitBy: "2026-11-19" }, reacting: { date: "2026-11-18" }, last: null };
  for (const t of [{ entryDate: at(BUY, "12:00"), exitBy: null }, { entryDate: at(BUY, "12:00"), sellOn: "2026-11-20" }]) { const was = JSON.stringify(t); assert.equal(followReportDate(t, earn, "2026-11-18"), false); assert.equal(JSON.stringify(t), was); }
  // A stock with no view this run keeps the day it has.
  const t = { entryDate: at(BUY, "12:00"), exitBy: OLD }; for (const e of [null, undefined, {}, { next: null, last: null, reacting: null }]) assert.equal(followReportDate(t, e, "2026-11-18"), false); assert.deepEqual(t, { entryDate: at(BUY, "12:00"), exitBy: OLD });
});

ok("one Owner Settings switch, one dated line in the change log, no rules step", () => {
  const d = ownerSettingDef("ENGINES_RUNIN_REREAD"); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.group === "Strategy engines");
  assert.equal(runInRereadOn({}), true); for (const v of ["0", "off", "false", "no", " OFF "]) assert.equal(runInRereadOn({ ENGINES_RUNIN_REREAD: v }), false, v); assert.equal(runInRereadOn({ ENGINES_RUNIN_REREAD: "1" }), true);
  assert.doesNotMatch(JSON.stringify(ENGINES.earnings.rules), /reread/i); assert.deepEqual(engineSpecs().earnings.rules, ENGINES.earnings.rules);
  const x = buy(), lines = () => x.state.changesLog.filter((c) => c.kind === "timing" && c.engine === "earnings" && /report/.test(c.text));
  assert.equal(lines().length, 1); assert.match(lines()[0].text, /sale day now follows the report date/); go(x, "2026-11-17", "10:00"); assert.equal(lines().length, 1, "said once");
  go(x, "2026-11-17", "12:00", { env: { ENGINES_RUNIN_REREAD: "0" } }); assert.equal(lines().length, 2);
});

// ---- very rich options buy shares (rules step 37) ----------------------------
const OFF = { ENGINES_RUNIN_DEAR_SHARES: "0" };
const at1 = (o = {}) => { const x = { record: emptyRecord(), state: emptyState() }; go(x, BUY, "12:00", o); return { ...x, got: runIns(x.record.open) }; };
const cost = (t) => t.contract.shares * t.entrySpot;

ok("very rich options: the run-in buys shares alone, one budget, still sold before the report", () => {
  const dear = at1({ pctile: 95 }), t = dear.got[0];
  assert.equal(dear.got.length, 1); assert.ok(isSharesTrade(t)); assert.equal(t.side, "call"); assert.equal(t.exitBy, OLD);
  assert.equal(t.twinOf, undefined); assert.equal(t.twin, undefined); assert.match(JSON.stringify(t), /options very-rich: shares only/);
  assert.match(t.reasons.join(" "), /very rich against the stock's own history: buys shares instead of a call/);
  // The same trade "rich" options already bought, share for share: the whole budget once, never a call's half beside it.
  const rich = at1({ pctile: 85 }).got; assert.equal(rich.length, 1);
  assert.equal(t.contract.shares, rich[0].contract.shares); assert.equal(t.contract.size?.twinShare, undefined);
  const both = at1().got, twin = both.find(isSharesTrade); assert.equal(both.length, 2); assert.ok(t.contract.shares >= twin.contract.shares);
  // An engine set to shares only had the same gap.
  const only = { ENGINES_INSTRUMENT_EARNINGS: "shares" }; assert.equal(at1({ pctile: 95, env: only }).got.length, 1); assert.equal(at1({ pctile: 95, env: { ...only, ...OFF } }).got.length, 0);
  // It is sold at the report like any run-in, and one stock is bought once.
  go(dear, "2026-11-17", "12:00", { pctile: 95 }); assert.equal(runIns(dear.record.open).length, 1);
  go(dear, "2026-11-24", "10:00", { pctile: 95 }); assert.equal(runIns(dear.record.open).length, 0); assert.equal(runIns(dear.record.closed).length, 1);
});

ok("the share limits hold: the most one stock trade may cost, and room under the open-shares limit", () => {
  const free = cost(at1({ pctile: 95 }).got[0]);
  const lim = Math.floor(free / 2), t = at1({ pctile: 95, env: { ENGINES_SHARES_MAX_USD: String(lim) } }).got[0];
  assert.ok(t && cost(t) <= lim * 1.001, `${cost(t)} over ${lim}`);
  assert.equal(at1({ pctile: 95, sharesUsd: free - 1000 }).got.length, 0); assert.equal(at1({ pctile: 95, sharesUsd: free + 1000 }).got.length, 1);
});

ok("switched off, or with no share buys allowed, very rich options buy nothing, as before", () => {
  assert.equal(at1({ pctile: 95, env: OFF }).got.length, 0);
  assert.equal(at1({ pctile: 95, env: { ENGINES_SHARES: "0" } }).got.length, 0);
  assert.equal(at1({ pctile: 95, env: { ENGINES_INSTRUMENT_EARNINGS: "options" } }).got.length, 0);
  assert.equal(at1({ pctile: 95, env: { ENGINES_RUNIN_BY_IV: "0" } }).got.length, 0);
  // The run-in's own rule also holds with the other share rule (ENGINES_IV_VEHICLE) off.
  const own = at1({ pctile: 95, env: { ENGINES_IV_VEHICLE: "0" } }).got; assert.equal(own.length, 1); assert.ok(isSharesTrade(own[0]));
});

ok("every other run-in is the same trade with the repair on or off", () => {
  // The list of switches that are off differs, and at rich options the trade
  // (shares alone either way) now also says why.
  const strip = (l) => JSON.stringify(l, (k, v) => (["fixesOff", "rulesKey"].includes(k) ? undefined : k === "reasons" ? v.filter((x) => !/^Options are rich against/.test(x)) : v));
  for (const o of [{}, { pctile: 10 }, { pctile: 85 }, { pctile: 95, rv30: 0.5 }, { pctile: null }, { pctile: 40, env: { ENGINES_INSTRUMENT_EARNINGS: "shares" } }, { pctile: 95, env: { ENGINES_INSTRUMENT_EARNINGS: "default" } }]) {
    const a = at1(o).got, b = at1({ ...o, env: { ...o.env, ...OFF } }).got;
    assert.ok(a.length, JSON.stringify(o)); assert.equal(strip(a), strip(b), JSON.stringify(o));
  }
});

ok("which past reports it reads: the eight before the newest one, and the words say so", () => {
  // A newest report the stock fell into does not change the pick (owner, 2026-12-29: "Leave it out").
  const t = buy().record.open.find((x) => x.setup === "run-in"); assert.match(t.reasons.join(" "), /Rose into \d of the \d reports before its newest one/);
  assert.match(ENGINES.earnings.setups["run-in"].how, /most of the 8 reports before its newest one/);
});

ok("the repair is rules step 37 on Earnings alone, with a rule card and its own switch", () => {
  const d = ownerSettingDef("ENGINES_RUNIN_DEAR_SHARES"); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.group === "Strategy engines"); assert.match(d.help, /Changes no Top Pick/);
  assert.equal(engineSwitches({}).fixes.runInDear, true); assert.equal(engineSwitches(OFF).fixes.runInDear, false);
  const R = ENGINES.earnings.rules; assert.equal(R.date, "2026-12-30"); assert.match(R.note, /^New rules \(run-in repair\)/); assert.equal(R.n, R.before.n + 1); assert.match(R.key, /\|runin:runInDear$/);
  assert.equal(ENGINE_FIXES.find((f) => f.id === "runInDear").step, 37);
  const card = cardFor("earnings", R); assert.equal(card?.id, "runindear"); assert.deepEqual(cardProblems(card), []);
  const on = engineSpecs(engineSwitches({}).fixes), off = engineSpecs(engineSwitches(OFF).fixes); assert.equal(off.earnings.rules.n, on.earnings.rules.n - 1); assert.match(off.earnings.rules.switchNote, /very rich.*is switched off/); assert.equal(off.earnings.setups["run-in"].bothShares, false);
  for (const id of Object.keys(ENGINES)) if (id !== "earnings") { assert.deepEqual(off[id], on[id], id); assert.doesNotMatch(String(ENGINES[id].rules?.key || ""), /runin:/, id); }
});

console.log(`engines run-in smoke ${process.exitCode ? "FAILED" : "passed"} (${n} checks)`);
