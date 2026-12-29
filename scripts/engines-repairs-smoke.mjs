#!/usr/bin/env node
// Engine repairs from the 2026-12-28 audit (live 2027-01-02):
//   ENGINES_HELD_HALF  shares left over after their call closed count as
//                      holding the stock (ridesAlong in contracts.mjs)
//   part sales         account caps read what is still held, not the first lot
//   net the book       a trade of the same engine never halves a new one
//   fundCore           the year-ago quarter is found by its date
//   ENGINES_SKIPPED_MOVES  the entry EV gate's forecast counts how the stocks
//                      of skipped trades moved, one skipped trade per stock
// No network, no store, no AI: made-up bars, chains and reports only.
// Run: node scripts/engines-repairs-smoke.mjs (engines-smoke runs it too).
import assert from "node:assert/strict";
import { optionMorning } from "../lib/us-equity-calendar.mjs";
import { SIGNAL_IDS, contractFor, engineSwitches, engineSpecs, isSharesTrade } from "../lib/engines/config.mjs";
import { stepBook, emptyRecord, emptyState } from "../lib/engines/book.mjs";
import { pickContract, quoteContract, positionUsd, heldUsd, leftOf, ridesAlong, heldHalfOn } from "../lib/engines/contracts.mjs";
import { runEngines, reviewView } from "../lib/engines/index.mjs";
import { stampOpposites } from "../lib/engines/opposite.mjs";
import { rankView } from "../lib/engines/rank.mjs";
import { fundCore } from "../lib/engines/earn.mjs";
import { navPlan, navSpecs, navLimitWhy, tradeRiskUsd } from "../lib/engines/nav-sizing.mjs";
import { accountLimits, activeControls } from "../lib/owner-controls.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { bsPrice } from "../lib/greeks.mjs";
import { engineForecast } from "../lib/trade-pop.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (err) { process.exitCode = 1; console.log(`FAIL ${name}`); console.log(err?.stack || err); } };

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
const LATER = "2026-11-30", again = (o = {}) => washout({ date: "2026-11-27", ...o }), later = () => ({ AAA: V("AAA", again()) }), CONV = { ...RISK, conviction: true }, whyOf = (r, id = "reversion") => (r.candidates[id] || []).map((c) => c.why || "").join(" | ");
const shc = (shares, mid, o = {}) => ({ structure: "shares", optionType: "call", shares, mid, ...o });
// The washout bounce opens a call and shares. `soldCall` takes the call off the
// book the way a sale does and leaves the shares.
const pair = () => { const x = fresh(); step(x.st, x.rec, bounce(), DAY, "12:00"); x.sh = x.rec.open.find(isSharesTrade); x.op = x.rec.open.find((t) => !isSharesTrade(t)); assert.ok(x.sh && x.op && x.sh.twinOf === x.op.tradeId); return x; };
const soldCall = () => { const x = pair(); x.rec.open = [x.sh]; x.rec.closed = [{ ...x.op, status: "take-profit", outcome: "win", exitDate: at(DAY, "15:30") }]; return x; };

