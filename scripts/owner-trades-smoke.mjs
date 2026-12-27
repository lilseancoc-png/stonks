#!/usr/bin/env node
// The Owner's own hand-placed trades (2026-11-29, lib/owner-trades.mjs,
// docs/owner-trades.md).
//   node scripts/owner-trades-smoke.mjs
// Offline: a fake Webull keeps positions from its own fills plus whatever the
// "Owner" holds by hand; no network, no store, never a real or paper order.
// The point of every mirror scenario: the Owner's trades are recorded apart
// and never pause, change, size or close an engine trade.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runWebullMirror as runActual, mergeEngineTrades, LIVE_SIZING, isStockTrade, clientOrderId, mirrorLegs, navForMirror, navMirrorSizing,
} from "../lib/webull-mirror.mjs";
import { reconcilePositions, parsePositions, positionMarks } from "../lib/webull-reconciliation.mjs";
import { brokerLegKey } from "../lib/webull-position-groups.mjs";
import * as OT from "../lib/owner-trades.mjs";
import { ownerSettingDef, runtimeEnvOverrides } from "../lib/owner-settings.mjs";
import { ENGINES } from "../lib/engines/config.mjs";
import { webullSettleMap } from "../lib/engines/webull-settle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; } catch (err) { failed++; console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };

const PX = 4, STOCK = 150, HALF = 0.05;
const EXP = Date.UTC(2027, 0, 15) / 1000, EXP_YMD = "2027-01-15";
const T0 = Date.parse("2026-11-19T16:10:00Z"), MIN = 60000;
const BUILT = "2026-11-19T16:02:00.000Z", ENTRY = "2026-11-19T16:00:00.000Z";
const accOf = (open = [], closed = []) => ({ builtAtIso: BUILT, open, closed });
const engOf = (open = [], closed = []) => ({ version: 1, builtAtIso: BUILT, open, closed });
const eng = (engine, symbol, o = {}) => ({ engine, tag: ENGINES[engine].tag, tradeId: `${ENGINES[engine].tag}:${symbol}-C-11/19/26-11:00`, symbol, side: "call", entryDate: ENTRY,
  contract: { structure: "long", optionType: "call", strike: 100, expiry: EXP, mid: PX, qty: 2 }, optionPnlPct: 0, ...o });
const shr = (engine, symbol, shares, o = {}) => eng(engine, symbol, { tradeId: `${ENGINES[engine].tag}:${symbol}-S-11/19/26-11:00`,
  contract: { structure: "shares", optionType: "call", shares, mid: STOCK, usd: Math.round(shares * STOCK), costPct: 0.1 }, ...o });
const r2 = (v) => Math.round(v * 100) / 100;
const quote = async (t) => isStockTrade(t)
  ? { bid: r2((t.engineExitPrice || t.engineEntryPrice) - HALF), ask: r2((t.engineExitPrice || t.engineEntryPrice) + HALF), spot: t.engineEntryPrice }
  : { bid: t.engineExitPrice || t.engineEntryPrice, ask: t.engineExitPrice || t.engineEntryPrice };
const SIZING = { ...LIVE_SIZING, riskUsd: 2000, stockMinUsd: 0, stockMaxUsd: 1e12 };
const run = (args) => runActual({ clock: () => 0, quoteFn: quote, sizing: SIZING, ...args });

// Fake Webull: the mirror's own fills, plus `ownerStock` / `ownerOptions`
// (contract key -> signed qty) / `ownerGroups` (raw grouped rows) for what
// the Owner holds by hand.
function fakeWebull() {
  const orders = new Map(), placed = [];
  return {
    orders, placed, ownerStock: {}, ownerOptions: {}, ownerGroups: [], history: [],
    accountList: async () => [{ account_id: "PAPER1" }],
    positions: async function () {
      const opt = new Map(), eq = new Map(Object.entries(this.ownerStock));
      const addOpt = (l, q) => {
        const key = [l.symbol, l.option_expire_date, l.option_type, Number(l.strike_price)].join("|");
        const prior = opt.get(key) || { instrument_type: "OPTION", symbol: l.symbol, quantity: 0, legs: [{ symbol: l.symbol, option_expire_date: l.option_expire_date, option_type: l.option_type, strike_price: String(l.strike_price), quantity: 0 }] };
        prior.legs[0].quantity += q; prior.quantity = prior.legs[0].quantity; opt.set(key, prior);
      };
      for (const o of orders.values()) {
        const qty = Number(o.filled_quantity || 0);
        if (!qty) continue;
        if (o.body.instrument_type === "EQUITY") { eq.set(o.body.symbol, (eq.get(o.body.symbol) || 0) + (o.body.side === "BUY" ? qty : -qty)); continue; }
        for (const l of o.body.legs) addOpt(l, l.side === "BUY" ? qty : -qty);
      }
      for (const [key, q] of Object.entries(this.ownerOptions)) { const [symbol, e, type, strike] = key.split("|"); addOpt({ symbol, option_expire_date: e, option_type: type, strike_price: strike }, q); }
      return [...[...opt.values()].filter((p) => p.quantity), ...this.ownerGroups,
        ...[...eq.entries()].filter(([, q]) => q).map(([symbol, q]) => ({ instrument_type: "EQUITY", symbol, quantity: String(q) }))];
    },
    previewOrder: async () => ({ estimated_transaction_fee: "0.50" }),
    placeOrder: async (acct, list) => {
      const o = list[0];
      if (orders.has(o.client_order_id)) throw new Error("duplicate client_order_id");
      orders.set(o.client_order_id, { status: "SUBMITTED", body: o }); placed.push(o);
      return { client_order_id: o.client_order_id };
    },
    orderDetail: async (acct, id) => {
      const o = orders.get(id);
      if (!o) throw new Error("not found");
      return { orders: [{ client_order_id: id, status: o.status, filled_price: o.filled_price ?? null, filled_quantity: o.filled_quantity || "0", filled_time_at: o.filled_time_at ?? null }] };
    },
    cancelOrder: async (acct, id) => { const o = orders.get(id); if (!o || o.status === "FILLED") throw new Error("cannot cancel"); o.status = "CANCELLED"; return {}; },
    orderHistory: async function () { return { data: this.history }; },
    fillOpen() { for (const o of orders.values()) if (o.status === "SUBMITTED") { o.filled_quantity = String(o.body.quantity); o.status = "FILLED"; o.filled_price = o.body.limit_price; o.filled_time_at = "2026-11-19T16:12:00.000Z"; } },
  };
}
const HEX = (n) => n.toString(16).padStart(32, "0").replace(/^0/, "a");
// An order as Webull's order history returns one typed into the app.
const appStock = (n, symbol, side, qty, price, iso, status = "FILLED", filled = qty) => ({ combo_type: "NORMAL", orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side, status, instrument_type: "EQUITY", order_type: "LIMIT", total_quantity: String(qty), filled_quantity: String(filled),
  filled_price: filled ? String(price) : undefined, filled_time_at: filled ? iso : undefined, place_time_at: iso, limit_price: String(price), fees: [], commission: {} }] });
const leg = (symbol, side, type, strike, qty, expiry = EXP_YMD) => ({ quantity: String(qty), side, symbol, option_type: type, option_expire_date: expiry, strike_price: String(strike), option_contract_multiplier: "100", option_contract_deliverable: "100" });
const appOption = (n, symbol, side, legs, qty, price, iso, intent = side === "BUY" ? "BUY_TO_OPEN" : "SELL_TO_CLOSE") => ({ combo_type: "NORMAL", orders: [{
  client_order_id: HEX(n), order_id: `W${n}`, symbol, side, status: "FILLED", instrument_type: "OPTION", option_strategy: legs.length > 1 ? "VERTICAL" : "SINGLE", order_type: "LIMIT",
  total_quantity: String(qty), filled_quantity: String(qty), filled_price: String(price), filled_time_at: iso, place_time_at: iso, limit_price: String(price), position_intent: intent,
  legs, fees: [{ type: "CLEARING_FEE", actual_value: "0.06" }], commission: {} }] });
const sleeveOf = async (wb, ledger, nowMs) => {
  const s = await OT.scanOwnerOrders({ client: wb, accountId: "PAPER1", record: OT.emptyOwnerRecord(new Date(nowMs).toISOString()), ledger, nowMs });
  return { record: s.record, owner: OT.sleeveForMirror(s.record, ledger) };
};

