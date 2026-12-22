#!/usr/bin/env node
// Offline checks for lib/sports-sunday.mjs and the weekend keeper workflow
// (no network, no clock).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { SPORTS_SUNDAY, KEEPER_DAYS, etWeekday, etDate, checksOfDay, nextCheckMs, keeperStart, shouldHandOver } from "../lib/sports-sunday.mjs";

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
  assert.equal(keeperStart({ nowMs: at("2026-12-19T15:00:00Z") }).go, true, "Saturday");
  assert.equal(keeperStart({ nowMs: at("2026-12-20T03:00:00Z") }).go, false, "10 PM EST Saturday: the day's checks are over");
  assert.equal(keeperStart({ nowMs: at("2026-12-21T15:00:00Z"), force: true }).go, true, "forced");
  assert.equal(keeperStart({ nowMs: now }).go, true, "Sunday");
  // The concurrency group runs one keeper at a time, so a run that starts is
  // the only one up. A late cron run that took the hand-over's place must
  // take over even if the API still lists the keeper that just ended.
  assert.equal(keeperStart({ nowMs: at("2026-12-20T18:38:00Z"), runs: [{ id: 4, status: "in_progress" }] }).go, true, "a late trigger in the hand-over's place takes over");
  assert.equal(keeperStart({ nowMs: at("2026-12-20T23:10:00Z") }).go, false, "after the last check");
  assert.equal(keeperStart({ nowMs: at("2026-12-21T00:30:00Z") }).go, false, "7:30 PM EST Sunday (Monday in UTC): no wait for Monday's checks");
  assert.equal(etDate(at("2026-12-21T00:30:00Z")), "2026-12-20");
  assert.equal(keeperStart({ nowMs: now, leg: "continue" }).go, true, "a hand-over stays up");
  assert.deepEqual(KEEPER_DAYS, [0, 6]);
});

check("hand-over comes before GitHub's 6-hour job limit", () => {
  const started = at("2026-12-20T12:07:00Z");
  assert.equal(shouldHandOver({ startedMs: started, nextMs: at("2026-12-20T17:37:00Z") }), false, "5h30m is inside the budget");
  assert.equal(shouldHandOver({ startedMs: started, nextMs: at("2026-12-20T18:37:00Z") }), true);
  assert.equal(shouldHandOver({ startedMs: started, nextMs: null }), false);
  const wf = readFileSync(new URL("../.github/workflows/sports-sunday.yml", import.meta.url), "utf8");
  const timeout = Number(wf.match(/timeout-minutes: (\d+)/)?.[1]);
  assert.ok(timeout > SPORTS_SUNDAY.maxRunMinutes + 15 && timeout < 360, "job timeout sits between the budget and 6 hours");
  assert.match(wf, /cron: "[\d,]+ 12-16 \* \* 0,6"/, "Saturday and Sunday morning triggers");
  assert.match(wf, /group: stonks-sports-sunday/);
  assert.match(wf, /actions: write/);
  assert.match(wf, /scripts\/sports-on-time\.mjs/, "the sparse checkout carries the on-time check");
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

console.log(`${passed} checks passed`);
