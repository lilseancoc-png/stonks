#!/usr/bin/env node
// The automatic Stop (2027-01-13, lib/auto-stop.mjs, docs/owner-controls.md
// "The automatic Stop"). No network, no store, no AI: made-up trades, a fake
// Webull and an in-memory stand-in for R2.
//
// Covers the three counts and their limits, one New York day at a time; the
// value a day is measured from; Resume and Undo; the saved Stop; the run of
// lib/webull-mirror.mjs (pressed before new trades are taken in, sales keep
// going, a 2% loss read twice, five refusals in one run); and the whole
// request, api/auth/[action].js "webull-mirror" to "owner-controls".
//
// Run: node scripts/auto-stop-smoke.mjs
import assert from "node:assert/strict";
import { AUTO_STOP, AUTO_STOP_BY, autoStopOn, lastResumeMs, newTradesToday, refusedToday, dayBase, autoStopDay, autoStopText } from "../lib/auto-stop.mjs";
import { applyAutoStop, applyOwnerControlsRequest, readOwnerControlsDoc, activeControls, controlsView, controlsSummary, mirrorOpenGate, stoppedBy, OWNER_CONTROLS_KEY } from "../lib/owner-controls.mjs";
import { ENGINES } from "../lib/engines/config.mjs";
import { runWebullMirror, mirrorTriggerToken, LEDGER_KEY } from "../lib/webull-mirror.mjs";
import { OWNER_SETTINGS_KEY, ownerSettingDef } from "../lib/owner-settings.mjs";

let passed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };
const T0 = Date.parse("2027-01-13T16:10:00Z"), iso = (ms) => new Date(ms).toISOString();   // Wed 11:10 ET
const MIN = 60000, DAY = 86400000;
const isCore = (id) => !!ENGINES[id]?.core;
const signal = Object.values(ENGINES).find((e) => !e.core), core = Object.values(ENGINES).find((e) => e.core);
assert.ok(signal && core, "a signal engine and a core engine");
const trade = (n, o = {}) => ({ symbol: `S${n}`, side: "call", engine: signal.id, tradeId: `t${n}`, entryDate: iso(T0 - 10 * MIN), ...o });
const many = (n, o) => Array.from({ length: n }, (_, i) => trade(i, o));
const acct = (nav, ms = T0, o = {}) => ({ nav, engineNav: nav, navLessOwner: false, asOf: iso(ms), ...o });

await ok("the switch: on by default, the saved setting turns it off, a Vercel value wins", () => {
  assert.deepEqual({ ...AUTO_STOP }, { newTrades: 30, refused: 5, downPct: 2 });
  assert.equal(autoStopOn({}, {}), true); assert.equal(autoStopOn({ OWNER_AUTO_HALT: false }, {}), false);
  assert.equal(autoStopOn({ OWNER_AUTO_HALT: false }, { OWNER_AUTO_HALT: "1" }), true); assert.equal(autoStopOn({}, { OWNER_AUTO_HALT: "0" }), false);
  assert.equal(autoStopOn({}, { OWNER_AUTO_HALT: " " }), true, "a blank value is no value");
  const def = ownerSettingDef("OWNER_AUTO_HALT");
  assert.equal(def.tab, "Account limits"); assert.equal(def.default, true); assert.equal(def.scope, "site"); assert.equal(def.impact, "high");
});

await ok("new trades: engines and Top Picks, open and closed, one New York day; the monthly rebalance is left out", () => {
  const count = (records, o = {}) => newTradesToday(records, { nowMs: T0, isCore, ...o });
  assert.equal(count([{ open: many(29) }]), 29);
  assert.equal(count([{ open: many(10) }, { open: many(10).map((t) => ({ ...t, tradeId: `x${t.tradeId}` })), closed: [trade(99)] }]), 21, "both records, a trade closed the same day included");
  assert.equal(count([{ open: many(40, { engine: core.id }) }]), 0, "core engines: only the monthly rebalance");
  assert.equal(count([{ open: many(5, { entryDate: iso(T0 - DAY) }) }]), 0, "yesterday's");
  // 11 PM ET the evening before is the 13th in UTC and the 12th in New York.
  assert.equal(count([{ open: many(5, { entryDate: "2027-01-13T04:00:00Z" }) }]), 0, "the day is New York's");
  assert.equal(count([{ open: [trade(1), trade(1)] }]), 1, "a trade listed twice counts once");
  assert.equal(count([{ open: [{ symbol: "AAA", side: "call", entryDate: iso(T0 - MIN) }, { symbol: "AAA", side: "put", entryDate: iso(T0 - MIN) }] }]), 2, "Top Picks trades have no engine and still count");
  assert.equal(count([{ open: many(8) }], { sinceMs: T0 - 5 * MIN }), 0, "after a Resume only newer ones count");
  assert.equal(count([null, undefined, {}, { open: "x" }]), 0, "a missing record");
});

