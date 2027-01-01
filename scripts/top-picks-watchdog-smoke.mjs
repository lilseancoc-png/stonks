// Top Picks missed-run watchdog: pure planner + workflow wiring.
// Run: node scripts/top-picks-watchdog-smoke.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  planWatchdog, classifySlot, runPublished, retryTitle, isRetryTitle, slotsForDate, retryDeadline,
  issueText, slotLine, TOP_PICKS_SLOTS, mergeRuns, unlistedCommits, retriesSent, REFRESH_COMMIT,
} from "../lib/top-picks-watchdog.mjs";
import { sessionForDate } from "../lib/us-equity-calendar.mjs";

// 2026-11-09 is a Monday in EST (UTC-5): 11:00 ET = 16:00Z, 15:30 ET = 20:30Z.
const D = "2026-11-09";
const at = (hhmm, date = D, offset = 5) => {
  const [h, m] = hhmm.split(":").map(Number);
  return Date.parse(`${date}T00:00:00Z`) + ((h + offset) * 60 + m) * 60000;
};
const iso = (hhmm, date = D, offset = 5) => new Date(at(hhmm, date, offset)).toISOString();
let nextId = 1;
const run = (hhmm, o = {}) => ({
  id: nextId++, created_at: iso(hhmm, o.date), status: o.status || "completed", conclusion: o.conclusion ?? "success",
  display_title: o.title || "Daily build", html_url: `https://github.com/x/y/actions/runs/${nextId}`, event: o.event || "workflow_dispatch",
  published: o.published ?? (o.status && o.status !== "completed" ? null : true),
});

// Slots and deadlines.
assert.deepEqual(slotsForDate(D).map((s) => s.key), ["11:00", "15:30"]);
assert.deepEqual(slotsForDate("2026-11-26"), [], "Thanksgiving: market closed, no slots");
assert.deepEqual(slotsForDate("2026-11-27").map((s) => s.key), ["11:00"], "early close at 13:00 drops the 15:30 slot");
assert.deepEqual(slotsForDate("2026-11-08"), [], "Sunday");
assert.equal(retryDeadline(TOP_PICKS_SLOTS[0], sessionForDate(D)), 900, "11:00 retry must land before the 15:30 run");
assert.equal(retryDeadline(TOP_PICKS_SLOTS[1], sessionForDate(D)), 945, "15:30 retry must finish before the close");
assert.equal(retryDeadline(TOP_PICKS_SLOTS[0], sessionForDate("2026-11-27")), 765, "early close: 15 minutes before 13:00");
assert.ok(isRetryTitle(retryTitle("11:00", D), "11:00", D));
assert.ok(!isRetryTitle(retryTitle("11:00", D), "15:30", D));
assert.ok(!isRetryTitle("Daily build", "11:00", D));

// 1. Healthy 11:00 run.
let p = planWatchdog([run("11:00")], at("11:20"));
assert.equal(p.slots[0].state, "ok");
assert.equal(p.slots[1].state, "upcoming");
assert.equal(p.retry, null);
assert.equal(p.alert, "close", "a healthy latest slot closes an open alert");

// 2. No dispatch arrived: retry + alert.
p = planWatchdog([run("10:00")], at("11:20"));
assert.equal(p.slots[0].state, "missed");
assert.deepEqual(p.retry, { slot: "11:00", title: retryTitle("11:00", D) });
assert.equal(p.alert, "open");

// 3. Inside the router's late allowance (+1 minute) it is only "waiting".
p = planWatchdog([], at("11:03"));
assert.equal(p.slots[0].state, "waiting");
assert.equal(p.retry, null);
assert.equal(p.alert, "none");
p = planWatchdog([], at("11:05"));
assert.equal(p.slots[0].state, "waiting", "a dispatch may still arrive at 11:05");
p = planWatchdog([], at("11:06"));
assert.equal(p.slots[0].state, "missed");

