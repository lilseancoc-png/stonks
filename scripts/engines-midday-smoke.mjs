#!/usr/bin/env node
// Midday options and close entries (2026-12-22, owner: "implement 1-2").
//   ENGINES_OPTION_MIDDAY  options open from the 12:00 ET run, and an option's
//                          time limit and days-to-expiry exit wait for it
//   ENGINES_CLOSE_ENTRY    the channel-low trial buys its shares at the 16:10
//                          ET run on that day's finished bar
// No network, no store, no AI: synthetic bars and option chains only.
// Run: node scripts/engines-midday-smoke.mjs (engines-smoke runs it too).
import assert from "node:assert/strict";
import { optionMorning, previousTradingDate, nextTradingDate } from "../lib/us-equity-calendar.mjs";
import { ENGINES, SIGNAL_IDS, BOOK, CLOSE_ENTRY_SETUPS, contractFor, engineSwitches, engineSpecs, isSharesTrade } from "../lib/engines/config.mjs";
import { stepBook, emptyRecord, emptyState } from "../lib/engines/book.mjs";
import { evalReversion } from "../lib/engines/signals.mjs";
import { pickContract, quoteContract, expiryExitDate, positionUsd } from "../lib/engines/contracts.mjs";
import { runEngines, buildCloseViews } from "../lib/engines/index.mjs";
import { runVariants } from "../lib/engines/variants.mjs";
import { precompute, featAt } from "../lib/engines/features.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { runWebullMirror } from "../lib/webull-mirror.mjs";
import { bsPrice } from "../lib/greeks.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (err) { process.exitCode = 1; console.log(`FAIL ${name}`); console.log(err?.stack || err); } };
const okAsync = async (name, fn) => { try { await fn(); n++; console.log(`  ✓ ${name}`); } catch (err) { process.exitCode = 1; console.log(`FAIL ${name}`); console.log(err?.stack || err); } };

// 2026-11-16 is a Monday; ET is UTC-5.
const END = "2026-11-13", DAY = "2026-11-16", NEXT = "2026-11-17";
const at = (date, hhmm) => { const [h, m] = hhmm.split(":").map(Number); return new Date(Date.parse(`${date}T00:00:00Z`) + ((h + 5) * 60 + m) * 60000).toISOString(); };
const sw = engineSwitches({}), LIVE = engineSpecs(sw.fixes, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);

function chainFor(spot, nowMs, iv = 0.35) {
  const chains = {};
  for (const dte of [9, 16, 23, 30, 37, 44, 58, 72, 100]) {
    const c = [], p = [];
    for (let k = 0.7; k <= 1.3001; k += 0.025) {
      const K = Math.round(spot * k * 2) / 2;
      for (const [type, col] of [["call", c], ["put", p]]) {
        const px = bsPrice(type, spot, K, dte / 365, iv, 0.045);
        if (px > 0.05) col.push({ s: K, b: +(px * 0.97).toFixed(2), a: +(px * 1.03).toFixed(2), l: +px.toFixed(2), iv, oi: 800, v: 60 });
      }
    }
    chains[Math.floor((nowMs + dte * 86400000) / 1000)] = { c, p };
  }
  return chains;
}
const baseF = (o = {}) => ({
  i: 400, date: END, c: 100, o: 99.5, h: 100.5, l: 99, v: 1.5e6, pc: 99, ret1: 0.01, ret3: 0.01, ret5: 0.02, ret10: 0.03, ret21: 0.05, ret63: 0.12, ret126: 0.25, ret252: 0.4,
  sma10: 99, sma20: 98, sma50: 94, sma100: 90, sma200: 85, sma50Prev: 93, sma200Prev: 84, sd20: 2, z20: 1, atr: 2, atrPct: 0.02, rsi14: 60, rsi2: 60, rsi2Min3: 50, rsi2Max3: 70,
  hi20p: 101, lo20p: 95, hi55p: 102, lo55p: 88, hi252: 103, lo252: 60, lo5: 97.5, hi5: 101, bbw: 0.08, bbwRank: 0.5, bbwRankPrev: 0.5, volRatio: 1, rv20: 0.3, rv60: 0.3,
  upStreak: 1, downStreak: 0, rangePos: 0.7, gap: 0.005, dayAtr: 0.5, move3Atr: 0.5, move5Atr: 1, distHi252: -0.03, ...o,
});
const V = (sym, f, o = {}) => ({ sym, isEtf: false, spot: f.c, f, ...o });
const washout = (o = {}) => baseF({ c: 90, pc: 93, sma20: 97, sma200: 85, sd20: 3, z20: -2.4, rsi2: 6, sma5: 92, move5Atr: -3, downStreak: 4, rangePos: 0.6, l: 89, ...o });
const channelLow = (o = {}) => baseF({ c: 100, pc: 99, sma200: 85, reg100Slope: 0.001, reg100R2: 0.75, reg100Z: -2.4, reg100Fit: 106, rangePos: 0.8, rsi2: 40, ...o });
const CTX = { spy: baseF({ c: 500, sma50: 480 }), byId: {}, macro: null, env: { rates: "on hold", vix: "15-20" }, macroEvent: null, regime: { cell: "up-calm", era: "normal", stressed: false }, macroState: "neutral" };
const chainMs = Date.parse(at(DAY, "10:00"));
const chainsOf = (views) => Object.fromEntries(Object.values(views).map((v) => [v.sym, { spot: v.spot, chains: chainFor(90, chainMs) }]));
const RISK = { mode: "risk", budget: 10000 };
function step(st, rec, views, date, hhmm, o = {}) {
  const nowIso = at(date, hhmm), ms = Date.parse(nowIso), data = o.data || chainsOf(views);
  return stepBook(st, rec, { nowIso, today: date, late: Number(hhmm.slice(0, 2)) >= 13, views, ctx: { ...CTX, date, byId: views }, engines: ["reversion"], specs: LIVE, shares: true, sizing: RISK, fillBasis: true,
    quote: (t) => (data[t.symbol] ? quoteContract(data[t.symbol], t.contract, { nowMs: ms }) : null),
    pick: (view, side, spec, c) => pickContract(data[view.sym], side, contractFor(spec, c?.setup), { nowMs: ms }),
    optionWait: optionMorning(ms), ...o });
}
const fresh = () => ({ st: emptyState(), rec: emptyRecord() });
const bounce = () => ({ AAA: V("AAA", washout()) });

