// A review mark that outlived its cause (2026-12-30): one odd order answer
// from Webull marked a trade for good, and one marked trade holds every new
// buy. The mark clears once two looks a minute apart both show finished orders
// with the counts and contracts we ordered, and that same position held.
// Anything less stays for a person. In-memory broker, no credentials, nothing
// sent. Run: node scripts/webull-review-clear-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runWebullMirror, mergeEngineTrades, resolveOrderReview, checkReview, reviewLooksRight, reviewStop, describeReviewKinds, REVIEW_KIND_LABELS, LIVE_SIZING } from "../lib/webull-mirror.mjs";
import { EXIT_TRIES_NOTE } from "../lib/webull-sale-hold.mjs";
import { bindNewFilledGroups } from "../lib/webull-position-groups.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { pickTradeId } from "../lib/pick-trade-text.mjs";

const EXP = Date.UTC(2027, 2, 19) / 1000, ACCOUNT = "PAPER";
const ON = { reviewClear: true }, OFF = {}, SIZING = { ...LIVE_SIZING, riskUsd: 2000, stockMinUsd: 0, stockMaxUsd: 1e12 };
const single = (symbol, iso, strike = 100, expiry = EXP) => ({ symbol, side: "call", entryDate: iso, contract: { structure: "long", strike, expiry, mid: 5 } });
const spread = (symbol, iso, long = 110, short = 100) => ({ symbol, side: "put", entryDate: iso, contract: { structure: "debit_vertical", expiry: EXP, netDebit: 5, mid: 5,
  legs: [{ qty: 1, type: "put", strike: long, expiry: EXP }, { qty: -1, type: "put", strike: short, expiry: EXP }] } });
const shares = (symbol, iso) => ({ symbol, side: "call", engine: "reversion", tag: "REV", tradeId: `REV:${symbol}-S-01/05/27-10:00`, entryDate: iso, optionPnlPct: 0, contract: { structure: "shares", optionType: "call", shares: 120, mid: 5, usd: 600, costPct: 0.1 } });

// Orders are kept as sent; odd(order, answer) can twist one answer, and
// lose / drop / extra change what Webull says it holds.
function broker() {
  const orders = new Map(), sent = []; let ledger, odd = null, held = null, reads = 0;
  const net = () => {
    const out = new Map();
    for (const [id, o] of orders) if (o.filledQty) {
      const stock = !o.body.legs || o.body.instrument_type === "EQUITY", legs = stock ? [{ symbol: o.body.symbol }] : o.body.legs;
      const key = legs.map((l) => `${l.symbol}|${l.strike_price || ""}`).sort().join("+"), n = out.get(key) || { stock, legs, q: 0, id };
      n.q += (o.body.side === "SELL" ? -1 : 1) * o.filledQty; out.set(key, n);
    }
    return [...out.values()].filter((n) => n.q);
  };
  const row = (n) => n.stock ? { instrument_type: "EQUITY", symbol: n.legs[0].symbol, quantity: String(n.q) }
    : { position_id: "pos-" + n.id, instrument_type: "OPTION", symbol: n.legs[0].symbol, quantity: String(n.q), option_strategy: n.legs.length === 2 ? "VERTICAL" : "SINGLE",
        legs: n.legs.map((l, i) => ({ leg_id: `${n.id}-${i}`, symbol: l.symbol, option_type: l.option_type, option_expire_date: l.option_expire_date, option_exercise_price: l.strike_price })) };
  const client = {
    accountList: async () => [{ account_id: ACCOUNT }],
    balance: async () => ({ total_cash_balance: "1000000", account_currency_assets: [{ currency: "USD", cash_balance: "1000000", option_buying_power: "1000000", net_liquidation_value: "10000000" }] }),
    positions: async () => { const rows = net().map(row); return held ? held(rows) : rows; },
    placeOrder: async (_, [b]) => { sent.push({ s: b.symbol || b.legs[0].symbol, side: b.side }); orders.set(b.client_order_id, { body: b, status: "SUBMITTED", filledQty: 0 }); },
    orderDetail: async (_, c) => {
      reads++;
      const o = orders.get(c); if (!o) throw Object.assign(new Error("order not found"), { status: 404 });
      const qty = String(o.body.quantity || o.body.legs[0].quantity);
      const answer = { client_order_id: c, status: o.status, total_quantity: qty, filled_quantity: String(o.filledQty), filled_price: o.px ?? null, filled_time_at: o.at ?? null, fees: [], commission: {},
        ...(o.body.legs ? { legs: o.body.legs.map((l) => ({ ...l, quantity: qty })) } : {}) };
      return { orders: [odd ? { ...answer, ...odd(o, answer) } : answer] };
    },
    cancelOrder: async (_, c) => { orders.get(c).status = "CANCELLED"; },
  };
  return { sent, orders, client, get L() { return ledger; }, set L(v) { ledger = v; }, get reads() { return reads; },
    set odd(f) { odd = f; }, set held(f) { held = f; },
    of: (e) => ledger.trades[e.tradeId || pickTradeId(e)],
    buys: (s) => sent.filter((x) => x.s === s && x.side !== "SELL").length,
    fill(iso, keepStops = false) { for (const o of orders.values()) if (o.status === "SUBMITTED" && !(keepStops && /STOP/.test(o.body.order_type))) Object.assign(o, { status: "FILLED", filledQty: Number(o.body.quantity || o.body.legs[0].quantity || 1), px: o.body.limit_price, at: iso }); },
    async run(iso, open, closed = [], execution = ON, extra = {}) {
      const side = (engine) => ({ version: 1, builtAtIso: iso, open: open.filter((e) => !!e.engine === engine), closed: closed.filter((e) => !!e.engine === engine) });
      const acc = mergeEngineTrades(side(false), side(true), ledger, { shares: true });
      const r = await runWebullMirror({ client, accountId: ACCOUNT, acc, ledger, sizing: SIZING, nowMs: Date.parse(iso), quoteFn: async () => ({ bid: 4.95, ask: 5.05 }),
        checkpoint: async () => {}, clock: () => 0, pause: async () => {}, execution, ...extra });
      ledger = structuredClone(r.ledger); return r.summary;
    } };
}