const refusal = (o = {}) => ({ status: "REJECTED", sentIso: iso(T0 - 5 * MIN), ...o });
await ok("refused orders: different orders, not tries", () => {
  const led = (...trades) => ({ trades: Object.fromEntries(trades.map((t, i) => [i, t])) });
  const count = (l, o = {}) => refusedToday(l, { nowMs: T0, ...o });
  assert.equal(count(led({ exitAttempts: Array.from({ length: 21 }, () => refusal()) })), 1, "Dec 16: one sale refused 21 times is one");
  assert.equal(count(led({ entryAttempts: [refusal()], exitAttempts: [refusal({ status: "FAILED" })] })), 2, "a trade's buy and its sale are two");
  assert.equal(count(led({ entryAttempts: [refusal({ status: "CANCELLED" }), refusal({ status: "FILLED" }), refusal({ marketClosed: true }), refusal({ notSent: true }), refusal({ sentIso: iso(T0 - DAY) })] })), 0, "cancelled, filled, market shut, never sent, yesterday");
  assert.equal(count(led({ stopAttempts: [refusal({ tif: "GTC" })] })), 0, "a refused good-till-cancelled stop is re-sent as a day order");
  assert.equal(count(led({ stopAttempts: [refusal({ tif: "GTC" }), refusal({ tif: "DAY" })] })), 1, "refused in both forms");
  assert.equal(count(led({ exitAttempts: [refusal({ sentIso: iso(T0 - 50 * MIN) }), refusal()] }), { sinceMs: T0 - 20 * MIN }), 0, "already refused before the Resume: nothing new");
  assert.equal(count(null), 0);
});

await ok("the day's starting value: the last reading of the trading day before, never across an outage", () => {
  const v = (nav, at, lessOwner = false) => ({ nav, asOf: at, lessOwner });
  const now = v(980, iso(T0));
  const base = (saved, before, o = {}) => dayBase(saved, before, o.now === undefined ? now : o.now, { nowMs: T0, ...o });
  assert.equal(base(null, v(1000, "2027-01-12T21:00:00Z")).nav, 1000, "yesterday's last reading");
  assert.equal(base(null, v(1000, "2027-01-11T21:00:00Z")).nav, 980, "a trading day was missed: today's first reading");
  assert.equal(base({ date: "2027-01-13", base: v(1010, "2027-01-12T21:00:00Z") }, v(990, iso(T0 - MIN))).nav, 1010, "kept through the day");
  assert.equal(base({ date: "2027-01-12", base: v(1010, "2027-01-11T21:00:00Z") }, v(1000, "2027-01-12T21:00:00Z")).nav, 1000, "a new day starts again");
  assert.equal(base(null, v(1000, "2027-01-12T21:00:00Z"), { sinceMs: T0 - MIN }).nav, 980, "after a Resume: this reading");
  assert.equal(base(null, v(1000, "2027-01-12T21:00:00Z", true)).nav, 980, "the Owner's trades switched in or out of the value");
  assert.equal(base({ date: "2027-01-13", base: v(1010, "2027-01-12T21:00:00Z") }, null, { now: null }).nav, 1010, "no reading: the saved start stays");
  assert.equal(base(null, null).nav, 980, "the first reading ever");
  // Tuesday Jan 19 2027 after the Martin Luther King holiday: Friday's reading.
  const tue = Date.parse("2027-01-19T16:10:00Z");
  assert.equal(dayBase(null, v(1000, "2027-01-15T21:00:00Z"), v(980, iso(tue)), { nowMs: tue }).nav, 1000, "over a long weekend");
  // A weekend reading belongs to the Friday before it.
  const mon = Date.parse("2027-01-11T16:10:00Z");
  assert.equal(dayBase(null, v(1000, "2027-01-09T15:00:00Z"), v(980, iso(mon)), { nowMs: mon }).nav, 1000);
});