// ---- the clock and the switches ---------------------------------------------
ok("clock: before 12:00 ET on a full session only; half days, holidays and weekends never wait", () => {
  for (const [d, h, want] of [[DAY, "10:00", true], [DAY, "11:00", true], [DAY, "11:59", true], [DAY, "12:00", false], [DAY, "15:30", false], [DAY, "16:10", false], ["2026-12-24", "10:00", false], ["2026-12-25", "10:00", false], ["2026-11-14", "10:00", false]])
    assert.equal(optionMorning(Date.parse(at(d, h))), want, `${d} ${h}`);
  // Daylight time: 10:00 ET is 14:00 UTC in July.
  assert.equal(optionMorning(Date.parse("2026-07-14T15:59:00Z")), true); assert.equal(optionMorning(Date.parse("2026-07-14T16:00:00Z")), false);
  assert.equal(nextTradingDate("2026-12-24"), "2026-12-28"); assert.equal(previousTradingDate("2026-12-28"), "2026-12-24"); assert.equal(nextTradingDate(END), DAY);
});
ok("switches: midday options on unless set off, close entries off unless set on, both on the Owner Settings page", () => {
  assert.equal(sw.optionMidday, true); assert.equal(sw.closeEntry, false);
  assert.equal(engineSwitches({ ENGINES_OPTION_MIDDAY: "0" }).optionMidday, false); assert.equal(engineSwitches({ ENGINES_CLOSE_ENTRY: "off" }).closeEntry, false); assert.equal(engineSwitches({ ENGINES_CLOSE_ENTRY: "1" }).closeEntry, true);
  for (const [key, on] of [["ENGINES_OPTION_MIDDAY", true], ["ENGINES_CLOSE_ENTRY", false]]) {
    const d = ownerSettingDef(key);
    assert.ok(d && d.kind === "switch" && d.default === on && d.scope === "build" && d.group === "Strategy engines", key); assert.match(d.help, /Changes no Top Pick/, key);
  }
  assert.deepEqual(Object.keys(CLOSE_ENTRY_SETUPS), ["reversion"]);
  for (const k of CLOSE_ENTRY_SETUPS.reversion) assert.equal(ENGINES.reversion.setups[k]?.calls, "shares", k);
});

