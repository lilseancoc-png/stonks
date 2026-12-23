// Same-evening "collect or lose" check (2026-12-22, data collection review
// item 2). Pure planner; scripts/collect-or-lose.mjs reads GitHub and acts.
//
// Some of each trading day's data can only be read that evening: the close
// bake's option chains and narratives, the last flow scan's prints, the
// evening open-interest read and the Webull data save (Webull deletes expired
// contracts a few days on). When one of those runs failed or never came, the
// day's copy was lost for good (Nov 23 close, Dec 18 Webull snapshots, the
// flow / OI scans of Dec 1, 11, 16 and 18). The 19:00 ET Daily dispatch
// (on time from cron-job.org) now starts this check: each job that did not
// publish today gets one re-run, and whatever is still missing afterwards
// opens a GitHub issue (the email) and, when the webhook secret is set, a
// Discord ping. A clean day closes the issue.
//
// No AI call here. The only re-run that spends AI is a missed close bake
// (the same forced build close-bake-fallback.yml sends, about $0.11), and only
// until 20:30 ET, the fallback's own cutoff.

import { etClock, sessionForDate } from "./us-equity-calendar.mjs";

export const COLLECT_LABEL = "data-lost";
export const CLOSE_RECOVERY_PREFIX = "Close bake recovery";
// A run created at or after this ET minute was started by an evening check
// (no scheduled flow, OI or Webull data run lands this late).
export const EVENING_MINUTE = 18 * 60 + 50;
// The close bake re-run must start by 20:30 ET (close-bake-fallback.yml).
export const CLOSE_RECOVERY_BY = 20 * 60 + 30;
// The check acts only in the evening (a backup run GitHub starts after
// midnight ET would otherwise judge a day that has not happened yet).
export const CHECK_FROM_MINUTE = 18 * 60 + 30;

const BUILD_PUBLISH = ["Flush verified data to private store", "Commit refreshed site (legacy public data)"];

// The jobs, in the order their re-runs go: the three that share the
// stonks-data-commit queue go one at a time (a second pending run in one
// concurrency group cancels the first), the Webull data save has its own.
export const COLLECT_JOBS = Object.freeze([
  {
    id: "flow", workflow: "unusual-flow.yml", label: "after-close option flow scan", queue: "data",
    // The first scan at or after the close (16:00 ET; 13:00 on a half day).
    fromMinute: (s) => s.closeMinute - 5,
    publish: { job: "scan", steps: ["Flush verified data to private store", "Commit refreshed unusual flow (legacy public data)"] },
    inputs: () => ({}), waitMinutes: 30,
  },
  {
    id: "oi", workflow: "oi-tracker.yml", label: "evening open-interest scan", queue: "data",
    fromMinute: () => 16 * 60 + 30,
    publish: { job: "scan", steps: ["Flush verified data to private store", "Commit refreshed OI snapshot (legacy public data)"] },
    inputs: () => ({}), waitMinutes: 30,
  },
  {
    id: "close", workflow: "daily.yml", label: "16:10 ET close bake", queue: "data",
    // Up to the 19:00 ET transcript dispatch (which starts this check and has
    // no build job); a titled re-run counts whenever it starts.
    fromMinute: () => 16 * 60 + 5, toMinute: 19 * 60,
    publish: { job: "build", steps: BUILD_PUBLISH },
    // The same forced build close-bake-fallback.yml sends, titled so either
    // checker sees the other's re-run.
    inputs: (date) => ({ force: "true", refresh_top_picks: "false", refresh_swing_desks: "false", refresh_brief: "true", reason: `${CLOSE_RECOVERY_PREFIX} ${date}` }),
    recoverBy: CLOSE_RECOVERY_BY, waitMinutes: 90,
  },
  {
    id: "webull", workflow: "webull-data.yml", label: "Webull data save", queue: "webull",
    fromMinute: (s) => s.closeMinute,
    publish: { conclusion: true },
    inputs: () => ({}), waitMinutes: 110,
  },
]);

const minuteOf = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms) : null; };

// Whether one finished run saved its data. `jobs` is the run's jobs list
// (GitHub's jobs API), needed for the step check.
export function runSaved(def, run, jobs) {
  if (!run || run.status !== "completed") return false;
  if (def.publish.conclusion) return run.conclusion === "success";
  return Array.isArray(jobs) && jobs.some((j) => j && j.name === def.publish.job && Array.isArray(j.steps) &&
    j.steps.some((st) => st && st.conclusion === "success" && def.publish.steps.includes(st.name)));
}