const D = "2027-01-05T", at = (hm, s = "00") => `${D}${hm}:${s}Z`;
const NEXT = single("BBB", at("16:00"));
const COUNT = () => ({ status: "FILLED", filled_quantity: "0" }), LEGS = (_, a) => ({ legs: a.legs.map((l, i) => i ? l : { ...l, strike_price: "77" }) });
// One trade is bought and fills; Webull's answer to that first read is odd.
async function marked({ pick = single("AAA", at("15:00")), odd = COUNT, execution = ON } = {}) {
  const w = broker();
  await w.run(at("15:02"), [pick], [], execution); w.fill(at("15:02", "05"));
  w.odd = odd; const s = await w.run(at("15:05"), [pick], [], execution); w.odd = null;
  assert.equal(w.of(pick).needsReview, true, "the odd answer marks the trade");
  return { w, pick, s, t: () => w.of(pick), extra: {} };
}
// The same mark, set by a later read once the position was already matched.
async function markedLater({ pick = single("AAA", at("15:00")), odd = COUNT } = {}) {
  const w = broker(), last = () => w.L.trades[pick.tradeId || pickTradeId(pick)].entryAttempts.at(-1);
  await w.run(at("15:02"), [pick], [], OFF); w.fill(at("15:02", "05")); await w.run(at("15:03"), [pick], [], OFF); assert.ok(w.of(pick).brokerPosition);
  Object.assign(last(), { feeActual: null, lastEvidenceCheckIso: null }); w.odd = odd; await w.run(at("15:05"), [pick], [], OFF); w.odd = null; assert.equal(w.of(pick).needsReview, true);
  last().lastEvidenceCheckIso = null; return { w, pick, t: () => w.of(pick), extra: {} };
}
const still = (t, why) => assert.equal(t.needsReview, true, why);
let n = 0; const ok = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

await ok("without the repair one odd answer holds every new buy for good", async () => {
  const { w, pick, t } = await marked({ execution: OFF });
  for (const hm of ["15:07", "15:09", "15:30", "16:30", "17:30"]) await w.run(at(hm), hm < "16" ? [pick] : [pick, NEXT], [], OFF);
  still(t(), "the mark never clears"); assert.equal(t().reviewOkSinceIso, undefined);
  assert.equal(w.buys("BBB"), 0); assert.match(w.of(NEXT).note, /^Waiting/);
});