// ---- 1. option entries --------------------------------------------------------
ok("a two-part signal buys its shares half in the morning and its option half at noon, one budget, one slot", () => {
  // The same signal bought whole (the rule off), to compare against.
  const a = fresh(); step(a.st, a.rec, bounce(), DAY, "10:00", { optionWait: false });
  const wo = a.rec.open.find((t) => !isSharesTrade(t)), ws = a.rec.open.find(isSharesTrade);
  assert.ok(wo && ws && ws.twinOf === wo.tradeId && wo.twin === ws.tradeId, "the rule off: both halves at once");

  const { st, rec } = fresh();
  const am = step(st, rec, bounce(), DAY, "10:00");
  assert.equal(am.opened.length, 1); const sh = rec.open[0];
  assert.ok(isSharesTrade(sh)); assert.equal(sh.optionLater, DAY); assert.equal(sh.twinOf, undefined); assert.equal(sh.contract.shares, ws.contract.shares, "the shares half is the size it was");
  assert.match(sh.contract.size.why, /option half waits for the 12:00 ET run/);
  assert.ok(am.candidates.reversion.some((r) => r.taken && /option half waits/.test(r.note || "")));
  assert.equal(st.engines.reversion.shadow.open.length, 0);
  // 11:00: still morning, nothing more.
  assert.equal(step(st, rec, bounce(), DAY, "11:00").opened.length, 0);
  const noon = step(st, rec, bounce(), DAY, "12:00");
  assert.equal(noon.opened.length, 1); const op = noon.opened[0];
  assert.ok(!isSharesTrade(op)); assert.equal(op.contract.qty, wo.contract.qty, "the option half is the size it was"); assert.equal(op.contract.size.twinShare, 0.5);
  assert.equal(op.twin, sh.tradeId); assert.equal(sh.twinOf, op.tradeId); assert.equal(sh.optionLater, undefined);
  assert.equal(rec.open.filter((t) => t.engine === "reversion" && !t.twinOf && !t.trial).length, 1, "one slot for the pair");
  // Never twice.
  for (const h of ["13:30", "14:30", "15:30"]) assert.equal(step(st, rec, bounce(), DAY, h).opened.length, 0, h);
  assert.equal(step(st, rec, bounce(), NEXT, "12:00").opened.length, 0);
});
ok("a missed 12:00 run: the option half is bought at the next run that day, never the day after", () => {
  const x = fresh(); step(x.st, x.rec, bounce(), DAY, "10:00");
  assert.equal(step(x.st, x.rec, bounce(), DAY, "13:30").opened.length, 1);
  const y = fresh(); step(y.st, y.rec, bounce(), DAY, "10:00");
  assert.equal(step(y.st, y.rec, bounce(), NEXT, "12:00").opened.length, 0); assert.ok(y.rec.open.every(isSharesTrade));
});
ok("the option half is not bought when the signal is gone, the owner stopped trades, no contract fits or the shares half has closed", () => {
  const start = () => { const x = fresh(); step(x.st, x.rec, bounce(), DAY, "10:00"); assert.equal(x.rec.open.length, 1); return x; };
  let x = start(); assert.equal(step(x.st, x.rec, { AAA: V("AAA", baseF({ c: 90 })) }, DAY, "12:00").opened.length, 0);
  x = start(); assert.equal(step(x.st, x.rec, bounce(), DAY, "12:00", { mode: "pause" }).opened.length, 0);
  x = start(); const none = step(x.st, x.rec, bounce(), DAY, "12:00", { pick: () => ({ skip: "nothing liquid" }) });
  assert.equal(none.opened.length, 0); assert.equal(x.rec.open.length, 1); assert.ok(none.candidates.reversion.some((r) => /no contract: nothing liquid/.test(r.why || "")));
  assert.equal(none.shadowOpened, 0);
  x = start(); x.rec.open = []; const gone = step(x.st, x.rec, bounce(), DAY, "12:00");
  assert.equal(gone.opened.length, 0); assert.ok(gone.candidates.reversion.some((r) => /already traded this signal/.test(r.why || "")));
});
ok("the entry EV gate at noon leaves the shares half alone and buys no more shares", () => {
  const x = fresh(); step(x.st, x.rec, bounce(), DAY, "10:00", { entryCheck: () => ({ ev: 5 }) });
  assert.equal(x.rec.open.length, 1); assert.equal(x.rec.open[0].optionLater, DAY);
  const out = step(x.st, x.rec, bounce(), DAY, "12:00", { entryCheck: () => ({ ev: -30, better: "shares" }) });
  assert.equal(out.opened.length, 0); assert.equal(x.rec.open.length, 1); assert.equal(x.st.engines.reversion.shadow.open.length, 0);
  assert.ok(out.candidates.reversion.some((r) => /shares half stays alone/.test(r.why || "")));
});
ok("a signal whose option falls through in the morning keeps the whole budget in shares, as before, and buys no option at noon", () => {
  const off = fresh(), on = fresh(), no = { pick: () => ({ skip: "nothing liquid" }) };
  step(off.st, off.rec, bounce(), DAY, "10:00", { ...no, optionWait: false }); step(on.st, on.rec, bounce(), DAY, "10:00", no);
  assert.equal(on.rec.open.length, 1); assert.equal(on.rec.open[0].optionLater, undefined); assert.equal(on.rec.open[0].contract.shares, off.rec.open[0].contract.shares);
  assert.equal(step(on.st, on.rec, bounce(), DAY, "12:00").opened.length, 0);
});
ok("an option-only signal waits whole: not opened, not shadowed, not marked seen, then opens at noon", () => {
  const specs = { ...LIVE, reversion: { ...LIVE.reversion, instrument: "options" } }, x = fresh();
  const am = step(x.st, x.rec, bounce(), DAY, "11:00", { specs });
  assert.equal(am.opened.length, 0); assert.equal(am.shadowOpened, 0); assert.deepEqual(x.st.engines.reversion.seen, {});
  assert.ok(am.candidates.reversion.some((r) => /options open from the 12:00 ET run/.test(r.why || "")));
  const noon = step(x.st, x.rec, bounce(), DAY, "12:00", { specs });
  assert.equal(noon.opened.length, 1); assert.ok(!isSharesTrade(noon.opened[0])); assert.equal(noon.opened[0].contract.size.twinShare, undefined, "a whole budget: no shares half");
});
ok("a signal a rule holds back opens no shadow option in the morning and is tracked from noon", () => {
  const views = bounce(), x = fresh();
  const opts = { ctx: { ...CTX, date: DAY, byId: views }, off: new Set(), brake: null };
  views.AAA.live = { news: { nvr: 4, ntn: -3 } };
  const am = step(x.st, x.rec, views, DAY, "10:00", opts);
  assert.equal(am.opened.length, 0); assert.equal(am.shadowOpened, 0); assert.deepEqual(x.st.engines.reversion.seen, {});
  const noon = step(x.st, x.rec, views, DAY, "12:00", opts);
  assert.equal(noon.opened.length, 0); assert.equal(noon.shadowOpened, 1);
});
ok("share trades and paper trials are bought in the morning as before", () => {
  const views = { BBB: V("BBB", channelLow()) }, x = fresh();
  const am = step(x.st, x.rec, views, DAY, "10:00");
  assert.equal(am.opened.length, 1); assert.equal(am.opened[0].setup, "channel-low"); assert.equal(am.opened[0].optionLater, undefined);
});
ok("the book run cap still counts the option half; an engine at its own limits still gets it", () => {
  const x = fresh(); step(x.st, x.rec, bounce(), DAY, "10:00");
  const full = { ...LIVE, reversion: { ...LIVE.reversion, slots: 1, perRun: 0 } };
  assert.equal(step(x.st, x.rec, bounce(), DAY, "12:00", { maxTotal: 0 }).opened.length, 0);
  assert.equal(step(x.st, x.rec, bounce(), DAY, "12:00", { specs: full }).opened.length, 1);
});
ok("a dip ladder counts the adds made on the shares half before noon", () => {
  const x = fresh(); step(x.st, x.rec, bounce(), DAY, "10:00"); const sh = x.rec.open[0];
  const low = { AAA: { ...bounce().AAA, spot: 87.5 } };
  step(x.st, x.rec, low, DAY, "11:00"); const adds = x.rec.open.filter((t) => t.stepOf);
  if (adds.length) {
    assert.equal(adds[0].stepOf, sh.tradeId);
    step(x.st, x.rec, bounce(), DAY, "12:00"); const op = x.rec.open.find((t) => !isSharesTrade(t));
    if (op) { step(x.st, x.rec, low, DAY, "13:30"); assert.equal(x.rec.open.filter((t) => t.stepOf).length, adds.length, "the same step is not bought again under the option's ID"); }
  } else assert.fail("the ladder adds at 11:00");
});
ok("the extreme-fear test splits the same way: its shares in the morning, its option at noon, in its own pool", () => {
  const views = bounce(), x = fresh(), ctx = { ...CTX, date: DAY, byId: views, fearGreed: { score: 22, asOf: DAY, source: "CNN", stale: false } };
  const only = (k) => new Set([...x.rec.open].filter((t) => t.setup === k).map((t) => (isSharesTrade(t) ? "shares" : "option")));
  step(x.st, x.rec, views, DAY, "10:00", { ctx }); assert.deepEqual([...only("fear-bounce")], ["shares"]);
  step(x.st, x.rec, views, DAY, "12:00", { ctx }); assert.deepEqual([...only("fear-bounce")].sort(), ["option", "shares"]);
  const pair = x.rec.open.filter((t) => t.setup === "fear-bounce"), op = pair.find((t) => !isSharesTrade(t)), sh = pair.find(isSharesTrade);
  assert.equal(pair.length, 2); assert.ok(pair.every((t) => t.test)); assert.equal(sh.twinOf, op.tradeId); assert.equal(op.contract.size.twinShare, undefined, "a labeled test keeps its whole budget on each leg");
});
ok("variant books link the noon half to their own shares half", () => {
  const { st, rec } = fresh(), views = bounce();
  step(st, rec, {}, END, "15:30");
  const v = [{ id: "REV-test", kind: "behavior", engine: "reversion", label: "t", what: "t", patch: {}, started: "2026-11-01" }];
  const base = (h) => { const nowIso = at(DAY, h), ms = Date.parse(nowIso), data = chainsOf(views);
    return { nowIso, today: DAY, views, ctx: { ...CTX, date: DAY, byId: views }, specs: LIVE, shares: true, sizing: RISK, quote: (t) => quoteContract(data[t.symbol], t.contract, { nowMs: ms }),
      pick: (view, side, spec, c) => pickContract(data[view.sym], side, contractFor(spec, c?.setup), { nowMs: ms }), optionWait: optionMorning(ms) }; };
  const seedFrom = { reversion: { seen: {}, cooldown: {} } };
  for (const h of ["10:00", "12:00"]) { const r = runVariants(st, base(h), { specs: LIVE, today: DAY, nowIso: at(DAY, h), seedFrom, list: v }); assert.deepEqual(r.errors, [], h); assert.equal(r.opened, 1, h); }
  const open = st.variants.books["REV-test"].record.open;
  assert.equal(open.length, 2); const op = open.find((t) => !isSharesTrade(t)), sh = open.find(isSharesTrade);
  assert.ok(op.tradeId.startsWith("REV-test~")); assert.equal(op.twin, sh.tradeId); assert.equal(sh.twinOf, op.tradeId);
});

