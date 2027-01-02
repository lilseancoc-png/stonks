// The Owner's own trades in the Webull paper account (2026-11-29, spec
// docs/owner-trades.md).
//
// The Owner places some trades by hand in the Webull app, in the same paper
// account the mirror trades for Top Picks and the strategy engines. Those
// orders are told apart by their client order ID: every order the mirror
// sends has a 30-character ID that starts with "ms" (clientOrderId in
// lib/webull-mirror.mjs), while an order typed into the Webull app gets
// Webull's own 32-character hex ID, which can never start with "ms" (hex has
// no "m" or "s").
//
// This module is pure: no store, no network. It
//   - folds Webull order-history rows into the Owner's own record
//     (ingestOrderHistory), never into the mirror's ledger;
//   - says what the Owner holds from those fills (ownerSleeve), so the
//     mirror's reconciliation can tell an Owner trade from an unexplained
//     holdings change (lib/webull-reconciliation.mjs);
//   - builds the Owner's positions, closed trades and stats for the Owner's
//     own page (ownerTradesView).
//
// Isolation rules (Owner, 2026-11-29: "whatever I do doesn't affect the
// engines trade or data collection"):
//   - The engine ledger and engine records are never written here; nothing
//     here is read by lib/engines/ or by any engine, Top Picks or track
//     record metric (scripts/owner-trades-smoke.mjs checks the imports).
//   - The sleeve only ever explains holdings. It never creates, changes or
//     cancels an order: the mirror still sends orders for its own ledger
//     trades only.
//   - Orders the mirror itself sent or adopted (a manual entry of an engine
//     trade, an approved external group in the holdings baseline) are never
//     the Owner's.

export const OWNER_TRADES_KEY = "_stonks/owner-trades/v1/record.json";
export const OWNER_TRADES_VERSION = 1;
// Webull's order history answers the last 7 days by default.
export const OWNER_HISTORY_DAYS = 7;
export const OWNER_MAX_PAGES = 3;
// The scan runs before the mirror's own work, so it stops early rather than
// eat into the mirror's time.
export const OWNER_SCAN_BUDGET_MS = 5000;
// A Top Pick placed by the Owner's own agent (get_trade_instructions) has a
// non-"ms" ID too; one whose legs match a Top Pick opened within this long is
// labeled apart and kept out of the Owner's stats.
export const TOP_PICKS_MATCH_MS = 3 * 86400000;

const DAY_MS = 86400000;
const FINAL = new Set(["FILLED", "CANCELLED", "FAILED", "REJECTED", "EXPIRED"]);
const num = (v) => { if (v == null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const isoOf = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
export const contractKeyOf = (symbol, expiry, type, strike) => `${symbol}|${expiry}|${type}|${Number(strike)}`;

// Every order the mirror sends: "ms" + an optional engine tag + hex, 30
// characters in all (lib/webull-mirror.mjs clientOrderId).
export function isMirrorOrderId(coid) {
  return /^ms[a-z0-9]{28}$/.test(String(coid || ""));
}

export function emptyOwnerRecord(nowIso = new Date().toISOString()) {
  return { version: OWNER_TRADES_VERSION, startedIso: nowIso, orders: {}, lastScan: null, scans: 0 };
}

export function readOwnerRecord(buf, nowIso) {
  if (buf == null) return emptyOwnerRecord(nowIso);
  let doc;
  try { doc = JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)); } catch { doc = null; }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.version !== OWNER_TRADES_VERSION || !doc.orders || typeof doc.orders !== "object") {
    // A corrupt record is never silently replaced: the caller keeps it and
    // the mirror runs exactly as it did before this feature.
    return { ...emptyOwnerRecord(nowIso), unreadable: true };
  }
  return doc;
}

// Client order IDs the mirror owns: every attempt in the ledger (including a
// manual entry the mirror adopted for an engine or Top Picks trade) and every
// approved external order already in the holdings baseline.
export function mirrorOwnedIds(ledger) {
  const ids = new Set();
  for (const t of Object.values(ledger?.trades || {})) {
    for (const a of [...(t?.entryAttempts || []), ...(t?.exitAttempts || []), ...(t?.stopAttempts || [])]) if (a?.clientOrderId) ids.add(String(a.clientOrderId));
    if (t?.brokerPosition?.orderId) ids.add(String(t.brokerPosition.orderId));
  }
  for (const x of ledger?.positionBaseline?.externalOrders || []) if (x?.clientOrderId) ids.add(String(x.clientOrderId));
  for (const g of Object.values(ledger?.positionBaseline?.groups || {})) if (g?.binding?.orderId) ids.add(String(g.binding.orderId));
  return ids;
}

const sideSign = (s) => { const u = String(s || "").toUpperCase(); return u === "BUY" ? 1 : ["SELL", "SHORT", "SELL_SHORT"].includes(u) ? -1 : 0; };

// One history row (a group's order, or a bare order) -> the Owner record's
// order shape, or { unparsed } when it can't be described exactly. A row
// that can't be described is never guessed: it stays unparsed and the
// holdings it may have changed stay unexplained (the mirror pauses as it
// always has).
export function normalizeOrder(o, comboType = null) {
  const coid = o?.client_order_id == null ? null : String(o.client_order_id);
  const instrument = String(o?.instrument_type || "").toUpperCase();
  const status = String(o?.status || o?.order_status || "").trim().toUpperCase().replace(/[\s-]+/g, "_") || null;
  const qty = num(o?.total_quantity ?? o?.quantity);
  const filledQty = num(o?.filled_quantity) ?? 0;
  let filledIso = isoOf(o?.filled_time_at);
  if (!filledIso && num(o?.filled_time)) filledIso = new Date(num(o.filled_time)).toISOString();
  let placedIso = isoOf(o?.place_time_at);
  if (!placedIso && num(o?.place_time)) placedIso = new Date(num(o.place_time)).toISOString();
  const feeList = Array.isArray(o?.fees) ? o.fees.map((f) => num(f?.actual_value)).filter((v) => v != null) : [];
  const commission = num(o?.commission?.actual_commission);
  const fees = feeList.length || commission != null ? r2(feeList.reduce((s, v) => s + v, 0) + (commission || 0)) : null;
  const base = { coid, orderId: o?.order_id == null ? null : String(o.order_id), symbol: o?.symbol ? String(o.symbol) : null, instrument, status,
    side: String(o?.side || "").toUpperCase() || null, intent: o?.position_intent ? String(o.position_intent).toUpperCase() : null,
    strategy: o?.option_strategy ? String(o.option_strategy).toUpperCase() : null, combo: comboType || o?.combo_type || null,
    qty, filledQty, filledPrice: num(o?.filled_price) ?? num(o?.avg_filled_price), filledIso, placedIso, limit: num(o?.limit_price), fees };
  const bad = (why) => ({ ...base, unparsed: why });
  if (!coid) return bad("no client order ID");
  if (!Number.isInteger(qty) || qty < 1 || !Number.isInteger(filledQty) || filledQty < 0 || filledQty > qty) return bad("quantity");
  if (instrument === "EQUITY" || instrument === "STOCK") {
    if (!base.symbol || !sideSign(base.side)) return bad("stock side");
    return { ...base, instrument: "EQUITY", legs: [] };
  }
  if (instrument !== "OPTION") return bad("instrument");
  if (!Array.isArray(o.legs) || !o.legs.length) return bad("option legs");
  const legs = [];
  for (const l of o.legs) {
    const lq = num(l?.quantity), sign = sideSign(l?.side), strike = num(l?.strike_price ?? l?.option_exercise_price);
    const type = String(l?.option_type || "").toUpperCase(), expiry = String(l?.option_expire_date || "");
    if (!sign || !(strike > 0) || !["CALL", "PUT"].includes(type) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !l?.symbol) return bad("option leg");
    if (num(l.option_contract_multiplier ?? 100) !== 100 || num(l.option_contract_deliverable ?? 100) !== 100) return bad("adjusted option");
    // Ratio legs (2:1 and the like) are not described here: a leg's quantity
    // must equal the order's.
    if (lq != null && lq !== qty) return bad("leg ratio");
    legs.push({ symbol: String(l.symbol), expiry, type, strike, side: sign > 0 ? "BUY" : "SELL", key: contractKeyOf(String(l.symbol), expiry, type, strike) });
  }
  if (new Set(legs.map((l) => l.key)).size !== legs.length) return bad("repeated leg");
  return { ...base, symbol: base.symbol || legs[0].symbol, legs };
}

// The leg sets of Top Picks trades (not engine trades) opened recently, to
// label a hand order that is really a Top Pick placed by the Owner's agent.
export function topPicksLegSets(acc, nowMs, mirrorLegsOf) {
  const out = [];
  for (const e of [...(acc?.open || []), ...(acc?.closed || [])]) {
    if (!e || e.engine) continue;
    const at = Date.parse(e.entryDate || e.entryIso || "");
    if (!Number.isFinite(at) || nowMs - at > 30 * DAY_MS) continue;
    const legs = typeof mirrorLegsOf === "function" ? mirrorLegsOf(e) : null;
    if (!Array.isArray(legs) || !legs.length) continue;
    out.push({ at, keys: legs.map((l) => contractKeyOf(e.symbol, l.expiry, l.type, l.strike)).sort().join("+") });
  }
  return out;
}
function labelOf(order, topSets) {
  if (order.instrument !== "OPTION" || !topSets?.length) return "owner";
  const keys = order.legs.map((l) => l.key).sort().join("+");
  const at = Date.parse(order.placedIso || order.filledIso || "");
  return topSets.some((s) => s.keys === keys && Number.isFinite(at) && at >= s.at - 60000 && at - s.at <= TOP_PICKS_MATCH_MS) ? "top-picks-match" : "owner";
}

