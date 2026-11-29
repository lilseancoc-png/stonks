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
    for (const a of [...(t?.entryAttempts || []), ...(t?.exitAttempts || [])]) if (a?.clientOrderId) ids.add(String(a.clientOrderId));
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

// Fold one scan's history rows into a copy of the record. rows: the raw
// `data` groups of each page (a group holds `orders`, or is a bare order).
// Orders the mirror owns are dropped; one it adopted after an earlier scan
// is removed from the record ("adoption wins").
export function ingestOrderHistory(record, pages, { ledger = null, nowIso = new Date().toISOString(), topSets = [] } = {}) {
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
        const row = { ...o, label, firstSeenIso: prev?.firstSeenIso || nowIso, lastSeenIso: nowIso };
        if (!prev) added++;
        else if (JSON.stringify({ ...prev, lastSeenIso: null }) !== JSON.stringify({ ...row, lastSeenIso: null })) updated++;
        next.orders[key] = row;
      }
    }
  }
  return { record: next, counts: { seen, added, updated, mirror, unparsed, removed } };
}

// The scan window: from a day before the last good scan (fills can be
// reported late), never older than Webull's 7 days. The first scan reads all
// 7 days, so hand orders from the week before go-live are included.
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
export async function scanOwnerOrders({ client, accountId, record, ledger = null, nowMs = Date.now(), clock = Date.now, topSets = [],
  maxPages = OWNER_MAX_PAGES, budgetMs = OWNER_SCAN_BUDGET_MS, check = () => {} }) {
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
  const out = ingestOrderHistory(base, pages, { ledger, nowIso, topSets });
  if (scan.complete) scan.okIso = nowIso;
  const rec = { ...out.record, lastScan: { ...scan, counts: out.counts }, scans: (base.scans || 0) + 1 };
  return { record: rec, counts: out.counts, ok: scan.complete };
}

// What the Owner holds from their own fills since the mirror's holdings
// baseline was captured (fills before it are already in the baseline), plus
// what their still-working orders could add or remove before the mirror's
// positions read. Null when there is no baseline yet (the mirror's first run
// captures everything held as the baseline) or the record is unreadable.
export function ownerSleeve(record, ledger) {
  const since = Date.parse(ledger?.positionBaseline?.capturedAtIso || "");
  if (!record || record.unreadable || !Number.isFinite(since)) return null;
  const equities = {}, options = {}, working = { shares: {}, options: {} }, groups = [];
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
  }
  for (const k of Object.keys(equities)) if (!equities[k]) delete equities[k];
  for (const k of Object.keys(options)) if (!options[k]) delete options[k];
  return { since: new Date(since).toISOString(), equities, options, working, groups, unparsed };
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
export function ownerPositions(record) {
  const fills = Object.values(record?.orders || {}).filter((o) => !o.unparsed && o.filledQty > 0 && o.filledPrice != null && Number.isFinite(Date.parse(o.filledIso || o.placedIso || "")))
    .sort((a, b) => Date.parse(a.filledIso || a.placedIso) - Date.parse(b.filledIso || b.placedIso));
  const open = new Map(), closed = [], refs = new Map();
  const start = (k, o, iso, mult) => ({ key: k, symbol: o.symbol, instrument: o.instrument, what: describe(o), q: 0, cash: 0, cost: 0, fees: 0, orders: 0,
    openedIso: iso, direction: sideSign(o.side) > 0 ? "long" : "short", label: o.label, mult, expiry: o.instrument === "OPTION" ? o.legs[0].expiry : null });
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
        closed.push({ what: p.what, symbol: p.symbol, instrument: p.instrument, direction: p.direction, openedIso: p.openedIso, closedIso: iso,
          heldDays: Math.round(held * 10) / 10, costUsd: r2(p.cost), pnlUsd: r2(pnl), fees: r2(p.fees), pnlPct: p.cost > 0 ? r2(pnl / p.cost * 100) : null,
          label: p.label, orders: p.orders, expiry: p.expiry });
      }
    }
  }
  const openList = [...open.values()].map((p) => ({ what: p.what, symbol: p.symbol, instrument: p.instrument, direction: p.direction, qty: Math.abs(p.q),
    avgPrice: r2(p.cost / Math.abs(p.q) / p.mult), costUsd: r2(p.cost), openedIso: p.openedIso, cashUsd: r2(p.cash - p.fees), fees: r2(p.fees), label: p.label, expiry: p.expiry }));
  return { open: openList, closed: closed.reverse() };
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

// Everything the Owner page shows. Order IDs never leave the server.
export function ownerTradesView(record, { enabled = true, nowIso = new Date().toISOString() } = {}) {
  const pos = ownerPositions(record);
  const orders = Object.values(record?.orders || {});
  const working = orders.filter((o) => !o.unparsed && !FINAL.has(o.status)).map((o) => ({ what: describe(o), side: o.side, qty: o.qty, filledQty: o.filledQty, limit: o.limit, placedIso: o.placedIso, status: o.status }));
  return {
    asOf: nowIso, enabled, startedIso: record?.startedIso || null, unreadable: !!record?.unreadable,
    lastScan: record?.lastScan ? { atIso: record.lastScan.atIso, okIso: record.lastScan.okIso, error: record.lastScan.error, complete: record.lastScan.complete } : null,
    stats: ownerStats(pos.closed), open: pos.open, closed: pos.closed, working,
    unparsed: orders.filter((o) => o.unparsed).length,
    topPicksMatches: pos.closed.filter((t) => t.label === "top-picks-match").length + pos.open.filter((t) => t.label === "top-picks-match").length,
  };
}
