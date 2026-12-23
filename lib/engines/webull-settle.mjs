// Webull settles (2026-12-11, owner, from the Webull review: "build 1, 2").
//
// The engine record is a paper record: it keeps its own trades whatever the
// Webull paper account filled. Two cases left the two apart for good:
//
//   missed     the mirror tried to buy the trade and its entry ended with
//              nothing filled (price ran past the entry allowance, the
//              contract was not tradable at Webull, the session ended). The
//              account never held it, yet the record kept it open and would
//              count its result. (FUN's NKE 37.5 and AMZN 275 puts, Nov 20
//              and Nov 24.)
//   hand-close the Owner sold the engine's contract by hand at Webull and the
//              mirror adopted that sale as the trade's exit
//              (lib/webull-mirror.mjs adoptOwnerHandCloses). The account no
//              longer holds it, yet the record kept it open. (FUN's CRWV 70
//              put, sold by hand on Dec 7-10.)
//
// This reads the Webull ledger (the bake's hydrated copy, read before the
// wipe) and names those trades by ID. The book (stepBook, `webullSettle`)
// closes each open signal-engine trade named here at the next run, as
// "webull-missed" or "owner-hand-close" (a hand close at the sale price).
// Both are NOT_COUNTED: the trade stays on the record, marked void, and no
// result, learning, Allocator, brake or sizing read moves. So an Owner's hand
// sale never moves an engine metric (owner rule, 2026-11-29), and a trade the
// account never held stops counting.
//
// Not settled (2026-12-22, owner: "Keep them on the record"): a trade the
// engine opened while the site was down until its entry session ended. The
// mirror never had the chance to buy it, so the miss says nothing about the
// trade. The mirror marks it `siteDown`, and it runs to its own exit on
// the record and counts, like any other trade.
//
// Nor (2026-12-22, same choice): a trade a stuck sale kept from being sent
// (lib/webull-sale-hold.mjs). It is named "held": the book keeps it open, and
// puts back one it had already closed as missed (stepBook).
//
// Known lean: a missed entry is often one whose price ran away before Webull
// filled, i.e. a trade that started well, so leaving misses out can make the
// record read a little worse than the signals were. Misses are rare since
// the Dec 2-4 fill fixes; Owner Settings ENGINES_WEBULL_SETTLE turns this off.
//
// Never read: the Owner's own record (lib/owner-trades.mjs). Only the ledger
// trades the mirror keeps for the engines. No AI call, no fetch.

import { entrySessionMatches } from "../webull-execution-policy.mjs";
import { extendedEntryOpen } from "../extended-hours.mjs";
import { missedBySaleHold, oldSaleHolds } from "../webull-sale-hold.mjs";

const num = (v) => { if (v == null || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
// Webull order statuses that end an order (lib/webull-mirror.mjs FINAL).
const FINAL = new Set(["FILLED", "CANCELLED", "FAILED", "REJECTED", "EXPIRED"]);

// One ledger trade -> { kind, price?, at? } or null. nowMs = the run's time:
// a missed entry still inside its own window (same ET day, or an
// out-of-hours entry until the next regular close) can still be retried by
// the mirror (lib/webull-mirror.mjs entryStillOpen), so it is not settled
// until that window has passed.
export function webullSettleOf(t, nowMs = Date.now(), oldHolds = null) {
  if (!t || typeof t !== "object" || !t.engine || !t.tradeId) return null;
  const attempts = [...(Array.isArray(t.entryAttempts) ? t.entryAttempts : []), ...(Array.isArray(t.exitAttempts) ? t.exitAttempts : [])];
  // Anything still working (or never confirmed) can still fill: not settled.
  if (attempts.some((a) => !FINAL.has(String(a?.status || "")) || a?.lookupFailed)) return null;
  if (t.state === "missed") {
    // A missed entry with a recovered or partial fill is not a miss.
    if ((num(t.filledQty) || 0) > 0 || t.entrySource === "manual" || t.needsReview) return null;
    // Opened while the site was down and never tried: it stays on the record.
    if (t.siteDown && !attempts.length) return null;
    if (entrySessionMatches(t, nowMs) || extendedEntryOpen(t, nowMs)) return null;
    // Held back by a stuck sale and never tried: it stays on the record too.
    if (missedBySaleHold(t, oldHolds)) return { kind: "held", at: t.lastProcessedIso || null };
    return { kind: "missed", at: t.lastProcessedIso || null };
  }
  if (t.state === "closed" && t.mirrorCloseReason === "owner-hand-close") {
    const price = num(t.closeFillPrice);
    if (!(price > 0) || !((num(t.filledQty) || 0) > 0) || num(t.closedQty) !== num(t.filledQty)) return null;
    return { kind: "hand-close", price, at: t.closeFillIso || t.mirrorCloseIso || null };
  }
  return null;
}

// The ledger -> Map(tradeId -> { kind, price?, at? }) for engine trades only
// (Top Picks trades are never named: the flagship record is not touched).
export function webullSettleMap(ledger, nowMs = Date.now()) {
  const out = new Map(), old = oldSaleHolds(ledger);
  for (const t of Object.values(ledger?.trades || {})) {
    const s = webullSettleOf(t, nowMs, old);
    if (s) out.set(String(t.tradeId), s);
  }
  return out;
}