// ---- 1. option exits ------------------------------------------------------------
const heldOption = (o = {}) => {
  const data = { spot: 90, chains: chainFor(90, chainMs) }, ct = pickContract(data, "call", contractFor(LIVE.reversion, "oversold-bounce"), { nowMs: chainMs });
  return { engine: "reversion", tag: "REV", tradeId: "REV:AAA-C-x", symbol: "AAA", side: "call", setup: "oversold-bounce", signalKey: "AAA|old", entryDate: at("2026-11-02", "12:00"), entrySpot: 90, contract: { ...ct, qty: 1 }, exits: { maxSessions: 10 }, sessions: 3, lastSession: END, ...o };
};
const quiet = { AAA: V("AAA", baseF({ c: 90, sma200: 80 })) };
ok("time limit: an option waits for noon on the session it is reached; a day late, or shares, close at once", () => {
  const run = (t, date, h, o) => { const x = fresh(); x.rec.open = [t]; step(x.st, x.rec, quiet, date, h, o); return x.rec.closed[0]?.status || null; };
  assert.equal(run(heldOption({ sessions: 9 }), DAY, "10:00", { optionWait: false }), "time", "the rule off: the first run closes it");
  const x = fresh(); x.rec.open = [heldOption({ sessions: 9 })];
  step(x.st, x.rec, quiet, DAY, "10:00"); assert.equal(x.rec.open.length, 1); assert.equal(x.rec.open[0].sessions, 10);
  step(x.st, x.rec, quiet, DAY, "11:00"); assert.equal(x.rec.open.length, 1);
  step(x.st, x.rec, quiet, DAY, "12:00"); assert.equal(x.rec.closed[0].status, "time");
  assert.equal(run(heldOption({ sessions: 10 }), DAY, "10:00"), "time", "missed all of the day before: closes at the first run");
  assert.equal(run(heldOption({ sessions: 9, contract: { structure: "shares", shares: 10, mid: 90, spotAtEntry: 90 } }), DAY, "10:00"), "time", "shares never wait");
});
ok("days to expiry: waits for noon on the exit day only, with or without a quote", () => {
  const t = heldOption({ exits: {} }), day = expiryExitDate(t.contract.expiry), after = nextTradingDate(day);
  const run = (date, h, o) => { const x = fresh(); x.rec.open = [structuredClone({ ...t, lastSession: previousTradingDate(date) })]; step(x.st, x.rec, quiet, date, h, { data: { AAA: { spot: 90, chains: chainFor(90, chainMs) } }, ...o }); return x.rec.closed[0]?.status || null; };
  assert.equal(run(day, "10:00", { optionWait: false }), "dte-exit"); assert.equal(run(day, "10:00"), null); assert.equal(run(day, "12:00"), "dte-exit"); assert.equal(run(after, "10:00"), "dte-exit");
  assert.equal(run(day, "10:00", { quote: () => null }), null); assert.equal(run(day, "12:00", { quote: () => null }), "dte-exit"); assert.equal(run(after, "10:00", { quote: () => null }), "dte-exit");
});
ok("every other option exit still fires in the morning, also while a time exit is waiting", () => {
  const q = (mid) => () => ({ mid, bid: mid, ask: mid, spot: 90 });
  const e = heldOption({ sessions: 9 }).contract.mid;
  const run = (t, o) => { const x = fresh(); x.rec.open = [t]; step(x.st, x.rec, quiet, DAY, "10:00", o); return x.rec.closed[0]?.status || null; };
  assert.equal(run(heldOption({ sessions: 9, exits: { maxSessions: 10, stop: -50 } }), { quote: q(e * 0.3) }), "stop");
  assert.equal(run(heldOption({ sessions: 9, exits: { maxSessions: 10, tp: 30 } }), { quote: q(e * 2) }), "take-profit");
  assert.equal(run(heldOption({ sessions: 9, stopLevel: 95 }), {}), "stock-stop");
  assert.equal(run(heldOption({ exitBy: END }), {}), "event-exit");
});
ok("a run that only manages trades (every-run off) waits the same way", () => {
  const x = fresh(); x.rec.open = [heldOption({ sessions: 9 })];
  step(x.st, x.rec, quiet, DAY, "10:00", { marksOnly: true }); assert.equal(x.rec.open.length, 1);
  step(x.st, x.rec, quiet, DAY, "12:00", { marksOnly: true }); assert.equal(x.rec.closed[0].status, "time");
});

