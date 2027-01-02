import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { endOfDayWindow, scheduledClosingWindow } from "../lib/webull-execution-policy.mjs";
import "./workflow-start-smoke.mjs";

function workflow(name) {
  return readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
}

const weekly = workflow("search-interest.yml");

assert.match(weekly, /cron: ["']30 15 \* \* 5["']/);
assert.match(weekly, /cron: ["']30 16 \* \* 5["']/);
assert.match(weekly, /-0400\) EXPECTED_UTC_HOUR=15/);
assert.match(weekly, /-0500\) EXPECTED_UTC_HOUR=16/);
assert.match(weekly, /if \[ "\$UTC_HOUR" = "\$EXPECTED_UTC_HOUR" \]/);
assert.doesNotMatch(
  weekly,
  /UTC_DATE=\$\(date -u \+%F\)|date -d "\$UTC_DATE/,
  "weekly routing must not combine an immutable cron hour with the delayed runner's calendar date",
);

assert.doesNotMatch(weekly, /^concurrency:/m, "the companion slot's no-op run must not enter the shared data queue");
assert.match(weekly, /\n  refresh:\n[\s\S]*?\n    concurrency:\n      group: stonks-data-commit\n      cancel-in-progress: false\n    steps:/, "the refresh job itself still takes its turn in the shared data queue");

assert.ok(!existsSync(new URL("../.github/workflows/overnight-preopen.yml", import.meta.url)), "the pre-open call is saved only by the 09:00 ET daily.yml run");

const daily = workflow("daily.yml");
const dailyOvernight = daily.match(/- name: Save the pre-open overnight call[\s\S]*?(?=\n      - name: Verify earnings-call schema)/)?.[0];
assert.ok(dailyOvernight, "the 09:00 transcripts job saves the pre-open overnight call");
assert.match(dailyOvernight, /continue-on-error: true/);
assert.match(dailyOvernight, /push --owner=overnight/);
assert.match(daily, /actions\/runs\/\$\{GITHUB_RUN_ID\}/);
assert.match(daily, /CREATED_AT=\$\(curl/);
assert.match(daily, /date -d "\$CREATED_AT" \+%u/);

assert.match(daily, /mode=transcripts/);
assert.match(daily, /ET_MIN.*-eq 540.*ET_MIN.*-eq 1140|ET_MIN.*-eq 1140.*ET_MIN.*-eq 540/);
assert.match(daily, /regen-transcripts\.mjs/);
assert.match(daily, /REFRESH_TRANSCRIPTS: "false"/);

for (const [name, command, provider] of [
  ["Generate pre-market brief", "scripts/regen-brief.mjs", "vars.PREMARKET_AI_PROVIDER || vars.AI_PROVIDER"],
  ["Summarize new earnings-call transcripts", "scripts/regen-transcripts.mjs", "vars.AI_PROVIDER"],
  ["Build site", "scripts/build.mjs", "vars.AI_PROVIDER"],
]) {
  const step = daily.split(`      - name: ${name}\n`)[1]?.split("\n      - name: ")[0];
  assert.ok(step?.split("\n").some((line) => line.includes("run: node ") && line.endsWith(" " + command)),
    `${name} must run the insight generator`);
  assert.ok(step.includes("\n          AI_PROVIDER: ${{ " + provider + " }}"));
  assert.ok(step.includes("ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}"));
  assert.ok(step.includes("ANTHROPIC_WORKSPACE_ID: ${{ vars.ANTHROPIC_WORKSPACE_ID }}"));
  assert.ok(step.includes("GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}"));
  assert.ok(step.includes("AI_GEMINI_FALLBACK: ${{ vars.AI_GEMINI_FALLBACK }}"));
  assert.ok(step.includes("OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}"), `${name} must pass the ChatGPT fallback key`);
  assert.ok(step.includes("AI_OPENAI_FALLBACK: ${{ vars.AI_OPENAI_FALLBACK }}"));
}

const closeFallback = workflow("close-bake-fallback.yml");
for (const hour of [20, 21, 22]) {
  assert.match(closeFallback, new RegExp(`cron: ["']20 ${hour} \\* \\* 1-5["']`));
}
assert.match(closeFallback, /ET_MIN.*-lt 975.*ET_MIN.*-gt 1230/);
assert.match(closeFallback, /16:45:00/);
assert.match(closeFallback, /close_end/);
assert.match(closeFallback, /LATEST_STATUS/);
assert.match(closeFallback, /LATEST_CONCLUSION/);

// Market holidays and half days: both workflows read the NYSE table in
// lib/us-equity-calendar.mjs (the same one the Top Picks watchdog uses).
// Run the actual probe each one embeds.
const repoRoot = new URL("..", import.meta.url);
function sessionProbe(src, dateArg) {
  const script = src.match(new RegExp(`MARKET_SESSION=\\$\\(node --input-type=module -e '([^']*)' ${dateArg}`))?.[1];
  assert.ok(script, "workflow must probe the NYSE session table");
  return (date) => spawnSync(process.execPath, ["--input-type=module", "-e", script, date], { cwd: repoRoot, encoding: "utf8" }).stdout.trim();
}
const dailySession = sessionProbe(daily, '"\\$ET_DATE"');
assert.equal(dailySession("2026-11-26"), "closed", "Thanksgiving is a holiday");
assert.equal(dailySession("2026-11-27"), "780", "day after Thanksgiving closes at 13:00 ET");
assert.equal(dailySession("2026-11-09"), "960");
assert.equal(dailySession("2031-01-02"), "unknown", "a year with no table row fails open");
assert.match(daily, /sparse-checkout: lib\/us-equity-calendar\.mjs/);
assert.match(daily, /MARKET_CLOSED" = "true" \] && \[ "\$ET_DAY" -le 5 \] && \[ "\$ET_MIN" -ne 540 \] && \[ "\$ET_MIN" -ne 1140 \][\s\S]*?mode=skip/,
  "a weekday market holiday skips the build and Brief but keeps the transcript slots");
assert.match(daily, /ET_MIN" -ge "\$CLOSE_MIN" \] && \[ "\$REFRESH_TOP_PICKS" = "true" \][\s\S]*?REFRESH_TOP_PICKS=false[\s\S]*?REFRESH_SWING_DESKS=false/,
  "no Top Picks run after an early close");
assert.match(daily, /ET_MIN" -eq 930 \] && \[ "\$ET_MIN" -ge "\$CLOSE_MIN" \][\s\S]*?HALF_DAY_SKIP=true/,
  "a half day's 15:30 dispatch is marked for skipping");
assert.match(daily, /HALF_DAY_SKIP" = "true" \] && \[ "\$ET_DAY" -le 5 \]; then\n\s*echo "mode=skip"/,
  "the half-day 15:30 bake routes to a no-op");
// The OI tracker and the flow scan skip NYSE holidays with the same probe.
const oiWorkflow = workflow("oi-tracker.yml");
assert.match(oiWorkflow, /sparse-checkout: lib\/us-equity-calendar\.mjs/);
assert.match(oiWorkflow, /needs: route\n\s*if: \$\{\{ needs\.route\.outputs\.run == 'true' \}\}/, "the OI scan waits for the holiday route");
const oiProbe = oiWorkflow.match(/SESSION=\$\(node --input-type=module -e '([^']*)' "\$ET_DATE"/)?.[1];
assert.ok(oiProbe, "the OI route probes the NYSE session table");
const oiSession = (date) => spawnSync(process.execPath, ["--input-type=module", "-e", oiProbe, date], { cwd: repoRoot, encoding: "utf8" }).stdout.trim();
assert.equal(oiSession("2026-11-26"), "closed", "no OI scan on Thanksgiving");
assert.equal(oiSession("2026-11-27"), "open", "OI scans run on the half day");
// Early close: the 12:00 ET flow scan starts the Webull end-of-day window.
const flowWorkflow = workflow("unusual-flow.yml");
const eodEarly = flowWorkflow.match(/webull-eod-early-close:[\s\S]*?(?=\n  # Owner Sports)/)?.[0];
assert.ok(eodEarly, "the flow scan has an early-close end-of-day starter");
assert.match(eodEarly, /actions: write/);
assert.match(eodEarly, /gh workflow run webull-eod\.yml/);
const eodPredicate = eodEarly.match(/node --input-type=module -e '([^']*)'/)?.[1];
assert.ok(eodPredicate);
const eodDue = (iso) => {
  const script = eodPredicate.replace("Date.now()", String(Date.parse(iso)));
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: repoRoot }).status === 0;
};
assert.equal(eodDue("2026-11-27T17:00:30Z"), true, "12:00 ET scan on a 13:00 close starts the window");
assert.equal(eodDue("2026-11-27T16:00:30Z"), false, "11:00 ET is too early");
assert.equal(eodDue("2026-11-27T18:00:30Z"), false, "after the bell is too late");
assert.equal(eodDue("2026-11-25T20:00:30Z"), false, "a regular day leaves it to the 15:30 build");
assert.equal(eodDue("2026-11-26T17:00:30Z"), false, "a holiday does nothing");
assert.match(workflow("webull-eod.yml"), /timeout-minutes: 75/, "room for a 45-minute wait plus the window");
const fallbackSession = sessionProbe(closeFallback, '"\\$\\(TZ=America/New_York date \\+%F\\)"');
assert.equal(fallbackSession("2026-12-25"), "closed");
assert.match(closeFallback, /sparse-checkout: lib\/us-equity-calendar\.mjs/);
assert.match(closeFallback, /MARKET_SESSION" = "closed" \][\s\S]*?exit 0/, "the close-bake fallback never forces a holiday bake");

// Execute the actual publication predicate embedded in the watchdog, rather
// than mirroring its logic in a test that could drift from the workflow.
const publicationCheck = closeFallback.match(/node -e '([\s\S]*?)' <<<"\$JOBS"/)?.[1];
assert.ok(publicationCheck, "watchdog must verify the latest attempt's jobs");
assert.match(closeFallback, /filter=latest&per_page=100/);
function publicationStatus(jobs) {
  const result = spawnSync(process.execPath, ["-e", publicationCheck], {
    input: JSON.stringify({ jobs }), encoding: "utf8",
  });
  assert.equal(result.stderr, "");
  return result.status;
}
const publishStep = { name: "Flush verified data to private store", conclusion: "success" };
assert.equal(publicationStatus([
  { name: "route", conclusion: "success" },
  { name: "build", conclusion: "skipped", steps: [] },
]), 1, "a green 16:11 router-only run must not suppress recovery");
assert.equal(publicationStatus([{ name: "build", conclusion: "success", steps: [publishStep] }]), 0);
assert.match(closeFallback, /\[ "\$LATEST_CONCLUSION" = "success" \] \|\| \[ "\$LATEST_CONCLUSION" = "failure" \]/);
assert.equal(publicationStatus([
  { name: "build", conclusion: "success", steps: [publishStep] },
  { name: "webull-health", conclusion: "failure", steps: [] },
]), 0, "a broker failure must not duplicate an already-published research bake");
assert.equal(publicationStatus([{ name: "build", conclusion: "success", steps: [
  { name: "Commit refreshed site (legacy public data)", conclusion: "success" },
] }]), 0, "legacy publication also counts");
assert.equal(publicationStatus([{ name: "build", conclusion: "success", steps: [] }]), 1);
assert.equal(publicationStatus([{ name: "build", conclusion: "failure", steps: [publishStep] }]), 1);
assert.equal(publicationStatus([{ name: "build", conclusion: "success", steps: [{ ...publishStep, conclusion: "skipped" }] }]), 1);
assert.equal(publicationStatus([]), 1);

// Webull execution follows the actual Top Picks publication, not a wall clock
// that can run before a delayed build finishes. The closing window is separate.
const mirror = workflow("webull-mirror.yml");
assert.doesNotMatch(mirror, /schedule:|cron:/);
assert.match(mirror, /workflow_dispatch:/);
assert.match(mirror, /group: stonks-webull-mirror/, "the mirror has its own queue, not stonks-data-commit");
assert.match(mirror, /WEBULL_MIRROR_STRICT: '1'/);
assert.match(mirror, /WEBULL_MIRROR_FOLLOW_UPS: \$\{\{ inputs\.follow_ups \|\| '4' \}\}/);
const mirrorStep = daily.match(/- name: Mirror published Top Picks to Webull paper[\s\S]*?(?=\n      - name:)/)?.[0];
assert.ok(mirrorStep);
assert.match(mirrorStep, /needs\.route\.outputs\.refresh_top_picks == 'true'/);
assert.match(mirrorStep, /continue-on-error: true/);
// Dispatched, not run inline: the bounded follow-up window (up to ~8 minutes)
// must not hold the shared data-commit queue or delay the end-of-day dispatch.
// Asked again when GitHub fails to answer (2026-12-31, workflow-start-smoke).
assert.equal(daily.split("node scripts/start-workflow.mjs webull-mirror.yml follow_ups=4").length, 3, "both mirror steps ask again");
assert.doesNotMatch(daily, /gh workflow run webull-mirror/);
assert.match(mirrorStep, /node scripts\/start-workflow\.mjs webull-mirror\.yml follow_ups=4/);
assert.doesNotMatch(mirrorStep, /node scripts\/webull-mirror-trigger\.mjs/);
assert.doesNotMatch(daily, /webull-health:|webull_outcome/);
assert.ok(daily.indexOf("run: node scripts/sync-data.mjs push --owner=bake") < daily.indexOf("- name: Mirror published Top Picks"));
assert.ok(daily.indexOf("- name: Mirror published Top Picks") < daily.indexOf("- name: Start the Webull end-of-day window"));
assert.match(daily, /actions: write/);
assert.match(daily, /ET_MIN.*-eq 660.*ET_MIN.*-eq 930/);

const eod = workflow("webull-eod.yml");
assert.match(eod, /group: stonks-webull-eod/);
assert.match(eod, /cancel-in-progress: false/);
assert.match(eod, /PRIVATE_DATA_ENABLED == '1'/);
assert.match(eod, /WEBULL_EOD_SCHEDULE: \$\{\{ github.event.schedule \}\}/);
assert.match(eod, /node scripts\/webull-eod-trigger\.mjs/);
const schedules = [...eod.matchAll(/cron: '([^']+)'/g)].map(m => m[1]);
assert.deepEqual(schedules, [16, 17, 18, 19, 20].map(h => `40,50 ${h} * * 1-5`));
for (const [date, hour] of [["2026-10-28", 19], ["2026-12-01", 20], ["2026-11-27", 17], ["2028-07-03", 16]]) {
  assert(endOfDayWindow(Date.parse(`${date}T${hour}:40:00Z`)).monitor);
  assert(scheduledClosingWindow(Date.parse(`${date}T${hour + 1}:04:00Z`), `40,50 ${hour} * * 1-5`), "late dispatch remains auditable");
  assert(!scheduledClosingWindow(Date.parse(`${date}T${hour + 1}:04:00Z`), `40,50 ${hour - 1} * * 1-5`));
}
assert(!scheduledClosingWindow(Date.parse("2026-11-26T21:02:00Z"), "40,50 20 * * 1-5"), "holiday dispatch is quiet");

// daily.yml's router, run for real (2026-12-22): a dispatch received 1-5
// minutes after its slot routes as that slot; 6+ minutes late stays a no-op.
{
  const routeStep = daily.match(/- name: Route ET dispatch window[\s\S]*?\n        run: \|\n([\s\S]*?)(?=\n\n  # )/);
  assert.ok(routeStep, "found the router step");
  const body = routeStep[1].split("\n").map((l) => l.replace(/^ {10}/, "")).join("\n");
  const created = /CREATED_AT=\$\(curl[\s\S]*?\.created_at \/\/ empty'\)/;
  assert.match(body, created, "the router reads the run's created_at");
  const script = body.replace(created, 'CREATED_AT="$TEST_CREATED_AT"');
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "router-smoke-"));
  const route = (etIso, extra = {}) => {
    const out = join(dir, `out-${Math.random().toString(36).slice(2)}`);
    const r = spawnSync("bash", ["-c", script], {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, TEST_CREATED_AT: etIso, GITHUB_OUTPUT: out, GITHUB_API_URL: "x", GITHUB_REPOSITORY: "x/y", GITHUB_RUN_ID: "1", GH_TOKEN: "x", FORCE_RUN: "false", TRANSCRIPTS_ONLY: "false", ENGINE_SLOT: "false", ...extra },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const outText = readFileSync(out, "utf8");
    return Object.fromEntries(outText.trim().split("\n").map((l) => l.split("=")));
  };
  // Tuesday 2026-12-22 (EST, UTC-5).
  const at = (hm) => `2026-12-22T${hm}:20-05:00`;
  assert.equal(route(at("11:00")).mode, "build");
  assert.equal(route(at("11:00")).refresh_top_picks, "true");
  for (const hm of ["11:01", "11:03", "11:05"]) {
    const o = route(at(hm));
    assert.equal(o.mode, "build", `${hm} routes as the 11:00 build`);
    assert.equal(o.refresh_top_picks, "true", `${hm} keeps the Top Picks run`);
    assert.equal(o.refresh_brief, "true");
  }
  assert.equal(route(at("11:06")).mode, "skip", "6 minutes late stays a no-op");
  assert.equal(route(at("11:06")).refresh_top_picks, "false");
  const close = route(at("16:13"));
  assert.equal(close.mode, "build");
  assert.equal(close.refresh_narratives, "false", "a late 16:10 is still the close bake");
  assert.equal(route(at("19:04")).mode, "transcripts");
  assert.equal(route(at("19:04")).evening, "true", "the 19:00 slot starts the collect-or-lose check");
  assert.equal(route(at("09:02")).mode, "transcripts");
  assert.equal(route(at("09:02")).evening, undefined, "the 09:00 slot does not");
  assert.equal(route(at("16:13")).evening, undefined);
  assert.equal(route(at("10:05")).mode, "build");
  assert.equal(route(at("10:05")).refresh_top_picks, "false");
  assert.equal(route(at("15:34")).refresh_top_picks, "true");
  assert.equal(route(at("08:30")).mode, "brief");
  assert.equal(route(at("12:03")).mode, "skip", "no slot at 12:00 without the engine_slot input");
  assert.equal(route(at("12:03"), { ENGINE_SLOT: "true" }).mode, "build");
  assert.equal(route(at("12:03"), { ENGINE_SLOT: "true" }).refresh_top_picks, "false");
  // Christmas Day (closed): a late 19:00 transcript slot still runs.
  assert.equal(route("2026-12-25T19:02:00-05:00").mode, "transcripts");
  assert.equal(route("2026-12-25T11:02:00-05:00").mode, "skip");
  rmSync(dir, { recursive: true, force: true });
}

// The evening collect-or-lose check (2026-12-22): started from the 19:00 ET
// Daily slot, its own queue, and the close-bake fallback counts titled
// recovery runs so neither sends a second close bake.
{
  const daily = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
  assert.match(daily, /collect-or-lose:\n\s+needs: route\n\s+if: \$\{\{ needs\.route\.outputs\.evening == 'true' \}\}/, "daily.yml starts the check from the evening route");
  assert.match(daily, /actions\/workflows\/collect-or-lose\.yml\/dispatches/, "it dispatches the separate workflow");
  const col = readFileSync(new URL("../.github/workflows/collect-or-lose.yml", import.meta.url), "utf8");
  assert.match(col, /group: stonks-collect-or-lose/, "the check has its own queue, not stonks-data-commit");
  assert.doesNotMatch(col, /group: stonks-data-commit/);
  assert.match(col, /issues: write/);
  const fb = readFileSync(new URL("../.github/workflows/close-bake-fallback.yml", import.meta.url), "utf8");
  assert.match(fb, /--arg recovery "Close bake recovery \$TODAY_ET"/, "the fallback counts a titled recovery run");
  assert.match(fb, /reason:\$reason/, "the fallback titles its own recovery");
  const { CLOSE_RECOVERY_PREFIX } = await import("../lib/collect-or-lose.mjs");
  assert.equal(CLOSE_RECOVERY_PREFIX, "Close bake recovery", "one title for both");
}

console.log("workflow schedule smoke: ok");
