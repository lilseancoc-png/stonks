#!/usr/bin/env node
// Weekend game-day keeper (GitHub side). See lib/sports-sunday.mjs.
//
// Stays up on Saturday and Sunday and runs scripts/sports-on-time.mjs once an hour at :37
// UTC from 13:37 to 22:37, which dispatches only an overdue props scan, NBA
// research capture or data refresh. Hands over to a fresh run of
// sports-sunday.yml (leg "continue") before GitHub's 6-hour job limit.
//
// Leg "seed" (sports-props.yml, 2026-12-28) stays up for nothing: late on
// Friday and Saturday evening it starts the next day's keeper and ends.
//
// Never fails the job: every error is a warning and exit 0.
// Env: GH_TOKEN (or GITHUB_TOKEN), GITHUB_API_URL, GITHUB_REPOSITORY,
// (set by Actions). SPORTS_SUNDAY = on (default) | off.
// SPORTS_SUNDAY_LEG = start (default) | continue | seed. SPORTS_SUNDAY_FORCE=1 runs
// on any weekday (manual test). SPORTS_SUNDAY_DRY_RUN=1 prints the plan,
// sleeps nothing and dispatches nothing. SPORTS_ON_TIME_REF = branch to
// dispatch (default main). No AI, no market data, no sportsbook call here.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SPORTS_SUNDAY, handOverAtMs, keeperStart, nextCheckMs, seedKeeper, shouldHandOver } from "../lib/sports-sunday.mjs";

const env = process.env;
const api = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, "");
const repo = env.GITHUB_REPOSITORY || "";
const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
const legAsked = String(env.SPORTS_SUNDAY_LEG || "start").trim();
const leg = ["continue", "seed"].includes(legAsked) ? legAsked : "start";
const force = env.SPORTS_SUNDAY_FORCE === "1";
const dryRun = env.SPORTS_SUNDAY_DRY_RUN === "1";
const ref = env.SPORTS_ON_TIME_REF || "main";
const off = /^(?:0|false|off)$/i.test(String(env.SPORTS_SUNDAY ?? "on").trim());
const onTimeScript = fileURLToPath(new URL("./sports-on-time.mjs", import.meta.url));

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

// Sleeps in short steps and re-reads the clock, so an all-night wait can't drift.
async function sleepUntil(ms) {
  for (let left = ms - Date.now(); left > 0; left = ms - Date.now()) await new Promise((r) => setTimeout(r, Math.min(left, 10 * 60 * 1000)));
}
const startKeeper = (inputs) => gh(`/repos/${repo}/actions/workflows/sports-sunday.yml/dispatches`, { method: "POST", body: JSON.stringify({ ref, inputs }) });
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);

function runOnTimeCheck() {
  const out = spawnSync(process.execPath, [onTimeScript], { env: process.env, encoding: "utf8", timeout: 120000 });
  const text = `${out.stdout || ""}${out.stderr || ""}`.trim();
  if (text) console.log(text);
  if (out.error) console.log(`::warning::Sports Sunday keeper: on-time check did not run (${out.error.message}).`);
}

async function main() {
  if (off) { console.log("Sports Sunday keeper: off (SPORTS_SUNDAY=off)."); return; }
  if (!repo || !token) { console.log("::warning::Sports Sunday keeper: no GitHub token or repository; skipped."); return; }
  const startedMs = Date.now();

  if (leg === "seed") {
    const seed = seedKeeper({ nowMs: startedMs });
    if (!seed.go) { console.log(`Sports weekend keeper: not started from this scan (${seed.reason}).`); return; }
    if (dryRun) { console.log(`Sports weekend keeper: would start ${seed.reason}; dry run, nothing sent.`); return; }
    try {
      await startKeeper({ leg: "start" });
      console.log(`Sports weekend keeper: started ${seed.reason}.`);
    } catch (err) {
      console.log(`::warning::Sports weekend keeper: could not be started from this scan (${err.message}); the morning triggers are the backup.`);
    }
    return;
  }

  const start = keeperStart({ nowMs: startedMs, leg, force });
  console.log(`Sports Sunday keeper (${leg}): ${start.go ? "up" : "not needed"} (${start.reason}).`);
  if (!start.go) return;

  let lastDone = 0;
  for (;;) {
    const now = Date.now();
    const next = nextCheckMs(now, SPORTS_SUNDAY, lastDone);
    if (next == null) { console.log("Sports Sunday keeper: the day's checks are done."); return; }
    if (shouldHandOver({ startedMs, nextMs: next })) {
      if (dryRun) { console.log(`Next check ${hhmm(next)} UTC is past this run's ${SPORTS_SUNDAY.maxRunMinutes} minutes; dry run, no hand-over.`); return; }
      const handOver = handOverAtMs({ nowMs: now, startedMs, nextMs: next });
      if (handOver > now) { console.log(`Next check ${hhmm(next)} UTC; waiting until ${hhmm(handOver)} UTC to hand over.`); await sleepUntil(handOver); }
      try {
        await startKeeper({ leg: "continue", force: force ? "1" : "0" });
        console.log(`Sports Sunday keeper: handed over to a fresh run for the ${hhmm(next)} UTC check onward.`);
      } catch (err) {
        console.log(`::warning::Sports Sunday keeper: hand-over failed (${err.message}); later checks rely on the crons and cron-job.org.`);
      }
      return;
    }
    if (dryRun) { console.log(`Next check ${hhmm(next)} UTC; dry run, not waiting.`); return; }
    if (next > now) { console.log(`Waiting for the ${hhmm(next)} UTC check.`); await sleepUntil(next); }
    console.log(`Check at ${hhmm(Date.now())} UTC:`);
    runOnTimeCheck();
    lastDone = next;
  }
}

main().catch((err) => console.log(`::warning::Sports Sunday keeper failed: ${err.message}`));
