// Top Picks missed-run watchdog: the pure half.
//
// The two Top Picks decision runs (11:00 and 15:30 ET on trading days) are
// dispatched by cron-job.org. If a dispatch never arrives, or the build fails
// before it publishes, the open book is not marked, no exits fire and the
// Webull paper mirror does nothing until the next slot. This module looks at
// the Daily build runs GitHub has for today and says, per slot, whether the
// run published, is still running, failed or never arrived, and whether one
// retry may still be sent.
//
// scripts/top-picks-watchdog.mjs does the GitHub calls (list runs, read jobs,
// dispatch the retry, open or close the alert issue). It runs from
// top-picks-watchdog.yml on GitHub cron (best effort) and as the last step of
// every Daily build (on time, because cron-job.org dispatches those).
//
// "No run found" is not proof that no run came. On 2026-12-30 three checks were
// answered with a run list that lacked the published 11:00 run (and, twice, the
// build that was asking), and each one sent the same retry again. So before a
// slot counts as missed the script merges two lists (mergeRuns), looks again,
// compares the list with the builds' own commits (unlistedCommits), and never
// sends a retry twice (retriesSent). A list shown to be incomplete makes the
// slot "unlisted": no retry, no new alert, and the next check looks again.
//
// Pure: no network, no clock reads. Callers pass `nowMs`.

import { etClock, sessionForDate } from "./us-equity-calendar.mjs";

export const TOP_PICKS_WATCHDOG_VERSION = 2;

// minute = ET minute of day. retryUntil is the last ET minute a retry may be
// sent: the 11:00 retry must finish before the 15:30 run starts (a newer
// pending run in the shared concurrency group would cancel it), and a 15:30
// retry must finish before the close (option orders stop at 16:00).
export const TOP_PICKS_SLOTS = Object.freeze([
  Object.freeze({ key: "11:00", minute: 660 }),
  Object.freeze({ key: "15:30", minute: 930 }),
]);
// daily.yml's router takes a dispatch received up to this many minutes after
// its slot as that slot (2026-12-22; before, only the slot's own minute).
// Keep it equal to the 5 in the router step.
export const ROUTER_LATE_MAX_MIN = 5;
// cron-job.org's dispatch lands within seconds of the slot. Past the router's
// late allowance without any run means it never came (one minute more, so a
// dispatch at the last allowed minute is never taken for a miss).
export const MISSED_AFTER_MIN = ROUTER_LATE_MAX_MIN + 1;
// A healthy Top Picks build takes 5 to 20 minutes. Still going after this is
// worth a note in the alert, but not a second build (it would only queue).
export const SLOW_AFTER_MIN = 45;
const RETRY_TITLE = "Top Picks retry";
// The first words of the commit a Daily build makes on main, and the longest a
// build can take to make it: the build job stops after 50 minutes, and a build
// can first wait in the queue (the slowest one so far took 58 minutes).
export const REFRESH_COMMIT = "chore: daily refresh";
export const BUILD_MAX_MS = 120 * 60000;
const CLOCK_SLACK_MS = 60000;

export function retryTitle(slotKey, date) {
  return `${RETRY_TITLE} ${slotKey} ET ${date}`;
}

export function isRetryTitle(title, slotKey, date) {
  return typeof title === "string" && title.startsWith(retryTitle(slotKey, date));
}

// Several reads of the run list as one, newest first. A run in more than one
// read keeps its furthest copy: completed before still going, then the newest
// update.
export function mergeRuns(...lists) {
  const byId = new Map();
  const further = (a, b) => {
    if ((a.status === "completed") !== (b.status === "completed")) return a.status === "completed" ? a : b;
    return (Date.parse(b.updated_at || "") || 0) > (Date.parse(a.updated_at || "") || 0) ? b : a;
  };
  for (const r of lists.flatMap((l) => (Array.isArray(l) ? l : []))) {
    if (!r || r.id == null) continue;
    byId.set(r.id, byId.has(r.id) ? further(byId.get(r.id), r) : r);
  }
  return [...byId.values()].sort((a, b) => (Date.parse(b.created_at || "") || 0) - (Date.parse(a.created_at || "") || 0));
}

