// Option-to-stock volume (O/S), 2026-12-22, from the order flow research.
//
// A stock's option volume for one session (every strike, each contract is 100
// shares) divided by the shares that traded that session. Johnson and So (2012)
// found that US stocks with LOW option volume for their share volume did better
// over the next week, so the low side is the bullish side. The effect has faded
// since their sample ended in 2010 (docs/top-picks.md), which is why this is a
// test and not a vote. Two shadow keys carry it:
//
//   osr  option volume x 100 over share volume, % (ranked against the other
//        names on the same day by lib/shadow-research.mjs)
//   osd  osr against the stock's own average over its last 20 logged
//        sessions, % above or below (10 sessions needed)
//
// Rules that keep a day comparable with the next:
//   - only a finished session counts, read once at least OS_SETTLE_MINUTES
//     after its close. A build during the session logs the session before.
//   - only contracts that traded that session count: Yahoo keeps showing an
//     option's old volume until it trades again.
//   - contracts that expired that session are left out (the chain fetch drops
//     them after the close), so a Friday reads like any other day.
//   - funds are left out: index and hedging trades drive their option volume.
// Yahoo's option feed runs about 15 minutes late, so the 16:10 ET read misses
// the last few minutes of every name alike.
//
// Logged and tested, never scored. Pure; no network, no AI.
import { etClock, sessionForDate, previousTradingDate } from "./us-equity-calendar.mjs";
import { lastTradeMs } from "./flow-direction.mjs";

// Which covered names are funds. `SECTORS` files most of them under "ETF";
// DRAM (a memory-chip fund) sits under Semis, so it is named here. The move-size
// read and the call-wall check leave the same names out.
export const FUNDS_IN_A_SECTOR = Object.freeze(["DRAM"]);
export const fundCheck = (sectors) => (sym) => sectors?.[sym] === "ETF" || FUNDS_IN_A_SECTOR.includes(sym);

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const etDate = (v) => {
  const ms = v == null ? NaN : v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(ms) ? etClock(ms).date : null;
};

export const OS_KEYS = Object.freeze(["osr", "osd"]);
// The side the idea predicts, fixed before any day was logged: low is bullish.
export const OS_WANT = -1;
export const OS_SETTLE_MINUTES = 5;
export const OS_OWN_SESSIONS = 20;
export const OS_OWN_MIN = 10;

// Adds up one name's option volume while its chain is being fetched. `quote`
// is the stock quote that came with the chain; its trade time names the
// session. Feed it each expiration's raw rows, then read total().
export function optionVolumeTally(quote) {
  const day = etDate(quote?.regularMarketTime);
  let contracts = 0, lines = 0;
  return {
    add(entry) {
      if (!day) return;
      for (const c of [...(entry?.calls || []), ...(entry?.puts || [])]) {
        const v = num(c?.volume), at = lastTradeMs(c?.lastTradeDate);
        if (!(v > 0) || at == null || etClock(at).date !== day) continue;
        contracts += v;
        lines += 1;
      }
    },
    total: () => (day ? { day, contracts, lines, shares: num(quote?.regularMarketVolume) } : null),
  };
}

// The last session that had finished by `nowMs`, or null in an unlisted year.
export function lastFinishedSession(nowMs) {
  const clock = etClock(nowMs), s = sessionForDate(clock.date);
  if (!s) return null;
  return s.open && clock.minute >= s.closeMinute + OS_SETTLE_MINUTES ? clock.date : previousTradingDate(clock.date);
}

// { SYM: [osr, oldest first] } for the logged sessions before `day`. A row
// counts only when it holds its own day's read (`osDay`), so a value carried
// into the next morning is never counted twice.
function ownHistory(days, day) {
  const out = {};
  const used = (days || []).filter((d) => d?.date && d.date < day && d.shadow?.osDay === d.date)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-OS_OWN_SESSIONS);
  for (const d of used) {
    const k = d.shadow.keys?.indexOf("osr") ?? -1;
    if (k < 0) continue;
    for (const [sym, row] of Object.entries(d.shadow.rows || {})) {
      const v = Array.isArray(row) ? num(row[k]) : null;
      if (v > 0) (out[sym] ||= []).push(v);
    }
  }
  return out;
}

// The day's reads for the shadow block. chains: { SYM: { _optVol, _fetchedAt } }
// (the tally above); days: grades-daily rows. A build after the close reads the
// chains; a build during the next session, whose chains hold a part day, reads
// the logged values of the session before.
// Returns { day, rows: { SYM: { osr, osd } } } or null.
export function optionStockReads(chains, days, { nowMs, isFund = () => false } = {}) {
  const day = lastFinishedSession(nowMs);
  if (!day) return null;
  const osr = {};
  const row = (days || []).find((d) => d?.date === day && d.shadow?.osDay === day);
  const k = row?.shadow?.keys?.indexOf("osr") ?? -1;
  if (k >= 0) for (const [sym, vals] of Object.entries(row.shadow.rows || {})) {
    const v = Array.isArray(vals) ? num(vals[k]) : null;
    if (v > 0) osr[sym] = v;
  }
  for (const [sym, d] of Object.entries(chains || {})) {
    const t = d?._optVol;
    if (!t || t.day !== day || isFund(sym) || !(t.contracts > 0) || !(t.shares > 0)) continue;
    // The chain itself must have been read after that session ended.
    const at = Date.parse(d._fetchedAt || "");
    if (!Number.isFinite(at) || lastFinishedSession(at) !== day) continue;
    osr[sym] = r2((t.contracts * 100 / t.shares) * 100);
  }
  if (!Object.keys(osr).length) return null;
  const own = ownHistory(days, day), rows = {};
  for (const [sym, v] of Object.entries(osr)) {
    const past = own[sym] || [];
    const avg = past.length >= OS_OWN_MIN ? past.reduce((a, b) => a + b, 0) / past.length : null;
    rows[sym] = { osr: v, ...(avg > 0 ? { osd: r2((v / avg - 1) * 100) } : {}) };
  }
  return { day, rows };
}
