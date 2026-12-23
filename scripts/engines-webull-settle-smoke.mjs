// Webull settles (2026-12-11, owner from the Webull review: "build 1, 2").
//   lib/engines/webull-settle.mjs  which ledger trades settle the record
//   lib/engines/book.mjs           stepBook closes them as not counted
//   lib/webull-mirror.mjs          adoptOwnerHandCloses (an Owner's hand sale
//                                  of an engine option becomes its exit)
// The Owner's side (ownerSleeve's hand-sale candidates, a full mirror run and
// the Owner's record dropping the order) is in owner-trades-smoke.mjs, the
// one test file allowed to read lib/owner-trades.mjs.
// Run: node scripts/engines-webull-settle-smoke.mjs
import assert from "node:assert/strict";
import { webullSettleOf, webullSettleMap } from "../lib/engines/webull-settle.mjs";
import { stepBook, emptyRecord, emptyState } from "../lib/engines/book.mjs";
import { quoteContract } from "../lib/engines/contracts.mjs";
import { NOT_COUNTED, CLOSE_LABEL, engineSwitches } from "../lib/engines/config.mjs";
import { counted } from "../lib/engines/scorecard.mjs";
import { newTrade, updateQuantities, adoptOwnerHandCloses, orderIdPrefix } from "../lib/webull-mirror.mjs";
import { reconcilePositions } from "../lib/webull-reconciliation.mjs";

let n = 0, failed = 0;
function ok(name, fn) {
  try { fn(); n++; console.log(`  ✓ ${name}`); }
  catch (err) { failed++; console.log(`FAIL ${name}`); console.log(err?.stack || err); }
}

const NOW = "2026-12-11T16:00:00.000Z"; // 11:00 ET
const NOW_MS = Date.parse(NOW);

