#!/usr/bin/env node
// Offline checks for lib/sports-sunday.mjs and the weekend keeper workflow
// (no network, no clock).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { SPORTS_SUNDAY, KEEPER_DAYS, etWeekday, etHour, etDate, checksOfDay, nextCheckMs, keeperStart, seedKeeper, shouldHandOver, handOverAtMs } from "../lib/sports-sunday.mjs";
import { sportsDispatchPlan } from "../lib/sports-on-time.mjs";

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }
const at = (iso) => Date.parse(iso);

check("ET weekday follows New York time across DST", () => {
  assert.equal(etWeekday(at("2026-12-20T15:00:00Z")), 0, "Sunday afternoon");
  assert.equal(etWeekday(at("2026-12-21T03:00:00Z")), 0, "10 PM EST Sunday is still Sunday");
  assert.equal(etWeekday(at("2026-12-21T05:30:00Z")), 1, "12:30 AM EST Monday");
  assert.equal(etWeekday(at("2027-07-11T03:30:00Z")), 6, "11:30 PM EDT Saturday");
});

check("checks run hourly at :37 from 13:37 to 22:37 UTC", () => {
  const list = checksOfDay(at("2026-12-20T15:00:00Z"));
  assert.equal(list.length, 10);
  assert.equal(new Date(list[0]).toISOString(), "2026-12-20T13:37:00.000Z");
  assert.equal(new Date(list.at(-1)).toISOString(), "2026-12-20T22:37:00.000Z");
});

check("the next check allows a late start and steps past a done check", () => {
  assert.equal(nextCheckMs(at("2026-12-20T12:07:00Z")), at("2026-12-20T13:37:00Z"));
  assert.equal(nextCheckMs(at("2026-12-20T13:50:00Z")), at("2026-12-20T13:37:00Z"), "13 minutes late still runs");
  assert.equal(nextCheckMs(at("2026-12-20T14:10:00Z")), at("2026-12-20T14:37:00Z"), "33 minutes late waits for the next hour");
  assert.equal(nextCheckMs(at("2026-12-20T13:38:00Z"), SPORTS_SUNDAY, at("2026-12-20T13:37:00Z")), at("2026-12-20T14:37:00Z"));
  assert.equal(nextCheckMs(at("2026-12-20T22:40:00Z"), SPORTS_SUNDAY, at("2026-12-20T22:37:00Z")), null);
  assert.equal(nextCheckMs(at("2026-12-20T23:10:00Z")), null);
});

check("a start leg runs on Saturday and Sunday; no 'already up' check", () => {
  const now = at("2026-12-20T12:17:00Z");
  assert.equal(keeperStart({ nowMs: at("2026-12-21T15:00:00Z") }).go, false, "Monday");
  assert.equal(keeperStart({ nowMs: at("2026-12-18T15:00:00Z") }).go, false, "Friday");
  assert.equal(keeperStart({ nowMs: at("2026-12-18T23:50:00Z") }).go, false, "6:50 PM EST Friday");
  assert.equal(keeperStart({ nowMs: at("2026-12-19T15:00:00Z") }).go, true, "Saturday");
  assert.equal(keeperStart({ nowMs: at("2026-12-19T22:58:00Z") }).go, false, "5:58 PM EST Saturday: the day's checks are over");
  assert.deepEqual(keeperStart({ nowMs: at("2026-12-20T03:00:00Z") }), { go: true, reason: "keeper up for tomorrow's checks" }, "10 PM EST Saturday waits for Sunday");
  assert.equal(keeperStart({ nowMs: at("2026-12-19T03:35:00Z") }).go, true, "10:35 PM EST Friday waits for Saturday");
  assert.equal(keeperStart({ nowMs: at("2026-12-21T03:35:00Z") }).go, false, "10:35 PM EST Sunday: Monday is no keeper day");
  assert.equal(keeperStart({ nowMs: at("2027-07-10T02:35:00Z") }).go, true, "10:35 PM EDT Friday");
  assert.equal(keeperStart({ nowMs: at("2027-07-12T02:35:00Z") }).go, false, "10:35 PM EDT Sunday");
  assert.equal(keeperStart({ nowMs: at("2026-12-21T15:00:00Z"), force: true }).go, true, "forced");
  assert.equal(keeperStart({ nowMs: at("2026-12-22T00:30:00Z"), force: true }).go, false, "a forced run never waits for another day");
  assert.equal(keeperStart({ nowMs: now }).go, true, "Sunday");
  // The concurrency group runs one keeper at a time, so a run that starts is
  // the only one up. A late cron run that took the hand-over's place must
  // take over even if the API still lists the keeper that just ended.
  assert.equal(keeperStart({ nowMs: at("2026-12-20T18:38:00Z") }).go, true, "a late trigger in the hand-over's place takes over");
  assert.equal(keeperStart({ nowMs: at("2026-12-20T23:10:00Z") }).go, false, "after the last check");
  assert.equal(keeperStart({ nowMs: at("2026-12-21T00:30:00Z") }).go, false, "7:30 PM EST Sunday (Monday in UTC): no wait for Monday's checks");
  assert.equal(etDate(at("2026-12-21T00:30:00Z")), "2026-12-20");
  assert.equal(keeperStart({ nowMs: now, leg: "continue" }).go, true, "a hand-over stays up");
  assert.deepEqual(KEEPER_DAYS, [0, 6]);
});

