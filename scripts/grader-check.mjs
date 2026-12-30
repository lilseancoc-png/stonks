#!/usr/bin/env node
// Blind check of the Top Picks AI grader (docs/grader-check.md): the last step
// of a build in daily.yml. Every build adds the questions it asked the grader
// (GRADER_CHECK_CAPTURE, written by lib/grader-check.mjs) to the Owner-only
// data/grader-check.json; the build after the close also asks the four
// re-reads, inside the check's own $6 total and nightly limits. Report only.
//
// Reads its own file and the Owner Settings from the private store, because
// the build has already wiped and rewritten data/. Flag: --dry-run (no AI
// call, no write).
//
// The log prints counts, dollars and averages only (public Actions logs).
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { store } from "../lib/datastore.mjs";
import { OWNER_SETTINGS_KEY, applyOwnerSettingsToEnv } from "../lib/owner-settings.mjs";
import { etClock } from "../lib/us-equity-calendar.mjs";
import {
  GRADER_CHECK_KEY, GRADER_CHECK_CALL_TYPE, GRADER_CHECK_LIMITS, graderCheckOn, parseState, addCaptured,
  spentSoFar, roomToday, whyFinished, readingTime, rowDone, runReads, finishRun, logLines,
} from "../lib/grader-check.mjs";

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const dryRun = process.argv.includes("--dry-run");
const nowMs = Date.now();
const date = etClock(nowMs).date;
async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
function skip(why) {
  console.log(`grader-check: skipped (${why})`);
  process.exit(0);
}

const settingsRaw = await store.get(OWNER_SETTINGS_KEY);
applyOwnerSettingsToEnv(settingsRaw == null ? null : settingsRaw.toString("utf8"), process.env);
if (!graderCheckOn()) skip("switched off in Owner Settings");

// Throws when the file is there but unreadable: the step fails and nothing is
// spent or overwritten.
const priorRaw = await store.get(GRADER_CHECK_KEY);
const prior = parseState(priorRaw == null ? null : priorRaw.toString("utf8"));
if (prior.status === "done") skip(`finished: ${prior.finished || "done"}`);

const usage = await readJson(resolve(DATA_DIR, "ai-usage.json"));
const history = await readJson(resolve(DATA_DIR, "ai-cost-history.json"));
const spentUsd = spentSoFar(prior, usage, history);
const capturePath = String(process.env.GRADER_CHECK_CAPTURE || "").trim();
const capture = capturePath ? await readJson(capturePath) : null;
const waiting = prior.rows.length + (capture?.rows?.length || 0);
const readNow = waiting > 0 && readingTime(nowMs) && !whyFinished(prior, { spentUsd, date });
if (!capture?.rows?.length && !readNow && date <= GRADER_CHECK_LIMITS.endDate) skip("nothing new");

const build = await import("./build.mjs");
const { state, added } = addCaptured(prior, capture, { nowMs, model: build.AI_THESIS_MODEL });
let run = null;
let why = "the reads run after the close";
if (readNow) {
  const { createInsightClient, isClaudeModel } = await import("./insight-provider.mjs");
  await build.loadAiUsageState();
  const daySpentUsd = Math.max(build.aiUsdToday(), Number(usage?.etCost?.[date]?.usd) || 0);
  const checkTodayUsd = Number(usage?.etCost?.[date]?.types?.[GRADER_CHECK_CALL_TYPE]?.usd) || 0;
  const room = roomToday({ spentUsd, checkTodayUsd, daySpentUsd, guardUsd: build.aiUpgradeGuardFrom(process.env) });
  // Only questions the grader's current instructions would still ask: after a
  // change to them, "the identical question" would not be identical.
  const signature = build.thesisInstructionSignature();
  const rows = state.rows.filter((r) => !rowDone(r) && r.sig === signature);
  console.log(`grader-check: day's AI spend $${daySpentUsd.toFixed(2)}, tonight's limit $${room.toFixed(2)}, ${rows.length} question(s) to re-read`);
  if (!usage) why = "no AI cost ledger, so the day's spend is unknown";
  else if (!isClaudeModel(build.AI_THESIS_MODEL) || !String(process.env.ANTHROPIC_API_KEY || "").trim()) why = "the grader is not running on Claude";
  else if (!rows.length) why = "no question to re-read";
  else if (room < GRADER_CHECK_LIMITS.callUsd * 2) why = "no room under today's AI limit";
  else if (dryRun) why = "dry run";
  else {
    // Claude only, no backup model: another model's answer is another test.
    const ai = createInsightClient(Number(process.env.AI_HTTP_TIMEOUT_MS ?? 120_000), "claude");
    const ask = async ({ system, msg }) => {
      try {
        // Bulk tier: the first caller to stop when the day runs hot.
        await build.acquireAiSlot();
      } catch (err) {
        throw Object.assign(err, { stop: true });
      }
      let response;
      try {
        response = await ai.generateContent(build.thesisGraderRequest(build.AI_THESIS_MODEL, msg, system));
      } catch (err) {
        if (err?.accountLimit || err?.status === 401 || err?.status === 403) err.stop = true;
        throw err;
      }
      const used = response?.usageMetadata;
      build.recordAiUsage({ model: build.AI_THESIS_MODEL, callType: GRADER_CHECK_CALL_TYPE, usage: used });
      return { ...(build.parseThesisResponse(response?.text) || {}), usd: used?.estimatedUsd };
    };
    // Fails before the first read when the grader's instructions were reworded.
    try { run = await runReads(rows, { system: build.THESIS_SYSTEM, ask, roomUsd: room }); } catch (err) { why = String(err?.message || err).split("\n")[0]; }
    if (run?.asked) await build.writeAiUsageState();
  }
}
const next = finishRun(state, { date, nowMs, added, run, spentUsd, why });
for (const line of logLines(next)) console.log(line);
if (dryRun) process.exit(0);
await writeFile(resolve(DATA_DIR, GRADER_CHECK_KEY), JSON.stringify(next), "utf8");
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "written=true\n");