const base = { ledger: { trades: {} }, records: [], isCore, nowMs: T0 };
const y = acct(10_000_000, T0 - 19 * 60 * MIN);
await ok("each limit presses at its number and not one below", () => {
  const kinds = (o) => autoStopDay({ ...base, ...o }).hits.map((h) => h.kind);
  assert.deepEqual(kinds({ records: [{ open: many(29) }] }), []); assert.deepEqual(kinds({ records: [{ open: many(30) }] }), ["trades"]);
  const refused = (n) => ({ trades: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, { exitAttempts: [refusal()] }])) });
  assert.deepEqual(kinds({ ledger: refused(4) }), []); assert.deepEqual(kinds({ ledger: refused(5) }), ["refused"]);
  assert.deepEqual(kinds({ before: y, account: acct(9_800_001) }), []); assert.deepEqual(kinds({ before: y, account: acct(9_800_000) }), ["loss"]);
  assert.deepEqual(kinds({ before: y, account: acct(11_000_000) }), [], "a day up");
  assert.deepEqual(kinds({ before: y, account: null }), [], "no reading, no verdict");
  // The Owner's own hand trades are out of the value the engines size from.
  assert.deepEqual(kinds({ before: { ...y, navLessOwner: true }, account: { ...acct(9_700_000), engineNav: 10_000_000, navLessOwner: true } }), [], "the Owner's own loss presses nothing");
  // The same, by the numbers the ledger keeps, in every way a price can fail.
  const own = (nav, pnl, o = {}, ms = T0) => ({ nav, engineNav: nav - pnl, navLessOwner: true, ownerPnlUsd: pnl, ownerPnlFrom: "marks", asOf: iso(ms), ...o });
  const eve = (nav, pnl, o) => own(nav, pnl, o, T0 - 19 * 60 * MIN), read = (o) => autoStopDay({ ...base, ...o });
  assert.deepEqual(kinds({ before: eve(10_000_000, 250_000), account: own(9_770_000, 20_000) }), [], "their puts give back $230,000, the engines are flat");
  assert.deepEqual(kinds({ before: eve(10_000_000, 20_000), account: own(10_020_000, 250_000) }), ["loss"], "their puts gain $230,000 and hide nothing: the engines are down 2.1%");
  let x = read({ before: eve(9_750_000, -250_000), account: own(9_750_000, 0, { ownerUnpriced: 1 }) });
  assert.deepEqual([x.hits, x.unjudged, x.maybeLoss, x.day.downPct, x.day.base.nav], [[], true, true, null, 10_000_000], "a hand trade with no price today sits at cost: not judged, the start kept");
  x = read({ before: eve(10_000_000, 250_000), account: own(9_770_000, 250_000, { ownerPnlFrom: "last" }) });
  assert.deepEqual([x.hits, x.unjudged, x.maybeLoss], [[], true, true], "an earlier run's prices: not judged");
  assert.equal(read({ account: own(9_770_000, 250_000, { ownerPnlFrom: "last" }) }).day.base, null, "and never a day's starting value");
  assert.equal(read({ before: eve(10_000_000, 0, { ownerPnlFrom: "last" }), account: own(9_700_000, 0) }).day.base.nav, 9_700_000, "nor taken from the day before");
  assert.deepEqual(kinds({ before: eve(10_000_000, 0, { ownerUnpriced: 1 }), account: own(9_790_000, 0, { ownerUnpriced: 1 }) }), ["loss"], "no price for the same trade on both days: still judged");
  assert.equal(read({ saved: { date: "2027-01-13", base: { nav: 10_250_000, asOf: iso(T0 - MIN), lessOwner: true, unpriced: 1 } }, account: own(10_000_000, -250_000) }).day.base.nav, 10_250_000, "its price is back: the day starts again at this reading");
  const all = autoStopDay({ ...base, before: y, account: acct(9_700_000), ledger: refused(6), records: [{ open: many(31) }] });
  assert.equal(autoStopText(all.hits), "the account is down 3.0% today, about $300,000 (the limit is 2%); 6 different orders refused by Webull today (the limit is 5); 31 new trades today (the limit is 30)");
  assert.deepEqual([all.day.trades, all.day.refused, all.day.downPct, all.day.date], [31, 6, 3, "2027-01-13"]);
  const kept = autoStopDay({ ...base, saved: all.day, account: null });
  assert.equal(kept.day.downPct, 3, "a failed reading keeps the last number"); assert.deepEqual(kept.hits, []);
});

await ok("the saved Stop: its reason, never over the Owner's, Resume and Undo start the counts again", () => {
  const hits = [{ kind: "trades", n: 31 }], at = iso(T0);
  const out = applyAutoStop(null, hits, { at });
  assert.equal(out.changed, true); assert.equal(out.doc.stop.by, AUTO_STOP_BY); assert.equal(out.doc.stop.auto, "trades"); assert.match(out.doc.stop.note, /31 new trades today/);
  const saved = readOwnerControlsDoc(JSON.stringify(out.doc));
  assert.equal(saved.stop.auto, "trades", "kept when read back"); assert.match(saved.log[0].text, /^The automatic Stop stopped new trades: 31 new trades/);
  const act = activeControls(saved, T0);
  assert.equal(act.stop, true); assert.equal(stoppedBy(act), "the automatic Stop"); assert.equal(controlsSummary(act).stopAuto, true);
  assert.match(mirrorOpenGate(act, null, { nowMs: T0 })({ symbol: "AAA" }, { trades: {} }, {}), /stopped by the automatic Stop/);
  assert.equal(applyAutoStop(saved, hits, { at }).unchanged, true, "a Stop already on stays as it is");
  const mine = applyOwnerControlsRequest(null, { act: "stop", confirm: true }, { at, by: "Owner A" }).doc;
  assert.equal(applyAutoStop(mine, hits, { at }).doc.stop.by, "Owner A"); assert.equal(stoppedBy(activeControls(mine, T0)), "the owner");
  assert.equal(controlsSummary(activeControls(mine, T0)).stopAuto, undefined, "the Owner's Stop reads as before");
  assert.equal(applyAutoStop(null, [], { at }).unchanged, true);
  // The page can never press it, only the mirror.
  assert.ok(applyOwnerControlsRequest(null, { act: "autostop", confirm: true }, { at }).error);
  assert.equal(lastResumeMs(saved, T0 + MIN), null);
  const resumed = applyOwnerControlsRequest(saved, { act: "resume" }, { at: iso(T0 + 10 * MIN), by: "Owner A" }).doc;
  assert.equal(resumed.stop, null); assert.equal(lastResumeMs(resumed, T0 + 11 * MIN), T0 + 10 * MIN);
  assert.equal(lastResumeMs(resumed, T0 + DAY), null, "yesterday's Resume does not carry over");
  const undone = applyOwnerControlsRequest(saved, { act: "undo" }, { at: iso(T0 + 12 * MIN), by: "Owner A" }).doc;
  assert.equal(undone.stop, null); assert.equal(lastResumeMs(undone, T0 + 13 * MIN), T0 + 12 * MIN, "Undo of a Stop is a Resume");
  const view = controlsView(saved, T0, null, { autoStop: false });
  assert.deepEqual(view.autoStop, { on: false, newTrades: 30, refused: 5, downPct: 2 }); assert.equal(view.stop.auto, "trades");
});

