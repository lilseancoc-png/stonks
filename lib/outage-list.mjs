// What to do by hand in the Webull app while the site is down (2026-12-23,
// site-down protection, docs/site-down.md).
//
// Every Webull paper order goes through the site, so while the site is down
// nothing is bought, sold or closed there. The builds on GitHub keep running
// and keep deciding. This compares the saved execution log with the two
// records and lists the trades Webull still holds that cannot wait:
// - options within three trading days of expiry (or already past it), and
// - trades a record has closed that Webull has not sold.
// It also counts the engines' share trades whose stop no longer rests at
// Webull. Read only: saved files in, a list out. No order, no Webull call,
// no AI.
import { etClock, sessionForDate, sessionsBetween } from "./us-equity-calendar.mjs";
import { pickTradeId } from "./pick-trade-text.mjs";
import { isStockTrade } from "./webull-mirror.mjs";

export const NEAR_EXPIRY_SESSIONS = 3;
const FINAL = new Set(["FILLED", "CANCELLED", "FAILED", "REJECTED", "EXPIRED"]);
const num = (v) => v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
const filledOf = (list) => (list || []).reduce((n, a) => n + (num(a.filledQty) ?? (a.status === "FILLED" ? num(a.quantity) ?? 1 : 0)), 0);
// What the log says Webull still holds of a trade.
export const heldQty = (t) => num(t.openQty) ?? ((num(t.filledQty) ?? filledOf(t.entryAttempts)) - (num(t.closedQty) ?? filledOf(t.exitAttempts) + filledOf(t.stopAttempts)) - (num(t.settledQty) ?? 0));

const contractText = (t) => isStockTrade(t) ? "shares" : (t.legs || []).map((l) => `${l.side === "SELL" ? "sold " : ""}${l.expiry} ${l.strike} ${String(l.type || "").toLowerCase()}`).join(" / ");
// The stop order that rests at Webull for a share trade, if one does. A
// DAY stop lapses at that day's close; only a GTC one outlives it.
function restingStop(t, today) {
  const a = [...(t.stopAttempts || [])].reverse().find((x) => !FINAL.has(x.status)) || null;
  if (!a) return null;
  if (a.tif === "DAY" && etClock(Date.parse(a.sentIso) || 0).date < today) return null;
  return a;
}
function handStep(t, qty, expired) {
  if (expired) return "It has expired. Look in the Webull app whether anything is left to do.";
  // Before the outage an open order of the Owner's covered it (2026-12-24, WEBULL_OWNER_ORDERS).
  if (t.ownerOrderHold && !t.needsReview) return `Your own open sell order covers it: lower that order to your own count, or cancel it. Then: ${handStep({ ...t, ownerOrderHold: null }, qty, expired)}`;
  if (t.needsReview) return "Marked for review before the outage. Check the holding in the Webull app first, then close what is there.";
  if (isStockTrade(t)) return `Cancel its resting stop order first, then sell ${qty} shares. The mirror will hold it for review when it is back.`;
  const oneOption = (t.legs || []).length === 1 && t.legs[0].side === "BUY";
  if (oneOption && t.engine && !(num(t.closedQty) > 0)) return `Sell exactly ${qty}. The mirror takes that sale as this trade's exit when it is back.`;
  if (oneOption) return `Sell ${qty}. The mirror will hold it for review when it is back.`;
  return `Close all legs together, ${qty} of each. The mirror will hold it for review when it is back.`;
}

