// Pings the daily Webull data runner (api/auth/[action].js "webull-data")
// until today's work is done or 55 minutes pass. Run by
// .github/workflows/webull-data.yml after the close. The repo is public, so
// this prints only HTTP statuses, counts and fixed labels: never a ticker,
// price, contract or account detail. The bearer token is derived from
// R2_SECRET_ACCESS_KEY (lib/webull-data/trigger.mjs), like the mirror's.
//
// Env: R2_SECRET_ACCESS_KEY (required), WEBULL_DATA_URL (default the site),
// WEBULL_DATA_MINUTES (default 55, the most allowed),
// WEBULL_DATA_BACKFILL (0 / 1 / empty),
// EVENT_NAME + TRIGGER_SCHEDULE (the workflow's event and cron line, for the
// daylight-saving route), WEBULL_DATA_STRICT=1 (fail the job when the day
// did not finish or the runner kept failing).
//
// Since 2026-12-22 the runner can run right here on the GitHub runner
// (lib/webull-data/local.mjs): when WEBULL_APP_KEY / WEBULL_APP_SECRET (and
// the four R2_* store values) are set as Actions secrets, it probes Webull
// once and runs the same jobs under the same store lease, so a paused Vercel
// site no longer loses the day. If Webull refuses the runner, the Vercel
// pings below take over. WEBULL_DATA_RUNNER = auto (default) | github | vercel.
import { webullDataTriggerToken } from "../lib/webull-data/trigger.mjs";
import { sessionForDate, etClock } from "../lib/us-equity-calendar.mjs";
import { runnerMode, localKeys, hasStoreEnv, runnerSwitches, runnerOptions, probeWebull, refusedError, runLocalLoop } from "../lib/webull-data/local.mjs";

// The two UTC crons cover 16:40 ET in both daylight and standard time; only
// the one that matches today's offset runs. A late GitHub start keeps its
// routed slot (the cron line, not the runner's clock, decides). A market
// holiday or weekend skips.
export function routeRun({ eventName, schedule, nowMs = Date.now() }) {
  if (eventName !== "schedule") return { run: true, why: "manual run" };
  const hour = Number(String(schedule || "").trim().split(/\s+/)[1]);
  const etHour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(new Date(nowMs)));
  const utcHour = new Date(nowMs).getUTCHours();
  const offset = ((utcHour - etHour) + 24) % 24; // 4 in daylight time, 5 in standard
  const expected = offset === 4 ? 20 : offset === 5 ? 21 : null;
  if (expected == null) return { run: false, why: "unexpected New York offset" };
  if (hour !== expected) return { run: false, why: "companion UTC slot, no-op" };
  // The session the slot belongs to: today in ET, or yesterday when GitHub
  // started the run after midnight ET.
  const clock = etClock(nowMs);
  let date = clock.date;
  if (clock.minute < 6 * 60) { const d = new Date(date + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - 1); date = d.toISOString().slice(0, 10); }
  const s = sessionForDate(date);
  if (s && !s.open) return { run: false, why: "market closed today" };
  return { run: true, why: "scheduled after the close" };
}

// GitHub's cron runs this workflow hours late or not at all, so the 16:10 ET
// close bake (dispatched on time by cron-job.org) also dispatches it with
// WEBULL_DATA_WAIT=1. That lands about 16:20 ET; wait for 16:40 ET (40
// minutes after the close, past the 15-minute delay on Webull's option data)
// before the first ping. Bounded: 0 when that time has passed, the day is
// closed, or it is more than WAIT_LIMIT_MIN away. The scheduled run stays as
// a backup and finds the day already done.
export const WAIT_AFTER_CLOSE_MIN = 40;
export const WAIT_LIMIT_MIN = 45;
// How long the save may work once the wait is over. It was 50: the first full
// days on the GitHub runner (2026-12-28 and 29) took 48 to 49 minutes at
// Webull's call limit. The wait plus this must stay under the workflow step's
// own limit (webull-data-smoke checks that).
export const WINDOW_MIN = 55;
export const windowMinutes = (raw) => Math.max(1, Math.min(WINDOW_MIN, Number(raw) || WINDOW_MIN));
export function waitMinutes(nowMs = Date.now()) {
  const clock = etClock(nowMs), s = sessionForDate(clock.date);
  if (!s?.open) return 0;
  const left = s.closeMinute + WAIT_AFTER_CLOSE_MIN - clock.minute;
  return left > 0 && left <= WAIT_LIMIT_MIN ? left : 0;
}