// Which way an order bets on its stock: 1 (up), -1 (down) or 0 (neither, as
// a straddle). A spread's legs cancel in count, so the leg nearest the money
// decides: a call spread follows its lowest strike, a put spread its highest.
export function orderBias(o) {
  if (!o) return 0;
  if (o.instrument === "EQUITY") return sideSign(o.side);
  const legs = Array.isArray(o.legs) ? o.legs : [];
  if (!legs.length) return 0;
  const dir = (l) => sideSign(l.side) * (l.type === "CALL" ? 1 : -1);
  const sum = legs.reduce((s, l) => s + dir(l), 0);
  if (sum) return Math.sign(sum);
  const calls = legs.filter((l) => l.type === "CALL"), puts = legs.filter((l) => l.type === "PUT");
  if (calls.length && puts.length) return 0;
  const lead = calls.length ? calls.reduce((a, b) => (b.strike < a.strike ? b : a)) : puts.reduce((a, b) => (b.strike > a.strike ? b : a));
  return dir(lead);
}
// A Top Picks or engine trade's direction: calls and shares up, puts down; a
// credit spread the other way.
const recordBias = (e) => {
  const s = String(e?.contract?.structure || "");
  const d = e?.side === "put" ? -1 : 1;
  return /credit/.test(s) ? -d : d;
};
// What Mingstreet held on each stock when a run starts: the open Top Picks
// and engine trades in the run's own record (`acc`, read only). Directions
// only, no sizes.
export function entryContext(acc, nowIso = new Date().toISOString()) {
  const bySymbol = Object.create(null);
  for (const e of Array.isArray(acc?.open) ? acc.open : []) {
    if (!e || typeof e.symbol !== "string" || !e.symbol) continue;
    const s = bySymbol[e.symbol] ||= { picks: [], engines: [] };
    if (e.engine) s.engines.push({ engine: String(e.engine), bias: recordBias(e) });
    else s.picks.push(recordBias(e));
  }
  return { atIso: nowIso, bySymbol };
}
// The stamp on a new Owner order: the Top Picks and engines open on its
// stock, and whether the order goes with them, against them, both or
// neither ("none": nothing open there).
export function entryStamp(o, context) {
  const s = (context?.bySymbol && Object.prototype.hasOwnProperty.call(context.bySymbol, o.symbol) ? context.bySymbol[o.symbol] : null) || { picks: [], engines: [] };
  const bias = orderBias(o);
  const views = [...s.picks, ...s.engines.map((x) => x.bias)];
  const withN = views.filter((v) => bias && v === bias).length, againstN = views.filter((v) => bias && v === -bias).length;
  const view = !views.length ? "none" : !bias ? "neutral" : withN && againstN ? "mixed" : withN ? "with" : "against";
  return { atIso: context?.atIso || null, bias, topPicks: s.picks.length ? s.picks : null, engines: s.engines.length ? s.engines.slice(0, 12) : null, view };
}

// Fold one scan's history rows into a copy of the record. rows: the raw
// `data` groups of each page (a group holds `orders`, or is a bare order).
// Orders the mirror owns are dropped; one it adopted after an earlier scan
// is removed from the record ("adoption wins").
export function ingestOrderHistory(record, pages, { ledger = null, nowIso = new Date().toISOString(), topSets = [], context = null } = {}) {
  const next = { ...record, orders: { ...(record?.orders || {}) } };
  const owned = mirrorOwnedIds(ledger);
  let seen = 0, added = 0, updated = 0, mirror = 0, unparsed = 0, removed = 0;
  for (const coid of Object.keys(next.orders)) if (owned.has(coid)) { delete next.orders[coid]; removed++; }
  for (const page of pages || []) {
    const groups = Array.isArray(page) ? page : Array.isArray(page?.data) ? page.data : [];
    for (const g of groups) {
      const list = Array.isArray(g?.orders) ? g.orders : g && typeof g === "object" ? [g] : [];
      for (const raw of list) {
        seen++;
        const coid = raw?.client_order_id == null ? null : String(raw.client_order_id);
        if (coid && (isMirrorOrderId(coid) || owned.has(coid))) { mirror++; continue; }
        const o = normalizeOrder(raw, g?.combo_type ?? null);
        if (o.unparsed) unparsed++;
        // An order with no ID can't be tracked across scans: keyed by
        // Webull's order ID instead, still marked unparsed.
        const key = o.coid || (o.orderId ? `order:${o.orderId}` : null);
        if (!key) continue;
        const prev = next.orders[key];
        const label = prev?.label || (o.unparsed ? "owner" : labelOf(o, topSets));
        // What Mingstreet held on the stock when the order was first seen
        // (Top Picks and the engines' open trades, from the run's own
        // record). Read only; set once and never changed.
        const stamp = prev ? prev.stamp ?? null : o.unparsed || !context ? null : entryStamp(o, context);
        const row = { ...o, label, stamp, firstSeenIso: prev?.firstSeenIso || nowIso, lastSeenIso: nowIso };
        if (!prev) added++;
        else if (JSON.stringify({ ...prev, stamp: undefined, lastSeenIso: null }) !== JSON.stringify({ ...row, stamp: undefined, lastSeenIso: null })) updated++;
        next.orders[key] = row;
      }
    }
  }
  return { record: next, counts: { seen, added, updated, mirror, unparsed, removed } };
}

// The window each scan reads: from an hour before the last complete scan
// (Webull's history can lag), or from an hour before the record started (hand
// trades from before then are not the record's), stretched back to an Owner
// order still working from the last day so its fill is read. Webull does not
// document a page size or sort order for this endpoint, so the window is kept
// short: the engines' own orders fill most of each page.
export const OWNER_SCAN_OVERLAP_MS = 3600000;
export function scanWindow(record, nowMs) {
  const floor = nowMs - OWNER_HISTORY_DAYS * DAY_MS + 60000;
  const last = Date.parse(record?.lastScan?.okIso || ""), started = Date.parse(record?.startedIso || "");
  let start = Number.isFinite(last) ? last - OWNER_SCAN_OVERLAP_MS : Number.isFinite(started) ? started - OWNER_SCAN_OVERLAP_MS : floor;
  for (const o of Object.values(record?.orders || {})) {
    const placed = Date.parse(o?.placedIso || "");
    if (!o?.unparsed && !FINAL.has(o?.status) && Number.isFinite(placed) && placed >= nowMs - DAY_MS) start = Math.min(start, placed - 60000);
  }
  start = Math.min(Math.max(floor, start), nowMs - 60000);
  return { start_time: new Date(start).toISOString(), end_time: new Date(nowMs).toISOString() };
}

// One scan of Webull's order history. Never throws: a failed or slow read
// keeps the record as it was, and the sleeve keeps explaining what earlier
// scans saw. `client.orderHistory` is its own Webull endpoint, outside the
// mirror's counted order and position calls (lib/webull-quota.mjs), so the
// scan never takes a call an engine order needs.
//
// follow (2026-12-28, the API passes it while WEBULL_OWNER_ORDERS is on):
// { client, spare } to ask about the older working orders this window no longer
// covers (followOldOrders), inside the same time budget. Null = they are not read.
export async function scanOwnerOrders({ client, accountId, record, ledger = null, nowMs = Date.now(), clock = Date.now, topSets = [], context = null,
  maxPages = OWNER_MAX_PAGES, budgetMs = OWNER_SCAN_BUDGET_MS, check = () => {}, follow = null }) {
  const started = clock(), nowIso = new Date(nowMs).toISOString();
  const base = record && typeof record === "object" ? record : emptyOwnerRecord(nowIso);
  const scan = { atIso: nowIso, okIso: base.lastScan?.okIso || null, pages: 0, error: null, complete: false };
  const pages = [];
  if (typeof client?.orderHistory !== "function") return { record: { ...base, lastScan: { ...scan, error: "order history unavailable" } }, counts: null, ok: false };
  const win = scanWindow(base, nowMs);
  let key = null;
  try {
    for (let p = 0; p < maxPages; p++) {
      check();
      if (clock() - started > budgetMs) { scan.error = "time budget"; break; }
      const resp = await client.orderHistory(accountId, { ...win, pagination_key: key });
      scan.pages++;
      pages.push(Array.isArray(resp) ? resp : resp?.data ?? []);
      key = !Array.isArray(resp) && resp?.pagination_key ? String(resp.pagination_key) : null;
      if (!key) { scan.complete = true; break; }
    }
    if (!scan.complete && !scan.error) scan.error = "more pages than one scan reads";
  } catch (err) {
    if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
    scan.error = err?.status ? `HTTP ${err.status}` : "order history unavailable";
  }
  // Rows read before a failure are still real broker rows: fold them in.
  const out = ingestOrderHistory(base, pages, { ledger, nowIso, topSets, context });
  if (scan.complete) scan.okIso = nowIso;
  const rec = { ...out.record, lastScan: { ...scan, counts: out.counts }, scans: (base.scans || 0) + 1 };
  if (!follow) return { record: rec, counts: out.counts, ok: scan.complete };
  const old = await followOldOrders({ client: follow.client || client, accountId, record: rec, ledger, nowMs, list: true, spare: follow.spare, clock, check,
    budgetMs: Math.max(0, budgetMs - (clock() - started)) }); // the scan's own time, no more
  return { record: old.record, counts: out.counts, ok: scan.complete };
}