for (const [name, make] of [["a single option", () => single("AAA", at("15:00"))], ["a spread", () => spread("AAA", at("15:00"))], ["shares", () => shares("AAA", at("15:00"))]]) {
  await ok(`${name}: two good looks a minute apart clear the mark and the next buy goes out`, async () => {
    const { w, pick, s, t } = await marked({ pick: make() });
    assert.equal(t().reviewCode, "FILL_COUNT_MISMATCH"); assert.equal(describeReviewKinds(s).includes(REVIEW_KIND_LABELS.FILL_COUNT_MISMATCH), true);
    const one = await w.run(at("15:07"), [pick, NEXT]);
    still(t(), "one good look is not enough"); assert.equal(t().reviewOkSinceIso, at("15:07").replace("Z", ".000Z"));
    assert.equal(one.followUpNeeded, true, "the window comes back for the second look"); assert.equal(one.pendingKinds["marked trade waiting for its second look"], 1);
    assert.equal(w.buys("BBB"), 0, "buys still wait"); assert.equal(one.alerts, 1);
    const two = await w.run(at("15:09"), [pick, NEXT]);
    assert.equal(t().needsReview, false); assert.equal(t().reviewCode, null); assert.equal(t().note, null); assert.equal(t().reviewOkSinceIso, undefined);
    assert.equal(t().reviewClearedIso, at("15:09").replace("Z", ".000Z")); assert.equal(t().state, "open"); assert.equal(two.reviewsCleared, 1);
    assert.equal(two.alerts, 0); assert.equal(w.buys("BBB"), 1, "the waiting buy goes out in that same run"); assert.equal(w.buys("AAA"), 1, "nothing is bought twice");
  });
}

await ok("odd contracts are marked with their own code and clear the same way", async () => {
  for (const pick of [single("AAA", at("15:00")), spread("AAA", at("15:00"))]) {
    const { w, t } = await marked({ pick, odd: LEGS }); assert.equal(t().reviewCode, "ORDER_LEGS_MISMATCH");
    const s = await w.run(at("15:07"), [pick]); still(t()); assert.equal(s.followUpNeeded, true, "nothing else is pending"); await w.run(at("15:09"), [pick]); assert.equal(t().needsReview, false);
  }
});

await ok("a mark saved before marks had codes, with or without its note, clears too", async () => {
  for (const note of [null, "Broker returned inconsistent fill quantities."]) {
    const { w, pick, t } = await marked(); w.L.trades[pickTradeId(pick)].reviewCode = null; w.L.trades[pickTradeId(pick)].note = note;
    await w.run(at("15:07"), [pick]); await w.run(at("15:09"), [pick]); assert.equal(t().needsReview, false); assert.equal(t().note, null);
  }
});

await ok("two looks under a minute apart do not clear it; a third later one does", async () => {
  const { w, pick, t } = await marked();
  await w.run(at("15:07"), [pick]); await w.run(at("15:07", "59"), [pick]); still(t(), "59 seconds");
  assert.equal(t().reviewOkSinceIso, at("15:07").replace("Z", ".000Z"), "the first look keeps its time");
  await w.run(at("15:08"), [pick]); assert.equal(t().needsReview, false, "60 seconds");
});

await ok("a bad look in between starts the count again", async () => {
  const { w, pick, t } = await marked();
  await w.run(at("15:07"), [pick]); w.odd = COUNT; await w.run(at("15:09"), [pick]); w.odd = null;
  still(t()); assert.equal(t().reviewOkSinceIso, undefined);
  await w.run(at("15:11"), [pick]); still(t(), "only one good look since"); await w.run(at("15:13"), [pick]); assert.equal(t().needsReview, false);
});

await ok("a marked spread Webull lists as a group is matched to its position again", async () => {
  const { w, pick, t } = await marked({ pick: spread("AAA", at("15:00")) }); await w.run(at("15:06"), [pick], [], OFF);
  delete w.L.trades[pickTradeId(pick)].brokerPosition; for (const a of w.L.trades[pickTradeId(pick)].entryAttempts) delete a.brokerLegs;
  await w.run(at("15:07"), [pick]); assert.ok(t().brokerPosition?.positionId, "bound again"); assert.deepEqual(w.L.reconciliation.blockedTradeIds, []); still(t());
  await w.run(at("15:09"), [pick]); assert.equal(t().needsReview, false);
});

await ok("which position is whose: only a proven mark is matched, and unmarked trades as before", async () => {
  const legs = [{ side: "BUY", type: "CALL", strike: 100, expiry: "2027-03-19" }], wire = { symbol: "AAA", option_type: "CALL", option_expire_date: "2027-03-19" };
  const trade = (tradeId, needsReview) => ({ tradeId, symbol: "AAA", legs, openQty: 2, needsReview, entryAttempts: [{ clientOrderId: "o-" + tradeId, filledQty: 2, status: "FILLED", brokerLegs: [{ ...wire, side: "BUY", quantity: 1, strike_price: "100" }] }] });
  const rows = [{ position_id: "p1", quantity: "2", option_strategy: "SINGLE", legs: [{ ...wire, leg_id: "l1", option_exercise_price: "100" }] }];
  const bound = (list, proven) => { const L = { trades: Object.fromEntries(list.map((t) => [t.tradeId, t])) }; bindNewFilledGroups(L, rows, [], new Set(proven)); return list.filter((t) => t.brokerPosition).map((t) => t.tradeId).join(); };
  assert.equal(bound([trade("m", true)], []), ""); assert.equal(bound([trade("m", true)], ["m"]), "m"); assert.equal(bound([trade("u", false)], []), "u");
  assert.equal(bound([trade("u", false), trade("m", true)], []), "u", "an unmarked trade as before"); assert.equal(bound([trade("m", true), trade("n", true)], ["m"]), "", "two marked trades on one contract"); assert.equal(bound([trade("m", true), trade("u", false)], ["m"]), "u");
});