// --- which ledger trades settle -------------------------------------------------------------
const missedLedger = (o = {}) => ({
  tradeId: "FUN:NKE-P-11/20/26-11:04", engine: "fundamentals", symbol: "NKE", state: "missed", engineEntryIso: "2026-11-20T16:04:00.000Z",
  requestedQty: 6, filledQty: 0, closedQty: 0, openQty: 0, lastProcessedIso: "2026-11-20T21:00:00.000Z",
  entryAttempts: [{ phase: "entry", n: 1, status: "CANCELLED", filledQty: 0, quantity: 6 }], exitAttempts: [], ...o,
});
ok("a missed entry from an earlier day settles as missed", () => {
  assert.deepEqual(webullSettleOf(missedLedger(), NOW_MS), { kind: "missed", at: "2026-11-20T21:00:00.000Z" });
});
ok("a missed entry still inside its own window does not (the mirror may retry it)", () => {
  assert.equal(webullSettleOf(missedLedger({ engineEntryIso: "2026-12-11T15:00:00.000Z" }), NOW_MS), null);
  // An after-close entry stays fillable until the next regular close.
  assert.equal(webullSettleOf(missedLedger({ engineEntryIso: "2026-12-10T21:15:00.000Z" }), NOW_MS), null);
  assert.deepEqual(webullSettleOf(missedLedger({ engineEntryIso: "2026-12-10T21:15:00.000Z" }), Date.parse("2026-12-11T21:30:00.000Z"))?.kind, "missed");
});
ok("a working, unconfirmed, filled, manual or reviewed miss does not settle", () => {
  assert.equal(webullSettleOf(missedLedger({ entryAttempts: [{ phase: "entry", status: "WORKING", filledQty: 0 }] }), NOW_MS), null);
  assert.equal(webullSettleOf(missedLedger({ entryAttempts: [{ phase: "entry", status: "CANCELLED", lookupFailed: true }] }), NOW_MS), null);
  assert.equal(webullSettleOf(missedLedger({ filledQty: 1 }), NOW_MS), null);
  assert.equal(webullSettleOf(missedLedger({ entrySource: "manual" }), NOW_MS), null);
  assert.equal(webullSettleOf(missedLedger({ needsReview: true }), NOW_MS), null);
});
ok("a trade opened while the site was down stays on the record; one that was tried still settles", () => {
  const siteDown = { lastRunIso: "2026-12-04T21:30:00.000Z", sinceIso: NOW };
  assert.equal(webullSettleOf(missedLedger({ siteDown, entryAttempts: [] }), NOW_MS), null);
  assert.equal(webullSettleOf(missedLedger({ siteDown }), NOW_MS)?.kind, "missed");
  assert.equal(webullSettleOf(missedLedger({ entryAttempts: [] }), NOW_MS)?.kind, "missed", "an ordinary miss with no order sent settles as before");
});
ok("Top Picks trades and other states are never named", () => {
  const { engine, ...flag } = missedLedger(); void engine;
  assert.equal(webullSettleOf(flag, NOW_MS), null);
  for (const state of ["skipped", "open", "entering", "settled", "closed"]) assert.equal(webullSettleOf(missedLedger({ state }), NOW_MS), null, state);
});
ok("a hand close settles at its sale price; other closes do not", () => {
  const closed = { tradeId: "FUN:CRWV-P-12/02/26-11:03", engine: "fundamentals", state: "closed", mirrorCloseReason: "owner-hand-close", filledQty: 1, closedQty: 1,
    closeFillPrice: 7.35, closeFillIso: "2026-12-09T15:12:00.000Z", entryAttempts: [{ status: "FILLED", filledQty: 1 }], exitAttempts: [{ status: "FILLED", filledQty: 1 }] };
  assert.deepEqual(webullSettleOf(closed, NOW_MS), { kind: "hand-close", price: 7.35, at: "2026-12-09T15:12:00.000Z" });
  assert.equal(webullSettleOf({ ...closed, mirrorCloseReason: "resting-stop" }, NOW_MS), null);
  assert.equal(webullSettleOf({ ...closed, closedQty: 0 }, NOW_MS), null);
  assert.equal(webullSettleOf({ ...closed, closeFillPrice: null }, NOW_MS), null);
});
ok("the map keys engine trades by ID and survives a bad ledger", () => {
  const m = webullSettleMap({ trades: { a: missedLedger(), b: missedLedger({ tradeId: "X", engine: undefined }) } }, NOW_MS);
  assert.deepEqual([...m.keys()], ["FUN:NKE-P-11/20/26-11:04"]);
  assert.equal(webullSettleMap(null).size, 0); assert.equal(webullSettleMap({ trades: { x: null } }).size, 0);
});
ok("both closes are labeled and not counted; the switch is on unless set off", () => {
  for (const s of ["webull-missed", "owner-hand-close"]) { assert.ok(NOT_COUNTED.has(s), s); assert.ok(CLOSE_LABEL[s], s); }
  assert.equal(engineSwitches({}).webullSettle, true);
  assert.equal(engineSwitches({ ENGINES_WEBULL_SETTLE: "0" }).webullSettle, false);
});