export function outageList({ ledger, acc = null, engines = null }, nowMs = Date.now()) {
  const okLedger = !!ledger && !!ledger.trades && typeof ledger.trades === "object" && !Array.isArray(ledger.trades);
  const clock = etClock(nowMs), today = clock.date, session = sessionForDate(today);
  const closeOver = !!session?.open && clock.minute >= session.closeMinute;
  const recordsRead = { picks: Array.isArray(acc?.closed), engines: Array.isArray(engines?.closed) };
  // A record trade by either name the log may use for it.
  const closed = new Map(), open = new Map();
  if (recordsRead.picks) for (const e of [...acc.closed, ...(Array.isArray(acc.archive) ? acc.archive : [])]) for (const id of [e?.tradeId, e && pickTradeId(e)]) if (id && !closed.has(id)) closed.set(id, e);
  if (recordsRead.engines) for (const e of engines.closed) if (e?.tradeId) closed.set(e.tradeId, e);
  for (const e of Array.isArray(engines?.open) ? engines.open : []) if (e?.tradeId) open.set(e.tradeId, e);

  const rows = [], counts = { held: 0, nearExpiry: 0, expired: 0, exitsNotMade: 0, sharesHeld: 0, sharesNoStop: 0 }, noStop = [];
  for (const [id, raw] of okLedger ? Object.entries(ledger.trades) : []) {
    const t = { tradeId: id, ...raw }, qty = heldQty(t);
    if (!(qty > 0)) continue;
    counts.held++;
    const why = [];
    let expired = false, left = null;
    if (!isStockTrade(t)) {
      const expiry = (t.legs || []).map((l) => String(l?.expiry || "")).sort()[0] || "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) { why.push("its expiry date is not in the log"); counts.nearExpiry++; left = 0; }
      else {
        left = expiry < today || expiry === today && closeOver ? -1 : sessionsBetween(today, expiry);
        if (left < 0) { expired = true; counts.expired++; why.push(`expired ${expiry}`); }
        else if (left <= NEAR_EXPIRY_SESSIONS) { counts.nearExpiry++; why.push(expiry === today ? "expires today" : `expires ${expiry}, ${left} trading day${left === 1 ? "" : "s"} away`); }
      }
    }
    const done = closed.get(t.tradeId) || closed.get(id);
    if (done || t.engineExitIso || t.mirrorCloseReason) {
      counts.exitsNotMade++;
      const at = done?.exitDate || t.engineExitIso || t.mirrorCloseIso;
      why.push(`the record closed it${at ? ` on ${etClock(Date.parse(at)).date}` : ""}${done?.status ? ` (${done.status})` : ""}`);
    }
    if (isStockTrade(t)) {
      counts.sharesHeld++;
      const level = num(open.get(t.tradeId)?.stopLevel);
      if (!why.length && level > 0 && !restingStop(t, today)) { counts.sharesNoStop++; noStop.push({ symbol: t.symbol, qty, stop: level }); }
    }
    if (why.length) rows.push({ tradeId: t.tradeId, symbol: t.symbol, madeBy: t.engine || "Top Picks", qty, position: contractText(t), left, why, step: handStep(t, qty, expired) });
  }
  const rank = (r) => r.left == null ? 50 : r.left < 0 ? 40 : r.left;
  rows.sort((a, b) => rank(a) - rank(b) || String(a.symbol).localeCompare(String(b.symbol)));
  noStop.sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));
  return { checkedAtIso: new Date(nowMs).toISOString(), ledgerRead: okLedger, recordsRead, lastRunIso: okLedger ? ledger.lastRunIso || null : null, rows, noStop, counts };
}

// Numbers and fixed words only: safe for the public log.
export function outageCountsText(r) {
  if (!r.ledgerRead) return ["Outage list: the Webull log could not be read."];
  const c = r.counts, days = r.lastRunIso ? sessionsBetween(etClock(Date.parse(r.lastRunIso)).date, etClock(Date.parse(r.checkedAtIso)).date) : null;
  return [
    `Outage list: ${r.rows.length} held trades need a look (${c.nearExpiry} options within ${NEAR_EXPIRY_SESSIONS} trading days of expiry, ${c.expired} past expiry, ${c.exitsNotMade} the record closed that Webull has not sold).`,
    `Outage list: ${c.held} trades held in all; ${c.sharesNoStop} of ${c.sharesHeld} share trades have a stop on the record that does not rest at Webull.`,
    `Outage list: ${days == null ? "the last mirror run is unknown" : `${days} trading day${days === 1 ? "" : "s"} since the last mirror run`}.${r.recordsRead.picks && r.recordsRead.engines ? "" : " One of the two records could not be read, so sales may be missing."}`,
  ];
}
// The full list, for a private terminal only.
export function outageFullText(r) {
  const out = [...outageCountsText(r)];
  if (r.lastRunIso) out.push(`Last mirror run: ${new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" }).format(new Date(r.lastRunIso))} ET. Anything done at Webull after that is not in this list.`);
  for (const x of r.rows) out.push("", `${x.symbol}  ${x.position}  x${x.qty}  (${x.madeBy})`, `  Why: ${x.why.join("; ")}.`, `  Do: ${x.step}`);
  if (r.noStop.length) out.push("", "Share trades with no stop resting at Webull (engine stop price):", ...r.noStop.map((s) => `  ${s.symbol}  ${s.qty} shares  ${s.stop}`));
  return out;
}
