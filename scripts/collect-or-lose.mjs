#!/usr/bin/env node
// Same-evening "collect or lose" check (GitHub side). See lib/collect-or-lose.mjs.
//
// Started by the 19:00 ET Daily dispatch (daily.yml dispatches
// collect-or-lose.yml), with a GitHub cron backup. Reads today's runs of the
// close bake, the after-close flow scan, the evening OI scan and the Webull
// data save; re-runs each one that did not save, once (the three that share
// the data queue one after another, waiting for each); then opens or updates
// one GitHub issue labeled data-lost when something is still missing (the
// email), pings DISCORD_ALERT_WEBHOOK_URL when that secret is set, and closes
// the issue after a clean day. The job turns red when it opens or refreshes
// that issue (so GitHub emails the failure too) and on its own crash; a
// failed GitHub read along the way is only a warning.
//
// Env: GH_TOKEN, GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SERVER_URL,
// GITHUB_RUN_ID (set by Actions); COLLECT_OR_LOSE = on (default) | alert
// (issue only, no re-runs) | off; COLLECT_REF = branch to dispatch (default
// main); DISCORD_ALERT_WEBHOOK_URL (optional); COLLECT_DRY_RUN=1 prints the
// plan and changes nothing (COLLECT_NOW=<ISO time> replays another moment).
// No AI, no market data, no private store.

import { COLLECT_JOBS, COLLECT_LABEL, planCollect, runSaved, runsInWindow, jobLine, issueText, discordText } from "../lib/collect-or-lose.mjs";
import { etClock, sessionForDate } from "../lib/us-equity-calendar.mjs";

const env = process.env;
const api = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
const repo = env.GITHUB_REPOSITORY || "";
const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
const dryRun = env.COLLECT_DRY_RUN === "1";
const clockNow = () => (dryRun && env.COLLECT_NOW && Number.isFinite(Date.parse(env.COLLECT_NOW)) ? Date.parse(env.COLLECT_NOW) : Date.now());
const modeRaw = String(env.COLLECT_OR_LOSE ?? "on").trim().toLowerCase();
const mode = /^(?:0|false|off)$/.test(modeRaw) ? "off" : modeRaw === "alert" ? "alert" : "on";
const ref = env.COLLECT_REF || "main";
const runUrl = env.GITHUB_SERVER_URL && repo && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const slim = (r) => ({ id: r.id, created_at: r.created_at, status: r.status, conclusion: r.conclusion, display_title: r.display_title, html_url: r.html_url, event: r.event, jobs_url: r.jobs_url, saved: null });

// Today's runs of every watched workflow, with `saved` filled in for the
// finished runs inside each job's window.
async function readRuns(nowMs) {
  const date = etClock(nowMs).date;
  const session = sessionForDate(date);
  const out = {};
  for (const def of COLLECT_JOBS) {
    let runs = [];
    try {
      const listed = await gh(`/repos/${repo}/actions/workflows/${def.workflow}/runs?per_page=100`);
      runs = (listed?.workflow_runs || []).map(slim);
    } catch (err) {
      console.log(`::warning::Collect-or-lose: could not list ${def.workflow} runs (${err.message}).`);
    }
    if (session?.open) {
      for (const r of runsInWindow(def, runs, date, session)) {
        if (r.status !== "completed") continue;
        if (def.publish.conclusion) { r.saved = runSaved(def, r, null); continue; }
        try {
          const jobs = await gh(`${new URL(r.jobs_url).pathname}?filter=latest&per_page=100`);
          r.saved = runSaved(def, r, jobs?.jobs);
        } catch (err) {
          console.log(`::warning::Collect-or-lose: could not read jobs of ${def.workflow} run ${r.id} (${err.message}); counting it as not saved.`);
          r.saved = false;
        }
      }
    }
    out[def.workflow] = runs;
  }
  return out;
}