// The Daily builds' commits of this ET date that no listed run can have made:
// each one is a build the run list leaves out. All 657 refresh commits from
// July 13 to December 30, 2026 fall inside a listed run, so one that does not
// means the list is incomplete. A run's last update is no end by itself:
// deleting its log months later moves it, hence BUILD_MAX_MS.
//   commits: [{ at: ISO time, message }]
export function unlistedCommits(runs, commits, date) {
  const spans = (Array.isArray(runs) ? runs : []).filter(Boolean).map((r) => {
    const from = Date.parse(r.created_at || "");
    // A re-run keeps its first creation time and starts later.
    const longest = Math.max(from, Date.parse(r.started_at || "") || 0) + BUILD_MAX_MS;
    const done = r.status === "completed" ? Date.parse(r.updated_at || "") || Infinity : Infinity;
    return { from: from - CLOCK_SLACK_MS, to: Math.min(longest, done) + CLOCK_SLACK_MS };
  });
  return (Array.isArray(commits) ? commits : []).filter((c) => {
    if (!c || typeof c.message !== "string" || !c.message.startsWith(REFRESH_COMMIT)) return false;
    const at = Date.parse(c.at || "");
    if (!Number.isFinite(at) || etClock(at).date !== date) return false;
    return !spans.some((x) => at >= x.from && at <= x.to);
  });
}

// The slots whose retry was already sent today, from the alert issues (open or
// closed): issueText names every retry it sent, and closing an issue keeps its
// text. This holds when the run list has lost the retry.
export function retriesSent(issues, date) {
  const text = (Array.isArray(issues) ? issues : []).filter((i) => i && !i.pull_request).map((i) => `${i.title || ""}\n${i.body || ""}`).join("\n");
  return TOP_PICKS_SLOTS.map((s) => s.key).filter((key) => text.includes(retryTitle(key, date)));
}

// The last ET minute a retry for this slot may be sent on this session.
export function retryDeadline(slot, session) {
  if (!slot || !session) return null;
  const beforeClose = session.closeMinute - 15;
  if (slot.minute === 660) return Math.min(900, beforeClose);
  return beforeClose;
}

// Slots that exist on this ET date. A slot at or after an early close (13:00)
// does not run.
export function slotsForDate(date) {
  const s = sessionForDate(date);
  if (!s || !s.open) return [];
  return TOP_PICKS_SLOTS.filter((slot) => slot.minute < s.closeMinute);
}

function etDateMinute(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return null;
  return etClock(ms);
}

// runs: GitHub workflow runs for daily.yml, each
//   { id, created_at, status, conclusion, display_title, html_url, event, published }
// where `published` is true / false once the caller has read the jobs of a
// completed run (null while unknown).
export function runsForSlot(runs, slot, date) {
  const primary = [];
  const retries = [];
  for (const r of Array.isArray(runs) ? runs : []) {
    if (!r || r.event !== "workflow_dispatch") continue;
    const c = etDateMinute(r.created_at);
    if (!c || c.date !== date) continue;
    if (isRetryTitle(r.display_title, slot.key, date)) retries.push(r);
    // Same rule as daily.yml's router: a dispatch received in the slot's own
    // minute, or up to ROUTER_LATE_MAX_MIN later, refreshes Top Picks.
    else if (c.minute >= slot.minute && c.minute <= slot.minute + ROUTER_LATE_MAX_MIN) primary.push(r);
  }
  return { primary, retries };
}

