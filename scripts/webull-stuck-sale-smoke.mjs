// A sale Webull keeps refusing (2026-12-22): it holds new buys in its own
// stock only, and its review clears once the sale goes through. In-memory
// broker, no credentials, nothing sent. Run: node scripts/webull-stuck-sale-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runWebullMirror, saleReviewOnly, resolveOrderReview, brokerErrorOf, describeReviewKinds, ledgerToTestTrades } from "../lib/webull-mirror.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { pickTradeId } from "../lib/pick-trade-text.mjs";
import { webullSettleMap } from "../lib/engines/webull-settle.mjs";

const EXP = Date.UTC(2027, 2, 19) / 1000;
const ACCOUNT = "PAPER";
const pick = (symbol, iso, strike = 100) => ({ symbol, side: "call", entryDate: iso, contract: { structure: "long", strike, expiry: EXP, mid: 5 } });
const ON = { exitChase: true, restingStops: true, handCloses: true, saleHold: true };
const DAY1 = ["15:15", "15:17", "15:19", "15:21", "15:23", "16:14", "16:16", "16:18", "16:20", "16:23", "18:39", "18:42", "18:44"].map((h) => `2026-12-16T${h}:00Z`);

function broker() {
  const orders = new Map(), sent = [], refuse = new Set(), silent = new Set(); let ledger, hidden = false;
  const legKey = (l) => `${l.symbol}|${l.strike_price}`;
  const client = {
    accountList: async () => [{ account_id: ACCOUNT }],
    balance: async () => ({ total_cash_balance: "1000000", account_currency_assets: [{ currency: "USD", cash_balance: "1000000", option_buying_power: "1000000", net_liquidation_value: "10000000" }] }),
    positions: async () => {
      const net = new Map();
      for (const o of orders.values()) if (o.filledQty) { const l = o.body.legs[0], k = legKey(l), n = net.get(k) || { l, q: 0 }; n.q += (l.side === "BUY" ? 1 : -1) * o.filledQty; net.set(k, n); }
      return [...net.values()].filter((n) => n.q && !hidden).map((n) => ({ instrument_type: "OPTION", symbol: n.l.symbol, quantity: n.q, legs: [{ ...n.l, quantity: n.q, side: undefined }] }));
    },
    placeOrder: async (_, [b]) => {
      const s = b.symbol || b.legs[0].symbol; sent.push({ s, side: b.side });
      if (b.side === "SELL" && refuse.has(s)) throw Object.assign(new Error("Webull /trading/orders/place: position 123456789 is locked for account ABCDEF123456789"), { status: 417, code: "TEST_REFUSED" });
      if (b.side === "SELL" && silent.has(s)) throw Object.assign(new Error("gateway timeout"), { status: 504 });
      orders.set(b.client_order_id, { body: b, status: "SUBMITTED", filledQty: 0 });
    },
    orderDetail: async (_, c) => { const o = orders.get(c); if (!o) throw Object.assign(new Error("order not found"), { status: 404 }); return { orders: [{ client_order_id: c, status: o.status, filled_quantity: String(o.filledQty), filled_price: o.px ?? null, filled_time_at: o.at ?? null }] }; },
    cancelOrder: async (_, c) => { orders.get(c).status = "CANCELLED"; },
  };
  return { sent, refuse, silent, client, hide(v) { hidden = v; }, get L() { return ledger; }, set L(v) { ledger = v; },
    of: (e) => ledger.trades[pickTradeId(e)],
    buys: (s) => sent.filter((x) => x.side === "BUY" && (!s || x.s === s)).length,
    fill(iso) { for (const o of orders.values()) if (o.status === "SUBMITTED") Object.assign(o, { status: "FILLED", filledQty: Number(o.body.quantity || o.body.legs[0].quantity || 1), px: o.body.limit_price, at: iso }); },
    async run(iso, open, closed, execution = ON, extra = {}) {
      const r = await runWebullMirror({ client, accountId: ACCOUNT, acc: { builtAtIso: iso, open, closed }, ledger, nowMs: Date.parse(iso), quoteFn: async () => ({ bid: 4.95, ask: 5.05 }),
        checkpoint: async () => {}, clock: () => 0, pause: async () => {}, execution, ...extra });
      ledger = r.ledger; return r.summary;
    } };
}
const AAA = pick("AAA", "2026-12-15T15:10:00Z"), SOLD = { ...AAA, exitDate: "2026-12-16T15:10:00Z", status: "stopped", exitMid: 4.95, optionPnlPct: -2 };
// AAA bought on Dec 15; its sale is refused (or not answered) 12 times on Dec 16.
async function stuck({ how = "refuse", execution = ON } = {}) {
  const w = broker();
  await w.run("2026-12-15T15:12:00Z", [AAA], [], execution); w.fill("2026-12-15T15:12:05Z"); await w.run("2026-12-15T15:15:00Z", [AAA], [], execution);
  assert.equal(w.of(AAA).state, "open"); w[how].add("AAA");
  const seen = []; for (const iso of DAY1) seen.push(await w.run(iso, [], [SOLD], execution));
  return { w, seen };
}
let n = 0; const ok = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