// Every count a job records (webull-data-smoke checks this list against the
// jobs, so a new job's counts show in the log). Labels only, never a ticker.
export const LABELS = ["calls", "chain-contracts", "spot-missing", "snapshot-names", "snapshot-contracts", "snapshot-wide", "snapshot-stale", "snapshot-missing", "snapshot-empty",
  "expired-due", "expired-saved", "expired-already", "expired-gone", "backfill-none", "registry-writes",
  "flow-names", "flow-misses", "breadth-records", "backup-records", "closes-names", "closes-skipped", "closes-misses", "rate-limited", "errors", "misses", "bytes"];
const fmtCounts = (c = {}) => LABELS.filter((k) => c[k]).map((k) => `${k} ${Number(c[k]) || 0}`).join(", ") || "none";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The day's closing lines, the same for either path.
function report(label, { done, steps, last }) {
  const day = last?.day || {};
  console.log(`Webull data${label}: ${done ? "done" : "stopped before done"} after ${steps} ${label ? "steps" : "pings"}. Day ${last?.date || "?"} ${last?.phase || ""}: ${fmtCounts(day.counts)}; runner calls ${day.invocations ?? "?"}, runner time ${Math.round((day.msUsed || 0) / 1000)} s.`);
  const missLabels = Object.entries(day.misses || {}).map(([k, v]) => `${String(k).slice(0, 50)} ${Number(v) || 0}`).join(", ");
  if (missLabels) console.log(`Webull data${label}: misses (${missLabels}).`);
}

// Run the jobs on this machine. Returns the loop's outcome, or { handOver }
// when the Vercel path should do the day instead.
async function runOnRunner({ keys, deadline, backfill }) {
  const label = " (GitHub runner)";
  const [{ createStore }, { createWebullClient }, { runWebullData }, { WEBULL_DATA_JOBS }, settings] = await Promise.all([
    import("../lib/datastore.mjs"), import("../lib/webull-client.mjs"), import("../lib/webull-data/runner.mjs"),
    import("../lib/webull-data/jobs/index.mjs"), import("../lib/owner-settings.mjs")]);
  const store = createStore();
  if (typeof store.withLease !== "function") return { handOver: "this store has no lease" };
  let overrides = {};
  try { overrides = settings.runtimeEnvOverrides(await store.get(settings.OWNER_SETTINGS_KEY)); }
  catch { console.log(`Webull data${label}: could not read the saved Owner Settings; using the env switches.`); }
  const switches = runnerSwitches(WEBULL_DATA_JOBS, process.env, overrides);
  if (!switches.WEBULL_DATA) { console.log(`Webull data${label}: not run (runner off).`); return { done: true, steps: 0, failures: 0, last: null }; }
  const client = createWebullClient({ ...keys, timeoutMs: 10000 });
  // One cheap call first: a refusal here leaves the day's state untouched.
  let probe = null;
  for (let i = 0; i < 3; i++) {
    probe = await probeWebull(client);
    if (probe.ok || probe.refused) break;
    await sleep(10000);
  }
  if (!probe.ok) {
    console.log(`Webull data${label}: Webull ${probe.refused ? "refused" : "did not answer"} the first call (${probe.status ? `status ${probe.status}` : probe.code || "no status"}).`);
    return { handOver: probe.refused ? "Webull refused the GitHub runner" : "Webull did not answer the GitHub runner" };
  }
  console.log(`Webull data${label}: Webull answered; running the jobs here.`);
  const options = runnerOptions(process.env, backfill);
  return runLocalLoop({
    runStep: () => store.withLease("webull-data", (guard) => runWebullData({ client, store, jobs: WEBULL_DATA_JOBS, guard, options, switchOn: (k) => switches[k] !== false })),
    deadline, sleep, log: (m) => console.log(m), fmtCounts,
  });
}

