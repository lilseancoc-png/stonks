#!/usr/bin/env node
// Nightly AI analyst (docs/nightly-analyst.md): one Sonnet run with code
// execution over the day's records, after the 19:00 ET transcript pass in
// daily.yml. Writes the Owner-only data/nightly-analyst.json and books its
// AI spend in data/ai-usage.json like every other AI caller. Report only.
//
// Needs a hydrated data/ (the transcripts job pulls the store first).
// Flags: --force (skip the time, trading-day and once-a-night checks; never
// the switch, the key or the cap), --dry-run (build the pack, print its
// counts and size, no AI call, no write).
//
// The log prints counts, states and the cost only, never the note's words:
// Actions logs on this repo are public.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANALYST_KEY, ANALYST_CALL_TYPE, analystSettings, analystDecision, buildDayPack,
  runAnalyst, mergeAnalystFile, parseAnalystFile, nightlyCap,
} from "../lib/nightly-analyst.mjs";

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const args = new Set(process.argv.slice(2));
const force = args.has("--force");
const dryRun = args.has("--dry-run");

async function readJson(key) {
  try { return JSON.parse(await readFile(resolve(DATA_DIR, key), "utf8")); } catch { return null; }
}
async function setOutput(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  await appendFile(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

const nowMs = Date.now();
const settings = analystSettings(process.env);
const prior = parseAnalystFile(await readJson(ANALYST_KEY));
const decision = analystDecision({ nowMs, prior, settings: dryRun ? { ...settings, on: true, provider: "claude", hasKey: true } : settings, force: force || dryRun });
if (!decision.run) {
  if (decision.stampOff) {
    await writeFile(resolve(DATA_DIR, ANALYST_KEY), JSON.stringify(mergeAnalystFile(prior, { status: "off", why: decision.why }, { date: decision.date, nowMs })), "utf8");
    await setOutput("written", "true");
  }
  console.log(`nightly-analyst: skipped (${decision.why})`);
  process.exit(0);
}

const files = {
  engines: await readJson("engines-record.json"),
  picks: await readJson("picks-accuracy.json"),
  signals: await readJson("unified-signal-record.json"),
  webull: await readJson("webull-paper-ledger.json"),
  health: await readJson("source-health.json"),
  brief: await readJson("owner-market-brief.json"),
  costs: await readJson("ai-cost-history.json"),
  usage: await readJson("ai-usage.json"),
  heatmap: await readJson("heatmap.json"),
};
const { pack, counts } = buildDayPack(files, { nowMs });
const bytes = Buffer.byteLength(JSON.stringify(pack));
const countLine = Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ");
console.log(`nightly-analyst: day pack ${decision.date}, ${(bytes / 1024).toFixed(1)} KB; ${countLine}`);
if (dryRun) process.exit(0);

let run;
let spent = false;
if (!pack.engines && !pack.topPicks) {
  run = { status: "failed", usd: 0, turns: 0, why: "the engine and Top Picks records were not there" };
} else {
  const build = await import("./build.mjs");
  const { claudeUsage } = await import("./insight-provider.mjs");
  await build.loadAiUsageState();
  const room = nightlyCap({ maxUsd: settings.maxUsd, budgetUsd: build.aiUsdCapFrom(process.env), usage: files.usage, date: decision.date });
  console.log(`nightly-analyst: day's AI spend $${room.spentUsd.toFixed(2)} of $${room.budgetUsd.toFixed(2)}, tonight's cap $${room.capUsd.toFixed(2)}`);
  run = !room.ok ? { status: "over-cap", usd: 0, turns: 0, why: "the day's AI budget was used up" } : await runAnalyst(pack, {
    apiKey: String(process.env.ANTHROPIC_API_KEY || "").trim(),
    workspaceId: String(process.env.ANTHROPIC_WORKSPACE_ID || "").trim() || undefined,
    model: settings.model,
    maxUsd: room.capUsd,
    usageOf: (model, usage) => claudeUsage(model, usage, false),
    // The site's daily AI budget: bulk tier, so the analyst is the first
    // caller to stop when the day runs hot and never takes the headroom kept
    // for the narratives and Briefs.
    beforeCall: () => build.acquireAiSlot(),
    onUsage: (model, usage) => {
      spent = true;
      build.recordAiUsage({ model, callType: ANALYST_CALL_TYPE, usage: { ...usage, usable: true } });
    },
  });
  if (spent) await build.writeAiUsageState();
}

const merged = mergeAnalystFile(prior, run, { date: decision.date, nowMs, model: settings.model, counts });
await writeFile(resolve(DATA_DIR, ANALYST_KEY), JSON.stringify(merged), "utf8");
await setOutput("written", "true");
if (spent) await setOutput("spent", "true");
const note = run.status === "ok" ? merged.notes[0] : null;
console.log(
  `nightly-analyst: ${run.status}, ${run.turns || 0} request(s), ${run.codeRuns || 0} code run(s), ` +
  `$${(Number(run.usd) || 0).toFixed(4)}` +
  (note ? `, ${note.findings.length} finding(s), ${note.charts.length} chart(s)` : "") +
  (run.status === "ok" ? "" : `; ${run.why}`) +
  (run.fileDeleted == null ? "" : run.fileDeleted ? "; uploaded file deleted" : "; uploaded file NOT deleted, it expires within the hour") +
  (!run.filesMade ? "" : `; ${run.filesMadeDeleted} of ${run.filesMade} file(s) Claude made deleted` + (run.filesMadeDeleted < run.filesMade ? ", the rest stay in our Anthropic Files storage until deleted by hand" : "")),
);
