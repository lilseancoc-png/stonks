#!/usr/bin/env node
// Fuller news text: the one-time test (lib/news-text-test.mjs,
// docs/news-text-test.md). A step of the 19:00 ET transcripts job in
// daily.yml: each night it reads a few hundred saved story slates twice
// (headline only, then with the text) inside the test's own limits, and on
// the night it ends it scores both reads with the news read score's rule.
//
// Reads the Alpaca day files and its own state straight from the private
// store (the transcripts job hydrates neither), the price series from the
// hydrated data/<SYM>.json, the Owner Settings through the preload, and the
// AI cost ledger from data/. Writes only its raw state record and, through
// recordAiUsage, data/ai-usage.json (pushed by the next step).
//
// Flags: --dry-run (no AI call, no write), --any-hour (skip the 19:00 ET
// check, for a hand run). The log prints counts, dollars and shares only.
import { readFile, appendFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { store } from "../lib/datastore.mjs";
import { etClock } from "../lib/us-equity-calendar.mjs";
import { newsDayKey } from "../lib/alpaca/news.mjs";
import { seriesFromChains } from "../lib/grade-research.mjs";
import { buildCachedRequest } from "../lib/ai-prompt-cache.mjs";
import {
  NEWS_TEXT_TEST_KEY, NEWS_TEXT_TEST_CALL_TYPE, TEXT_TEST, TEXT_TEST_SYSTEM, TEXT_TEST_SCHEMA, newsTextTestOn,
  parseState, buildSlates, pendingSlates, spentSoFar, roomTonight, whyFinished, runReads, scoreTest, finishNight, logLines,
} from "../lib/news-text-test.mjs";

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "data");
const dryRun = process.argv.includes("--dry-run");
const anyHour = process.argv.includes("--any-hour");
const nowMs = Date.now();
const { date, minute } = etClock(nowMs);
const say = (line) => console.log(line);
function skip(why) {
  say(`news-text-test: skipped (${why})`);
  process.exit(0);
}
async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
function datesBetween(from, to) {
  const out = [];
  for (let ms = Date.parse(`${from}T12:00:00Z`); ; ms += 86400000) {
    const d = new Date(ms).toISOString().slice(0, 10);
    if (d > to) break;
    out.push(d);
  }
  return out;
}
async function writeState(next) {
  if (dryRun) return;
  await store.rawPut(NEWS_TEXT_TEST_KEY, Buffer.from(JSON.stringify(next)));
}

if (!newsTextTestOn()) skip("switched off in Owner Settings");
if (!anyHour && minute < TEXT_TEST.earliestMinute) skip("it reads on the 19:00 ET job only");

// Throws when the record is there but will not read: the step fails and
// nothing is spent or overwritten.
const raw = await store.rawGet(NEWS_TEXT_TEST_KEY);
const state = parseState(raw == null ? null : raw.toString("utf8"));
if (state.status === "done") {
  for (const line of logLines(state)) say(line);
  skip(`finished: ${state.finished}`);
}

const build = await import("./build.mjs");
const SECTORS = build.SECTORS;
// Price series of every covered stock (the residual move takes the market and
// the sector out, so the cross-section needs them all) and SPY.
const chains = {};
for (const sym of Object.keys(SECTORS)) {
  const j = await readJson(resolve(DATA_DIR, `${sym}.json`));
  if (j?.priceSeries) chains[sym] = { priceSeries: j.priceSeries };
}
const series = seriesFromChains(chains);
if (!series.SPY) skip("no SPY prices on disk");
const symbols = new Set(Object.keys(series).filter((s) => s !== "SPY" && SECTORS[s] !== "ETF"));

const dates = datesBetween(TEXT_TEST.from, TEXT_TEST.to);
let missing = 0;
// Each day file is cut down to the stories on stocks in the test, with only
// the fields the slates read, as it arrives (the whole run would otherwise
// hold every saved story in memory).
const KEEP = ["id", "t", "h", "s", "body", "src", "url", "sym", "role"];
const docs = (await mapLimit(dates, 8, async (d) => {
  const b = await store.get(newsDayKey(d));
  if (b == null) { missing++; return null; }
  let doc;
  try { doc = JSON.parse(b.toString("utf8")); } catch { missing++; return null; }
  const articles = (Array.isArray(doc?.articles) ? doc.articles : [])
    .filter((a) => Array.isArray(a?.sym) && a.sym.some((s) => symbols.has(s)))
    .map((a) => Object.fromEntries(KEEP.filter((k) => a[k] != null).map((k) => [k, a[k]])));
  return { articles };
})).filter(Boolean);
const { slates, found, stories } = buildSlates(docs, { spy: series.SPY, symbols });
say(`news-text-test: ${docs.length} story days (${missing} missing), ${stories} stories, ${found} slates found, ${slates.length} in the test`);
if (!slates.length) skip("no slates");