// --- the book closes them ---------------------------------------------------------------------
const putTrade = (o = {}) => ({
  tradeId: "FUN:NKE-P-11/20/26-11:04", engine: "fundamentals", tag: "FUN", symbol: "NKE", side: "put", setup: "rank-bottom",
  entryDate: "2026-11-20T16:04:00.000Z", entrySpot: 64.1, lastSpot: 63.0, lastMid: 1.1, lastMarkDate: "2026-12-10",
  contract: { structure: "long", optionType: "put", strike: 37.5, expiry: "2027-01-15", mid: 1.2, bid: 1.15, ask: 1.25, iv: 0.4, qty: 6, flatQty: 6 },
  fill: { basis: "ask-bid", entry: 1.25, entryMid: 1.2 },
  exits: { tp: 50, stop: -50 }, optionPnlPct: -8, hiPct: 2, loPct: -9, sessions: 14, ...o,
});
const coreTrade = () => ({
  tradeId: "MOM:NKE-S-12/01/26-11:00", engine: "momentum", tag: "MOM", symbol: "NKE", side: "call", setup: "top-10",
  entryDate: "2026-12-01T16:00:00.000Z", entrySpot: 64, lastSpot: 63, lastMid: 63, lastMarkDate: "2026-12-10",
  contract: { structure: "shares", optionType: "call", shares: 40, mid: 64, usd: 2560, costPct: 0.2 }, exits: {}, optionPnlPct: -1.7, sessions: 8,
});
const chain = (bid, ask, spot = 63) => ({ spot, chains: { "2027-01-15": { c: [], p: [{ s: 37.5, b: bid, a: ask, iv: 0.4, oi: 900, v: 100 }] } } });
const input = (ch, o = {}) => ({
  nowIso: NOW, today: "2026-12-11", late: false, views: {}, ctx: {}, learn: false,
  engines: ["fundamentals", "momentum"],
  quote: (t) => quoteContract(t.contract?.structure === "shares" ? { spot: ch.spot, chains: {} } : ch, t.contract, { nowMs: NOW_MS }),
  pick: () => ({ skip: "test" }), coverage: null, ...o,
});
ok("a missed trade closes void with no cooldown or learning", () => {
  const state = emptyState(), record = emptyRecord();
  record.open = [putTrade()];
  const out = stepBook(state, record, input(chain(1.0, 1.1), { webullSettle: new Map([["FUN:NKE-P-11/20/26-11:04", { kind: "missed", at: "x" }]]) }));
  assert.equal(record.open.length, 0); assert.equal(out.closed.length, 1);
  const t = record.closed[0];
  assert.equal(t.status, "webull-missed"); assert.equal(t.outcome, "void"); assert.deepEqual(t.webullSettle, { kind: "missed", at: "x" });
  assert.equal(state.engines.fundamentals?.cooldown?.NKE, undefined);
  assert.equal(counted(t), false, "out of the scorecard");
});
ok("a hand close closes at the sale price, booked against the fill", () => {
  const state = emptyState(), record = emptyRecord();
  record.open = [putTrade({ tradeId: "T1" })];
  stepBook(state, record, input(chain(1.0, 1.1), { webullSettle: new Map([["T1", { kind: "hand-close", price: 1.5, at: "2026-12-09T15:12:00.000Z" }]]) }));
  const t = record.closed[0];
  assert.equal(t.status, "owner-hand-close"); assert.equal(t.outcome, "void");
  assert.equal(t.lastMid, 1.5); assert.equal(t.exitMid, 1.5); assert.equal(t.fill.exit, 1.5); assert.equal(t.fill.exitBasis, "webull-hand");
  assert.equal(t.optionPnlPct, 20, "(1.50 / 1.25 - 1)");
  assert.deepEqual(t.webullSettle, { kind: "hand-close", price: 1.5, at: "2026-12-09T15:12:00.000Z" });
});
ok("it wins over the trade's own stop on the same run, and over the never-trade close", () => {
  const state = emptyState(), record = emptyRecord();
  record.open = [putTrade({ tradeId: "T2" })];
  stepBook(state, record, input(chain(0.2, 0.3), { webullSettle: new Map([["T2", { kind: "missed" }]]) }));
  assert.equal(record.closed[0].status, "webull-missed");
  assert.equal(state.engines.fundamentals?.cooldown?.NKE, undefined, "a stop-level mark sets no cooldown");
});
ok("left coverage stays left coverage; core engines and unnamed trades are untouched; no map = as before", () => {
  let state = emptyState(), record = emptyRecord();
  record.open = [putTrade({ tradeId: "T3" })];
  stepBook(state, record, input(chain(1.0, 1.1), { coverage: new Set(["AAPL"]), webullSettle: new Map([["T3", { kind: "missed" }]]) }));
  assert.equal(record.closed[0].status, "left-coverage");
  state = emptyState(); record = emptyRecord();
  record.open = [coreTrade(), putTrade({ tradeId: "T4" })];
  stepBook(state, record, input(chain(1.0, 1.1), { webullSettle: new Map([["MOM:NKE-S-12/01/26-11:00", { kind: "missed" }]]) }));
  assert.equal(record.closed.length, 0); assert.equal(record.open.length, 2);
  state = emptyState(); record = emptyRecord();
  record.open = [putTrade({ tradeId: "T5" })];
  stepBook(state, record, input(chain(1.0, 1.1), { webullSettle: null }));
  assert.equal(record.closed.length, 0);
});