// Dispatch one re-run and return its run once GitHub lists it (3 minutes at
// most), or null.
async function dispatch(def, date) {
  const before = new Set();
  try { for (const r of (await gh(`/repos/${repo}/actions/workflows/${def.workflow}/runs?event=workflow_dispatch&per_page=20`))?.workflow_runs || []) before.add(r.id); } catch { /* list after only */ }
  const sentAt = Date.now();
  const body = { ref, inputs: def.inputs(date) };
  await gh(`/repos/${repo}/actions/workflows/${def.workflow}/dispatches`, { method: "POST", body: JSON.stringify(body) });
  console.log(`Collect-or-lose: re-run of the ${def.label} dispatched (${def.workflow}).`);
  for (let i = 0; i < 18; i++) {
    await sleep(10000);
    try {
      const runs = (await gh(`/repos/${repo}/actions/workflows/${def.workflow}/runs?event=workflow_dispatch&per_page=20`))?.workflow_runs || [];
      const mine = runs.filter((r) => !before.has(r.id) && Date.parse(r.created_at) >= sentAt - 15000).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      if (mine) return slim(mine);
    } catch { /* try again */ }
  }
  console.log(`::warning::Collect-or-lose: the ${def.label} re-run did not show up within 3 minutes.`);
  return null;
}

async function waitFor(run, minutes) {
  const until = Date.now() + minutes * 60000;
  let cur = run;
  while (Date.now() < until) {
    try { cur = slim(await gh(`/repos/${repo}/actions/runs/${run.id}`)); } catch { /* keep polling */ }
    if (cur.status === "completed") return cur;
    await sleep(30000);
  }
  return cur;
}

// Re-run one job and wait for it. A run cancelled while it waited in the
// shared queue (another dispatch took its place) gets one more try.
async function recoverOne(def, date) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (def.recoverBy != null && etClock(Date.now()).minute > def.recoverBy) {
      console.log(`Collect-or-lose: past ${Math.floor(def.recoverBy / 60)}:${String(def.recoverBy % 60).padStart(2, "0")} ET; no ${def.label} re-run.`);
      return null;
    }
    const run = await dispatch(def, date);
    if (!run) return null;
    const done = await waitFor(run, def.waitMinutes + 30);
    console.log(`Collect-or-lose: ${def.label} re-run ${done.status === "completed" ? `finished (${done.conclusion})` : "still running"} (${done.html_url}).`);
    if (!(done.status === "completed" && done.conclusion === "cancelled")) return done;
  }
  return null;
}

