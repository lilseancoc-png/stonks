#!/usr/bin/env node
// Webull answers that stop halfway (2027-01-02): the headers arrive, the text
// never ends. The client's time limit has to cover the text too, for a read
// and for an order, and an order cut off that way has an unknown outcome.
//   node scripts/webull-stalled-answer-smoke.mjs   (also run by npm run test:webull-mirror)
// A small server on this machine plays Webull, so the real fetch, its abort
// and its open connection are tested. No network, no real or paper order.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createWebullClient } from "../lib/webull-client.mjs";
import { runWebullMirror as runActual } from "../lib/webull-mirror.mjs";
import { pickTradeId } from "../lib/pick-trade-text.mjs";

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; } catch (err) { failed++; console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };

// mode: "stall" (headers and half the text, then nothing), "cut" (half the
// text, then the connection drops), "silent" (no answer at all), "ok".
let mode = "ok", status = 200, answer = {}, seen = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    seen.push({ path: req.url, body: body ? JSON.parse(body) : null });
    if (mode === "silent") return;
    const text = JSON.stringify(answer);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
    if (mode === "ok") return res.end(text);
    res.write(text.slice(0, Math.max(1, text.length >> 1)));
    if (mode === "cut") setTimeout(() => res.destroy(), 20);
  });
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const local = `http://127.0.0.1:${server.address().port}`;
const LIMIT = 250;
const client = createWebullClient({ appKey: "k", appSecret: "s", timeoutMs: LIMIT,
  fetchImpl: (url, init) => fetch(url.replace(/^https:\/\/[^/]+/, local), init) });
const order = { client_order_id: "x1", instrument_type: "EQUITY", market: "US", symbol: "AAPL", side: "BUY", quantity: "1" };

// Each call has to end by itself. Without the fix it never does, so the test
// has a limit of its own.
async function failureOf(run) {
  const t0 = Date.now();
  let timer;
  const never = new Promise((_, no) => { timer = setTimeout(() => no(new assert.AssertionError({ message: "the call never ended" })), 4000); });
  try { await Promise.race([run(), never]); }
  catch (err) { if (err instanceof assert.AssertionError) throw err; return { err, ms: Date.now() - t0 }; }
  finally { clearTimeout(timer); }
  throw new assert.AssertionError({ message: "the call did not fail" });
}

await ok("a whole answer is read as before", async () => {
  mode = "ok"; answer = { a: 1 };
  assert.deepEqual(await client.positions("A1"), { a: 1 });
  assert.deepEqual(await client.placeOrder("A1", [order]), { a: 1 });
});
await ok("a plain refusal keeps its status, code and words", async () => {
  mode = "ok"; status = 417; answer = { error_code: "SOME_CODE", message: "refused" };
  const { err } = await failureOf(() => client.placeOrder("A1", [order]));
  assert.deepEqual([err.name, err.status, err.code, /refused/.test(err.message)], ["WebullError", 417, "SOME_CODE", true]);
  status = 200; answer = {};
});

const calls = { read: () => client.positions("A1"), order: () => client.placeOrder("A1", [order]) };
for (const [what, run] of Object.entries(calls)) {
  for (const m of ["silent", "stall", "cut"]) {
    await ok(`${what}, ${m}: ends as a network failure with no status`, async () => {
      mode = m; answer = { data: "x".repeat(200) };
      const { err, ms } = await failureOf(run);
      assert.deepEqual([err.name, err.code, err.status], ["WebullError", "NETWORK", null]);
      if (m !== "cut") assert.ok(ms >= LIMIT - 20 && ms < LIMIT + 1500, `${ms} ms`);
    });
  }
}
await ok("a refusal whose text stalls is not read as a refusal", async () => {
  mode = "stall"; status = 417; answer = { error_code: "SOME_CODE", message: "refused" };
  const { err } = await failureOf(calls.order);
  assert.deepEqual([err.code, err.status], ["NETWORK", null]);
  status = 200;
});
await ok("no timer is left behind on any way out", async () => {
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout, open = new Set();
  globalThis.setTimeout = (fn, ms, ...a) => { const t = set(fn, ms, ...a); if (ms === 98765) open.add(t); return t; };
  globalThis.clearTimeout = (t) => { open.delete(t); clear(t); };
  try {
    const of = (fetchImpl) => createWebullClient({ appKey: "k", appSecret: "s", timeoutMs: 98765, fetchImpl });
    await of(async () => ({ ok: true, status: 200, text: async () => "{}" })).positions("A1");
    assert.equal(open.size, 0, "after a good answer");
    for (const f of [async () => { throw new Error("no line"); }, async () => ({ ok: true, status: 200, text: async () => { throw new Error("line lost"); } }),
      async () => ({ ok: false, status: 500, text: async () => "" })]) {
      await assert.rejects(of(f).positions("A1"));
      assert.equal(open.size, 0, "after a failure");
    }
  } finally { globalThis.setTimeout = set; globalThis.clearTimeout = clear; }
});

// The mirror: the order goes out through the real client and its answer
// stalls. Webull may or may not have it, so the mirror asks, never sends a
// second one beside it, and never counts it as refused or not sent.
const EXP = Date.UTC(2026, 11, 18) / 1000, T0 = Date.parse("2026-10-21T15:10:00Z");
const trade = { symbol: "NVDA", side: "call", entryDate: "2026-10-21T15:00:00.000Z", contract: { structure: "long", strike: 190, expiry: EXP, mid: 5 } };
const acc = { builtAtIso: "2026-10-21T15:02:00Z", open: [trade], closed: [] };
const mirrorClient = (known) => ({
  accountList: async () => [{ account_id: "PAPER1" }], positions: async () => [],
  placeOrder: (a, list) => client.placeOrder(a, list),
  orderDetail: async (_, id) => {
    if (!known) throw new Error("not found");
    return { orders: [{ client_order_id: id, status: "SUBMITTED", filled_price: null, filled_quantity: "0", filled_time_at: null }] };
  },
  cancelOrder: async () => ({}),
});
const runWebullMirror = (args) => runActual({ clock: () => 0, quoteFn: async () => ({ bid: 5, ask: 5 }), ...args });
const first = (ledger) => ledger.trades[pickTradeId(trade)].entryAttempts;
await ok("mirror: an order Webull took although its answer stalled is adopted", async () => {
  mode = "stall"; answer = { client_order_id: "x".repeat(40) }; seen = [];
  const { ledger } = await runWebullMirror({ client: mirrorClient(true), accountId: "PAPER1", acc, nowMs: T0 });
  assert.equal(seen.length, 1);
  assert.deepEqual([first(ledger).length, first(ledger)[0].status], [1, "SUBMITTED"]);
});
await ok("mirror: one Webull does not show stays unknown, and the same order ID is sent again", async () => {
  mode = "stall"; seen = [];
  let { ledger } = await runWebullMirror({ client: mirrorClient(false), accountId: "PAPER1", acc, nowMs: T0 });
  assert.deepEqual([first(ledger).length, first(ledger)[0].status], [1, "UNKNOWN"]);
  mode = "ok"; answer = {};
  ({ ledger } = await runWebullMirror({ client: mirrorClient(true), accountId: "PAPER1", acc, ledger: structuredClone(ledger), nowMs: T0 + 60000 }));
  const ids = seen.map((r) => r.body.new_orders[0].client_order_id);
  assert.equal(first(ledger).length, 1, "no second attempt");
  assert.equal(new Set(ids).size, 1, "never a second order ID");
});

server.closeAllConnections();
await new Promise((done) => server.close(done));
console.log(`Webull stalled answers: ${passed}/${passed + failed} checks passed.`);