ok("a trade held back by a stuck sale stays open, and one already closed as missed is put back", () => {
  const state = emptyState(), record = emptyRecord(), id = "FUN:NKE-P-11/20/26-11:04", at = (kind) => ({ webullSettle: new Map([[id, { kind, at: "x" }]]) });
  record.open = [putTrade()];
  stepBook(state, record, input(chain(1.0, 1.1), at("held")));
  assert.equal(record.open.length, 1); assert.equal(record.closed.length, 0);
  const before = structuredClone(record.open[0]);
  stepBook(state, record, input(chain(1.0, 1.1), at("missed")));
  assert.equal(record.closed[0].status, "webull-missed");
  const out = stepBook(state, record, input(chain(1.0, 1.1), at("held")));
  assert.equal(record.closed.length, 0); assert.equal(record.open.length, 1); assert.equal(out.putBack.length, 1); assert.equal(out.opened.length, 0);
  const t = record.open[0], { putBack, ...rest } = t;
  assert.deepEqual(putBack, { at: NOW, offSince: NOW });
  for (const k of ["entryDate", "entrySpot", "contract", "exits", "optionPnlPct", "fill"]) assert.deepEqual(rest[k], before[k], k);
  for (const k of ["status", "outcome", "exitDate", "exitMid", "webullSettle"]) assert.equal(k in t, false, k);
  // It then ends by its own rules, and counts.
  stepBook(state, record, input(chain(0.2, 0.3), at("held")));
  assert.equal(record.closed.length, 1); assert.equal(record.closed[0].outcome, "loss"); assert.equal(counted(record.closed[0]), true);
  stepBook(state, record, input(chain(0.2, 0.3), at("held")));
  assert.equal(record.open.length, 0, "a trade that ended by its own rules is never put back");
});
ok("the sessions a trade was off the record count toward its time limit", () => {
  const state = emptyState(), record = emptyRecord(), id = "FUN:NKE-P-11/20/26-11:04", at = (kind, day) => ({ nowIso: `${day}T16:04:00.000Z`, today: day, webullSettle: new Map([[id, { kind, at: "x" }]]) });
  record.open = [putTrade({ sessions: 1, lastMarkDate: "2026-12-10", exits: { tp: 50, stop: -50, maxSessions: 7 } })];
  stepBook(state, record, input(chain(1.0, 1.1), at("missed", "2026-12-11")));
  assert.equal(record.closed[0].sessions, 2);
  // Back on Thursday the 17th: Dec 14, 15, 16 and 17 are four more sessions.
  stepBook(state, record, input(chain(1.0, 1.1), at("held", "2026-12-17")));
  assert.equal(record.open[0].sessions, 6);
  stepBook(state, record, input(chain(1.0, 1.1), at("held", "2026-12-18")));
  assert.equal(record.closed[0].status, "time");
});
ok("an option and its share twin are both put back, and so are two held buys of one stock", () => {
  const state = emptyState(), record = emptyRecord(), later = "2026-11-23T16:04:00.000Z";
  const list = [putTrade({ tradeId: "A" }), putTrade({ tradeId: "B", twin: "A" }), putTrade({ tradeId: "C", entryDate: later })];
  const map = (kind) => ({ webullSettle: new Map(list.map((t) => [t.tradeId, { kind }])) });
  record.open = structuredClone(list);
  stepBook(state, record, input(chain(1.0, 1.1), map("missed"))); assert.equal(record.closed.length, 3);
  stepBook(state, record, input(chain(1.0, 1.1), map("held")));
  assert.deepEqual(record.open.map((t) => t.tradeId).sort(), ["A", "B", "C"]); assert.equal(record.closed.length, 0);
});
ok("a closed miss is not put back when the engine holds that stock again", () => {
  const state = emptyState(), record = emptyRecord(), id = "FUN:NKE-P-11/20/26-11:04";
  record.open = [putTrade()];
  stepBook(state, record, input(chain(1.0, 1.1), { webullSettle: new Map([[id, { kind: "missed" }]]) }));
  record.open = [putTrade({ tradeId: "FUN:NKE-P-12/10/26-11:04", entryDate: "2026-12-10T16:04:00.000Z" })];
  stepBook(state, record, input(chain(1.0, 1.1), { webullSettle: new Map([[id, { kind: "held" }]]) }));
  assert.deepEqual(record.open.map((t) => t.tradeId), ["FUN:NKE-P-12/10/26-11:04"]); assert.equal(record.closed.length, 1);
});