// ---- 1. the Webull paper mirror -----------------------------------------------------
await okAsync("mirror: a marked engine option holds its expiry close until noon on the day; unmarked and late trades do not", async () => {
  const run = async ({ mark, hhmm, day = 0 }) => {
    const orders = new Map(), placed = [], OPEN = "2026-11-16T17:00:00.000Z";
    const client = { accountList: async () => [{ account_id: "P1" }],
      positions: async () => { const q = [...orders.values()].reduce((a, o) => a + (o.side === "BUY" ? 1 : -1) * Number(o.filled || 0), 0); return q ? [{ instrument_type: "OPTION", symbol: "AAA", quantity: q, legs: [{ ...placed[0].legs[0], quantity: q, side: undefined }] }] : []; },
      placeOrder: async (_a, [o]) => { orders.set(o.client_order_id, { ...o, status: "SUBMITTED" }); placed.push(o); return { client_order_id: o.client_order_id }; },
      cancelOrder: async (_a, id) => { orders.get(id).status = "CANCELLED"; return {}; },
      orderDetail: async (_a, id) => { const o = orders.get(id); return o ? { orders: [{ client_order_id: id, status: o.status, filled_quantity: String(o.filled || 0), filled_price: o.px }] } : null; } };
    const expiry = Math.floor(Date.parse("2026-12-18T12:00:00Z") / 1000);
    const e = { engine: "reversion", tag: "REV", tradeId: "REV:AAA-C-11/16/26-12:00", symbol: "AAA", side: "call", setup: "oversold-bounce", entryDate: OPEN, contract: { structure: "long", optionType: "call", strike: 90, expiry, mid: 5, qty: 1 }, ...(mark ? { middayExit: true } : {}) };
    const go = (ledger, nowMs, builtAtIso) => runWebullMirror({ client, accountId: "P1", acc: { builtAtIso, open: [e], closed: [] }, ledger, nowMs, clock: () => 0, sleep: async () => {}, quoteFn: async () => ({ bid: 5, ask: 5 }) });
    let { ledger } = await go(null, Date.parse(OPEN) + 120000, OPEN);
    assert.equal(placed.length, 1, "entry placed"); const o = orders.get(placed[0].client_order_id); Object.assign(o, { status: "FILLED", filled: 1, px: 5 });
    ({ ledger } = await go(ledger, Date.parse(OPEN) + 3600000, OPEN));
    assert.equal(ledger.trades[e.tradeId].state, "open");
    const date = day ? nextTradingDate(expiryExitDate(expiry)) : expiryExitDate(expiry);
    ({ ledger } = await go(ledger, Date.parse(at(date, hhmm)), at(date, hhmm)));
    return placed.slice(1).map((p) => p.side).join() || "held";
  };
  assert.equal(await run({ mark: false, hhmm: "10:05" }), "SELL"); assert.equal(await run({ mark: true, hhmm: "10:05" }), "held");
  assert.equal(await run({ mark: true, hhmm: "12:05" }), "SELL"); assert.equal(await run({ mark: true, hhmm: "10:05", day: 1 }), "SELL");
});