// ---- the mirror's run ------------------------------------------------------
const EXP = Math.floor(Date.UTC(2027, 2, 19) / 1000);
const bal = (nav) => ({ total_asset_currency: "USD", total_net_liquidation_value: String(nav), account_currency_assets: [{ currency: "USD", net_liquidation_value: String(nav), cash_balance: String(nav) }] });
function fakeWebull({ navs = [10_000_000], refuse = false, fill = true } = {}) {
  const orders = new Map(), placed = [], calls = { balance: 0, positions: 0 };
  return {
    placed, calls,
    accountList: async () => [{ account_id: "PAPER1" }],
    positions: async () => { calls.positions++; return []; },
    balance: async () => { const v = navs[Math.min(calls.balance++, navs.length - 1)]; if (v == null) throw new Error("balance down"); return bal(v); },
    placeOrder: async (acct, list) => { const o = list[0]; if (refuse) throw Object.assign(new Error("order refused"), { status: 417 }); orders.set(o.client_order_id, { status: fill ? "FILLED" : "SUBMITTED", body: o }); placed.push(o); return { client_order_id: o.client_order_id }; },
    orderDetail: async (acct, id) => { const o = orders.get(id); if (!o) throw Object.assign(new Error("order not found"), { status: 404, code: "ORDER_NOT_FOUND" }); return { orders: [{ client_order_id: id, status: o.status, filled_price: o.status === "FILLED" ? "4.00" : null, filled_quantity: o.status === "FILLED" ? String(o.body.quantity || 1) : "0", filled_time_at: null }] }; },
    cancelOrder: async (acct, id) => { const o = orders.get(id); if (o) o.status = "CANCELLED"; return {}; },
  };
}
const flag = (symbol, o = {}) => ({ symbol, side: "call", entryDate: iso(T0 - 10 * MIN), contract: { structure: "long", strike: 100, expiry: EXP, mid: 4 }, ...o });
// The same wiring as the request: the press flips the gate this run reads.
function wire({ records = [], doc = null, sinceMs = null } = {}) {
  const active = activeControls(doc, T0), pressed = [];
  return { active, pressed, openGate: mirrorOpenGate(active, null, { nowMs: T0 }),
    autoStop: { stopped: !!active.stop, sinceMs, isCore, records, press: async (hits) => { pressed.push(hits); active.stop = true; active.stopAuto = hits[0].kind; } } };
}
const run = (client, acc, w, ledger = null, o = {}) => runWebullMirror({ client, accountId: "PAPER1", acc, ledger, nowMs: T0, clock: () => 0, pause: async () => {}, quoteFn: async (t) => ({ bid: t.engineEntryPrice, ask: t.engineEntryPrice }), openGate: w?.openGate ?? null, autoStop: w?.autoStop ?? null, ...o });
const accOf = (...open) => ({ builtAtIso: iso(T0 - 8 * MIN), open, closed: [] });
const names = (n) => Array.from({ length: n }, (_, i) => flag(`N${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`));

await ok("run: a quiet day buys as before and keeps the counts; without the switch nothing changes", async () => {
  const acc = accOf(flag("AAA"), flag("BBB"));
  const off = await run(fakeWebull(), acc, null);
  assert.equal(off.ledger.autoStop, undefined); assert.equal(off.summary.placed, 2);
  const w = wire({ records: [acc] }), on = await run(fakeWebull(), acc, w);
  assert.equal(on.summary.placed, 2); assert.deepEqual(w.pressed, []);
  assert.deepEqual([on.ledger.autoStop.trades, on.ledger.autoStop.refused, on.ledger.autoStop.downPct], [2, 0, 0]);
  assert.equal(on.ledger.autoStop.base.nav, 10_000_000);
  const plain = (l) => Object.values(l.trades).map((t) => [t.symbol, t.state, t.requestedQty, t.note, t.entryAttempts.map((a) => [a.limit, a.quantity, a.status, a.policyStage])]);
  assert.deepEqual(plain(on.ledger), plain(off.ledger), "the same orders");
});

await ok("run: 30 new trades press the Stop before one of them is bought; none is bought later", async () => {
  const acc = accOf(...names(30)), w = wire({ records: [acc] }), web = fakeWebull();
  const { ledger, summary } = await run(web, acc, w);
  assert.equal(web.placed.length, 0, "nothing sent"); assert.equal(summary.placed, 0);
  assert.equal(w.pressed.length, 1, "pressed once, not again after the orders"); assert.deepEqual(w.pressed[0], [{ kind: "trades", n: 30 }]);
  const rows = Object.values(ledger.trades);
  assert.equal(rows.length, 30); assert.ok(rows.every((t) => t.state === "skipped" && /stopped by the automatic Stop/.test(t.ownerHold)));
  const warn = Object.keys(summary.warnings || {}).find((k) => /automatic Stop is on/.test(k));
  assert.ok(warn, "the run says so"); assert.ok(!/\d/.test(warn), "with no number in the public log");
  const next = await run(fakeWebull(), acc, wire({ records: [acc], sinceMs: T0 }), ledger);
  assert.equal(next.summary.placed, 0, "a held trade is never bought after the fact");
});

