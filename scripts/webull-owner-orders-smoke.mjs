#!/usr/bin/env node
// The Owner's open sell orders before an engine's sale (2026-12-24, Owner
// Settings WEBULL_OWNER_ORDERS, docs/webull-paper-controls.md).
//   node scripts/webull-owner-orders-smoke.mjs
// Offline: a pretend Webull that sets aside what an open sell order covers and
// refuses a sale of the rest, as the paper account does. No network, no store,
// never a real or paper order. The two rules under every scenario: the Owner's
// orders are never changed or cancelled, and they never hold an engine's buys
// or move its numbers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runWebullMirror, handOrderReads, emptyLedger, clientOrderId, saleReviewOnly, saleWasBlocked, ledgerToTestTrades, ledgerToFillRows, describeReviewKinds, SALE_REFUSALS_PER_DAY, OWNER_ORDER_NOTE } from "../lib/webull-mirror.mjs";
import * as OT from "../lib/owner-trades.mjs";
import { webullPopOutcomes } from "../lib/trade-pop.mjs";
import { webullAnalyticsFactory } from "../lib/webull-analytics.mjs";
import { webullSettleMap } from "../lib/engines/webull-settle.mjs";
import { ownerSettingDef, runtimeEnvOverrides } from "../lib/owner-settings.mjs";
import { ENGINES } from "../lib/engines/config.mjs";

let passed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log(`ok - ${name}`); } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };

const ACCOUNT = "PAPER", EXP = Date.UTC(2027, 0, 15) / 1000, EXP_YMD = "2027-01-15";
const T0 = "2026-12-15T15:10:00Z", D = (h) => `2026-12-16T${h}:00Z`, D2 = (h) => `2026-12-17T${h}:00Z`, D3 = (h) => `2026-12-18T${h}:00Z`;
const KEY = `AAA|${EXP_YMD}|CALL|100`;
const opt = (engine, symbol, qty, o = {}) => ({ engine, tag: ENGINES[engine].tag, tradeId: `${ENGINES[engine].tag}:${symbol}-C-${o.id || 1}`, symbol, side: "call", entryDate: T0,
  contract: { structure: "long", optionType: "call", strike: 100, expiry: EXP, mid: 5, qty }, optionPnlPct: 0, ...o });
const shr = (engine, symbol, shares, o = {}) => opt(engine, symbol, 1, { tradeId: `${ENGINES[engine].tag}:${symbol}-S-1`, contract: { structure: "shares", optionType: "call", shares, mid: 100 }, ...o });
const sold = (e, iso = D("15:10"), o = {}) => ({ ...e, exitDate: iso, status: "rotate", exitMid: e.contract.mid, optionPnlPct: 8, ...o });
const EXEC = { exitChase: true, restingStops: true, handCloses: true, saleHold: true };
const legKey = (l) => `${l.symbol}|${l.option_expire_date}|${l.option_type}|${Number(l.strike_price)}`;

// The pretend Webull. `list` / `detail` / `history` = false makes that read fail.
function world({ on = true } = {}) {
  const orders = new Map(), sent = [], cancelled = [], reads = { openOrders: 0, detail: 0, hand: 0, files: 0 };
  const w = { orders, sent, cancelled, reads, ledger: null, record: OT.emptyOwnerRecord("2026-12-14T15:00:00Z"), list: true, detail: true, history: true, now: null, refuseAll: null, pages: 1, hideOwner: false, last: "0.02", lost: null };
  const working = (o) => ["SUBMITTED", "PARTIAL_FILLED"].includes(o.status);
  const mine = (id) => id.startsWith("hand-");
  // How many of a holding an order moves (+ bought, - sold), by contract or symbol.
  const moves = (b, q) => b.instrument_type === "EQUITY" ? [[b.symbol, b.side === "BUY" ? q : -q]] : b.legs.map((l) => [legKey(l), l.side === "BUY" ? q : -q]);
  const holdings = () => { const net = new Map(); for (const o of orders.values()) for (const [k, q] of moves(o.body, o.filled)) net.set(k, (net.get(k) || 0) + q); return net; };
  // Set aside by open sells; orders of one group sell the same holding once.
  const setAside = (k) => { const by = new Map(); for (const [id, o] of orders) if (working(o)) for (const [x, q] of moves(o.body, Number(o.body.quantity) - o.filled)) if (x === k && q < 0) { const g = o.group || id; by.set(g, Math.max(by.get(g) || 0, -q)); } return [...by.values()].reduce((a, b) => a + b, 0); };
  const raw = (id, o) => ({ client_order_id: id, order_id: `W${id}`, symbol: o.body.symbol || o.body.legs[0].symbol, instrument_type: o.body.instrument_type, status: o.status, side: o.body.side, position_intent: o.intent || null,
    total_quantity: String(o.body.quantity), filled_quantity: String(o.filled), filled_price: o.px ?? null, filled_time_at: o.at ?? null, place_time_at: o.placed, limit_price: o.body.limit_price ?? null, legs: o.body.legs });
  const groupsOf = (keep) => { const by = new Map(); for (const [id, o] of orders) if (keep(id, o)) { const g = o.group || id; if (!by.has(g)) by.set(g, { client_combo_order_id: g, combo_type: o.group ? "OCO" : "NORMAL", orders: [] }); by.get(g).orders.push(raw(id, o)); } return [...by.values()]; };
  const down = () => { throw Object.assign(new Error("Webull is busy"), { status: 503 }); };
  w.client = {
    accountList: async () => [{ account_id: ACCOUNT }],
    balance: async () => ({ total_cash_balance: "1000000", account_currency_assets: [{ currency: "USD", cash_balance: "1000000", option_buying_power: "1000000", net_liquidation_value: "10000000" }] }),
    previewOrder: async () => ({ estimated_transaction_fee: "0.50" }),
    positions: async () => [...holdings()].filter(([, q]) => q).map(([k, q]) => {
      const [symbol, e, type, strike] = k.split("|");
      return e ? { instrument_type: "OPTION", position_id: `P|${k}`, option_strategy: "SINGLE", symbol, quantity: q, last_price: w.last, legs: [{ leg_id: `L|${k}`, symbol, option_expire_date: e, option_type: type, strike_price: strike, quantity: q }] } : { instrument_type: "EQUITY", symbol, quantity: String(q) };
    }),
    placeOrder: async (_, [b]) => {
      if (w.lost) throw Object.assign(new Error("no answer"), { status: w.lost });
      assert.ok(!mine(b.client_order_id)); sent.push({ s: b.symbol || b.legs[0].symbol, side: b.side, type: b.order_type, qty: Number(b.quantity), at: w.now });
      if (w.refuseAll && b.side === "SELL") throw Object.assign(new Error(w.refuseAll), { status: 417, code: "TEST_REFUSED" });
      for (const [k, q] of moves(b, Number(b.quantity))) if (q < 0 && b.side === "SELL" && (holdings().get(k) || 0) - setAside(k) < -q)
        throw Object.assign(new Error("Webull /trading/orders/place: The order would reverse the position"), { status: 417, code: "OPENAPI_ORDER_NOT_SUPPORT_REVERSE_OPTION" });
      orders.set(b.client_order_id, { body: b, status: "SUBMITTED", filled: 0, placed: w.now });
    },
    orderDetail: async (_, id) => { reads.detail++; if (mine(id)) reads.hand++; const o = orders.get(id); if (mine(id) && !w.detail) down(); if (!o) throw Object.assign(new Error("order not found"), { status: 404 }); return { orders: [raw(id, o)] }; },
    cancelOrder: async (_, id) => { assert.ok(!mine(id), "an Owner order is never cancelled"); cancelled.push(id); orders.get(id).status = "CANCELLED"; },
    openOrders: async (_, q = {}) => {
      reads.openOrders++; if (!w.list) down();
      const all = groupsOf((id, o) => working(o) && !(w.hideOwner && mine(id))), size = Math.max(1, Math.ceil(all.length / w.pages)), p = Number(q.pagination_key || 0);
      return { data: all.slice(p * size, (p + 1) * size), pagination_key: (p + 1) * size < all.length ? String(p + 1) : null };
    },
    orderHistory: async (_, q) => { if (!w.history) down(); return { data: groupsOf((id, o) => Date.parse(o.placed) >= Date.parse(q.start_time) && Date.parse(o.placed) <= Date.parse(q.end_time)), pagination_key: null }; },
  };
  Object.assign(w, {
    // An order the Owner places in Webull's own app.
    hand(id, body, o = {}) { orders.set(`hand-${id}`, { body: { quantity: String(body.quantity), ...body, ...(body.instrument_type === "OPTION" ? { legs: body.legs.map((l) => ({ ...l, quantity: String(body.quantity) })) } : {}) }, status: "SUBMITTED", filled: 0, placed: T0, ...o }); return orders.get(`hand-${id}`); },
    handOpt(id, side, quantity, o = {}) { return w.hand(id, { instrument_type: "OPTION", side, quantity, limit_price: "12", legs: [{ side, symbol: "AAA", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: "100" }] }, { intent: side === "BUY" ? "BUY_TO_OPEN" : "SELL_TO_CLOSE", ...o }); },
    handShares(id, side, quantity, o = {}) { return w.hand(id, { instrument_type: "EQUITY", symbol: "SSS", side, quantity, limit_price: "120" }, o); },
    fillOf(o, iso, n = null, px = null) { o.filled = n ?? Number(o.body.quantity); o.status = o.filled === Number(o.body.quantity) ? "FILLED" : "PARTIAL_FILLED"; o.px = px ?? o.body.limit_price ?? "5"; o.at = iso; },
    fillMirror(iso) { for (const [id, o] of orders) if (!mine(id) && o.status === "SUBMITTED" && o.body.order_type !== "STOP_LOSS") w.fillOf(o, iso); },
    sells: (s = "AAA") => sent.filter((x) => x.side === "SELL" && x.s === s && x.type !== "STOP_LOSS").length,
    buys: (s) => sent.filter((x) => x.side === "BUY" && x.s === s).length,
    of: (e) => w.ledger.trades[e.tradeId],
    // One run the way api/auth/[action].js does it: the hand-trades scan, the
    // reader, the mirror, then what the reader found out goes in the record.
    async run(iso, open, closed = [], extra = {}) {
      w.now = iso; const nowMs = Date.parse(iso);
      w.ledger ||= emptyLedger();
      const reads = on ? handOrderReads(w.client, w.ledger, { now: () => nowMs }) : null;
      const scan = await OT.scanOwnerOrders({ client: w.client, accountId: ACCOUNT, record: w.record, ledger: w.ledger, nowMs, clock: () => 0, follow: reads }); w.record = scan.record;
      const reader = on ? OT.ownerSellReader({ accountId: ACCOUNT, record: w.record }) : null;
      const before = JSON.stringify([...orders].filter(([id]) => mine(id)));
      const r = await runWebullMirror({ client: w.client, accountId: ACCOUNT, acc: { builtAtIso: iso, open, closed }, ledger: w.ledger, nowMs, checkpoint: async () => {}, clock: () => 0, pause: async () => {}, execution: EXEC,
        sizing: { quantities: true, shares: true, stockMinUsd: 0, stockMaxUsd: 1e12, sharesGoLiveIso: "2026-11-19T00:00:00Z" }, owner: OT.sleeveForMirror(w.record, w.ledger), ownerSells: reader,
        quoteFn: async (t) => { const m = t.engineExitPrice || t.engineEntryPrice; return { bid: m - 0.05, ask: m + 0.05, spot: m }; }, ...extra });
      assert.equal(JSON.stringify([...orders].filter(([id]) => mine(id))), before, "no Owner order was touched");
      w.ledger = JSON.parse(JSON.stringify(r.ledger));
      const found = reader?.updates() || []; w.record = OT.noteOwnerExpiries(w.record, r.marks, nowMs, await OT.expiryCloses(w.record, r.marks, nowMs, async (x) => { w.reads.files++; if (w.files === "down") throw new Error("store"); return w.files?.[x] ?? null; })); if (found.length) w.record = OT.applyOrderUpdates(w.record, found, iso);
      if (reads && !r.summary.skipped) w.record = (await OT.followOldOrders({ client: reads.client, accountId: ACCOUNT, record: w.record, ledger: w.ledger, nowMs, list: false, spare: reads.left, clock: () => 0 })).record;
      w.record = JSON.parse(JSON.stringify(w.record));
      return r.summary;
    },
  });
  return w;
}
const FLO = opt("flow", "AAA", 4);
// Made-up counts: an engine holds 4 of a
// contract, the Owner then bought 90 of it by hand, and one open sell order of
// the Owner's covers all 94.
async function shared({ on = true, order = 94, ...o } = {}) {
  const w = world({ on });
  await w.run("2026-12-15T15:12:00Z", [FLO]); w.fillMirror("2026-12-15T15:12:05Z"); await w.run("2026-12-15T15:15:00Z", [FLO]);
  w.fillOf(w.handOpt("buy", "BUY", 90, { placed: "2026-12-15T15:30:00Z" }), "2026-12-15T15:30:30Z", null, "4.9");
  assert.equal(w.of(FLO).state, "open", w.of(FLO).note); assert.equal(w.of(FLO).openQty, 4);
  if (order) w.tp = w.handOpt("tp", "SELL", order, { placed: "2026-12-15T16:00:00Z", ...o });
  await w.run("2026-12-15T16:03:00Z", [FLO]);
  return w;
}
const resize = (o, n) => { o.body.quantity = String(n); for (const l of o.body.legs || []) l.quantity = String(n); };
const isHeld = (w, e = FLO) => { const t = w.of(e); assert.ok(t.ownerOrderHold, "held"); assert.ok(t.note.startsWith(OWNER_ORDER_NOTE), t.note); assert.equal(!!t.needsReview, false); return t; };

