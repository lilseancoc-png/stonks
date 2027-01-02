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
// Night start (2026-12-28): on Dec 26 and 27, 2026 none of the 30 morning
// triggers landed before 12:37 PM and 12:58 PM ET, so on that Sunday no props
// scan ran between 5:42 AM and 1:37 PM and the 1 PM games had no closing
// price. The late evening props scans, which cron-job.org sends on time, now
// start the next day's keeper too (seedKeeper, called from sports-props.yml):
// it sleeps through the night, handing over once on the way, and runs the
// first check on time. The morning triggers stay as the backup.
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
  // A props scan that starts from this ET hour on (or after midnight, before
  // the first check) starts the coming day's keeper. The whole hour counts,
  // not one scan's minute, so moving the evening timers changes nothing, and
  // the second scan of the hour leaves a spare waiting in the queue.
  seedHourEt: 22,
});

// The ET weekday of a moment, 0 = Sunday (DST-aware, no clock read).
export function etWeekday(ms) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(new Date(ms));
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(name);
}

// The ET hour of a moment, 0 to 23.
export function etHour(ms) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(new Date(ms)));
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

// Should this keeper run stay up? It stays up while the next check falls on a
// Saturday or Sunday (ET): through that day, and from the evening before (the
// UTC day, whose checks these are, starts at 7 or 8 PM ET). A run that lands
// on Sunday evening stops, because its next check would be Monday's. The
// workflow's concurrency group already runs one keeper at a time, so a run
// that starts is the only one up: there is no "another keeper is up" check (a
// late cron run that took the hand-over's place in the queue would see the
// keeper that just ended still listed as running and stop, leaving the rest of
// the day with no keeper). A run that starts after a keeper ended takes over
// from the current hour: at worst it repeats that hour's check, which
// dispatches nothing that started in the last 40 minutes.
export function keeperStart({ nowMs, leg = "start", force = false, plan = SPORTS_SUNDAY } = {}) {
  const next = nextCheckMs(nowMs, plan);
  const today = next != null && etDate(next) === etDate(nowMs);
  // A forced run (manual test, any weekday) never waits for another day.
  const go = next != null && (force ? today : KEEPER_DAYS.includes(etWeekday(next)));
  if (!go) return { go: false, reason: force || KEEPER_DAYS.includes(etWeekday(nowMs)) ? "the day's checks are over" : "not a Saturday or Sunday (ET)" };
  if (leg === "continue") return { go: true, reason: "handed over by the keeper" };
  return { go: true, reason: today ? "keeper up" : "keeper up for tomorrow's checks" };
}

// Should a props scan that starts now also start the coming day's keeper?
// Yes late on Friday and Saturday evening (ET), and in the small hours of
// Saturday and Sunday. Starting it twice is harmless: the concurrency group
// runs one keeper at a time, and the hand-over replaces a waiting spare.
export function seedKeeper({ nowMs, plan = SPORTS_SUNDAY } = {}) {
  const next = nextCheckMs(nowMs, plan);
  if (next == null || !KEEPER_DAYS.includes(etWeekday(next))) return { go: false, reason: "no weekend checks tomorrow" };
  const smallHours = etDate(next) === etDate(nowMs) && next === checksOfDay(nowMs, plan)[0];
  if (!smallHours && etHour(nowMs) < plan.seedHourEt) return { go: false, reason: "not a late evening scan" };
  return { go: true, reason: `for the checks from ${new Date(next).toISOString().slice(0, 16).replace("T", " ")} UTC` };
}

// Hand over when the next check would start past this run's time budget.
export function shouldHandOver({ startedMs, nextMs, plan = SPORTS_SUNDAY }) {
  return nextMs != null && nextMs - startedMs > plan.maxRunMinutes * MIN;
}

// When to hand over: now, if a fresh run started now can still reach the next
// check. Overnight it can't, so this run first sleeps out its own time budget
// (handing over at once would start run after run until morning).
export function handOverAtMs({ nowMs, startedMs, nextMs, plan = SPORTS_SUNDAY }) {
  const budget = plan.maxRunMinutes * MIN;
  return nextMs - nowMs <= budget ? nowMs : Math.max(nowMs, startedMs + budget);
}