// --- the mirror adopts an Owner's hand sale ---------------------------------------------------------
const EXP = "2026-12-19", EXP_SEC = Date.UTC(2026, 11, 19, 21) / 1000; // the record keeps epoch seconds
const engineRow = (o = {}) => ({
  tradeId: "FUN:CRWV-P-12/02/26-11:03", engine: "fundamentals", tag: "FUN", symbol: "CRWV", side: "put", setup: "rank-bottom",
  entryDate: "2026-12-02T16:03:00.000Z", entrySpot: 80,
  contract: { structure: "long", optionType: "put", strike: 70, expiry: EXP_SEC, mid: 5.6, bid: 5.5, ask: 5.7, qty: 1 }, optionPnlPct: 10, ...o,
});
function heldLedger(rowO = {}) {
  const t = newTrade(engineRow(rowO), rowO.tradeId || "FUN:CRWV-P-12/02/26-11:03");
  t.state = "open";
  t.entryAttempts.push({ phase: "entry", n: 1, quantity: 1, filledQty: 1, clientOrderId: "msfun0123456789abcdef0123456789", status: "FILLED", filledPrice: 5.7, filledIso: "2026-12-02T16:05:00.000Z", sentIso: "2026-12-02T16:04:00.000Z" });
  updateQuantities(t);
  return { trades: { [t.tradeId]: t }, positionBaseline: { capturedAtIso: "2026-11-01T00:00:00.000Z", options: {}, equities: {} } };
}
const KEY = `CRWV|${EXP}|PUT|70`;
const ownerOf = (o = {}) => ({ since: "2026-11-01T00:00:00.000Z", equities: {}, options: { [KEY]: -1 }, working: { shares: {}, options: {} },
  groups: [{ coid: "HAND1", legs: [{ key: KEY, side: "SELL" }], filledQty: 1 }],
  sells: [{ coid: "HAND1", key: KEY, qty: 1, price: 7.35, filledIso: "2026-12-09T15:12:00.000Z", placedIso: "2026-12-09T15:11:00.000Z", fees: 0.66 }], unparsed: 0, ...o });
const flat = () => ({ options: {}, equities: {}, groups: {} });