await ok("another stock's unexplained holdings keep the mark; it clears once they are explained", async () => {
  const w = broker(), pick = single("AAA", at("15:00")), other = single("CCC", at("15:00"));
  await w.run(at("15:02"), [pick, other]); w.fill(at("15:02", "05")); w.odd = (o) => o.body.symbol === "AAA" ? COUNT() : {}; await w.run(at("15:05"), [pick, other]); w.odd = null; still(w.of(pick)); assert.ok(!w.of(other).needsReview);
  w.held = (rows) => rows.map((r) => r.symbol === "CCC" ? { ...r, quantity: "1" } : r);
  for (const hm of ["15:07", "15:09"]) { await w.run(at(hm), [pick, other]); still(w.of(pick), hm); assert.ok(!w.L.reconciliation.blockedTradeIds.includes(pickTradeId(pick))); }
  w.held = null; await w.run(at("15:11"), [pick, other]); still(w.of(pick)); await w.run(at("15:13"), [pick, other]); assert.equal(w.of(pick).needsReview, false);
});

await ok("an odd answer between two good looks counts, whichever read of that run gets it", async () => {
  for (const oddRead of [1, 2]) {
    const { w, pick, t } = await marked(); await w.run(at("15:07"), [pick]); assert.ok(t().reviewOkSinceIso);
    let read = 0; w.L.trades[pickTradeId(pick)].entryAttempts.at(-1).feeActual = null; w.odd = () => ++read === oddRead ? COUNT() : {};
    await w.run(at("15:10"), [pick]); assert.ok(read > 1); still(t()); assert.equal(t().reviewOkSinceIso, undefined, "the count starts again"); w.odd = null;
    await w.run(at("15:12"), [pick]); still(t()); await w.run(at("15:14"), [pick]); assert.equal(t().needsReview, false);
  }
});

await ok("a finished order whose contracts once read wrong is read again and clears", async () => {
  const w = broker(), pick = spread("AAA", at("15:00")); await w.run(at("15:02"), [pick]); w.fill(at("15:02", "05")); await w.run(at("15:05"), [pick]); assert.ok(!w.of(pick).needsReview);
  const x = w.L.trades[pickTradeId(pick)]; delete x.brokerPosition; delete x.entryAttempts.at(-1).brokerLegs; w.odd = LEGS; await w.run(at("15:07"), [pick]); w.odd = null;
  assert.equal(w.of(pick).reviewCode, "ORDER_LEGS_MISMATCH"); assert.equal(w.of(pick).entryAttempts.at(-1).lookupFailed, true);
  await w.run(at("15:09"), [pick]); still(w.of(pick)); await w.run(at("15:11"), [pick]); assert.equal(w.of(pick).needsReview, false); assert.ok(w.of(pick).brokerPosition);
});

await ok("a second trade in the same contracts keeps an unmatched marked spread for a person", async () => {
  const { w, pick, t } = await marked({ pick: spread("AAA", at("15:00")) }), twin = spread("AAA", at("15:01"));
  const L = w.L, id = pickTradeId(twin); L.trades[id] = { ...structuredClone(L.trades[pickTradeId(pick)]), tradeId: id };
  for (const x of [pickTradeId(pick), id]) { delete L.trades[x].brokerPosition; for (const a of L.trades[x].entryAttempts) delete a.brokerLegs; }
  await w.run(at("15:07"), [pick, twin]); await w.run(at("15:09"), [pick, twin]); still(t()); assert.equal(t().brokerPosition, undefined);
});

await ok("a refused order beside the filled one does not keep the mark; three refusals do", async () => {
  for (const [refusals, clears] of [[1, true], [2, true], [3, false]]) {
    const { w, pick, t } = await marked(), x = w.L.trades[pickTradeId(pick)];
    for (let i = 0; i < refusals; i++) x.entryAttempts.unshift({ phase: "entry", clientOrderId: "refused-" + i, quantity: 1, filledQty: 0, status: "REJECTED", sentIso: at("15:01") });
    await w.run(at("15:07"), [pick]); await w.run(at("15:09"), [pick]); assert.equal(!t().needsReview, clears, `${refusals} refusals`);
  }
});