// --- 1. Telling orders apart ------------------------------------------------
await ok("order IDs: every mirror ID is ours; Webull app IDs never are", () => {
  for (const e of [null, "technicals", "fundamentals", "reversion", "macro", "flow", "rotation", "earnings"]) {
    for (let i = 1; i <= 3; i++) assert.ok(OT.isMirrorOrderId(clientOrderId(`T${i}`, "entry", i, e)), `${e} id`);
  }
  // Real app-order IDs from the 2026-11-21 order pull (32 hex characters).
  for (const id of ["df28e3cc567148c6b4fde9c3667c1871", "2b88a0df2edf4470971d012affe1fac6"]) assert.equal(OT.isMirrorOrderId(id), false);
  assert.equal(OT.isMirrorOrderId(""), false); assert.equal(OT.isMirrorOrderId(null), false);
  assert.equal(OT.isMirrorOrderId("ms" + "a".repeat(30)), false, "length matters");
});
await ok("normalize: an app vertical and an app stock order, exactly; a ratio leg is never guessed", () => {
  const v = OT.normalizeOrder(appOption(1, "ZZZ", "BUY", [leg("ZZZ", "BUY", "PUT", 390, 1), leg("ZZZ", "SELL", "PUT", 345, 1)], 1, 20.9, "2026-11-20T15:00:00.000Z").orders[0]);
  assert.equal(v.unparsed, undefined); assert.equal(v.legs.length, 2); assert.equal(v.filledPrice, 20.9); assert.equal(v.fees, 0.06);
  assert.deepEqual(v.legs.map((l) => l.key).sort(), ["ZZZ|2027-01-15|PUT|345", "ZZZ|2027-01-15|PUT|390"]);
  const st = OT.normalizeOrder(appStock(2, "ZZZ", "BUY", 30, 101.5, "2026-11-20T15:00:00.000Z").orders[0]);
  assert.equal(st.instrument, "EQUITY"); assert.equal(st.filledQty, 30);
  const ratio = appOption(3, "ZZZ", "BUY", [leg("ZZZ", "BUY", "CALL", 100, 2), leg("ZZZ", "SELL", "CALL", 110, 1)], 1, 1, "2026-11-20T15:00:00.000Z").orders[0];
  assert.equal(OT.normalizeOrder(ratio).unparsed, "leg ratio");
  assert.equal(OT.normalizeOrder({ ...st, client_order_id: null }).unparsed, "no client order ID");
});
await ok("ingest: mirror orders and orders the mirror adopted are never the Owner's; adoption later wins", () => {
  const adopted = HEX(77);
  const ledger = { trades: { a: { entryAttempts: [{ clientOrderId: adopted, source: "manual" }], exitAttempts: [] } }, positionBaseline: { capturedAtIso: "2026-11-01T00:00:00Z", externalOrders: [{ clientOrderId: HEX(78) }] } };
  const page = [appStock(1, "ZZZ", "BUY", 10, 50, "2026-11-20T15:00:00.000Z"), { orders: [{ ...appStock(2, "YYY", "BUY", 5, 9, "2026-11-20T15:00:00.000Z").orders[0], client_order_id: clientOrderId("X", "entry", 1, "technicals") }] },
    { orders: [{ ...appStock(3, "AAA", "BUY", 5, 9, "2026-11-20T15:00:00.000Z").orders[0], client_order_id: adopted }] }, { orders: [{ ...appStock(4, "BBB", "BUY", 5, 9, "2026-11-20T15:00:00.000Z").orders[0], client_order_id: HEX(78) }] }];
  const out = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [page], { ledger });
  assert.deepEqual(Object.keys(out.record.orders), [HEX(1)]); assert.equal(out.counts.mirror, 3);
  // The mirror adopts the Owner's order afterwards: it leaves the record.
  const later = { trades: { ...ledger.trades, b: { entryAttempts: [{ clientOrderId: HEX(1) }], exitAttempts: [] } }, positionBaseline: ledger.positionBaseline };
  const again = OT.ingestOrderHistory(out.record, [[]], { ledger: later });
  assert.equal(Object.keys(again.record.orders).length, 0); assert.equal(again.counts.removed, 1);
});
await ok("sleeve: only fills after the baseline count; working orders become an allowance", () => {
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[appStock(1, "ZZZ", "BUY", 10, 50, "2026-10-01T15:00:00.000Z"), appStock(2, "ZZZ", "BUY", 7, 50, "2026-11-20T15:00:00.000Z"),
    appStock(3, "ZZZ", "SELL", 4, 50, "2026-11-20T16:00:00.000Z", "SUBMITTED", 0)]]).record;
  const s = OT.ownerSleeve(rec, { positionBaseline: { capturedAtIso: "2026-11-01T00:00:00Z" } });
  assert.deepEqual(s.equities, { ZZZ: 7 }); assert.deepEqual(s.working.shares.ZZZ, { up: 0, down: 4 });
  assert.equal(OT.ownerSleeve(rec, {}), null, "no baseline yet: no sleeve (the first run's baseline holds everything)");
  assert.equal(OT.ownerSleeve({ ...rec, unreadable: true }, { positionBaseline: { capturedAtIso: "2026-11-01T00:00:00Z" } }), null);
});

// --- 2. The mirror with the Owner's trades -----------------------------------
const placeStock = async (wb, s) => {
  const acc = () => mergeEngineTrades(accOf(), engOf([s]), null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
  assert.equal(ledger.reconciliation.status, "matched", JSON.stringify(ledger.reconciliation.alerts));
  return { acc, ledger };
};
await ok("shares: a hand buy in a stock an engine holds no longer pauses anything (and still does with the switch off)", async () => {
  const wb = fakeWebull(), s = shr("technicals", "AAPL", 20);
  let { acc, ledger } = await placeStock(wb, s);
  wb.ownerStock = { AAPL: 50 }; wb.history = [appStock(1, "AAPL", "BUY", 50, 151, new Date(T0 + 4 * MIN).toISOString())];
  // Switch off (no sleeve): exactly today's behavior, every trade waits.
  const off = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: structuredClone(ledger), nowMs: T0 + 6 * MIN });
  assert.equal(off.ledger.reconciliation.status, "attention");
  assert.ok(off.ledger.reconciliation.blockedTradeIds.includes(s.tradeId));
  // Switch on: the Owner's 50 shares are explained; nothing waits.
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  assert.deepEqual(owner.equities, { AAPL: 50 });
  const placedBefore = wb.placed.length;
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner }));
  assert.equal(ledger.reconciliation.status, "matched", JSON.stringify(ledger.reconciliation.alerts));
  assert.equal(ledger.reconciliation.blockedTradeIds.length, 0); assert.equal(ledger.reconciliation.ownerHeld, 1);
  assert.equal(wb.placed.length, placedBefore, "no order for the Owner's shares");
  assert.equal(ledger.trades[s.tradeId].openQty, 20, "the engine's shares are untouched");
  // The engine closes: the mirror sells exactly its own 20, never the Owner's 50.
  const closedAcc = () => mergeEngineTrades(accOf(), engOf([], [{ ...s, status: "rotate", exitDate: "2026-11-19T16:20:00.000Z", exitPrice: STOCK }]), null, { shares: true });
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: closedAcc(), ledger, nowMs: T0 + 12 * MIN, owner }));
  const sells = wb.placed.filter((o) => o.side === "SELL");
  assert.equal(sells.length, 1); assert.equal(sells[0].quantity, "20"); assert.ok(OT.isMirrorOrderId(sells[0].client_order_id));
});
await ok("shares: a hand sell that dips into the engine's shares holds only that symbol, never the account", async () => {
  const wb = fakeWebull(), s = shr("technicals", "AAPL", 20), o = eng("flow", "MSFT");
  const acc = () => mergeEngineTrades(accOf(), engOf([s, o]), null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
  wb.ownerStock = { AAPL: -5 }; wb.history = [appStock(1, "AAPL", "SELL", 5, 151, new Date(T0 + 4 * MIN).toISOString())];
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner }));
  assert.equal(ledger.reconciliation.status, "matched", "no account-wide pause");
  assert.ok(ledger.reconciliation.ownerAlerts.some((a) => /AAPL: an Owner order sold shares the mirror holds/.test(a)));
  assert.ok(ledger.reconciliation.blockedTradeIds.includes(s.tradeId));
  assert.ok(!ledger.reconciliation.blockedTradeIds.includes(o.tradeId), "the option trade elsewhere carries on");
});
await ok("options: no engine entry into a contract the Owner holds; the engine record keeps the trade", async () => {
  const wb = fakeWebull();
  // The mirror's first run captures the baseline; the Owner then buys a call.
  const first = eng("flow", "NVDA", { tradeId: "FLO:NVDA-C-11/19/26-10:00", contract: { structure: "long", optionType: "call", strike: 200, expiry: EXP, mid: PX, qty: 1 } });
  const acc0 = () => mergeEngineTrades(accOf(), engOf([first]), null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc0(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc0(), ledger, nowMs: T0 + 3 * MIN }));
  wb.ownerOptions = { "AMD|2027-01-15|CALL|100": 3 }; wb.history = [appOption(5, "AMD", "BUY", [leg("AMD", "BUY", "CALL", 100, 3)], 3, 4.1, new Date(T0 + 4 * MIN).toISOString())];
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  const clash = eng("technicals", "AMD"), fine = eng("reversion", "META");
  const acc = () => mergeEngineTrades(accOf(), engOf([first, clash, fine]), null, { shares: true });
  const n = wb.placed.length;
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner }));
  assert.equal(ledger.reconciliation.status, "matched", JSON.stringify(ledger.reconciliation.alerts));
  assert.equal(ledger.trades[clash.tradeId].state, "missed"); assert.match(ledger.trades[clash.tradeId].note, /Owner holds by hand/);
  const newOrders = wb.placed.slice(n);
  assert.ok(newOrders.every((x) => x.legs?.[0]?.symbol !== "AMD"), "nothing sent on the Owner's contract");
  assert.ok(newOrders.some((x) => x.legs?.[0]?.symbol === "META"), "the other engine trade is sent as usual");
});
await ok("options: the Owner buys more of an engine's own contract; the engine trade carries on and exits only its own", async () => {
  const wb = fakeWebull(), o = eng("flow", "AMD");
  const acc = () => mergeEngineTrades(accOf(), engOf([o]), null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
  assert.equal(ledger.trades[o.tradeId].openQty, 2);
  wb.ownerOptions = { "AMD|2027-01-15|CALL|100": 3 }; wb.history = [appOption(5, "AMD", "BUY", [leg("AMD", "BUY", "CALL", 100, 3)], 3, 4.1, new Date(T0 + 4 * MIN).toISOString())];
  const off = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: structuredClone(ledger), nowMs: T0 + 6 * MIN });
  assert.ok(off.ledger.reconciliation.blockedTradeIds.includes(o.tradeId), "without the record it waits, as today");
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner }));
  assert.equal(ledger.reconciliation.status, "matched", JSON.stringify(ledger.reconciliation.alerts));
  const closed = () => mergeEngineTrades(accOf(), engOf([], [{ ...o, status: "rotate", exitDate: "2026-11-19T16:20:00.000Z", optionPnlPct: 2 }]), null, { shares: true });
  const n = wb.placed.length;
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: closed(), ledger, nowMs: T0 + 12 * MIN, owner }));
  const exits = wb.placed.slice(n);
  assert.equal(exits.length, 1); assert.equal(exits[0].quantity, "2", "sells the engine's 2, never the Owner's 3");
});
await ok("options: an Owner spread group on an engine's contract is read, not a reason to stop every order", async () => {
  const wb = fakeWebull(), o = eng("flow", "AMD");
  const acc = () => mergeEngineTrades(accOf(), engOf([o]), null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
  // A v3 group: the Owner's 100/110 call spread x2, legs without direction.
  wb.ownerGroups = [{ instrument_type: "OPTION", position_id: "PG1", option_strategy: "VERTICAL", quantity: "2", symbol: "AMD",
    legs: [{ leg_id: "L1", symbol: "AMD", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: "100" }, { leg_id: "L2", symbol: "AMD", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: "110" }] }];
  wb.history = [appOption(6, "AMD", "BUY", [leg("AMD", "BUY", "CALL", 100, 2), leg("AMD", "SELL", "CALL", 110, 2)], 2, 3.2, new Date(T0 + 4 * MIN).toISOString())];
  const off = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: structuredClone(ledger), nowMs: T0 + 6 * MIN });
  assert.equal(off.ledger.reconciliation.status, "unavailable", "without the record: the group can't be read (today's pause)");
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner }));
  assert.equal(ledger.reconciliation.status, "matched", JSON.stringify(ledger.reconciliation));
  assert.equal(ledger.reconciliation.blockedTradeIds.length, 0);
  // The binding is per run and never saved into the ledger.
  assert.ok(!JSON.stringify(ledger).includes("PG1"));
});
await ok("the ledger holds no Owner data, and the engine record is never touched", async () => {
  const wb = fakeWebull(), s = shr("technicals", "AAPL", 20);
  const engRec = engOf([s]), snapshot = JSON.stringify(engRec);
  const acc = () => mergeEngineTrades(accOf(), engRec, null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
  wb.ownerStock = { AAPL: 50 }; wb.history = [appStock(1, "AAPL", "BUY", 50, 151, new Date(T0 + 4 * MIN).toISOString())];
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner }));
  assert.equal(JSON.stringify(engRec), snapshot);
  assert.deepEqual(Object.keys(ledger.trades), [s.tradeId]);
  assert.ok(!JSON.stringify(ledger).includes(HEX(1)), "no Owner order ID in the ledger");
});