// Today's runs of one job: created today (ET) inside its window. For the
// close bake, a titled recovery run counts whenever it was created.
export function runsInWindow(def, runs, date, session) {
  const from = def.fromMinute(session);
  return (runs || []).filter((r) => {
    const c = minuteOf(r.created_at);
    if (!c || c.date !== date) return false;
    if (def.id === "close" && String(r.display_title || "").startsWith(CLOSE_RECOVERY_PREFIX)) return true;
    return c.minute >= from && (def.toMinute == null || c.minute < def.toMinute);
  }).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

export function isRecoveryRun(def, run) {
  if (def.id === "close") return String(run?.display_title || "").startsWith(CLOSE_RECOVERY_PREFIX);
  const c = minuteOf(run?.created_at);
  return !!c && c.minute >= EVENING_MINUTE;
}

// One job's state today. `runs[i].saved` must already be set (true / false)
// for completed runs in the window.
//   ok        a run saved today's data
//   running   a run is still queued or going
//   failed    runs came but none saved
//   missing   no run came
export function jobState(def, runs, date, session) {
  const inWin = runsInWindow(def, runs, date, session);
  const saved = inWin.find((r) => r.saved === true);
  const running = inWin.find((r) => r.status !== "completed");
  const retried = inWin.some((r) => isRecoveryRun(def, r));
  const state = saved ? "ok" : running ? "running" : inWin.length ? "failed" : "missing";
  return { id: def.id, label: def.label, state, retried, recovered: !!saved && isRecoveryRun(def, saved), runs: inWin.map(brief) };
}

function brief(r) {
  return { id: r.id ?? null, created_at: r.created_at || null, status: r.status || null, conclusion: r.conclusion ?? null, saved: r.saved ?? null, url: r.html_url || null, title: r.display_title || null };
}

// The evening plan: each job's state, which ones to re-run now, and the
// alert. runsByWorkflow: { "daily.yml": [runs], ... }.
export function planCollect(runsByWorkflow, nowMs, { recover = true } = {}) {
  const now = etClock(nowMs);
  const session = sessionForDate(now.date);
  if (!session?.open) return { date: now.date, tradingDay: false, jobs: [], recover: [], lost: [], alert: "none" };
  if (now.minute < CHECK_FROM_MINUTE) return { date: now.date, tradingDay: true, early: true, jobs: [], recover: [], lost: [], alert: "none" };
  const jobs = COLLECT_JOBS.map((def) => {
    const st = jobState(def, runsByWorkflow[def.workflow] || [], now.date, session);
    const due = now.minute >= def.fromMinute(session) + 20;
    const tooLate = def.recoverBy != null && now.minute > def.recoverBy;
    const canRecover = recover && due && (st.state === "failed" || st.state === "missing") && !st.retried && !tooLate;
    return { ...st, due, tooLate, canRecover };
  });
  const lost = jobs.filter((j) => j.due && (j.state === "failed" || j.state === "missing") && !j.canRecover);
  const waiting = jobs.some((j) => j.canRecover || j.state === "running");
  // Decide the alert only once nothing can change any more today.
  const alert = waiting ? "wait" : lost.length ? "open" : jobs.every((j) => j.due && j.state === "ok") ? "close" : "none";
  return { date: now.date, tradingDay: true, closeMinute: session.closeMinute, jobs, recover: jobs.filter((j) => j.canRecover).map((j) => j.id), lost: lost.map((j) => j.id), alert };
}

export function jobLine(j) {
  const word = j.state === "ok" ? (j.recovered ? "saved by the evening re-run" : "saved") :
    j.state === "running" ? "still running" : j.state === "failed" ? "ran but did not save" : "never ran";
  const last = j.runs[j.runs.length - 1];
  return `${j.label}: ${word}${j.state !== "ok" && j.retried ? " (re-run already tried)" : ""}${j.state !== "ok" && j.tooLate ? " (past the 20:30 ET cutoff for a re-run)" : ""}${last?.url ? ` (${last.url})` : ""}`;
}

// Issue title and body. Public repo: job names, states and run links only.
export function issueText(plan, { runUrl = null, recovered = [] } = {}) {
  const lostLabels = plan.jobs.filter((j) => plan.lost.includes(j.id)).map((j) => j.label);
  const title = `Data lost on ${plan.date}: ${lostLabels.join(", ") || "none"}`;
  const lines = [
    `The evening collect-or-lose check found data from ${plan.date} that could not be saved. Each job below gets one re-run the same evening; these did not save even after that, so that day's copy is gone.`,
    "",
    ...plan.jobs.map((j) => `- ${jobLine(j)}`),
    "",
    recovered.length ? `Re-runs that saved their data tonight: ${recovered.join(", ")}.` : null,
    "To try again by hand: Actions, pick the workflow, Run workflow (the close bake needs force=true; it only helps the same evening).",
    runUrl ? `Check run: ${runUrl}` : null,
    "",
    "_Opened by the collect-or-lose check (.github/workflows/collect-or-lose.yml). It closes itself after the next clean trading day._",
  ].filter((x) => x != null);
  return { title, body: lines.join("\n") };
}

export function discordText(plan, kind, issueUrl) {
  if (kind === "open") {
    const lostLabels = plan.jobs.filter((j) => plan.lost.includes(j.id)).map((j) => j.label).join(", ");
    return `Mingstreet: data lost on ${plan.date} (${lostLabels}). ${issueUrl || ""}`.trim();
  }
  return `Mingstreet: ${plan.date} collected everything; the data-lost alert is closed. ${issueUrl || ""}`.trim();
}