await ok("one order that covers the engine's contracts too: nothing is sent, the page says why, no review", async () => {
  const w = await shared(), s = await w.run(D("15:12"), [], [sold(FLO)]), t = isHeld(w);
  assert.equal(w.sells(), 0); assert.equal(s.heldByOwnerOrder, 1); assert.equal(s.alerts, 0, JSON.stringify(s)); assert.equal(s.errors, 0); assert.equal(s.followUpNeeded, false);
  assert.equal(t.note, "Not sold yet: your own open sell order at Webull holds these contracts, so the site's 4 can't be sold. Lower your order to the number you bought yourself, or cancel it, and the site sells at its next run. They expire 2027-01-15.");
  assert.equal(w.ledger.reconciliation.status, "matched");
  assert.deepEqual(w.ledger.reconciliation.ownerAlerts, [`AAA: ${t.note}`]); assert.ok(`AAA: ${t.note}`.length <= 320, "fits the My trades alert");
  const row = ledgerToTestTrades(w.ledger).find((x) => x.tradeId === FLO.tradeId); assert.equal(row.note, t.note, "the Engines page's Notes column"); assert.equal(row.saleWaits, true);
  for (const h of ["15:15", "18:39", "20:51"]) await w.run(D(h), [], [sold(FLO)], h === "20:51" ? { endOfDayOnly: true } : {});
  await w.run(D("21:00"), [], [sold(FLO)], { endOfDayOnly: true }); await w.run(D2("15:12"), [], [sold(FLO)]);
  isHeld(w); assert.equal(w.sells(), 0, "still nothing sent the next day");
  assert.ok(w.reads.openOrders <= 12, `two list reads a run at most, one to follow the order and one before the sale (${w.reads.openOrders})`);
});

await ok("the Owner lowers the order to their own count: the next run sells, whatever was refused before", async () => {
  const w = await shared(); await w.run(D("15:12"), [], [sold(FLO)]); isHeld(w);
  resize(w.tp, 90);
  await w.run(D("15:15"), [], [sold(FLO)]); assert.equal(w.sells(), 1); assert.equal(w.sent.at(-1).qty, 4); assert.equal(w.of(FLO).ownerOrderHold, null); assert.ok(!String(w.of(FLO).note || "").startsWith(OWNER_ORDER_NOTE));
  w.fillMirror(D("15:15")); const s = await w.run(D("15:18"), [], [sold(FLO)]), t = w.of(FLO);
  assert.equal(t.state, "closed"); assert.equal(s.alerts, 0); assert.equal(w.ledger.reconciliation.ownerAlerts, undefined); assert.equal(w.ledger.reconciliation.status, "matched");
});

await ok("the Owner cancels the order: the next run sells", async () => {
  const w = await shared(); await w.run(D("15:12"), [], [sold(FLO)]); w.tp.status = "CANCELLED";
  await w.run(D("15:15"), [], [sold(FLO)]); assert.equal(w.sells(), 1);
});

