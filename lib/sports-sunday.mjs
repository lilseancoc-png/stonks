// Weekend game-day keeper for the Owner Sports scans (2026-12-22; Saturday
// too since the same day: on Saturday 2026-12-19 no props scan ran from
// 4:37 AM to 1:47 PM ET, and the NFL plays Saturdays late in the season and
// in the playoffs).
//
// GitHub's cron delivered only 1 to 4 of the 15 planned props scans a day in
// December 2026, and on weekends neither on-time job (the hourly flow scan and
// the Daily build, both dispatched by cron-job.org on weekdays) runs. On
// Sunday 2026-12-13 no props scan ran from 05:43 to 23:05 UTC (12:43 AM to
// 6:05 PM ET), so the NFL's 1 PM and 4 PM games got no game-day read. The
// evening scans from 23:05 UTC are dispatched by cron-job.org every day.
//
// The keeper workflow (.github/workflows/sports-sunday.yml) has many Saturday
// and Sunday morning cron triggers, so at least one lands even when GitHub drops most of
// them. The first one that runs stays up and, once an hour at the props
// scan's own minute (:37), runs the same on-time check the weekday jobs run
// (lib/sports-on-time.mjs), which dispatches only an overdue props scan, NBA
// research capture or data refresh. A GitHub job lasts at most 6 hours, so
// the keeper hands over to a fresh run of itself (leg "continue") before it
// times out. Later triggers wait in the queue (GitHub keeps one, cancelling
// the older); one that gets in after a keeper ended takes over from that
// hour, so a cron run that lands in place of the hand-over loses nothing.
//
// Pure: no network, no clock. scripts/sports-sunday.mjs reads the runs and
// sleeps. No AI, no market data, no sportsbook call here; each dispatched
// scan spends the same PropLine requests a planned cron run would.

const MIN = 60 * 1000;

export const SPORTS_SUNDAY = Object.freeze({
  // Runs the on-time check once an hour at this minute (UTC), the props
  // scan's planned minute (sports-props.yml "37 0-4,14-23 * * *").
  checkMinute: 37,
  // First and last UTC hour of a check. 13:37 UTC (8:37 AM EST) catches a
  // missed 13:20 data refresh; the props scan's own hours start at 14 UTC
  // (9:37 AM EST). The last check, 22:37 UTC, is 5:37 PM EST: cron-job.org's
  // evening dispatches take over from 23:05 UTC.
  firstHour: 13,
  lastHour: 22,
  // Hand over to a fresh run before GitHub's 6-hour job limit (the job's
  // timeout-minutes is 350).
  maxRunMinutes: 330,
  // A check that would start later than this after the planned minute is
  // skipped (the runner was busy); the next hour's check still runs.
  lateMinutes: 20,
});

// The ET weekday of a moment, 0 = Sunday (DST-aware, no clock read).
export function etWeekday(ms) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(new Date(ms));
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(name);
}

// The ET calendar date of a moment, YYYY-MM-DD.
export function etDate(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

// Every planned check of the UTC day that holds `nowMs`.
export function checksOfDay(nowMs, plan = SPORTS_SUNDAY) {
  const d = new Date(nowMs);
  const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const out = [];
  for (let h = plan.firstHour; h <= plan.lastHour; h++) out.push(base + (h * 60 + plan.checkMinute) * MIN);
  return out;
}

// The next check to run: the earliest planned check after `afterMs` (the
// last one done) not yet passed by more than `lateMinutes`. null when the
// day's checks are over.
export function nextCheckMs(nowMs, plan = SPORTS_SUNDAY, afterMs = 0) {
  for (const t of checksOfDay(nowMs, plan)) if (t > afterMs && nowMs <= t + plan.lateMinutes * MIN) return t;
  return null;
}

// The ET weekdays the keeper runs on: Sunday and Saturday.
export const KEEPER_DAYS = Object.freeze([0, 6]);

// Should this keeper run stay up? It stays up on a Saturday or Sunday (ET)
// while checks remain. The workflow's concurrency group already runs one
// keeper at a time, so a run that starts is the only one up: there is no
// "another keeper is up" check (a late cron run that took the hand-over's
// place in the queue would see the keeper that just ended still listed as
// running and stop, leaving the rest of the day with no keeper). A run that
// starts after a keeper ended takes over from the current hour: at worst it
// repeats that hour's check, which dispatches nothing that started in the
// last 40 minutes.
export function keeperStart({ nowMs, leg = "start", force = false, plan = SPORTS_SUNDAY } = {}) {
  if (!force && !KEEPER_DAYS.includes(etWeekday(nowMs))) return { go: false, reason: "not a Saturday or Sunday (ET)" };
  // The checks belong to the UTC day, which starts at 7 or 8 PM ET: a run
  // that lands that late (a cron delayed by hours) would otherwise wait for
  // the next day's checks.
  const next = nextCheckMs(nowMs, plan);
  if (next == null || etDate(next) !== etDate(nowMs)) return { go: false, reason: "the day's checks are over" };
  return { go: true, reason: leg === "continue" ? "handed over by the keeper" : "keeper up" };
}

// Hand over when the next check would start past this run's time budget.
export function shouldHandOver({ startedMs, nextMs, plan = SPORTS_SUNDAY }) {
  return nextMs != null && nextMs - startedMs > plan.maxRunMinutes * MIN;
}