// --- The Owner's open sell orders (2026-12-24, WEBULL_OWNER_ORDERS) ----------
// Webull sets aside the contracts or shares an open sell order covers, so an
// Owner order that covers an engine's too makes Webull refuse the engine's
// sale (HTTP 417 OPENAPI_ORDER_NOT_SUPPORT_REVERSE_OPTION) on every try. The
// mirror asks this reader right before it sells. The saved record alone can't
// answer: its count is as old as the last read of that order. So:
//   - Webull's open-orders list is read once a run, only when a sale is due;
//   - a working sell in the saved record that the list does not show is read by
//     its own ID: still working counts, finished does not.
// Read only: nothing here places, changes or cancels an order. Never throws
// for a failed read; `ok: false` = not known, and the mirror sells as before.
export const OPEN_ORDER_PAGES = 3;
export const OPEN_ORDER_DETAILS = 3;
export const OPEN_ORDER_BUDGET_MS = 8000; // all these reads of one run together
const add = (o, k, n) => { if (n > 0) o[k] = (o[k] || 0) + n; };
// { key or symbol: how many } one order would sell of what is asked for.
function sellsOf(o, keys, symbol) {
  const out = {}, left = o.unparsed || FINAL.has(o.status) ? 0 : Math.max(0, (o.qty || 0) - (o.filledQty || 0));
  if (o.instrument === "EQUITY") { if (o.symbol === symbol && sideSign(o.side) < 0) add(out, symbol, left); }
  else if (!o.unparsed) for (const l of o.legs) if (l.side === "SELL" && keys.includes(l.key)) add(out, l.key, left);
  return out;
}
// A spread order, or a sale that opens a short: whether Webull sets the
// engine's contracts aside for it is not certain, so it only counts once
// Webull has refused the engine's sale (`unsure`).
const unclear = (o) => o.instrument === "OPTION" && !o.unparsed && (o.legs.some((l) => l.side === "BUY") || /OPEN/.test(o.intent || ""));
// So does an open sell on the same stock that can't be described exactly (a
// ratio, a part share, no order ID): its size is not known, so any.
const unclearSells = (o, keys, symbol) => !o.unparsed || FINAL.has(o.status) || !(sideSign(o.side) < 0) ? []
  : ["EQUITY", "STOCK"].includes(o.instrument) ? (o.symbol === symbol ? [symbol] : []) : keys.filter((k) => o.symbol && k.startsWith(`${o.symbol}|`));