const usage = await readJson(resolve(DATA_DIR, "ai-usage.json"));
const history = await readJson(resolve(DATA_DIR, "ai-cost-history.json"));
const spentUsd = spentSoFar(state, usage, history);
let pending = pendingSlates(state, slates);
let finished = whyFinished(state, { spentUsd, date, pending: pending.length });
let run = null, why = null;

if (!finished) {
  const { createInsightClient, insightModel, isClaudeModel } = await import("./insight-provider.mjs");
  // The live news read's own model and thinking (fixed when the test starts).
  const model = insightModel(process.env.AI_TICKER_MODEL || "gemini-3.1-flash-lite", "fast");
  if (!state.config) state.config = { model, think: build.aiUpgradeSwitchOn("news"), perCall: TEXT_TEST.perCall, from: TEXT_TEST.from, to: TEXT_TEST.to };
  await build.loadAiUsageState();
  const daySpentUsd = Math.max(build.aiUsdToday(), Number(usage?.etCost?.[date]?.usd) || 0);
  const room = roomTonight({ spentUsd, daySpentUsd, guardUsd: build.aiUpgradeGuardFrom(process.env) });
  say(`news-text-test: day's AI spend $${daySpentUsd.toFixed(2)}, tonight's limit $${room.toFixed(2)}, ${pending.length} slates left`);
  if (!usage) why = "no AI cost ledger, so the day's spend is unknown";
  else if (!isClaudeModel(model) || !String(process.env.ANTHROPIC_API_KEY || "").trim()) why = "the news read is not running on Claude";
  else if (model !== state.config.model) { why = "the news read's model changed"; finished = "the news read's model changed"; }
  else if (!room) why = daySpentUsd >= TEXT_TEST.busyUsd ? "the day's AI spend is already high" : "no room under the AI limits";
  else if (dryRun) why = "dry run";
  else {
    // Claude only, no backup model: another model's answer is another test.
    const ai = createInsightClient(Number(process.env.AI_HTTP_TIMEOUT_MS ?? 120_000), "claude");
    const think = !!state.config.think;
    let marked = false;
    const ask = async ({ message }) => {
      try {
        // Bulk tier: the first caller to stop when the day runs hot.
        await build.acquireAiSlot();
      } catch (err) {
        throw Object.assign(err, { stop: true });
      }
      let response;
      try {
        response = await ai.generateContent(buildCachedRequest({
          model, prompt: TEXT_TEST_SYSTEM, message, cacheSystem: true,
          config: {
            maxOutputTokens: 6000 + (think ? 10_000 : 0),
            responseMimeType: "application/json",
            responseSchema: TEXT_TEST_SCHEMA,
            thinkingConfig: { thinkingBudget: think ? 1024 : 0 },
          },
        }));
      } catch (err) {
        if (err?.accountLimit || err?.status === 401 || err?.status === 403) err.stop = true;
        throw err;
      }
      const used = response?.usageMetadata;
      // Marked first: the ledger push runs whenever a paid call came back.
      if (!marked && process.env.GITHUB_OUTPUT) { marked = true; await appendFile(process.env.GITHUB_OUTPUT, "spent=true\n"); }
      // A ledger error never throws a paid answer away.
      try { build.recordAiUsage({ model, callType: NEWS_TEXT_TEST_CALL_TYPE, usage: used }); } catch (err) { console.warn(`news-text-test: cost not booked (${String(err?.message || err).split("\n")[0].slice(0, 80)})`); }
      return { text: response?.text, usd: Number(used?.estimatedUsd) || 0 };
    };
    // Saved every few batches, so a step cut short keeps what it read and paid.
    const onCheckpoint = async (r) => {
      await build.writeAiUsageState();
      await writeState({ ...state, spentUsd: Math.round((spentUsd + r.usd) * 10000) / 10000 });
    };
    run = await runReads(state, pending, { ask, roomUsd: room, deadlineMs: nowMs + TEXT_TEST.runMs, onCheckpoint });
    if (run.calls) await build.writeAiUsageState();
    pending = pendingSlates(state, slates);
    finished = whyFinished(state, { spentUsd: spentUsd + run.usd, date, pending: pending.length, afterRun: true });
  }
}

const result = finished ? scoreTest(state, { series, sectors: SECTORS }) : null;
const next = finishNight(state, { date, nowMs, run, spentUsd, why, pending: pending.length, found, finished, result });
for (const line of logLines(next)) say(line);
await writeState(next);