// 4. daily.yml's router takes a dispatch up to 5 minutes late as the slot
// (2026-12-22), so 11:01-11:05 counts; 11:06 is a router no-op and does not.
p = planWatchdog([run("11:01")], at("11:20"));
assert.equal(p.slots[0].state, "ok");
assert.equal(p.retry, null);
p = planWatchdog([run("11:05")], at("11:20"));
assert.equal(p.slots[0].state, "ok");
p = planWatchdog([run("11:06")], at("11:20"));
assert.equal(p.slots[0].state, "missed");

// 5. Build failed before publishing: retry.
p = planWatchdog([run("11:00", { conclusion: "failure", published: false })], at("11:12"));
assert.equal(p.slots[0].state, "failed");
assert.equal(p.retry.slot, "11:00");

// 6. Retry already running: no second retry, no new alert.
p = planWatchdog([run("11:00", { conclusion: "failure", published: false }), run("11:13", { title: retryTitle("11:00", D), status: "in_progress" })], at("11:20"));
assert.equal(p.slots[0].state, "running");
assert.equal(p.retry, null);
assert.equal(p.alert, "none");

// 7. Retry also failed: alert, no third build.
p = planWatchdog([run("11:00", { conclusion: "failure", published: false }), run("11:13", { title: retryTitle("11:00", D), conclusion: "failure", published: false })], at("11:40"));
assert.equal(p.slots[0].state, "failed");
assert.equal(p.retry, null);
assert.equal(p.alert, "open");
assert.match(issueText(p).body, /retry also failed/);

// 8. Retry published: ok (late), alert closes.
p = planWatchdog([run("11:00", { conclusion: "failure", published: false }), run("11:13", { title: retryTitle("11:00", D) })], at("11:40"));
assert.equal(p.slots[0].state, "ok");
assert.equal(p.slots[0].late, true);
assert.equal(p.alert, "close");

// 9. Too late for an 11:00 retry (after 15:00 ET): alert only.
p = planWatchdog([run("10:00")], at("15:05"));
assert.equal(p.slots[0].state, "missed");
assert.equal(p.slots[0].canRetry, false);
assert.equal(p.retry, null);
assert.equal(p.alert, "open");
assert.match(issueText(p).body, /Too late in the session/);

// 10. 15:30 slot missed at 15:38: retry allowed until 15:45.
p = planWatchdog([run("11:00")], at("15:38"));
assert.equal(p.slots[1].state, "missed");
assert.equal(p.retry.slot, "15:30");
p = planWatchdog([run("11:00")], at("15:50"));
assert.equal(p.retry, null, "a 15:30 retry after 15:45 would finish after the close");
assert.equal(p.alert, "open");

// 11. An 11:00 miss stops mattering once 15:30 has published.
p = planWatchdog([run("15:30")], at("16:15"));
assert.equal(p.slots[0].state, "missed");
assert.equal(p.slots[1].state, "ok");
assert.deepEqual(p.problems, []);
assert.equal(p.alert, "close");
assert.equal(p.retry, null);

// 12. The 16:10 bake is not the 15:30 run.
p = planWatchdog([run("11:00"), run("16:10")], at("16:20"));
assert.equal(p.slots[1].state, "missed");
assert.equal(p.alert, "open");

// 13. A build still going after 45 minutes is flagged, not retried.
p = planWatchdog([run("11:00", { status: "in_progress" })], at("11:50"));
assert.equal(p.slots[0].state, "slow");
assert.equal(p.retry, null);
assert.equal(p.alert, "open");
assert.match(issueText(p).title, /running long/);

// 14. Retries off (alert mode) and fully off.
p = planWatchdog([run("10:00")], at("11:20"), { mode: "alert" });
assert.equal(p.retry, null);
assert.equal(p.alert, "open");
assert.match(issueText(p).body, /Retries are off/);
p = planWatchdog([run("10:00")], at("11:20"), { mode: "off" });
assert.equal(p.alert, "none");

// 15. Holidays and weekends do nothing.
p = planWatchdog([], at("11:20", "2026-11-26"));
assert.equal(p.tradingDay, false);
assert.deepEqual(p.slots, []);
assert.equal(p.alert, "none");