await ok("twin runs: the same engine trades with and without the Owner's hand trades send the same orders and keep the same record", async () => {
  // World A: no hand trades. World B: the Owner holds shares of an engine's
  // stock, a call on an engine's stock (another strike), a stock no engine
  // holds, and has a working order; then sells part. Every engine order, fill
  // and ledger trade must come out identical.
  const sh = shr("technicals", "AAPL", 20), op = eng("flow", "NVDA"), later = eng("reversion", "META");
  const accA = (list) => mergeEngineTrades(accOf(), engOf(list), null, { shares: true });
  const world = async (withOwner) => {
    const wb = fakeWebull();
    let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: accA([sh, op]), ledger: null, nowMs: T0 });
    wb.fillOpen();
    ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: accA([sh, op]), ledger, nowMs: T0 + 3 * MIN }));
    let owner = null;
    if (withOwner) {
      const at = (m) => new Date(T0 + m * MIN).toISOString();
      wb.ownerStock = { AAPL: 30, TSLA: 4 };
      wb.ownerOptions = { "NVDA|2027-01-15|CALL|120": 2 };
      wb.history = [appStock(1, "AAPL", "BUY", 30, 151, at(4)), appStock(2, "TSLA", "BUY", 4, 250, at(4)),
        appOption(3, "NVDA", "BUY", [leg("NVDA", "BUY", "CALL", 120, 2)], 2, 3.2, at(4)), appStock(4, "AAPL", "BUY", 10, 140, at(5), "SUBMITTED", 0)];
      ({ owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN));
    }
    ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: accA([sh, op, later]), ledger, nowMs: T0 + 6 * MIN, owner }));
    wb.fillOpen();
    if (withOwner) { wb.ownerStock = { AAPL: 18, TSLA: 4 }; wb.history.push(appStock(5, "AAPL", "SELL", 12, 155, new Date(T0 + 8 * MIN).toISOString())); ({ owner } = await sleeveOf(wb, ledger, T0 + 9 * MIN)); }
    ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: accA([sh, op, later]), ledger, nowMs: T0 + 9 * MIN, owner }));
    // The engines close the share trade and the NVDA call.
    const closed = [{ ...sh, exitDate: "2026-11-19T16:20:00.000Z", exitPrice: 155 }, { ...op, exitDate: "2026-11-19T16:20:00.000Z", exitPrice: PX + 1 }];
    const accC = () => mergeEngineTrades(accOf(), engOf([later], closed), null, { shares: true });
    ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: accC(), ledger, nowMs: T0 + 12 * MIN, owner }));
    wb.fillOpen();
    ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: accC(), ledger, nowMs: T0 + 15 * MIN, owner }));
    return { ledger, placed: wb.placed };
  };
  const a = await world(false), b = await world(true);
  assert.equal(b.ledger.reconciliation.status, "matched", JSON.stringify(b.ledger.reconciliation.alerts));
  assert.equal(a.ledger.reconciliation.status, "matched");
  assert.deepEqual(b.placed, a.placed, "the engines sent exactly the same orders");
  assert.deepEqual(b.ledger.trades, a.ledger.trades, "every engine trade, fill and state is the same");
  assert.ok(Object.values(a.ledger.trades).some((t) => t.closedQty > 0 || t.state === "closed"), "the twin closed real trades");
});

