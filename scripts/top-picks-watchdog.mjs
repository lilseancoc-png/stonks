#!/usr/bin/env node
// Top Picks missed-run watchdog (GitHub side). See lib/top-picks-watchdog.mjs.
//
// Reads today's Daily build runs, decides per Top Picks slot (11:00 / 15:30
// ET) whether it published, and then:
//   - sends at most one retry per slot a day: a forced Daily build with the Top
//     Picks refresh on, titled "Top Picks retry <slot> ET <date>";
//   - opens one issue labeled top-picks-run when a slot is missed or failed
//     (creating an issue is what emails the repo's watchers), refreshes its
//     body on later checks, and closes it once the latest due slot publishes.
//
// GitHub's run list can leave out runs that exist (three times on 2026-12-30,
// each time a published 11:00 run was repeated). So the list is read two ways
// at once, a slot with no run is read again after RECHECK_MS, the build that
// asks is looked up by its own id, the list is held against today's refresh
// commits, and a retry named in today's alert issues is never sent again.
//
// Runs from top-picks-watchdog.yml (GitHub cron, best effort) and as the last
// step of every Daily build (cron-job.org dispatches those on time). Never
// fails the caller: every error is a warning and exit 0.
//
// Env: GH_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SERVER_URL,
// GITHUB_RUN_ID (all set by Actions). TOP_PICKS_WATCHDOG = on (default) |
// alert (issues only, no retry) | off. WATCHDOG_CURRENT_RUN_ID +
// WATCHDOG_CURRENT_PUBLISHED (true/false) let a Daily build report its own
// outcome before GitHub marks it complete. WATCHDOG_REF = branch to dispatch
// (default main). WATCHDOG_DRY_RUN=1 prints the plan and changes nothing
// (WATCHDOG_NOW=<ISO time> replays another moment in a dry run).
// WATCHDOG_RECHECK_MS = the pause before the second look (default 20 s).
// No AI, no market data, no private store.

import { planWatchdog, issueText, runPublished, slotLine, mergeRuns, unlistedCommits, retriesSent } from "../lib/top-picks-watchdog.mjs";

const LABEL = "top-picks-run";
const env = process.env;
const api = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
const repo = env.GITHUB_REPOSITORY || "";
const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
const dryRun = env.WATCHDOG_DRY_RUN === "1";
// A dry run may pin the clock (WATCHDOG_NOW=ISO) to replay a past day.
const nowMs = dryRun && env.WATCHDOG_NOW && Number.isFinite(Date.parse(env.WATCHDOG_NOW)) ? Date.parse(env.WATCHDOG_NOW) : Date.now();
const modeRaw = String(env.TOP_PICKS_WATCHDOG ?? "on").trim().toLowerCase();
const mode = /^(?:0|false|off)$/.test(modeRaw) ? "off" : modeRaw === "alert" ? "alert" : "on";
const RECHECK_MS = /^\d{1,5}$/.test(env.WATCHDOG_RECHECK_MS || "") ? Number(env.WATCHDOG_RECHECK_MS) : 20000;
const runUrl = env.GITHUB_SERVER_URL && repo && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : null;

