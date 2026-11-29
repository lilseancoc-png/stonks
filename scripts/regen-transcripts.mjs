#!/usr/bin/env node
// Standalone earnings-call transcript pass — discover new Motley Fool
// transcripts for the tracked universe and mint the AI briefs into
// data/earnings-calls.json + data/transcript-<SYM>.json WITHOUT running the
// full bake (no Yahoo, no other AI passes). Production runs at 09:00 ET
// (30 minutes before the open) and 19:00 ET (three hours after the close)
// via daily.yml; the full bake carries the index and skips AI summarization. Respects
// the same knobs as the bake: TRANSCRIPTS_PER_BUILD, TRANSCRIPT_PROBES_PER_BUILD,
// AI_TRANSCRIPT_MODEL / AI_TRANSCRIPT_THINK / AI_TRANSCRIPT_CHARS.
//
// Needs a hydrated local data/ (node scripts/sync-data.mjs pull) so the prior
// index + earnings-history store are present, and the selected provider's key for the
// summaries. Existing batches can finish with their original provider key. AI spend is recorded
// against the shared data/ai-usage.json budget like every other AI caller.
import { hasInsightKey } from "./insight-provider.mjs";
import {
  loadAiUsageState,
  writeAiUsageState,
  readEarningsEventsHistory,
  readPriorEarningsCalls,
  writeEarningsCallsFiles,
} from "./build.mjs";

const builtAtIso = new Date().toISOString();
await loadAiUsageState();
const prior = await readPriorEarningsCalls();
const earningsHxStore = await readEarningsEventsHistory();
console.log(
  `earnings-calls: prior index covers ${Object.keys(prior?.calls || {}).length} names; ` +
  `${hasInsightKey() ? "summarizing" : "no new summaries — collect any pending batch"}…`,
);
const info = await writeEarningsCallsFiles({ prior, earningsHxStore, builtAtIso });
await writeAiUsageState();
console.log(
  `earnings-calls: ${info.covered}/${info.universe} names covered, ${info.wrote} new ` +
  `summar${info.wrote === 1 ? "y" : "ies"}${info.keyless ? " (keyless)" : ""}, index ${(info.bytes / 1024).toFixed(1)} KB`,
);