// Everything below must stay marked, however often Webull is asked.
// Each case starts three ways: right after the odd answer; from a mark the
// earlier version left behind once the order itself had been read well again;
// and from one set on a position that was already matched.
const never = async (name, change, { closed = [], open, mark = {}, execution = ON } = {}) => ok(`stays marked: ${name}`, async () => {
  for (const start of ["fresh", "left behind", "matched before"]) {
    const m = await (start === "matched before" ? markedLater : marked)(mark), { w, pick, t } = m; if (start !== "fresh") { await w.run(at("15:06"), [pick], [], OFF); assert.equal(t().filledQty, t().requestedQty); assert.ok(t().entryAttempts.every((a) => !a.lookupFailed)); }
    await change?.({ ...m, x: w.L.trades[pickTradeId(pick)] });
    for (const hm of ["15:07", "15:09", "15:20", "16:10"]) {
      await w.run(at(hm), hm < "16" ? open || [pick] : [...(open || [pick]), NEXT], closed.map((c) => ({ ...pick, ...c })), execution, m.extra);
      still(t(), `${hm}, ${start}`); assert.equal(t().reviewOkSinceIso, undefined, "not even a first good look");
    }
    assert.equal(w.buys("BBB"), 0, "new buys keep waiting");
  }
});
const first = (w) => [...w.orders.values()][0];
await never("Webull still gives another count", ({ w }) => { w.odd = COUNT; });
await never("Webull still gives other contracts", ({ w }) => { w.odd = LEGS; }, { mark: { odd: LEGS } });
await never("Webull gives no contracts at all", ({ w }) => { w.odd = () => ({ legs: undefined }); });
await never("the order can't be read", ({ w }) => { w.odd = () => { throw Object.assign(new Error("gateway timeout"), { status: 504 }); }; });
await never("the filled order can't be found", ({ w }) => { w.odd = () => { throw Object.assign(new Error("order not found"), { status: 404 }); }; });
await never("a cancelled order is still working at Webull", ({ w, x }) => { x.entryAttempts.unshift({ phase: "entry", clientOrderId: "late", quantity: 6, filledQty: 0, status: "CANCELLED", sentIso: at("15:01") }); w.orders.set("late", { ...first(w), status: "SUBMITTED", filledQty: 0 }); });
await never("the order is not finished at Webull", ({ w }) => { w.odd = () => ({ status: "SUBMITTED" }); });
const KEY = "AAA|2027-03-19|CALL|100", OWN = (options, working) => ({ options: options ? { [KEY]: options } : {}, equities: {}, working: { shares: {}, options: working ? { [KEY]: working } : {} } });
await never("an order of the Owner's may explain a missing contract", ({ w, extra }) => { extra.owner = OWN(0, { up: 0, down: 50 }); w.held = (rows) => rows.map((r) => ({ ...r, quantity: "1" })); });
await never("the Owner sold into the position by hand", ({ w, extra }) => { extra.owner = OWN(-1); w.held = (rows) => rows.map((r) => ({ ...r, quantity: String(r.quantity - 1) })); });
await never("Webull holds more than we bought", ({ w }) => { w.held = (rows) => rows.map((r) => ({ ...r, quantity: "9" })); });
await never("Webull holds fewer than we bought", ({ w }) => { w.held = (rows) => rows.map((r) => ({ ...r, quantity: "1" })); });
await never("shares of the stock appear that nobody ordered", ({ w }) => { w.held = (rows) => [...rows, { instrument_type: "EQUITY", symbol: "AAA", quantity: "100" }]; });
await never("a second position in the same contract appears", ({ w }) => { w.held = (rows) => [...rows, ...rows.map((r) => ({ ...r, position_id: "other", legs: r.legs.map((l) => ({ ...l, leg_id: "other" })) }))]; });
await never("the holdings can't be read", ({ w }) => { w.held = () => { throw new Error("down"); }; });
await never("only part of the order filled", ({ w, x }) => { x.requestedQty = 2; for (const a of x.entryAttempts) a.quantity = 2; const o = first(w); o.body = { ...o.body, quantity: "2" }; });
await never("the trade is closed on our record", null, { open: [], closed: [{ exitDate: at("15:06"), status: "stopped", exitMid: 4.95, optionPnlPct: -1 }] });
await never("the trade is missing from our record", null, { open: [] });
await never("the stock split", ({ x }) => { x.splitFlagged = true; });
await ok("stays marked: the option is about to expire, or has expired", async () => {
  for (const day of ["2027-01-22T", "2027-01-25T"]) {
    const { w, pick, t } = await marked({ pick: single("AAA", at("15:00"), 100, Date.UTC(2027, 0, 22) / 1000) }); await w.run(at("15:06"), [pick], [], OFF);
    for (const hm of ["15:07", "15:09"]) { await w.run(`${day}${hm}:00Z`, [pick]); still(t(), day + hm); assert.equal(t().reviewOkSinceIso, undefined); }
  }
});
await never("the switch is off", null, { execution: OFF });