ok("helpers: a twin rides only while its option is open; a part sale leaves the rest", () => {
  const op = { tradeId: "A-C" }, tw = { tradeId: "A-S", twinOf: "A-C" }, solo = { tradeId: "B-S" };
  assert.equal(ridesAlong(tw, [op, tw]), true); assert.equal(ridesAlong(tw, [tw]), false); assert.equal(ridesAlong(tw, []), false); assert.equal(ridesAlong(tw, null), false);
  assert.equal(ridesAlong(tw, [tw], false), true, "switched off: a twin always rides"); assert.equal(ridesAlong(solo, [op, solo]), false); assert.equal(ridesAlong(null, []), false);
  const sh = { contract: shc(100, 50) }, opt = { contract: { structure: "long", mid: 2, entryFill: 2.1, qty: 10 } };
  assert.equal(leftOf(sh), 1); assert.equal(heldUsd(sh), 5000); assert.equal(heldUsd(sh), positionUsd(sh.contract));
  assert.equal(leftOf({ ...sh, scale: { qty: 25 } }), 0.75); assert.equal(heldUsd({ ...sh, scale: { qty: 25 } }), 3750);
  assert.equal(heldUsd({ ...opt, scale: { qty: 5 } }), 1050); assert.equal(heldUsd({ ...opt, scale: { qty: 50 } }), 0); assert.equal(heldUsd({}), 0); assert.equal(heldUsd(null), 0);
  for (const v of ["0", "off", " OFF ", "false", "no"]) assert.equal(heldHalfOn({ ENGINES_HELD_HALF: v }), false, v);
  for (const e of [{}, undefined, { ENGINES_HELD_HALF: "" }, { ENGINES_HELD_HALF: "1" }]) assert.equal(heldHalfOn(e), true);
  const d = ownerSettingDef("ENGINES_HELD_HALF"); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.group === "Strategy engines"); assert.match(d.help, /Changes no Top Pick/);
});
ok("left-over shares stop the same engine buying the stock again; off, it bought it a second time", () => {
  const a = soldCall(), on = step(a.st, a.rec, later(), LATER, "12:00");
  assert.equal(on.opened.length, 0); assert.match(whyOf(on), /already holds this name/); assert.equal(on.shadowOpened, 0, "a held name is never a shadow trade");
  assert.deepEqual(a.rec.open.map((t) => t.tradeId), [a.sh.tradeId], "the shares themselves are left alone");
  const b = soldCall(), off = step(b.st, b.rec, later(), LATER, "12:00", { heldHalf: false });
  assert.equal(off.opened.length, 2); assert.equal(b.rec.open.filter(isSharesTrade).length, 2, "the fault: two share lots of one stock");
  // While the call is open both answers are the same: held.
  for (const heldHalf of [true, false]) { const c = pair(), r = step(c.st, c.rec, later(), LATER, "12:00", { heldHalf }); assert.equal(r.opened.length, 0); assert.match(whyOf(r), /already holds this name/); }
  // Once the shares are sold too, the stock is open again.
  const d = soldCall(); d.rec.open = []; assert.equal(step(d.st, d.rec, later(), LATER, "12:00").opened.length, 2);
});
ok("left-over shares take no slot, and another stock still opens", () => {
  const x = soldCall(), views = { ...later(), BBB: V("BBB", again()) }, specs = { ...LIVE, reversion: { ...LIVE.reversion, slots: 1 } };
  const r = step(x.st, x.rec, views, LATER, "12:00", { specs });
  assert.deepEqual([...new Set(r.opened.map((t) => t.symbol))], ["BBB"]);
});
ok("a stock held as left-over shares counts as held for sizing and as a trade in its group", () => {
  const NOCAP = engineSpecs({ ...sw.fixes, themeCap: false }, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);
  const partsOf = (rec, heldHalf, symbol = "AAA") => { const v = { [symbol]: V(symbol, washout(), { group: "Semis" }), AAA: V("AAA", symbol === "AAA" ? washout() : baseF(), { group: "Semis" }) }; const st = emptyState(); const r = step(st, rec, v, LATER, "12:00", { heldHalf, sizing: CONV, specs: NOCAP }); const t = r.opened.find((q) => q.symbol === symbol); return JSON.stringify(t?.contract?.size || null); };
  const left = () => { const x = soldCall(); return { open: [{ ...x.sh, engine: "technicals", setup: "breakout" }], closed: [] }; };
  assert.match(partsOf(left(), true), /already open in another trade/); assert.doesNotMatch(partsOf(left(), false), /already open in another trade/);
  const many = () => { const one = left().open[0]; return { open: ["C", "D", "E", "F", "G", "H"].map((k) => ({ ...one, tradeId: `TEC:${k}-S`, symbol: "AAA", engine: "technicals", twinOf: `gone-${k}` })), closed: [] }; };
  assert.match(partsOf(many(), true, "BBB"), /trades already open in its sector group/); assert.doesNotMatch(partsOf(many(), false, "BBB"), /trades already open in its sector group/);
});
ok("the opposite-side tag and the Fundamentals rank read left-over shares as a holding", () => {
  const nowIso = at(LATER, "12:00"), put = () => ({ tradeId: "FLO:AAA-P", engine: "flow", symbol: "AAA", side: "put", entryDate: nowIso, contract: { structure: "long", optionType: "put", mid: 2, qty: 1 } });
  const x = soldCall(); x.rec.open.push(put()); assert.equal(stampOpposites(x.rec, { nowIso }), 1); assert.equal(x.rec.open[1].opposes[0].tradeId, x.sh.tradeId);
  const y = pair(); y.rec.open.push(put()); stampOpposites(y.rec, { nowIso }); assert.deepEqual(y.rec.open[2].opposes.map((o) => o.tradeId), [y.op.tradeId], "while the call is open only the call is named");
  const es = { rank: { rows: { AAA: { rank: 1, score: 90, zone: "top" } }, n: 1 } }, tw = { tradeId: "S", twinOf: "C", symbol: "AAA", side: "call", contract: shc(5, 10) }, opt = { tradeId: "C", symbol: "AAA", side: "call", contract: { structure: "long" } };
  const held = (list) => rankView(es, list)?.top?.[0]?.held;
  assert.equal(held([opt, tw]), "call"); assert.equal(held([tw]), "shares"); assert.equal(held([]), null);
});
ok("net the book: the other side in another engine halves a new trade, this engine's own trade does not", () => {
  const go = (engine, over = {}) => { const x = fresh(); const d = chainsOf(bounce()); const ct = pickContract(d.AAA, "put", contractFor(LIVE.flow, "gamma"), { nowMs: Date.parse(at(DAY, "12:00")) });
    assert.ok(ct && !ct.skip, ct?.skip); x.rec.open.push({ tradeId: `${engine}-P`, engine, symbol: "AAA", side: "put", setup: "made-up", trial: true, entryDate: at(DAY, "12:00"), entrySpot: 90, contract: { ...ct, ...(ct.contract || {}) }, ...over });
    const r = step(x.st, x.rec, bounce(), DAY, "12:30"); assert.ok(r.opened.length, whyOf(r)); return r.opened.map((t) => t.contract.size); };
  assert.ok(go("flow").every((s) => s.netMult === 0.5 && /the other side is held by/.test(s.why)));
  assert.ok(go("reversion").every((s) => s.netMult === undefined && !/the other side is held by/.test(s.why)));
});
ok("a part sale frees its dollars in the account limits, the theme cap and the page's group table", () => {
  const lot = (o = {}) => ({ tradeId: "TEC:CCC-S", engine: "technicals", symbol: "CCC", side: "call", setup: "breakout", entryDate: at(DAY, "10:00"), entrySpot: 100, contract: shc(1000, 100), ...o });
  const views = { ...bounce(), CCC: V("CCC", baseF(), { group: "Semis" }) }; views.AAA = V("AAA", washout(), { group: "Semis" });
  const go = (t, o) => { const x = fresh(); x.rec.open.push(t); return step(x.st, x.rec, views, DAY, "12:00", o); };
  const sold = { scale: { at: at(DAY, "11:00"), qty: 900 } };
  const lim = (limits) => ({ controls: { ...activeControls(null, Date.parse(at(DAY, "12:00"))), limits: { ...accountLimits({}), ...limits } } });
  // $100,000 of stock bought, $10,000 still held: a $112,500 lot fits under $130,000 only then.
  const stock = (r) => r.opened.filter(isSharesTrade).length;
  assert.equal(stock(go(lot(), lim({ sharesUsd: 130000 }))), 0); assert.equal(stock(go(lot(sold), lim({ sharesUsd: 130000 }))), 1);
  // The same for one stock across engines, and for option premium.
  assert.equal(go(lot({ symbol: "AAA" }), lim({ nameUsd: 130000 })).opened.length, 1, "the call still fits, the shares do not"); assert.equal(go(lot({ symbol: "AAA", ...sold }), lim({ nameUsd: 130000 })).opened.length, 2);
  const d = chainsOf(views), ct = pickContract(d.CCC, "call", contractFor(LIVE.reversion, "oversold-bounce"), { nowMs: Date.parse(at(DAY, "12:00")) }), opt = (o = {}) => lot({ tradeId: "FLO:CCC-C", engine: "flow", contract: { ...(ct.contract || ct), qty: 1000 }, ...o });
  const prem = positionUsd(opt().contract); assert.ok(prem > 5000);
  const calls = (r) => r.opened.filter((t) => !isSharesTrade(t)).length;
  assert.equal(calls(go(opt(), lim({ openUsd: prem + 1000 }))), 0); assert.equal(calls(go(opt({ scale: { at: at(DAY, "11:00"), qty: 900 } }), lim({ openUsd: prem + 1000 }))), 1);
  // Theme cap on the account: the group's open cost.
  const plan = navPlan({ nav: 10000000, scale: 1, factors: null, source: "webull", asOf: at(DAY, "09:00") }), tight = { ...plan, caps: { ...plan.caps, themeUsd: 50000 } };
  assert.match(whyOf(go(lot(), { navPlan: tight })), /theme cap: Semis already holds \$100,000/); assert.doesNotMatch(whyOf(go(lot(sold), { navPlan: tight })), /theme cap/);
  const group = (t) => reviewView({ record: { open: [t], closed: [] }, views }).theme.groups[0];
  assert.equal(group(lot()).usd, 100000); assert.equal(group(lot(sold)).usd, 10000);
});
ok("a part sale frees its dollars and its risk in the per-engine account caps", () => {
  const plan = navPlan({ nav: 10000000, scale: 1, factors: null, source: "webull", asOf: at(DAY, "09:00") }), specs = navSpecs(LIVE, plan), C = plan.caps;
  const lot = (o = {}) => ({ engine: "technicals", symbol: "CCC", side: "call", contract: shc(1000, 100, { size: { risk: 5000 } }), ...o }), half = { scale: { qty: 500 } };
  const leg = (usd, risk) => ({ contract: shc(usd / 100, 100), risk });
  const why = (caps, open, o) => navLimitWhy({ ...plan, caps: { ...C, ...caps } }, open, specs, { symbol: "CCC", legs: [leg(10000, 100)], ...o });
  assert.match(why({ nameUsd: 70000 }, [lot()]), /CCC across the engines/); assert.equal(why({ nameUsd: 70000 }, [lot(half)]), null);
  assert.match(why({ stockUsd: 70000 }, [lot()]), /engine stock/); assert.equal(why({ stockUsd: 70000 }, [lot(half)]), null);
  const r = tradeRiskUsd(lot()); assert.ok(r > 0);
  assert.match(why({ openRiskUsd: r * 0.8 }, [lot()]), /open risk/); assert.equal(why({ openRiskUsd: r * 0.8 }, [lot(half)]), null);
  const opt = (o = {}) => ({ engine: "flow", symbol: "DDD", side: "call", contract: { structure: "long", mid: 5, qty: 100 }, ...o }), oleg = { legs: [{ contract: { structure: "long", mid: 1, qty: 10 }, risk: 1 }] };
  assert.match(why({ premiumUsd: 40000 }, [opt()], oleg), /option premium/); assert.equal(why({ premiumUsd: 40000 }, [opt({ scale: { qty: 50 } })], oleg), null);
});
ok("fundamentals: a missing report never makes a quarter from another season the year-ago quarter", () => {
  const row = (date, epsActual, surprisePct = 5) => ({ date, epsActual, surprisePct });
  const q = [row("2026-10-28", 2.2), row("2026-07-29", 1.5), row("2026-04-28", 1.2), row("2026-01-28", 3), row("2025-10-29", 2), row("2025-07-30", 1.4), row("2025-04-29", 1.1), row("2025-01-29", 2.5)];
  const core = (list) => fundCore({ last: list[0], hist: list.slice(1) }), pct = (a, b) => ((a - b) / Math.abs(b)) * 100;
  const full = core(q), key = Object.keys(full).find((k) => Math.abs(full[k] - pct(2.2, 2)) < 1e-9);
  assert.ok(key, JSON.stringify(full));
  // April missing: four places back is July 2025 ($1.40, +57%); by date it is still October 2025 (+10%).
  assert.ok(Math.abs(core(q.filter((r) => r.date !== "2026-04-28"))[key] - 10) < 1e-9);
  // October 2025 itself missing: no year-ago quarter, so no growth number.
  assert.equal(core(q.filter((r) => r.date !== "2025-10-29"))[key], null);
  // A report a few weeks early or late is still the same quarter.
  assert.ok(Math.abs(core([row("2026-11-20", 2.2), ...q.slice(1)])[key] - 10) < 1e-9);
  assert.equal(core([row("bad", 2.2), ...q.slice(1)])[key], null);
});
// Options only, so a refused call is not swapped to shares: it becomes a
// shadow trade.
const REFUSE = { entryCheck: () => ({ ev: -20, better: "option" }) }, OPT = { ...LIVE, reversion: { ...LIVE.reversion, instrument: "options" } };
ok("an idea the expected-gain check refuses again is not tracked twice on one stock", () => {
  const x = fresh(), go = (views, date, o = {}) => step(x.st, x.rec, views, date, "12:00", { specs: OPT, ...REFUSE, ...o }), sh = () => x.st.engines.reversion.shadow;
  const one = go(bounce(), DAY); assert.equal(one.shadowOpened, 1, whyOf(one)); assert.equal(sh().open[0].shadowWhy, "entry EV gate");
  const f = washout({ date: DAY, z20: -2.6 }), two = go({ AAA: V("AAA", f) }, NEXT);
  assert.equal(two.shadowOpened, 0, "the fault: a second copy of the same stock"); assert.equal(sh().open.length, 1); assert.match(whyOf(two), /entry EV gate.*already tracked as a shadow trade/);
  // The refused signal is spent, as it was before: a later run the same day buys nothing.
  assert.equal(go({ AAA: V("AAA", f) }, NEXT, { entryCheck: () => ({ ev: 9 }) }).opened.length, 0);
  // Another stock still gets its own.
  assert.equal(go({ AAA: V("AAA", f), BBB: V("BBB", washout({ date: DAY })) }, NEXT).shadowOpened, 1);
});
ok("a skipped trade keeps its stock's move when it closes, and the forecast counts it", () => {
  const x = fresh(); step(x.st, x.rec, bounce(), DAY, "12:00", { specs: OPT, ...REFUSE });
  const t = x.st.engines.reversion.shadow.open[0]; assert.equal(t.entrySpot, 90);
  const r = step(x.st, x.rec, { AAA: V("AAA", baseF({ c: 108, date: "2027-01-15" }), { spot: 108 }) }, "2027-01-19", "12:00", { specs: OPT, data: { AAA: { spot: 108, chains: {} } } });
  assert.equal(r.shadowClosed, 1); const c = x.st.engines.reversion.shadow.closed[0]; assert.equal(c.entrySpot, 90); assert.equal(c.exitSpot, 108);
  const trade = { engine: "reversion", setup: c.setup, side: "call", entryDate: at("2027-01-20", "12:00") }, read = (l) => engineForecast(trade, { closedLists: [[], l] });
  assert.equal(read([c]).n, 1); assert.ok(Math.abs(read([c]).raw - 20) < 0.01);
  const { entrySpot, exitSpot, ...old } = c; assert.equal(read([old]).n, 0, "a row from before has no prices: it stays out");
  assert.equal(read([{ ...c, gateHold: true }]).n, 0, "a standing engine's gate shadow never reaches a decision");
  assert.equal(engineForecast({ ...trade, side: "put" }, { closedLists: [[{ ...c, side: "put" }]] }).raw, -20, "a put loses when the stock rises");
});
ok("live hook: the switch reaches the book and is said once in the change log", () => {
  const go = (env, hhmm, loaded) => { const r = runEngines({ loaded, builtAtIso: at(DAY, hhmm), chains: { BBB: { spot: 100, chains: chainFor(100, Date.parse(at(DAY, hhmm))) } }, tickers: ["BBB"], barsOf: () => [], env, macroState: "neutral", regime: { cell: "up-calm" } }); assert.ok(!r.skipped, r.skipped); return loaded.state.changesLog.filter((c) => c.kind === "timing" && c.iso === at(DAY, hhmm) && /left over after their option closed/.test(c.text)); };
  const x = { record: emptyRecord(), state: emptyState() };
  assert.equal(go({}, "10:00", x).length, SIGNAL_IDS.length); assert.equal(go({}, "11:00", x).length, 0); const off = go({ ENGINES_HELD_HALF: "0" }, "12:00", x); assert.equal(off.length, SIGNAL_IDS.length); assert.ok(off.every((c) => /no longer count/.test(c.text)));
  // The same washout on the live run: a long rise, then five down days. The
  // engine's left-over shares hold the stock; off, it is bought again.
  const days = (end, k) => { const o = [], d = new Date(end + "T12:00:00Z"); while (o.length < k) { if (d.getUTCDay() % 6) o.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); } return o; };
  const bars = days(END, 420).map((t, i) => { const c = 60 * Math.exp(Math.min(i, 414) * 0.0015) * (i > 414 ? 1 - 0.018 * (i - 414) : 1) * (1 + 0.003 * Math.sin(i * 0.9)); return { t, o: c * 1.002, h: c * 1.006, l: c * 0.994, c, v: 1e6 }; });
  const spot = bars.at(-1).c, live = (env) => { const loaded = { record: { ...emptyRecord(), open: [{ tradeId: "REV:BBB-S", twinOf: "REV:BBB-C", engine: "reversion", setup: "oversold-bounce", symbol: "BBB", side: "call", entryDate: at(END, "15:30"), entryMs: Date.parse(at(END, "15:30")), entrySpot: spot, sessions: 1, exits: {}, contract: shc(100, spot) }] }, state: emptyState() };
    const r = runEngines({ loaded, builtAtIso: at(DAY, "13:30"), chains: { BBB: { spot, chains: chainFor(spot, Date.parse(at(DAY, "13:30"))) } }, tickers: ["BBB"], barsOf: (x) => (x === "BBB" ? bars : []), env, macroState: "neutral", regime: { cell: "up-calm" } }); assert.ok(!r.skipped, r.skipped);
    return loaded.record.open.filter((t) => t.engine === "reversion" && t.setup === "oversold-bounce" && t.tradeId !== "REV:BBB-S").length; };
  assert.equal(live({}), 0, "held as left-over shares"); assert.ok(live({ ENGINES_HELD_HALF: "0" }) >= 1, "off: bought again");
  // Skipped trades with their stock moves: the forecast on a new trade's own
  // stamp counts them; switched off, or saved before the repair, it does not.
  const seenBy = (env, prices = true) => { const row = (k) => ({ engine: "reversion", setup: "oversold-bounce", symbol: `S${k}`, side: "call", entryDate: at("2026-10-05", "12:00"), exitDate: at("2026-10-20", "12:00"), status: "time-limit", outcome: "loss", optionPnlPct: -30, shadowWhy: "entry EV gate", ...(prices ? { entrySpot: 100, exitSpot: 95 } : {}), contract: { strike: 100, expiry: 1, mid: 2, optionType: "call" } });
    const loaded = { record: emptyRecord(), state: emptyState() }; go(env, "10:00", loaded); loaded.state.engines.reversion.shadow = { open: [], closed: [1, 2, 3, 4].map(row) };
    const r = runEngines({ loaded, builtAtIso: at(DAY, "13:30"), chains: { BBB: { spot, chains: chainFor(spot, Date.parse(at(DAY, "13:30"))) } }, tickers: ["BBB"], barsOf: (x) => (x === "BBB" ? bars : []), env, macroState: "neutral", regime: { cell: "up-calm" } }); assert.ok(!r.skipped, r.skipped);
    const t = loaded.record.open.find((y) => y.engine === "reversion" && y.setup === "oversold-bounce"); assert.ok(t?.pop?.eg?.fc, JSON.stringify(t?.pop)); assert.equal(loaded.state.engines.reversion.shadow.closed.filter((c) => c.entrySpot === 100).length, prices ? 4 : 0, "the stored rows are never changed"); return t.pop.eg.fc; };
  const on = seenBy({}), offNow = seenBy({ ENGINES_SKIPPED_MOVES: "0" }), old = seenBy({}, false);
  assert.equal(on.n, offNow.n + 4); assert.ok(on.move < offNow.move); assert.deepEqual(old, offNow);
});

console.log(`engine repairs smoke ${process.exitCode ? "FAILED" : "passed"} (${n} checks)`);