// --- 2b. A hand sale of an engine's own contract (2026-12-11) ----------------
// The Owner sold the engine's CRWV put by hand (Dec 2026). With the site
// switch WEBULL_HAND_CLOSE the mirror adopts an exact sale as that trade's
// exit; the Owner's record then drops the order (adoption wins) and the
// engine record settles it as a hand close (not counted).
await ok("hand sale: the sleeve lists a fully filled one-leg sale after the baseline, and nothing else", () => {
  const at = (h) => new Date(Date.parse("2026-11-20T15:00:00.000Z") + h * 3600000).toISOString();
  const part = appOption(5, "AMD", "SELL", [leg("AMD", "SELL", "CALL", 110, 2)], 2, 3.1, at(0));
  part.orders[0].filled_quantity = "1";
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[
    appOption(1, "CRWV", "SELL", [leg("CRWV", "SELL", "PUT", 70, 1)], 1, 9.5, at(0)),
    appOption(2, "AMD", "BUY", [leg("AMD", "BUY", "CALL", 100, 1)], 1, 3, at(0)),
    appOption(3, "QQQ", "SELL", [leg("QQQ", "SELL", "PUT", 390, 1), leg("QQQ", "BUY", "PUT", 345, 1)], 1, 18.4, at(0)),
    appOption(4, "NVDA", "SELL", [leg("NVDA", "SELL", "CALL", 200, 1)], 1, 5, "2026-10-01T15:00:00.000Z"),
    part, appOption(6, "TSLA", "SELL", [leg("TSLA", "SELL", "CALL", 300, 1)], 1, 7, at(1)),
    appStock(7, "ZZZ", "SELL", 5, 50, at(0)),
  ]]).record;
  rec.orders[HEX(6)].label = "top-picks-match";
  const s = OT.ownerSleeve(rec, { positionBaseline: { capturedAtIso: "2026-11-01T00:00:00Z" } });
  assert.deepEqual(s.sells.filter((x) => !x.stock).map((x) => [x.coid, x.key, x.qty, x.price, x.fees]), [[HEX(1), "CRWV|2027-01-15|PUT|70", 1, 9.5, 0.06]]);
  // A share sale is marked `stock`: only a stuck engine share sale may use it (adoptStuckHandSales, 2026-12-24).
  assert.deepEqual(s.sells.filter((x) => x.stock).map((x) => [x.coid, x.key, x.qty, x.price]), [[HEX(7), "ZZZ", 5, 50]]);
  assert.equal(s.sells[0].filledIso, at(0));
});
await ok("hand sale: an exact sale of an engine's put is adopted as its exit (switch on); off, it waits as before", async () => {
  const KEY = `CRWV|${EXP_YMD}|PUT|70`;
  const wb = fakeWebull(), p = eng("fundamentals", "CRWV", { tradeId: "FUN:CRWV-P-11/19/26-11:00", side: "put",
    contract: { structure: "long", optionType: "put", strike: 70, expiry: EXP, mid: PX, qty: 1 } });
  const acc = () => mergeEngineTrades(accOf(), engOf([p]), null, { shares: true });
  let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
  wb.fillOpen();
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
  assert.equal(ledger.trades[p.tradeId].state, "open"); assert.equal(ledger.trades[p.tradeId].openQty, 1);
  // The Owner sells that one put in the Webull app: the account is flat on it.
  const soldIso = new Date(T0 + 4 * MIN).toISOString();
  wb.ownerOptions = { [KEY]: -1 }; wb.history = [appOption(9, "CRWV", "SELL", [leg("CRWV", "SELL", "PUT", 70, 1)], 1, 5.5, soldIso)];
  // Switch off: the old behavior, a "needs a look" alert and the trade waits.
  const offSleeve = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  assert.equal(offSleeve.owner.sells.length, 1);
  const off = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: structuredClone(ledger), nowMs: T0 + 6 * MIN, owner: offSleeve.owner });
  assert.ok(off.ledger.reconciliation.blockedTradeIds.includes(p.tradeId), JSON.stringify(off.ledger.reconciliation));
  assert.equal(off.ledger.trades[p.tradeId].state, "open"); assert.equal(off.summary.handClosed, undefined);
  // Switch on: adopted as the exit, nothing sent, the account reads clean.
  const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  const n = wb.placed.length;
  const on = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner, execution: { handCloses: true } });
  ledger = on.ledger;
  const t = ledger.trades[p.tradeId];
  assert.equal(on.summary.handClosed, 1); assert.equal(wb.placed.length, n, "no order sent");
  assert.equal(t.state, "closed"); assert.equal(t.mirrorCloseReason, "owner-hand-close"); assert.equal(t.closedQty, 1); assert.equal(t.closeFillPrice, 5.5);
  assert.equal(ledger.reconciliation.status, "matched", JSON.stringify(ledger.reconciliation));
  assert.ok(!(ledger.reconciliation.ownerAlerts || []).length); assert.equal(ledger.reconciliation.blockedTradeIds.length, 0);
  // The engine record reads it as a hand close at the sale price.
  assert.deepEqual(webullSettleMap(ledger, T0 + 7 * MIN).get(p.tradeId), { kind: "hand-close", price: 5.5, at: soldIso });
  // The next owner scan drops the adopted order: it is the trade's exit now.
  const again = await OT.scanOwnerOrders({ client: wb, accountId: "PAPER1", record: offSleeve.record, ledger, nowMs: T0 + 8 * MIN });
  assert.ok(!again.record.orders[HEX(9)], "adopted order left the Owner's record");
  assert.equal(again.counts.removed, 1);
  // Later runs leave the closed trade alone, even while the engine record still holds it open.
  const later = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 12 * MIN, owner: OT.sleeveForMirror(again.record, ledger), execution: { handCloses: true } });
  assert.equal(wb.placed.length, n); assert.equal(later.ledger.reconciliation.status, "matched", JSON.stringify(later.ledger.reconciliation));
});
await ok("hand sale: not adopted when it is not exact (part of the trade sold, or more sold than the engine held)", async () => {
  const KEY = `CRWV|${EXP_YMD}|PUT|70`, soldIso = new Date(T0 + 4 * MIN).toISOString();
  const setup = async (qty, owned) => {
    const wb = fakeWebull(), p = eng("fundamentals", "CRWV", { tradeId: "FUN:CRWV-P-11/19/26-11:00", side: "put",
      contract: { structure: "long", optionType: "put", strike: 70, expiry: EXP, mid: PX, qty } });
    const acc = () => mergeEngineTrades(accOf(), engOf([p]), null, { shares: true });
    let { ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: null, nowMs: T0 });
    wb.fillOpen();
    ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 3 * MIN }));
    wb.ownerOptions = { [KEY]: -owned }; wb.history = [appOption(9, "CRWV", "SELL", [leg("CRWV", "SELL", "PUT", 70, owned)], owned, 5.5, soldIso)];
    const { owner } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
    const out = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner, execution: { handCloses: true } });
    return { out, p };
  };
  // Sold 1 of the engine's 2: not the whole trade, so the old alert path.
  const a = await setup(2, 1);
  assert.equal(a.out.summary.handClosed, undefined); assert.notEqual(a.out.ledger.trades[a.p.tradeId].state, "closed");
  // Sold 2 while the engine held 1: the Owner went short; never adopted.
  const b = await setup(1, 2);
  assert.equal(b.out.summary.handClosed, undefined); assert.notEqual(b.out.ledger.trades[b.p.tradeId].state, "closed");
});

// --- 3. Reconciliation unit checks -------------------------------------------
await ok("reconcile: no owner argument = exactly the old result", () => {
  const ledger = { positionBaseline: { capturedAtIso: "2026-10-20T15:00:00Z", options: {}, equities: { MSFT: 10 } },
    trades: { a: { tradeId: "a", structure: "shares", symbol: "MSFT", state: "open", openQty: 7, legs: [] } } };
  const snap = parsePositions([{ instrument_type: "EQUITY", symbol: "MSFT", quantity: "27" }]);
  assert.equal(reconcilePositions(ledger, snap, "x").status, "attention");
  assert.equal(reconcilePositions(ledger, snap, "x", { owner: { equities: { MSFT: 10 } } }).status, "matched");
  assert.equal(reconcilePositions(ledger, snap, "x", { owner: { equities: { MSFT: 9 } } }).status, "attention", "a wrong count still pauses");
  // Shares from before the baseline may be the Owner's to sell.
  const sold = parsePositions([{ instrument_type: "EQUITY", symbol: "MSFT", quantity: "12" }]);
  const r = reconcilePositions(ledger, sold, "x", { owner: { equities: { MSFT: -5 } } });
  assert.equal(r.status, "matched"); assert.equal(r.ownerAlerts, undefined);
  // A spread held before the baseline (an approved outside group) that the
  // Owner closes by hand no longer pauses everything; any other change does.
  const k1 = "AMD|2026-12-18|CALL|200", k2 = "AMD|2026-12-18|CALL|220";
  const gl = { positionBaseline: { capturedAtIso: "2026-10-20T15:00:00Z", options: { [k1]: 1, [k2]: -1 }, equities: {}, groups: { G1: { options: { [k1]: 1, [k2]: -1 } } } }, trades: {} };
  const closed = { options: {}, equities: {}, groups: {} };
  assert.equal(reconcilePositions(gl, closed, "x").status, "attention");
  assert.equal(reconcilePositions(gl, closed, "x", { owner: { options: { [k1]: -1, [k2]: 1 } } }).status, "matched");
  assert.equal(reconcilePositions(gl, closed, "x", { owner: { options: { [k1]: -1 } } }).status, "attention", "a half-explained change still pauses");
});

