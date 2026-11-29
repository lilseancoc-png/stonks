// Daily bars that Yahoo left out, filled from the same stock's 30-minute bars
// (2026-11-29). After SanDisk's split week (2026-11-20) Yahoo's daily chart
// for SNDK skipped every session from Nov 20 to Nov 25 while its 30-minute
// chart had all of them, so the stock's technicals, streaks and charts jumped
// from Nov 19 to Nov 27 and the strategy engines left it out as stale. A
// missing session inside the daily window, or after its last bar, is rebuilt
// from a complete regular session of 30-minute bars (open of the first bar,
// high and low of all, close of the last, volume summed). A session that is
// not complete in the 30-minute bars, today's session, or a date the market
// was closed is never made up, nor one whose close is more than 2x away from
// the last daily close before it (a split the 30-minute bars may not carry).
// Pure; no network.
//
// The 30-minute bars on a 13:00 ET early close also lose their after-close
// rows (trimEarlyClose): Yahoo returns flat, zero-volume 13:30-15:30 rows on
// those days, which drew a flat tail on the 1W / 1M charts.

import { sessionForDate } from "./us-equity-calendar.mjs";

const BAR_MIN = 30;
const OPEN_MIN = 570; // 09:30 ET
const fin = (x) => typeof x === "number" && Number.isFinite(x);
const minuteOf = (t) => {
  const m = /^\d{4}-\d{2}-\d{2} (\d{2}):(\d{2})$/.exec(String(t || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// Drop 30-minute rows stamped at or after a known early close.
export function trimEarlyClose(intraday) {
  if (!Array.isArray(intraday)) return intraday;
  return intraday.filter((b) => {
    const date = String(b?.t || "").slice(0, 10);
    const s = sessionForDate(date), m = minuteOf(b?.t);
    return !s || m == null || s.closeMinute >= 960 || m < s.closeMinute;
  });
}

// One complete regular session per date from 30-minute bars: { date: bar }.
export function sessionsFromIntraday(intraday) {
  const by = new Map();
  for (const b of Array.isArray(intraday) ? intraday : []) {
    const date = String(b?.t || "").slice(0, 10), m = minuteOf(b?.t);
    if (m == null || !fin(b?.c) || b.c <= 0) continue;
    if (!by.has(date)) by.set(date, []);
    by.get(date).push({ ...b, m });
  }
  const out = {};
  for (const [date, rows] of by) {
    const s = sessionForDate(date);
    if (!s?.open) continue;
    rows.sort((a, b) => a.m - b.m);
    const want = (s.closeMinute - OPEN_MIN) / BAR_MIN;
    const last = rows[rows.length - 1];
    // Complete: starts at the open, reaches the last half hour, at most one
    // bar missing in between.
    if (rows[0].m !== OPEN_MIN || last.m < s.closeMinute - BAR_MIN || rows.length < want - 1) continue;
    let h = -Infinity, l = Infinity, v = 0, vKnown = false;
    for (const r of rows) {
      const hi = fin(r.h) ? r.h : r.c, lo = fin(r.l) ? r.l : r.c;
      if (hi > h) h = hi;
      if (lo < l) l = lo;
      if (fin(r.v)) { v += r.v; vKnown = true; }
    }
    out[date] = { o: fin(rows[0].o) ? rows[0].o : rows[0].c, c: last.c, h, l, v: vKnown ? v : null, t: date };
  }
  return out;
}

// Daily bars with missing sessions filled from the intraday ones. Returns
// { bars, filled: [dates] }; `bars` keeps every own property of the input
// array (bars.splitEvents) and is the same array when nothing is filled.
export function fillDailyGaps(daily, intraday, { todayEt } = {}) {
  if (!Array.isArray(daily) || daily.length < 2) return { bars: daily, filled: [] };
  const sessions = sessionsFromIntraday(intraday);
  const have = new Set(daily.map((b) => b?.t).filter(Boolean));
  const first = daily.find((b) => b?.t)?.t;
  const known = daily.filter((b) => b?.t && fin(b?.c) && b.c > 0).sort((a, b) => String(a.t).localeCompare(String(b.t)));
  // A rebuilt close more than 2x away from the last daily close before it is
  // left out: the 30-minute bars may not be split-adjusted like the daily ones.
  const believable = (d) => {
    let prior = null;
    for (const b of known) { if (b.t < d) prior = b; else break; }
    const r = prior ? sessions[d].c / prior.c : 1;
    return r >= 0.5 && r <= 2;
  };
  const add = Object.keys(sessions)
    .filter((d) => first && d > first && !have.has(d) && (!todayEt || d < todayEt) && believable(d))
    .sort();
  if (!add.length) return { bars: daily, filled: [] };
  // Same bar shape as Yahoo's (no marker field: bars reach written files).
  const merged = [...daily, ...add.map((d) => sessions[d])]
    .sort((a, b) => String(a.t).localeCompare(String(b.t)));
  for (const k of Object.keys(daily)) if (!/^\d+$/.test(k)) merged[k] = daily[k];
  return { bars: merged, filled: add };
}