// ---- 2. close entries -------------------------------------------------------------------
const closeView = (o = {}) => V("BBB", channelLow({ date: DAY, ...o }));
const clean = V("BBB", baseF());
const post = (st, rec, views, closeViews, o = {}) => step(st, rec, views, DAY, "16:10", { sharesOnly: true, closeViews, ...o });
ok("the crafted channel low is a signal, and only on its own bar", () => {
  assert.equal(evalReversion(closeView(), { ...CTX, setups: LIVE.reversion.setups }).filter((c) => c.setup === "channel-low").length, 1);
  assert.equal(evalReversion(clean, { ...CTX, setups: LIVE.reversion.setups }).length, 0);
});
ok("16:10: bought in shares on today's close with that bar's stop and target, once", () => {
  const x = fresh(), out = post(x.st, x.rec, { BBB: clean }, { BBB: closeView({ atr: 3 }) });
  assert.equal(out.opened.length, 1); const t = out.opened[0];
  assert.equal(t.setup, "channel-low"); assert.ok(isSharesTrade(t)); assert.equal(t.closeEntry, true); assert.equal(t.trial, true); assert.equal(t.signalKey, `BBB|channel-low|${DAY}`);
  assert.equal(t.stopLevel, 94, "2 ATR under today's close, on today's ATR"); assert.equal(t.targetLevel, 106); assert.equal(positionUsd(t.contract) <= BOOK.sharesUsd, true);
  // The next morning reads the same finished bar: the same signal, not bought again.
  const am = step(x.st, x.rec, { BBB: closeView() }, NEXT, "10:00"); assert.equal(am.opened.length, 0); assert.equal(x.rec.open.length, 1);
});
ok("a signal the 16:10 run could not take is still open to the next morning", () => {
  const x = fresh(); post(x.st, x.rec, { BBB: clean }, { BBB: closeView() }, { mode: "pause" }); assert.equal(x.rec.open.length, 0);
  const am = step(x.st, x.rec, { BBB: closeView() }, NEXT, "10:00"); assert.equal(am.opened.length, 1); assert.equal(am.opened[0].closeEntry, undefined);
});
ok("16:10 never buys yesterday's channel low; the rule off or no bar for today reads as before", () => {
  const stale = V("BBB", channelLow());
  let x = fresh(); assert.equal(post(x.st, x.rec, { BBB: stale }, { BBB: V("BBB", baseF({ date: DAY })) }).opened.length, 0);
  x = fresh(); assert.equal(post(x.st, x.rec, { BBB: stale }, null).opened.length, 1);
  x = fresh(); assert.equal(post(x.st, x.rec, { BBB: stale }, {}).opened.length, 1);
});
ok("no other setup trades on today's bar at 16:10", () => {
  const x = fresh(), out = post(x.st, x.rec, { AAA: V("AAA", baseF({ c: 90 })) }, { AAA: V("AAA", washout({ date: DAY })) });
  assert.equal(out.opened.length, 0); assert.ok(!out.candidates.reversion.some((r) => r.setup === "oversold-bounce" || r.setup === "rsi2-dip"));
});
ok("a crash day shows its stand-aside from today's bar", () => {
  const x = fresh(), out = post(x.st, x.rec, { BBB: clean }, { BBB: closeView({ worst5: -0.09 }) });
  assert.equal(out.opened.length, 0); assert.ok(out.candidates.reversion.some((r) => r.setup === "channel-low" && /crash rule/.test(r.why || "")));
});