// 16. Early close: 11:00 retry deadline 12:45.
p = planWatchdog([], at("12:40", "2026-11-27"));
assert.equal(p.retry?.slot, "11:00");
p = planWatchdog([], at("12:50", "2026-11-27"));
assert.equal(p.retry, null);

// 17. Summer time (EDT, UTC-4): the same ET clock.
p = planWatchdog([run("11:00", { date: "2026-06-10" })].map((r) => ({ ...r, created_at: iso("11:00", "2026-06-10", 4) })), at("11:20", "2026-06-10", 4));
assert.equal(p.slots[0].state, "ok");

// 18. Only workflow_dispatch runs and only today's runs count.
p = planWatchdog([run("11:00", { event: "push" }), run("11:00", { date: "2026-11-06" })], at("11:20"));
assert.equal(p.slots[0].state, "missed");

// Publication predicate.
const flush = { name: "Flush verified data to private store", conclusion: "success" };
assert.equal(runPublished([{ name: "build", conclusion: "success", steps: [flush] }]), true);
assert.equal(runPublished([{ name: "build", conclusion: "failure", steps: [flush] }]), true, "a later static-commit failure does not undo the flush");
assert.equal(runPublished([{ name: "build", conclusion: "success", steps: [{ ...flush, conclusion: "skipped" }] }]), false);
assert.equal(runPublished([{ name: "build", conclusion: "success", steps: [{ name: "Commit refreshed site (legacy public data)", conclusion: "success" }] }]), true);
assert.equal(runPublished([{ name: "route", conclusion: "success", steps: [flush] }]), false);
assert.equal(runPublished([]), false);
assert.equal(runPublished(null), false);

// Issue text: slot times and links only.
const text = issueText(planWatchdog([run("10:00")], at("11:20")), { retrySent: retryTitle("11:00", D), runUrl: "https://github.com/x/y/actions/runs/1" });
assert.match(text.title, /^Top Picks run missed: 2026-11-09 11:00 ET$/);
assert.match(text.body, /Sent one retry/);
assert.doesNotMatch(text.body, /optionPnl|strike|\$\d/);