// --- 4. The Owner's page -------------------------------------------------------
await ok("positions: scale in and out, P&L from cash, spreads close with their own legs, stats", () => {
  const d = (h) => new Date(Date.parse("2026-11-20T15:00:00.000Z") + h * 3600000).toISOString();
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[
    appStock(1, "ZZZ", "BUY", 10, 100, d(0)), appStock(2, "ZZZ", "BUY", 10, 110, d(1)), appStock(3, "ZZZ", "SELL", 20, 120, d(48)),
    appOption(4, "QQQ", "BUY", [leg("QQQ", "BUY", "PUT", 390, 1), leg("QQQ", "SELL", "PUT", 345, 1)], 1, 20.9, d(2)),
    appOption(5, "QQQ", "SELL", [leg("QQQ", "SELL", "PUT", 390, 1), leg("QQQ", "BUY", "PUT", 345, 1)], 1, 18.4, d(30)),
    appStock(6, "YYY", "BUY", 5, 40, d(3)),
  ]]).record;
  const v = OT.ownerTradesView(rec);
  assert.equal(v.closed.length, 2); assert.equal(v.open.length, 1);
  const z = v.closed.find((t) => t.symbol === "ZZZ"), q = v.closed.find((t) => t.symbol === "QQQ");
  assert.equal(z.pnlUsd, 300); assert.equal(z.costUsd, 2100); assert.equal(z.heldDays, 2); assert.equal(z.direction, "long");
  assert.equal(q.pnlUsd, r2((18.4 - 20.9) * 100 - 0.12)); assert.equal(q.direction, "long");
  assert.equal(v.stats.closed, 2); assert.equal(v.stats.wins, 1); assert.equal(v.stats.winRatePct, 50); assert.equal(v.stats.enoughToJudge, false);
  assert.equal(v.open[0].symbol, "YYY"); assert.equal(v.open[0].qty, 5); assert.equal(v.open[0].costUsd, 200);
  const text = JSON.stringify(v);
  assert.ok(!text.includes(HEX(1)) && !text.includes("W1"), "no order IDs on the page");
});
await ok("labels: a hand order that matches a Top Pick opened that day is labeled apart and left out of stats", () => {
  const tp = { symbol: "QQQ", side: "put", entryDate: "2026-11-20T15:30:00.000Z", contract: { structure: "long", strike: 390, expiry: EXP, mid: 5 } };
  const sets = OT.topPicksLegSets({ open: [tp, { ...tp, engine: "flow" }], closed: [] }, Date.parse("2026-11-20T16:00:00Z"), mirrorLegs);
  assert.equal(sets.length, 1, "engine trades are not Top Picks");
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[appOption(1, "QQQ", "BUY", [leg("QQQ", "BUY", "PUT", 390, 1)], 1, 5, "2026-11-20T15:40:00.000Z"),
    appOption(2, "QQQ", "SELL", [leg("QQQ", "SELL", "PUT", 390, 1)], 1, 7, "2026-11-21T15:40:00.000Z")]], { topSets: sets }).record;
  assert.equal(Object.values(rec.orders)[0].label, "top-picks-match");
  const v = OT.ownerTradesView(rec);
  assert.equal(v.stats.closed, 0); assert.equal(v.topPicksMatches, 1);
});
await ok("scan: a failing or paged history never throws and keeps what it had", async () => {
  const rec0 = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[appStock(1, "ZZZ", "BUY", 10, 100, "2026-11-20T15:00:00.000Z")]]).record;
  const broken = { orderHistory: async () => { throw Object.assign(new Error("x"), { status: 500 }); } };
  const s = await OT.scanOwnerOrders({ client: broken, accountId: "P", record: rec0, nowMs: T0 });
  assert.equal(s.ok, false); assert.equal(s.record.lastScan.error, "HTTP 500"); assert.equal(Object.keys(s.record.orders).length, 1);
  let calls = 0;
  const paged = { orderHistory: async () => ({ data: [appStock(10 + calls, "ZZZ", "BUY", 1, 1, "2026-11-20T15:00:00.000Z")], pagination_key: `k${++calls}` }) };
  const p = await OT.scanOwnerOrders({ client: paged, accountId: "P", record: rec0, nowMs: T0 });
  assert.equal(calls, OT.OWNER_MAX_PAGES); assert.equal(p.ok, false); assert.equal(Object.keys(p.record.orders).length, 1 + OT.OWNER_MAX_PAGES);
  let t = 0;
  const slow = await OT.scanOwnerOrders({ client: paged, accountId: "P", record: rec0, nowMs: T0, clock: () => (t += 5000) });
  assert.equal(slow.record.lastScan.error, "time budget");
  assert.equal(OT.readOwnerRecord(Buffer.from("{oops")).unreadable, true);
  const w = OT.scanWindow({ lastScan: { okIso: new Date(T0 - 3600000).toISOString() } }, T0);
  assert.equal(Date.parse(w.start_time), T0 - 2 * 3600000);
  // A new record reads from an hour before it started, never 7 days back.
  assert.equal(Date.parse(OT.scanWindow({ startedIso: new Date(T0 - 600000).toISOString() }, T0).start_time), T0 - 600000 - 3600000);
  assert.equal(Date.parse(OT.scanWindow({}, T0).start_time), T0 - 7 * 86400000 + 60000);
  // A still-working Owner order from today stretches the window back to it.
  const working = { lastScan: { okIso: new Date(T0 - 60000).toISOString() }, orders: { a: { status: "SUBMITTED", placedIso: new Date(T0 - 5 * 3600000).toISOString() } } };
  assert.equal(Date.parse(OT.scanWindow(working, T0).start_time), T0 - 5 * 3600000 - 60000);
});