await ok("run: sales keep going on a stopped day", async () => {
  const held = flag("AAA", { entryDate: iso(T0 - DAY) });
  held.entryDate = iso(T0 - DAY - 8 * MIN);
  const holding = { ...fakeWebull() };
  let first = { ledger: null };
  for (const m of [0, 2]) first = await run(holding, { builtAtIso: iso(T0 - DAY - 6 * MIN), open: [held], closed: [] }, null, first.ledger, { nowMs: T0 - DAY + m * MIN });
  assert.equal(Object.values(first.ledger.trades)[0].openQty > 0, true, "held from yesterday");
  const acc = { ...accOf(...names(30)), closed: [{ ...held, exitDate: iso(T0 - 9 * MIN), optionPnlPct: 0, optionPnlMidPct: 0, status: "target" }] };
  const w = wire({ records: [acc] }), web = { ...holding }, before = web.placed.length;
  web.positions = async () => [{ symbol: "AAA", quantity: "1", instrument_type: "OPTION", option_strategy: "SINGLE", legs: [{ symbol: "AAA", option_type: "CALL", option_expire_date: "2027-03-19", option_exercise_price: "100", quantity: "1", last_price: "4.00" }] }];
  await run(web, acc, w, first.ledger);
  web.placed.splice(0, before);
  assert.equal(w.pressed.length, 1);
  assert.ok(web.placed.length >= 1 && web.placed.every((o) => JSON.stringify(o).includes("SELL") && JSON.stringify(o).includes("AAA")), "only the sale is sent");
});

await ok("run: down 2% is read twice before it presses", async () => {
  const acc = accOf(flag("AAA")), led = () => ({ trades: {}, runs: [], account: acct(10_000_000, T0 - 19 * 60 * MIN) });
  let w = wire({ records: [acc] }), web = fakeWebull({ navs: [9_790_000, 9_790_000] });
  let r = await run(web, acc, w, led());
  assert.equal(w.pressed.length, 1); assert.equal(w.pressed[0][0].kind, "loss"); assert.equal(web.placed.length, 0); assert.equal(r.ledger.autoStop.downPct, 2.1);
  // One bad number that the second reading does not repeat presses nothing.
  w = wire({ records: [acc] }); web = fakeWebull({ navs: [5_000_000, 9_990_000] });
  r = await run(web, acc, w, led());
  assert.deepEqual(w.pressed, []); assert.equal(web.placed.length, 1); assert.equal(r.ledger.autoStop.downPct, 0.1);
  assert.equal(r.ledger.account.nav, 9_990_000, "the engines size from the second reading");
  // No reading: the other two counts still run, and the run goes on.
  w = wire({ records: [acc] }); web = fakeWebull({ navs: [null] });
  r = await run(web, acc, w, led());
  assert.deepEqual(w.pressed, []); assert.ok(Object.keys(r.summary.warnings || {}).some((k) => /did not check the 2% loss/.test(k)));
});

