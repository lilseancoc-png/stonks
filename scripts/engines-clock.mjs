// The engines clock runner (2026-12-07; lib/engines-clock.mjs,
// .github/workflows/engines-clock.yml). One run: work out the next engine
// slot, wait for it, dispatch its work, then start the next run.
//
// GitHub's own cron is minutes to hours late and cron-job.org's slots are the
// owner's to change, so the slot times come from the table in
// lib/engines-clock.mjs and every run re-reads it: a late start never shifts
// a slot, it just takes the next one.
//
// The repo is public, so the log prints slot times, fixed labels and HTTP
// statuses only. No market data, no account data, no token.
//
// Flags: --plan writes the plan to $GITHUB_OUTPUT and exits (no wait, no
// dispatch); --now <iso> pretends it is that moment (tests).

import { nextEngineSlot, slotTimeEt, MAX_WAIT_MIN } from "../lib/engines-clock.mjs";
import { startWorkflow } from "../lib/workflow-start.mjs";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };

const nowArg = value("--now") || process.env.ENGINES_CLOCK_NOW || null;
const nowMs = nowArg ? Date.parse(nowArg) : Date.now();
if (!Number.isFinite(nowMs)) { console.error("engines clock: --now is not a time"); process.exit(1); }

const WORKFLOWS = { build: "daily.yml", mirror: "webull-mirror.yml" };
const out = (line) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`); };

const slot = nextEngineSlot(nowMs);
if (!slot) {
  console.log(`Engines clock: nothing due within ${MAX_WAIT_MIN} minutes (weekend, market holiday, or the stretch the 10:00 ET build covers). Nothing started.`);
  out("due=false");
  process.exit(0);
}
const waitSec = Math.max(0, Math.round(slot.waitMs / 1000));
console.log(`Engines clock: next slot ${slot.date} ${slotTimeEt(slot.minute)} — ${slot.label} (${slot.what}), in ${Math.round(waitSec / 60)} min.`);
out("due=true");
out(`what=${slot.what}`);
out(`at=${slot.atIso}`);
out(`wait_seconds=${waitSec}`);
out(`label=${slot.label}`);
if (flag("--plan")) process.exit(0);

// --- Wait, then dispatch ----------------------------------------------------

const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const api = process.env.GITHUB_API_URL || "https://api.github.com";
const ref = process.env.GITHUB_REF_NAME || "main";
if (!repo || !token) { console.error("engines clock: no repository or token; nothing dispatched."); process.exit(1); }

// Asks again when GitHub fails to answer, after looking for a run that did
// start (lib/workflow-start.mjs).
const dispatch = async (workflow, inputs, opts = {}) =>
  (await startWorkflow({ repo, token, ref, api, workflow, inputs, label: "Engines clock", ...opts })).ok;

if (waitSec > 0) await new Promise((r) => setTimeout(r, waitSec * 1000));

const reason = `Engine build ${slotTimeEt(slot.minute)}`;
const ok = slot.what === "build"
  // An engine build: the full in-session build with its engine step, no Top
  // Picks, no swing desks, no Brief and no fresh narratives (daily.yml
  // routes engine_slot itself and skips a closed market). `once`: a second
  // build would run the engines and the news read again. Its title is `reason`.
  ? await dispatch(WORKFLOWS.build, { engine_slot: "true", reason }, { once: true, title: reason })
  // An extended-hours mirror pass: it works pending orders and prices every
  // open engine share trade off Webull's extended-hours or overnight book.
  : await dispatch(WORKFLOWS.mirror, { follow_ups: "2" });

// The chain: start the run that will take the next slot. Last, so a failed
// dispatch above still hands the day on, and a run cancelled by a newer clock
// run (the workflow cancels an older one) never leaves the chain doubled.
await dispatch("engines-clock.yml", {});

process.exit(ok ? 0 : 1);