ok("before: the holdings check holds the engine trade for review", () => {
  const L = heldLedger();
  const r = reconcilePositions(L, flat(), NOW, { owner: ownerOf() });
  assert.ok(r.ownerAlerts?.some((a) => /traded against a contract/.test(a)));
  assert.ok(r.blockedTradeIds.includes("FUN:CRWV-P-12/02/26-11:03"));
});
ok("an exact hand sale is adopted as the trade's exit", () => {
  const L = heldLedger(), owner = ownerOf();
  const got = adoptOwnerHandCloses(L, flat(), owner, { nowIso: NOW });
  assert.equal(got.length, 1);
  const t = L.trades["FUN:CRWV-P-12/02/26-11:03"];
  assert.equal(t.state, "closed"); assert.equal(t.mirrorCloseReason, "owner-hand-close");
  assert.equal(t.openQty, 0); assert.equal(t.closedQty, 1); assert.equal(t.closeFillPrice, 7.35); assert.equal(t.closeFillIso, "2026-12-09T15:12:00.000Z");
  assert.equal(t.exitAttempts[0].source, "owner-hand"); assert.equal(t.exitAttempts[0].feeActual, 0.66);
  assert.ok(t.labels.some((l) => /Sold by hand at Webull/.test(l)));
  assert.equal(owner.options[KEY], undefined); assert.equal(owner.groups.length, 0); assert.equal(owner.sells.length, 0);
  assert.equal(L.handCloses[0].tradeId, t.tradeId); assert.ok(!JSON.stringify(L.handCloses).includes("HAND1"), "no order IDs in the log");
  // After: the holdings check reads clean, and the record settles at the sale.
  const r = reconcilePositions(L, flat(), NOW, { owner });
  assert.ok(!r.ownerAlerts && !r.blockedTradeIds.length, JSON.stringify(r));
  assert.deepEqual(webullSettleMap(L, NOW_MS).get(t.tradeId), { kind: "hand-close", price: 7.35, at: "2026-12-09T15:12:00.000Z" });
  assert.equal(orderIdPrefix("HAND1"), "hand"); assert.equal(orderIdPrefix("msfun0123456789abcdef0123456789"), "msfun");
});
ok("anything short of exact stays held for review", () => {
  const tries = {
    "Webull still holds it": [heldLedger(), { options: { [KEY]: 1 }, equities: {}, groups: {} }, ownerOf()],
    "the Owner also traded it before": [heldLedger(), flat(), ownerOf({ options: { [KEY]: -2 } })],
    "held before the baseline": [(() => { const L = heldLedger(); L.positionBaseline.options[KEY] = 1; return L; })(), flat(), ownerOf()],
    "an Owner order still working on it": [heldLedger(), flat(), ownerOf({ working: { shares: {}, options: { [KEY]: { up: 0, down: 1 } } } })],
    "sold before the engine bought": [heldLedger(), flat(), ownerOf({ sells: [{ ...ownerOf().sells[0], filledIso: "2026-12-01T15:00:00.000Z" }] })],
    "a Top Pick": [(() => { const L = heldLedger(); delete Object.values(L.trades)[0].engine; return L; })(), flat(), ownerOf()],
    "an exit order working": [(() => { const L = heldLedger(), t = Object.values(L.trades)[0]; t.exitAttempts.push({ phase: "exit", status: "WORKING", filledQty: 0, quantity: 1 }); return L; })(), flat(), ownerOf()],
    "a different count": [heldLedger(), flat(), ownerOf({ options: { [KEY]: -2 }, sells: [{ ...ownerOf().sells[0], qty: 2 }] })],
    "flagged for review": [(() => { const L = heldLedger(); Object.values(L.trades)[0].needsReview = true; return L; })(), flat(), ownerOf()],
  };
  for (const [why, [L, snap, owner]] of Object.entries(tries)) {
    assert.equal(adoptOwnerHandCloses(L, snap, owner, { nowIso: NOW }).length, 0, why);
    assert.equal(Object.values(L.trades)[0].mirrorCloseReason ?? null, null, why);
  }
  // Two tracked trades on the contract: not adopted.
  const L = heldLedger(), second = heldLedger({ tradeId: "TEC:CRWV-P-12/03/26-11:03", engine: "technicals" });
  Object.assign(L.trades, second.trades);
  assert.equal(adoptOwnerHandCloses(L, flat(), ownerOf(), { nowIso: NOW }).length, 0);
  assert.equal(adoptOwnerHandCloses(heldLedger(), flat(), null).length, 0);
  assert.equal(adoptOwnerHandCloses(heldLedger(), flat(), ownerOf({ sells: undefined })).length, 0);
});

// --- wiring -------------------------------------------------------------------------------------------
import { readFileSync } from "node:fs";
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
ok("the bake passes the ledger's settles, the API passes the switch, the history test never does", () => {
  assert.match(src("scripts/build.mjs"), /webullSettle: webullSettleForEngines/);
  assert.match(src("scripts/build.mjs"), /webullSettleMap\(ledgerParsed/);
  assert.match(src("lib/engines/index.mjs"), /webullSettle: webullSettle \? input\.webullSettle \|\| null : null/);
  assert.match(src("api/auth/[action].js"), /handCloses: envOn\(process\.env\.WEBULL_HAND_CLOSE\)/);
  assert.doesNotMatch(src("lib/engines/backtest.mjs"), /webullSettle/);
  assert.match(src("lib/engines/variants.mjs"), /webullSettle: null/);
  assert.doesNotMatch(src("lib/engines/webull-settle.mjs"), /from "[^"]*owner-trades/, "never reads the Owner's own record");
});

console.log(failed ? `engines webull settle smoke: ${failed} FAILED of ${n + failed}` : `engines webull settle smoke passed (${n} checks)`);
if (failed) process.exit(1);