await ok("12 refusals: named as refusals, Webull's own answer kept, then a coded review", async () => {
  const { w, seen } = await stuck(), t = w.of(AAA);
  assert.deepEqual(seen.slice(0, 12).map((s) => s.errorKinds), Array(12).fill({ "order refused by Webull": 1 }));
  assert.equal(seen[12].errors, 0); assert.equal(describeReviewKinds(seen[12]), "1 sale not filled after 12 tries (Top Picks)");
  assert.equal(t.reviewCode, "EXIT_TRIES_USED"); assert.equal(saleReviewOnly(t), true);
  assert.match(t.note, /^Exit still unfilled after 12 attempts this session; check Webull\. .*Webull's last answer: position … is locked for account …$/);
  assert.deepEqual(t.exitAttempts.at(-1).brokerError, { status: 417, code: "TEST_REFUSED", text: "position … is locked for account …" });
  assert.equal(ledgerToTestTrades(w.L).find((x) => x.symbol === "AAA").attempts.at(-1).brokerError.code, "TEST_REFUSED");
});

await ok("another stock is still bought, a new trade in the same stock waits, the run stays an alert", async () => {
  const { w } = await stuck(), b = pick("BBB", "2026-12-16T19:00:00Z"), a2 = pick("AAA", "2026-12-16T19:00:00Z", 110);
  const s = await w.run("2026-12-16T19:02:00Z", [b, a2], [SOLD]);
  assert.equal(w.buys("BBB"), 1); assert.equal(w.buys("AAA"), 1, "only the first AAA buy of Dec 15");
  assert.match(w.of(a2).note, /^Waiting: a sale in this stock/); assert.equal(s.alerts, 1); assert.equal(s.followUpNeeded, true, "BBB's order is followed up");
  w.fill("2026-12-16T19:02:05Z");
  assert.equal((await w.run("2026-12-16T19:06:00Z", [b, a2], [SOLD])).followUpNeeded, false, "the stuck sale alone does not keep the window going");
  await w.run("2026-12-16T21:05:00Z", [b, a2], [SOLD]);
  assert.equal(w.of(a2).state, "missed"); assert.match(w.of(a2).note, /A sale in this stock had not gone through at Webull/, "the missed buy says why");
});

await ok("the sale goes through the next day: closed, review cleared, that stock can be bought again", async () => {
  const { w } = await stuck(); w.refuse.clear();
  await w.run("2026-12-17T15:12:00Z", [], [SOLD]); w.fill("2026-12-17T15:12:05Z"); const s = await w.run("2026-12-17T15:15:00Z", [], [SOLD]);
  assert.equal(w.of(AAA).state, "closed"); assert.equal(w.of(AAA).needsReview, false); assert.equal(w.of(AAA).reviewCode, null); assert.equal(s.alerts, 0);
  const a2 = pick("AAA", "2026-12-17T16:00:00Z", 110); await w.run("2026-12-17T16:02:00Z", [a2], [SOLD]); assert.equal(w.buys("AAA"), 2);
});

await ok("switch off: the old hold on every buy, but it still ends when the sale goes through", async () => {
  const off = { ...ON, saleHold: false }, { w } = await stuck({ execution: off }), b = pick("BBB", "2026-12-16T19:00:00Z");
  await w.run("2026-12-16T19:02:00Z", [b], [SOLD], off); assert.equal(w.buys("BBB"), 0);
  w.refuse.clear(); await w.run("2026-12-17T15:12:00Z", [], [SOLD], off); w.fill("2026-12-17T15:12:05Z"); await w.run("2026-12-17T15:15:00Z", [], [SOLD], off);
  const c = pick("CCC", "2026-12-17T16:00:00Z"); await w.run("2026-12-17T16:02:00Z", [c], [SOLD], off); assert.equal(w.buys("CCC"), 1);
});

await ok("a ledger saved before this change (review without a code) is recoded and stops holding the account", async () => {
  for (const note of ["Exit still unfilled after 12 attempts this session; check Webull. Last DAY order remains monitored.", "Exit needs a usable quote and valid net price; no order sent."]) {
    const { w } = await stuck({ execution: { ...ON, saleHold: false } }), t = w.of(AAA);
    t.reviewCode = null; t.note = note; for (const a of t.exitAttempts) delete a.brokerError;
    const b = pick("BBB", "2026-12-16T19:00:00Z"); await w.run("2026-12-16T19:02:00Z", [b], [SOLD]);
    assert.equal(w.of(AAA).reviewCode, "EXIT_TRIES_USED", note); assert.equal(w.buys("BBB"), 1, note);
  }
});

await ok("any other review without a code is left alone and still holds every buy", async () => {
  for (const note of ["Broker returned inconsistent fill quantities; check Webull.", "Expiry calendar unavailable; new entry blocked, review closing exposure."]) {
    const { w } = await stuck({ execution: { ...ON, saleHold: false } }), t = w.of(AAA); t.reviewCode = null; t.note = note;
    const b = pick("BBB", "2026-12-16T19:00:00Z"); await w.run("2026-12-16T19:02:00Z", [b], [SOLD]);
    assert.equal(w.of(AAA).reviewCode, null, note); assert.equal(w.of(AAA).note, note); assert.equal(w.buys("BBB"), 0, note);
  }
});

await ok("a sale with no answer (outcome unknown) still holds every buy", async () => {
  const { w, seen } = await stuck({ how: "silent" }), b = pick("BBB", "2026-12-16T19:00:00Z");
  assert.deepEqual(seen[0].errorKinds, { "submission not acknowledged": 1 });
  await w.run("2026-12-16T19:02:00Z", [b], [SOLD]); assert.equal(w.buys("BBB"), 0);
});

await ok("holdings that differ from Webull still hold every buy", async () => {
  const { w } = await stuck(), b = pick("BBB", "2026-12-16T19:00:00Z"); w.hide(true);
  await w.run("2026-12-16T19:02:00Z", [b], [SOLD]); assert.equal(w.buys("BBB"), 0);
});

await ok("a sale still unfilled at the close is held the same way, and clears when sold", async () => {
  const { w } = await stuck();
  for (const h of ["20:51", "20:55", "21:00:10"]) await w.run(`2026-12-16T${h.length === 5 ? h + ":00" : h}Z`, [], [SOLD], ON, { endOfDayOnly: true });
  assert.equal(w.of(AAA).reviewCode, "EOD_EXIT_UNFILLED"); assert.equal(saleReviewOnly(w.of(AAA)), true);
  const b = pick("BBB", "2026-12-17T15:10:00Z"); await w.run("2026-12-17T15:12:00Z", [b], [SOLD]); assert.equal(w.buys("BBB"), 1);
  w.refuse.clear(); await w.run("2026-12-17T15:20:00Z", [b], [SOLD]); w.fill("2026-12-17T15:20:05Z"); await w.run("2026-12-17T15:23:00Z", [b], [SOLD]);
  assert.equal(w.of(AAA).state, "closed"); assert.equal(w.of(AAA).needsReview, false);
});

await ok("engine trades the hold kept from being sent stay on the record; real misses do not", async () => {
  const off = { ...ON, saleHold: false }, { w } = await stuck({ execution: off });
  // Dec 16, 2 PM ET: two new trades are held; Webull has no order for either.
  const b = pick("BBB", "2026-12-16T19:00:00Z"), c = pick("CCC", "2026-12-16T19:00:00Z");
  await w.run("2026-12-16T19:02:00Z", [b, c], [SOLD], off); await w.run("2026-12-16T21:05:00Z", [b, c], [SOLD], off);
  assert.equal(w.buys("BBB") + w.buys("CCC"), 0); assert.equal(w.of(b).state, "missed"); assert.ok(w.of(b).saleHold);
  const NOW = Date.parse("2026-12-18T15:00:00Z"), kinds = (L) => Object.fromEntries([...webullSettleMap(L, NOW)].map(([k, v]) => [k.slice(0, 3), v.kind]));
  for (const t of [w.of(b), w.of(c)]) t.engine = "flow";
  assert.deepEqual(kinds(w.L), { BBB: "held", CCC: "held" });
  // The same ledger as the old code left it on Dec 17: no stamp, no code. One
  // trade had a quote problem, one an order, one was entered the day before.
  const old = structuredClone(w.L), of = (s) => Object.values(old.trades).find((t) => t.symbol === s); delete old.saleHoldStampedIso;
  for (const t of Object.values(old.trades)) { delete t.saleHold; if (t.symbol === "AAA") { t.reviewCode = null; t.note = "Exit still unfilled after 12 attempts this session; check Webull. Last DAY order remains monitored."; } }
  const like = (s, o) => { old.trades[s] = { ...structuredClone(of("CCC")), tradeId: s, symbol: s, ...o }; };
  like("DDD", { lastExecutionBlock: { phase: "entry", reason: "Quote unavailable; no order sent." } });
  like("EEE", { entryAttempts: [{ phase: "entry", status: "CANCELLED", filledQty: 0, quantity: 1 }] });
  like("FFF", { engineEntryIso: "2026-12-15T19:00:00Z" });
  like("GGG", { note: "Webull does not list this contract as tradable: x; no order sent." });
  const want = { BBB: "held", CCC: "held", DDD: "missed", EEE: "missed", FFF: "missed", GGG: "missed" };
  assert.deepEqual(kinds(old), want);
  // The first run with this code writes the stamp, so it holds after the sale goes through.
  w.L = old; w.refuse.clear(); await w.run("2026-12-17T15:12:00Z", [], [SOLD]); w.fill("2026-12-17T15:12:05Z"); await w.run("2026-12-17T15:15:00Z", [], [SOLD]);
  assert.equal(w.of(AAA).state, "closed"); assert.ok(w.L.saleHoldStampedIso); assert.deepEqual(kinds(w.L), want);
  // Without a stuck sale nothing is held.
  for (const t of Object.values(old.trades)) { delete t.saleHold; if (t.symbol === "AAA") t.needsReview = false; } delete old.saleHoldStampedIso;
  assert.equal(Object.values(kinds(old)).includes("held"), false);
});

await ok("sold by the old version first (closed, still marked, no code): the mark clears, buys restart, held trades stay on the record", async () => {
  const { w } = await stuck({ execution: { ...ON, saleHold: false } }), b = pick("BBB", "2026-12-16T19:00:00Z"), off = { ...ON, saleHold: false };
  await w.run("2026-12-16T19:02:00Z", [b], [SOLD], off); await w.run("2026-12-16T21:05:00Z", [b], [SOLD], off);
  w.refuse.clear(); await w.run("2026-12-17T15:12:00Z", [], [SOLD], off); w.fill("2026-12-17T15:12:05Z"); await w.run("2026-12-17T15:15:00Z", [], [SOLD], off);
  const t = w.of(AAA); assert.equal(t.state, "closed"); assert.equal(t.openQty, 0);
  // What the version before this change leaves behind after the same sale.
  Object.assign(t, { needsReview: true, reviewCode: null, note: "Exit still unfilled after 12 attempts this session; check Webull. Last DAY order remains monitored." });
  delete w.L.saleHoldStampedIso; delete w.of(b).saleHold; w.of(b).engine = "flow";
  const held = () => webullSettleMap(w.L, Date.parse("2026-12-18T15:00:00Z")).get(pickTradeId(b))?.kind;
  assert.equal(held(), "held", "the next build already sees it");
  const c = pick("CCC", "2026-12-17T16:00:00Z"), s = await w.run("2026-12-17T16:02:00Z", [c], [SOLD]);
  assert.equal(w.of(AAA).needsReview, false); assert.equal(w.of(AAA).reviewCode, null); assert.equal(w.buys("CCC"), 1); assert.equal(s.alerts, 0);
  assert.equal(held(), "held");
});

await ok("only a sale's own review counts: a cancel or an order in doubt does not", () => {
  const t = (x, a = {}) => ({ needsReview: true, reviewCode: "EXIT_TRIES_USED", openQty: 1, entryAttempts: [{ status: "FILLED" }], exitAttempts: [{ status: "REJECTED", ...a }], ...x });
  assert.equal(saleReviewOnly(t()), true); assert.equal(saleReviewOnly(t({ needsReview: false })), false); assert.equal(saleReviewOnly(t({ openQty: 0 })), false);
  for (const reviewCode of [null, "CANCEL_UNCONFIRMED", "EOD_ORDER_UNCONFIRMED", "FILL_PRICE_UNCONFIRMED", "SPLIT_REVIEW"]) assert.equal(saleReviewOnly(t({ reviewCode })), false, String(reviewCode));
  for (const status of ["UNKNOWN", "PREPARED", "CANCEL_FAILED"]) assert.equal(saleReviewOnly(t({}, { status })), false, status);
  assert.equal(saleReviewOnly(t({}, { lookupFailed: true })), false);
  const open = t({ note: "x" }); resolveOrderReview(open); assert.equal(open.needsReview, true, "never cleared while the position is open");
});

await ok("Webull's answer is trimmed and its account and order IDs are masked", () => {
  assert.deepEqual(brokerErrorOf(Object.assign(new Error("Webull /trading/orders/place: bad order 0352U72LQI6DT0KF41GK000000 for 12345678 " + "x".repeat(300)), { status: 400 })).text.slice(0, 22), "bad order … for … xxxx");
  assert.equal(brokerErrorOf(new Error("order msflo-a1b2c3d4 for CZ12AB34 needs 100 more shares at 12.50")).text, "order … for … needs 100 more shares at 12.50");
  assert.ok(brokerErrorOf(new Error("y ".repeat(300))).text.length <= 160); assert.deepEqual(brokerErrorOf(null), { status: null, code: null, text: null });
});

await ok("the switch reaches the mirror and turns off", () => {
  const api = readFileSync(new URL("../api/auth/[action].js", import.meta.url), "utf8");
  assert.match(api, /saleHold: envOn\(process\.env\.WEBULL_SALE_HOLD\)/); assert.match(api, /^ {2}"WEBULL_SALE_HOLD",$/m);
  assert.equal(ownerSettingDef("WEBULL_SALE_HOLD").default, true);
});
console.log(`webull stuck sale smoke passed (${n} checks)`);

// Review marks that clear by themselves (2026-12-30).
{
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [new URL("./webull-review-clear-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  assert.equal(r.status, 0, "webull-review-clear-smoke failed");
}
