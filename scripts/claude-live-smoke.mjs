// Paid smoke test with synthetic market, filing, and transcript inputs.
// Never hydrate or publish market data, and report only usage and pass/fail.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { createInsightClient, geminiFallbackEnabled, geminiFallbackModel, hasInsightKey, insightModel, INSIGHT_PROVIDER } from "./insight-provider.mjs";
import {
  generateAiTheses, generateBrief, parseTranscriptSummaryResponse, transcriptSummaryGenerateConfig,
} from "./build.mjs";
import { checkProxyFacts, extractProxyFacts, htmlToText, proxyUserMessage } from "../lib/corporate-structure/proxy.mjs";
import { buildTranscriptBatchRequests, extractBatchResponses } from "../lib/transcript-batch.mjs";
import { TECH_PROXY_HTML } from "./fixtures/corporate-structure.mjs";

assert.equal(INSIGHT_PROVIDER, "claude");
assert.ok(hasInsightKey(process.env, "claude"), "ANTHROPIC_API_KEY is missing");
const client = createInsightClient(90_000);
const haiku = insightModel();
const sonnet = insightModel(undefined, "analysis");
const writer = insightModel(undefined, "briefs");
const caller = insightModel(undefined, "calls");
const date = new Date().toISOString().slice(0, 10);

function reportUsage(label, model, usage) {
  assert.ok(usage?.promptTokenCount > 0, label + " did not return input usage");
  assert.ok(usage.candidatesTokenCount > 0, label + " did not return output usage");
  assert.ok(usage.estimatedUsd > 0, label + " did not return an estimated cost");
  console.log(`${label} passed (${model}, ${usage.totalTokenCount} tokens, estimated $${usage.estimatedUsd.toFixed(6)})`);
}

const brief = await generateBrief(client, "morning", date, {});
assert.equal(brief.model, writer);
assert.ok(brief.headline && brief.summary);
console.log("Morning brief passed");

if (process.argv.includes("--brief-fallback")) {
  assert.ok(geminiFallbackEnabled(), "AI_GEMINI_FALLBACK and GEMINI_API_KEY are required");
  const fetchProvider = globalThis.fetch;
  const hosts = [];
  try {
    globalThis.fetch = (url, options) => {
      const host = new URL(url).hostname;
      hosts.push(host);
      if (host === "api.anthropic.com") {
        return Promise.resolve(Response.json({ error: { type: "overloaded_error" } }, { status: 503 }));
      }
      assert.equal(host, "generativelanguage.googleapis.com");
      return fetchProvider(url, options);
    };
    const fallback = await generateBrief(client, "morning", date, {});
    assert.equal(fallback.model, geminiFallbackModel(writer));
    assert.deepEqual(hosts, [...(writer === sonnet ? [] : ["api.anthropic.com"]), "api.anthropic.com", "generativelanguage.googleapis.com"]);
    assert.ok(fallback.headline && fallback.summary);
    console.log("Gemini failover passed with a live " + fallback.model + " brief");
  } finally {
    globalThis.fetch = fetchProvider;
  }
  process.exit(0);
}


const filing = htmlToText(TECH_PROXY_HTML);
const proxy = await extractProxyFacts({
  message: proxyUserMessage({ company: "Example Tech", symbol: "EXMPL", form: "DEF 14A", filed: date, text: filing }),
  model: haiku,
  deps: { client, provider: "claude", maxAttempts: 1 },
});
const validated = checkProxyFacts(proxy.json, filing);
assert.ok(validated.facts.board.some(row => row.name === "Ada Example"), "Leadership extraction missed a named director");
reportUsage("Leadership", haiku, proxy.usage);

const research = await client.generateContent({
  model: haiku,
  contents: "Use web search now to look up the SEC's EDGAR company filings search. Give one sentence about its purpose with a citation to the SEC.",
  config: { tools: [{ googleSearch: {} }], maxOutputTokens: 1200, thinkingConfig: { thinkingBudget: 0 } },
});
assert.ok(research.text && research.candidates[0].groundingMetadata.groundingChunks.length, "Web search returned no cited research");
assert.ok(research.usageMetadata.searchQueries > 0, "Web search returned no paid search usage");
reportUsage("Grounded research", haiku, research.usageMetadata);

const pick = {
  sym: "EXMPL", side: "call", total: 9, drivers: [], timing: { state: "go" },
  data: { spot: 100, fundamentals: { name: "Example Tech" }, news: { sentiment: "neutral" } },
};
const grades = await generateAiTheses({ scored: [pick], regimeBand: "neutral" }, null);
const grade = grades.map["EXMPL:call"];
assert.ok(grade?.gradeReason && grade.entryVerdict && Number.isFinite(grade.score), "Top Picks produced no valid grade");
assert.equal(grade.model, sonnet);
console.log("Top Picks structured grade passed");

const items = [{ sym: "EXMPL" }];
const config = transcriptSummaryGenerateConfig();
const contents = [
  "Synthetic Example Tech Q3 earnings call.",
  "CFO: Revenue was $210 million, up 5% year over year. GAAP operating income was $32 million.",
  "CFO: We maintained our full-year revenue outlook of $820 million to $850 million.",
  "Analyst: Will higher freight costs change the outlook?",
  "CFO: The range already accounts for those costs. We still expect $35 million of full-year capex.",
].join("\n");
const inline = await client.generateContent({ model: caller, config, contents });
assert.ok(parseTranscriptSummaryResponse(inline).summary.headline);
reportUsage("Inline transcript", inline.fallbackModel || caller, inline.usageMetadata);
const src = buildTranscriptBatchRequests([{ sym: items[0].sym, userMessage: contents }], { config });
let batch = await client.batches.create({ model: caller, src });
assert.ok(batch.name, "Transcript batch submission returned no ID");
console.log("Transcript batch accepted (" + batch.name + ")");
const deadline = Date.now() + 7 * 60_000;
while (batch.state === "JOB_STATE_RUNNING" && Date.now() < deadline) {
  await sleep(10_000);
  batch = await client.batches.get({ name: batch.name, model: caller, items });
}
assert.equal(batch.state, "JOB_STATE_SUCCEEDED", "Transcript batch did not finish during the smoke test");
const [result] = extractBatchResponses(batch, items);
assert.ok(result.response, "Transcript batch failed: " + (result.error || "missing response"));
assert.ok(parseTranscriptSummaryResponse(result.response).summary.headline);
reportUsage("Transcript batch", caller, result.response.usageMetadata);