check("late Friday and Saturday scans start the next day's keeper, whatever their minute", () => {
  const go = (iso) => seedKeeper({ nowMs: at(iso) }).go;
  assert.equal(etHour(at("2027-01-02T03:35:00Z")), 22);
  assert.equal(etHour(at("2027-01-02T05:10:00Z")), 0, "midnight is hour 0, not 24");
  // Today's timers (:05 and :35) and the ones LilSean moves them to (:20 and :50).
  for (const m of ["05", "20", "35", "50", "59"]) {
    assert.equal(go(`2027-01-02T03:${m}:00Z`), true, `10:${m} PM EST Friday`);
    assert.equal(go(`2027-01-03T03:${m}:00Z`), true, `10:${m} PM EST Saturday`);
    assert.equal(go(`2027-07-10T02:${m}:00Z`), true, `10:${m} PM EDT Friday`);
    for (const d of ["04", "05", "06", "07", "08"]) assert.equal(go(`2027-01-${d}T03:${m}:00Z`), false, `10:${m} PM EST Sunday to Thursday (UTC Jan ${d})`);
  }
  assert.equal(go("2027-01-02T04:37:00Z"), true, "11:37 PM EST Friday (GitHub's own timer)");
  assert.equal(go("2027-01-02T06:37:00Z"), true, "1:37 AM EST Saturday");
  assert.equal(go("2026-12-27T10:42:00Z"), true, "5:42 AM EST Sunday, the last scan before the Dec 27 gap");
  assert.equal(go("2027-01-02T02:50:00Z"), false, "9:50 PM EST Friday");
  assert.equal(go("2027-01-02T13:37:30Z"), true, "at the first check itself");
  assert.equal(go("2027-01-02T14:37:30Z"), false, "the keeper's own daytime scans start nothing");
  assert.equal(go("2027-01-02T19:05:00Z"), false, "Saturday afternoon");
  assert.equal(go("2027-01-02T23:20:00Z"), false, "6:20 PM EST Saturday");
  assert.equal(go("2027-01-04T06:37:00Z"), false, "1:37 AM EST Monday");
  assert.equal(go("2027-01-01T06:37:00Z"), false, "1:37 AM EST Friday");
});

// Plays the GitHub queue with a made-up clock: one keeper at a time, one
// waiting run (a newer one replaces it), hand-overs, and the on-time check's
// own 40-minute rule for the scans.
function playWeekend({ starts, untilMs, startDelayMs = 60_000, firstDiesAfterMs = null }) {
  const queue = starts.map((ms) => ({ ms, leg: "start" })).sort((a, b) => a.ms - b.ms);
  const checks = [], legs = [], scans = [];
  let waiting = null, freeAt = 0;
  const arrive = (upTo) => { while (queue.length && queue[0].ms <= upTo) waiting = queue.shift(); };
  for (;;) {
    if (!waiting) { if (!queue.length) break; waiting = queue.shift(); }
    const run = waiting; waiting = null;
    const startedMs = Math.max(run.ms, freeAt) + startDelayMs;
    if (startedMs > untilMs) break;
    let now = startedMs, lastDone = 0, handed = false;
    const s = keeperStart({ nowMs: now, leg: run.leg });
    if (s.go && firstDiesAfterMs != null && !legs.length) {
      now = startedMs + firstDiesAfterMs; // the runner is lost: no hand-over
      legs.push({ leg: run.leg, minutes: firstDiesAfterMs / 60_000 });
    } else if (s.go) {
      for (;;) {
        const next = nextCheckMs(now, SPORTS_SUNDAY, lastDone);
        if (next == null) break;
        if (shouldHandOver({ startedMs, nextMs: next })) { now = handOverAtMs({ nowMs: now, startedMs, nextMs: next }); handed = true; break; }
        now = Math.max(now, next);
        checks.push(next);
        const plan = sportsDispatchPlan({ nowMs: now, runs: { "sports-props.yml": scans.map((ms) => new Date(ms).toISOString()) } });
        if (plan.find((r) => r.file === "sports-props.yml").due) scans.push(now);
        lastDone = next; now += 30_000;
      }
      legs.push({ leg: run.leg, minutes: (now - startedMs) / 60_000 });
    }
    freeAt = now;
    arrive(now);
    if (handed) waiting = { ms: now, leg: "continue" };
  }
  return { checks, legs, scans };
}

