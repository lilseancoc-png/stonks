// Strategy engines: an open run-in trade follows its report date (2026-12-30).
//
// The Earnings engine's run-in buys 4 to 9 sessions before a report and is
// "always closed before the report". Its sale day (`exitBy`) was worked out
// once, when the trade opened, so a company that moved its report earlier
// after we bought would have had the trade held through it. Found by the
// December 28 audit before any run-in trade had opened.
//
// Now every run reads the stock's next report again before the exits are
// checked, and the sale day is the earlier of the one set at entry and the
// one the newest date gives:
//   - the report moves earlier, or from after the close to before the open:
//     the sale day moves up with it (another source naming an earlier day
//     counts too, lib/report-dates.mjs);
//   - it moves back later: the sale day goes back, never past the first one;
//   - the report is already out: the trade is sold at this run.
// It changes no entry, size, stop or target and opens nothing. Not a rules
// step: the engine's rule is unchanged, this keeps it. The history test knows
// every report date in advance and never passes it. Shadow trades and paper
// variants follow the same way. Owner Settings ENGINES_RUNIN_REREAD (on).
//
// Pure. No network, no AI.

import { sessionBefore } from "./contracts.mjs";
import { REPORT_DATE_RULES } from "../report-dates.mjs";

export function runInRereadOn(env = {}) {
  return !/^(0|off|false|no)$/i.test(String(env.ENGINES_RUNIN_REREAD ?? "").trim());
}

const DAY = 86400000;
const daysFrom = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / DAY);
// The report date the trade was bought on.
const boughtFor = (t) => t.facts?.nextDate || /^pre-(\d{4}-\d\d-\d\d)$/.exec(String(t.signalDate || ""))?.[1] || null;
const lastDayBefore = (rep) => (rep.session === "PM" ? rep.date : sessionBefore(rep.date));

// Move one open trade's sale day. `earn` is the stock's view (earnView in
// earn.mjs) at this run; a stock with none keeps the day it has. Returns true
// when the day changed.
export function followReportDate(t, earn, today) {
  if (!t?.exitBy || !earn || !today) return false;
  const first = t.exitMove?.from || t.exitBy, entered = String(t.entryDate || "").slice(0, 10);
  const n = earn.next?.date && earn.next.exitBy ? earn.next : null;
  let by = null, report = null;
  // The report this trade was bought ahead of is out: its reaction day is not
  // over yet, or it is the newest finished one.
  const out = [earn.reacting, earn.last].find((r) => r?.date && entered && r.date >= entered);
  if (out) { by = lastDayBefore(out); report = { date: out.date, session: out.session || "TBD", out: true }; }
  // The next report on file is already the one after it, and the store has no
  // row for ours yet: it went out under a date nobody gave us.
  else if (n && daysFrom(first, n.date) >= REPORT_DATE_RULES.minGapDays) { by = today; report = { date: null, session: null, out: true }; }
  // The same after-the-close report with the time of day missing this run:
  // nothing moved. (Bought ahead of the next morning's report and now named for
  // this day with no time, it did move: that goes by the line below.)
  else if (n && n.session === "TBD" && n.date === first && n.date === boughtFor(t)) by = first;
  else if (n) { by = n.exitBy; report = { date: n.date, session: n.session }; }
  if (!by) return false;
  if (by > first) by = first;
  if (by === t.exitBy) return false;
  t.exitBy = by;
  if (by === first) delete t.exitMove;
  else t.exitMove = { from: first, at: today, report };
  // The trade's own card says the new day (tradeLedger in book.mjs).
  const line = (t.ledger?.inv || []).find((r) => r?.kind === "event");
  if (line) {
    line.at = by;
    line.text = !t.exitMove ? `closed before the report (by ${by})`
      : report.out ? "closed now: the report came out earlier than the date we had"
        : `closed before the report (by ${by}; the report moved up, it was ${first})`;
  }
  return true;
}
