// Buys a stuck sale held back at Webull (2026-12-22, owner: "Only the
// refused-sale fix"; picks missed because of the block stay on the record).
//
// A sale Webull refuses 12 times in a day is marked for review. Until this
// date that mark held every new buy in the account (it now holds the same
// stock, WEBULL_SALE_HOLD). An engine trade that was never sent for that
// reason says nothing about the trade, so its engine's record keeps it, like
// one opened while the site was down (lib/engines/webull-settle.mjs).
//
// The mirror stamps a trade it holds back (`saleHold`). Trades held before the
// stamp existed (from 16 December 2026) are read from the ledger once: never
// tried, no quote problem, and their entry session ended while the stuck sale
// was already marked. The mirror's first run with this code writes that stamp
// on them (`stampSaleHolds`) and sets `saleHoldStampedIso`; after that only
// the stamp counts. No fetch, no AI call.
import { etClock } from "./us-equity-calendar.mjs";

export const EXIT_TRIES_PER_DAY = 12;
export const EXIT_TRIES_NOTE = "Exit still unfilled after 12 attempts this session; check Webull.";
// How the mirror words an entry that ended with nothing sent.
const NEVER_SENT = ["Session ended without a confirmed entry fill.", "Entry session ended; no automatic next-day entry."];

const etDay = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms).date : null; };

// The time of a trade's 12th exit try in one ET day (the first such day), or
// null. Tries refused because the market was shut, and part sales, don't count.
export function exitTriesUsedIso(t) {
  const n = {};
  for (const a of t?.exitAttempts || []) {
    const d = a && !a.marketClosed && !a.trim ? etDay(a.sentIso) : null;
    if (d && (n[d] = (n[d] || 0) + 1) >= EXIT_TRIES_PER_DAY) return a.sentIso;
  }
  return null;
}
// A 12-tries review from before it had a code: its own note, or the "no usable
// quote" note a later try can write over it. Also on a sold trade: the version
// before this one keeps the mark after the sale fills, and it can run first
// when the site comes back.
export function exitTriesReviewUncoded(t) {
  const note = String(t?.note || "");
  return !!t?.needsReview && !t.reviewCode && ["exiting", "closed"].includes(t.state) &&
    (note.startsWith(EXIT_TRIES_NOTE) || note.startsWith("Exit needs a usable quote") && !!exitTriesUsedIso(t));
}

const neverSent = (t) => t?.state === "missed" && !(t.entryAttempts || []).length && !(Number(t.filledQty) > 0) && t.entrySource !== "manual" && !t.needsReview && t.lastExecutionBlock?.phase !== "entry";

// Trade IDs the old account-wide hold kept from being sent. Empty once the
// mirror has stamped the ledger.
export function oldSaleHolds(ledger) {
  const out = new Map();
  if (!ledger || ledger.saleHoldStampedIso) return out;
  const trades = Object.values(ledger.trades || {}).filter((t) => t && typeof t === "object");
  const since = trades.filter(exitTriesReviewUncoded).map(exitTriesUsedIso).filter(Boolean).sort()[0];
  if (!since) return out;
  for (const t of trades) {
    const day = etDay(t.engineEntryIso);
    if (!t.siteDown && !t.saleHold && neverSent(t) && NEVER_SENT.some((n) => String(t.note || "").startsWith(n)) && day && day >= etDay(since)) out.set(String(t.tradeId), since);
  }
  return out;
}
export function stampSaleHolds(ledger, nowIso) {
  const held = oldSaleHolds(ledger);
  for (const t of Object.values(ledger.trades || {})) if (held.has(String(t?.tradeId))) t.saleHold = { sinceIso: held.get(String(t.tradeId)) };
  ledger.saleHoldStampedIso ||= nowIso;
  return held.size;
}
// One ledger trade: missed only because a stuck sale held it back.
export const missedBySaleHold = (t, old = null) => neverSent(t) && !!(t.saleHold || old?.has(String(t.tradeId)));
