// The daily loss stop's count (2026-12-23, limits for the whole book;
// docs/owner-controls.md "Account limits").
//
// Owner Settings ACCOUNT_LIMIT_DAY_LOSS_USD is checked in two places: when an
// engine is about to open a trade (book.mjs) and when the Webull mirror is
// about to buy it (lib/owner-controls.mjs mirrorOpenGate). Until this date the
// two counted different trades. The engine side read the signal engines'
// closed results and open moves; the Webull side read every paper close, core
// holdings and Top Picks included, and no open move. On one bad day the engine
// record could open a trade Webull refused, or the other way round.
//
// Now both read this one number off the engines' record: the signal engines'
// result today, closed trades and open ones, since the day's first marks. The
// core engines' monthly holdings and Top Picks are not in it. Paper trials
// are: they are signal-engine trades.
//
// The marks the day is measured from are kept on the record (`record.day`), so
// the site can read them without the engines' state file:
//   { date, start: { tradeId: usd }, last: { tradeId: usd } }
//   start  each open trade's result at the last marks before today's first run
//   last   each open trade's result at the end of the latest run, which is the
//          next day's start
//
// The limit itself is off unless the Owner sets one. Pure; no I/O, no AI.

import { ENGINES } from "./config.mjs";
import { tradeUsd } from "./record.mjs";
import { etClock } from "../us-equity-calendar.mjs";

const usdOf = (t) => Math.round(tradeUsd(t) || 0);
const marksOf = (open) => Object.fromEntries((open || []).filter((t) => t?.tradeId).map((t) => [t.tradeId, usdOf(t)]));
const etDay = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms).date : null; };

// The marks today is measured from. A record with no marks yet (the first run
// after this went live) starts from where its open trades stand.
export function dayStart(record, today, { legacy = null } = {}) {
  const d = record?.day;
  if (d?.date === today && d.start) return d.start;
  if (d?.last) return d.last;
  if (legacy?.date === today && legacy.start) return legacy.start;
  return marksOf(record?.open);
}
// Called at the start of a run (before anything is marked) and at its end.
export function openDay(record, today, opts = {}) {
  if (record.day?.date !== today) record.day = { date: today, start: dayStart(record, today, opts) };
  return record.day;
}
export function closeDay(record) {
  if (record.day) record.day.last = marksOf(record.open);
}

// The signal engines' result today, in whole dollars. `enteredAt`: a trade
// opened by that run counts nothing yet (at entry an option is marked at the
// bid it could be sold for, so it would read as a loss before it has moved).
export function signalDayPnl(record, today, { specs = ENGINES, enteredAt = null, legacy = null } = {}) {
  const start = dayStart(record, today, { legacy });
  let pnl = 0;
  for (const t of record?.closed || []) {
    if (specs[t.engine]?.core || etDay(t.exitDate) !== today || t.outcome === "void") continue;
    pnl += (tradeUsd(t) || 0) - (start[t.tradeId] || 0);
  }
  for (const t of record?.open || []) {
    if (specs[t.engine]?.core || (enteredAt && t.entryDate === enteredAt)) continue;
    pnl += (tradeUsd(t) || 0) - (start[t.tradeId] || 0);
  }
  return Math.round(pnl);
}