// An incomplete run list (2026-12-30: three published runs repeated).
// Several reads count as one, and a run keeps its furthest copy.
{
  const early = { id: 1, status: "in_progress", created_at: iso("11:00"), updated_at: iso("11:01") };
  const done = { id: 1, status: "completed", conclusion: "success", created_at: iso("11:00"), updated_at: iso("11:10") };
  const other = { id: 2, status: "queued", created_at: iso("12:00"), updated_at: iso("12:00") };
  for (const lists of [[[early], [done, other]], [[done, other], [early]], [[other, early], [done], null]]) {
    assert.deepEqual(mergeRuns(...lists), [other, done], "newest first, completed copy kept");
  }
  assert.deepEqual(mergeRuns(null, undefined, [null, {}]), []);
}
// A build's own commit that no listed run can have made.
{
  const commit = (hhmm, message = `${REFRESH_COMMIT} ${D}`, date = D) => ({ at: iso(hhmm, date), message });
  const listed = (hhmm, end, o = {}) => ({ id: nextId++, status: "completed", created_at: iso(hhmm), updated_at: iso(end), ...o });
  assert.equal(unlistedCommits([listed("11:00", "11:10")], [commit("11:08")], D).length, 0, "made by the listed run");
  assert.equal(unlistedCommits([listed("10:00", "10:12")], [commit("11:08")], D).length, 1, "no listed run was going");
  assert.equal(unlistedCommits([], [commit("11:08")], D).length, 1);
  assert.equal(unlistedCommits([], [commit("11:08", "chore: hourly refresh (flow + heatmap)")], D).length, 0, "another workflow's commit");
  assert.equal(unlistedCommits([], [commit("11:08", undefined, "2026-11-06")], D).length, 0, "another day's commit");
  assert.equal(unlistedCommits([listed("11:00", "11:01", { status: "in_progress" })], [commit("11:08")], D).length, 0, "a run still going");
  // Deleting old logs moves a run's last update by months.
  assert.equal(unlistedCommits([listed("09:00", "09:05", { updated_at: "2027-03-01T00:00:00Z" })], [commit("11:08")], D).length, 1);
  assert.equal(unlistedCommits([listed("09:00", "11:10", { started_at: iso("11:00") })], [commit("11:08")], D).length, 0, "a re-run");
  assert.equal(unlistedCommits([listed("10:00", "11:25")], [commit("11:20")], D).length, 0, "a build that waited an hour in the queue");
  assert.equal(unlistedCommits(null, null, D).length, 0);
}
// The alert issue, open or closed, names the retry; nothing is sent twice.
{
  const first = planWatchdog([run("10:00")], at("11:20"));
  const issue = issueText(first, { retrySent: first.retry.title });
  assert.deepEqual(retriesSent([issue], D), ["11:00"]);
  assert.deepEqual(retriesSent([issue], "2026-11-10"), [], "another day");
  assert.deepEqual(retriesSent([{ ...issue, pull_request: {} }, null], D), []);
  assert.deepEqual(retriesSent(null, D), []);
  // The retry has dropped out of the list as well.
  p = planWatchdog([run("10:00")], at("13:10"), { sent: ["11:00"] });
  assert.equal(p.slots[0].state, "unlisted");
  assert.equal(p.retry, null, "one retry per slot a day");
  assert.equal(p.alert, "none", "an open alert stays, no new one opens");
  assert.match(slotLine(p.slots[0]), /nothing repeated/);
  // The run and its retry both failed, and the retry is not in the list.
  p = planWatchdog([run("11:00", { conclusion: "failure", published: false })], at("13:10"), { sent: ["11:00"] });
  assert.equal(p.slots[0].state, "failed");
  assert.equal(p.retry, null);
  assert.equal(p.alert, "open");
  // A refreshed body keeps the retry's name, so the next check still finds it.
  const again = issueText(p);
  assert.match(again.body, /already sent/);
  assert.deepEqual(retriesSent([again], D), ["11:00"]);
  // At 15:40 the body names both.
  p = planWatchdog([run("11:00", { conclusion: "failure", published: false })], at("15:40"), { sent: ["11:00"] });
  assert.deepEqual(p.retry, { slot: "15:30", title: retryTitle("15:30", D) });
  p.slots[1].retrySent = true;
  assert.deepEqual(retriesSent([issueText(p, { retrySent: p.retry.title })], D), ["11:00", "15:30"]);
}
// A list known to leave builds out never proves a miss, but a run it does show
// as failed is still retried.
p = planWatchdog([run("10:00")], at("11:20"), { incomplete: true });
assert.equal(p.slots[0].state, "unlisted");
assert.equal(p.retry, null);
assert.equal(p.alert, "none");
p = planWatchdog([run("11:00", { conclusion: "failure", published: false })], at("11:20"), { incomplete: true });
assert.equal(p.retry?.slot, "11:00");
p = planWatchdog([run("11:00")], at("11:20"), { incomplete: true, sent: ["11:00"] });
assert.equal(p.slots[0].state, "ok");
assert.equal(p.alert, "close");

