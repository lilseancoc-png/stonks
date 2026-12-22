// The month-end rebalance paper trial (Macro, 2026-12-22;
// ENGINES_TRIAL_MONTH_END).
//
// Pension and target-date funds hold fixed shares of stocks and bonds. When
// one side has beaten the other during a month they sell some of it and buy
// the other into the month's close. The trial buys the side they should be
// buying: on the month's third-to-last session, at the 15:30 ET run, it
// compares SPY's and TLT's month to date and
//   * stocks ahead by `aheadPct` points or more: buys TLT;
//   * stocks behind by `behindPct` points or more: buys SPY,
// and sells at the 15:30 ET run on the month's last session.
//
// Test (daily closes 2006 to October 2026, entry and exit at the close; the
// cutoffs are that sample's own thirds): TLT made +0.50% over the two sessions
// after stocks had led (t 3.6) and SPY +0.53% after stocks had lagged (t 2.5).
// Buying SPY puts after stocks had led was left out: SPY was flat over those
// two sessions in 2016-2026.
//
// The tested closes include dividends and the engine's do not, so the read
// adds back the usual payouts: TLT goes ex-dividend on the first session of
// February to December and again in mid-December, SPY on the third Friday of
// March, June, September and December. Pure; no network.
import { etClock, sessionForDate } from "../us-equity-calendar.mjs";
import { MONTH_END } from "./config.mjs";

const fin = Number.isFinite;
const pad = (n) => String(n).padStart(2, "0");

// A New York date and minute of the day as epoch ms (EST or EDT), or null.
export function etMs(date, minute) {
  for (const offsetMin of [300, 240]) {
    const ms = Date.parse(`${date}T00:00:00Z`) + (minute + offsetMin) * 60000;
    const c = fin(ms) ? etClock(ms) : null;
    if (c && c.date === date && c.minute === minute) return ms;
  }
  return null;
}

// The month's last sessions, oldest first, or null when the calendar does
// not cover the month.
export function lastSessions(date, count = 3) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date || "");
  if (!m) return null;
  const days = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate(), out = [];
  for (let d = days; d > 0 && out.length < count; d--) {
    const s = sessionForDate(`${m[1]}-${m[2]}-${pad(d)}`);
    if (!s) return null;
    if (s.open) out.unshift(s);
  }
  return out.length === count ? out : null;
}

// Whether a run at `nowMs` is the trial's entry run, and when its trade is
// sold: null, or { sellDate, sellAtMs }. The entry run is the last hour of the
// third-to-last session (any run on a half day, which has no 15:30 run).
export function monthEndWindow(nowMs) {
  const { date, minute } = etClock(nowMs);
  const last = lastSessions(date);
  if (!last || last[0].date !== date) return null;
  const s = last[0], out = last[2];
  const from = s.closeMinute < 960 ? s.openMinute : s.closeMinute - 60;
  if (minute < from || minute >= s.closeMinute) return null;
  const sellAtMs = etMs(out.date, out.closeMinute - 60);
  return sellAtMs == null ? null : { sellDate: out.date, sellAtMs };
}

// Payouts a fund usually made since the last month-end, in % of its price.
export function payoutPct(symbol, month) {
  if (symbol === "TLT") return MONTH_END.tltPayoutPct * (month === 1 ? 0 : month === 12 ? 2 : 1);
  return symbol === "SPY" && month % 3 === 0 ? MONTH_END.spyPayoutPct : 0;
}

// A view's month to date in %, payouts added back, from last month's final
// close to the price now; null without that close.
export function monthToDatePct(view, date) {
  const prev = view?.mo?.at(-1), y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
  const want = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
  if (!prev || prev.m !== want || !(prev.c > 0) || !(view.spot > 0)) return null;
  return (view.spot / prev.c - 1) * 100 + payoutPct(view.sym, m);
}

// The trial's read: null, or { side: "TLT" | "SPY" | null, spy, tlt, gap }.
export function monthEndRead(byId, date) {
  const spy = monthToDatePct(byId?.SPY, date), tlt = monthToDatePct(byId?.TLT, date);
  if (spy == null || tlt == null) return null;
  const gap = spy - tlt;
  return { side: gap >= MONTH_END.aheadPct ? "TLT" : gap <= -MONTH_END.behindPct ? "SPY" : null, spy, tlt, gap };
}