// --- 6. Build 2: notes, what Mingstreet held, the engines beside you, the book ----
const freeze = (o) => { if (o && typeof o === "object") { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
await ok("stamp: what Mingstreet held at entry is stamped once, from directions only, and never changes", () => {
  const acc = { open: [
    { symbol: "AAA", side: "call", contract: { structure: "long" } },
    { symbol: "AAA", side: "put", engine: "flow", contract: { structure: "long" } },
    { symbol: "BBB", side: "call", contract: { structure: "shares" } },
    { symbol: "DDD", side: "put", engine: "flow", contract: { structure: "credit_vertical" } },
  ] };
  const ctx = OT.entryContext(acc, "2026-11-20T15:00:00.000Z");
  assert.deepEqual(ctx.bySymbol.AAA, { picks: [1], engines: [{ engine: "flow", bias: -1 }] });
  assert.deepEqual(ctx.bySymbol.DDD.engines[0].bias, 1, "a put credit spread bets up");
  const iso = "2026-11-20T15:05:00.000Z";
  const rows = [appStock(1, "AAA", "BUY", 1, 10, iso), appOption(2, "BBB", "BUY", [leg("BBB", "BUY", "PUT", 50, 1)], 1, 2, iso), appStock(3, "CCC", "BUY", 1, 10, iso),
    appOption(4, "DDD", "BUY", [leg("DDD", "BUY", "CALL", 100, 1), leg("DDD", "SELL", "CALL", 110, 1)], 1, 3, iso),
    appOption(5, "EEE", "SELL", [leg("EEE", "SELL", "PUT", 100, 1), leg("EEE", "BUY", "PUT", 90, 1)], 1, 2, iso, "SELL_TO_OPEN")];
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [rows], { context: ctx }).record;
  const st = (n) => rec.orders[HEX(n)].stamp;
  assert.equal(st(1).view, "mixed"); assert.equal(st(2).view, "against"); assert.equal(st(3).view, "none");
  assert.equal(st(4).bias, 1, "a call debit spread bets up"); assert.equal(st(4).view, "with");
  assert.equal(st(5).bias, 1, "a sold put spread bets up");
  assert.deepEqual(Object.keys(st(1)).sort(), ["atIso", "bias", "engines", "topPicks", "view"], "directions and names only, no sizes or prices");
  const again = OT.ingestOrderHistory(rec, [rows], { context: OT.entryContext({ open: [] }) }).record;
  assert.deepEqual(again.orders[HEX(1)].stamp, st(1), "set once");
  assert.equal(OT.ingestOrderHistory(OT.emptyOwnerRecord(), [rows]).record.orders[HEX(1)].stamp, null, "no context, no stamp");
  const v = OT.ownerTradesView(rec, { nameOf: (k) => ENGINES[k]?.name || k });
  const a = v.open.find((t) => t.symbol === "AAA");
  assert.equal(a.stamp.engines[0].name, ENGINES.flow.name); assert.ok(OT.POSITION_ID_RE.test(a.id)); assert.equal(a.units, 1);
});
await ok("notes: checked, saved only to the Owner's own notes file, and a relabel moves a trade out of (or into) the stats", () => {
  const iso = (d) => `2026-11-2${d}T15:00:00.000Z`;
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[appStock(1, "AAA", "BUY", 10, 100, iso(0)), appStock(2, "AAA", "SELL", 10, 110, iso(2))]]).record;
  const id = OT.ownerTradesView(rec).closed[0].id;
  let doc = OT.readOwnerNotes(null);
  const bad = (note, re) => { const r = OT.applyOwnerNote(doc, { id, note }); assert.ok(r.error && re.test(r.error), JSON.stringify(r)); assert.equal(r.doc, doc); };
  bad({ placedBy: "Someone" }, /MiniMe or LilSean/); bad({ conviction: 6 }, /1 to 5/); bad({ stop: "-1" }, /price above 0/); bad({ label: "engine" }, /bad label/); bad({ journalId: "x" }, /journal/);
  assert.equal(OT.applyOwnerNote(doc, { id: "W1", note: {} }).status, 400, "only a trade id");
  const r = OT.applyOwnerNote(doc, { id, note: { placedBy: "LilSean", thesis: "  breakout‮  ", conviction: "4", stop: "95.5", target: "", setup: "breakout" } }, { by: "MiniMe", nowIso: iso(3) });
  assert.ok(r.save); doc = r.doc;
  assert.deepEqual(doc.trades[id], { placedBy: "LilSean", thesis: "breakout", conviction: 4, stop: 95.5, setup: "breakout", updatedIso: iso(3), updatedBy: "MiniMe" });
  assert.equal(OT.applyOwnerNote(doc, { id, note: { conviction: 4 } }).save, false, "no change, no save");
  let v = OT.ownerTradesView(rec, { notes: doc });
  assert.equal(v.closed[0].placedBy, "LilSean"); assert.equal(v.closed[0].notes.thesis, "breakout"); assert.equal(v.stats.closed, 1);
  doc = OT.applyOwnerNote(doc, { id, note: { label: "top-picks-match" } }).doc;
  v = OT.ownerTradesView(rec, { notes: doc });
  assert.equal(v.stats.closed, 0, "relabeled as an agent-placed Top Pick: out of the stats"); assert.equal(v.closed[0].scanLabel, "owner");
  doc = OT.applyOwnerNote(doc, { id, note: { label: "", placedBy: "", thesis: "", conviction: null, stop: "", setup: "" } }).doc;
  assert.equal(doc.trades[id], undefined, "clearing every field removes the trade's notes");
  assert.equal(OT.readOwnerNotes(Buffer.from("{bad")).version, 1);
  assert.ok(OT.OWNER_NOTES_KEY.startsWith("_stonks/owner-trades/"), "a raw private key, never published");
  const mirrorSrc = fs.readFileSync(path.join(ROOT, "lib/webull-mirror.mjs"), "utf8");
  assert.ok(!/notes\.json|OWNER_NOTES|applyOwnerNote/.test(mirrorSrc), "the mirror never reads or writes notes");
});
await ok("engines beside you: their closed Webull trades from real fills, Top Picks on its own row; the ledger is only read", () => {
  const since = "2026-11-19T12:00:00.000Z";
  const ledger = freeze({ trades: {
    a: { engine: "flow", symbol: "AAA", side: "call", structure: "long", fillPrice: 2, closeFillPrice: 3, closedQty: 2, fees: 1.2, fillIso: "2026-11-20T15:00:00Z", closeFillIso: "2026-11-22T15:00:00Z" },
    b: { engine: null, symbol: "BBB", side: "call", structure: "shares", fillPrice: 100, closeFillPrice: 90, closedQty: 10, fees: 0, fillIso: "2026-11-20T15:00:00Z", closeFillIso: "2026-11-21T15:00:00Z" },
    c: { engine: "flow", symbol: "AAA", side: "put", structure: "credit_vertical", fillPrice: 1.5, closeFillPrice: 0.5, closedQty: 1, fees: 0.5, fillIso: "2026-11-20T15:00:00Z", closeFillIso: "2026-11-24T15:00:00Z" },
    d: { engine: "flow", symbol: "AAA", side: "call", structure: "long", fillPrice: 2, closeFillPrice: 9, closedQty: 1, fees: 0, fillIso: "2026-11-10T15:00:00Z", closeFillIso: "2026-11-12T15:00:00Z" },
    e: { engine: "flow", symbol: "AAA", side: "call", structure: "long", fillPrice: 2, closeFillPrice: null, openQty: 1, fillIso: "2026-11-21T15:00:00Z" },
  } });
  const before = JSON.stringify(ledger);
  const cmp = OT.engineComparison(ledger, since, { nameOf: (k) => ENGINES[k]?.name || k });
  assert.equal(cmp.all.closed, 2, "closed before the record started, or still open: left out");
  assert.equal(cmp.all.totalUsd, r2((3 - 2) * 2 * 100 - 1.2 + (1.5 - 0.5) * 100 - 0.5), "a credit spread gains as it falls");
  const tp = cmp.rows.find((x) => x.key === "top-picks");
  assert.equal(tp.name, "Top Picks"); assert.equal(tp.totalUsd, -100);
  assert.equal(cmp.rows.find((x) => x.key === "flow").name, ENGINES.flow.name);
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(since), [[appStock(1, "AAA", "BUY", 1, 10, "2026-11-21T16:00:00.000Z")]]).record;
  const v = OT.ownerTradesView(rec, { ledger, nowIso: "2026-11-23T16:00:00.000Z", nameOf: (k) => ENGINES[k]?.name || k });
  assert.deepEqual(v.open[0].sameStock.map((x) => x.bias), [1, 1, 1], "the engine trades on the stock in your dates (a sold put spread bets up)");
  assert.equal(JSON.stringify(ledger), before, "the ledger is unchanged");
});
await ok("splits and journal: groups of your record; a linked entry, else nearby calls on the same stock and direction", () => {
  const d = (h) => new Date(Date.parse("2026-11-20T15:00:00.000Z") + h * 3600000).toISOString();
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[appStock(1, "AAA", "BUY", 10, 100, d(0)), appStock(2, "AAA", "SELL", 10, 110, d(30)),
    appOption(3, "BBB", "BUY", [leg("BBB", "BUY", "PUT", 50, 1)], 1, 2, d(1)), appOption(4, "BBB", "SELL", [leg("BBB", "SELL", "PUT", 50, 1)], 1, 1, d(200))]],
    { context: OT.entryContext({ open: [{ symbol: "AAA", side: "call", contract: {} }] }) }).record;
  const sp = Object.fromEntries(OT.ownerTradesView(rec).splits.map((x) => [x.name, x.closed]));
  assert.equal(sp.Shares, 1); assert.equal(sp.Options, 1); assert.equal(sp["Bet up"], 1); assert.equal(sp["Bet down"], 1);
  assert.equal(sp["With Mingstreet at entry"], 1); assert.equal(sp["Nothing open at entry"], 1); assert.equal(sp["Held under 5 days"], 1); assert.equal(sp["Held 5 to 20 days"], 1);
  const pos = OT.ownerTradesView(rec).closed.find((t) => t.symbol === "AAA");
  const j = { entries: [
    { id: "jabc123def0000a1", createdAt: d(-10), text: "AAA higher", call: { subject: "AAA", direction: "up" } },
    { id: "jabc123def0000a2", createdAt: d(-200), text: "too early", call: { subject: "AAA", direction: "up" } },
    { id: "jabc123def0000a3", createdAt: d(-5), text: "wrong way", call: { subject: "AAA", direction: "down" } },
  ] };
  assert.deepEqual(OT.journalMatches(j, pos, null).suggest.map((e) => e.id), ["jabc123def0000a1"]);
  assert.equal(OT.journalMatches(j, pos, "jabc123def0000a3").linked.id, "jabc123def0000a3", "a link wins");
  const viaUrl = { entries: [{ id: "jabc123def0000a4", createdAt: d(5), text: "x", evidence: [{ kind: "page", url: `/?tab=my-trades&trade=${pos.id}` }] }] };
  assert.equal(OT.journalMatches(viaUrl, pos, null).linked.id, "jabc123def0000a4", "the journal's page link to the trade links it");
});
await ok("book: your open trades are measured alone; the engine book, by engine and by stock are identical with or without them", async () => {
  const { computeBookExposure } = await import("../lib/mcp/book-tools.mjs");
  const { bookSizesReader } = await import("../lib/mcp/read-only-store.mjs");
  const now = Date.parse("2026-11-25T16:00:00Z"), exp = Math.round(now / 1000) + 30 * 86400;
  const dates = Array.from({ length: 80 }, (_, i) => new Date(now - (80 - i) * 86400000).toISOString().slice(0, 10));
  const wave = (k, amp) => dates.map((_, i) => Math.round(amp * Math.sin(i * k) + 10 * Math.cos(i * 0.7)));
  const files = freeze({
    "picks-accuracy.json": { builtAtIso: "2026-11-25T14:00:00Z", open: [] },
    "engines.json": { engines: [{ id: "rotation", open: [{ tradeId: "ROT-SPY-1", engine: "rotation", symbol: "SPY", side: "call", lastSpot: 600, contract: { structure: "shares", shares: 14 } }] },
      { id: "macro", open: [{ tradeId: "MAC-QQQ-2", engine: "macro", symbol: "QQQ", side: "put", lastSpot: 500, contract: { strike: 500, expiry: exp, qty: 1, iv: 0.25 } }] }] },
    "market-days.json": { dates, moves: { SPY: wave(0.9, 80), QQQ: wave(0.9, 110) } },
    "heatmap.json": { tickers: [{ t: "SPY", sp: 600 }, { t: "QQQ", sp: 500 }, { t: "AAA", sp: 50 }] },
    "rfr-history.json": { rate: 0.04 },
  });
  const read = async (k) => { if (!files[k]) throw new Error("missing"); return { payload: files[k] }; };
  const d = (h) => new Date(Date.parse("2026-11-24T15:00:00.000Z") + h * 3600000).toISOString();
  const rec = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[appStock(1, "AAA", "BUY", 100, 50, d(0)), appOption(2, "SPY", "BUY", [leg("SPY", "BUY", "PUT", 590, 2, "2026-12-24")], 2, 6, d(1)),
    appOption(3, "QQQ", "SELL", [leg("QQQ", "SELL", "PUT", 480, 1, "2026-12-24"), leg("QQQ", "BUY", "PUT", 470, 1, "2026-12-24")], 1, 2, d(2), "SELL_TO_OPEN")]]).record;
  const store = { get: async () => null, rawGet: async (k) => (k === OT.OWNER_TRADES_KEY ? Buffer.from(JSON.stringify(rec)) : null) };
  const ownerOpen = await bookSizesReader(store).ownerOpen();
  assert.equal(ownerOpen.length, 3);
  assert.ok(ownerOpen.every((r) => !("avgPrice" in r) && !("cashUsd" in r) && !("costUsd" in r)), "no price or cash leaves the reader");
  const plain = await computeBookExposure({ read, ownerOpen: null, nowMs: now });
  const both = await computeBookExposure({ read, ownerOpen, nowMs: now });
  assert.equal(plain.results.owner, undefined);
  for (const k of ["book", "by_engine", "by_stock", "left_out"]) assert.deepEqual(both.results[k], plain.results[k], `${k} is the same with or without your trades`);
  const o = both.results.owner;
  assert.equal(o.trades, 3);
  assert.equal(o.by_stock.find((x) => x.symbol === "AAA").net_delta_usd, 5000);
  const spy = o.by_stock.find((x) => x.symbol === "SPY");
  assert.ok(spy.net_delta_usd < 0 && spy.engines_net_delta_usd > 0 && spy.against_engines, "your SPY put against the engines' SPY shares");
  assert.ok(o.by_stock.find((x) => x.symbol === "QQQ").net_delta_usd > 0, "a sold put spread is long the stock");
  assert.ok(Number.isFinite(o.decay_per_day_usd) && Number.isFinite(o.bad_day_1_in_20_usd));
  const prev = process.env.OWNER_TRADES; process.env.OWNER_TRADES = "0";
  try { assert.equal(await bookSizesReader(store).ownerOpen(), null, "switched off: no owner block"); } finally { if (prev == null) delete process.env.OWNER_TRADES; else process.env.OWNER_TRADES = prev; }
});
await ok("audit fixes: partial closes and expiry settlements are not priced; ids survive a fill; bad notes files are never overwritten; the book is fenced", async () => {
  const since = "2026-11-19T12:00:00.000Z";
  const cmp = OT.engineComparison({ trades: {
    p: { engine: "flow", symbol: "AAA", structure: "long", fillPrice: 2, closeFillPrice: 3, filledQty: 4, closedQty: 1, openQty: 3, fees: 3, fillIso: "2026-11-20T15:00:00Z", closeFillIso: "2026-11-21T15:00:00Z" },
    s: { engine: "flow", symbol: "AAA", structure: "long", fillPrice: 3, filledQty: 2, closedQty: 0, settledQty: 2, openQty: 0, state: "settled", fillIso: "2026-11-20T15:00:00Z", flatSinceIso: "2026-11-22T21:00:00Z" },
  } }, since);
  assert.equal(cmp.all, null, "a partly closed trade is still open"); assert.equal(cmp.settledUnpriced, 1, "a settled trade is counted apart, never priced");
  // The same opening order seen part filled, then filled later: one id.
  const part = appStock(1, "AAA", "BUY", 10, 100, "2026-11-20T15:00:00.000Z", "PARTIAL_FILLED", 4);
  const r1 = OT.ingestOrderHistory(OT.emptyOwnerRecord(), [[part]]).record;
  const full = appStock(1, "AAA", "BUY", 10, 100, "2026-11-20T17:30:00.000Z");
  const r2_ = OT.ingestOrderHistory(r1, [[full]]).record;
  assert.equal(OT.ownerPositions(r1).open[0].id, OT.ownerPositions(r2_).open[0].id, "the id hangs on the order, not its fill time");
  const badNotes = OT.readOwnerNotes(Buffer.from("{oops"));
  assert.equal(badNotes.unreadable, true);
  assert.equal(OT.applyOwnerNote(badNotes, { id: OT.ownerPositions(r1).open[0].id, note: { thesis: "x" } }).status, 503, "an unreadable notes file is not overwritten");
  assert.equal(OT.readOwnerNotes(null).unreadable, undefined, "no file yet is just empty");
  const proto = OT.entryContext({ open: [{ symbol: "constructor", side: "call", contract: {} }, { symbol: "__proto__", side: "put", contract: {} }] });
  assert.equal(OT.entryStamp({ symbol: "toString", instrument: "EQUITY", side: "BUY", legs: [] }, proto).view, "none", "odd symbols never break the scan");
  const { computeBookExposure } = await import("../lib/mcp/book-tools.mjs");
  const files = { "picks-accuracy.json": { open: [] }, "engines.json": { engines: [{ id: "rotation", open: [{ tradeId: "ROT-SPY-1", engine: "rotation", symbol: "SPY", side: "call", lastSpot: 600, contract: { structure: "shares", shares: 3 } }] }] }, "heatmap.json": { tickers: [{ t: "SPY", sp: 600 }] } };
  const read = async (k) => { if (!files[k]) throw new Error("missing"); return { payload: files[k] }; };
  const evil = [{ id: "p0000000000000000", symbol: "SPY", instrument: "OPTION", units: 1, legs: [{ expiry: "2026-12-24", strike: 590, side: "BUY", get type() { throw new Error("bad"); } }] }];
  const plain = await computeBookExposure({ read, nowMs: Date.parse("2026-11-25T16:00:00Z") });
  const fenced = await computeBookExposure({ read, ownerOpen: evil, nowMs: Date.parse("2026-11-25T16:00:00Z") });
  assert.deepEqual(fenced.results.book, plain.results.book); assert.equal(fenced.results.owner, undefined);
  assert.ok(fenced.warnings.some((w) => w.startsWith("OWNER_BLOCK_FAILED")), "a bad Owner row drops only the Owner block");
  const api = fs.readFileSync(path.join(ROOT, "api/auth/[action].js"), "utf8");
  assert.match(api, /projectWebullLedger\(rawLedger/, "the engines beside you follow the Webull track record resets");
  assert.match(api, /notesBuf === NOTES_FAILED \? \{ version: 1, trades: \{\}, unreadable: true \}/, "a failed notes read turns Save off");
  assert.equal(OT.ownerTradesView(OT.emptyOwnerRecord(), { notes: badNotes }).notesUnreadable, true);
});
await ok("page wiring: notes are an Owner-only, same-origin POST under their own lease; the mirror run stamps new orders", () => {
  const api = fs.readFileSync(path.join(ROOT, "api/auth/[action].js"), "utf8");
  const route = api.slice(api.indexOf("async function ownerTradesRoute"), api.indexOf("// --- Intuition journal"));
  assert.match(route, /session\.tr !== true \|\| session\.tp !== true/); assert.match(route, /req\.method === "POST" && !isSameOriginRequest\(req\)/);
  assert.match(route, /withLease\(ot\.OWNER_NOTES_LEASE/); assert.match(route, /rawPut\(ot\.OWNER_NOTES_KEY/);
  assert.ok(!/rawPut\(ot\.OWNER_TRADES_KEY|webull-paper-ledger\.json", JSON|store\.put\(/.test(route), "the page never writes the record or the ledger");
  assert.match(api, /context: ot\.entryContext\(acc, /);
  assert.notEqual(OT.OWNER_NOTES_LEASE, "webull-paper", "never the mirror's lease");
});

// --- 5. Isolation and wiring -----------------------------------------------------
await ok("isolation: no engine, record or metric code reads the Owner's trades", () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  // lib/mcp/read-only-store.mjs: the Owner-only get_book_exposure reader,
  // which hands the Owner's open trades to their own `owner` block only.
  // lib/data-archive.mjs (2026-12-04): copies the record's bytes into the
  // private daily backup bundle and nothing else (checked below).
  const allowed = new Set(["lib/owner-trades.mjs", "lib/webull-mirror.mjs", "api/auth/[action].js", "scripts/owner-trades-smoke.mjs", "scripts/owner-trades-browser.mjs", "scripts/webull-owner-orders-smoke.mjs", "scripts/render/owner-trades-client.mjs",
    "lib/mcp/read-only-store.mjs", "lib/data-archive.mjs"]);
  const archiveSrc = fs.readFileSync(path.join(ROOT, "lib/data-archive.mjs"), "utf8");
  assert.ok(!/owner-trades\.mjs|\/engines\/|engines-|picks-accuracy\.mjs/.test(archiveSrc.split("\n").filter((l) => /^\s*import\b/.test(l)).join("\n")), "the archive imports no Owner-trades, engine or record code");
  const readers = [...walk(path.join(ROOT, "lib")), ...walk(path.join(ROOT, "api")), ...walk(path.join(ROOT, "scripts"))]
    .filter((f) => /\.(m?js)$/.test(f) && /(from\s+|import\()\s*["'][^"']*owner-trades\.mjs["']|_stonks\/owner-trades\//.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(ROOT, f));
  for (const f of readers) assert.ok(allowed.has(f), `${f} reads the Owner's trades`);
  // The mirror uses it only to read Owner groups (no record, no store).
  const mirrorSrc = fs.readFileSync(path.join(ROOT, "lib/webull-mirror.mjs"), "utf8");
  assert.match(mirrorSrc, /import \{ ownerGroupBindings, ownerPnlAtMarks \} from "\.\/owner-trades\.mjs";/);
  assert.ok(!/OWNER_TRADES_KEY|scanOwnerOrders|ownerTradesView/.test(mirrorSrc));
  const libSrc = fs.readFileSync(path.join(ROOT, "lib/owner-trades.mjs"), "utf8");
  assert.ok(!/^import /m.test(libSrc), "lib/owner-trades.mjs imports nothing");
});
// --- The Owner's P/L kept out of the engines' account value (2026-12-07) ---
const pnlRecord = () => OT.ingestOrderHistory(OT.emptyOwnerRecord("2026-11-30T00:00:00.000Z"), [[
  appStock(1, "OWN", "BUY", 100, 50, "2026-12-07T15:00:00.000Z"),
  appStock(2, "SLD", "BUY", 10, 20, "2026-12-07T15:01:00.000Z"), appStock(3, "SLD", "SELL", 10, 25, "2026-12-07T15:30:00.000Z"),
  appOption(4, "PUT1", "BUY", [leg("PUT1", "BUY", "PUT", 100, 2)], 2, 4, "2026-12-07T15:02:00.000Z"),
  appOption(5, "SPR", "BUY", [leg("SPR", "BUY", "PUT", 50, 1), leg("SPR", "SELL", "PUT", 40, 1)], 1, 3, "2026-12-07T15:03:00.000Z"),
]]).record;
await ok("owner P/L: closed trades, open trades at Webull's prices, fees in; a missing price counts at cost", () => {
  const parts = OT.ownerPnlParts(pnlRecord());
  // Closed SLD: +50. Open cash: OWN -5,000; PUT1 -800 - 0.06 fee; SPR -300 - 0.06.
  assert.equal(parts.cashUsd, r2(50 - 5000 - 800.06 - 300.06)); assert.equal(parts.open.length, 3);
  const marks = { equities: { OWN: 60 }, options: { [`PUT1|${EXP_YMD}|PUT|100`]: 5, [`SPR|${EXP_YMD}|PUT|50`]: 6, [`SPR|${EXP_YMD}|PUT|40`]: 2 } };
  const at = OT.ownerPnlAtMarks(parts, marks);
  // 50 + 1,000 (OWN) + 199.94 (PUT1) + 99.94 (SPR worth 4 x 100).
  assert.deepEqual(at, { pnlUsd: r2(50 + 1000 + 199.94 + 99.94), priced: 3, unpriced: 0 });
  // A leg without a price: that trade counts at its cost (P/L 0), never a guess.
  const missing = OT.ownerPnlAtMarks(parts, { ...marks, options: { [`PUT1|${EXP_YMD}|PUT|100`]: 5 } });
  assert.deepEqual(missing, { pnlUsd: r2(50 + 1000 + 199.94), priced: 2, unpriced: 1 });
  // A put that expired worthless is priced at 0, a real loss.
  assert.equal(OT.ownerPnlAtMarks(parts, { ...marks, options: { ...marks.options, [`PUT1|${EXP_YMD}|PUT|100`]: 0 } }).pnlUsd, r2(50 + 1000 - 800.06 + 99.94));
  assert.equal(OT.ownerPnlAtMarks(parts, null).pnlUsd, 50, "no prices at all: realized only");
  assert.equal(OT.ownerPnlParts({ unreadable: true }), null); assert.equal(OT.ownerPnlAtMarks(null, marks), null);
});
await ok("owner P/L: Webull's positions reply gives the prices (single legs, OCC groups, stock); never throws", () => {
  const reply = [
    { instrument_type: "EQUITY", symbol: "OWN", quantity: "100", last_price: "60.00" },
    // As the 2026-12-07 account pull: the leg's symbol is the stock.
    { instrument_type: "OPTION", symbol: "PUT1", quantity: "6", last_price: "5.10", legs: [{ symbol: "PUT1", instrument_type: "OPTION", last_price: "5.10", option_type: "PUT", option_expire_date: EXP_YMD, option_exercise_price: "100" }] },
    { instrument_type: "OPTION", symbol: "SPR", position_id: "G1", quantity: "1", legs: [{ symbol: "SPR270115P00050000", last_price: "6" }, { symbol: "SPR270115P00040000", last_price: "2" }] },
    { instrument_type: "OPTION", symbol: "BAD", legs: [{ symbol: "BAD", last_price: "1" }] },
  ];
  assert.deepEqual(positionMarks(reply), { equities: { OWN: 60 }, options: { [`PUT1|${EXP_YMD}|PUT|100`]: 5.1, [`SPR|${EXP_YMD}|PUT|50`]: 6, [`SPR|${EXP_YMD}|PUT|40`]: 2 } });
  assert.deepEqual(positionMarks({ data: reply.slice(0, 1) }).equities, { OWN: 60 });
  assert.equal(positionMarks({}), null); assert.equal(positionMarks(null), null);
});
await ok("owner P/L: the engines and Top Picks size from the account value less the Owner's P/L; the switch puts it back", async () => {
  const wb = fakeWebull(), s = shr("technicals", "AAPL", 20);
  let { acc, ledger } = await placeStock(wb, s);
  wb.ownerStock = { OWN: 100 }; wb.history = [appStock(1, "OWN", "BUY", 100, 50, new Date(T0 + 4 * MIN).toISOString())];
  const base = wb.positions;
  wb.positions = async function () { return (await base.call(this)).map((r) => (r.symbol === "OWN" ? { ...r, last_price: "60" } : r)); };
  wb.balance = async () => ({ total_asset_currency: "USD", total_net_liquidation_value: "10001000", account_currency_assets: [{ currency: "USD", cash_balance: "9000000" }] });
  const { owner, record } = await sleeveOf(wb, ledger, T0 + 6 * MIN);
  const sizing = { ...SIZING, nav: { on: true, scale: 1 } };
  const parts = OT.ownerPnlParts(record);
  const placedBefore = wb.placed.length;
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 6 * MIN, owner, sizing, ownerNav: { on: true, parts } }));
  assert.equal(ledger.account.nav, 10001000);
  assert.equal(ledger.account.ownerPnlUsd, 1000); assert.equal(ledger.account.ownerPnlFrom, "marks");
  assert.equal(ledger.account.engineNav, 10000000, "the Owner's +$1,000 is taken out"); assert.equal(ledger.account.navLessOwner, true);
  assert.equal(wb.placed.length, placedBefore, "no order from it"); assert.equal(ledger.trades[s.tradeId].openQty, 20);
  const n = navForMirror(ledger, { on: true }, T0 + 7 * MIN);
  assert.equal(n.nav, 10000000);
  // Same engine sizing whether the Owner is up $1,000 or down $500,000.
  const loser = structuredClone(ledger); loser.account = { ...loser.account, nav: 9500000, ownerPnlUsd: -500000, engineNav: 10000000 };
  assert.deepEqual(navMirrorSizing({ ...sizing, riskUsd: 2000 }, ledger, T0 + 7 * MIN), navMirrorSizing({ ...sizing, riskUsd: 2000 }, loser, T0 + 7 * MIN));
  // Switch off: back to the whole account at the next run, before any balance read.
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger, nowMs: T0 + 8 * MIN, owner, sizing, ownerNav: { on: false, parts } }));
  assert.equal(ledger.account.engineNav, ledger.account.nav); assert.equal(ledger.account.navLessOwner, false);
  // An Owner loss bigger than the account floor allows is not used.
  for (const [i, cashUsd] of [20000000, -20000000].entries()) {
  const huge = { cashUsd, open: [] };
  const L2 = structuredClone(ledger); delete L2.account;
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: L2, nowMs: T0 + (9 + 30 * i) * MIN, owner, sizing, ownerNav: { on: true, parts: huge } }));
  assert.equal(ledger.account.engineNav, ledger.account.nav, "out of range: the whole account");
  }
  // No Owner record: the whole account, as before.
  const L3 = structuredClone(ledger); delete L3.account;
  ({ ledger } = await run({ client: wb, accountId: "PAPER1", acc: acc(), ledger: L3, nowMs: T0 + 90 * MIN, owner, sizing, ownerNav: { on: true, parts: null } }));
  assert.equal(ledger.account.engineNav, ledger.account.nav); assert.equal(ledger.account.navLessOwner, false);
});
await ok("switch: NAV_WITHOUT_OWNER is a Live site switch (on by default) and the bake reads engineNav", () => {
  const def = ownerSettingDef("NAV_WITHOUT_OWNER");
  assert.ok(def); assert.equal(def.tab, "Live site"); assert.equal(def.default, true);
  assert.deepEqual(runtimeEnvOverrides({ values: { NAV_WITHOUT_OWNER: false } }), { NAV_WITHOUT_OWNER: "0" });
  const api = fs.readFileSync(path.join(ROOT, "api/auth/[action].js"), "utf8");
  assert.match(api, /"NAV_WITHOUT_OWNER",/); assert.match(api, /ownerNav: \{ on: envOn\(process\.env\.NAV_WITHOUT_OWNER\), parts: ownerParts \}/);
  const build = fs.readFileSync(path.join(ROOT, "scripts/build.mjs"), "utf8");
  assert.match(build, /a\.engineNav != null/, "the per-engine sizing reads the engine value");
});
await ok("switch: OWNER_TRADES is a Live site switch that can only turn it off", () => {
  const def = ownerSettingDef("OWNER_TRADES");
  assert.ok(def); assert.equal(def.tab, "Live site"); assert.equal(def.default, true);
  assert.deepEqual(runtimeEnvOverrides({ values: { OWNER_TRADES: false } }), { OWNER_TRADES: "0" });
  assert.deepEqual(runtimeEnvOverrides({ values: { OWNER_TRADES: true } }), {});
  const api = fs.readFileSync(path.join(ROOT, "api/auth/[action].js"), "utf8");
  assert.match(api, /"OWNER_TRADES",/); assert.match(api, /envOn\(process\.env\.OWNER_TRADES\)/);
  assert.match(api, /case "owner-trades":/);
  assert.ok(OT.OWNER_TRADES_KEY.startsWith("_stonks/owner-trades/"), "a raw private key, never published");
});

console.log(`owner trades: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