await ok("a position gone at Webull settles by the flat rule, as before, never by this one", async () => {
  const ends = [];
  for (const execution of [ON, OFF]) {
    const { w, pick, t } = await marked({ execution }); assert.ok(t().requestedQty > 1); w.held = () => [];
    for (const hm of ["15:07", "15:09", "15:20"]) await w.run(at(hm), [pick], [], execution);
    assert.equal(t().state, "settled"); assert.equal(t().reviewClearedIso, undefined); ends.push(t());
  }
  assert.deepEqual(ends[0], ends[1]);
});

await ok("marks with another cause are not this rule's to clear", async () => {
  for (const code of ["SETTLED_UNSOLD", "EXIT_TRIES_USED", "CANCEL_UNCONFIRMED", "EOD_ORDER_UNCONFIRMED", "FILL_PRICE_UNCONFIRMED", "SOMETHING_NEW"]) assert.equal(checkReview({ needsReview: true, reviewCode: code }), false, code);
  for (const code of [null, undefined, "FILL_COUNT_MISMATCH", "ORDER_LEGS_MISMATCH", "RECORD_MISSING"]) assert.equal(checkReview({ needsReview: true, reviewCode: code }), true);
  assert.equal(checkReview({ needsReview: false }), false);
});

await ok("a trade that went missing from the record and came back clears", async () => {
  const w = broker(), pick = single("AAA", at("15:00"));
  await w.run(at("15:02"), [pick]); w.fill(at("15:02", "05")); await w.run(at("15:05"), [pick]); assert.ok(!w.of(pick).needsReview);
  await w.run(at("15:07"), []); assert.equal(w.of(pick).needsReview, true); assert.equal(w.of(pick).reviewCode, "RECORD_MISSING");
  await w.run(at("15:09"), [pick]); await w.run(at("15:11"), [pick]); assert.equal(w.of(pick).needsReview, false);
});

await ok("many open orders: the marked trade is read first, so the call limit can't leave it out for good", async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ ...shares("S" + String.fromCharCode(65 + i), at("15:00")), stopLevel: 4, lastSpot: 5, entrySpot: 5 }));
  const w = broker(), pick = spread("AAA", at("15:00")), all = [pick, ...many], x = { ...ON, restingStops: true };
  for (let m = 2; m < 32; m += 3) { const hm = `15:${String(m).padStart(2, "0")}`; await w.run(at(hm), all, [], x); w.fill(at(hm, "30"), true); }
  assert.equal([...w.orders.values()].filter((o) => o.status === "SUBMITTED").length, 20, "twenty resting stops work at Webull");
  Object.assign(w.L.trades[pickTradeId(pick)], { needsReview: true, reviewCode: null, note: null });
  const s = await w.run(at("16:30"), all, [], x); assert.ok(s.readsDeferred >= 1, "the call limit is used up"); still(w.of(pick)); assert.ok(w.of(pick).reviewOkSinceIso, "and yet the first look is done");
  await w.run(at("17:30"), all, [], x); assert.equal(w.of(pick).needsReview, false);
});

await ok("the public log says in fixed words why a mark stays", async () => {
  const kind = (s) => Object.keys(s.reviewKinds || {}).join(); const L0 = REVIEW_KIND_LABELS.FILL_COUNT_MISMATCH;
  const m = await marked(), { w, pick } = m; assert.equal(kind(await w.run(at("15:07"), [pick])), `${L0}: first good look (Top Picks)`);
  w.odd = COUNT; assert.equal(kind(await w.run(at("15:09"), [pick])).split(",")[0], `${L0}: an order differs (Top Picks)`); w.odd = null;
  w.L.webullCalls = { orderDetail: Array(27).fill(Date.parse(at("15:20"))) }; assert.equal(kind(await w.run(at("15:20", "30"), [pick])), `${L0}: orders not read yet (Top Picks)`);
  w.held = (rows) => rows.map((r) => ({ ...r, quantity: "1" })); assert.match(kind(await w.run(at("15:25"), [pick])), /: holdings differ \(Top Picks\)/); w.held = null;
  const legacy = await marked(); Object.assign(legacy.w.L.trades[pickTradeId(legacy.pick)], { reviewCode: null }); assert.equal(kind(await legacy.w.run(at("15:07"), [])).split(",")[0], "trade missing from the record: not on our record (Top Picks)");
  const off = await marked({ execution: OFF }); assert.equal(kind(await off.w.run(at("15:07"), [off.pick], [], OFF)).split(",")[0], `${L0} (Top Picks)`, "switch off: as before");
});