// One order's own detail answer -> its row, in the shapes Webull uses.
function detailRow(resp, coid) {
  let o = resp;
  for (let i = 0; i < 5 && o && typeof o === "object"; i++) {
    if (Array.isArray(o)) { o = o.length === 1 ? o[0] : o.find((x) => String(x?.client_order_id) === coid); if (!o || !(o.data || o.orders || o.order)) break; }
    else if (o.data) o = o.data; else if (o.orders) o = o.orders; else if (o.order) o = o.order; else break;
  }
  return o && typeof o === "object" && !Array.isArray(o) ? o : null;
}
const stop = (err) => ["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code);
// A read that hangs is given up, so it never takes the time a sale needs: all
// the reads made through one timer share its budget.
function readTimer(budgetMs, clock) {
  let spent = 0;
  const timed = async (call) => {
    const from = clock(), left = budgetMs - spent;
    if (left <= 0) throw new Error("open orders: time budget");
    let timer;
    try { return await Promise.race([call(), new Promise((_, no) => { timer = setTimeout(() => no(new Error("open orders: time budget")), left); })]); }
    finally { clearTimeout(timer); spent += Math.max(0, clock() - from); }
  };
  timed.over = () => spent >= budgetMs;
  return timed;
}
// Webull's open-orders list without the mirror's own orders. `ok` = read to its end.
async function readOpenList({ client, accountId, owned, maxPages, timed, check }) {
  const out = { ok: false, groups: [], ids: new Set() };
  if (typeof client?.openOrders !== "function") return out;
  try {
    let key = null;
    for (let p = 0; p < maxPages; p++) {
      check();
      const resp = await timed(() => client.openOrders(accountId, key ? { pagination_key: key } : {}));
      const rows = Array.isArray(resp) ? resp : resp?.data;
      if (!Array.isArray(rows)) return out;
      for (const g of rows) {
        const orders = (Array.isArray(g?.orders) ? g.orders : g && typeof g === "object" ? [g] : [])
          .filter((raw) => { const id = raw?.client_order_id == null ? null : String(raw.client_order_id); return !(id && (isMirrorOrderId(id) || owned.has(id))); })
          .map((raw) => normalizeOrder(raw, g?.combo_type || null));
        for (const o of orders) if (o.coid) out.ids.add(o.coid);
        if (orders.length) out.groups.push(orders);
      }
      key = !Array.isArray(resp) && resp?.pagination_key ? String(resp.pagination_key) : null;
      if (!key) { out.ok = true; break; }
    }
  } catch (err) { if (stop(err)) throw err; }
  return out;
}
// One saved order read by its own ID, or null when Webull's answer has no status.
async function readOrderNow({ client, accountId, order: o, timed }) {
  const raw = detailRow(await timed(() => client.orderDetail(accountId, o.coid)), o.coid), row = raw && normalizeOrder(raw);
  if (!row?.status) return null;
  // Its size now: the Owner may have changed the order since. A detail
  // without the counts falls back on the record's.
  const qty = Number.isInteger(row.qty) && row.qty > 0 ? row.qty : o.qty;
  return { ...row, qty, filledQty: num(raw.filled_quantity) ?? (row.status === "FILLED" ? qty : o.filledQty || 0) };
}
const updateOf = (coid, d) => ({ coid, status: d.status, qty: d.qty, filledQty: d.filledQty, filledPrice: d.filledPrice, filledIso: d.filledIso, fees: d.fees, limit: d.limit });
export function ownerSellReader({ accountId, record = null, maxPages = OPEN_ORDER_PAGES, maxDetails = OPEN_ORDER_DETAILS, budgetMs = OPEN_ORDER_BUDGET_MS, clock = Date.now } = {}) {
  const known = record && !record.unreadable && record.orders ? record.orders : {};
  const details = new Map(), updates = new Map(), timed = readTimer(budgetMs, clock);
  let list = null;
  return {
    // What the reads found out about orders in the saved record (their fills,
    // or that they ended), for applyOrderUpdates.
    updates: () => [...updates.values()],
    // keys: option contracts, symbol: a stock. held = open Owner sells;
    // filled = sold by an Owner order the record had not booked yet; unsure =
    // working in the record but Webull could not say, or an unclear order.
    async read({ client, ledger = null, keys = [], symbol = null, room = () => true, check = () => {} }) {
      const owned = mirrorOwnedIds(ledger), held = {}, filled = {}, unsure = {};
      list ||= await readOpenList({ client, accountId, owned, maxPages, timed, check });
      for (const g of list.groups) {
        // Orders sent as one group (a take-profit and a stop) sell the same
        // holding once; a sell that waits for its group's own buy sells nothing yet.
        if (g.some((o) => !FINAL.has(o.status) && (o.instrument === "EQUITY" ? sideSign(o.side) > 0 : g.length > 1 && o.legs?.every((l) => l.side === "BUY")))) continue;
        for (const [into, list2] of [[held, g.filter((o) => !unclear(o))], [unsure, g.filter(unclear)]]) {
          const most = {};
          for (const o of list2) for (const [k, n] of Object.entries(sellsOf(o, keys, symbol))) most[k] = Math.max(most[k] || 0, n);
          for (const [k, n] of Object.entries(most)) add(into, k, n);
        }
        for (const o of g) for (const k of unclearSells(o, keys, symbol)) add(unsure, k, Infinity);
      }
      let asked = 0, unread = 0;
      for (const o of Object.values(known)) {
        const sells = sellsOf(o, keys, symbol);
        if (!o.coid || !Object.keys(sells).length || list.ids.has(o.coid) || owned.has(o.coid)) continue;
        asked++;
        if (!details.has(o.coid) && details.size < maxDetails && room()) {
          check();
          let d = null;
          try { d = await readOrderNow({ client, accountId, order: o, timed }); } catch (err) { if (stop(err)) throw err; }
          details.set(o.coid, d);
          if (d && (FINAL.has(d.status) || d.filledQty > (o.filledQty || 0) || d.qty !== o.qty))
            updates.set(o.coid, updateOf(o.coid, d));
        }
        const d = details.get(o.coid);
        if (!d) { unread++; for (const [k, n] of Object.entries(sells)) add(unsure, k, n); continue; }
        for (const k of Object.keys(sells)) {
          if (!FINAL.has(d.status)) add(unclear(o) ? unsure : held, k, d.qty - d.filledQty);
          add(filled, k, d.filledQty - (o.filledQty || 0));
        }
      }
      return { ok: list.ok ? !unread : asked > 0 && !unread, held, filled, unsure };
    },
  };
}
// The saved record with what a read of its own orders learned: an old order's
// fill, its end or its new size. Only orders already in the record; nothing is added or removed.
export function applyOrderUpdates(record, updates, nowIso = new Date().toISOString()) {
  const orders = { ...(record?.orders || {}) };
  for (const u of updates || []) {
    const o = orders[u?.coid], qty = Number.isInteger(u?.qty) && u.qty > 0 ? u.qty : o?.qty;
    if (!o || o.unparsed || !Number.isInteger(u.filledQty) || u.filledQty < (o.filledQty || 0) || u.filledQty > qty) continue;
    orders[u.coid] = { ...o, status: u.status, qty, filledQty: u.filledQty, filledPrice: u.filledPrice ?? o.filledPrice ?? null, filledIso: u.filledIso ?? o.filledIso ?? null, fees: u.fees ?? o.fees ?? null, limit: u.limit ?? o.limit ?? null, lastSeenIso: nowIso };
  }
  return { ...record, orders };
}

// --- Orders older than the scan's window (2026-12-28) ------------------------
// The scan's window reaches back to a working order for a day only. One that
// filled or ended later was never read again: My trades kept it open, an
// engine's shares in that stock waited without end, and a fill of exactly what
// an engine holds of the same contract read as the engine's position gone. So
// every order the record still has as working is asked about on every run until
// it ends, however old it is:
//   - Webull's open-orders list first (its own endpoint, no engine call): an
//     order on it with the fills the record has is as it was;
//   - any other is read by its own ID, at most FOLLOW_DETAILS a run, the one
//     that waited longest first. Those reads share the engines' call limit, so
//     before the mirror's work they use only what it can spare (`spare`). An
//     order the list used to show and no longer does has just ended: that one
//     read is always made. The API calls this again after the mirror's work
//     (list: false) for what is left, with the reads the run did not use.
// An order that could not be read keeps working in the record, and the mirror
// never takes an engine's contracts for gone while it does (`working`).
// Read only. Never throws for a failed read.
export const FOLLOW_DETAILS = 3;
export const FOLLOW_BUDGET_MS = 3000;
// A contract a week past its expiry has no working order left to ask about.
const pastExpiry = (o, nowMs) => o.instrument === "OPTION" && o.legs.every((l) => Date.parse(`${l.expiry}T21:00:00Z`) < nowMs - OWNER_HISTORY_DAYS * DAY_MS);
export async function followOldOrders({ client, accountId, record, ledger = null, nowMs = Date.now(), list = true, spare = () => true, maxDetails = FOLLOW_DETAILS, budgetMs = FOLLOW_BUDGET_MS, clock = Date.now, check = () => {} }) {
  const nowIso = new Date(nowMs).toISOString(), since = Date.parse(record?.lastScan?.atIso || nowIso), owned = mirrorOwnedIds(ledger);
  // Working, or filled this week at a price Webull has not given yet; not read this run.
  const noPrice = (o) => o.filledQty > 0 && o.filledPrice == null && Date.parse(o.filledIso || "") > nowMs - OWNER_HISTORY_DAYS * DAY_MS;
  const waiting = () => Object.values(record?.orders || {}).filter((o) => o?.coid && !o.unparsed && !owned.has(o.coid) && !pastExpiry(o, nowMs) &&
    (!FINAL.has(o.status) || noPrice(o)) && !(Date.parse(o.lastSeenIso || "") >= since));
  const patch = (coid, more) => { record = { ...record, orders: { ...record.orders, [coid]: { ...record.orders[coid], ...more } } }; };
  let asked = 0;
  if (!record || record.unreadable || !waiting().length) return { record, asked, left: 0 };
  const timed = readTimer(budgetMs, clock);
  if (list) {
    const open = await readOpenList({ client, accountId, owned, maxPages: OPEN_ORDER_PAGES, timed, check });
    const rows = new Map(open.groups.flat().filter((r) => r.coid && !r.unparsed && !FINAL.has(r.status)).map((r) => [r.coid, r]));
    for (const o of waiting()) {
      const r = rows.get(o.coid);
      if (r && r.filledQty === (o.filledQty || 0)) { record = applyOrderUpdates(record, [{ coid: o.coid, status: r.status, qty: r.qty, filledQty: r.filledQty, limit: r.limit }], nowIso); patch(o.coid, { listed: true, tried: undefined }); }
      // Seen on the list before and not now (the whole list was read), or
      // there with other fills: something happened to it. Once (`tried`), until
      // the list has it as saved again.
      else if (!o.tried && (r || (open.ok && o.listed))) patch(o.coid, { changed: true });
    }
  }
  const at = (o) => Date.parse(o.askedIso || o.lastSeenIso || "") || 0;
  for (const o of waiting().sort((a, b) => !!b.changed - !!a.changed || at(a) - at(b))) {
    if (asked >= maxDetails || timed.over()) break;
    if (!o.changed && !spare()) continue;
    check(); asked++;
    // `changed` buys one read; the next one waits for spare reads like the rest.
    patch(o.coid, { askedIso: nowIso, changed: undefined, tried: o.changed || o.tried });
    try {
      const d = await readOrderNow({ client, accountId, order: o, timed });
      if (d) record = applyOrderUpdates(record, [updateOf(o.coid, d)], nowIso);
    } catch (err) {
      // The engines' call limit has no room: asked again later, like a failed read.
      if (stop(err) && !err.quota) throw err;
      if (err?.quota) break;
    }
  }
  return { record, asked, left: waiting().length };
}

// What the Owner holds from their own fills since the mirror's holdings
// baseline was captured (fills before it are already in the baseline), plus
// what their still-working orders could add or remove before the mirror's
// positions read. Null when there is no baseline yet (the mirror's first run
// captures everything held as the baseline) or the record is unreadable.
export function ownerSleeve(record, ledger) {
  const since = Date.parse(ledger?.positionBaseline?.capturedAtIso || "");
  if (!record || record.unreadable || !Number.isFinite(since)) return null;
  const equities = {}, options = {}, working = { shares: {}, options: {} }, groups = [], sells = [];
  let unparsed = 0;
  for (const o of Object.values(record.orders || {})) {
    if (o.unparsed) { unparsed++; continue; }
    const at = Date.parse(o.filledIso || o.placedIso || "");
    const placed = Date.parse(o.placedIso || o.filledIso || "");
    const left = FINAL.has(o.status) ? 0 : Math.max(0, (o.qty || 0) - (o.filledQty || 0));
    if (o.instrument === "EQUITY") {
      const s = sideSign(o.side);
      if (o.filledQty && Number.isFinite(at) && at > since) equities[o.symbol] = (equities[o.symbol] || 0) + s * o.filledQty;
      if (left && Number.isFinite(placed) && placed > since - DAY_MS) { const w = (working.shares[o.symbol] ||= { up: 0, down: 0 }); if (s > 0) w.up += left; else w.down += left; }
      // For a stuck engine share trade only (adoptStuckHandSales, 2026-12-24).
      if (s < 0 && o.coid && o.label !== "top-picks-match" && o.status === "FILLED" && o.filledQty > 0 && o.filledQty === o.qty && Number.isFinite(at) && at > since && o.filledPrice > 0)
        sells.push({ coid: o.coid, key: o.symbol, stock: true, qty: o.filledQty, price: o.filledPrice, filledIso: o.filledIso || null, placedIso: o.placedIso || null, fees: o.fees ?? null });
      continue;
    }
    for (const l of o.legs) {
      const s = l.side === "BUY" ? 1 : -1;
      if (o.filledQty && Number.isFinite(at) && at > since) options[l.key] = (options[l.key] || 0) + s * o.filledQty;
      if (left && Number.isFinite(placed) && placed > since - DAY_MS) { const w = (working.options[l.key] ||= { up: 0, down: 0 }); if (s > 0) w.up += left; else w.down += left; }
    }
    // Confirmed legs of a filled option order: lets the mirror read a Webull
    // position group the Owner holds (its legs carry no direction) without
    // treating it as an unverified group.
    if (o.filledQty > 0 && o.coid) groups.push({ coid: o.coid, legs: o.legs.map((l) => ({ key: l.key, side: l.side })), filledQty: o.filledQty });
    // A fully filled one-contract-line sale the Owner placed by hand (not a
    // Top Pick placed by their agent): the mirror may adopt it as the exit of
    // the engine trade it sold (lib/webull-mirror.mjs adoptOwnerHandCloses,
    // 2026-12-11). Only a candidate here; the mirror checks the rest.
    if (o.coid && o.label !== "top-picks-match" && o.status === "FILLED" && o.legs.length === 1 && o.legs[0].side === "SELL" && o.filledQty > 0 && o.filledQty === o.qty && Number.isFinite(at) && at > since && o.filledPrice > 0)
      sells.push({ coid: o.coid, key: o.legs[0].key, qty: o.filledQty, price: o.filledPrice, filledIso: o.filledIso || null, placedIso: o.placedIso || null, fees: o.fees ?? null });
  }
  for (const k of Object.keys(equities)) if (!equities[k]) delete equities[k];
  for (const k of Object.keys(options)) if (!options[k]) delete options[k];
  return { since: new Date(since).toISOString(), equities, options, working, groups, sells, unparsed };
}

// Webull position groups (v3: legs carry no direction) that hold the
// Owner's own contracts and touch a contract the mirror trades. Without a
// binding such a group can't be read and every order pauses
// (POSITION_GROUP_UNVERIFIED); with one, its directions come from the
// Owner's own filled orders, the same evidence the mirror uses for its own
// groups. A group is bound only when it is the one row with exactly those
// legs, at exactly the Owner's quantity on every leg, the legs' directions
// agree with the Owner's net holdings, and no other binding claims it;
// anything else stays unbound and fails closed as before.
export function ownerGroupBindings(response, sleeve, { bound = [], ownedKeys = null, legKey } = {}) {
  const body = response?.data ?? response, rows = Array.isArray(body) ? body : body?.positions;
  if (!sleeve || !Array.isArray(rows) || typeof legKey !== "function") return [];
  const taken = new Set(bound.map((b) => b?.positionId).filter(Boolean)), out = [];
  for (const g of sleeve.groups || []) {
    const keys = g.legs.map((l) => l.key).sort().join("+");
    const qtys = g.legs.map((l) => Math.abs(Number(sleeve.options?.[l.key]) || 0));
    if (!qtys.length || qtys.some((q) => !q || q !== qtys[0])) continue;
    // Each leg's direction from the Owner's net holding on it.
    const sides = Object.fromEntries(g.legs.map((l) => [l.key, (Number(sleeve.options?.[l.key]) || 0) > 0 ? "BUY" : "SELL"]));
    const matches = rows.filter((r) => String(r?.instrument_type || "").toUpperCase() === "OPTION" && r.position_id && !taken.has(r.position_id) &&
      Array.isArray(r.legs) && r.legs.length === g.legs.length && r.legs.map(legKey).sort().join("+") === keys && Number(r.quantity) === qtys[0] && r.legs.every((l) => l.leg_id));
    if (matches.length !== 1) continue;
    const row = matches[0];
    if (ownedKeys && !row.legs.some((l) => ownedKeys.has(legKey(l)))) continue;
    if (out.some((b) => b.positionId === row.position_id)) continue;
    out.push({ positionId: row.position_id, orderId: g.coid, owner: true, legs: row.legs.map((l) => ({ legId: l.leg_id, key: legKey(l), side: sides[legKey(l)] })) });
    taken.add(row.position_id);
  }
  return out;
}

// Webull may keep the Owner's contracts and an engine's in one row (both
// bought while neither was bound yet, 2026-12-29). Neither side's quantity
// matches that row alone, so it stayed unread and every order paused until
// the Owner sold. Its direction is known when everything on the contract is a
// plain long: the Owner's net holding and every mirror trade on it are
// single-leg buys, nothing on it was held before the baseline, and all rows
// on it add up to exactly the Owner's quantity plus the mirror's confirmed
// open quantity. Then its unbound rows are read as long contracts. Anything
// else stays unbound and fails closed as before. The row is never claimed
// for a mirror trade: once one side is sold, the usual bindings match again.
export function sharedContractBindings(response, sleeve, { trades = [], baseline = null, bound = [], legKey } = {}) {
  const body = response?.data ?? response, rows = Array.isArray(body) ? body : body?.positions;
  if (!sleeve || !Array.isArray(rows) || typeof legKey !== "function") return [];
  const taken = new Set(bound.map((b) => b?.positionId).filter(Boolean)), out = [];
  const keyOf = (t, l) => legKey({ symbol: t.symbol, option_expire_date: l.expiry, option_type: l.type, strike_price: l.strike });
  const option = rows.filter((r) => String(r?.instrument_type || "").toUpperCase() === "OPTION" && Array.isArray(r.legs));
  for (const [key, held] of Object.entries(sleeve.options || {})) {
    if (!(Number(held) > 0) || Number(baseline?.options?.[key]) || Object.values(baseline?.groups || {}).some((g) => Number(g?.options?.[key]))) continue;
    const on = trades.filter((t) => t.legs?.length && !["skipped", "missed"].includes(t.state) && t.legs.some((l) => keyOf(t, l) === key));
    const mine = on.reduce((n, t) => n + (Number(t.openQty) || 0), 0);
    if (!mine || on.some((t) => t.openQty && (t.legs.length !== 1 || t.legs[0].side !== "BUY"))) continue;
    const at = option.filter((r) => r.legs.some((l) => legKey(l) === key));
    if (!at.length || at.some((r) => r.legs.length !== 1 || !r.position_id || !r.legs[0].leg_id || !Number.isInteger(Number(r.quantity)) || Number(r.quantity) <= 0)) continue;
    if (at.reduce((n, r) => n + Number(r.quantity), 0) !== Number(held) + mine) continue;
    const proof = (sleeve.groups || []).find((g) => g.legs.length === 1 && g.legs[0].key === key && g.legs[0].side === "BUY");
    if (!proof) continue;
    for (const r of at) if (!taken.has(r.position_id)) { taken.add(r.position_id); out.push({ positionId: r.position_id, orderId: proof.coid, owner: true, legs: [{ legId: r.legs[0].leg_id, key, side: "BUY" }] }); }
  }
  return out;
}

// A fresh copy of the sleeve for one mirror run, safe to hand over.
export const sleeveForMirror = (record, ledger) => {
  const s = ownerSleeve(record, ledger);
  return s ? JSON.parse(JSON.stringify(s)) : null;
};

// --- The Owner's page --------------------------------------------------------

const MULT = (o) => (o.instrument === "EQUITY" ? 1 : 100);
const instrumentKey = (o) => (o.instrument === "EQUITY" ? `S|${o.symbol}` : `O|${o.legs.map((l) => l.key).sort().join("+")}`);
// The order's quantity in the instrument's own units: + when it points the
// way the instrument's first order did (its legs on the same sides), - when
// it points the other way. A stock buy is always +.
function unitsVs(o, ref) {
  if (o.instrument === "EQUITY") return sideSign(o.side) * o.filledQty;
  const r = ref.legs.find((l) => l.key === o.legs[0].key);
  return (r && r.side === o.legs[0].side ? 1 : -1) * o.filledQty;
}
// Cash the order moved: a BUY pays its price, a SELL receives it (Webull
// reports a combo's net price per unit, as a positive number).
const cashOf = (o) => -sideSign(o.side) * Math.abs(o.filledPrice) * o.filledQty * MULT(o);

function describe(o) {
  if (o.instrument === "EQUITY") return `${o.symbol} shares`;
  const legs = o.legs.slice().sort((a, b) => a.strike - b.strike);
  const kind = legs.length === 1 ? legs[0].type.toLowerCase() : `${legs[0].type.toLowerCase()} spread`;
  return `${o.symbol} ${legs.map((l) => l.strike).join("/")} ${kind} ${legs[0].expiry}`;
}

// Positions from fills, flat to flat. A trade's P&L is the cash its orders
// moved (fees out); its cost is the cash paid or received by the orders that
// grew it. "long" = opened with a buy (a debit), "short" = opened with a
// sell (a credit or a short sale). An order that crosses through flat is
// split: the part that closes ends the trade, the rest opens the next one.
// A position's id: its instrument and its opening order's own ID, hashed
// (stable across scans and while the order fills; the notes file keys on it).
// Never an order ID itself.
function fnv(s, seed) { let h = seed >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, "0"); }
export const positionId = (key, openRef) => `p${fnv(`${key}@${openRef}`, 2166136261)}${fnv(`${openRef}#${key}`, 3735928559)}`;
export const POSITION_ID_RE = /^p[0-9a-f]{16}$/;
const legsOf = (o) => (o.instrument === "OPTION" ? o.legs.map((l) => ({ type: l.type, strike: l.strike, expiry: l.expiry, side: l.side })) : []);