await ok("an order for the Owner's own count holds nothing, and the sale is untouched by the check", async () => {
  const w = await shared({ order: 90 }); await w.run(D("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1); w.fillMirror(D("15:12")); await w.run(D("15:15"), [], [sold(FLO)]);
  const t = w.of(FLO); assert.equal(t.state, "closed"); assert.equal(saleWasBlocked(t), false); assert.equal(t.paperPnlPct != null, true, "a normal sale keeps its paper result");
  assert.equal(webullPopOutcomes(w.ledger)[FLO.tradeId].pnl, t.paperPnlPct); assert.equal(OT.mirrorClosedTrades(w.ledger, "2026-12-01T00:00:00Z").length, 1);
});

await ok("a sale that was held up shows its price but no paper result, and no average moves", async () => {
  const w = await shared(); await w.run(D("15:12"), [], [sold(FLO)]); w.tp.status = "CANCELLED"; await w.run(D("15:15"), [], [sold(FLO)]); w.fillMirror(D("15:15")); await w.run(D("15:18"), [], [sold(FLO)]);
  const t = w.of(FLO), row = ledgerToTestTrades(w.ledger).find((x) => x.tradeId === FLO.tradeId), A = webullAnalyticsFactory();
  assert.equal(t.state, "closed"); assert.ok(t.closeFillPrice > 0); assert.equal(t.paperPnlPct, null); assert.equal(row.paperPnlPct, null); assert.equal(row.saleBlocked, true); assert.ok(row.closeFillPrice > 0); assert.equal(row.enginePnlPct, 8, "the engine's own result stays");
  assert.ok(row.labels.includes("Sale held up by your own open order at Webull; paper result not counted"), row.labels.join());
  assert.equal(ledgerToFillRows(w.ledger).find((x) => x.trade_id === FLO.tradeId).your_pnl_pct, null);
  assert.equal(webullPopOutcomes(w.ledger)[FLO.tradeId], undefined); assert.equal(A.isClosed(row), false);
  assert.equal(OT.mirrorClosedTrades(w.ledger, "2026-12-01T00:00:00Z").length, 0, "not in the engines beside you");
  assert.equal(webullSettleMap(w.ledger, Date.parse(D3("15:00"))).has(FLO.tradeId), false, "nothing is settled on the engine's record");
});

await ok("an engine's buys carry on: the same stock, the same day", async () => {
  const w = await shared(); await w.run(D("15:12"), [], [sold(FLO)]); isHeld(w);
  const again = opt("technicals", "AAA", 2, { id: 2, entryDate: D("16:00"), contract: { ...FLO.contract, strike: 110, qty: 2 } }), other = opt("macro", "BBB", 2, { entryDate: D("16:00") });
  const s = await w.run(D("16:02"), [again, other], [sold(FLO)]); assert.equal(w.buys("AAA"), 2, "bought beside the held sale"); assert.equal(w.buys("BBB"), 1); assert.equal(s.followUpNeeded, true, "the new orders are followed up"); isHeld(w);
});

await ok("switch off: the old way, a sale sent up to 12 times a day into the same refusal", async () => {
  const w = await shared({ on: false }); for (let i = 0; i < 14; i++) await w.run(new Date(Date.parse(D("15:12")) + i * 180000).toISOString(), [], [sold(FLO)]);
  assert.equal(w.sells(), 12); const t = w.of(FLO); assert.equal(t.reviewCode, "EXIT_TRIES_USED"); assert.equal(t.ownerOrderHold ?? null, null); assert.equal(w.reads.openOrders, 0);
});

await ok("an old order only the saved record knows is read by its own ID, and what it says is saved", async () => {
  // Still working, and the list does not show it.
  let w = await shared(); w.hideOwner = true; await w.run(D("15:12"), [], [sold(FLO)]); isHeld(w); assert.equal(w.sells(), 0);
  // Ended weeks after the last scan that could see it.
  w = await shared(); w.hideOwner = true; w.tp.status = "CANCELLED"; w.history = false;
  assert.equal(w.record.orders["hand-tp"].status, "SUBMITTED"); await w.run(D3("15:12"), [], [sold(FLO)]);
  assert.equal(w.sells(), 1); assert.equal(w.record.orders["hand-tp"].status, "CANCELLED", "the record is put right");
});

await ok("an old order whose size was changed since counts at its size now, up or down", async () => {
  let w = await shared(); w.hideOwner = true; w.history = false; resize(w.tp, 90); await w.run(D3("15:12"), [], [sold(FLO)]);
  assert.equal(w.record.orders["hand-tp"].qty, 90, "the new size is saved"); assert.equal(w.sells(), 1);
  w = await shared({ order: 90 }); w.hideOwner = true; w.history = false; resize(w.tp, 94); await w.run(D3("15:12"), [], [sold(FLO)]); isHeld(w); assert.equal(w.sells(), 0);
});

await ok("an old order that was made bigger and filled unseen: the holdings add up again at the next run, and the sale goes out", async () => {
  const w = await shared({ order: 30 }); w.hideOwner = true; w.history = false; resize(w.tp, 60); w.fillOf(w.tp, D2("15:00"));
  // Only the read before the sale works in this run: the run has no reads to spare for the rest.
  w.ledger.webullCalls = { orderDetail: Array(11).fill(Date.parse(D3("15:12")) - 1000) };
  await w.run(D3("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 0, "nothing is sent while they don't"); assert.equal(w.record.orders["hand-tp"].status, "FILLED");
  await w.run(D3("15:15"), [], [sold(FLO)]); assert.equal(w.ledger.reconciliation.status, "matched"); assert.equal(w.sells(), 1); assert.equal(w.sent.at(-1).qty, 4);
});

await ok("no order of the Owner's: Webull is asked 3 times a day at most, the last just before the close, and its answer stays", async () => {
  const w = await shared({ order: 0 }); w.refuseAll = "position is locked"; const seen = [];
  for (const h of ["15:12", "15:15", "15:18", "15:21", "18:39"]) seen.push(await w.run(D(h), [], [sold(FLO)]));
  assert.equal(w.sells(), SALE_REFUSALS_PER_DAY - 1); let t = w.of(FLO); assert.equal(t.reviewCode, "SALE_REFUSED"); assert.equal(ledgerToTestTrades(w.ledger).find((x) => x.tradeId === FLO.tradeId).saleRefused, true); assert.equal(saleReviewOnly(t), true);
  assert.equal(t.note, "Webull refused this sale 2 times today. No open order of yours holds it. The site tries once more just before the close. Webull's last answer: position is locked");
  assert.equal(describeReviewKinds(seen.at(-1)), `1 sale refused by Webull (${ENGINES.flow.name})`);
  for (const h of ["20:51", "20:54", "20:57"]) await w.run(D(h), [], [sold(FLO)], { endOfDayOnly: true });
  assert.equal(w.sells(), SALE_REFUSALS_PER_DAY); await w.run("2026-12-16T21:00:10Z", [], [sold(FLO)], { endOfDayOnly: true });
  t = w.of(FLO); assert.match(t.note, /^Session ended with a signaled exit still unfilled.*Webull's last answer: position is locked$/); assert.equal(saleReviewOnly(t), true);
  // The next day starts afresh, and the review clears once it sells.
  w.refuseAll = null; await w.run(D2("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), SALE_REFUSALS_PER_DAY + 1); w.fillMirror(D2("15:12")); const s = await w.run(D2("15:15"), [], [sold(FLO)]);
  assert.equal(w.of(FLO).state, "closed"); assert.equal(w.of(FLO).needsReview, false); assert.equal(s.alerts, 0); assert.equal(saleWasBlocked(w.of(FLO)), false); assert.ok(w.of(FLO).paperPnlPct != null);
});

await ok("both reads fail: a sale is sent as before, the note says the orders could not be read, 3 tries at most", async () => {
  const w = await shared(); w.list = false; w.detail = false; w.history = false;
  const s = await w.run(D("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1, "not known is not a reason to hold"); assert.ok(JSON.stringify(s).includes("open orders placed by hand not read"));
  // Refused, and the saved record has an order that covers it: that is the reason.
  await w.run(D("15:15"), [], [sold(FLO)]); isHeld(w); assert.equal(w.sells(), 1);
  // With no order in the record either, the refusal is the answer.
  const v = await shared({ order: 0 }); v.list = false; v.refuseAll = "position is locked"; for (const h of ["15:12", "15:15", "15:18", "15:21"]) await v.run(D(h), [], [sold(FLO)]);
  assert.equal(v.sells(), 2); assert.match(v.of(FLO).note, /Your open orders could not be read, so check for one that covers it\./);
});

await ok("already stuck in review from the old code: the hold replaces the review, and the sale starts afresh once the order is lowered", async () => {
  const w = await shared({ on: false }); for (let i = 0; i < 13; i++) await w.run(new Date(Date.parse(D("15:12")) + i * 180000).toISOString(), [], [sold(FLO)]);
  assert.equal(w.of(FLO).needsReview, true); assert.equal(w.sells(), 12);
  // The same account under the new code.
  const v = world(); v.ledger = w.ledger; v.record = w.record; for (const [id, o] of w.orders) v.orders.set(id, o); const tp = v.orders.get("hand-tp");
  let s = await v.run(D("18:39"), [], [sold(FLO)]); isHeld(v); assert.equal(v.sells(), 0); assert.equal(s.alerts, 0);
  resize(tp, 90); await v.run(D("18:42"), [], [sold(FLO)]); assert.equal(v.sells(), 1, "the 12 old tries do not count against it"); v.fillMirror(D("18:42"));
  s = await v.run(D("18:45"), [], [sold(FLO)]); assert.equal(v.of(FLO).state, "closed"); assert.equal(s.alerts, 0); assert.equal(v.of(FLO).paperPnlPct, null, "the refusals say nothing about the engine");
});

const refusedFour = async (w, e = FLO) => { for (const h of ["15:12", "15:15", "15:18", "15:21"]) await w.run(D(h), [], [sold(e)]); assert.equal(w.of(e).reviewCode, "SALE_REFUSED"); };
const closedByHand = (w, price, e = FLO) => {
  const t = w.of(e); assert.equal(t.state, "closed"); assert.equal(t.mirrorCloseReason, "owner-hand-close"); assert.equal(t.needsReview, false); assert.equal(t.ownerOrderHold ?? null, null); assert.ok(Math.abs(t.closeFillPrice - price) < 1e-9);
  assert.equal(t.paperPnlPct, null, "a hand price is not the engine's result"); assert.equal(w.ledger.reconciliation.status, "matched"); assert.ok(t.labels.includes("Sold by hand at Webull: your sale, adopted as this trade's exit"));
};
await ok("a hand sale of exactly the engine's contracts closes a stuck trade, also beside the Owner's own 90", async () => {
  // Refused by Webull, with the Owner's own 90 still held.
  let w = await shared({ order: 0 }); w.refuseAll = "position is locked"; await refusedFour(w);
  w.fillOf(w.handOpt("fix", "SELL", 4, { placed: D("15:30") }), D("15:31"), null, "6.1"); w.refuseAll = null;
  const s = await w.run(D("15:33"), [], [sold(FLO)]); closedByHand(w, 6.1); assert.equal(s.alerts, 0); assert.equal(s.handClosed, 1); assert.equal(w.sells(), 2, "the site does not sell 4 more");
  await w.run(D("18:39"), [], [sold(FLO)]); closedByHand(w, 6.1); assert.equal(w.record.orders["hand-fix"], undefined, "the sale is the engine's now"); assert.equal(OT.sleeveForMirror(w.record, w.ledger).options[KEY], 90, "the Owner's 90 stay theirs");
  // Held by the Owner's order: they cancel it and sell the 4 themselves.
  w = await shared(); await w.run(D("15:12"), [], [sold(FLO)]); isHeld(w); w.tp.status = "CANCELLED"; w.fillOf(w.handOpt("fix", "SELL", 4, { placed: D("15:20") }), D("15:21"), null, "6.1");
  await w.run(D("15:24"), [], [sold(FLO)]); closedByHand(w, 6.1); assert.equal(w.sells(), 0);
  // Their own 90 sold first, then the 4.
  w = await shared({ order: 0 }); w.refuseAll = "position is locked"; await refusedFour(w); w.fillOf(w.handOpt("own", "SELL", 90, { placed: D("15:25") }), D("15:26"), null, "6"); w.fillOf(w.handOpt("fix", "SELL", 4, { placed: D("15:30") }), D("15:31"), null, "6.1");
  await w.run(D("15:33"), [], [sold(FLO)]); closedByHand(w, 6.1);
  // The old code left it waiting.
  const v = await shared({ on: false, order: 0 }); v.refuseAll = "x"; for (let i = 0; i < 13; i++) await v.run(new Date(Date.parse(D("15:12")) + i * 180000).toISOString(), [], [sold(FLO)]);
  v.fillOf(v.handOpt("fix", "SELL", 4, { placed: D("16:30") }), D("16:31"), null, "6.1"); await v.run(D("16:33"), [], [sold(FLO)]); assert.notEqual(v.of(FLO).state, "closed");
});

await ok("a hand sale of another count, from before the sale was stuck, or of an open trade stays the Owner's", async () => {
  let w = await shared({ order: 0 }); w.refuseAll = "position is locked"; await refusedFour(w); w.fillOf(w.handOpt("five", "SELL", 5, { placed: D("15:30") }), D("15:31"), null, "6.1");
  await w.run(D("15:33"), [], [sold(FLO)]); assert.equal(w.of(FLO).state, "exiting"); assert.equal(OT.sleeveForMirror(w.record, w.ledger).options[KEY], 85);
  w = await shared({ order: 0 }); w.fillOf(w.handOpt("early", "SELL", 4, { placed: D("15:00") }), D("15:01"), null, "6.1"); w.refuseAll = "position is locked"; await refusedFour(w); assert.equal(w.of(FLO).state, "exiting");
  w = await shared({ order: 0 }); w.fillOf(w.handOpt("four", "SELL", 4, { placed: D("15:00") }), D("15:01"), null, "6.1"); await w.run(D("15:12"), [FLO]); assert.equal(w.of(FLO).state, "open"); assert.equal(w.of(FLO).openQty, 4);
});

await ok("one order that sold both parts: nothing more is sent, and the note says it needs a fix by hand", async () => {
  const w = await shared(); await w.run(D("15:12"), [], [sold(FLO)]); w.fillOf(w.tp, D("15:20"));
  await w.run(D("15:21"), [], [sold(FLO)]); const t = w.of(FLO); assert.equal(w.sells(), 0); assert.notEqual(t.state, "closed");
  assert.equal(t.note, "Not sold yet: your own sale at Webull took these contracts along with yours. This trade has to be fixed by hand.");
  // Another stock is still bought.
  await w.run(D("16:02"), [opt("macro", "BBB", 2, { entryDate: D("16:00") })], [sold(FLO)]); assert.equal(w.buys("BBB"), 1);
});

await ok("an Owner fill the scan has not seen yet: no sale of contracts that are gone", async () => {
  const w = await shared(); w.history = false; w.fillOf(w.tp, D("15:11")); w.ledger.webullCalls = { orderDetail: Array(11).fill(Date.parse(D("15:12")) - 1000) }; await w.run(D("15:12"), [], [sold(FLO)]);
  assert.equal(w.sells(), 0); assert.equal(w.record.orders["hand-tp"].status, "FILLED", "found by its ID and saved"); assert.equal(w.record.orders["hand-tp"].filledQty, 94);
  // The next run knows, and says what to do.
  await w.run(D("15:15"), [], [sold(FLO)]); assert.equal(w.sells(), 0); assert.match(w.of(FLO).note, /has to be fixed by hand\.$/);
});

await ok("an Owner fill read before the sale was asked about: the note says what to do, no review, no more follow-ups", async () => {
  for (const history of [true, false]) {
    const w = await shared(); w.history = history; w.fillOf(w.tp, D("15:11"));
    for (const h of ["15:12", "15:15"]) { const s = await w.run(D(h), [], [sold(FLO)]); assert.equal(w.sells(), 0); assert.match(w.of(FLO).note, /has to be fixed by hand\.$/); assert.equal(s.followUpNeeded, false); assert.equal(s.alerts, 0); }
    await w.run(D("21:00"), [], [sold(FLO)], { endOfDayOnly: true }); assert.equal(!!w.of(FLO).needsReview, false); assert.match(w.of(FLO).note, /has to be fixed by hand\.$/);
    // Bought back by hand: the engine's 4 are there again, and the sale goes out.
    w.fillOf(w.handOpt("back", "BUY", 4, { placed: D2("15:00") }), D2("15:01"), null, "5"); w.history = true; await w.run(D2("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1); assert.equal(w.sent.at(-1).qty, 4); assert.equal(w.of(FLO).ownerOrderHold, null);
  }
});

await ok("a take-profit and a stop sent as one group count once; two separate orders count twice", async () => {
  let w = await shared({ order: 90, group: "g1" }); w.handOpt("sl", "SELL", 90, { group: "g1", placed: "2026-12-15T16:01:00Z" }); await w.run(D("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1, "the engine's 4 are free");
  w = await shared({ order: 90 }); w.handOpt("b", "SELL", 4, { placed: "2026-12-15T16:01:00Z" }); await w.run(D("15:12"), [], [sold(FLO)]); isHeld(w); assert.equal(w.sells(), 0);
});

await ok("a partly filled order holds only what is left of it", async () => {
  const w = await shared({ order: 90 }); w.fillOf(w.tp, D("15:05"), 40); await w.run(D("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1);
  const v = await shared(); v.fillOf(v.tp, D("15:05"), 40); await v.run(D("15:12"), [], [sold(FLO)]); isHeld(v); assert.equal(v.sells(), 0);
});

await ok("a buy, another contract or another stock never holds a sale", async () => {
  const w = await shared({ order: 0 }); w.handOpt("more", "BUY", 50);
  w.hand("put", { instrument_type: "OPTION", side: "SELL", quantity: 5, legs: [{ side: "SELL", symbol: "AAA", option_expire_date: EXP_YMD, option_type: "PUT", strike_price: "90" }] }, { intent: "SELL_TO_CLOSE" }); w.handShares("s", "SELL", 5);
  await w.run(D("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1);
});

await ok("a spread order that sells the same contract only counts once Webull has refused", async () => {
  const w = await shared({ order: 0 });
  const leg = (side, strike) => ({ side, symbol: "AAA", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: strike });
  w.hand("spread", { instrument_type: "OPTION", side: "SELL", quantity: 94, legs: [leg("SELL", "100"), leg("BUY", "110")] });
  await w.run(D("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 1, "tried once"); await w.run(D("15:15"), [], [sold(FLO)]); assert.equal(w.sells(), 1); isHeld(w);
  assert.equal(w.of(FLO).note, "Not sold yet: your own open sell order at Webull most likely holds these contracts: Webull refused the site's 4. Lower your order to the number you bought yourself, or cancel it. The site tries again next session. They expire 2027-01-15.");
  await w.run(D2("15:12"), [], [sold(FLO)]); assert.equal(w.sells(), 2, "one try the next session"); await w.run(D2("15:15"), [], [sold(FLO)]); assert.equal(w.sells(), 2);
});

await ok("so does an open sell the site can't describe exactly; one on another stock never does", async () => {
  const row = (o) => ({ client_order_id: "app-1", instrument_type: "OPTION", status: "SUBMITTED", side: "SELL", total_quantity: "1", symbol: "AAA", legs: [{ side: "SELL", symbol: "AAA", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: "100", quantity: "2" }], ...o });
  const read = async (o, ask = { keys: [KEY] }) => { const r = await OT.ownerSellReader({ accountId: ACCOUNT }).read({ client: { openOrders: async () => [row(o)] }, ...ask }); assert.deepEqual(r.held, {}); return r.unsure; };
  assert.deepEqual(await read({}), { [KEY]: Infinity }); assert.deepEqual(await read({ symbol: "BBB" }), {}); assert.deepEqual(await read({ side: "BUY" }), {}); assert.deepEqual(await read({ status: "CANCELLED" }), {});
  assert.deepEqual(await read({ instrument_type: "EQUITY", total_quantity: "1.5", legs: undefined }, { symbol: "AAA" }), { AAA: Infinity }); assert.deepEqual(await read({ instrument_type: "EQUITY", total_quantity: "1.5", legs: undefined }), {});
});

await ok("a read that hangs is given up after its time budget, once a run", async () => {
  // A clock of its own: a real 30 ms timer can fire while Date.now still says 29.
  let asked = 0, ms = 0; const never = () => { asked++; return new Promise(() => {}); }, order = { coid: "a", instrument: "EQUITY", symbol: "SSS", side: "SELL", qty: 5, filledQty: 0, status: "SUBMITTED", legs: [] };
  const r = OT.ownerSellReader({ accountId: ACCOUNT, record: { orders: { a: order } }, budgetMs: 30, clock: () => (ms += 30) }), ask = { client: { openOrders: never, orderDetail: never }, symbol: "SSS" };
  assert.deepEqual(await r.read(ask), { ok: false, held: {}, filled: {}, unsure: { SSS: 5 } }); await r.read(ask); assert.equal(asked, 1, "nothing more is asked this run");
});

await ok("a long list is read page by page", async () => {
  const w = await shared({ order: 90 }); for (let i = 0; i < 5; i++) w.handOpt(`p${i}`, "BUY", 1, { placed: "2026-12-15T16:01:00Z" }); w.handOpt("last", "SELL", 4, { placed: "2026-12-15T16:01:00Z" }); w.pages = 3;
  await w.run(D("15:12"), [], [sold(FLO)]); isHeld(w); assert.equal(w.reads.openOrders, 3);
});

const TRD = shr("technicals", "SSS", 40, { stopLevel: 90, lastSpot: 100 });
async function sharedStock(order) {
  const w = world(); await w.run(T0, []); w.fillOf(w.handShares("buy", "BUY", 100, { placed: "2026-12-15T15:11:00Z" }), "2026-12-15T15:11:30Z", null, "100");
  await w.run("2026-12-15T15:12:00Z", [TRD]); w.fillMirror("2026-12-15T15:12:05Z"); if (order) w.tp = w.handShares("tp", "SELL", order, { placed: "2026-12-15T15:13:00Z" });
  await w.run("2026-12-15T15:15:00Z", [TRD]); return w;
}
await ok("shares: held the same way, and no resting stop is sent into a refusal", async () => {
  const w = await sharedStock(140), stops = () => w.sent.filter((x) => x.type === "STOP_LOSS").length;
  assert.equal(w.of(TRD).openQty, 40); assert.equal(stops(), 0); assert.equal(w.of(TRD).stopNote, "No resting stop: your own open sell order at Webull holds these shares."); assert.equal(w.ledger.stopOrders?.refused ?? null, null);
  await w.run(D("15:12"), [], [sold(TRD)]); isHeld(w, TRD); assert.match(w.of(TRD).note, /holds these shares, so the site's 40 can't be sold/); assert.equal(w.sells("SSS"), 0);
  resize(w.tp, 100); await w.run(D("15:15"), [], [sold(TRD)]); assert.equal(w.sells("SSS"), 1);
});

await ok("shares: a resting stop is only taken off when the sale can really be sent", async () => {
  const w = await sharedStock(0), stop = [...w.orders].find(([, o]) => o.body.order_type === "STOP_LOSS"); assert.ok(stop, "the stop rests"); assert.equal(stop[1].status, "SUBMITTED");
  // 100 the Owner's, 40 the site's under its stop: an order for 100 leaves the 40 alone.
  w.tp = w.handShares("tp", "SELL", 100, { placed: D("15:00") }); await w.run(D("15:12"), [], [sold(TRD)]); assert.deepEqual(w.cancelled, [stop[0]]); assert.equal(w.sells("SSS"), 1);
  // One share too many: the stop stays on.
  const v = await sharedStock(0), s2 = [...v.orders].find(([, o]) => o.body.order_type === "STOP_LOSS"); v.handShares("tp", "SELL", 101, { placed: D("15:00") });
  await v.run(D("15:12"), [], [sold(TRD)]); isHeld(v, TRD); assert.equal(s2[1].status, "SUBMITTED"); assert.deepEqual(v.cancelled, []);
});

await ok("shares: a hand sale of exactly the engine's shares closes a stuck trade", async () => {
  const w = await sharedStock(140); await w.run(D("15:12"), [], [sold(TRD)]); isHeld(w, TRD); w.tp.status = "CANCELLED"; w.fillOf(w.handShares("fix", "SELL", 40, { placed: D("15:20") }), D("15:21"), null, "101");
  await w.run(D("15:24"), [], [sold(TRD)]); closedByHand(w, 101, TRD); assert.equal(w.sells("SSS"), 0);
  await w.run(D("18:39"), [], [sold(TRD)]); assert.equal(OT.sleeveForMirror(w.record, w.ledger).equities.SSS, 100); assert.equal(w.ledger.reconciliation.status, "matched");
});

await ok("a scale-out waits too, keeps its paper result, and the note clears if the sale is no longer due", async () => {
  const w = await sharedStock(140), part = { ...TRD, contract: { ...TRD.contract, shares: 20 }, partials: [{ at: D("15:10"), qty: 20, px: 100, mid: 100 }] };
  await w.run(D("15:12"), [part]); const t = w.of(TRD);
  if (t.trim) { isHeld(w, TRD); assert.equal(saleWasBlocked(t), false); assert.equal(w.sells("SSS"), 0); }
  t.ownerOrderHold = { sinceIso: D("15:12"), lastSeenIso: D("15:12"), why: "open" }; t.note = `${OWNER_ORDER_NOTE}x`; t.trim = null;
  await w.run(D("15:15"), [TRD]); assert.equal(w.of(TRD).ownerOrderHold, null); assert.ok(!String(w.of(TRD).note || "").startsWith(OWNER_ORDER_NOTE));
});

await ok("applyOrderUpdates only moves an order the record already has, forward", () => {
  const rec = { version: 1, orders: { a: { coid: "a", qty: 5, filledQty: 2, status: "SUBMITTED" }, u: { coid: "u", unparsed: "x" } } };
  const out = OT.applyOrderUpdates(rec, [{ coid: "a", status: "FILLED", filledQty: 5, filledPrice: 3 }, { coid: "zz", status: "FILLED", filledQty: 1 }, { coid: "u", status: "FILLED", filledQty: 1 }], D("15:12"));
  assert.equal(out.orders.a.status, "FILLED"); assert.equal(out.orders.a.filledPrice, 3); assert.equal(out.orders.zz, undefined); assert.equal(out.orders.u.status, undefined); assert.equal(rec.orders.a.status, "SUBMITTED", "a copy");
  assert.equal(OT.applyOrderUpdates(rec, [{ coid: "a", status: "SUBMITTED", qty: 9, filledQty: 2 }]).orders.a.qty, 9, "a changed size");
  for (const filledQty of [1, 6, null]) assert.equal(OT.applyOrderUpdates(rec, [{ coid: "a", status: "FILLED", filledQty }]).orders.a.status, "SUBMITTED");
});

await ok("a run out of time still stops the run; any other read failure never does", async () => {
  const r = OT.ownerSellReader({ accountId: ACCOUNT, record: null });
  await assert.rejects(r.read({ client: { openOrders: async () => { throw Object.assign(new Error("x"), { code: "RUN_BUDGET" }); } }, keys: [KEY] }), { code: "RUN_BUDGET" });
  for (const openOrders of [undefined, async () => null, async () => ({ data: "no" }), async () => { throw new Error("x"); }])
    assert.deepEqual(await OT.ownerSellReader({ accountId: ACCOUNT, record: { unreadable: true } }).read({ client: { openOrders }, keys: [KEY] }), { ok: false, held: {}, filled: {}, unsure: {} });
});

await ok("the mirror's own orders on the list are not the Owner's", async () => {
  const id = clientOrderId(FLO.tradeId, "exit", 1), row = (client_order_id) => ({ client_order_id, instrument_type: "OPTION", status: "SUBMITTED", side: "SELL", total_quantity: "4", legs: [{ side: "SELL", symbol: "AAA", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: "100" }] });
  const read = (rows) => OT.ownerSellReader({ accountId: ACCOUNT }).read({ client: { openOrders: async () => rows }, keys: [KEY] });
  assert.deepEqual((await read([row(id)])).held, {}); assert.deepEqual((await read([row("app-1")])).held, { [KEY]: 4 });
});

// --- A hand order that fills or ends days after it was placed (2026-12-28) ----
// The scan's window covers a working order for a day only. `hideOwner` = the
// open-orders list does not show orders typed into the app (Webull does not say).
const LATE = "2026-12-21T15:10:00Z", L2 = (m) => new Date(Date.parse(LATE) + m * 60000).toISOString();
const mine = (w) => w.record.orders["hand-tp"], view = (w, iso) => OT.ownerPositions(w.record);

for (const hidden of [false, true]) {
  const how = hidden ? "read by its ID" : "on the open-orders list";
  await ok(`an old order that fills late is booked at the next run (${how})`, async () => {
    const w = await shared({ order: 90 }); w.hideOwner = hidden;
    for (const h of ["15:12", "18:39"]) { await w.run(D2(h), [FLO]); await w.run(D3(h), [FLO]); }
    assert.equal(view(w).open.length, 1); assert.equal(mine(w).status, "SUBMITTED");
    w.fillOf(w.tp, L2(0), null, "9"); await w.run(L2(2), [FLO]); if (hidden) await w.run(L2(4), [FLO]);
    assert.equal(mine(w).status, "FILLED"); assert.equal(view(w).open.length, 0); const c = view(w).closed; assert.equal(c.length, 1); assert.equal(c[0].pnlUsd, 90 * 100 * (9 - 4.9)); assert.equal(c[0].closedIso, L2(0));
    assert.equal(OT.ownerPnlParts(w.record).open.length, 0, "the gain is the Owner's, not the engines' account value");
    assert.equal(w.of(FLO).state, "open"); assert.equal(w.ledger.reconciliation.status, "matched"); assert.equal(w.ledger.reconciliation.ownerAlerts, undefined);
    const n = w.reads.hand; await w.run(L2(6), [FLO]); assert.equal(w.reads.hand, n, "a finished order is not asked about again");
  });

  await ok(`an old order that sells exactly the engine's count never closes the engine's trade (${how})`, async () => {
    const w = await shared({ order: 90 }); w.hideOwner = hidden; await w.run(D3("15:12"), [FLO]);
    w.fillOf(w.tp, L2(0), 4, "9"); for (const m of [2, 4, 6, 8]) { await w.run(L2(m), [FLO]); assert.equal(w.of(FLO).state, "open", `${m} minutes later`); }
    assert.equal(w.of(FLO).openQty, 4); assert.equal(w.of(FLO).settledQty || 0, 0); assert.equal(mine(w).filledQty, 4); assert.equal(view(w).open[0].qty, 86);
    // The rest is cancelled, the engine sells: its own 4 go out.
    w.tp.status = "CANCELLED"; await w.run(L2(10), [], [sold(FLO, L2(9))]); assert.equal(w.sells(), 1); assert.equal(w.sent.at(-1).qty, 4); w.fillMirror(L2(10)); await w.run(L2(12), [], [sold(FLO, L2(9))]);
    assert.equal(w.of(FLO).state, "closed"); assert.equal(w.ledger.reconciliation.status, "matched"); assert.equal(mine(w).status, "CANCELLED");
  });

  await ok(`an old order made bigger, then filled: the holdings add up and new engine buys go on (${how})`, async () => {
    const w = await shared({ order: 30 }); w.hideOwner = hidden; await w.run(D3("15:12"), [FLO]); resize(w.tp, 60); await w.run(D3("15:15"), [FLO]); assert.equal(mine(w).qty, 60);
    w.fillOf(w.tp, L2(0), null, "9"); const other = opt("macro", "BBB", 2, { entryDate: L2(1) }), s = await w.run(L2(2), [FLO, other]);
    assert.equal(w.ledger.reconciliation.status, "matched"); assert.equal(s.alerts, 0); assert.equal(w.buys("BBB"), 1); await w.run(L2(4), [FLO, other]); assert.equal(view(w).open[0].qty, 30);
  });

  await ok(`shares: a late fill does not keep the engine's own sale of that stock waiting (${how})`, async () => {
    const w = await sharedStock(100); w.hideOwner = hidden; await w.run(D3("15:12"), [TRD]);
    w.fillOf(w.tp, L2(0), null, "120"); await w.run(L2(2), [], [sold(TRD, L2(1))]); if (hidden) await w.run(L2(4), [], [sold(TRD, L2(1))]);
    assert.equal(w.sells("SSS"), 1); assert.equal(w.sent.at(-1).qty, 40); w.fillMirror(L2(4)); await w.run(L2(6), [], [sold(TRD, L2(1))]); assert.equal(w.of(TRD).state, "closed"); assert.equal(w.ledger.reconciliation.status, "matched");
  });
}

await ok("an old order nobody can read: the engine's trade waits, then goes on once Webull answers", async () => {
  const w = await shared({ order: 90 }); await w.run(D3("15:12"), [FLO]); w.list = w.detail = w.history = false; w.fillOf(w.tp, L2(0), 4, "9");
  for (const m of [2, 4, 30, 190]) { const s = await w.run(L2(m), [FLO]); assert.equal(w.of(FLO).state, "open", `${m} minutes later`); assert.equal(s.errors, 0); assert.equal(s.alerts, 0); }
  w.list = w.detail = w.history = true; await w.run(L2(202), [FLO]); await w.run(L2(204), [FLO]); assert.equal(mine(w).filledQty, 4); assert.equal(w.of(FLO).openQty, 4); assert.equal(w.of(FLO).state, "open");
});

await ok("a contract the Owner held to its expiry: once Webull drops it nothing waits for it, and the engine's own part settles", async () => {
  // Webull may drop it at the close or days later; the hand order on it ended with it, read or not.
  for (const engineHolds of [false, true]) for (const lag of [0, 2]) for (const read of [true, false]) {
    const how = JSON.stringify({ engineHolds, lag, read }), w = await shared({ order: 90 }), open = engineHolds ? [FLO] : [], closed = engineHolds ? [] : [sold(FLO)]; let gone = false;
    const positions = w.client.positions; w.client.positions = async () => (await positions()).filter((p) => !(gone && p.instrument_type === "OPTION" && p.legs[0].option_expire_date === EXP_YMD));
    if (!engineHolds) { await w.run(D("15:12"), [], closed); w.fillMirror(D("15:13")); await w.run(D("15:15"), [], closed); assert.equal(w.of(FLO).state, "closed"); }
    await w.run("2027-01-14T15:12:00Z", open, closed);
    for (const o of w.orders.values()) if (o.status === "SUBMITTED") o.status = "EXPIRED";
    if (!read) w.list = w.detail = false;
    let n = 0, s, other;
    for (const iso of ["2027-01-15T21:10:00Z", "2027-01-16T00:00:00Z", "2027-01-19T14:00:00Z", "2027-01-19T15:12:00Z", "2027-01-19T15:15:00Z", "2027-01-20T15:15:00Z"]) {
      if (n++ >= lag) gone = true;
      other = opt("macro", `BB${n}`, 2, { entryDate: iso, contract: { ...FLO.contract, expiry: Date.UTC(2027, 5, 18) / 1000 } }); s = await w.run(iso, [...open, other], closed);
      if (!engineHolds) { assert.equal(w.ledger.reconciliation.status, "matched", `${how} ${iso}`); assert.equal(s.alerts, 0); }
    }
    assert.equal(w.ledger.reconciliation.status, "matched", how); assert.equal(w.buys(other.symbol), 1, `new buys go on ${how}`); assert.equal(w.of(FLO).state, engineHolds ? "settled" : "closed", how);
  }
  // Before its expiry a contract that is gone stays a difference.
  const w = await shared({ order: 0 }); await w.run(D("15:12"), [], [sold(FLO)]); w.fillMirror(D("15:13")); w.client.positions = async () => []; await w.run(D("15:15"), [], [sold(FLO)]); assert.equal(w.ledger.reconciliation.status, "attention");
});

await ok("the reads: none without an old working order, one list and no order read while nothing changed, one when it ends", async () => {
  const from = (w) => ({ list: w.reads.openOrders, hand: w.reads.hand }), since = (w, was) => [w.reads.openOrders - was.list, w.reads.hand - was.hand];
  let w = await shared({ order: 0 }), was = from(w); for (const h of ["15:12", "15:15"]) await w.run(D3(h), [FLO]); assert.deepEqual(since(w, was), [0, 0], "no hand order works");
  w = await shared({ order: 90 }); await w.run(D3("15:09"), [FLO]); was = from(w); for (const h of ["15:12", "15:15", "15:18"]) await w.run(D3(h), [FLO]); assert.deepEqual(since(w, was), [3, 0]);
  w.tp.status = "CANCELLED"; was = from(w); await w.run(D3("15:21"), [FLO]); assert.deepEqual(since(w, was), [1, 1]); assert.equal(mine(w).status, "CANCELLED");
  was = from(w); await w.run(D3("15:24"), [FLO]); assert.deepEqual(since(w, was), [0, 0], "and none after");
  w = await shared({ order: 90, on: false }); was = from(w); await w.run(D3("15:12"), [FLO]); assert.deepEqual(since(w, was), [0, 0], "switch off: not followed");
  // Off is the old rule: nothing reads that order again, so nothing waits for it either.
  w.fillOf(w.tp, L2(0), 4, "9"); for (const m of [2, 4]) await w.run(L2(m), [FLO]); assert.equal(w.of(FLO).state, "settled", "switch off: as before");
});

await ok("many old orders take turns, a few a run, and one Webull never answers for does not block the rest", async () => {
  const orders = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`h${i}`, { coid: `h${i}`, symbol: "SSS", instrument: "EQUITY", side: "SELL", status: "SUBMITTED", qty: 5, filledQty: 0, legs: [], placedIso: T0, lastSeenIso: T0 }]));
  let record = { version: 1, startedIso: T0, orders, lastScan: null }; const asked = [];
  const client = { openOrders: async () => [], orderDetail: async (_, id) => { asked.push(id); if (id === "h0") throw Object.assign(new Error("gone"), { status: 404 }); return { client_order_id: id, symbol: "SSS", instrument_type: "EQUITY", side: "SELL", status: "CANCELLED", total_quantity: "5", filled_quantity: "0" }; } };
  for (let i = 0; i < 6; i++) { const at = Date.parse(D3("15:12")) + i * 120000; record = { ...record, lastScan: { atIso: new Date(at).toISOString() } }; const n = asked.length, r = await OT.followOldOrders({ client, accountId: ACCOUNT, record, nowMs: at }); record = r.record; assert.equal(r.asked, asked.length - n); assert.ok(r.asked <= OT.FOLLOW_DETAILS); }
  assert.equal(new Set(asked).size, 9); assert.equal(Object.values(record.orders).filter((o) => o.status === "CANCELLED").length, 8); assert.equal(record.orders.h0.status, "SUBMITTED", "never guessed");
});

await ok("an order that just left Webull's list is read first, also when the engines need the calls; orders Webull never answers for share their turns", async () => {
  const row = (id) => ({ client_order_id: id, symbol: "SSS", instrument_type: "EQUITY", side: "SELL", status: "SUBMITTED", total_quantity: "5", filled_quantity: "0" });
  const rec = (n, more = {}) => ({ version: 1, startedIso: T0, lastScan: { atIso: D3("15:12") }, orders: Object.fromEntries(Array.from({ length: n }, (_, i) => [`h${i}`, { coid: `h${i}`, symbol: "SSS", instrument: "EQUITY", side: "SELL", status: "SUBMITTED", qty: 5, filledQty: 0, legs: [], placedIso: T0, lastSeenIso: T0, ...more[`h${i}`] }])) });
  const go = async (record, { listed = [], gone = [], works = [], spare = true, iso = D3("15:12") } = {}) => { const asked = [];
    const client = { openOrders: async () => listed.map(row), orderDetail: async (_, id) => { asked.push(id); if (gone.includes(id)) throw Object.assign(new Error("gone"), { status: 404 }); return { ...row(id), status: works.includes(id) ? "SUBMITTED" : "CANCELLED" }; } };
    return { asked, record: (await OT.followOldOrders({ client, accountId: ACCOUNT, record: { ...record, lastScan: { atIso: iso } }, nowMs: Date.parse(iso), spare: () => spare })).record }; };
  // h7 was on the list, waited the shortest, and is gone from it now.
  const left = { h7: { listed: true, askedIso: D3("15:00") } };
  assert.equal((await go(rec(8, left))).asked[0], "h7", "first of all");
  let r = await go(rec(8, left), { spare: false }); assert.deepEqual(r.asked, ["h7"], "the one read that never waits"); assert.equal(r.record.orders.h7.status, "CANCELLED");
  r = await go(rec(8, left), { spare: false, gone: ["h7"] }); assert.deepEqual(r.asked, ["h7"]); assert.deepEqual((await go(r.record, { spare: false, iso: D3("15:15") })).asked, [], "a failed one waits for spare reads like the rest");
  r = await go(r.record, { listed: ["h7"], spare: false, iso: D3("15:18") }); assert.deepEqual(r.asked, []); assert.deepEqual((await go(r.record, { spare: false, iso: D3("15:21") })).asked, ["h7"], "back on the list and gone again: one new read");
  r = await go(rec(8, left), { spare: false, works: ["h7"] }); assert.deepEqual(r.asked, ["h7"]); assert.deepEqual((await go(r.record, { spare: false, works: ["h7"], iso: D3("15:15") })).asked, [], "still working though the list leaves it out: no read of its own every run");
  // Four that never answer do not use up every turn.
  let record = rec(6); const seen = new Set(), gone = ["h0", "h1", "h2", "h3"];
  for (const h of ["15:12", "15:15"]) { r = await go(record, { gone, iso: D3(h) }); record = r.record; r.asked.forEach((x) => seen.add(x)); }
  assert.equal(seen.size, 6); assert.equal(record.orders.h5.status, "CANCELLED");
});

await ok("what is asked again: a fill with no price yet for a week, an option until a week after its expiry; a new limit is saved", async () => {
  const base = { symbol: "AAA", instrument: "OPTION", side: "SELL", status: "SUBMITTED", qty: 5, filledQty: 0, filledPrice: null, limit: 12, placedIso: T0, lastSeenIso: T0, legs: [{ symbol: "AAA", expiry: EXP_YMD, type: "CALL", strike: 100, side: "SELL", key: KEY }] };
  const ask = async (o, iso, answer = null) => { const asked = [], record = { version: 1, lastScan: { atIso: iso }, orders: { a: { ...base, coid: "a", ...o } } };
    const client = { openOrders: async () => ({ data: [] }), orderDetail: async (_, id) => { asked.push(id); return { client_order_id: id, symbol: "AAA", instrument_type: "OPTION", side: "SELL", status: "SUBMITTED", total_quantity: "5", filled_quantity: "0", limit_price: "15", legs: [{ side: "SELL", symbol: "AAA", option_expire_date: EXP_YMD, option_type: "CALL", strike_price: "100" }], ...answer }; } };
    const r = await OT.followOldOrders({ client, accountId: ACCOUNT, record, nowMs: Date.parse(iso) }); return { n: asked.length, o: r.record.orders.a }; };
  let r = await ask({}, D3("15:12")); assert.equal(r.n, 1); assert.equal(r.o.limit, 15); assert.equal(r.o.status, "SUBMITTED");
  assert.equal((await ask({}, "2027-01-20T15:12:00Z")).n, 1); assert.equal((await ask({}, "2027-01-25T15:12:00Z")).n, 0);
  const done = { status: "FILLED", filledQty: 5, filledIso: D3("15:00") }, priced = { status: "FILLED", filled_quantity: "5", filled_price: "9.5", filled_time_at: D3("15:00") };
  r = await ask(done, D3("15:12"), priced); assert.equal(r.n, 1); assert.equal(r.o.filledPrice, 9.5); assert.equal((await ask({ ...done, filledPrice: 9 }, D3("15:12"))).n, 0); assert.equal((await ask(done, "2026-12-29T15:12:00Z", priced)).n, 0);
});

await ok("the engines' order reads come first: before the run only what it can spare, after it what is left", async () => {
  const now = Date.parse(D3("15:12")), attempt = (i) => ({ clientOrderId: `ms${i}`, status: "SUBMITTED" });
  const led = (n, used = 0) => ({ trades: { a: { entryAttempts: Array.from({ length: n }, (_, i) => attempt(i)), exitAttempts: [{ status: "FILLED" }] } }, webullCalls: { orderDetail: Array(used).fill(now - 1000) } });
  const at = (l) => handOrderReads({ orderDetail: async () => ({}) }, l, { now: () => now });
  assert.equal(at(led(0)).spare(), true); assert.equal(at(led(10)).spare(), true); assert.equal(at(led(11)).spare(), false); assert.equal(at(led(0, 11)).spare(), false); assert.equal(at(led(30, 26)).left(), true); assert.equal(at(led(0, 27)).left(), false);
  const l = led(0); await at(l).client.orderDetail("P", "x"); assert.equal(l.webullCalls.orderDetail.length, 1, "counted with the engines' own calls");
  const full = led(0, 27), record = { version: 1, lastScan: { atIso: D3("15:12") }, orders: { a: { coid: "a", symbol: "SSS", instrument: "EQUITY", side: "SELL", status: "SUBMITTED", qty: 5, filledQty: 0, legs: [], placedIso: T0, lastSeenIso: T0, listed: true } } };
  const r = await OT.followOldOrders({ client: { ...at(full).client, openOrders: async () => [], orderDetail: at(full).client.orderDetail }, accountId: ACCOUNT, record, nowMs: now, spare: at(full).spare }); assert.equal(r.record.orders.a.status, "SUBMITTED"); assert.equal(r.left, 1, "no room is not a failure: asked again later");
});

await ok("the scan and the reads of old orders share one time budget; a lost lease stops them", async () => {
  let t = 0; const slow = { orderHistory: async () => { t += 5000; return { data: [], pagination_key: null }; }, openOrders: async () => { throw new Error("must not be asked"); }, orderDetail: async () => { throw new Error("must not be asked"); } };
  const record = { version: 1, startedIso: T0, lastScan: null, orders: { a: { coid: "a", symbol: "SSS", instrument: "EQUITY", side: "SELL", status: "SUBMITTED", qty: 5, filledQty: 0, legs: [], placedIso: T0, lastSeenIso: T0 } } };
  const s = await OT.scanOwnerOrders({ client: slow, accountId: ACCOUNT, record, nowMs: Date.parse(D3("15:12")), clock: () => t, follow: { client: slow, spare: () => true } }); assert.equal(s.ok, true); assert.equal(s.record.orders.a.askedIso, undefined);
  await assert.rejects(OT.followOldOrders({ client: slow, accountId: ACCOUNT, record, nowMs: Date.parse(D3("15:12")), check: () => { throw Object.assign(new Error("lease"), { code: "LEASE_EXPIRED" }); } }), { code: "LEASE_EXPIRED" });
});

// --- Five things that stopped the engines' buys or kept a loss off the page (2026-12-29) ---
// `expire`: Webull drops the contracts of one expiry, as it does after the day.
const expire = (w, ymd) => { const all = w.client.positions; w.client.positions = async () => (await all()).filter((p) => !(p.instrument_type === "OPTION" && p.legs[0].option_expire_date === ymd)); };
const later = (id, iso) => opt("macro", `L${id}`, 2, { entryDate: iso, contract: { ...FLO.contract, expiry: Date.UTC(2027, 5, 18) / 1000 } });
const AFTER = ["2027-01-19T15:12:00Z", "2027-01-19T15:15:00Z", "2027-01-19T15:18:00Z"];

await ok("an option the Owner holds to its expiry closes in My trades at Webull's last price, and the engines' account value drops by the same loss", async () => {
  for (const [last, how] of [["0.02", "cents"], ["0", "worthless"]]) {
    const w = await shared({ order: 0 }); w.last = last; await w.run(D("15:12"), [], [sold(FLO)]); w.fillMirror(D("15:13")); await w.run(D("15:15"), [], [sold(FLO)]);
    await w.run("2027-01-15T15:12:00Z", [], [sold(FLO)]); assert.equal(view(w).open.length, 1, "still open on its last day");
    expire(w, EXP_YMD); await w.run(AFTER[0], [], [sold(FLO)]);
    const v = view(w), pnl = 90 * 100 * (Number(last) - 4.9); assert.equal(v.open.length, 0, how); assert.equal(v.closed.length, 1); assert.equal(v.closed[0].atExpiry, true); assert.ok(Math.abs(v.closed[0].pnlUsd - pnl) < 0.01, `${v.closed[0].pnlUsd} ${pnl}`);
    assert.equal(v.closed[0].closedIso.slice(0, 10), EXP_YMD); const parts = OT.ownerPnlParts(w.record); assert.equal(parts.open.length, 0); assert.ok(Math.abs(OT.ownerPnlAtMarks(parts, { options: {}, equities: {} }).pnlUsd - pnl) < 0.01);
  }
  // No price from its last day and no closing price of the stock: nothing is guessed, it stays open and marked expired.
  const w = await shared({ order: 0 }); await w.run(D("15:12"), [], [sold(FLO)]); w.fillMirror(D("15:13")); await w.run(D("15:15"), [], [sold(FLO)]); expire(w, EXP_YMD); await w.run(AFTER[0], [], [sold(FLO)]); assert.equal(view(w).open.length, 1); assert.equal(view(w).closed.length, 0);
});

await ok("an expired hand option Webull never priced on its last day closes at its worth at the stock's closing price", async () => {
  const file = (close, o = {}) => ({ AAA: { quoteAsOf: null, priceSeries: { t: ["2027-01-14", EXP_YMD, "2027-01-19"], c: [1, close, 2] }, ...o } });
  const gone = async () => { const w = await shared({ order: 0 }); await w.run(D("15:12"), [], [sold(FLO)]); w.fillMirror(D("15:13")); await w.run(D("15:15"), [], [sold(FLO)]); expire(w, EXP_YMD); assert.equal(w.reads.files, 0, "no file is read while nothing is missing"); return w; };
  for (const [close, worth] of [[97, 0], [100, 0], [103.25, 3.25]]) {
    const w = await gone(); w.files = file(close); await w.run(AFTER[0], [], [sold(FLO)]);
    const v = view(w), pnl = 90 * 100 * (worth - 4.9), c = v.closed[0]; assert.equal(v.open.length, 0, `close ${close}`); assert.ok(Math.abs(c.pnlUsd - pnl) < 0.01, `${c.pnlUsd} ${pnl}`); assert.equal(c.atExpiry, true); assert.equal(c.atClose, true); assert.equal(c.closedIso.slice(0, 10), EXP_YMD);
    assert.ok(Math.abs(OT.ownerPnlAtMarks(OT.ownerPnlParts(w.record), { options: {}, equities: {} }).pnlUsd - pnl) < 0.01);
    const saved = JSON.stringify(w.record.expired); w.files = file(150); await w.run(AFTER[1], [], [sold(FLO)]); assert.equal(JSON.stringify(w.record.expired), saved, "settled once"); assert.equal(w.reads.files, 1);
  }
  // The day's price counts only once the day is over in the stock's file.
  const day = { t: ["2027-01-14", EXP_YMD], c: [1, 103] }, w = await gone();
  let rounds = 0; const next = () => new Date(Date.parse(AFTER[0]) + rounds * 180000).toISOString();
  for (const f of [null, "down", file(103, { priceSeries: day, quoteAsOf: `${EXP_YMD}T20:30:00.000Z` }), file(103, { priceSeries: { t: ["2027-01-14", "2027-01-19"], c: [1, 2] } }), file(null), { AAA: {} }]) {
    // Each round gets its own time: a run under a minute after the last one is skipped and would read no file.
    w.files = f; await w.run(next(), [], [sold(FLO)]); assert.equal(w.reads.files, ++rounds, "every round reads the file"); assert.equal(view(w).open.length, 1); assert.equal(w.record.expired, undefined);
  }
  w.files = file(103, { priceSeries: day, quoteAsOf: `${EXP_YMD}T21:00:00.000Z` }); await w.run(next(), [], [sold(FLO)]); assert.equal(w.reads.files, rounds + 1); assert.equal(view(w).closed[0].atClose, true);
  // Two weeks later a split could have moved the stock's saved prices: not used, not read.
  const x = await gone(), n = x.reads.files; x.files = file(103); await x.run("2027-02-01T15:12:00Z", [], [sold(FLO)]); assert.equal(view(x).open.length, 1); assert.equal(x.reads.files, n);
  // A put, and a spread with one leg sold short; a contract that still trades is left alone.
  const legs = (...l) => l.map(([side, type, strike, expiry = EXP_YMD]) => ({ symbol: "AAA", side, type, strike, expiry, key: OT.contractKeyOf("AAA", expiry, type, strike) }));
  const worth = async (l, close, filledPrice = 2) => { const record = { version: 1, orders: { o: { coid: "o", symbol: "AAA", instrument: "OPTION", side: "BUY", status: "FILLED", qty: 3, filledQty: 3, filledPrice, filledIso: "2027-01-04T15:00:00Z", placedIso: "2027-01-04T15:00:00Z", legs: l } } }, at = Date.parse(AFTER[0]), none = { options: {}, equities: {} };
    return OT.ownerPositions(OT.noteOwnerExpiries(record, none, at, await OT.expiryCloses(record, none, at, () => file(close).AAA))); };
  assert.equal((await worth(legs(["BUY", "PUT", 100]), 92)).closed[0].pnlUsd, 3 * 100 * (8 - 2)); assert.equal((await worth(legs(["BUY", "PUT", 100]), 120)).closed[0].pnlUsd, -600);
  assert.equal((await worth(legs(["BUY", "CALL", 100], ["SELL", "CALL", 105]), 108)).closed[0].pnlUsd, 3 * 100 * (5 - 2)); assert.equal((await worth(legs(["BUY", "CALL", 100, "2027-02-19"]), 108)).open.length, 1);
});

await ok("an engine option that expires unsold settles though the engines hold shares of the same stock, and new buys go on", async () => {
  for (const shares of [false, true]) {
    const w = world(), stock = shr("trend", "AAA", 40), open = shares ? [FLO, stock] : [FLO];
    await w.run("2026-12-15T15:12:00Z", open); w.fillMirror("2026-12-15T15:12:05Z"); await w.run("2026-12-15T15:15:00Z", open); assert.equal(w.of(FLO).openQty, 4);
    w.refuseAll = "refused"; await w.run("2027-01-15T15:12:00Z", open); w.refuseAll = null; expire(w, EXP_YMD); let n;
    for (const iso of AFTER) { n = later(iso.slice(14, 16), iso); await w.run(iso, [...open, n]); }
    assert.equal(w.of(FLO).state, "settled", `with shares ${shares}`); assert.equal(w.ledger.reconciliation.status, "matched"); assert.equal(w.buys(n.symbol), 1);
    if (shares) assert.equal(w.of(stock).openQty, 40);
  }
  // Shares that turn up beside it (an exercise) still wait for a person.
  const w = world(); await w.run("2026-12-15T15:12:00Z", [FLO]); w.fillMirror("2026-12-15T15:12:05Z"); await w.run("2026-12-15T15:15:00Z", [FLO]); w.refuseAll = "refused"; await w.run("2027-01-15T15:12:00Z", [FLO]); w.refuseAll = null; expire(w, EXP_YMD);
  const held = w.client.positions; w.client.positions = async () => [...await held(), { instrument_type: "EQUITY", symbol: "AAA", quantity: "400" }]; for (const iso of AFTER) await w.run(iso, [FLO]); assert.notEqual(w.of(FLO).state, "settled"); assert.equal(w.ledger.reconciliation.status, "attention");
});

await ok("an engine picks a contract the Owner holds: only that buy is skipped", async () => {
  const w = world(); await w.run("2026-12-15T15:00:00Z", []); w.fillOf(w.handOpt("buy", "BUY", 17, { placed: "2026-12-15T15:02:00Z" }), "2026-12-15T15:02:30Z", null, "4.9"); await w.run("2026-12-15T15:05:00Z", []);
  const other = opt("macro", "BBB", 2); for (const m of ["12", "15"]) { const s = await w.run(`2026-12-15T15:${m}:00Z`, [FLO, other]); assert.equal(s.alerts, 0); assert.equal(w.ledger.reconciliation.status, "matched"); }
  assert.equal(w.of(FLO).state, "missed"); assert.match(w.of(FLO).note, /the Owner holds by hand/); assert.equal(w.buys("AAA"), 0); assert.equal(w.buys("BBB"), 1);
});

await ok("the Owner buys the same contract while the engine's buy works, and Webull shows one row for both: each keeps its own, orders go on", async () => {
  const w = world(); await w.run("2026-12-15T15:12:00Z", [FLO]); w.fillOf(w.handOpt("buy", "BUY", 17, { placed: "2026-12-15T15:13:00Z" }), "2026-12-15T15:13:30Z", null, "4.9"); w.fillMirror("2026-12-15T15:14:00Z");
  const other = opt("macro", "BBB", 2, { entryDate: "2026-12-15T15:14:00Z" }); for (const m of ["15", "18"]) await w.run(`2026-12-15T15:${m}:00Z`, [FLO, other]);
  assert.equal(w.ledger.reconciliation.status, "matched", JSON.stringify(w.ledger.reconciliation)); assert.equal(w.of(FLO).openQty, 4); assert.equal(view(w).open[0].qty, 17); assert.equal(w.buys("BBB"), 1);
  await w.run(D("15:12"), [other], [sold(FLO)]); assert.equal(w.sent.at(-1).side, "SELL"); assert.equal(w.sent.at(-1).qty, 4); w.fillMirror(D("15:13")); await w.run(D("15:15"), [other], [sold(FLO)]); assert.equal(w.of(FLO).state, "closed"); assert.equal(view(w).open[0].qty, 17);
  // One contract more than the two added up belongs to nobody known: all orders wait, as before.
  const x = world(); await x.run("2026-12-15T15:12:00Z", [FLO]); x.fillOf(x.handOpt("buy", "BUY", 17, { placed: "2026-12-15T15:13:00Z" }), "2026-12-15T15:13:30Z", null, "4.9"); x.fillMirror("2026-12-15T15:14:00Z");
  const rows = x.client.positions; x.client.positions = async () => (await rows()).map((p) => ({ ...p, quantity: p.quantity + 1, legs: p.legs.map((l) => ({ ...l, quantity: l.quantity + 1 })) })); await x.run("2026-12-15T15:15:00Z", [FLO, other]); assert.notEqual(x.ledger.reconciliation.status, "matched"); assert.equal(x.buys("BBB"), 0);
});

await ok("a buy Webull never answered and never got: sent again the same day, closed out as missed the next, and other buys go on", async () => {
  const late = opt("flow", "AAA", 4, { entryDate: "2026-12-15T20:28:00Z" }), at = (h) => `2026-12-15T${h}:00Z`, go = async (w, iso, o = [late], c = []) => { const n = later(iso.slice(8, 10) + iso.slice(14, 16), iso); await w.run(iso, [...o, ...(w.extra ||= []), n], c); w.extra.push(n); return n; };
  let w = world(); w.lost = 503; await go(w, at("20:30")); assert.equal(w.of(late).entryAttempts[0].status, "UNKNOWN"); w.lost = null; await go(w, at("20:32")); assert.equal(w.buys("AAA"), 1, "the same day it goes out again");
  // Nothing more that day.
  w = world(); w.lost = 503; await go(w, at("20:30")); w.lost = null; await go(w, D("15:12")); let t = w.of(late); assert.equal(t.state, "missed"); assert.match(t.note, /never reached Webull/); assert.equal(!!t.needsReview, false); assert.equal(w.buys("AAA"), 0);
  let n = await go(w, D("15:14")); assert.equal(w.buys(n.symbol), 1); assert.equal(w.ledger.reconciliation.status, "matched");
  // A ledger saved with the old review clears the same way.
  w = world(); w.lost = 503; await go(w, at("20:30")); w.lost = null; Object.assign(w.of(late), { needsReview: true, reviewCode: null, note: "Unacknowledged entry outside its eligible session or after a close signal; verify its client order ID in Webull." }); await go(w, D("15:12")); assert.equal(w.of(late).state, "missed"); assert.equal(!!w.of(late).needsReview, false);
  // The engine sold in the meantime: never sent, closed out after ten minutes.
  w = world(); w.lost = 503; await go(w, at("20:30")); w.lost = null; await go(w, at("20:33"), [], [sold(late, at("20:32"))]); assert.equal(w.of(late).state, "entering"); await go(w, at("20:41"), [], [sold(late, at("20:32"))]); assert.equal(w.of(late).state, "missed"); assert.equal(w.buys("AAA"), 0);
  // Webull's order read is down: it waits.
  w = world(); w.lost = 503; await go(w, at("20:30")); w.lost = null; const read = w.client.orderDetail; w.client.orderDetail = async () => { throw Object.assign(new Error("busy"), { status: 503 }); }; await go(w, D("15:12")); assert.equal(w.of(late).state, "entering"); w.client.orderDetail = read; await go(w, D("15:15")); assert.equal(w.of(late).state, "missed");
  // Webull once took it in and now does not know it: a person looks, as before.
  w = world(); await go(w, at("20:30")); w.of(late).entryAttempts[0].status = "UNKNOWN"; w.orders.clear(); await go(w, D("15:12")); assert.equal(w.of(late).needsReview, true);
});

await ok("a refused order whose own read failed does not hold the account's buys", async () => {
  const w = world(), other = opt("macro", "BBB", 2, { entryDate: "2026-12-15T15:15:00Z" }), read = w.client.orderDetail; let n = 0; w.lost = 503; await w.run("2026-12-15T15:12:00Z", [FLO]);
  w.lost = 417; w.client.orderDetail = async (...a) => { if (++n === 2) throw Object.assign(new Error("busy"), { status: 503 }); return read(...a); }; await w.run("2026-12-15T15:14:00Z", [FLO]); w.lost = null; w.client.orderDetail = read;
  for (const m of ["17", "20", "23"]) { await w.run(`2026-12-15T15:${m}:00Z`, [FLO, other]); w.fillMirror(`2026-12-15T15:${m}:30Z`); } assert.equal(w.of(FLO).state, "open"); assert.equal(w.buys("BBB"), 1); assert.equal(w.ledger.reconciliation.status, "matched");
  // One saved that way before the repair: read again, then let go.
  const x = world(); x.lost = 417; await x.run("2026-12-15T15:12:00Z", [FLO]); const a = x.of(FLO).entryAttempts[0]; assert.equal(a.status, "REJECTED"); a.lookupFailed = true; x.lost = null; for (const m of ["15", "18"]) await x.run(`2026-12-15T15:${m}:00Z`, [FLO, other]); assert.equal(!!x.of(FLO).entryAttempts[0].lookupFailed, false); assert.equal(x.buys("BBB"), 1);
});

await ok("twenty resting stops use up the call limit's room: a lost buy, a refused one and a retried core buy still get their turn in the first run", async () => {
  const at = (h) => `2026-12-15T${h}:00Z`, late = opt("flow", "AAA", 4, { entryDate: at("16:00") }), core = shr("momentum", "MOMX", 20, { entryDate: at("16:00") });
  const busy = async (last) => {
    const w = world(), many = Array.from({ length: 20 }, (_, i) => shr("reversion", "S" + String.fromCharCode(65 + i), 10, { stopLevel: 80, lastSpot: 100, entrySpot: 100 }));
    for (let m = 12; m < 45; m += 3) { await w.run(at(`15:${m}`), many); w.fillMirror(at(`15:${m}`)); }
    assert.equal([...w.orders.values()].filter((o) => o.status === "SUBMITTED" && o.body.order_type === "STOP_LOSS").length, 20); w.all = [...many, last]; return w;
  };
  // No answer to the buy, and Webull never got it: closed out at the next session's first run, other buys go on.
  let w = await busy(late); w.lost = 503; await w.run(at("16:00"), w.all); w.lost = null; assert.equal(w.of(late).entryAttempts[0].status, "UNKNOWN");
  let s = await w.run(D("15:12"), w.all); assert.ok(s.readsDeferred >= 1, "the room is used up"); assert.equal(w.of(late).state, "missed"); assert.equal(s.alerts, 0);
  const n = later("NEW", D("15:14")); await w.run(D("15:14"), [...w.all, n]); assert.equal(w.buys(n.symbol), 1);
  // Refused, and the read of the refusal failed: read again first, then sent again and filled.
  w = await busy(late); w.lost = 417; await w.run(at("16:00"), w.all); w.lost = null; assert.equal(w.of(late).entryAttempts[0].status, "REJECTED"); w.of(late).entryAttempts[0].lookupFailed = true;
  s = await w.run(at("16:30"), w.all); assert.ok(s.readsDeferred >= 1); assert.equal(s.alerts, 0); w.fillMirror(at("16:30")); await w.run(at("16:32"), w.all); assert.equal(w.of(late).state, "open");
  // A core buy that missed: tried again the next day in that day's first run, and its fill is seen.
  w = await busy(core); await w.run(at("16:00"), w.all); for (const o of w.orders.values()) if (o.body.symbol === "MOMX") o.status = "EXPIRED"; for (const iso of [...["21:30", "22:30", "23:30"].map(at), ...["01:30", "03:30", "05:30", "07:30"].map(D)]) await w.run(iso, w.all); assert.equal(w.of(core).state, "missed", "read in the night's passes");
  w.all = [...w.all.slice(0, -1), { ...core, targetOn: "2026-12-16" }]; s = await w.run(D("16:10"), w.all); assert.ok(s.readsDeferred >= 1); assert.equal(w.buys("MOMX"), 2); w.fillMirror(D("16:10")); await w.run(D("16:12"), w.all); assert.equal(w.of(core).openQty, 20); assert.equal(w.ledger.reconciliation.status, "matched");
});

await ok("the server saves the last price of an expiring hand option in the Owner's own record", () => {
  const api = readFileSync(new URL("../api/auth/[action].js", import.meta.url), "utf8"); assert.match(api, /noteOwnerExpiries\(known, marks, Date\.now\(\), await ot\.expiryCloses\(known, marks, Date\.now\(\), readStock\)\)/); assert.match(api, /store\.get\(`\$\{s\}\.json`\)/);
});

await ok("the server follows old orders with the same switch, before the run and after it", () => {
  const api = readFileSync(new URL("../api/auth/[action].js", import.meta.url), "utf8");
  assert.match(api, /if \(envOn\(process\.env\.WEBULL_OWNER_ORDERS\)\) handReads = mirror\.handOrderReads\(client, ledger\);/); assert.match(api, /check: guard, follow: handReads,/); assert.match(api, /handReads && !summary\.skipped && Date\.now\(\) - leaseAt < 40000 \? await ot\.followOldOrders\(\{[^}]*list: false, spare: handReads\.left/);
});

await ok("the switch reaches the mirror, is on by default and turns off", () => {
  const api = readFileSync(new URL("../api/auth/[action].js", import.meta.url), "utf8");
  assert.match(api, /^ {2}"WEBULL_OWNER_ORDERS",$/m); assert.match(api, /if \(ot && envOn\(process\.env\.WEBULL_OWNER_ORDERS\)\) ownerSells = ot\.ownerSellReader\(/); assert.match(api, /owner, ownerSells,/);
  assert.equal(ownerSettingDef("WEBULL_OWNER_ORDERS").default, true); assert.equal(runtimeEnvOverrides({ version: 1, values: { WEBULL_OWNER_ORDERS: false } }).WEBULL_OWNER_ORDERS, "0");
});

console.log(`webull owner orders smoke: ${passed} checks passed`);