await ok("the call limit: no read room says nothing either way", async () => {
  const { w, pick, t } = await marked(); await w.run(at("15:07"), [pick]); const since = t().reviewOkSinceIso; assert.ok(since);
  const now = Date.parse(at("15:09")); w.L.webullCalls = { orderDetail: Array(27).fill(now - 1000) };
  const s = await w.run(at("15:09"), [pick]); still(t()); assert.equal(t().reviewOkSinceIso, since, "the first look stands"); assert.ok(s.readsDeferred >= 1);
  w.L.webullCalls = { orderDetail: Array(27).fill(Date.parse(at("15:11"))) }; w.held = (rows) => rows.map((r) => ({ ...r, quantity: "1" })); await w.run(at("15:11", "30"), [pick]); w.held = null;
  still(t()); assert.equal(t().reviewOkSinceIso, undefined, "holdings that differ count, orders read or not"); await w.run(at("15:13"), [pick]); still(t());
  await w.run(at("15:15"), [pick]); assert.equal(t().needsReview, false);
});

await ok("an unmarked trade costs no extra read and is left alone", async () => {
  const count = async (execution) => { const w = broker(), pick = single("AAA", at("15:00"));
    await w.run(at("15:02"), [pick], [], execution); w.fill(at("15:02", "05")); await w.run(at("15:05"), [pick], [], execution); await w.run(at("15:07"), [pick], [], execution); await w.run(at("15:20"), [pick], [], execution);
    return { reads: w.reads, trade: w.of(pick), sent: w.sent.length }; };
  assert.deepEqual(await count(ON), await count(OFF));
});

await ok("weekly parts: two lots of one stock, one marked: it clears when Webull holds what both still have, and only then", async () => {
  const lot = (k, n, o = {}) => { const e = shares("AAA", at("15:00")); return { ...e, engine: "momentum", tag: "MOM", tradeId: `MOM:AAA-S-01/05/27-10:00-P${k}`, contract: { ...e.contract, shares: n, usd: n * 5 }, ...o }; };
  const one = lot(1, 120), two = lot(2, 80), only = (n) => (o, a) => (Number(a.total_quantity) === n ? COUNT() : {});
  const start = async () => { const w = broker(); await w.run(at("15:02"), [one, two]); w.fill(at("15:02", "05")); w.odd = only(120); await w.run(at("15:05"), [one, two]); w.odd = null; assert.equal(w.of(one).needsReview, true); assert.ok(!w.of(two).needsReview); return w; };
  let w = await start(); await w.run(at("15:07"), [one, two]); still(w.of(one), "one look"); await w.run(at("15:09"), [one, two]);
  assert.ok(!w.of(one).needsReview); assert.deepEqual([one, two].map((e) => w.of(e).openQty), [120, 80]); assert.equal(w.buys("AAA"), 2);
  // Webull holds the marked lot's own count, but not both lots together: it stays.
  w = await start(); w.held = (rows) => rows.map((r) => ({ ...r, quantity: "120" })); for (const hm of ["15:07", "15:09", "15:30"]) { await w.run(at(hm), [one, two]); still(w.of(one), hm); }
  // Part 2's lot has sold a quarter since: what is open counts, not what was bought.
  w = broker(); await w.run(at("15:02"), [one, two]); w.fill(at("15:02", "05")); await w.run(at("15:03"), [one, two]);
  const cut = { ...two, scale: { why: "resize", at: at("15:04"), date: "2027-01-05", kind: "shares", of: 80, qty: 20, frac: 0.25, last: 20, n: 1, pnlPct: 0, px: 5, parts: [] } };
  await w.run(at("15:05"), [one, cut]); w.fill(at("15:05", "30")); await w.run(at("15:08"), [one, cut]); assert.equal(w.of(two).openQty, 60);
  Object.assign(w.of(one).entryAttempts.at(-1), { feeActual: null, lastEvidenceCheckIso: null }); w.odd = only(120); await w.run(at("15:11"), [one, cut]); w.odd = null; still(w.of(one), "marked later"); w.of(one).entryAttempts.at(-1).lastEvidenceCheckIso = null;
  for (const hm of ["15:13", "15:15", "15:17"]) await w.run(at(hm), [one, cut]); assert.ok(!w.of(one).needsReview, w.of(one).note); assert.deepEqual([one, two].map((e) => w.of(e).openQty), [120, 60]);
});
await ok("after the mark clears the trade is sold like any other", async () => {
  const { w, pick, t } = await marked(); await w.run(at("15:07"), [pick]); await w.run(at("15:09"), [pick]);
  await w.run(at("15:30"), [], [{ ...pick, exitDate: at("15:29"), status: "stopped", exitMid: 4.95, optionPnlPct: -1 }]);
  assert.equal(w.sent.filter((x) => x.s === "AAA" && x.side === "SELL").length, 1); w.fill(at("15:30", "05"));
  await w.run(at("15:33"), [], [{ ...pick, exitDate: at("15:29"), status: "stopped", exitMid: 4.95, optionPnlPct: -1 }]); assert.equal(t().openQty, 0);
});

