#!/usr/bin/env node
// Checks the evening collect-or-lose planner (lib/collect-or-lose.mjs) and
// the GitHub-side script in a dry run against a fake GitHub API. No network.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { COLLECT_JOBS, planCollect, runSaved, jobLine, issueText, discordText, CLOSE_RECOVERY_PREFIX } from "../lib/collect-or-lose.mjs";

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };

// Tuesday 2026-12-22 is a regular session (EST, UTC-5).
const et = (hm, day = "2026-12-22") => `${day}T${hm}:00-05:00`;
const iso = (hm, day) => new Date(et(hm, day)).toISOString();
let nextId = 1;
const run = (hm, { saved = true, status = "completed", conclusion = "success", title = null, day } = {}) =>
  ({ id: nextId++, created_at: iso(hm, day), status, conclusion: status === "completed" ? conclusion : null, saved: status === "completed" ? saved : null, display_title: title || "run", html_url: `https://github.example/runs/${nextId}` });
const cleanDay = () => ({
  "daily.yml": [run("10:00"), run("16:10"), run("19:00", { saved: false })],
  "unusual-flow.yml": [run("15:00"), run("16:00")],
  "oi-tracker.yml": [run("08:30"), run("17:00")],
  "webull-data.yml": [run("16:20")],
});
const at = (hm, day) => Date.parse(et(hm, day));
const ids = (plan, state) => plan.jobs.filter((j) => j.state === state).map((j) => j.id);

// --- the publish rule -------------------------------------------------------------
{
  const close = COLLECT_JOBS.find((j) => j.id === "close");
  const flow = COLLECT_JOBS.find((j) => j.id === "flow");
  const webull = COLLECT_JOBS.find((j) => j.id === "webull");
  const done = { status: "completed", conclusion: "success" };
  ok(runSaved(close, done, [{ name: "build", steps: [{ name: "Flush verified data to private store", conclusion: "success" }] }]), "close bake saved by its flush step");
  ok(!runSaved(close, done, [{ name: "transcripts", steps: [{ name: "Flush verified data to private store", conclusion: "success" }] }]), "the transcript job's flush is not the close bake");
  ok(!runSaved(close, { status: "completed", conclusion: "failure" }, [{ name: "build", steps: [{ name: "Flush verified data to private store", conclusion: "skipped" }] }]), "a skipped flush did not save");
  ok(runSaved(flow, done, [{ name: "scan", steps: [{ name: "Flush verified data to private store", conclusion: "success" }] }]), "flow scan saved");
  ok(runSaved(webull, done, null) && !runSaved(webull, { status: "completed", conclusion: "failure" }, null), "the Webull save goes by its conclusion");
  ok(!runSaved(webull, { status: "in_progress" }, null), "a running run has not saved");
}

// --- the evening plan ------------------------------------------------------------
{
  let p = planCollect(cleanDay(), at("10:00", "2026-12-26"));
  eq([p.tradingDay, p.alert], [false, "none"], "a Saturday is not checked");
  p = planCollect(cleanDay(), at("19:00", "2026-12-25"));
  eq(p.tradingDay, false, "Christmas is not checked");
  p = planCollect(cleanDay(), at("17:30"));
  eq([p.early, p.alert, p.recover], [true, "none", []], "before 18:30 ET the check does nothing");

  p = planCollect(cleanDay(), at("19:02"));
  eq([ids(p, "ok"), p.recover, p.lost, p.alert], [["flow", "oi", "close", "webull"], [], [], "close"], "a clean day closes the alert");

  // The 16:10 close bake failed; the 19:00 transcript run is still going.
  const failedClose = cleanDay();
  failedClose["daily.yml"] = [run("16:10", { saved: false, conclusion: "failure" }), run("19:00", { status: "in_progress" })];
  p = planCollect(failedClose, at("19:02"));
  eq([p.jobs.find((j) => j.id === "close").state, p.recover, p.alert], ["failed", ["close"], "wait"], "a failed close bake is re-run; the transcript run does not count");

  // A titled recovery (the fallback's or ours) already failed: lost, alert.
  failedClose["daily.yml"].push(run("17:40", { saved: false, conclusion: "failure", title: `${CLOSE_RECOVERY_PREFIX} 2026-12-22` }));
  p = planCollect(failedClose, at("19:02"));
  eq([p.recover, p.lost, p.alert], [[], ["close"], "open"], "one recovery only, then lost");
  ok(jobLine(p.jobs.find((j) => j.id === "close")).includes("re-run already tried"), "the line says the re-run was tried");

  // Too late for a close bake re-run.
  const late = cleanDay();
  late["daily.yml"] = [run("16:10", { saved: false, conclusion: "failure" })];
  p = planCollect(late, at("20:40"));
  eq([p.recover, p.lost, p.jobs.find((j) => j.id === "close").tooLate], [[], ["close"], true], "past 20:30 ET the close bake is lost");
  ok(jobLine(p.jobs.find((j) => j.id === "close")).includes("20:30 ET cutoff"), "and the line says why");

  // No 16:00 flow scan came; the 17:00 OI scan failed: both re-run.
  const scans = cleanDay();
  scans["unusual-flow.yml"] = [run("15:00")];
  scans["oi-tracker.yml"] = [run("08:30"), run("17:00", { saved: false, conclusion: "failure" })];
  p = planCollect(scans, at("19:02"));
  eq([p.jobs.find((j) => j.id === "flow").state, p.jobs.find((j) => j.id === "oi").state, p.recover], ["missing", "failed", ["flow", "oi"]], "missing and failed scans re-run");
  // ... and the evening re-runs saved.
  scans["unusual-flow.yml"].push(run("19:04"));
  scans["oi-tracker.yml"].push(run("19:10"));
  p = planCollect(scans, at("19:30"), { recover: false });
  eq([ids(p, "ok").length, p.alert, p.jobs.filter((j) => j.recovered).map((j) => j.id)], [4, "close", ["flow", "oi"]], "saved by the re-runs");
  ok(jobLine(p.jobs.find((j) => j.id === "flow")).includes("saved by the evening re-run"), "re-run line");

  // A Webull save still running: wait, no alert yet.
  const slow = cleanDay();
  slow["webull-data.yml"] = [run("16:20", { status: "in_progress" })];
  p = planCollect(slow, at("19:02"));
  eq([p.jobs.find((j) => j.id === "webull").state, p.alert], ["running", "wait"], "a running save waits");

  // alert mode: nothing re-run, lost straight away.
  p = planCollect({ ...cleanDay(), "unusual-flow.yml": [run("15:00")] }, at("19:02"), { recover: false });
  eq([p.recover, p.lost, p.alert], [[], ["flow"], "open"], "without re-runs a missing scan is lost");

  // Half day (2026-12-24, close 13:00): the 13:00 flow scan is the after-close one.
  const half = { "daily.yml": [run("16:10", { day: "2026-12-24" })], "unusual-flow.yml": [run("12:00", { day: "2026-12-24" }), run("13:00", { day: "2026-12-24" })],
    "oi-tracker.yml": [run("17:00", { day: "2026-12-24" })], "webull-data.yml": [run("13:30", { day: "2026-12-24" })] };
  p = planCollect(half, at("19:02", "2026-12-24"));
  eq([ids(p, "ok").length, p.alert], [4, "close"], "half day windows follow the early close");
  // A run from yesterday never counts for today.
  p = planCollect({ ...cleanDay(), "unusual-flow.yml": [run("16:00", { day: "2026-12-21" })] }, at("19:02"));
  eq(p.jobs.find((j) => j.id === "flow").state, "missing", "yesterday's scan is not today's");

  // Issue and Discord text: labels, dates and links only.
  p = planCollect({ ...cleanDay(), "webull-data.yml": [run("16:20", { saved: false, conclusion: "failure" }), run("19:05", { saved: false, conclusion: "failure" })] }, at("19:40"), { recover: false });
  const { title, body } = issueText(p, { runUrl: "https://github.example/runs/9" });
  eq(title, "Data lost on 2026-12-22: Webull data save", "issue title");
  ok(body.includes("- Webull data save: ran but did not save (re-run already tried)") && body.includes("https://github.example/runs/9"), "issue body");
  ok(!/\$|[A-Z]{2,5} (call|put)/.test(body), "no prices or contracts in the public issue");
  ok(discordText(p, "open", "https://github.example/issues/1").includes("data lost on 2026-12-22 (Webull data save)"), "Discord text");
}