export function ownerPositions(record) {
  const fills = Object.values(record?.orders || {}).filter((o) => !o.unparsed && o.filledQty > 0 && o.filledPrice != null && Number.isFinite(Date.parse(o.filledIso || o.placedIso || "")))
    .sort((a, b) => Date.parse(a.filledIso || a.placedIso) - Date.parse(b.filledIso || b.placedIso));
  const open = new Map(), closed = [], refs = new Map();
  // legs: the instrument's legs as its first order placed them; units: how
  // many of those the position holds (- = the other way round).
  // The id hangs on the opening order's own ID (its fill time can move while
  // it fills), so notes stay with the trade.
  const start = (k, o, iso, mult) => ({ key: k, id: positionId(k, o.coid || o.orderId || iso), symbol: o.symbol, instrument: o.instrument, what: describe(o), q: 0, cash: 0, cost: 0, fees: 0, orders: 0,
    openedIso: iso, direction: sideSign(o.side) > 0 ? "long" : "short", bias: orderBias(o), stamp: o.stamp || null, label: o.label, mult,
    expiry: o.instrument === "OPTION" ? o.legs[0].expiry : null, legs: legsOf(refs.get(k) || o) });
  for (const o of fills) {
    const k = instrumentKey(o), iso = o.filledIso || o.placedIso, mult = MULT(o);
    if (!refs.has(k)) refs.set(k, o);
    let u = unitsVs(o, refs.get(k)), cash = cashOf(o), fees = o.fees || 0;
    while (u !== 0) {
      let p = open.get(k);
      if (!p) { p = start(k, o, iso, mult); open.set(k, p); }
      if (o.label === "top-picks-match") p.label = "top-picks-match";
      const grows = p.q === 0 || Math.sign(u) === Math.sign(p.q);
      const take = grows ? Math.abs(u) : Math.min(Math.abs(u), Math.abs(p.q));
      const share = take / Math.abs(u), c = cash * share, f = fees * share;
      p.q += Math.sign(u) * take; p.cash += c; p.fees += f; p.orders++;
      if (grows) p.cost += Math.abs(c);
      u -= Math.sign(u) * take; cash -= c; fees -= f;
      if (p.q === 0) {
        open.delete(k);
        const pnl = p.cash - p.fees, held = (Date.parse(iso) - Date.parse(p.openedIso)) / DAY_MS;
        closed.push({ id: p.id, what: p.what, symbol: p.symbol, instrument: p.instrument, direction: p.direction, bias: p.bias, openedIso: p.openedIso, closedIso: iso,
          heldDays: Math.round(held * 10) / 10, costUsd: r2(p.cost), pnlUsd: r2(pnl), fees: r2(p.fees), pnlPct: p.cost > 0 ? r2(pnl / p.cost * 100) : null,
          label: p.label, orders: p.orders, expiry: p.expiry, stamp: p.stamp });
      }
    }
  }
  // Options that ran to their expiry (noteOwnerExpiries below): closed at the
  // last price Webull showed for every leg (atClose: a leg it never priced is
  // closed at its worth at the stock's closing price).
  for (const [k, p] of [...open]) {
    const value = p.instrument === "OPTION" ? expiredValue(record, p) : null;
    if (value == null) continue;
    open.delete(k);
    const iso = `${p.legs.map((l) => l.expiry).sort().pop()}T21:00:00.000Z`, pnl = p.cash + p.q * value - p.fees;
    closed.push({ id: p.id, what: p.what, symbol: p.symbol, instrument: p.instrument, direction: p.direction, bias: p.bias, openedIso: p.openedIso, closedIso: iso,
      heldDays: Math.round((Date.parse(iso) - Date.parse(p.openedIso)) / DAY_MS * 10) / 10, costUsd: r2(p.cost), pnlUsd: r2(pnl), fees: r2(p.fees), pnlPct: p.cost > 0 ? r2(pnl / p.cost * 100) : null,
      label: p.label, orders: p.orders, expiry: p.expiry, stamp: p.stamp, atExpiry: true,
      ...(p.legs.some((l) => record.expired[keyOfLeg(p.symbol, l)].close != null) ? { atClose: true } : {}) });
  }
  const openList = [...open.values()].map((p) => ({ id: p.id, what: p.what, symbol: p.symbol, instrument: p.instrument, direction: p.direction, bias: p.bias, qty: Math.abs(p.q),
    units: p.q, legs: p.legs, avgPrice: r2(p.cost / Math.abs(p.q) / p.mult), costUsd: r2(p.cost), openedIso: p.openedIso, cashUsd: r2(p.cash - p.fees), fees: r2(p.fees),
    label: p.label, expiry: p.expiry, stamp: p.stamp }));
  return { open: openList, closed: closed.reverse() };
}

