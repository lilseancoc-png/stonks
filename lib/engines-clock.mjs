// The engines clock (2026-12-07, owner: "23/5 trading is live now ... expand
// when our engines can trade, when we do our refresh scans").
//
// GitHub's cron runs minutes to hours late, and cron-job.org's slots are the
// owner's to change, so the extra engine slots are walked by one chained
// workflow (.github/workflows/engines-clock.yml): each run works out the next
// slot from the table below, waits for it, dispatches the work and starts the
// next run. A cron restarts the chain if a run is lost; being late never
// shifts a slot, because every run re-reads the table.
//
// Two kinds of slot:
//   build   a full in-session build whose engine step manages open trades and
//           may open new ones (daily.yml engine_slot: no Top Picks, no swing
//           desks, no Brief, no fresh narratives). Only inside the regular
//           session.
//   mirror  a Webull paper mirror run (webull-mirror.yml): it works pending
//           orders and, outside the regular session, prices every open engine
//           share trade off Webull's extended-hours or overnight book and
//           sells the ones that hit a price exit (lib/webull-session.mjs).
//           Only in the pre-market, after-hours and overnight sessions.
// Pure code, no fetch; the session rules come from lib/extended-hours.mjs, so
// half days, holidays and weekends need no special case here.

import { tradingSessionAt, etWallMs } from "./extended-hours.mjs";
import { etClock } from "./us-equity-calendar.mjs";

const H = (h, m = 0) => h * 60 + m;

// ET minute -> what runs. Entries are kept in time order.
export const ENGINE_SLOTS = Object.freeze([
  // In-session engine builds between the existing 10:00, 11:00, 13:30, 15:30
  // and 16:10 ET bakes, so the engines act about every hour the market is open.
  { minute: H(12), what: "build", label: "midday engine build" },
  { minute: H(14, 30), what: "build", label: "afternoon engine build" },
  // After-hours (16:00-20:00 ET): share exits and the after-close entries the
  // 16:10 bake opened.
  { minute: H(16, 30), what: "mirror", label: "after-hours pass" },
  { minute: H(17, 30), what: "mirror", label: "after-hours pass" },
  { minute: H(18, 30), what: "mirror", label: "after-hours pass" },
  { minute: H(19, 30), what: "mirror", label: "after-hours pass" },
  // Overnight (20:00-04:00 ET): exits only. Thin books, so fewer passes.
  { minute: H(20, 30), what: "mirror", label: "overnight pass" },
  { minute: H(22, 30), what: "mirror", label: "overnight pass" },
  { minute: H(0, 30), what: "mirror", label: "overnight pass" },
  { minute: H(2, 30), what: "mirror", label: "overnight pass" },
  // Pre-market (04:00-09:30 ET), the last one before the bell.
  { minute: H(4, 30), what: "mirror", label: "pre-market pass" },
  { minute: H(6, 30), what: "mirror", label: "pre-market pass" },
  { minute: H(8), what: "mirror", label: "pre-market pass" },
  { minute: H(9, 15), what: "mirror", label: "pre-market pass" },
]);

// A run waits at most this long. A longer gap (the stretch from the last
// pre-market pass to the midday build, which the 10:00 ET bake's own
// dispatch covers) is left to the next cron or build dispatch, so no runner
// sleeps for hours.
export const MAX_WAIT_MIN = 150;

const addDays = (date, n) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Is this slot's kind allowed in that session? build = the regular session
// only; mirror = the three extended sessions only (a regular-session mirror
// run is the build's own job, dispatched after it publishes).
export function slotFitsSession(what, sessionId) {
  return what === "build" ? sessionId === "core" : ["pre", "post", "night"].includes(sessionId);
}

// The next slot due after `nowMs`, or null when none falls inside the wait
// window. { at (epoch ms), atIso, date, minute, what, label, waitMs }.
export function nextEngineSlot(nowMs = Date.now(), { maxWaitMin = MAX_WAIT_MIN, slots = ENGINE_SLOTS } = {}) {
  const limit = nowMs + maxWaitMin * 60000;
  // Candidates in wall-clock order: the table is ordered by time of day, and
  // the overnight slots (00:30, 02:30) belong to the morning of their date,
  // so a run late in the evening must not read the table in table order.
  const rows = [];
  let date = etClock(nowMs).date;
  for (let day = 0; day < 4; day++) {
    for (const s of slots) {
      const at = etWallMs(date, s.minute);
      if (at != null && at > nowMs) rows.push({ ...s, at, date });
    }
    date = addDays(date, 1);
  }
  rows.sort((a, b) => a.at - b.at);
  for (const r of rows) {
    if (r.at > limit) return null;
    if (!slotFitsSession(r.what, tradingSessionAt(r.at).id)) continue;
    return { at: r.at, atIso: new Date(r.at).toISOString(), date: r.date, minute: r.minute, what: r.what, label: r.label, waitMs: r.at - nowMs };
  }
  return null;
}

// "16:30 ET" for a log line.
export function slotTimeEt(minute) {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")} ET`;
}