// The script itself against a pretend GitHub. `lists(filtered, look)` answers
// each read of the run list: an array of runs, or { status, body } for a bad
// answer. Returns the writes the script made and what it printed.
const API_RUN = (id, hhmm, o = {}) => ({
  id, event: "workflow_dispatch", status: "completed", conclusion: "success", display_title: "Daily build",
  created_at: iso(hhmm), run_started_at: iso(hhmm), updated_at: iso(o.end || hhmm), html_url: `https://github.com/x/y/actions/runs/${id}`,
  jobs_url: `https://api.github.com/repos/x/y/actions/runs/${id}/jobs`, ...o,
});
async function github({ now, lists, own = {}, commits = [], issues = [], failedJobs = [], noJobs = false, env = {} }) {
  const writes = [], reads = { filtered: 0, plain: 0 };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const url = new URL(req.url, "http://x"), path = url.pathname;
      const send = (body, status = 200) => { res.statusCode = status; res.end(typeof body === "string" ? body : JSON.stringify(body)); };
      if (req.method !== "GET") {
        writes.push({ method: req.method, path, body: raw ? JSON.parse(raw) : null });
        return path.endsWith("/dispatches") ? send("", 204) : send({ number: 77 }, 201);
      }
      if (path.endsWith("/workflows/daily.yml/runs")) {
        const filtered = url.searchParams.get("event") === "workflow_dispatch";
        const out = lists(filtered, ++reads[filtered ? "filtered" : "plain"]);
        return Array.isArray(out) ? send({ total_count: out.length, workflow_runs: out }) : send(out.body, out.status);
      }
      const jobs = path.match(/\/runs\/(\d+)\/jobs$/);
      if (jobs && noJobs) return send(noJobs === "empty" ? { jobs: [] } : {});
      if (jobs) return send({ jobs: [{ name: "build", steps: [{ name: "Flush verified data to private store", conclusion: failedJobs.includes(Number(jobs[1])) ? "failure" : "success" }] }] });
      const one = path.match(/\/actions\/runs\/(\d+)$/);
      if (one) return own[one[1]] ? send(own[one[1]]) : send({}, 404);
      if (path.endsWith("/commits")) return send(commits && commits.map((c) => ({ commit: { committer: { date: iso(c) }, message: `${REFRESH_COMMIT} ${D}` } })));
      if (path.endsWith("/issues")) return send(issues && issues.filter((i) => url.searchParams.get("state") === "all" || i.state === "open"));
      return send({}, 404);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const clock = `data:text/javascript,const t=${at(now)};const n=Date.now;const s=n();Date.now=()=>t+n()-s`;
  const out = await new Promise((done) => execFile(process.execPath, ["--import", clock, fileURLToPath(new URL("./top-picks-watchdog.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, GITHUB_REPOSITORY: "x/y", GH_TOKEN: "t", WATCHDOG_RECHECK_MS: "5", ...env },
  }, (err, stdout, stderr) => done({ code: err ? err.code : 0, text: stdout + stderr })));
  server.close();
  assert.equal(out.code, 0, "the watchdog never fails its job");
  return { ...out, reads, writes, retries: writes.filter((w) => w.path.endsWith("/dispatches")), issues: writes.filter((w) => w.path.endsWith("/issues")) };
}
{
  const ten = API_RUN(10, "10:00", { end: "10:12" }), eleven = API_RUN(11, "11:00", { end: "11:10" });
  const yesterday = [API_RUN(9, "10:00", { created_at: iso("15:30", "2026-11-06"), updated_at: iso("15:40", "2026-11-06") })];
  const asking = { WATCHDOG_CURRENT_RUN_ID: "11", WATCHDOG_CURRENT_PUBLISHED: "true" };
  const going = { ...eleven, status: "in_progress", conclusion: null };

  // A healthy day: one look, nothing written.
  let g = await github({ now: "12:08", lists: () => [eleven, ten] });
  assert.match(g.text, /11:00 ET: published/);
  assert.deepEqual(g.reads, { filtered: 1, plain: 1 });
  assert.deepEqual(g.writes, []);

  // 11:10 on 2026-12-30: the finished 11:00 build asks, and the list ends the
  // day before. Its own run is read by id; nothing is repeated.
  g = await github({ now: "11:10", lists: () => yesterday, own: { 11: going }, env: asking });
  assert.match(g.text, /leaves out the build that is asking/);
  assert.match(g.text, /11:00 ET: published/);
  assert.deepEqual(g.writes, []);
  // The same when its own run cannot be read either.
  g = await github({ now: "11:10", lists: () => yesterday, env: asking });
  assert.match(g.text, /11:00 ET: no run found, but/);
  assert.deepEqual(g.writes, []);

  // 13:02: the flow scan asks, with no run of its own. The commit gives the
  // 11:00 build away.
  g = await github({ now: "13:02", lists: () => yesterday, commits: ["11:08"] });
  assert.match(g.text, /leaves out the build that committed at/);
  assert.deepEqual(g.writes, []);
  // With no commit to go by, a closed alert that names the retry is enough.
  const sent = { number: 5, state: "closed", ...issueText(planWatchdog([], at("11:10")), { retrySent: retryTitle("11:00", D) }) };
  g = await github({ now: "13:02", lists: () => yesterday, issues: [sent] });
  assert.match(g.text, /nothing repeated/);
  assert.deepEqual(g.writes, []);

  // Only the filtered list is behind; then only the first look is.
  g = await github({ now: "13:02", lists: (filtered) => (filtered ? yesterday : [eleven, ten]) });
  assert.match(g.text, /11:00 ET: published/);
  assert.equal(g.reads.plain, 1);
  g = await github({ now: "13:02", lists: (filtered, look) => (look === 1 ? yesterday : [eleven, ten]) });
  assert.match(g.text, /11:00 ET: published/);
  assert.deepEqual(g.writes, []);

  // An answer without a list is a failed read, never an empty day.
  for (const bad of [{ status: 200, body: "{}" }, { status: 200, body: "{\"workflow_runs\": [" }, { status: 502, body: "" }]) {
    g = await github({ now: "13:02", lists: () => bad });
    assert.match(g.text, /nothing decided/);
    assert.deepEqual(g.writes, []);
    g = await github({ now: "13:02", lists: (filtered, look) => (look === 1 ? bad : [eleven, ten]) });
    assert.match(g.text, /11:00 ET: published/);
    assert.deepEqual(g.writes, []);
  }

  // A real miss is still retried, once, after two looks.
  g = await github({ now: "11:12", lists: () => [ten, ...yesterday], commits: ["10:09"] });
  assert.equal(g.reads.filtered, 2);
  assert.equal(g.retries.length, 1);
  assert.equal(g.retries[0].body.inputs.reason, retryTitle("11:00", D));
  assert.equal(g.issues.length, 1);
  const alert = { number: 77, state: "open", title: g.issues[0].body.title, body: g.issues[0].body.body };
  assert.deepEqual(retriesSent([alert], D), ["11:00"]);
  // So is a day on which no build started at all.
  g = await github({ now: "11:12", lists: () => yesterday });
  assert.equal(g.retries.length, 1);
  // The retry is running: nothing to write.
  g = await github({ now: "11:40", lists: () => [API_RUN(12, "11:12", { status: "in_progress", conclusion: null, display_title: retryTitle("11:00", D) }), ten], issues: [alert] });
  assert.deepEqual(g.writes, []);
  // A failed run is retried on the first look; a failed retry is not.
  const failed = { ...eleven, conclusion: "failure" }, retry = API_RUN(12, "11:12", { end: "11:20", conclusion: "failure", display_title: retryTitle("11:00", D) });
  g = await github({ now: "11:20", lists: () => [failed, ten], failedJobs: [11] });
  assert.equal(g.reads.filtered, 1);
  assert.equal(g.retries.length, 1);
  // The second list has lost the retry. Both refresh the alert, and the new
  // text still names the retry.
  for (const list of [[retry, failed, ten], [failed, ten]]) {
    g = await github({ now: "12:08", lists: () => list, failedJobs: [11, 12], issues: [alert] });
    assert.equal(g.retries.length, 0);
    assert.deepEqual(g.writes.map((w) => `${w.method} ${w.path}`), ["PATCH /repos/x/y/issues/77"]);
    assert.deepEqual(retriesSent([g.writes[0].body], D), ["11:00"]);
  }
  // Commits or alert issues that cannot be read: not proven, so not repeated.
  for (const missing of [{ commits: null }, { issues: null }]) {
    g = await github({ now: "11:12", lists: () => [ten], ...missing });
    assert.match(g.text, /do not prove a miss/);
    assert.deepEqual(g.writes, []);
  }
  // Job steps that cannot be read: the run's own result decides.
  for (const noJobs of [true, "empty"]) {
    g = await github({ now: "12:08", lists: () => [eleven, ten], noJobs });
    assert.match(g.text, /11:00 ET: published/);
    assert.deepEqual(g.writes, []);
  }
  g = await github({ now: "12:08", lists: () => [failed, ten], noJobs: true });
  assert.equal(g.retries.length, 1);
  // Alert-only mode sends nothing.
  g = await github({ now: "11:12", lists: () => [ten], env: { TOP_PICKS_WATCHDOG: "alert" } });
  assert.equal(g.retries.length, 0);
  assert.equal(g.issues.length, 1);
}

// Workflow wiring.
const daily = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
assert.match(daily, /^run-name: \$\{\{ inputs\.reason \|\| 'Daily build' \}\}$/m, "a retry's title must come from inputs.reason");
assert.match(daily, /\n      reason:\n        description: [^\n]+\n        required: false\n        default: ""\n        type: string\n/);
assert.match(daily, /- name: Flush verified data to private store\n        id: flush\n/);
assert.match(daily, /- name: Commit refreshed site \(legacy public data\)\n        id: legacy_commit\n/);
const step = daily.match(/- name: Top Picks watchdog[\s\S]*?run: node scripts\/top-picks-watchdog\.mjs/)?.[0];
assert.ok(step, "the Daily build ends with the watchdog");
assert.match(step, /if: \$\{\{ always\(\) \}\}/);
assert.match(step, /continue-on-error: true/);
assert.match(step, /WATCHDOG_CURRENT_RUN_ID: \$\{\{ github\.run_id \}\}/);
assert.match(step, /WATCHDOG_CURRENT_PUBLISHED: \$\{\{ steps\.flush\.outcome == 'success' \|\| steps\.legacy_commit\.outcome == 'success' \}\}/);
assert.ok(daily.indexOf("- name: Top Picks watchdog") > daily.indexOf("- name: Commit refreshed site (legacy public data)"), "watchdog runs after publication");
{ const at = daily.indexOf("- name: Top Picks watchdog"), build = daily.indexOf("\n  build:\n");
  assert.ok(build > 0 && at > build && !/\n  [a-z-]+:\n/.test(daily.slice(at)), "watchdog is a build-job step (the build is the last job)"); }
const wd = readFileSync(new URL("../.github/workflows/top-picks-watchdog.yml", import.meta.url), "utf8");
assert.deepEqual([...wd.matchAll(/cron: "([^"]+)"/g)].map((m) => m[1]), ["10,35 15,16 * * 1-5", "38 19,20 * * 1-5"]);
assert.match(wd, /actions: write/);
assert.match(wd, /issues: write/);
assert.match(wd, /run: node scripts\/top-picks-watchdog\.mjs/);
assert.doesNotMatch(wd, /secrets\./, "the watchdog needs no secrets beyond the workflow token");
// The retry inputs the script sends must exist on daily.yml.
const script = readFileSync(new URL("./top-picks-watchdog.mjs", import.meta.url), "utf8");
for (const input of ["force", "refresh_top_picks", "refresh_swing_desks", "refresh_brief", "reason"]) {
  assert.match(script, new RegExp(`${input}: `), `retry sends ${input}`);
  assert.match(daily, new RegExp(`\\n      ${input}:\\n`), `daily.yml declares ${input}`);
}
// The cron slots land on the intended ET minutes in both offsets.
for (const [utc, offset] of [["16:10", 5], ["16:35", 5], ["20:38", 5], ["15:10", 4], ["15:35", 4], ["19:38", 4]]) {
  const [h, m] = utc.split(":").map(Number);
  const etMin = ((h - offset) * 60 + m);
  assert.ok([670, 695, 938].includes(etMin), `${utc}Z at UTC-${offset} = ${etMin}`);
}
classifySlot([], TOP_PICKS_SLOTS[0], D, at("10:00"));
console.log("top-picks watchdog smoke: ok");