// --- Options held to their expiry (2026-12-29) ------------------------------
// Webull drops an expired contract from the account and sends no order for
// it, so the fills alone kept the trade open for good: its loss was missing
// from My trades, and the engines' account value carried it. From the expiry
// day on the record keeps the last price Webull showed for each leg still
// held; once the day is over and the contract is gone from the account, the
// trade closes at that price. An exercised option closes the same way (its
// last price is about what it was worth). When Webull showed no price on or
// after the expiry day (no run reached it, or it expired before 2027-01-02),
// the contract closes at what it was worth at the stock's own closing price
// that day (expiryCloses). Without that price either nothing is guessed: the
// trade stays open, marked expired.
const keyOfLeg = (symbol, l) => contractKeyOf(symbol, l.expiry, l.type, l.strike);
function expiredValue(record, p) {
  let v = 0;
  for (const l of p.legs || []) {
    const x = record?.expired?.[keyOfLeg(p.symbol, l)], price = num(x?.price);
    if (!x?.goneIso || price == null || price < 0) return null;
    v += (l.side === "BUY" ? 1 : -1) * price * 100;
  }
  return (p.legs || []).length ? v : null;
}
// A leg whose last session is over (4 PM ET at the latest), that Webull no
// longer lists and never showed a price for from its expiry day on.
const neverPriced = (record, marks, key, l, nowMs) => nowMs >= Date.parse(`${l.expiry}T21:00:00Z`) && num(marks.options[key]) == null && !record.expired?.[key];
// The build's daily closes are adjusted for later splits and a strike is not,
// so a stock's close is used for two weeks after the expiry and no longer.
const CLOSE_DAYS = 14;
// A stock's final close on one day, from its saved file (data/<SYM>.json):
// null until that file holds a later session or a quote from after the close,
// so a price from the middle of the session is never taken for the close.
export function closeOnDay(file, day) {
  const t = file?.priceSeries?.t, c = file?.priceSeries?.c;
  if (!Array.isArray(t) || !Array.isArray(c)) return null;
  const at = (x) => String(x || "").slice(0, 10), i = t.findIndex((x) => at(x) === day), price = i < 0 ? null : num(c[i]);
  return price > 0 && (t.some((x) => at(x) > day) || Date.parse(file.quoteAsOf || "") >= Date.parse(`${day}T21:00:00Z`)) ? price : null;
}
// The closing prices noteOwnerExpiries needs for legs Webull never priced:
// { "SYM|YYYY-MM-DD": close }. `read(symbol)` gives the stock's saved file or
// null; it is asked once per stock, and not at all when nothing is missing.
export async function expiryCloses(record, marks, nowMs, read) {
  const out = {}, files = new Map();
  if (!record || record.unreadable || !marks?.options) return out;
  for (const p of ownerPositions(record).open) for (const l of p.legs || []) {
    if (!neverPriced(record, marks, keyOfLeg(p.symbol, l), l, nowMs) || nowMs > Date.parse(`${l.expiry}T21:00:00Z`) + CLOSE_DAYS * DAY_MS) continue;
    if (!files.has(p.symbol)) files.set(p.symbol, await Promise.resolve().then(() => read(p.symbol)).catch(() => null));
    const close = closeOnDay(files.get(p.symbol), l.expiry);
    if (close != null) out[`${p.symbol}|${l.expiry}`] = close;
  }
  return out;
}
// marks: this run's prices for everything Webull holds (positionMarks), null
// when the read failed. closes: expiryCloses. -> the same record when nothing
// changed.
export function noteOwnerExpiries(record, marks, nowMs, closes = null) {
  if (!record || record.unreadable || !marks?.options) return record;
  const expired = { ...(record.expired || {}) }, nowIso = new Date(nowMs).toISOString();
  let changed = false;
  for (const p of ownerPositions(record).open) for (const l of p.legs || []) {
    if (!(nowMs >= Date.parse(`${l.expiry}T14:00:00Z`))) continue;
    const key = keyOfLeg(p.symbol, l), price = num(marks.options[key]), had = expired[key];
    if (price != null && price >= 0) { if (had?.price !== price || had?.goneIso) { expired[key] = { price, atIso: nowIso }; changed = true; } }
    // Gone, and the last session of the contract is over (4 PM ET at the latest).
    else if (had && !had.goneIso && nowMs >= Date.parse(`${l.expiry}T21:00:00Z`)) { expired[key] = { ...had, goneIso: nowIso }; changed = true; }
    else if (neverPriced(record, marks, key, l, nowMs)) {
      const close = num(closes?.[`${p.symbol}|${l.expiry}`]);
      if (close > 0 && (l.type === "CALL" || l.type === "PUT") && num(l.strike) > 0) {
        expired[key] = { price: Math.round(Math.max(0, l.type === "CALL" ? close - l.strike : l.strike - close) * 1e4) / 1e4, atIso: nowIso, goneIso: nowIso, close }; changed = true;
      }
    }
  }
  return changed ? { ...record, expired } : record;
}

// --- The Owner's P/L, kept out of the account value the engines size from ---
//
// Owner, 2026-12-07 ("make sure whatever I do doesn't affect the engines"):
// the engines and Top Picks size each Webull trade as a % of the account
// value (lib/engines/nav-sizing.mjs, lib/webull-mirror.mjs navMirrorSizing),
// and that value moves with the Owner's own gains and losses. The mirror
// takes the Owner's P/L back out (Owner Settings NAV_WITHOUT_OWNER):
// engine account value = Webull's net liquidation value - the Owner's P/L.
//
// ownerPnlParts: what the record alone says. cashUsd = every closed hand
// trade's P/L plus the cash each open one has moved so far (fees in), so
// P/L = cashUsd + what the open ones are worth now. Every non-mirror order
// counts (a Top Pick the Owner's own agent placed is not engine money either).
export function ownerPnlParts(record) {
  if (!record || record.unreadable) return null;
  const pos = ownerPositions(record);
  let cash = 0;
  for (const t of pos.closed) cash += Number(t.pnlUsd) || 0;
  const open = pos.open.map((p) => {
    cash += Number(p.cashUsd) || 0;
    // An expiring leg's last price (noteOwnerExpiries), for the run that first
    // finds the contract gone.
    const last = {};
    for (const l of p.instrument === "OPTION" ? p.legs || [] : []) { const k = keyOfLeg(p.symbol, l), x = num(record.expired?.[k]?.price); if (x != null) last[k] = x; }
    return { symbol: p.symbol, instrument: p.instrument, units: p.units, cashUsd: p.cashUsd, legs: p.legs, ...(Object.keys(last).length ? { last } : {}) };
  });
  return { cashUsd: r2(cash), open };
}

