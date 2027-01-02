#!/usr/bin/env node
// Offline checks for lib/sports-on-time.mjs (no network).
import assert from "node:assert/strict";
import { sportsDispatchPlan, latestSlotMs } from "../lib/sports-on-time.mjs";

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }
const at = (iso) => Date.parse(iso);
const byFile = (plan) => Object.fromEntries(plan.map((r) => [r.file, r]));

check("latest slot honors the grace window and rolls back a day", () => {
  const slots = [[13, 20], [22, 30]];
  assert.equal(latestSlotMs(at("2026-11-20T13:30:00Z"), slots, 20), at("2026-11-19T22:30:00Z"));
  assert.equal(latestSlotMs(at("2026-11-20T13:45:00Z"), slots, 20), at("2026-11-20T13:20:00Z"));
  assert.equal(latestSlotMs(at("2026-11-21T01:00:00Z"), slots, 20), at("2026-11-20T22:30:00Z"));
});

check("hourly jobs are due only inside their hours and when stale", () => {
  const now = at("2026-11-20T15:05:00Z");
  const p = byFile(sportsDispatchPlan({ nowMs: now, runs: {
    "sports-props.yml": ["2026-11-20T14:37:00Z"], // 28 min ago: fresh
    "nba-prop-research.yml": [], // 15 UTC is outside its hours
    "sports-data.yml": ["2026-11-20T14:00:00Z"],
  } }));
  assert.equal(p["sports-props.yml"].due, false);
  assert.equal(p["nba-prop-research.yml"].due, false);
  assert.equal(p["nba-prop-research.yml"].reason, "outside its hours");
  assert.equal(p["sports-data.yml"].due, false);
});

check("a late or missing props run is dispatched", () => {
  const now = at("2026-11-20T18:02:00Z");
  const p = byFile(sportsDispatchPlan({ nowMs: now, runs: {
    "sports-props.yml": ["2026-11-20T15:51:00Z", "bad-date"],
    "nba-prop-research.yml": null,
    "sports-data.yml": [],
  } }));
  assert.equal(p["sports-props.yml"].due, true);
  assert.match(p["sports-props.yml"].reason, /last run 131 min ago/);
  assert.equal(p["nba-prop-research.yml"].due, true);
  assert.equal(p["nba-prop-research.yml"].reason, "no recent run");
});

check("the data refresh slot is dispatched once until a run lands", () => {
  const now = at("2026-11-20T14:05:00Z");
  const missed = byFile(sportsDispatchPlan({ nowMs: now, runs: { "sports-data.yml": ["2026-11-19T22:41:00Z"] } }));
  assert.equal(missed["sports-data.yml"].due, true);
  assert.match(missed["sports-data.yml"].reason, /13:50 UTC slot/);
  const ran = byFile(sportsDispatchPlan({ nowMs: now, runs: { "sports-data.yml": ["2026-11-20T14:01:00Z"] } }));
  assert.equal(ran["sports-data.yml"].due, false);
  // 15 hours after the 22:30 slot nothing is due (window 12 h) before the next slot is ready.
  const stale = byFile(sportsDispatchPlan({ nowMs: at("2026-11-21T13:24:00Z"), runs: { "sports-data.yml": [] } }));
  assert.equal(stale["sports-data.yml"].due, false);
});

// The day's checks in order; each starts what is due, as the script does.
function playChecks(isos, before = {}) {
  const runs = { "sports-data.yml": [], "sports-props.yml": [], "nba-prop-research.yml": [], ...before };
  const started = {};
  for (const iso of isos) {
    for (const row of sportsDispatchPlan({ nowMs: at(iso), runs })) {
      if (!row.due) continue;
      runs[row.file] = [iso, ...runs[row.file]];
      (started[row.file] ||= []).push(iso);
    }
  }
  return started;
}

// The first props scan that knows last night's games: the newest refresh that
// was done (5 minutes) before the scan started found the box score file out.
function firstScanWithResults(started, fileOut) {
  const good = started["sports-data.yml"].map(at).filter((ms) => ms >= at(fileOut));
  return started["sports-props.yml"].find((iso) => good.some((ms) => ms + 5 * 60_000 <= at(iso)));
}
const hoursFrom = (day, first, n) => Array.from({ length: n }, (_, i) => `${day}T${first + i}:37:00Z`);
// The keeper's checks on a winter Saturday; the 8:30, 9:00, 10:00 and 11:00 AM ET builds on a winter Monday.
const SATURDAY = [hoursFrom("2027-01-02", 13, 10), { "sports-data.yml": ["2027-01-02T02:45:53Z"], "sports-props.yml": ["2027-01-02T09:34:13Z"] }];
const MONDAY = [["2027-01-04T13:30:10Z", "2027-01-04T14:00:15Z", "2027-01-04T15:00:15Z", "2027-01-04T16:00:15Z"],
  { "sports-data.yml": ["2027-01-04T02:45:53Z"], "sports-props.yml": ["2027-01-04T04:35:05Z"] }];

check("last night's results are refreshed before the day's first props scan", () => {
  const sat = playChecks(...SATURDAY), mon = playChecks(...MONDAY);
  assert.deepEqual(sat["sports-data.yml"], ["2027-01-02T13:37:00Z", "2027-01-02T14:37:00Z", "2027-01-02T22:37:00Z"], "twice in the morning, once in the evening");
  assert.deepEqual(mon["sports-data.yml"], ["2027-01-04T13:30:10Z", "2027-01-04T14:00:15Z"]);
  assert.equal(sat["sports-props.yml"].length, 9);
  assert.equal(firstScanWithResults(sat, "2027-01-02T12:27:00Z"), "2027-01-02T14:37:00Z", "9:37 AM ET, the day's first");
  assert.equal(firstScanWithResults(mon, "2027-01-04T12:27:00Z"), "2027-01-04T14:00:15Z", "9:00 AM ET, the day's first");
});

check("a box score file that comes after the first refresh costs one scan, not the morning", () => {
  assert.equal(firstScanWithResults(playChecks(...SATURDAY), "2027-01-02T14:00:00Z"), "2027-01-02T15:37:00Z");
  assert.equal(firstScanWithResults(playChecks(...MONDAY), "2027-01-04T13:45:00Z"), "2027-01-04T15:00:15Z");
});

check("a summer weekday keeps its one morning refresh", () => {
  const jul = playChecks(["2027-07-12T12:30:10Z", "2027-07-12T13:00:15Z", "2027-07-12T14:00:15Z", "2027-07-12T15:00:15Z"], { "sports-data.yml": ["2027-07-12T01:45:00Z"] });
  assert.deepEqual(jul["sports-data.yml"], ["2027-07-12T14:00:15Z"]);
});

check("a refresh that GitHub's own timer started is not repeated in its slot", () => {
  const day = playChecks(MONDAY[0], { "sports-data.yml": ["2027-01-04T13:22:00Z"] });
  assert.deepEqual(day["sports-data.yml"], ["2027-01-04T14:00:15Z"], "only the second slot is left");
  const late = playChecks(["2027-01-04T16:00:15Z"], { "sports-data.yml": ["2027-01-04T15:10:00Z"] });
  assert.equal(late["sports-data.yml"], undefined);
});

console.log(`${passed} passed`);
