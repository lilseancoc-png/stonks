// Alpaca history for the bench (2026-12-10). Runs on the Mac, never in the
// bake: scripts/alpaca-history.mjs is the command line, this file the pure
// parts it uses (tested offline by scripts/alpaca-smoke.mjs).
//
// Two collections, both from Alpaca's free plan:
//  - stocks: one-minute bars from the full market (SIP feed), January 2016
//    onward, except the last 15 minutes. Raw prices (no split or dividend
//    adjustment, so a stored month never changes; adjust with the corporate
//    actions). One file per stock and month:
//      <out>/stocks-1min/<SYM>/<YYYY-MM>.jsonl.gz, rows { t, o, h, l, c, v, n, vw }
//  - options: daily bars (open, high, low, close, volume, trades) of every
//    contract a Top Picks or engine record trade held, February 2024 onward
//    (Alpaca's option history starts then), in the shared option-history row
//    shape (lib/option-history/index.mjs) with source "alpaca" and no bid or
//    ask (bars carry none):
//      <out>/options-daily/<UNDERLYING>/<YEAR>.jsonl.gz
// A manifest per collection makes every run resumable: a finished month or
// an expired contract read through its expiry is never read again.
//
// Alpaca's data is for personal use; the rows stay outside any git checkout
// and only aggregates may ever be committed (the command refuses an output
// folder inside this repo).
import { etClock, sessionForDate } from "../us-equity-calendar.mjs";
import { mirrorLegs } from "../webull-mirror.mjs";

export const HISTORY_VERSION = 1;
export const STOCK_BARS_START = "2016-01";
export const OPTION_BARS_START = "2024-02-01";
// The free plan refuses SIP data newer than 15 minutes; 16 leaves a margin.
export const SIP_DELAY_MS = 16 * 60 * 1000;

const pad = (n) => String(n).padStart(2, "0");
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

// "YYYY-MM" months from `from` through `to` (both "YYYY-MM"), oldest first.
export function monthList(from, to) {
  const out = [];
  let [y, m] = String(from).split("-").map(Number);
  const [ty, tm] = String(to).split("-").map(Number);
  if (![y, m, ty, tm].every(Number.isFinite)) return out;
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${pad(m)}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

// The request window of one month: UTC month bounds, the end held 16 minutes
// back from now for the current month. `complete` once the whole month is
// in the past (the US day after the month's last day has started in UTC).
export function monthWindow(month, nowMs) {
  const [y, m] = month.split("-").map(Number);
  const startMs = Date.UTC(y, m - 1, 1);
  const nextMs = Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1);
  // US evening sessions end before 05:00 UTC the next day.
  const doneMs = nextMs + 6 * 3600000;
  const endMs = Math.min(nextMs - 1000, nowMs - SIP_DELAY_MS);
  return { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), complete: nowMs - SIP_DELAY_MS >= doneMs, empty: endMs <= startMs };
}

// A bar inside the regular session (09:30 to the close, 13:00 on a known half
// day; years outside the holiday table close at 16:00).
export function inRegularSession(t) {
  const ms = Date.parse(t);
  if (!Number.isFinite(ms)) return false;
  const { date, minute } = etClock(ms);
  const s = sessionForDate(date);
  if (s && !s.open) return false;
  return minute >= 570 && minute < (s?.closeMinute ?? 960);
}

// Alpaca's bar -> the stored row. Null for a bar without a time or price.
export function stockBarRow(b) {
  if (!b?.t || !fin(Number(b.c))) return null;
  const row = { t: String(b.t), o: Number(b.o), h: Number(b.h), l: Number(b.l), c: Number(b.c), v: Number(b.v) || 0 };
  if (fin(Number(b.n))) row.n = Number(b.n);
  if (fin(Number(b.vw))) row.vw = Number(b.vw);
  return row;
}

// Every option contract the record trades held: { occ, underlying, expiry,
// strike, right, from, to }, one per OCC symbol, with the widest dates any
// trade on it needed. `records` are parsed picks-accuracy.json /
// engines-record.json objects (open and closed lists). Share trades, spreads
// with missing legs and contracts that expired before Alpaca's option history
// starts are left out.
export function recordContracts(records, { nowMs = Date.now() } = {}) {
  const today = isoDay(nowMs);
  const out = new Map();
  for (const rec of records) {
    for (const list of [rec?.open, rec?.closed]) {
      for (const t of Array.isArray(list) ? list : []) {
        if (!t?.symbol || !t.contract || t.contract.structure === "shares") continue;
        const legs = mirrorLegs(t);
        if (!Array.isArray(legs) || !legs.length) continue;
        const entry = String(t.entryDate || t.entryIso || "").slice(0, 10);
        for (const l of legs) {
          if (!l.expiry || l.expiry < OPTION_BARS_START) continue;
          const occ = occOf(t.symbol, l.expiry, l.type, l.strike);
          if (!occ) continue;
          // From a month before the entry (the contract's run-in), to its
          // expiry or today.
          const from = maxDate(OPTION_BARS_START, /^\d{4}-\d{2}-\d{2}$/.test(entry) ? addDaysIso(entry, -30) : addDaysIso(l.expiry, -120));
          const to = minDate(l.expiry, today);
          const prev = out.get(occ);
          out.set(occ, prev ? { ...prev, from: minDate(prev.from, from), to: maxDate(prev.to, to) } : { occ, underlying: String(t.symbol).toUpperCase(), expiry: l.expiry, strike: l.strike, right: l.type === "PUT" ? "P" : "C", from, to });
        }
      }
    }
  }
  return [...out.values()].sort((a, b) => (a.occ < b.occ ? -1 : 1));
}

// OCC symbol as Alpaca writes it: ROOT + YYMMDD + C/P + strike x 1000 in 8 digits.
export function occOf(underlying, expiry, type, strike) {
  const root = String(underlying || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(expiry || ""));
  const k = Number(strike);
  if (!root || !m || !(k > 0)) return null;
  const milli = Math.round(k * 1000);
  if (milli > 99999999) return null;
  return `${root}${m[1].slice(2)}${m[2]}${m[3]}${String(type).toUpperCase().startsWith("P") ? "P" : "C"}${String(milli).padStart(8, "0")}`;
}

// An option daily bar -> the shared option-history row (no quotes, no greeks).
export function optionBarRow(c, b) {
  if (!b?.t || !fin(Number(b.c))) return null;
  return {
    date: String(b.t).slice(0, 10), symbol: c.occ, expiry: c.expiry, strike: c.strike, right: c.right,
    bid: null, ask: null, iv: null, delta: null, gamma: null, vega: null, theta: null,
    source: "alpaca", underlying: c.underlying,
    open: Number(b.o), high: Number(b.h), low: Number(b.l), close: Number(b.c), volume: Number(b.v) || 0,
    ...(fin(Number(b.n)) ? { trades: Number(b.n) } : {}),
  };
}

// Is a contract finished (read through its expiry, so never read again)?
export function contractDone(c, entry) {
  return !!entry && entry.through >= c.expiry;
}

// Batches of contracts for one request (Alpaca takes many symbols at once;
// the page limit counts bars across all of them).
export function batches(list, size = 40) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function addDaysIso(d, n) {
  const ms = Date.parse(`${d}T12:00:00Z`) + n * 86400000;
  return isoDay(ms);
}
const minDate = (a, b) => (a < b ? a : b);
const maxDate = (a, b) => (a > b ? a : b);