// --- the GitHub script, dry run, against a fake API -------------------------------
{
  const byWorkflow = cleanDay();
  byWorkflow["daily.yml"] = [run("16:10", { saved: false, conclusion: "failure" })];
  byWorkflow["unusual-flow.yml"] = [run("15:00")];
  const savedOf = new Map(Object.values(byWorkflow).flat().map((r) => [r.id, r.saved]));
  const jobsFor = (id, wf) => ({ jobs: [{ name: wf === "daily.yml" ? "build" : "scan", steps: [{ name: "Flush verified data to private store", conclusion: savedOf.get(id) ? "success" : "skipped" }] }] });
  const writes = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (req.method !== "GET") writes.push(`${req.method} ${u.pathname}`);
    let m;
    if ((m = /\/actions\/workflows\/([^/]+)\/runs$/.exec(u.pathname))) {
      const wf = m[1];
      const runs = (byWorkflow[wf] || []).map((r) => ({ ...r, jobs_url: `http://x/repos/o/r/actions/runs/${r.id}/jobs?wf=${wf}` }));
      res.end(JSON.stringify({ workflow_runs: runs }));
    } else if ((m = /\/actions\/runs\/(\d+)\/jobs$/.exec(u.pathname))) {
      const id = Number(m[1]);
      const wf = Object.entries(byWorkflow).find(([, rs]) => rs.some((r) => r.id === id))?.[0];
      res.end(JSON.stringify(jobsFor(id, wf)));
    } else if (u.pathname.endsWith("/issues")) {
      res.end("[]");
    } else { res.statusCode = 404; res.end("{}"); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const out = await new Promise((resolve) => {
    const p = spawn(process.execPath, [fileURLToPath(new URL("./collect-or-lose.mjs", import.meta.url))], {
      env: { ...process.env, GH_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: `http://127.0.0.1:${port}`, COLLECT_DRY_RUN: "1", COLLECT_NOW: et("19:02"), DISCORD_ALERT_WEBHOOK_URL: "" },
    });
    let text = "";
    p.stdout.on("data", (d) => { text += d; });
    p.stderr.on("data", (d) => { text += d; });
    p.on("close", (code) => resolve({ code, text }));
  });
  server.close();
  eq(out.code, 0, `script exits 0: ${out.text}`);
  ok(out.text.includes("16:10 ET close bake: ran but did not save"), "reads the failed close bake through the jobs API");
  ok(out.text.includes("after-close option flow scan: never ran"), "sees the missing 16:00 scan");
  ok(out.text.includes(`would re-run the 16:10 ET close bake with {"ref":"main","inputs":{"force":"true","refresh_top_picks":"false","refresh_swing_desks":"false","refresh_brief":"true","reason":"${CLOSE_RECOVERY_PREFIX} 2026-12-22"}}`), "dry run names the titled forced close bake");
  ok(out.text.includes("would re-run the after-close option flow scan"), "and the flow scan");
  eq(writes, [], "a dry run writes nothing to GitHub");
}

console.log(`collect-or-lose smoke: ${checks} checks passed`);
