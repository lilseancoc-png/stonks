#!/usr/bin/env node
// Core rebalance (2026-12-22, ENGINES_CORE_RESIZE; lib/engines/core.mjs
// coreSizeCheck, docs/engines.md "Core rebalance").
// Run: node scripts/core-rebalance-smoke.mjs (scripts/engines-smoke.mjs runs
// it too). Made-up prices, no network, no AI.
import assert from "node:assert/strict";
import { ENGINES, CORE_RESIZE, CLOSE_LABEL, engineSwitches, engineSpecs } from "../lib/engines/config.mjs";
import { emptyRecord, emptyState, stepBook } from "../lib/engines/book.mjs";
import { quoteContract, openSharesOf } from "../lib/engines/contracts.mjs";
import { navPlan, navSpecs, recordTarget, NAV } from "../lib/engines/nav-sizing.mjs";
import { corePeakUsd, stepCoreBench, buildEnginesView } from "../lib/engines/index.mjs";
import { tradeUsd } from "../lib/engines/record.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

let n = 0;
const ok = (name, fn) => { try { fn(); n++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };

// Month-end closes ending at `last`, oldest first, and one name's view.
const moSeries = (last, closes) => {
  const [y, m] = last.split("-").map(Number);
  return closes.map((c, k) => { const ym = new Date(Date.UTC(y, m - 1 - (closes.length - 1 - k), 1)).toISOString().slice(0, 7); return { m: ym, d: `${ym}-28`, c }; });
};
const ramp = (a, b, k = 14) => Array.from({ length: k }, (_, i) => a + ((b - a) * i) / (k - 1));
const view = (sym, closes, last, { etf = true, spot = null } = {}) => {
  const mo = moSeries(last, closes), px = spot ?? mo.at(-1).c;
  return { sym, isEtf: etf, spot: px, f: { c: px, atr: px * 0.02 }, mo };
};
const trendViews = (last, spot) => ({ SPY: view("SPY", ramp(400, 500), last, { spot }), QQQ: view("QQQ", ramp(300, 330), last), TLT: view("TLT", ramp(100, 100), last) });
const momViews = (last, spots = {}, order = null) => {
  const v = { SPY: view("SPY", ramp(400, 480), last), TLT: view("TLT", ramp(100, 100), last) };
  for (let i = 0; i < 25; i++) { const s = `S${String(i).padStart(2, "0")}`; const r = order?.[s] ?? (25 - i) * 4; v[s] = view(s, ramp(50, 50 + r), last, { etf: false, spot: spots[s] ?? 100 }); }
  return v;
};

const sw = engineSwitches({});
// The whole engine at the month-end check, before the weekly parts of
// 2027-01-11 (scripts/core-weekly-smoke.mjs tests the check by part).
sw.fixes = { ...sw.fixes, coreWeekly: false };
const base = engineSpecs(sw.fixes, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);
const plan = navPlan({ nav: 10000000, scale: 1, factors: null, source: "webull", asOf: "2027-01-04T15:00:00Z" });
// The volatility targets are left out here, so each lot is a round number.
const flat = (sp) => Object.fromEntries(Object.entries(sp).map(([k, s]) => [k, s.core ? { ...s, volTarget: null } : s]));
const sized = flat(navSpecs(base, plan));
const run = (state, record, views, nowIso, over = {}) => stepBook(state, record, {
  nowIso, today: nowIso.slice(0, 10), views, ctx: { date: nowIso.slice(0, 10), byId: views, macro: { cash12: 4 }, regime: { cell: "up-calm" }, macroState: "neutral" },
  quote: (t) => (views[t.symbol] ? quoteContract({ spot: views[t.symbol].spot, chains: {} }, t.contract, { nowMs: Date.parse(nowIso) }) : null),
  pick: () => ({ skip: "no options here" }), flagshipOpen: [], coverage: null, shares: true, engines: ["trend"], specs: sized, navPlan: plan,
  sizing: { mode: "risk", budget: 10000, conviction: true, nav: plan.nav }, ...over,
});
const held = (record, id, sym) => record.open.filter((t) => t.engine === id && (!sym || t.symbol === sym)).reduce((a, t) => a + openSharesOf(t), 0);
// The live book as it stood in December: bought on the fixed lots.
const oldTrend = () => { const state = emptyState(), record = emptyRecord(); run(state, record, trendViews("2026-11", 500), "2026-12-01T16:00:00.000Z", { specs: flat(base), navPlan: null }); return { state, record }; };
const JAN4 = "2027-01-04T16:00:00.000Z";

ok("the switch, the rules step and the setting", () => {
  assert.equal(sw.fixes.coreResize, true); assert.equal(engineSwitches({ ENGINES_CORE_RESIZE: "0" }).fixes.coreResize, false);
  const d = ownerSettingDef("ENGINES_CORE_RESIZE");
  assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build" && d.group === "Strategy engines"); assert.match(d.help, /Changes no Top Pick/);
  assert.deepEqual([base.trend.resize.add, base.trend.resize.trim, base.momentum.resize.trim, base.rotation.resize.trim], [0.2, null, 0.2, 0.2]);
  const off = engineSpecs({ ...sw.fixes, coreResize: false }, sw.trials, sw.inst, sw.maxQty, sw.putMaxQty, sw.caps, sw.leads);
  for (const id of ["trend", "momentum", "rotation"]) {
    assert.match(base[id].rules.note, /^New rules \(core rebalance\)/, id); assert.equal(base[id].rules.date, "2026-12-22"); assert.match(base[id].rules.key, /\|corebal:coreResize\|coreweekly:$/);
    assert.equal(off[id].resize, null); assert.notEqual(off[id].rules.key, base[id].rules.key, "switching it is logged as a rule change");
    // The account sizing's own step stays under it, at its own date.
    assert.equal(sized[id].rules.date, "2026-12-22"); assert.match(sized[id].rules.before.note, /per-engine sizing/);
  }
  for (const id of ["technicals", "reversion", "downside"]) assert.ok(!/corebal/.test(ENGINES[id].rules.key || ""), id);
  assert.equal(CLOSE_LABEL.resize, "sold back to the month's size");
});

ok("Trend: the old $50,000 lot is topped up to 10% of the account on January 4, once", () => {
  const { state, record } = oldTrend();
  assert.equal(held(record, "trend"), 100);
  // Later in December with account sizing on: nothing yet (the first read it acts on is December's).
  let out = run(state, record, trendViews("2026-11", 510), "2026-12-23T16:00:00.000Z");
  assert.equal(out.opened.length + out.closed.length, 0); assert.equal(state.engines.trend.core.sized, undefined);
  out = run(state, record, trendViews("2026-12", 500), JAN4);
  assert.deepEqual(out.opened.map((t) => [t.symbol, t.contract.shares, t.topUpOf]), [["SPY", 1900, record.open[0].tradeId]]);
  assert.match(out.opened[0].tradeId, /^TRD:SPY-S-01\/04\/27-11:00-T$/); assert.match(out.opened[0].reasons[0], /\$50,000 held against \$1,000,000/);
  assert.equal(held(record, "trend"), 2000); assert.equal(out.closed.length, 0);
  assert.deepEqual([state.engines.trend.core.sized.SPY.act, state.engines.trend.core.sized.SPY.shares], ["add", 1900]);
  // The same month again, 30% lower: no second top-up.
  for (const [iso, px] of [["2027-01-04T20:30:00.000Z", 500], ["2027-01-20T16:00:00.000Z", 350]]) { out = run(state, record, trendViews("2026-12", px), iso); assert.equal(out.opened.length + out.closed.length, 0, iso); }
  // Up 40% at February's check: the Trend follower never trims.
  out = run(state, record, trendViews("2027-01", 700), "2027-02-01T16:00:00.000Z");
  assert.equal(out.opened.length + out.closed.length + out.trimmed.length, 0); assert.equal(state.engines.trend.core.sized.SPY.act, "keep");
  // The page: one position of one slot, two lots.
  const v = buildEnginesView({ record, state, ctx: {}, builtAtIso: "2027-02-01T16:00:00.000Z", specs: sized, today: "2027-02-01" });
  const e = v.engines.find((x) => x.id === "trend");
  assert.deepEqual(e.holdings.held, ["SPY"]); assert.equal(e.open.length, 2); assert.equal(e.resize.add, 0.2); assert.equal(e.open.find((t) => t.topUpOf).topUpOf.slice(0, 8), "TRD:SPY-");
  const c = v.compare.find((x) => x.id === "trend"); assert.equal(c.open, 1); assert.equal(c.slotUse.used, 1);
  // QQQ leads: both SPY lots go as "rotate" and QQQ opens at the full size.
  const vq = { ...trendViews("2027-02", 500), QQQ: view("QQQ", ramp(300, 600), "2027-02", { spot: 500 }) };
  out = run(state, record, vq, "2027-03-01T16:00:00.000Z");
  assert.deepEqual(out.closed.map((t) => t.status), ["rotate", "rotate"]); assert.deepEqual(out.opened.map((t) => [t.symbol, t.contract.shares, t.topUpOf || null]), [["QQQ", 2000, null]]);
});

ok("only with an account value, with the switch on, and outside the 20% band", () => {
  for (const [why, over] of [["no account value", { specs: flat(base), navPlan: null }], ["switched off", { specs: flat(navSpecs(engineSpecs({ ...sw.fixes, coreResize: false }), plan)) }]]) {
    const { state, record } = oldTrend(), out = run(state, record, trendViews("2026-12", 500), JAN4, over);
    assert.equal(out.opened.length, 0, why); assert.equal(held(record, "trend"), 100, why);
  }
  // 15% under the size: left alone, and still left alone when it falls further that month.
  const { state, record } = oldTrend(); record.open[0].contract.shares = 1700;
  let out = run(state, record, trendViews("2026-12", 500), JAN4);
  assert.equal(out.opened.length, 0); assert.equal(state.engines.trend.core.sized.SPY.act, "keep");
  out = run(state, record, trendViews("2026-12", 300), "2027-01-15T16:00:00.000Z"); assert.equal(out.opened.length, 0);
});

ok("paused, stopped or over an account cap: nothing is bought, and it is tried again the same month", () => {
  const { state, record } = oldTrend(), v = trendViews("2026-12", 500);
  assert.equal(run(state, record, v, JAN4, { mode: "pause" }).opened.length, 0);
  assert.equal(run(state, record, v, JAN4, { off: new Set(["trend"]) }).opened.length, 0);
  assert.equal(run(state, record, v, JAN4, { controls: { stop: true } }).opened.length, 0);
  const tight = { ...plan, caps: { ...plan.caps, stockUsd: 500000 } };
  const out = run(state, record, v, JAN4, { navPlan: tight });
  assert.equal(out.opened.length, 0); assert.ok(out.candidates.trend.some((r) => /account cap: engine stock/.test(r.why || "")));
  assert.equal(state.engines.trend.shadow.open.length, 0, "never a shadow trade");
  assert.equal(run(state, record, v, "2027-01-05T16:00:00.000Z").opened[0].contract.shares, 1900);
});

ok("Momentum: a full basket tops up what it keeps and still opens the new name", () => {
  const state = emptyState(), record = emptyRecord(), M = { engines: ["momentum"] };
  run(state, record, momViews("2026-11"), "2026-12-01T16:00:00.000Z", { ...M, specs: flat(base), navPlan: null });
  assert.equal(record.open.length, 10); assert.equal(held(record, "momentum", "S00"), 30);
  // January: S20 comes in for S09. Nine kept names go from $3,000 to $100,000.
  const out = run(state, record, momViews("2026-12", {}, { S20: 200 }), JAN4, M);
  assert.deepEqual(out.closed.map((t) => [t.symbol, t.status]), [["S09", "rotate"]]);
  assert.equal(out.opened.filter((t) => !t.topUpOf).map((t) => t.symbol).join(), "S20"); assert.equal(out.opened.filter((t) => t.topUpOf).length, 9);
  for (const s of state.engines.momentum.core.hold) assert.equal(held(record, "momentum", s), 1000, s);
  assert.equal(state.engines.momentum.core.sized.S20.act, "new");
  assert.equal(run(state, record, momViews("2026-12", {}, { S20: 200 }), "2027-01-04T20:30:00.000Z", M).opened.length, 0);
  // Next month one place turns over: top-up lots hold no slot, so the new name gets in.
  const feb = run(state, record, momViews("2027-01", {}, { S20: 200, S21: 220 }), "2027-02-01T16:00:00.000Z", M);
  assert.deepEqual(feb.opened.map((t) => [t.symbol, t.contract.shares]), [["S21", 1000]]);
});

ok("Momentum trims: the newest lot goes first, part of the next is sold, and the dollars add up", () => {
  const state = emptyState(), record = emptyRecord(), M = { engines: ["momentum"] };
  run(state, record, momViews("2026-11"), "2026-12-01T16:00:00.000Z", { ...M, specs: flat(base), navPlan: null });
  run(state, record, momViews("2026-12"), JAN4, M);
  // S00 doubles, S01 is up 15%: S00 is cut to $100,000 (500 shares), S01 is left alone.
  let out = run(state, record, momViews("2027-01", { S00: 200, S01: 115 }), "2027-02-01T16:00:00.000Z", M);
  assert.equal(out.opened.length + out.closed.length, 0); assert.deepEqual(out.trimmed.map((t) => t.symbol), ["S00"]);
  const t = out.trimmed[0];
  assert.ok(t.topUpOf, "the January lot, bought last"); assert.deepEqual([t.scale.why, t.scale.qty, t.scale.of, t.scale.n], ["resize", 500, 970, 1]);
  assert.equal(held(record, "momentum", "S00"), 500); assert.equal(held(record, "momentum", "S01"), 1000);
  const before = tradeUsd(t);
  // March: S00 at $320. 312.5 shares make the size, so 187 more go.
  out = run(state, record, momViews("2027-02", { S00: 320, S01: 115 }), "2027-03-01T16:00:00.000Z", M);
  assert.equal(held(record, "momentum", "S00"), 313); assert.deepEqual([t.scale.qty, t.scale.last, t.scale.n, t.scale.parts.length], [687, 187, 2, 2]);
  // The lot's dollars: 500 sold up $100, 187 sold up $220, 283 held up $220 (0.1% cost a round trip).
  const want = 500 * 100 + 187 * 220 + 283 * 220;
  assert.ok(Math.abs(tradeUsd(t) - want) < 250, `${tradeUsd(t)} vs ${want}`); assert.ok(tradeUsd(t) > before);
  // A later mark keeps the sold parts at their own prices.
  run(state, record, momViews("2027-02", { S00: 100, S01: 115 }), "2027-03-10T16:00:00.000Z", M);
  assert.ok(Math.abs(tradeUsd(t) - (500 * 100 + 187 * 220)) < 250, String(tradeUsd(t)));
  // A bigger cut takes the newest lot whole and part of the first.
  out = run(state, record, momViews("2027-03", { S00: 5000, S01: 115 }), "2027-04-01T16:00:00.000Z", M);
  assert.deepEqual(out.closed.map((x) => [x.symbol, x.status, !!x.topUpOf]), [["S00", "resize", true]]); assert.deepEqual(out.trimmed.map((x) => [x.scale.qty, x.scale.of]), [[10, 30]]);
  assert.equal(held(record, "momentum", "S00"), 20);
  assert.equal(corePeakUsd([{ entryDate: "2027-01-04T16:00:00Z", contract: { structure: "shares", shares: 100, mid: 10 }, scale: { why: "resize", parts: [{ at: "2027-02-01T16:00:00Z", qty: 60 }] } }, { entryDate: "2027-02-01T16:00:00Z", contract: { structure: "shares", shares: 60, mid: 10 } }]), 1000, "money sold down is not counted as still held");
});

ok("a stock split on the day of the monthly check is not read as a holding that shrank", () => {
  const fresh = () => { const state = emptyState(), record = emptyRecord(), M = { engines: ["momentum"] }; run(state, record, momViews("2026-11"), "2026-12-01T16:00:00.000Z", { ...M, specs: flat(base), navPlan: null }); run(state, record, momViews("2026-12"), JAN4, M); return { state, record, M }; };
  const day = (sym, k) => ({ splitBars: (s) => [{ t: "2027-01-04", c: s === sym ? 100 / k : 100 }, { t: "2027-01-29", c: s === sym ? 100 / k : 100 }] });
  // 4-for-1 with the history already adjusted: 1,000 shares become 4,000 at $25.
  let { state, record, M } = fresh();
  let out = run(state, record, momViews("2027-01", { S00: 25 }), "2027-02-01T16:00:00.000Z", { ...M, ...day("S00", 4) });
  assert.equal(out.opened.length + out.closed.length + out.trimmed.length, 0); assert.equal(held(record, "momentum", "S00"), 4000); assert.equal(state.engines.momentum.core.sized.S00.act, "keep");
  // The same gap not confirmed yet: the holding is not marked, so it is not judged either.
  ({ state, record, M } = fresh());
  out = run(state, record, momViews("2027-01", { S00: 27 }), "2027-02-01T16:00:00.000Z", { ...M, splitBars: () => [{ t: "2027-01-04", c: 100 }, { t: "2027-01-29", c: 100 }] });
  assert.equal(out.opened.length, 0); assert.equal(state.engines.momentum.core.sized.S00, undefined);
  // A split after a part sale: what was sold is counted in the new shares too.
  ({ state, record, M } = fresh());
  run(state, record, momViews("2027-01", { S00: 200 }), "2027-02-01T16:00:00.000Z", M); assert.equal(held(record, "momentum", "S00"), 500);
  const t = record.open.find((x) => x.symbol === "S00" && x.scale), usd = tradeUsd(t);
  run(state, record, momViews("2027-01", { S00: 50 }), "2027-02-03T16:00:00.000Z", { ...M, splitBars: (s) => [{ t: "2027-02-01", c: s === "S00" ? 50 : 100 }, { t: "2027-02-02", c: s === "S00" ? 50 : 100 }] });
  assert.equal(held(record, "momentum", "S00"), 2000); assert.deepEqual([t.scale.qty, t.scale.of, t.scale.parts[0].qty, t.scale.px], [2000, 3880, 2000, 50]); assert.ok(Math.abs(tradeUsd(t) - usd) < 2);
});

ok("switching it does not re-read the month's target, and a redone read keeps the verdicts", () => {
  const { state, record } = oldTrend(), es = state.engines.trend;
  es.core.rulesKey = null; // as stored before the rule existed
  const was = es.core; run(state, record, trendViews("2026-11", 510), "2026-12-23T16:00:00.000Z"); assert.equal(es.core, was);
  run(state, record, trendViews("2026-12", 500), JAN4); es.core.rulesKey = "other"; // some other rule switched
  run(state, record, trendViews("2026-12", 300), "2027-01-15T16:00:00.000Z");
  assert.equal(es.core.sized.SPY.act, "add"); assert.equal(held(record, "trend"), 2000);
});

// The month's last close can reach the feeds late (2027-01-02 repair).
const lastDay = (views, day, syms = Object.keys(views)) => { for (const s of syms) views[s].mo.at(-1).d = day; return views; };
const janLog = (state, id) => state.engines[id].coreLog.filter((x) => x.month === "2026-12");

ok("a month read before its last close came is read again once it has, and never goes back to older closes", () => {
  const { state, record } = oldTrend();
  // January 4, 10:00: the newest close is still December 30's and SPY leads. By 11:00 December 31's is in and QQQ leads.
  const old = () => lastDay(trendViews("2026-12", 500), "2026-12-30");
  const full = () => lastDay({ ...trendViews("2026-12", 500), QQQ: view("QQQ", ramp(300, 600), "2026-12", { spot: 500 }) }, "2026-12-31");
  run(state, record, old(), "2027-01-04T15:00:00.000Z");
  assert.deepEqual([state.engines.trend.core.asOf, state.engines.trend.core.hold], ["2026-12-30", ["SPY"]]);
  let out = run(state, record, full(), JAN4);
  assert.deepEqual([state.engines.trend.core.asOf, state.engines.trend.core.hold], ["2026-12-31", ["QQQ"]]);
  assert.ok(out.closed.length && out.closed.every((t) => t.symbol === "SPY" && t.status === "rotate")); assert.deepEqual(out.opened.map((t) => t.symbol), ["QQQ"]);
  assert.equal(janLog(state, "trend").length, 1, "the month's log line is rewritten, not repeated"); assert.deepEqual(janLog(state, "trend")[0].out, ["SPY"]);
  for (const [v, iso] of [[full(), "2027-01-04T17:00:00.000Z"], [old(), "2027-01-04T18:30:00.000Z"]]) { out = run(state, record, v, iso); assert.equal(out.opened.length + out.closed.length, 0, iso); assert.deepEqual(state.engines.trend.core.hold, ["QQQ"], iso); }
});

ok("a kept lot is stamped with the day its target was read, which Webull waits for before it tries a missed buy again", () => {
  const { state, record } = oldTrend(), lot = () => record.open.find((t) => t.symbol === "SPY");
  assert.equal(lot().targetOn, undefined, "bought at this run, stamped from the next one");
  run(state, record, trendViews("2026-11", 510), "2026-12-23T16:00:00.000Z"); assert.equal(lot().targetOn, "2026-12-23");
  // January 4: SPY's history does not come, so nothing is read and December's stamp stays.
  const { SPY, ...none } = trendViews("2026-12", 500); assert.ok(SPY);
  run(state, record, none, "2027-01-04T15:00:00.000Z"); assert.equal(state.engines.trend.core.month, "2026-11"); assert.equal(lot().targetOn, "2026-12-23");
  // A run that prices the lot but cannot read the target (no T-bill rate) does not stamp it either.
  run(state, record, trendViews("2026-12", 500), "2027-01-04T15:30:00.000Z", { ctx: { date: "2027-01-04", byId: {}, macro: {}, regime: { cell: "up-calm" }, macroState: "neutral" } });
  assert.equal(state.engines.trend.core.month, "2026-11"); assert.equal(lot().targetOn, "2026-12-23");
  run(state, record, trendViews("2026-12", 500), JAN4); assert.equal(state.engines.trend.core.month, "2026-12"); assert.equal(lot().targetOn, "2027-01-04");
  // Dropped by the new month's target: closed at that run, with no stamp for the day.
  const b = oldTrend(); run(b.state, b.record, trendViews("2026-11", 510), "2026-12-23T16:00:00.000Z");
  const out = run(b.state, b.record, { ...trendViews("2026-12", 500), QQQ: view("QQQ", ramp(300, 600), "2026-12", { spot: 500 }) }, JAN4);
  assert.deepEqual(out.closed.map((t) => [t.symbol, t.status, t.targetOn]), [["SPY", "rotate", "2026-12-23"]]);
});

ok("a fund whose last close is older than SPY's is named, and read again when it comes", () => {
  const { state, record } = oldTrend();
  const v = lastDay(trendViews("2026-12", 500), "2026-12-31"); lastDay(v, "2026-12-30", ["QQQ"]);
  run(state, record, v, "2027-01-04T15:00:00.000Z");
  assert.deepEqual(state.engines.trend.core.reads.late, ["QQQ"]); assert.deepEqual(state.engines.trend.core.hold, ["SPY"]);
  // A run that sees only December 30 for both funds is older, not fuller.
  run(state, record, lastDay(trendViews("2026-12", 500), "2026-12-30"), "2027-01-04T15:30:00.000Z"); assert.equal(state.engines.trend.core.asOf, "2026-12-31");
  run(state, record, lastDay({ ...trendViews("2026-12", 500), QQQ: view("QQQ", ramp(300, 600), "2026-12", { spot: 500 }) }, "2026-12-31"), JAN4);
  assert.equal(state.engines.trend.core.reads.late, undefined); assert.deepEqual(state.engines.trend.core.hold, ["QQQ"]);
  // Everything on time: nothing is named, so nothing is read again.
  run(state, record, lastDay(trendViews("2027-01", 500), "2027-01-29"), "2027-02-01T16:00:00.000Z");
  assert.ok(!("late" in state.engines.trend.core.reads) && !("missing" in state.engines.trend.core.reads));
});

ok("Momentum waits for QQQ when a run has no history for it, instead of buying ten stocks for the month", () => {
  const state = emptyState(), record = emptyRecord(), M = { engines: ["momentum"] };
  const q = (last, a, b) => ({ ...momViews(last, {}, { S20: last === "2026-11" ? 20 : 200 }), QQQ: view("QQQ", ramp(a, b), last), ...Object.fromEntries(sized.momentum.sectorFunds.map((f, i) => [f, view(f, ramp(50, 60 + i), last, { spot: 100 })])) });
  run(state, record, q("2026-11", 300, 400), "2026-12-01T16:00:00.000Z", M);
  const before = [...state.engines.momentum.core.hold]; assert.equal(before.length, 10); assert.ok(state.engines.momentum.core.reads.qqqAbove);
  // January 4: QQQ's history did not come. Nothing is bought or sold, and December's basket stays.
  const { QQQ, ...none } = q("2026-12", 400, 300); assert.ok(QQQ);
  let out = run(state, record, none, "2027-01-04T15:00:00.000Z", M);
  assert.equal(out.opened.length + out.closed.length, 0); assert.deepEqual(state.engines.momentum.core.hold, before); assert.equal(state.engines.momentum.core.month, "2026-11");
  // An hour later it is there, and QQQ is under its average: the three sector funds, not the stocks.
  out = run(state, record, q("2026-12", 400, 300), JAN4, M);
  assert.equal(state.engines.momentum.core.month, "2026-12"); assert.deepEqual(state.engines.momentum.core.hold.map((s) => state.engines.momentum.core.setups[s]), ["sectors", "sectors", "sectors"]);
  assert.equal(out.closed.length, 10); assert.equal(out.opened.length, 3);
  // The switch off needs no QQQ: the basket is read without it.
  const s2 = emptyState(), r2 = emptyRecord(), off = { ...sized, momentum: { ...sized.momentum, sectorSwitch: false } };
  run(s2, r2, q("2026-11", 300, 400), "2026-12-01T16:00:00.000Z", { ...M, specs: off }); run(s2, r2, none, JAN4, { ...M, specs: off });
  assert.equal(s2.engines.momentum.core.month, "2026-12"); assert.ok(s2.engines.momentum.core.hold.includes("S20"));
});

ok("Treasuries with no history are named, and bought when a later run has them", () => {
  const state = emptyState(), record = emptyRecord(), M = { engines: ["trend", "momentum"] };
  const down = () => ({ ...momViews("2026-12"), SPY: view("SPY", ramp(600, 480), "2026-12"), QQQ: view("QQQ", ramp(400, 300), "2026-12"), TLT: view("TLT", ramp(90, 110), "2026-12") });
  const { TLT, ...none } = down(); assert.ok(TLT);
  run(state, record, none, "2027-01-04T15:00:00.000Z", M);
  for (const id of M.engines) { assert.deepEqual(state.engines[id].core.hold, [], id); assert.deepEqual(state.engines[id].core.reads.missing, ["TLT"], id); }
  assert.equal(record.open.length, 0);
  run(state, record, down(), JAN4, M);
  for (const id of M.engines) { assert.deepEqual(state.engines[id].core.hold, ["TLT"], id); assert.equal(state.engines[id].core.reads.missing, undefined, id); assert.equal(janLog(state, id).length, 1, id); }
  assert.ok(record.open.some((t) => t.engine === "momentum" && t.symbol === "TLT"));
});

ok("the comparison with SPY keeps the small-lot weeks and the big-lot weeks apart", () => {
  const sh = (k, mid) => ({ structure: "shares", shares: k, mid }), es = { bench: { date: "2026-11-17", spy: 500 } };
  const t1 = { engine: "trend", symbol: "SPY", tradeId: "a", entryDate: "2026-11-17T16:00:00Z", contract: sh(100, 500), optionPnlPct: 0 };
  stepCoreBench(es, [], [t1], { today: "2026-12-23", spyNow: 550 }); assert.deepEqual(es.bench.steps, [{ date: "2026-11-17", spy: 500, capital: 50000, usd: 0 }]);
  t1.optionPnlPct = 10;
  const t2 = { ...t1, tradeId: "b", entryDate: "2027-01-04T16:00:00Z", contract: sh(1000, 550), optionPnlPct: 0 };
  stepCoreBench(es, [], [t1, t2], { today: "2027-01-04", spyNow: 550 });
  assert.deepEqual(es.bench.steps[1], { date: "2027-01-04", spy: 550, capital: 600000, usd: 5000 });
  stepCoreBench(es, [], [t1, t2], { today: "2027-01-05", spyNow: 551 }); assert.equal(es.bench.steps.length, 2);
  // SPY 550 to 605 (+10%): the holding made what SPY made, so the two lines match.
  t1.optionPnlPct = 21; t2.optionPnlPct = 10;
  const state = { ...emptyState(), engines: { trend: { ...es, core: null, coreLog: [] } } };
  const b = buildEnginesView({ record: { open: [t1, t2], closed: [] }, state, ctx: {}, builtAtIso: "2027-02-01T16:00:00.000Z", specs: sized, spyNow: 605, today: "2027-02-01" }).engines.find((e) => e.id === "trend").holdings.bench;
  assert.equal(b.usd, 65500); assert.equal(b.spyUsd, 65000); assert.equal(b.spyPct, 21); assert.ok(Math.abs(b.pct - 21) < 0.3, String(b.pct));
});

ok("the record factor reads an engine's latest trades, not its oldest", () => {
  // Newest first, like the record: 120 winners closed last, 60 losers before them.
  const row = (pnl) => ({ engine: "reversion", status: "time", outcome: pnl > 0 ? "win" : "loss", optionPnlPct: pnl, stopLevel: 95, contract: { structure: "shares", shares: 100, mid: 100, size: { mode: "risk" } } });
  const closed = [...Array.from({ length: NAV.factor.kept }, (_, i) => row(4 + (i % 3))), ...Array.from({ length: 60 }, () => row(-5))];
  const r = recordTarget(closed, "reversion"); assert.equal(r.n, NAV.factor.kept); assert.ok(r.avgR > 0 && r.target > 1);
  assert.equal(r.avgR, recordTarget(closed.slice(0, NAV.factor.kept), "reversion").avgR, "the losers are past the window");
});

assert.equal(CORE_RESIZE.from, "2026-12");
console.log(`core rebalance smoke: ${n} checks passed${process.exitCode ? " (with failures)" : ""}`);