await ok("run: a move in the Owner's own puts never presses it, and never hides the engines' loss for longer than one run", async () => {
  // 500 puts bought at $10.00; Webull's positions reply gives the price, or none.
  const row = (price) => ({ symbol: "OWN", quantity: "500", instrument_type: "OPTION", option_strategy: "SINGLE", legs: [{ symbol: "OWN", option_type: "PUT", option_expire_date: "2027-03-19", option_exercise_price: "100", quantity: "500", ...(price == null ? {} : { last_price: String(price) }) }] });
  const parts = { cashUsd: -500_000, open: [{ symbol: "OWN", instrument: "OPTION", units: 500, cashUsd: -500_000, legs: [{ side: "BUY", type: "PUT", strike: 100, expiry: "2027-03-19" }] }] };
  const day = async ({ was, nav, positions }) => {
    const acc = accOf(), w = wire({ records: [acc] }), web = fakeWebull({ navs: [nav] }); web.positions = positions;
    const led = { trades: {}, runs: [], account: { nav: was.nav, engineNav: was.nav - was.pnl, navLessOwner: true, ownerPnlUsd: was.pnl, ownerPnlFrom: "marks", asOf: iso(T0 - 19 * 60 * MIN) } };
    const r = await run(web, acc, w, led, { ownerNav: { on: true, parts } });
    return { kinds: w.pressed.flat().map((h) => h.kind), stop: r.ledger.autoStop, unchecked: Object.keys(r.summary.warnings || {}).some((k) => /no fresh Webull price for the owner's trades/.test(k)) };
  };
  // Up $250,000 yesterday, level today; the engines did nothing.
  let d = await day({ was: { nav: 10_250_000, pnl: 250_000 }, nav: 10_000_000, positions: async () => [row(10)] });
  assert.deepEqual([d.kinds, d.stop.downPct, d.unchecked], [[], 0, false]);
  d = await day({ was: { nav: 10_250_000, pnl: 250_000 }, nav: 10_000_000, positions: async () => { throw new Error("positions down"); } });
  assert.deepEqual([d.kinds, d.stop.downPct, d.unchecked], [[], null, true], "no positions reply: not judged, and the run says so");
  // Down $250,000 both days, no price today.
  d = await day({ was: { nav: 9_750_000, pnl: -250_000 }, nav: 9_750_000, positions: async () => [row(null)] });
  assert.deepEqual([d.kinds, d.stop.base.nav, d.unchecked], [[], 10_000_000, true], "no price: not judged");
  // The puts gain $250,000 while the engines lose $250,000: the account stands still.
  d = await day({ was: { nav: 10_000_000, pnl: 0 }, nav: 10_000_000, positions: async () => [row(15)] });
  assert.deepEqual([d.kinds, d.stop.downPct], [["loss"], 2.5], "pressed by the end of that run");
  // Every hand trade closed: nothing to price, so no positions reply is needed.
  parts.open = []; parts.cashUsd = 40_000;
  d = await day({ was: { nav: 10_040_000, pnl: 40_000 }, nav: 9_830_000, positions: async () => { throw new Error("positions down"); } });
  assert.deepEqual([d.kinds, d.stop.downPct, d.unchecked], [["loss"], 2.1, false]);
});

await ok("run: five refusals in one run press it before the run ends", async () => {
  const acc = accOf(...names(6)), w = wire({ records: [acc] });
  const { ledger } = await run(fakeWebull({ refuse: true }), acc, w);
  assert.equal(w.pressed.length, 1); assert.equal(w.pressed[0][0].kind, "refused"); assert.ok(w.pressed[0][0].n >= 5); assert.ok(ledger.autoStop.refused >= 5);
});

await ok("run: with a Stop already on it counts and presses nothing", async () => {
  const doc = applyOwnerControlsRequest(null, { act: "stop", confirm: true }, { at: iso(T0 - MIN), by: "Owner A" }).doc;
  const acc = accOf(...names(30)), w = wire({ records: [acc], doc });
  const { ledger } = await run(fakeWebull(), acc, w);
  assert.deepEqual(w.pressed, []); assert.equal(ledger.autoStop.trades, 30);
  assert.ok(Object.values(ledger.trades).every((t) => /stopped by the owner/.test(t.ownerHold)));
});

// Buys the mirror took in before the Stop (the audit's case, 2026-12-23): the
// next runs send none of them again. `doc` is the Stop as saved by the press.
const autoDoc = () => applyAutoStop(null, [{ kind: "refused", n: 8 }], { at: iso(T0) }).doc;
const ownerDoc = () => applyOwnerControlsRequest(null, { act: "stop", confirm: true }, { at: iso(T0), by: "Owner A" }).doc;
const counted = (web) => { const place = web.placeOrder, cancel = web.cancelOrder; web.tries = 0; web.cancels = 0; web.placeOrder = (...x) => { web.tries++; return place(...x); }; web.cancelOrder = (...x) => { web.cancels++; return cancel(...x); }; return web; };
const rowsOf = (l) => Object.values(l.trades);

await ok("run: buys Webull refused are not sent again under the automatic Stop, nor after Resume; the Owner's own Stop leaves them be", async () => {
  const acc = accOf(...names(8)), first = async () => { const w = wire({ records: [acc] }), r = await run(fakeWebull({ refuse: true }), acc, w); assert.equal(w.pressed.length, 1); assert.ok(rowsOf(r.ledger).every((t) => t.state === "entering" && t.entryAttempts.length === 1)); return r.ledger; };
  let web = counted(fakeWebull()), r = await run(web, acc, wire({ records: [acc], doc: autoDoc() }), await first(), { nowMs: T0 + 2 * MIN });
  assert.equal(web.tries, 0, "no buy order"); assert.equal(r.summary.followUpNeeded, false, "nothing left to follow up");
  assert.ok(rowsOf(r.ledger).every((t) => t.state === "skipped" && t.note === t.ownerHold && /stopped by the automatic Stop/.test(t.note)), "not bought, with the reason");
  assert.equal(r.ledger.autoStop.refused, 8, "the day's refusals still count");
  web = counted(fakeWebull()); r = await run(web, acc, wire({ records: [acc], sinceMs: T0 + 3 * MIN }), r.ledger, { nowMs: T0 + 4 * MIN });
  assert.equal(web.tries, 0, "never bought after the fact"); assert.equal(r.ledger.autoStop.refused, 0);
  // The end-of-day attempt (15:45 ET on) does not bring one back either.
  web = counted(fakeWebull()); r = await run(web, acc, wire({ records: [acc], sinceMs: T0 + 3 * MIN }), r.ledger, { nowMs: T0 + 280 * MIN });
  assert.equal(web.tries, 0);
  web = counted(fakeWebull()); r = await run(web, acc, wire({ records: [acc], doc: ownerDoc() }), await first(), { nowMs: T0 + 2 * MIN });
  assert.equal(web.tries, 8, "the Owner's own Stop lets buys in progress through");
});

await ok("run: under the automatic Stop a buy never sent is dropped, one working at Webull goes on, a part fill keeps its part", async () => {
  const acc = accOf(...names(29)), web = counted(fakeWebull({ fill: false })), w = wire({ records: [acc] });
  let r = await run(web, acc, w);
  const unsent = rowsOf(r.ledger).filter((t) => !t.entryAttempts.length).map((t) => t.tradeId), working = rowsOf(r.ledger).filter((t) => t.entryAttempts.length).map((t) => t.tradeId);
  assert.ok(unsent.length >= 1 && working.length >= 2, `some wait for Webull's call limit (${unsent.length} of 29)`); assert.deepEqual(w.pressed, []);
  // One working order fills in part and is then cancelled at Webull.
  const part = working[0], id = r.ledger.trades[part].entryAttempts[0].clientOrderId;
  r.ledger.trades[part].requestedQty = 3; r.ledger.trades[part].entryAttempts[0].quantity = 3;
  const detail = web.orderDetail; web.orderDetail = async (a, x) => { const d = await detail(a, x); if (x === id) Object.assign(d.orders[0], { status: "CANCELLED", filled_quantity: "1", filled_price: "4.00" }); return d; };
  web.positions = async () => [{ symbol: r.ledger.trades[part].symbol, quantity: "1", instrument_type: "OPTION", option_strategy: "SINGLE", legs: [{ symbol: r.ledger.trades[part].symbol, option_type: "CALL", option_expire_date: "2027-03-19", option_exercise_price: "100", quantity: "1", last_price: "4.00" }] }];
  web.tries = 0; r = await run(web, acc, wire({ records: [acc], doc: autoDoc() }), r.ledger, { nowMs: T0 + 2 * MIN });
  assert.equal(web.tries, 0, "no first order goes out"); assert.equal(web.cancels, 0, "and none is cancelled");
  assert.ok(unsent.every((x) => r.ledger.trades[x].state === "skipped" && /automatic Stop/.test(r.ledger.trades[x].ownerHold)));
  assert.ok(working.slice(1).every((x) => r.ledger.trades[x].state === "entering" && !r.ledger.trades[x].ownerHold), "working orders stay");
  assert.deepEqual([r.ledger.trades[part].state, r.ledger.trades[part].openQty], ["open", 1]); assert.match(r.ledger.trades[part].note, /the rest was not bought/);
});

await ok("run: a buy Webull never confirmed is looked up, not sent again, until Resume", async () => {
  const acc = accOf(flag("AAA")), web = counted(fakeWebull()), place = web.placeOrder;
  web.placeOrder = async () => { web.tries++; throw Object.assign(new Error("timeout"), { status: 504 }); };
  let r = await run(web, acc, wire({ records: [acc] }));
  assert.equal(rowsOf(r.ledger)[0].entryAttempts[0].status, "UNKNOWN"); web.placeOrder = place; web.tries = 0;
  r = await run(web, acc, wire({ records: [acc], doc: autoDoc() }), r.ledger, { nowMs: T0 + 2 * MIN });
  assert.equal(web.tries, 0); assert.equal(rowsOf(r.ledger)[0].state, "entering"); assert.equal(r.summary.alerts, 0, "held on purpose, so no alert");
  r = await run(web, acc, wire({ records: [acc], sinceMs: T0 + 3 * MIN }), r.ledger, { nowMs: T0 + 4 * MIN });
  assert.equal(web.tries, 1, "after Resume the same order goes out once"); assert.equal(rowsOf(r.ledger)[0].entryAttempts.length, 1);
});

// ---- the whole request ------------------------------------------------------
await ok("request: the mirror saves the Stop, the page shows why, Resume lets the next run trade, the switch turns it off", async () => {
  const objects = new Map(); let n = 0; const sent = [];
  const realFetch = globalThis.fetch;
  const put = (key, v) => objects.set(key, { body: Buffer.from(JSON.stringify(v)), etag: `"p${++n}"` });
  const J = (v) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  const webOrders = new Map();
  globalThis.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url), m = req.method;
    if (url.hostname === "api.sandbox.webull.com") {
      if (url.pathname.endsWith("/accounts/list")) return J([{ account_id: "PAPER1" }]);
      if (url.pathname.endsWith("/balances/get")) return J(bal(10_000_000));
      if (url.pathname.endsWith("/orders/place")) { const o = (await req.json()).new_orders[0]; sent.push(o); webOrders.set(o.client_order_id, o); return J({ client_order_id: o.client_order_id }); }
      if (url.pathname.endsWith("/orders/get")) return J({ orders: [{ client_order_id: url.searchParams.get("client_order_id"), status: "SUBMITTED", filled_quantity: "0" }] });
      return J([]);
    }
    if (url.hostname !== "fake-r2.test") return new Response("", { status: 404 });
    const key = decodeURIComponent(url.pathname.replace(/^\/[^/]+\//, "")), cur = objects.get(key);
    if (m === "GET" || m === "HEAD") {
      if (url.searchParams.has("list-type")) return new Response("<ListBucketResult></ListBucketResult>", { status: 200 });
      if (!cur) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
      return new Response(m === "HEAD" ? null : cur.body, { status: 200, headers: { etag: cur.etag, "content-type": "application/json" } });
    }
    if (m === "PUT") {
      const im = req.headers.get("if-match"), inm = req.headers.get("if-none-match");
      if ((inm === "*" && cur) || (im && (!cur || cur.etag !== im))) return new Response("", { status: 412 });
      const etag = `"e${++n}"`; objects.set(key, { body: Buffer.from(await req.arrayBuffer()), etag });
      return new Response("", { status: 200, headers: { etag } });
    }
    if (m === "DELETE") { objects.delete(key); return new Response(null, { status: 204 }); }
    return new Response("", { status: 400 });
  };
  try {
    Object.assign(process.env, { PRIVATE_DATA_ENABLED: "1", R2_ACCOUNT_ID: "x", R2_ACCESS_KEY_ID: "x", R2_SECRET_ACCESS_KEY: "x", R2_BUCKET: "b", R2_ENDPOINT: "http://fake-r2.test", SESSION_SECRET: "s".repeat(40),
      WEBULL_MIRROR: "on", WEBULL_APP_KEY: "k", WEBULL_APP_SECRET: "s", WEBULL_PAPER_ACCOUNT_ID: "PAPER1" });
    const { default: handler } = await import("../api/auth/[action].js");
    const sess = await import("../lib/session.mjs");
    const cookie = `${sess.SESSION_COOKIE}=${await sess.signSession({ sub: "1", name: "Owner A", tr: true, tp: true }, process.env.SESSION_SECRET)}`;
    const call = async (action, method, { body, auth, q = {} } = {}) => {
      const res = { headers: {}, statusCode: 200, body: null, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return v; }, end(v) { this.body = v; } };
      await handler({ query: { action, ...q }, method, headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", ...(auth ? { authorization: auth } : { cookie }) }, body }, res);
      return res;
    };
    const file = (key) => JSON.parse(objects.get(key).body.toString());
    // The mirror skips a run within a minute of the last one: each run here
    // starts as if the last was a while ago.
    const mirrorRun = async () => {
      if (objects.has(LEDGER_KEY)) put(LEDGER_KEY, { ...file(LEDGER_KEY), lastRunIso: iso(Date.now() - 5 * MIN) });
      const r = await call("webull-mirror", "POST", { auth: `Bearer ${mirrorTriggerToken("x")}` });
      assert.equal(r.body?.summary?.skipped ?? null, null, JSON.stringify(r.body)); return r;
    };
    const now = iso(Date.now());
    put("picks-accuracy.json", { builtAtIso: now, open: [], closed: [] });
    put("engines-record.json", { builtAtIso: now, open: many(31, { entryDate: now, contract: { structure: "long", strike: 100, expiry: EXP, mid: 4 } }), closed: [] });
    let r = await mirrorRun();
    assert.equal(r.statusCode, 200, JSON.stringify(r.body)); assert.equal(sent.length, 0, "nothing bought");
    assert.ok(!/31|\$/.test(JSON.stringify(r.body.warnings || r.body.summary?.warnings || {})), "the reply, which reaches a public log, has no count");
    assert.equal(file(OWNER_CONTROLS_KEY).stop.auto, "trades", "the Stop is saved"); assert.equal(file(LEDGER_KEY).autoStop.trades, 31);
    r = await call("owner-controls", "GET");
    assert.equal(r.body.stop.by, AUTO_STOP_BY); assert.match(r.body.stop.note, /31 new trades today \(the limit is 30\)/); assert.equal(r.body.autoStop.on, true);
    r = await call("webull-mirror", "GET", { q: { scope: "engines" } });
    assert.equal(r.statusCode, 200); assert.equal(r.body.autoStop.trades, 31, "the Owner's page reads the counts");
    const seq = file(OWNER_CONTROLS_KEY).seq;
    await mirrorRun(); assert.equal(file(OWNER_CONTROLS_KEY).seq, seq, "pressed once");
    r = await call("owner-controls", "POST", { body: { act: "resume" } });
    assert.equal(r.statusCode, 200, JSON.stringify(r.body)); assert.equal(r.body.stop, null);
    await mirrorRun();
    assert.equal(file(OWNER_CONTROLS_KEY).stop, null, "the trades the Owner has seen do not press it again"); assert.equal(file(LEDGER_KEY).autoStop.trades, 0);
    // The switch off: a day with 31 more trades is left alone.
    put(OWNER_SETTINGS_KEY, { version: 1, values: { OWNER_AUTO_HALT: false } });
    r = await call("owner-controls", "GET"); assert.equal(r.body.autoStop.on, false, "the page says it is off");
    const later = iso(Date.now() + 1000);
    put("engines-record.json", { builtAtIso: later, open: many(31, { entryDate: later, contract: { structure: "long", strike: 100, expiry: EXP, mid: 4 } }).map((t) => ({ ...t, tradeId: `b${t.tradeId}` })), closed: [] });
    await mirrorRun(); assert.equal(file(OWNER_CONTROLS_KEY).stop, null, "off presses nothing");
  } finally { globalThis.fetch = realFetch; }
});

console.log(`${passed} automatic Stop checks passed`);