check("one late Friday scan carries Saturday to its last check, with few runs", () => {
  for (const seed of ["2027-01-02T03:05:00Z", "2027-01-02T03:50:00Z", "2027-07-10T02:05:00Z"]) {
    const day = checksOfDay(at(seed));
    const { checks, legs, scans } = playWeekend({ starts: [at(seed)], untilMs: day.at(-1) + 3_600_000 });
    // A fresh run repeats the hour it took over in; the 40-minute rule makes
    // that repeat start nothing.
    assert.deepEqual([...new Set(checks)], day, `every check of the day (${seed})`);
    assert.ok(legs.length <= 5, `${legs.length} runs`);
    assert.ok(legs.every((l) => l.minutes < 345), "every run ends inside the job's 350 minutes");
    assert.equal(scans.length, 9, "one props scan an hour from 14:37 to 22:37 UTC");
  }
});

check("a second start (8:00 AM timer, GitHub's triggers) never scans twice", () => {
  const seeds = ["2027-01-02T03:20:00Z", "2027-01-02T03:50:00Z", "2027-01-03T03:20:00Z", "2027-01-03T03:50:00Z"].map(at);
  const eight = ["2027-01-02T13:00:00Z", "2027-01-03T13:00:00Z"].map(at);
  const github = [];
  for (const d of ["02", "03"]) for (let h = 12; h <= 16; h++) for (let m = 7; m < 60; m += 10) github.push(at(`2027-01-${d}T${h}:${String(m).padStart(2, "0")}:00Z`));
  const late = ["2027-01-02T17:37:00Z", "2027-01-02T22:39:00Z", "2027-01-03T17:58:00Z", "2027-01-03T22:41:00Z"].map(at);
  const both = [...checksOfDay(at("2027-01-02T15:00:00Z")), ...checksOfDay(at("2027-01-03T15:00:00Z"))];
  for (const starts of [seeds, [...seeds, ...eight], [...seeds, ...eight, ...github, ...late], [...eight, ...late]]) {
    const { checks, scans } = playWeekend({ starts, untilMs: at("2027-01-04T04:00:00Z") });
    for (const t of both) assert.ok(checks.includes(t), `${new Date(t).toISOString()} checked`);
    assert.equal(scans.length, 18, "nine scans a day, two days");
    for (let i = 1; i < scans.length; i++) assert.ok(scans[i] - scans[i - 1] >= 40 * 60_000, "never two scans within 40 minutes");
    assert.ok(scans.every((ms) => ms <= at("2027-01-03T23:05:00Z")), "nothing on Monday");
  }
});

check("a lost keeper or slow run starts still leave the 1 PM games covered", () => {
  const noon = at("2027-01-02T17:37:00Z"), untilMs = at("2027-01-02T23:30:00Z");
  const seeds = [at("2027-01-02T03:20:00Z"), at("2027-01-02T03:50:00Z")];
  const lost = playWeekend({ starts: seeds, untilMs, firstDiesAfterMs: 3_600_000 });
  assert.deepEqual([...new Set(lost.checks)], checksOfDay(noon), "the 10:50 PM spare takes over when the 10:20 PM keeper dies");
  assert.equal(lost.scans.length, 9);
  const slow = playWeekend({ starts: seeds, untilMs, startDelayMs: 2 * 3_600_000 });
  assert.ok(slow.checks.includes(noon), "each run starting two hours late");
});