async function gh(path, init = {}) {
  const res = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`${init.method || "GET"} ${path} -> HTTP ${res.status}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

const toRun = (r) => ({
  id: r.id, created_at: r.created_at, started_at: r.run_started_at, updated_at: r.updated_at, status: r.status, conclusion: r.conclusion,
  display_title: r.display_title, html_url: r.html_url, event: r.event, jobs_url: r.jobs_url, published: null,
});
const newest = (runs) => runs.reduce((a, r) => (String(r.created_at) > a ? String(r.created_at) : a), "") || "none";

// The Daily runs, read two ways at once: GitHub answers the filtered list as a
// search and the plain list on its own. One bad read is a warning; two bad
// reads decide nothing, because an empty list must never look like a miss.
async function readRuns() {
  const base = `/repos/${repo}/actions/workflows/daily.yml/runs`;
  const reads = await Promise.allSettled([`${base}?event=workflow_dispatch&per_page=50`, `${base}?per_page=50`].map(async (path) => {
    const list = (await gh(path))?.workflow_runs;
    if (!Array.isArray(list)) throw new Error(`GET ${path} -> no run list in the answer`);
    return list.map(toRun);
  }));
  const good = reads.filter((x) => x.status === "fulfilled").map((x) => x.value);
  for (const x of reads) if (x.status === "rejected") console.log(`::warning::Top Picks watchdog: ${x.reason?.message || x.reason}`);
  if (!good.length) throw new Error("both lists of Daily build runs failed");
  console.log(`Top Picks watchdog: ${good.map((l) => `${l.length} runs, newest ${newest(l)}`).join("; plain list ")}.`);
  return mergeRuns(...good);
}

async function main() {
  if (mode === "off") { console.log("Top Picks watchdog: off (TOP_PICKS_WATCHDOG=off)."); return; }
  if (!repo || !token) { console.log("::warning::Top Picks watchdog: no GitHub token or repository; skipped."); return; }
  const today = planWatchdog([], nowMs, { mode });
  if (!today.tradingDay) { console.log(`Top Picks watchdog: ${today.date} is not a trading day; nothing to check.`); return; }

  const ref = env.WATCHDOG_REF || "main";
  const currentId = Number(env.WATCHDOG_CURRENT_RUN_ID || 0);
  const currentPublished = env.WATCHDOG_CURRENT_PUBLISHED;
  const warn = (what) => (err) => { console.log(`::warning::Top Picks watchdog: ${what}: ${err.message}`); return null; };
  let runs = await readRuns().catch(warn("first look"));
  const noRun = () => planWatchdog(runs, nowMs, { mode }).slots.some((s) => s.state === "missed");
  const ownMissing = () => currentId > 0 && !runs.some((r) => r.id === currentId);
  if (!runs || noRun() || ownMissing()) {
    // Nothing found is not proof of a miss: look again before acting on it.
    await new Promise((done) => setTimeout(done, RECHECK_MS));
    const again = await readRuns().catch(warn("second look"));
    if (!runs && !again) throw new Error("no list of Daily build runs; nothing decided");
    runs = mergeRuns(runs, again);
  }

  // Two proofs that the list leaves builds out: the build that is asking is not
  // in it, or a build's commit on main belongs to no run in it. Without the
  // commits, or below without the alert issues, a miss stays unproven.
  const gaps = [];
  let unproven = false;
  if (ownMissing()) {
    gaps.push("the build that is asking");
    const own = await gh(`/repos/${repo}/actions/runs/${currentId}`).catch(() => null);
    if (own?.id === currentId) runs = mergeRuns(runs, [toRun(own)]);
  }
  if (noRun()) {
    const dayStart = new Date(nowMs - today.minute * 60000 - 60000).toISOString();
    const until = new Date(nowMs).toISOString();
    const commits = await gh(`/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&since=${dayStart}&until=${until}&per_page=100`).catch(warn("could not read today's commits"));
    if (!Array.isArray(commits)) unproven = true;
    const lost = unlistedCommits(runs, (Array.isArray(commits) ? commits : []).map((c) => ({ at: c?.commit?.committer?.date, message: c?.commit?.message })), today.date);
    if (lost.length) gaps.push(`the build${lost.length === 1 ? "" : "s"} that committed at ${lost.map((c) => c.at).join(", ")}`);
  }
  if (gaps.length) console.log(`::warning::Top Picks watchdog: GitHub's list of runs is incomplete; it leaves out ${gaps.join(" and ")}.`);

  // The calling Daily build is still in progress as far as GitHub knows; it
  // reports its own publication.
  for (const r of runs) {
    if (currentId && r.id === currentId && (currentPublished === "true" || currentPublished === "false")) {
      r.status = "completed";
      r.published = currentPublished === "true";
    }
  }

  // Read jobs only for completed runs that could belong to a slot today. When
  // they cannot be read, the run's own result decides.
  const readJobs = async (r) => {
    const jobs = (await gh(`${new URL(r.jobs_url).pathname}?filter=latest&per_page=100`))?.jobs;
    if (!Array.isArray(jobs) || !jobs.length) throw new Error("no jobs in the answer");
    return jobs;
  };
  const first = planWatchdog(runs, nowMs, { mode });
  const inScope = new Set(first.slots.flatMap((s) => s.primary.concat(s.retries)).map((r) => r.id));
  for (const r of runs) {
    if (!inScope.has(r.id) || r.status !== "completed" || r.published != null) continue;
    try {
      r.published = runPublished(await readJobs(r).catch(() => readJobs(r)));
    } catch (err) {
      r.published = r.conclusion === "success";
      console.log(`::warning::Top Picks watchdog: could not read jobs of run ${r.id} (${err.message}); it ended ${r.conclusion}, so it counts as ${r.published ? "" : "not "}published.`);
    }
  }
  let plan = planWatchdog(runs, nowMs, { mode, incomplete: unproven || gaps.length > 0 });
  if (plan.retry || plan.alert === "open") {
    // A retry already sent today is named in an alert issue, open or closed.
    const issues = await gh(`/repos/${repo}/issues?state=all&labels=${LABEL}&sort=updated&direction=desc&per_page=20`).catch(warn("could not read today's alert issues"));
    if (!Array.isArray(issues)) unproven = true;
    plan = planWatchdog(runs, nowMs, { mode, incomplete: unproven || gaps.length > 0, sent: retriesSent(issues, plan.date) });
  }
  for (const s of plan.slots) console.log(`Top Picks watchdog: ${slotLine(s)}`);

  let retrySent = null;
  if (plan.retry) {
    const body = { ref, inputs: { force: "true", refresh_top_picks: "true", refresh_swing_desks: "true", refresh_brief: "false", reason: plan.retry.title } };
    if (dryRun) console.log(`Top Picks watchdog (dry run): would dispatch ${JSON.stringify(body)}`);
    else {
      await gh(`/repos/${repo}/actions/workflows/daily.yml/dispatches`, { method: "POST", body: JSON.stringify(body) });
      console.log(`Top Picks watchdog: dispatched "${plan.retry.title}" on ${ref}.`);
    }
    retrySent = plan.retry.title;
    // The retry is now running for that slot.
    const s = plan.slots.find((x) => x.slot === plan.retry.slot);
    if (s) {
      s.retries.push({ id: null, status: "queued", conclusion: null, published: null, url: null, title: plan.retry.title });
      s.retrySent = true;
    }
  }

  const open = await gh(`/repos/${repo}/issues?state=open&labels=${LABEL}&per_page=5`).catch(() => []);
  const existing = Array.isArray(open) ? open.find((i) => !i.pull_request) : null;
  if (plan.alert === "open") {
    const { title, body } = issueText(plan, { retrySent, runUrl });
    if (dryRun) { console.log(`Top Picks watchdog (dry run): would ${existing ? "update" : "open"} issue "${title}"\n${body}`); return; }
    if (existing) {
      await gh(`/repos/${repo}/issues/${existing.number}`, { method: "PATCH", body: JSON.stringify({ title, body }) });
      console.log(`Top Picks watchdog: refreshed issue #${existing.number}.`);
    } else {
      await gh(`/repos/${repo}/labels`, { method: "POST", body: JSON.stringify({ name: LABEL, color: "D93F0B", description: "Automated Top Picks missed-run alert (top-picks-watchdog)" }) }).catch(() => null);
      const made = await gh(`/repos/${repo}/issues`, { method: "POST", body: JSON.stringify({ title, body, labels: [LABEL] }) });
      console.log(`Top Picks watchdog: opened issue #${made?.number ?? "?"}.`);
    }
  } else if (plan.alert === "close" && existing) {
    const latest = plan.slots.filter((s) => s.state === "ok").pop();
    const comment = `Recovered: the ${latest?.slot || "latest"} ET Top Picks run on ${plan.date} published${latest?.late ? " (through the retry)" : ""}.${runUrl ? ` (${runUrl})` : ""}`;
    if (dryRun) { console.log(`Top Picks watchdog (dry run): would close issue #${existing.number}: ${comment}`); return; }
    await gh(`/repos/${repo}/issues/${existing.number}/comments`, { method: "POST", body: JSON.stringify({ body: comment }) });
    await gh(`/repos/${repo}/issues/${existing.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
    console.log(`Top Picks watchdog: closed issue #${existing.number} (recovered).`);
  } else {
    console.log(`Top Picks watchdog: no alert change (${plan.alert}${existing ? `, issue #${existing.number} open` : ""}).`);
  }
}

main().catch((err) => {
  console.log(`::warning::Top Picks watchdog: ${String(err?.message || err).split("\n")[0]}`);
});
