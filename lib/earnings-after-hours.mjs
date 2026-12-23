// After-hours earnings read (2026-12-22, data collection review item 8).
//
// The 16:10 ET close bake (and its closing Brief) reads after-hours quotes,
// but most after-close reports land between about 16:05 and 16:30 ET, so
// many of the day's reporters have no after-hours price yet when it runs; the
// next read was the 09:00 ET pre-open call. Yahoo keeps no after-hours history
// in its daily bars, so a price missed that evening is gone. The 19:00 ET
// transcript dispatch (on time from cron-job.org) now takes one more read of
// that day's after-close reporters with the same batched quote call the Brief
// uses (scripts/earnings-after-hours.mjs), keeps a rolling log here
// (earnings-after-hours.json), and the next bake stamps each move onto its
// print in the earnings history (`ahMovePct`, a fraction like `movePct`), so
// the stock page can show the after-hours move beside the next-day move.
//
// Pure: no network, no file access. No AI.

import { briefEarningsInWindow, quoteExtendedMove, BRIEF_EXT_INDEX_SYMS } from "./brief-extended-hours.mjs";

export const EARNINGS_AFTER_HOURS_KEY = "earnings-after-hours.json";
export const AFTER_HOURS_READ_VERSION = 1;
export const AFTER_HOURS_KEEP_DAYS = 120;
// The read is taken 17:00-21:59 ET on a trading day (the after-hours session
// ends at 20:00; a later quote still carries its last after-hours print).
export const AFTER_HOURS_WINDOW_ET = Object.freeze({ fromMin: 17 * 60, toMin: 22 * 60 });

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const round4 = (n) => Math.round(Number(n) * 1e4) / 1e4;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

// clock = { date, minute } (lib/us-equity-calendar.mjs etClock);
// session = sessionForDate(clock.date).
export function inAfterHoursWindow(clock, session) {
  if (!clock || !session?.open) return false;
  return clock.minute >= AFTER_HOURS_WINDOW_ET.fromMin && clock.minute < AFTER_HOURS_WINDOW_ET.toMin;
}

// The implied move options priced into this print, when the bake stamped one
// (earningsHx.next, or the newest stored event once the print has rolled in).
// A fraction (0.065 = ±6.5%), as stored.
function impliedFor(d, date) {
  const hx = d?.earningsHx;
  if (hx?.next?.date === date && num(hx.next.impliedMovePct) != null) return hx.next.impliedMovePct;
  const events = Array.isArray(hx?.events) ? hx.events : [];
  const ev = events.find((e) => e?.date === date);
  return ev && num(ev.impliedMovePct) != null ? ev.impliedMovePct : null;
}

function sessionOfRow(d, date) {
  const hx = d?.earningsHx;
  const cand = [hx?.next, ...(Array.isArray(hx?.events) ? hx.events : [])].find((e) => e?.date === date);
  const s = String(cand?.session || d?.fundamentals?.nextEarningsSession || "").toUpperCase();
  return s === "PM" || s === "AMC" || s.startsWith("AFTER") ? "PM" : "TBD";
}

// Today's after-close reporters (and today's reporters with no confirmed time).
export function afterHoursReporters({ chains = {}, todayEt }) {
  return briefEarningsInWindow({ chains, session: "afterhours", todayEt })
    .map((e) => ({ ...e, session: sessionOfRow(chains[e.sym], e.date), impliedMovePct: impliedFor(chains[e.sym], e.date) }))
    .sort((a, b) => a.sym.localeCompare(b.sym));
}

// One evening's read. `quotes` from fetchBriefExtendedQuotes (Yahoo quote
// rows keyed by symbol). chPct is a percent, like the Brief's.
export function buildAfterHoursRead({ chains = {}, quotes = {}, todayEt, capturedAtIso = null } = {}) {
  const reporters = afterHoursReporters({ chains, todayEt }).map((e) => {
    const m = quoteExtendedMove(quotes[e.sym], "afterhours", todayEt);
    const implied = num(e.impliedMovePct);
    const chPct = m ? m.pct : null;
    return {
      sym: e.sym,
      session: e.session,
      when: e.when,
      chPct,
      price: m ? m.price : null,
      epsActual: num(e.epsActual),
      epsEstimate: num(e.epsEstimate),
      surprisePct: num(e.surprisePct),
      impliedMovePct: implied,
      // How the after-hours move compares with the move options priced.
      vsImplied: chPct != null && implied != null && implied > 0 ? round2(Math.abs(chPct) / (implied * 100)) : null,
    };
  });
  const indexes = [];
  for (const [sym, label] of BRIEF_EXT_INDEX_SYMS) {
    const m = quoteExtendedMove(quotes[sym], "afterhours", todayEt);
    if (m) indexes.push({ sym, label, chPct: m.pct });
  }
  const priced = reporters.filter((r) => r.chPct != null).length;
  return {
    v: AFTER_HOURS_READ_VERSION,
    date: todayEt,
    capturedAtIso,
    session: "afterhours",
    reporters,
    priced,
    pending: reporters.length - priced,
    indexes,
  };
}

// The rolling file: today's entry replaces any earlier one for the same day.
export function mergeAfterHoursFile(prior, entry, { keepDays = AFTER_HOURS_KEEP_DAYS, builtAtIso = null } = {}) {
  const days = (Array.isArray(prior?.days) ? prior.days : []).filter((d) => d && typeof d.date === "string" && d.date !== entry?.date);
  if (entry?.date) days.push(entry);
  days.sort((a, b) => a.date.localeCompare(b.date));
  const kept = days.slice(-keepDays);
  return { v: AFTER_HOURS_READ_VERSION, builtAtIso, latest: kept.length ? kept[kept.length - 1] : null, days: kept };
}

// The bake's fold: put each priced evening move on its print in the earnings
// history store (store.tickers[SYM].events). Never creates a row, never
// overwrites a move already stamped, skips forced test reads.
export function stampAfterHoursReads(store, file) {
  let stamped = 0;
  if (!store?.tickers || typeof store.tickers !== "object") return { stamped };
  for (const day of Array.isArray(file?.days) ? file.days : []) {
    if (!day?.date || day.forced) continue;
    for (const r of Array.isArray(day.reporters) ? day.reporters : []) {
      if (num(r?.chPct) == null) continue;
      const events = store.tickers[r.sym]?.events;
      const ev = Array.isArray(events) ? events.find((e) => e?.date === day.date) : null;
      if (!ev || num(ev.ahMovePct) != null) continue;
      ev.ahMovePct = round4(r.chPct / 100);
      if (day.capturedAtIso) ev.ahAtIso = day.capturedAtIso;
      stamped++;
    }
  }
  return { stamped };
}