// One slot's state:
//   upcoming  the slot has not started
//   waiting   started under MISSED_AFTER_MIN ago, no run yet
//   running   a run (or the retry) is still going
//   slow      still going after SLOW_AFTER_MIN
//   ok        a run published (late=true when only the retry did)
//   failed    every run finished without publishing
//   missed    no run arrived
// planWatchdog adds one more:
//   unlisted  no run found, but the list is known to leave out a build (a retry
//             already sent for the slot counts as one)
export function classifySlot(runs, slot, date, nowMs) {
  const now = etClock(nowMs);
  const { primary, retries } = runsForSlot(runs, slot, date);
  const all = primary.concat(retries);
  const base = { slot: slot.key, date, primary: primary.map(brief), retries: retries.map(brief) };
  const sameDay = now.date === date;
  if (sameDay && now.minute < slot.minute) return { ...base, state: "upcoming" };
  if (all.some((r) => r.published === true)) {
    const late = !primary.some((r) => r.published === true);
    return { ...base, state: "ok", late };
  }
  const active = all.filter((r) => r.status !== "completed");
  if (active.length) {
    const startedMin = Math.min(...active.map((r) => etDateMinute(r.created_at)?.minute ?? slot.minute));
    const slow = sameDay && now.minute - startedMin >= SLOW_AFTER_MIN;
    return { ...base, state: slow ? "slow" : "running" };
  }
  if (all.length) return { ...base, state: "failed" };
  if (sameDay && now.minute < slot.minute + MISSED_AFTER_MIN) return { ...base, state: "waiting" };
  return { ...base, state: "missed" };
}

// A run published when its build job flushed data to the private store (or,
// in the legacy mode, committed it). A later step failing, such as the static
// commit or the Webull health job, does not undo a publication.
export const PUBLISH_STEPS = Object.freeze(["Flush verified data to private store", "Commit refreshed site (legacy public data)"]);
export function runPublished(jobs) {
  return Array.isArray(jobs) && jobs.some((job) => job && job.name === "build" && Array.isArray(job.steps) &&
    job.steps.some((step) => step && step.conclusion === "success" && PUBLISH_STEPS.includes(step.name)));
}

function brief(r) {
  return { id: r.id, status: r.status, conclusion: r.conclusion ?? null, published: r.published ?? null, url: r.html_url || null, title: r.display_title || null };
}

// Today's plan: every slot's state, the one retry to send (if any) and what
// the alert issue should say.
//   opts.mode: "on" (retry + alert, default), "alert" (alert only), "off"
//   opts.sent: slot keys whose retry was already sent today (retriesSent)
//   opts.incomplete: true when the run list is known to leave builds out
export function planWatchdog(runs, nowMs, opts = {}) {
  const mode = opts.mode === "off" || opts.mode === "alert" ? opts.mode : "on";
  const now = etClock(nowMs);
  const session = sessionForDate(now.date);
  const date = now.date;
  const sent = new Set(Array.isArray(opts.sent) ? opts.sent : []);
  const slots = slotsForDate(date).map((slot) => {
    const st = classifySlot(runs, slot, date, nowMs);
    const deadline = retryDeadline(slot, session);
    const retrySent = sent.has(slot.key) || st.retries.length > 0;
    // A slot with a retry sent has at least that run. A list with neither is
    // incomplete, whatever else it holds.
    const state = st.state === "missed" && (retrySent || opts.incomplete === true) ? "unlisted" : st.state;
    const canRetry = mode === "on" && (state === "missed" || state === "failed") &&
      !retrySent && deadline != null && now.minute <= deadline;
    return { ...st, state, retrySent, retryDeadline: deadline, canRetry };
  });
  // At most one retry per watchdog pass: the newest slot that needs one. An
  // 11:00 miss is moot once the 15:30 slot has started.
  const later = (i) => slots.slice(i + 1).some((s) => s.state !== "upcoming");
  const retry = mode === "on" ? slots.filter((s, i) => s.canRetry && !later(i)).pop() || null : null;
  // A bad slot stops mattering once a later slot has published: that run
  // marked the book and fired the exits the missed one would have.
  const problems = slots.filter((s, i) => (s.state === "missed" || s.state === "failed" || s.state === "slow") &&
    !slots.slice(i + 1).some((x) => x.state === "ok"));
  const due = slots.filter((s) => s.state !== "upcoming" && s.state !== "waiting");
  const latestDue = due[due.length - 1] || null;
  // The alert stays open until the latest slot that is due has published.
  const healthy = !!latestDue && latestDue.state === "ok";
  return {
    v: TOP_PICKS_WATCHDOG_VERSION,
    date, minute: now.minute, mode, tradingDay: !!session?.open,
    slots,
    retry: retry ? { slot: retry.slot, title: retryTitle(retry.slot, date) } : null,
    alert: mode === "off" ? "none" : problems.length ? "open" : healthy ? "close" : "none",
    problems: problems.map((s) => s.slot),
  };
}