async function main() {
  if (mode === "off") { console.log("Collect-or-lose: off (COLLECT_OR_LOSE=off)."); return; }
  if (!repo || !token) { console.log("::warning::Collect-or-lose: no GitHub token or repository; skipped."); return; }
  const startMs = clockNow();
  const first = planCollect(await readRuns(startMs), startMs, { recover: mode === "on" });
  if (!first.tradingDay) { console.log(`Collect-or-lose: ${first.date} is not a trading day; nothing to check.`); return; }
  if (first.early) { console.log("Collect-or-lose: before 18:30 ET; the check runs in the evening."); return; }
  for (const j of first.jobs) console.log(`Collect-or-lose: ${jobLine(j)}`);

  const recovered = [];
  if (first.recover.length && !dryRun) {
    const defs = COLLECT_JOBS.filter((d) => first.recover.includes(d.id));
    // The Webull data save has its own queue: start it now, alongside.
    const webull = defs.filter((d) => d.queue !== "data").map((d) => recoverOne(d, first.date).catch((err) => { console.log(`::warning::Collect-or-lose: ${d.label} re-run failed to start (${err.message}).`); return null; }));
    for (const d of defs.filter((x) => x.queue === "data")) {
      try { await recoverOne(d, first.date); } catch (err) { console.log(`::warning::Collect-or-lose: ${d.label} re-run failed to start (${err.message}).`); }
    }
    await Promise.all(webull);
  } else if (first.recover.length) {
    for (const id of first.recover) {
      const d = COLLECT_JOBS.find((x) => x.id === id);
      console.log(`Collect-or-lose (dry run): would re-run the ${d.label} with ${JSON.stringify({ ref, inputs: d.inputs(first.date) })}.`);
    }
  }
  // Runs still going when the check started (a slow Webull save): wait.
  if (!dryRun) {
    for (const j of first.jobs.filter((x) => x.state === "running")) {
      const def = COLLECT_JOBS.find((d) => d.id === j.id);
      const live = j.runs.filter((r) => r.status !== "completed").pop();
      if (live?.id) await waitFor({ id: live.id, html_url: live.url }, def.waitMinutes);
    }
  }

  const final = dryRun ? first : planCollect(await readRuns(Date.now()), Date.now(), { recover: false });
  if (!dryRun) for (const j of final.jobs) console.log(`Collect-or-lose (after re-runs): ${jobLine(j)}`);
  for (const j of final.jobs) if (j.recovered) recovered.push(j.label);

  const open = await gh(`/repos/${repo}/issues?state=open&labels=${COLLECT_LABEL}&per_page=5`).catch(() => []);
  const existing = Array.isArray(open) ? open.find((i) => !i.pull_request) : null;
  const webhook = env.DISCORD_ALERT_WEBHOOK_URL || "";
  const ping = async (text) => {
    if (!webhook || dryRun) return;
    try { await fetch(webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text }), signal: AbortSignal.timeout(10000) }); }
    catch { console.log("::warning::Collect-or-lose: Discord ping failed."); }
  };
  if (final.alert === "open" && !dryRun) {
    const { title, body } = issueText(final, { runUrl, recovered });
    if (existing) {
      const newDay = existing.title !== title;
      await gh(`/repos/${repo}/issues/${existing.number}`, { method: "PATCH", body: JSON.stringify({ title, body }) });
      // A new day's loss gets a comment, so the watchers hear about it.
      if (newDay) {
        await gh(`/repos/${repo}/issues/${existing.number}/comments`, { method: "POST", body: JSON.stringify({ body: `${title}. See the updated description.${runUrl ? ` (${runUrl})` : ""}` }) });
        await ping(discordText(final, "open", existing.html_url));
      }
      console.log(`Collect-or-lose: refreshed issue #${existing.number}.`);
    } else {
      await gh(`/repos/${repo}/labels`, { method: "POST", body: JSON.stringify({ name: COLLECT_LABEL, color: "B60205", description: "Automated alert: a day's data could not be collected (collect-or-lose)" }) }).catch(() => null);
      const made = await gh(`/repos/${repo}/issues`, { method: "POST", body: JSON.stringify({ title, body, labels: [COLLECT_LABEL] }) });
      console.log(`Collect-or-lose: opened issue #${made?.number ?? "?"}.`);
      await ping(discordText(final, "open", made?.html_url));
    }
    // A lost day turns the run red as well, so GitHub's failure email goes out.
    console.log(`::error::Collect-or-lose: ${final.date} has data that could not be collected; see the data-lost issue.`);
    process.exitCode = 1;
  } else if (final.alert === "open") {
    const { title, body } = issueText(final, { runUrl, recovered });
    console.log(`Collect-or-lose (dry run): would ${existing ? "update" : "open"} issue "${title}"\n${body}`);
  } else if (final.alert === "close" && existing) {
    const comment = `Recovered: every evening job on ${final.date} saved its data${recovered.length ? ` (re-runs: ${recovered.join(", ")})` : ""}.${runUrl ? ` (${runUrl})` : ""}`;
    if (dryRun) { console.log(`Collect-or-lose (dry run): would close issue #${existing.number}: ${comment}`); return; }
    await gh(`/repos/${repo}/issues/${existing.number}/comments`, { method: "POST", body: JSON.stringify({ body: comment }) });
    await gh(`/repos/${repo}/issues/${existing.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
    console.log(`Collect-or-lose: closed issue #${existing.number}.`);
    await ping(discordText(final, "close", existing.html_url));
  } else {
    console.log(`Collect-or-lose: no alert change (${final.alert}${existing ? `, issue #${existing.number} open` : ""}).`);
  }
}

main().catch((err) => {
  // A check that could not run is not a clean day: fail so it is seen.
  console.log(`::error::Collect-or-lose: ${String(err?.message || err).split("\n")[0]}`);
  process.exitCode = 1;
});
