// Extended-hours price passes for the strategy engines (2026-12-07, owner:
// "23/5 trading is live now ... expand when our engines can trade").
//
// Outside the regular session the engines' open SHARE trades are still marked
// and still hit their price exits. The Webull keys live only in Vercel, so the
// pass runs inside the mirror's own request (api/auth/[action].js
// `webull-mirror`), which the engines clock calls at each extended-hours slot.
//
// It never writes engines-record.json: the bake owns that key and its push
// would overwrite a request-time write (scripts/sync-data.mjs re-stages every
// bake-owned key). Instead each pass
//   * reads one batched Webull snapshot with the extended-hours and overnight
//     blocks (one call per category, up to 100 names),
//   * queues the prices it read in the request-time-exclusive
//     `engines-session.json` (lib/data-ownership.mjs), and
//   * applies them to its own copy of the engine record, so the mirror sees
//     the closes and sells the shares in this session.
// The next bake replays the queued batches through the same book code
// (lib/engines/book.mjs stepSessionBook) against the real record and state,
// at the prices and times they were read, and clears what it applied. So a
// pass can be repeated or lost without double-closing or losing a sale.

import { tradingSessionAt, extendedQuote } from "./extended-hours.mjs";
import { snapshotRow } from "./webull-quotes.mjs";

export const SESSION_QUEUE_KEY = "engines-session.json";
// Batches kept in the queue. A bake clears what it applies, so this only
// bounds the file if several bakes in a row fail.
export const SESSION_BATCHES_KEPT = 60;
// Names read in one snapshot call (Webull's documented cap is 100).
export const SESSION_SYMBOLS_PER_CALL = 50;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

export function emptySessionQueue() { return { version: 1, batches: [] }; }

// The stored queue, or an empty one when it is missing or will not parse (a
// lost batch only means the record catches up at the next pass).
export function readSessionQueue(body) {
  if (body == null) return emptySessionQueue();
  try {
    const doc = JSON.parse(Buffer.isBuffer(body) ? body.toString("utf8") : String(body));
    if (!doc || typeof doc !== "object" || !Array.isArray(doc.batches)) return emptySessionQueue();
    return { version: 1, batches: doc.batches.filter(validBatch) };
  } catch { return emptySessionQueue(); }
}

export function validBatch(b) {
  return !!b && typeof b === "object" && typeof b.at === "string" && Number.isFinite(Date.parse(b.at)) &&
    typeof b.session === "string" && !!b.quotes && typeof b.quotes === "object" && !Array.isArray(b.quotes) &&
    Object.values(b.quotes).every((q) => q && num(q.mid) > 0);
}

export function addSessionBatch(queue, batch) {
  const q = queue && Array.isArray(queue.batches) ? queue : emptySessionQueue();
  if (!validBatch(batch) || !Object.keys(batch.quotes).length) return q;
  return { version: 1, batches: [...q.batches, batch].slice(-SESSION_BATCHES_KEPT) };
}

// Batches with a time at or before `iso` taken out (what a bake applied).
export function clearAppliedBatches(queue, iso) {
  const cut = Date.parse(iso);
  const q = queue && Array.isArray(queue.batches) ? queue : emptySessionQueue();
  if (!Number.isFinite(cut)) return q;
  return { version: 1, batches: q.batches.filter((b) => Date.parse(b.at) > cut) };
}

// One batched read of the extended-hours / overnight book for these names.
// Returns { quotes: { SYM: { mid, spot, source, quoteAsOf } }, calls, skipped }
// where skipped names say why in fixed words (a public workflow log reads them).
export async function fetchSessionQuotes(client, symbols, { nowMs = Date.now(), sessionId = null, categories = null, perCall = SESSION_SYMBOLS_PER_CALL } = {}) {
  const out = { quotes: {}, calls: 0, skipped: {}, session: sessionId || tradingSessionAt(nowMs).id };
  const want = [...new Set((symbols || []).map((s) => String(s || "").toUpperCase()).filter(Boolean))];
  if (!want.length) return out;
  if (typeof client?.stockSnapshots !== "function") { out.skipped.all = "no snapshot endpoint"; return out; }
  if (!["pre", "post", "night"].includes(out.session)) { out.skipped.all = "not an extended-hours session"; return out; }
  const note = (sym, why) => { out.skipped[sym] = why; };
  let left = want;
  for (const cat of ["US_STOCK", "US_ETF"]) {
    if (!left.length) break;
    // Names already known to answer under the other category are not re-asked.
    const ask = categories ? left.filter((s) => (categories.get(s) || cat) === cat) : left;
    if (!ask.length) continue;
    const missing = [];
    for (let i = 0; i < ask.length; i += perCall) {
      const part = ask.slice(i, i + perCall);
      let resp = null;
      try { resp = await client.stockSnapshots(part, cat, { extended: true }); out.calls++; }
      catch (err) {
        if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
        for (const s of part) note(s, "snapshot read failed");
        continue;
      }
      for (const s of part) {
        const row = snapshotRow(resp, s);
        if (!row) { missing.push(s); continue; }
        categories?.set(s, cat);
        const q = extendedQuote(row, out.session, nowMs);
        if (q.why) { note(s, q.why); continue; }
        delete out.skipped[s];
        out.quotes[s] = { mid: q.mid, spot: q.spot, source: q.source, quoteAsOf: q.quoteAsOf };
      }
    }
    left = missing;
    for (const s of missing) note(s, cat === "US_ETF" ? "not in the snapshot" : "not in the stock snapshot");
  }
  return out;
}

// The open share trades an extended-hours pass prices: signal engines only
// (the core engines rebalance monthly on a regular session), shares only
// (options trade 09:30-16:00 ET).
export function sessionSymbols(record, { isShares, isCore }) {
  const open = Array.isArray(record?.open) ? record.open : [];
  return [...new Set(open.filter((t) => t?.symbol && isShares(t) && !isCore(t.engine)).map((t) => String(t.symbol).toUpperCase()))];
}

// One mirror run's view of the engine record (2026-12-07 audit). The queued
// batches no bake has folded in yet are applied first, oldest first, the way
// the bake will apply them, so a trade an earlier pass sold never reads as
// open again (its price may have come back since); then, outside the regular
// session, this run's quotes. `step` is lib/engines/book.mjs stepSessionBook;
// it is passed in so this module stays light. Never changes `record` or
// `queue`: returns { record (a copy when anything closed, else the input),
// queue, pending (closes replayed), closed (this run's closes) }.
export function sessionPassRecord({ record, queue, quotes = null, sessionId = null, nowIso = null, step, dateOf = (iso) => tradingSessionAt(Date.parse(iso)).date }) {
  const q = queue && Array.isArray(queue.batches) ? queue : emptySessionQueue();
  let copy = null, pending = 0, closed = 0, nextQueue = q;
  if (q.batches.length) {
    copy = JSON.parse(JSON.stringify(record));
    for (const b of [...q.batches].sort((x, y) => Date.parse(x.at) - Date.parse(y.at))) {
      pending += step({ engines: {} }, copy, { nowIso: b.at, today: dateOf(b.at), quotes: b.quotes, session: b.session }).closed.length;
    }
  }
  if (quotes && Object.keys(quotes).length && nowIso) {
    const next = JSON.parse(JSON.stringify(copy || record));
    closed = step({ engines: {} }, next, { nowIso, today: dateOf(nowIso), quotes, session: sessionId }).closed.length;
    if (closed) { copy = next; nextQueue = addSessionBatch(q, { at: nowIso, session: sessionId, quotes }); }
  }
  return { record: copy && (pending || closed) ? copy : record, queue: nextQueue, pending, closed };
}