const STATE_TEXT = {
  upcoming: "not started yet",
  waiting: "starting",
  running: "running",
  slow: "still running after 45 minutes",
  ok: "published",
  failed: "failed before publishing",
  missed: "no run found (no dispatch arrived)",
  unlisted: "no run found, but GitHub's answers do not prove a miss; nothing repeated",
};

export function slotLine(s) {
  let text = STATE_TEXT[s.state] || s.state;
  if (s.state === "ok" && s.late) text = "published by the retry";
  if ((s.state === "failed" || s.state === "missed") && s.retries.length) {
    const r = s.retries[s.retries.length - 1];
    text += r.status !== "completed" ? "; retry running" : r.published ? "; retry published" : "; retry also failed";
  }
  return `${s.slot} ET: ${text}`;
}

// Issue title and body. Public repo: slot times and run links only, never
// picks, prices or the record.
export function issueText(plan, opts = {}) {
  const bad = plan.slots.filter((s) => plan.problems.includes(s.slot));
  const first = bad[0];
  const title = first
    ? `Top Picks run ${first.state === "slow" ? "running long" : first.state === "missed" ? "missed" : "failed"}: ${plan.date} ${first.slot} ET`
    : `Top Picks runs healthy: ${plan.date}`;
  const lines = [
    `Top Picks watchdog, ${plan.date} (checked ${String(Math.floor(plan.minute / 60)).padStart(2, "0")}:${String(plan.minute % 60).padStart(2, "0")} ET).`,
    "",
    ...plan.slots.map((s) => `- ${slotLine(s)}`),
    "",
  ];
  // Every retry sent today stays named in the text: later checks read it here
  // (retriesSent) and never send the same one twice.
  const earlier = plan.slots.filter((s) => s.retrySent).map((s) => retryTitle(s.slot, plan.date)).filter((t) => t !== opts.retrySent);
  if (opts.retrySent) lines.push(`Sent one retry: a forced Daily build with Top Picks refresh ("${opts.retrySent}").`);
  else if (bad.some((s) => s.retrySent)) lines.push("One retry was already sent for this slot; no more are sent.");
  else if (bad.some((s) => s.state !== "slow" && !s.canRetry)) lines.push("Too late in the session for a retry (it must finish before the next slot or the close). The next scheduled run picks the book up.");
  if (earlier.length) lines.push(`Already sent today: ${earlier.map((t) => `"${t}"`).join(", ")}.`);
  if (plan.mode === "alert") lines.push("Retries are off (repo variable TOP_PICKS_WATCHDOG=alert).");
  const links = bad.flatMap((s) => s.primary.concat(s.retries)).filter((r) => r.url).map((r) => `- ${r.url}`);
  if (links.length) lines.push("", "Runs:", ...links);
  lines.push("", "Re-run by hand: Actions > Daily build > Run workflow with force and refresh_top_picks on. This issue closes itself when the next due slot publishes.");
  if (opts.runUrl) lines.push("", `_Checked by ${opts.runUrl}_`);
  return { title, body: lines.join("\n") };
}