await ok("a mark that turns into a stuck sale is read as before the codes", async () => {
  const end = (code) => { const t = { needsReview: true, reviewCode: code, note: EXIT_TRIES_NOTE, state: "closed", openQty: 0, entryAttempts: [], exitAttempts: [] }; resolveOrderReview(t); return t; };
  assert.equal(end(null).needsReview, false); for (const code of ["FILL_COUNT_MISMATCH", "ORDER_LEGS_MISMATCH", "RECORD_MISSING"]) assert.deepEqual(end(code), end(null));
  const t = { needsReview: true, reviewCode: "FILL_COUNT_MISMATCH", note: "x", state: "open", openQty: 1, entryAttempts: [], exitAttempts: [] }; resolveOrderReview(t); assert.equal(t.reviewCode, "FILL_COUNT_MISMATCH");
});

await ok("each rule stands on its own", async () => {
  const { w, pick } = await marked(); await w.run(at("15:07"), [pick]);
  const t = structuredClone(w.of(pick)), good = { record: { closed: false }, expiry: { known: true, expired: false, due: false } };
  assert.equal(reviewLooksRight(t, good), true);
  for (const [why, x, o] of [["no record", {}, { record: null }], ["record closed", {}, { record: { closed: true } }], ["expiry unknown", {}, { expiry: { known: false } }], ["expired", {}, { expiry: { known: true, expired: true } }],
    ["expiry close due", {}, { expiry: { known: true, due: true } }], ["no expiry read", {}, { expiry: null }], ["split", { splitFlagged: true }], ["read as flat", { flatSinceIso: at("15:06") }], ["part filled", { requestedQty: 9 }], ["more than ordered", { requestedQty: 0 }],
    ["nothing open", { openQty: 0 }], ["being sold", { state: "exiting" }], ["sold more than bought", { closedQty: 99 }], ["not marked", { needsReview: false }]])
    { assert.equal(reviewLooksRight({ ...t, ...x }, { ...good, ...o }), false, why); assert.equal(why === "not marked", reviewStop({ ...t, ...x }, { ...good, ...o }) === null, why); }
  for (const [why, a] of [["order working", { status: "SUBMITTED" }], ["outcome unknown", { status: "UNKNOWN" }], ["read failed", { lookupFailed: true }]])
    assert.equal(reviewLooksRight({ ...t, entryAttempts: t.entryAttempts.map((e) => ({ ...e, ...a })) }, good), false, why);
  assert.equal(reviewLooksRight({ ...t, stopAttempts: [{ status: "SUBMITTED" }] }, good), false, "a resting stop still working");
  assert.equal(reviewLooksRight({ ...t, stopAttempts: Array(3).fill({ status: "REJECTED", filledQty: 0 }) }, good), false, "a stop refused three times");
  assert.equal(reviewLooksRight({ ...t, stopAttempts: Array(3).fill({ status: "REJECTED", filledQty: 0, notSent: true }) }, good), true, "never sent is not refused");
});

await ok("the switch is wired: on by default, off from Owner Settings, passed by the API", async () => {
  const def = ownerSettingDef("WEBULL_REVIEW_CLEAR"); assert.equal(def.default, true); assert.equal(def.scope, "site"); assert.equal(def.impact, "high"); assert.ok(def.warn);
  const api = readFileSync(new URL("../api/auth/[action].js", import.meta.url), "utf8");
  assert.ok(/reviewClear: envOn\(process\.env\.WEBULL_REVIEW_CLEAR\)/.test(api)); assert.ok(/^\s*"WEBULL_REVIEW_CLEAR",$/m.test(api));
  assert.ok(/WEBULL_REVIEW_CLEAR: "0"/.test(readFileSync(new URL("../lib/owner-settings.mjs", import.meta.url), "utf8")));
});

console.log(`webull-review-clear-smoke: ${n} checks passed`);