// ---- 2. the close views, and both rules through the live hook ------------------------------
const weekdays = (end, k) => { const out = [], d = new Date(end + "T12:00:00Z"); while (out.length < k) { if (d.getUTCDay() % 6) out.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); } return out; };
const barsTo = (end) => weekdays(end, 420).map((t, i) => { const c = 60 * Math.exp(i * 0.001) * (1 + 0.01 * Math.sin(i * 0.9)); return { t, o: c * 0.998, h: c * 1.008, l: c * 0.99, c, v: 1e6 }; });
ok("close views: today's bar only when it is there, and the report rule reads as the next morning would", () => {
  const bars = barsTo(DAY), p = precompute(bars.slice(0, -1)), f = featAt(p); assert.equal(f.date, END);
  const mk = ({ next = null, events = [], bars: b = bars, viewNext = null } = {}) => buildCloseViews({ today: DAY, views: { BBB: { sym: "BBB", spot: 90, f, earn: { last: null, next: viewNext } } }, chains: { BBB: { earningsHx: { next } } }, barsOf: () => b, earningsStore: { tickers: { BBB: { events } } } }).BBB;
  const cv = mk(); assert.equal(cv.f.date, DAY); assert.ok(Math.abs(cv.f.c - bars.at(-1).c) < 1e-9);
  assert.equal(mk({ bars: bars.slice(0, -1) }), undefined, "no bar for today: no close view");
  const aside = (e) => !!(e.reacting || (e.next && e.next.sessionsUntil <= 2) || (e.last && e.last.sessionsSince != null && e.last.sessionsSince <= 1));
  assert.equal(aside(mk().earn), false);
  const rep = (date, session) => ({ date, session, epsActual: 1, epsEstimate: 0.9 });
  assert.equal(aside(mk({ events: [rep(DAY, "AM")] }).earn), true, "reported this morning"); assert.equal(aside(mk({ events: [rep(DAY, "PM")] }).earn), true, "reports tonight, in the store");
  assert.equal(aside(mk({ next: { date: DAY, session: "PM" } }).earn), true, "reports tonight, known only as the next date"); assert.equal(aside(mk({ events: [rep(END, "PM")] }).earn), true, "today was the reaction day");
  assert.equal(aside(mk({ next: { date: "2026-11-19", session: "AM" } }).earn), true, "two sessions after the next morning"); assert.equal(aside(mk({ next: { date: "2026-11-20", session: "AM" } }).earn), false);
  assert.equal(aside(mk({ viewNext: { date: "2026-11-18", session: "TBD", source: "webull-backup" } }).earn), true, "a backup date counts");
});
ok("live hook: 10:00 opens no option, marks open ones for the mirror, and 16:10 opens the close entry; each switch off restores the old run", () => {
  // A stock whose last bar is a channel low: a straight rise, a sharp two-day
  // drop, then a close back up off the low.
  const low = (end) => { const b = barsTo(end).map((x, i) => { const c = 60 * Math.exp(i * 0.001) * (1 + 0.004 * Math.sin(i * 0.9)); return { ...x, o: c, h: c * 1.006, l: c * 0.994, c }; }), k = b.length, L = b[k - 3].c;
    b[k - 2] = { ...b[k - 2], o: L, h: L, l: L * 0.955, c: L * 0.96 }; b[k - 1] = { ...b[k - 1], o: L * 0.957, h: L * 0.968, l: L * 0.95, c: L * 0.966 }; return b; };
  const bars = low(DAY), spot = bars.at(-1).c;
  const input = (hhmm, env = {}) => { const ms = Date.parse(at(DAY, hhmm)), today = hhmm === "16:10" ? bars : [...bars.slice(0, -1), { ...bars.at(-1), c: spot }];
    return { builtAtIso: at(DAY, hhmm), chains: { BBB: { spot, chains: chainFor(spot, ms) } }, tickers: ["BBB"], barsOf: (s) => (s === "BBB" ? today : []), env, afterClose: hhmm === "16:10", macroState: "neutral", regime: { cell: "up-calm" } }; };
  const run = (hhmm, env, open = []) => { const loaded = { record: { ...emptyRecord(), open }, state: emptyState() }; const r = runEngines({ loaded, ...input(hhmm, env) }); assert.ok(!r.skipped, r.skipped); return loaded.record; };
  const cl = (rec) => rec.open.filter((t) => t.setup === "channel-low");
  const CE = { ENGINES_CLOSE_ENTRY: "1" }, got = cl(run("16:10", CE)); assert.equal(got.length, 1, "bought at the close"); assert.equal(got[0].closeEntry, true); assert.equal(got[0].signalKey, `BBB|channel-low|${DAY}`);
  assert.equal(cl(run("16:10", {})).length, 0, "off by default: waits for the next morning"); assert.equal(cl(run("15:30", CE)).length, 0, "never before the close");
  assert.equal(cl(run("16:10", { ...CE, ENGINES_EXTENDED: "exits" })).length, 0, "a run that only manages opens nothing");
  const held = () => heldOption({ symbol: "BBB", tradeId: "REV:BBB-C-x", sessions: 1, exits: {}, contract: { ...pickContract({ spot, chains: chainFor(spot, chainMs) }, "call", contractFor(LIVE.reversion, "oversold-bounce"), { nowMs: chainMs }), qty: 1 } });
  const on = run("10:00", {}, [held()]).open.find((t) => t.tradeId === "REV:BBB-C-x"); assert.equal(on?.middayExit, true);
  const off = run("10:00", { ENGINES_OPTION_MIDDAY: "0" }, [{ ...held(), middayExit: true }]).open.find((t) => t.tradeId === "REV:BBB-C-x"); assert.ok(off); assert.equal(off.middayExit, undefined);
});