check("hand-over comes before GitHub's 6-hour job limit", () => {
  const started = at("2026-12-20T12:07:00Z");
  assert.equal(shouldHandOver({ startedMs: started, nextMs: at("2026-12-20T17:37:00Z") }), false, "5h30m is inside the budget");
  assert.equal(shouldHandOver({ startedMs: started, nextMs: at("2026-12-20T18:37:00Z") }), true);
  assert.equal(shouldHandOver({ startedMs: started, nextMs: null }), false);
  assert.equal(handOverAtMs({ nowMs: at("2026-12-20T17:38:00Z"), startedMs: started, nextMs: at("2026-12-20T18:37:00Z") }), at("2026-12-20T17:38:00Z"), "in the daytime at once");
  const night = at("2026-12-20T03:50:00Z");
  assert.equal(handOverAtMs({ nowMs: night, startedMs: night, nextMs: at("2026-12-20T13:37:00Z") }), at("2026-12-20T09:20:00Z"), "overnight only after its own 5.5 hours");
  const wf = readFileSync(new URL("../.github/workflows/sports-sunday.yml", import.meta.url), "utf8");
  const timeout = Number(wf.match(/timeout-minutes: (\d+)/)?.[1]);
  assert.ok(timeout > SPORTS_SUNDAY.maxRunMinutes + 15 && timeout < 360, "job timeout sits between the budget and 6 hours");
  assert.match(wf, /cron: "[\d,]+ 12-16 \* \* 0,6"/, "Saturday and Sunday morning triggers");
  assert.match(wf, /group: stonks-sports-sunday/);
  assert.match(wf, /actions: write/);
  assert.match(wf, /scripts\/sports-on-time\.mjs/, "the sparse checkout carries the on-time check");
  const props = readFileSync(new URL("../.github/workflows/sports-props.yml", import.meta.url), "utf8");
  const seedJob = props.slice(props.indexOf("  weekend-keeper:"), props.indexOf("  picks:"));
  assert.match(seedJob, /SPORTS_SUNDAY_LEG: seed/);
  assert.match(seedJob, /continue-on-error: true/, "a fault here never fails the scan");
  assert.match(seedJob, /actions: write/);
  assert.doesNotMatch(seedJob, /secrets\./, "no secret in the job that may start runs");
  assert.doesNotMatch(props.slice(props.indexOf("  picks:")), /actions: write/, "the scan itself still can't start runs");
});

check("the script dry run prints a plan and dispatches nothing", () => {
  const out = spawnSync(process.execPath, [new URL("./sports-sunday.mjs", import.meta.url).pathname], {
    env: { PATH: process.env.PATH, GH_TOKEN: "x", GITHUB_REPOSITORY: "o/r", SPORTS_SUNDAY_DRY_RUN: "1", SPORTS_SUNDAY_LEG: "continue", SPORTS_SUNDAY_FORCE: "1", GITHUB_API_URL: "http://127.0.0.1:9" },
    encoding: "utf8", timeout: 30000,
  });
  assert.equal(out.status, 0);
  assert.match(out.stdout, /Sports Sunday keeper \(continue\)/);
  const off = spawnSync(process.execPath, [new URL("./sports-sunday.mjs", import.meta.url).pathname], { env: { PATH: process.env.PATH, SPORTS_SUNDAY: "off" }, encoding: "utf8", timeout: 30000 });
  assert.match(off.stdout, /off \(SPORTS_SUNDAY=off\)/);
});

// The real script against a stand-in for GitHub, with the clock moved.
async function runSeed(iso, extra = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { calls.push({ method: req.method, url: req.url, body }); res.writeHead(extra.httpStatus || 204); res.end(); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const clock = `data:text/javascript,const d=${at(iso)}-Date.now();const n=Date.now;Date.now=()=>n()+d;`;
  const child = spawn(process.execPath, ["--import", clock, new URL("./sports-sunday.mjs", import.meta.url).pathname], {
    env: { PATH: process.env.PATH, GH_TOKEN: "x", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, SPORTS_SUNDAY_LEG: "seed", ...extra.env },
  });
  let out = "";
  child.stdout.on("data", (c) => { out += c; }); child.stderr.on("data", (c) => { out += c; });
  const code = await new Promise((r) => child.on("close", r));
  server.close();
  return { code, out, calls };
}
{
  const fri = await runSeed("2027-01-02T03:50:00Z");
  assert.equal(fri.code, 0);
  assert.deepEqual(fri.calls, [{ method: "POST", url: "/repos/o/r/actions/workflows/sports-sunday.yml/dispatches", body: JSON.stringify({ ref: "main", inputs: { leg: "start" } }) }], "one start, nothing else");
  assert.match(fri.out, /started for the checks from 2027-01-02 13:37 UTC/);
  for (const iso of ["2027-01-01T03:50:00Z", "2027-01-02T17:37:00Z", "2027-01-04T03:50:00Z"]) assert.equal((await runSeed(iso)).calls.length, 0, `${iso} starts nothing`);
  assert.equal((await runSeed("2027-01-02T03:50:00Z", { env: { SPORTS_SUNDAY: "off" } })).calls.length, 0, "the off switch covers it");
  assert.equal((await runSeed("2027-01-02T03:50:00Z", { env: { SPORTS_SUNDAY_DRY_RUN: "1" } })).calls.length, 0, "a dry run sends nothing");
  const refused = await runSeed("2027-01-02T03:50:00Z", { httpStatus: 403 });
  assert.equal(refused.code, 0, "a refusal is a warning");
  assert.match(refused.out, /::warning::.*HTTP 403/);
  passed += 1;
  console.log("ok - the seed leg starts one keeper on a late Friday scan and nothing otherwise");
}

console.log(`${passed} checks passed`);