async function pingVercel({ secret, url, deadline }) {
  const token = webullDataTriggerToken(secret);
  let pings = 0, failures = 0, last = null, done = false;
  while (Date.now() < deadline) {
    pings++;
    let res, body = null;
    try {
      res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(75000) });
      body = await res.json().catch(() => null);
    } catch (err) {
      failures++;
      console.log(`Webull data: ping ${pings} failed (${err?.name || "error"}).`);
      if (failures >= 5) break;
      await sleep(15000);
      continue;
    }
    if (!res.ok) {
      failures++;
      const why = body?.error ? `${String(body.error).slice(0, 40)}${body.code ? `, code ${String(body.code).slice(0, 40)}` : ""}${body.status ? `, status ${body.status}` : ""}${body.kind ? `, ${String(body.kind).slice(0, 30)}` : ""}` : "no body";
      console.log(`Webull data: ping ${pings} HTTP ${res.status} (${why}).`);
      if (failures >= 5) break;
      await sleep(20000);
      continue;
    }
    failures = 0;
    if (body?.ran === false && body?.more !== true) { console.log(`Webull data: not run (${String(body.reason || "unknown").slice(0, 60)}).`); done = true; break; }
    if (body?.ran) last = body;
    if (body?.ran && pings % 5 === 1) console.log(`Webull data: ping ${pings}, ${body.date || "?"} ${body.phase || ""}: ${fmtCounts(body.counts)}.`);
    if (body?.more === false) { done = true; break; }
    await sleep(Math.max(2000, Math.min(60000, Number(body?.waitMs) || 2000)));
  }
  return { done, steps: pings, failures, last };
}

async function main() {
  const route = routeRun({ eventName: process.env.EVENT_NAME || "workflow_dispatch", schedule: process.env.TRIGGER_SCHEDULE });
  console.log(`Webull data: ${route.why}.`);
  if (!route.run) return;
  const secret = process.env.R2_SECRET_ACCESS_KEY || "";
  const strict = process.env.WEBULL_DATA_STRICT === "1";
  if (!secret) { console.log("Webull data: no store secret, skipped."); if (strict) process.exitCode = 1; return; }
  const base = process.env.WEBULL_DATA_URL || "https://mingstreet.app/api/auth/webull-data";
  const backfill = ["0", "1"].includes(process.env.WEBULL_DATA_BACKFILL) ? process.env.WEBULL_DATA_BACKFILL : "";
  const url = backfill ? `${base}?backfill=${backfill}` : base;
  if (process.env.WEBULL_DATA_WAIT === "1") {
    const left = waitMinutes();
    if (left > 0) {
      console.log(`Webull data: waiting ${left} min for 40 minutes after the close.`);
      while (waitMinutes() > 0) await sleep(15000);
    }
  }
  const deadline = Date.now() + windowMinutes(process.env.WEBULL_DATA_MINUTES) * 60000;
  const mode = runnerMode();
  const keys = localKeys();
  if (mode !== "vercel" && keys && hasStoreEnv()) {
    let local;
    try { local = await runOnRunner({ keys, deadline, backfill }); }
    catch (err) {
      console.log(`Webull data (GitHub runner): could not start (${err?.name || "error"}${err?.code ? `, ${String(err.code).slice(0, 40)}` : ""}).`);
      local = { handOver: refusedError(err) ? "Webull refused the GitHub runner" : "the GitHub runner could not start" };
    }
    if (!local.handOver) {
      report(" (GitHub runner)", local);
      if (strict && (!local.done || local.failures)) process.exitCode = 1;
      return;
    }
    if (mode === "github") { console.log(`Webull data (GitHub runner): ${local.handOver}; WEBULL_DATA_RUNNER=github, so no Vercel fallback.`); if (strict) process.exitCode = 1; return; }
    console.log(`Webull data: ${local.handOver}; pinging the Vercel runner instead.`);
  } else if (mode === "github") {
    console.log("Webull data: WEBULL_DATA_RUNNER=github needs the Webull keys and the four R2 store values as secrets; skipped.");
    if (strict) process.exitCode = 1;
    return;
  } else if (mode !== "vercel") {
    console.log(`Webull data: ${keys ? "no full store login here" : "no Webull keys on this runner yet (Actions secrets WEBULL_APP_KEY and WEBULL_APP_SECRET)"}; pinging the Vercel runner.`);
  }
  const out = await pingVercel({ secret, url, deadline });
  report("", out);
  if (strict && (!out.done || out.failures)) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