ok("each switch gets one dated line in the change log when it goes on or off, and no rules step", () => {
  const spot = 100, loaded = { record: emptyRecord(), state: emptyState() };
  const go = (hhmm, env = {}) => { const r = runEngines({ loaded, builtAtIso: at(DAY, hhmm), chains: { BBB: { spot, chains: chainFor(spot, Date.parse(at(DAY, hhmm))) } }, tickers: ["BBB"], barsOf: () => [], env, macroState: "neutral", regime: { cell: "up-calm" } }); assert.ok(!r.skipped, r.skipped);
    return loaded.state.changesLog.filter((c) => c.kind === "timing" && c.iso === at(DAY, hhmm)); };
  const first = go("10:00"); assert.ok(!first.some((c) => /16:10 ET/.test(c.text)), "off from the start: nothing to say"); assert.equal(first.filter((c) => /from the 12:00 ET run/.test(c.text)).length, SIGNAL_IDS.length); assert.ok(first.every((c) => c.engine && !c.v));
  assert.equal(go("11:00").length, 0, "said once");
  const off = go("12:00", { ENGINES_OPTION_MIDDAY: "0" }); assert.equal(off.length, SIGNAL_IDS.length); assert.ok(off.every((c) => /at every run again/.test(c.text)));
  assert.equal(go("13:30").length, SIGNAL_IDS.length, "back on");
  const ce = go("14:30", { ENGINES_CLOSE_ENTRY: "1" }); assert.equal(ce.length, 1); assert.equal(ce[0].engine, "reversion"); assert.match(ce[0].text, /16:10 ET/);
  const ceOff = go("15:30"); assert.equal(ceOff.length, 1); assert.match(ceOff[0].text, /morning after again/);
  const never = { record: emptyRecord(), state: emptyState() };
  runEngines({ loaded: never, builtAtIso: at(DAY, "10:00"), chains: { BBB: { spot, chains: {} } }, tickers: ["BBB"], barsOf: () => [], env: { ENGINES_OPTION_MIDDAY: "0", ENGINES_RUNIN_REREAD: "0", ENGINES_HELD_HALF: "0", ENGINES_SKIPPED_MOVES: "0" } });
  assert.equal(never.state.changesLog.filter((c) => c.kind === "timing").length, 0, "switched off from the start: nothing to say");
});

console.log(`engines midday smoke ${process.exitCode ? "FAILED" : "passed"} (${n} checks)`);