// The Owner's P/L at Webull's own last prices (lib/webull-reconciliation.mjs
// positionMarks: { options: { key: price }, equities: { symbol: price } }).
// An open trade with no price for every leg counts at its cost (P/L 0) and
// is counted in `unpriced`, so a missing price never moves the engines' value.
export function ownerPnlAtMarks(parts, marks) {
  if (!parts) return null;
  let pnl = Number(parts.cashUsd) || 0, priced = 0, unpriced = 0;
  for (const p of parts.open || []) {
    let value = null;
    if (p.instrument === "EQUITY") {
      const m = num(marks?.equities?.[p.symbol]);
      if (m != null && m > 0) value = p.units * m;
    } else {
      let per = 0;
      for (const l of p.legs || []) {
        const k = keyOfLeg(p.symbol, l), m = num(marks?.options?.[k]) ?? (marks ? num(p.last?.[k]) : null);
        if (m == null || m < 0) { per = null; break; }
        per += (l.side === "BUY" ? 1 : -1) * m * 100;
      }
      if (per != null && (p.legs || []).length) value = p.units * per;
    }
    if (value == null) { pnl -= Number(p.cashUsd) || 0; unpriced++; } else { pnl += value; priced++; }
  }
  return { pnlUsd: r2(pnl), priced, unpriced };
}

export function ownerStats(closed) {
  const list = (closed || []).filter((t) => t.label !== "top-picks-match" && t.pnlUsd != null);
  const wins = list.filter((t) => t.pnlUsd > 0), losses = list.filter((t) => t.pnlUsd <= 0);
  const sum = (a) => a.reduce((s, t) => s + t.pnlUsd, 0);
  const held = list.map((t) => t.heldDays).sort((a, b) => a - b);
  const median = held.length ? (held.length % 2 ? held[(held.length - 1) / 2] : (held[held.length / 2 - 1] + held[held.length / 2]) / 2) : null;
  const n = list.length, p = n ? wins.length / n : null;
  // A rough 90% range on the win rate (Wilson), so a short record reads as one.
  const z = 1.645, range = n ? (() => { const c = (p + z * z / (2 * n)) / (1 + z * z / n), h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n); return [r2(Math.max(0, c - h) * 100), r2(Math.min(1, c + h) * 100)]; })() : null;
  return { closed: n, wins: wins.length, losses: losses.length, winRatePct: n ? r2(p * 100) : null, winRateRangePct: range,
    totalUsd: r2(sum(list)), avgWinUsd: wins.length ? r2(sum(wins) / wins.length) : null, avgLossUsd: losses.length ? r2(sum(losses) / losses.length) : null,
    profitFactor: losses.length && sum(losses) < 0 ? r2(sum(wins) / -sum(losses)) : null, medianHeldDays: median,
    avgCostUsd: n ? r2(list.reduce((s, t) => s + (t.costUsd || 0), 0) / n) : null, enoughToJudge: n >= 30 };
}

// --- Notes (the site writes these; the mirror never reads them) -------------
// One small raw record beside the trades record. Only the Owner page's POST
// writes it (api/auth/[action].js "owner-trades", its own store lease), so a
// mirror run and an edit never overwrite each other. Nothing here is read by
// an engine, Top Picks, the track record or Book risk's engine totals.
export const OWNER_NOTES_KEY = "_stonks/owner-trades/v1/notes.json";
export const OWNER_NOTES_LEASE = "owner-trades-notes";
export const PLACED_BY = ["MiniMe", "LilSean"];
export const NOTE_LIMITS = Object.freeze({ THESIS: 2000, NOTE: 2000, SETUP: 40, MAX_TRADES: 5000 });
const JOURNAL_ID_RE = /^j[0-9a-z]{6,12}[0-9a-f]{8}$/;
const cleanStr = (v, max) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "").trim().slice(0, max) : "");

export function readOwnerNotes(buf) {
  let doc = null;
  try { doc = buf == null ? null : JSON.parse(Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf)); } catch { doc = null; }
  if (!doc || doc.version !== 1 || !doc.trades || typeof doc.trades !== "object" || Array.isArray(doc.trades)) return buf == null ? { version: 1, trades: {} } : { version: 1, trades: {}, unreadable: true };
  return doc;
}

// One edit from the page: { id, note: { placedBy?, thesis?, setup?,
// conviction?, stop?, target?, note?, label?, journalId? } }. A field sent as
// null or "" goes back to its default. -> { doc, error?, status? }
export function applyOwnerNote(doc, body, { by = "Owner", nowIso = new Date().toISOString() } = {}) {
  // A notes file that could not be read is never overwritten (every note in
  // it would be lost).
  if (doc?.unreadable) return { doc, error: "Your saved notes could not be read, so nothing was changed. Try again later.", status: 503 };
  const id = typeof body?.id === "string" ? body.id : "";
  if (!POSITION_ID_RE.test(id)) return { doc, error: "bad trade id", status: 400 };
  const raw = body?.note;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { doc, error: "Send the note as JSON.", status: 400 };
  const prev = doc.trades[id] || {};
  if (!doc.trades[id] && Object.keys(doc.trades).length >= NOTE_LIMITS.MAX_TRADES) return { doc, error: "Too many trades with notes.", status: 409 };
  const next = { ...prev };
  const has = (k) => Object.prototype.hasOwnProperty.call(raw, k);
  const blank = (v) => v == null || v === "";
  if (has("placedBy")) { if (blank(raw.placedBy)) delete next.placedBy; else if (PLACED_BY.includes(raw.placedBy)) next.placedBy = raw.placedBy; else return { doc, error: "Placed by is MiniMe or LilSean.", status: 400 }; }
  for (const [k, max] of [["thesis", NOTE_LIMITS.THESIS], ["note", NOTE_LIMITS.NOTE], ["setup", NOTE_LIMITS.SETUP]]) {
    if (!has(k)) continue;
    if (!blank(raw[k]) && typeof raw[k] !== "string") return { doc, error: `${k} must be text.`, status: 400 };
    if (typeof raw[k] === "string" && raw[k].length > max * 2) return { doc, error: `Keep the ${k} under ${max} characters.`, status: 400 };
    const v = cleanStr(raw[k], max);
    if (v) next[k] = v; else delete next[k];
  }
  if (has("conviction")) { const c = Number(raw.conviction); if (blank(raw.conviction)) delete next.conviction; else if (Number.isInteger(c) && c >= 1 && c <= 5) next.conviction = c; else return { doc, error: "Conviction is 1 to 5.", status: 400 }; }
  for (const k of ["stop", "target"]) {
    if (!has(k)) continue;
    const v = Number(raw[k]);
    if (blank(raw[k])) delete next[k]; else if (Number.isFinite(v) && v > 0 && v < 1e7) next[k] = Math.round(v * 10000) / 10000; else return { doc, error: `The ${k} must be a price above 0.`, status: 400 };
  }
  // Who placed it: the Owner by hand, or the Owner's agent placing a Top Pick
  // (kept out of the Owner's stats). Blank = what the scan decided.
  if (has("label")) { if (blank(raw.label)) delete next.label; else if (["owner", "top-picks-match"].includes(raw.label)) next.label = raw.label; else return { doc, error: "bad label", status: 400 }; }
  if (has("journalId")) { if (blank(raw.journalId)) delete next.journalId; else if (JOURNAL_ID_RE.test(String(raw.journalId))) next.journalId = String(raw.journalId); else return { doc, error: "bad journal entry id", status: 400 }; }
  delete next.updatedIso; delete next.updatedBy;
  const bare = Object.fromEntries(Object.entries(prev).filter(([k]) => k !== "updatedIso" && k !== "updatedBy"));
  if (JSON.stringify(next) === JSON.stringify(bare)) return { doc, save: false };
  const trades = { ...doc.trades };
  if (Object.keys(next).length) trades[id] = { ...next, updatedIso: nowIso, updatedBy: cleanStr(by, 60) || "Owner" }; else delete trades[id];
  return { doc: { ...doc, trades }, save: true };
}

