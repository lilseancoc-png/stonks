// Extended-hours share trading (2026-12-07, owner: "23/5 trading is live
// now ... expand when our engines can trade"). One place for:
//   * which trading session a moment falls in (Webull's OpenAPI sessions,
//     changelog 2026-11-28): regular (CORE, 09:30-16:00 ET), pre-market and
//     after-hours (ALL, 04:00-09:30 and 16:00-20:00; 17:00 on a half day),
//     overnight (NIGHT, 20:00 to 04:00 before a trading day);
//   * what the engines and the Webull paper mirror may do in it (Owner
//     Settings ENGINES_EXTENDED: entries = buy and sell before and after the
//     regular session, sell only overnight; exits = sell only; off = regular
//     session only);
//   * the extended-hours price read from Webull's stock snapshot (ovn_* at
//     night, the top-level book with its own quote time before and after
//     the regular session; Webull's paper data is about 15 minutes late).
// Outside the regular session Webull takes limit orders on whole shares
// only, never options, never short (the engines are long only). Pure code,
// no fetch.

import { etClock, sessionForDate } from "./us-equity-calendar.mjs";

export const EXTENDED_MODES = Object.freeze(["entries", "exits", "off"]);
export const EXTENDED = Object.freeze({
  // Webull's paper extended and overnight data is ~15 minutes old; a quote
  // older than this is not traded on.
  maxQuoteAgeMs: 20 * 60 * 1000,
  // Thin books: no order off a bid/ask wider than this share of the mid.
  maxSpreadPct: 2.5,
  // Normal after-hours end (minutes after midnight ET), and on a half day.
  postEnd: 20 * 60,
  postEndHalfDay: 17 * 60,
  preStart: 4 * 60,
  nightStart: 20 * 60,
});

export function extendedMode(env = process.env) {
  const v = String(env?.ENGINES_EXTENDED ?? "").trim().toLowerCase();
  if (["0", "off", "false", "no"].includes(v)) return "off";
  if (v === "exits") return "exits";
  return "entries";
}

function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// The trading session at `ms`: { id, webull, date, minute }. id is "core",
// "pre", "post", "night" or "closed"; webull the order's
// support_trading_session (null when closed); date the ET calendar date.
// A year the NYSE table does not list is "closed" (refuse to guess).
export function tradingSessionAt(ms) {
  const { date, minute } = etClock(ms);
  const s = sessionForDate(date);
  const closed = { id: "closed", webull: null, date, minute };
  if (!s) return closed;
  if (s.open) {
    if (minute < EXTENDED.preStart) return { id: "night", webull: "NIGHT", date, minute };
    if (minute < s.openMinute) return { id: "pre", webull: "ALL", date, minute };
    if (minute < s.closeMinute) return { id: "core", webull: "CORE", date, minute };
    const postEnd = s.closeMinute < 960 ? EXTENDED.postEndHalfDay : EXTENDED.postEnd;
    if (minute < postEnd) return { id: "post", webull: "ALL", date, minute };
  }
  // 20:00 to midnight: overnight only when the next calendar day trades
  // (Sunday night yes, Friday night no).
  if (minute >= EXTENDED.nightStart) {
    const next = sessionForDate(addDays(date, 1));
    if (next?.open) return { id: "night", webull: "NIGHT", date, minute };
  }
  return closed;
}

// May this phase ("entry" or "exit") of a share trade go out in this
// session under the mode? The regular session always may.
export function extendedAllows(mode, sessionId, phase) {
  if (sessionId === "core") return true;
  if (mode === "off" || !["pre", "post", "night"].includes(sessionId)) return false;
  if (phase !== "entry") return true;
  return mode === "entries" && sessionId !== "night";
}

// ET wall time -> epoch ms (tries both US Eastern offsets).
export function etWallMs(date, minute) {
  const [y, m, d] = date.split("-").map(Number);
  for (const off of [4, 5]) {
    const ms = Date.UTC(y, m - 1, d, 0, 0) + minute * 60000 + off * 3600000;
    const c = etClock(ms);
    if (c.date === date && c.minute === minute) return ms;
  }
  return null;
}

// The first regular-session close after `ms` (epoch ms), or null when the
// calendar has no row.
export function nextRegularCloseMs(ms) {
  let date = etClock(ms).date;
  for (let i = 0; i < 10; i++) {
    const s = sessionForDate(date);
    if (!s) return null;
    if (s.open) {
      const close = etWallMs(date, s.closeMinute);
      if (close != null && close > ms) return close;
    }
    date = addDays(date, 1);
  }
  return null;
}

// An engine share trade opened outside the regular session (the 16:10 ET
// after-close run) may be bought until the close of the next regular
// session; one opened in the regular session keeps the same-day rule.
export function outOfHoursEntry(t) {
  const e = Date.parse(t?.engineEntryIso);
  return Number.isFinite(e) && tradingSessionAt(e).id !== "core";
}
export function extendedEntryOpen(t, nowMs) {
  const e = Date.parse(t?.engineEntryIso);
  if (!Number.isFinite(e) || !outOfHoursEntry(t)) return false;
  const close = nextRegularCloseMs(e);
  return close != null && nowMs < close;
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

// One Webull stock snapshot row -> the price to trade on in this session, or
// { why } when there is none. Night: ovn_bid / ovn_ask with ovn_quote_time.
// Pre-market and after-hours: the top-level book with quote_time (at night
// the top-level book still shows the after-hours close, so it is never used
// then).
export function extendedQuote(row, sessionId, nowMs, { maxAgeMs = EXTENDED.maxQuoteAgeMs, maxSpreadPct = EXTENDED.maxSpreadPct } = {}) {
  if (!row || typeof row !== "object") return { why: "no snapshot" };
  const night = sessionId === "night";
  const bid = num(night ? row.ovn_bid : row.bid), ask = num(night ? row.ovn_ask : row.ask);
  // Webull stamps some rows in seconds and some in milliseconds.
  const atRaw = num(night ? (row.ovn_quote_time ?? row.ovn_last_trade_time) : (row.quote_time ?? row.extend_hour_last_trade_time ?? row.last_trade_time));
  const at = atRaw == null ? null : atRaw > 0 && atRaw < 1e12 ? atRaw * 1000 : atRaw;
  const last = num(night ? row.ovn_price : (row.extend_hour_last_price ?? row.price));
  if (!(bid > 0) || !(ask > 0) || bid > ask) return { why: "no two-sided quote" };
  if (!(at > 0)) return { why: "quote has no time" };
  if (nowMs - at > maxAgeMs) return { why: "quote stale" };
  const mid = (bid + ask) / 2;
  if ((ask - bid) / mid * 100 > maxSpreadPct) return { why: "spread too wide" };
  return { bid, ask, mid: Math.round(mid * 100) / 100, spot: last > 0 ? last : Math.round(mid * 100) / 100, quoteAsOf: new Date(at).toISOString(), session: sessionId,
    source: night ? "Webull overnight quote" : "Webull extended-hours quote" };
}