// --- The engines beside you (read only) ----------------------------------------
// The engines' own Webull results over the same days: every mirror trade
// (engine or Top Picks) closed at Webull since the Owner record started,
// from its real fills and fees. Engine trades that never reached Webull are
// left out, so both sides are measured the same way. Reads the ledger; never
// writes it.
const isCreditStructure = (s) => /credit/.test(String(s || ""));
// Only trades closed in full by real fills count (the ledger's own rule for a
// close price). A trade that ended by expiry settlement has no closing fill
// (the mirror never invents one): counted in `settled`, never priced.
export function mirrorClosedTrades(ledger, sinceIso, unpriced = null) {
  const since = Date.parse(sinceIso || "") || 0, out = [];
  for (const t of Object.values(ledger?.trades || {})) {
    if (!t || typeof t !== "object") continue;
    const open = num(t.fillPrice), close = num(t.closeFillPrice), qty = num(t.closedQty) ?? (close != null ? 1 : 0), filled = num(t.filledQty);
    const closedAt = Date.parse(t.closeFillIso || ""), openedAt = Date.parse(t.fillIso || "");
    if (num(t.settledQty) > 0 && !(num(t.openQty) > 0)) {
      const at = Date.parse(t.flatSinceIso || t.closeFillIso || t.engineExitIso || "");
      if (unpriced && (!Number.isFinite(at) || at >= since)) unpriced.settled++;
      continue;
    }
    if (num(t.openQty) > 0 || (filled != null && qty !== filled)) continue;
    if (open == null || close == null || !(qty > 0) || !Number.isFinite(closedAt) || closedAt < since) continue;
    // Both prices and no paper result: a sale that was held up at Webull
    // (saleWasBlocked, lib/webull-mirror.mjs). It is in no average.
    if (t.paperPnlPct === null) continue;
    const mult = t.instrument === "stock" || t.structure === "shares" ? 1 : 100;
    const credit = isCreditStructure(t.structure);
    const fees = num(t.fees) || 0;
    const pnl = (credit ? open - close : close - open) * qty * mult - fees;
    out.push({ engine: t.engine || null, symbol: t.symbol, pnlUsd: r2(pnl), costUsd: r2(Math.abs(open) * qty * mult),
      heldDays: Number.isFinite(openedAt) ? Math.round((closedAt - openedAt) / DAY_MS * 10) / 10 : null, instrument: mult === 1 ? "EQUITY" : "OPTION" });
  }
  return out;
}
const statRow = (list) => {
  const s = ownerStats(list.map((t) => ({ ...t, label: "owner" })));
  return { closed: s.closed, winRatePct: s.winRatePct, winRateRangePct: s.winRateRangePct, totalUsd: s.totalUsd, avgWinUsd: s.avgWinUsd, avgLossUsd: s.avgLossUsd,
    profitFactor: s.profitFactor, medianHeldDays: s.medianHeldDays, avgCostUsd: s.avgCostUsd };
};
export function engineComparison(ledger, sinceIso, { nameOf = (k) => k } = {}) {
  const unpriced = { settled: 0 };
  const list = mirrorClosedTrades(ledger, sinceIso, unpriced);
  const by = new Map();
  for (const t of list) { const k = t.engine || "top-picks"; if (!by.has(k)) by.set(k, []); by.get(k).push(t); }
  const rows = [...by.entries()].map(([k, l]) => ({ key: k, name: k === "top-picks" ? "Top Picks" : nameOf(k) || k, ...statRow(l) }))
    .sort((a, b) => b.closed - a.closed || a.name.localeCompare(b.name));
  const eng = list.filter((t) => t.engine);
  return { sinceIso: sinceIso || null, all: eng.length ? { key: "engines", name: "All engines", ...statRow(eng) } : null, rows, settledUnpriced: unpriced.settled };
}
// Engine and Top Picks trades at Webull on the same stock while the Owner
// held it (open at any time inside the Owner's dates). Names only.
export function sameStockSameDays(ledger, pos, nowIso, { nameOf = (k) => k } = {}) {
  const from = Date.parse(pos.openedIso || ""), to = Date.parse(pos.closedIso || nowIso || "");
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  const out = [];
  for (const t of Object.values(ledger?.trades || {})) {
    if (t?.symbol !== pos.symbol) continue;
    const a = Date.parse(t.fillIso || ""), b = num(t.openQty) > 0 ? Infinity : (Date.parse(t.closeFillIso || "") || Date.parse(t.flatSinceIso || ""));
    if (!Number.isFinite(a) || !(b >= from) || a > to) continue;
    out.push({ name: t.engine ? nameOf(t.engine) || t.engine : "Top Picks", bias: recordBias({ side: t.side, contract: { structure: t.structure } }) });
  }
  return out.slice(0, 12);
}

// Your record split a few ways: shares or options, long or short (which way
// it bets on the stock), with or against what Mingstreet held at entry, how
// long it was held, and with or without a written thesis.
export function ownerSplits(closed) {
  const list = (closed || []).filter((t) => t.label !== "top-picks-match" && t.pnlUsd != null);
  const groups = [
    ["Shares", (t) => t.instrument === "EQUITY"], ["Options", (t) => t.instrument === "OPTION"],
    ["Bet up", (t) => t.bias > 0], ["Bet down", (t) => t.bias < 0],
    ["With Mingstreet at entry", (t) => t.stamp?.view === "with"], ["Against Mingstreet at entry", (t) => t.stamp?.view === "against"],
    ["Mixed at entry", (t) => t.stamp?.view === "mixed"], ["Nothing open at entry", (t) => t.stamp?.view === "none"],
    ["No direction (e.g. a straddle)", (t) => t.stamp?.view === "neutral"], ["Not recorded at entry", (t) => !t.stamp],
    ["Held under 5 days", (t) => t.heldDays < 5], ["Held 5 to 20 days", (t) => t.heldDays >= 5 && t.heldDays <= 20], ["Held over 20 days", (t) => t.heldDays > 20],
    ["With a thesis", (t) => !!(t.notes?.thesis || t.journal)], ["No thesis", (t) => !(t.notes?.thesis || t.journal)],
  ];
  return groups.map(([name, f]) => { const l = list.filter(f); return l.length ? { name, ...statRow(l) } : null; }).filter(Boolean);
}

// Journal entries for a trade: one that links it (its evidence points at the
// trade, or the note names it), else calls on the same stock and direction
// written from 3 days before the entry to a day after, offered as "Link this".
export function journalMatches(journal, pos, linkedId) {
  const entries = Array.isArray(journal?.entries) ? journal.entries : [];
  const brief = (e) => ({ id: e.id, createdAt: e.createdAt, by: e.author?.name || null, text: String(e.text || "").slice(0, 240), call: e.call || null });
  const linked = entries.find((e) => (linkedId && e.id === linkedId) || (Array.isArray(e.evidence) && e.evidence.some((v) => typeof v?.url === "string" && v.url.includes(`trade=${pos.id}`))));
  if (linked) return { linked: brief(linked), suggest: [] };
  const at = Date.parse(pos.openedIso || ""), want = pos.bias > 0 ? "up" : pos.bias < 0 ? "down" : null;
  if (!Number.isFinite(at) || !want) return { linked: null, suggest: [] };
  const suggest = entries.filter((e) => e?.call?.subject === pos.symbol && e.call.direction === want && Date.parse(e.createdAt) >= at - 3 * DAY_MS && Date.parse(e.createdAt) <= at + DAY_MS)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 3).map(brief);
  return { linked: null, suggest };
}

// Everything the Owner page shows. Order IDs never leave the server.
// notes: readOwnerNotes(); ledger: the Webull ledger (read only, for the
// engines beside you); journal: the intuition journal record (read only).
export function ownerTradesView(record, { enabled = true, nowIso = new Date().toISOString(), notes = null, ledger = null, journal = null, nameOf = (k) => k } = {}) {
  const pos = ownerPositions(record);
  const orders = Object.values(record?.orders || {});
  const working = orders.filter((o) => !o.unparsed && !FINAL.has(o.status)).map((o) => ({ what: describe(o), side: o.side, qty: o.qty, filledQty: o.filledQty, limit: o.limit, placedIso: o.placedIso, status: o.status }));
  const today = String(nowIso).slice(0, 10);
  const dress = (t, isOpen) => {
    const n = notes?.trades?.[t.id] || null;
    const label = n?.label || t.label;
    const j = journal ? journalMatches(journal, t, n?.journalId) : { linked: null, suggest: [] };
    const stamp = t.stamp ? { ...t.stamp, engines: Array.isArray(t.stamp.engines) ? t.stamp.engines.map((e) => ({ ...e, name: nameOf(e.engine) || e.engine })) : null } : null;
    return { ...t, label, scanLabel: t.label, stamp, notes: n ? { placedBy: n.placedBy || null, thesis: n.thesis || null, setup: n.setup || null, conviction: n.conviction ?? null, stop: n.stop ?? null,
      target: n.target ?? null, note: n.note || null, updatedIso: n.updatedIso || null, updatedBy: n.updatedBy || null } : null,
      placedBy: n?.placedBy || PLACED_BY[0], journal: j.linked, journalSuggest: j.suggest,
      sameStock: ledger ? sameStockSameDays(ledger, t, nowIso, { nameOf }) : [],
      ...(isOpen && t.expiry && t.expiry < today ? { expired: true } : {}) };
  };
  const open = pos.open.map((t) => dress(t, true)), closed = pos.closed.map((t) => dress(t, false));
  return {
    asOf: nowIso, enabled, startedIso: record?.startedIso || null, unreadable: !!record?.unreadable,
    lastScan: record?.lastScan ? { atIso: record.lastScan.atIso, okIso: record.lastScan.okIso, error: record.lastScan.error, complete: record.lastScan.complete } : null,
    stats: ownerStats(closed), splits: ownerSplits(closed), open, closed, working,
    engines: ledger ? engineComparison(ledger, record?.startedIso, { nameOf }) : null,
    unparsed: orders.filter((o) => o.unparsed).length, notesUnreadable: !!notes?.unreadable,
    topPicksMatches: closed.filter((t) => t.label === "top-picks-match").length + open.filter((t) => t.label === "top-picks-match").length,
    placedByChoices: PLACED_BY,
  };
}
