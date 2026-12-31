// Offline request/response contract checks. Both transports use synthetic keys
// and the fetch stub below; the build's usage ledger is only updated in memory.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

delete process.env.AI_GEMINI_FALLBACK;
process.env.AI_PROVIDER = "  ";
delete process.env.GEMINI_API_KEY;
process.env.ANTHROPIC_API_KEY = "fixture-claude";
const gemini = await import("./insight-provider.mjs?default");
assert.equal(gemini.INSIGHT_PROVIDER, "gemini");
assert.equal(gemini.hasInsightKey(), false);
assert.equal(gemini.insightModel("gemini-fixture", "analysis"), "gemini-fixture");

let request, reply;
globalThis.fetch = async (url, options) => {
  request = { url: String(url), headers: new Headers(options.headers), method: options.method, body: options.body ? JSON.parse(options.body) : null };
  return reply.clone();
};
process.env.GEMINI_API_KEY = "fixture-google";
reply = Response.json({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] });
const googleResult = await gemini.createInsightClient(5000).generateContent({ model: "gemini-fixture", contents: "fixture", cacheSystem: true });
assert.equal(googleResult.text, "ok");
assert.doesNotMatch(JSON.stringify(request.body), /cacheSystem|cache_control/, "the Claude cache mark never reaches Gemini");
assert.equal(new URL(request.url).hostname, "generativelanguage.googleapis.com");
assert.equal(request.headers.has("authorization"), false);

process.env.AI_PROVIDER = "claude";
process.env.AI_BRIEF_MODEL = "gemini-fixture";
process.env.AI_TRANSCRIPT_THINK = "512";
process.env.CLAUDE_RPM = "600"; // one slot every 100 ms, so the pacing check is quick
delete process.env.AI_CLAUDE_PACING; // on by default; build.mjs reads it once
process.env.ANTHROPIC_WORKSPACE_ID = " workspace-fixture ";
delete process.env.ANTHROPIC_API_KEY;
const { claudePacingOn, claudeRateLimitWaitMs, createInsightClient, geminiFallbackModel, hasInsightKey, insightModel } = await import("./insight-provider.mjs");
assert.equal(hasInsightKey(), false, "Google credentials cannot activate Claude");
assert.throws(() => createInsightClient(5000), /ANTHROPIC_API_KEY/);
process.env.ANTHROPIC_API_KEY = " fixture-claude ";
const client = createInsightClient(5000);
const {
  STORY_MODEL_VERSION, acquireAiSlot, aiGraderMode, aiModelForAttempt, aiUpgradeGuardFrom, aiUpgradeOn, computeAiHealthReport, estimateAiBucketCost, generateBrief,
  lastNewsReadBlock, storyModelVersion, transcriptSummaryGenerateConfig, updateEarningsCallsData, writeupModelNow, writeupsExtraUsdFrom,
} = await import("./build.mjs");
const { applyOwnerSettingsToEnv, ownerSettingDef } = await import("../lib/owner-settings.mjs");
const { compactClosedForArchive } = await import("../lib/track-record-fills.mjs");
const { extractProxyFacts } = await import("../lib/corporate-structure/proxy.mjs");
const { buildTranscriptBatchRequests, extractBatchResponses, pendingBatchRecord } = await import("../lib/transcript-batch.mjs");
const fast = insightModel("gemini-fixture");
const analysis = insightModel("gemini-fixture", "analysis");
assert.equal(fast, "claude-haiku-5-5");
assert.equal(analysis, "claude-sonnet-5-5");
// The Briefs use Sonnet 5.6 since 2026-12-23; their switch puts them back on
// 5.5. The earnings-call summaries (an engine reads them) and the market
// stories (the grade reads them) stay on 5.5 until their own switch is on, and
// no switch moves another job.
const writing = insightModel("gemini-fixture", "briefs");
assert.equal(writing, "claude-sonnet-5-6");
const onSonnet56Now = () => ["briefs", "calls", "stories", "analysis"].filter((tier) => insightModel("gemini-fixture", tier) === writing).join(" ");
assert.equal(onSonnet56Now(), "briefs");
for (const [key, value, moved] of [["AI_BRIEFS_SONNET56", "0", ""], ["AI_CALLS_SONNET56", "1", "briefs calls"], ["AI_STORIES_SONNET56", "1", "briefs stories"],
  ["AI_CALLS_SONNET56", "0", "briefs"], ["AI_STORIES_SONNET56", "0", "briefs"], ["AI_BRIEFS_SONNET56", "1", "briefs"]]) {
  process.env[key] = value;
  assert.equal(onSonnet56Now(), moved, key + "=" + value);
  delete process.env[key];
}
for (const tier of ["analysis", "calls", "stories"]) assert.equal(insightModel("gemini-fixture", tier), analysis, tier);
assert.equal(insightModel("gemini-fixture", "no such tier"), fast, "an unknown job never lands on the dearer model");
assert.equal(ownerSettingDef("AI_BRIEFS_SONNET56").default, true);
for (const key of ["AI_CALLS_SONNET56", "AI_STORIES_SONNET56"]) {
  assert.equal(ownerSettingDef(key).default, false, key);
  assert.equal(ownerSettingDef(key).impact, "high", key);
  assert.equal(ownerSettingDef(key).picks, true, key);
}
assert.equal(geminiFallbackModel(writing), "gemini-3.6-flash");
assert.equal(aiModelForAttempt(writing, 0), writing);
// The other Sonnet jobs stay on 5.5, the Top Picks grader first.
const buildSource = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
for (const [name, tier] of [["AI_THESIS_MODEL", "analysis"], ["EVENT_CHECK_MODEL", "analysis"], ["NARRATIVES_MODEL", "stories"], ["AI_BRIEF_MODEL", "briefs"], ["AI_TRANSCRIPT_MODEL", "calls"]]) {
  assert.match(buildSource, new RegExp(`const ${name} = insightModel\\(.*, "${tier}"\\);`), name + " tier");
}
assert.equal(aiModelForAttempt(analysis, 2), analysis);
assert.equal(aiGraderMode({ AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "fixture" }), "live");
assert.equal(aiGraderMode({ AI_PROVIDER: "claude", GEMINI_API_KEY: "fixture" }), "keyless");
assert.equal(aiGraderMode({ AI_PROVIDER: "claude", ANTHROPIC_API_KEY: "fixture", AI_THESIS: "0" }), "off");

const brief = { headline: "Fixture open", summary: "The index held steady overnight.", highlights: [] };
const usage = { input_tokens: 100, output_tokens: 20, output_tokens_details: { thinking_tokens: 4 } };
function answer(content, overrides = {}) {
  reply = Response.json({ content, usage, stop_reason: "end_turn", ...overrides });
}
answer([{ type: "text", text: "Unavailable" }], { stop_reason: "refusal" });
await assert.rejects(generateBrief(client, "morning", "2026-11-02", {}), /empty AI response/);
const health = computeAiHealthReport();
assert.deepEqual([health.status, health.ok, health.failAttempts], ["down", 0, 1]);

// Sonnet 5.6 may write a line before the answer: the last text block counts.
answer([{ type: "thinking", thinking: "" }, { type: "text", text: "Here it is." }, { type: "text", text: JSON.stringify(brief) }]);
assert.deepEqual(await generateBrief(client, "morning", "2026-11-02", {}), { ...brief, model: writing });
assert.equal(request.url, "https://api.anthropic.com/v1/messages");
assert.equal(request.headers.get("authorization"), "Bearer fixture-claude");
assert.equal(request.headers.get("anthropic-workspace-id"), "workspace-fixture");
assert.equal(request.body.model, writing);
// AI_NARRATIVE_THINKING (2026-12-03, on by default): the Brief thinks at
// medium effort with room for the thinking on top of its 3,072-token answer,
// and 5.6, which always thinks, gets 4,000 more.
assert.equal(request.body.thinking, undefined);
assert.equal(request.body.output_config.effort, "medium");
assert.equal(request.body.max_tokens, 3072 + 6000 + 4000);
assert.doesNotMatch(request.body.system, /absolutely minimal thinking/);
assert.match(request.body.messages[0].content, /2026-11-02/);
assert.deepEqual(request.body.output_config.format.schema.required, ["headline", "summary", "highlights"]);
assert.equal(request.body.output_config.format.schema.properties.highlights.items.additionalProperties, false);
assert.equal(request.body.temperature, undefined);

// Switch off: a low-effort Brief. 5.6 refuses any setting that turns thinking
// off, so it is asked to think as little as it can instead.
process.env.AI_NARRATIVE_THINKING = "0";
answer([{ type: "text", text: JSON.stringify(brief) }]);
await generateBrief(client, "morning", "2026-11-02", {});
assert.equal(request.body.thinking, undefined);
assert.equal(request.body.output_config.effort, "low");
assert.equal(request.body.max_tokens, 3072 + 4000);
assert.match(request.body.system, /absolutely minimal thinking.*Your reply should still be complete\.$/s);
delete process.env.AI_NARRATIVE_THINKING;
// Sonnet 5.5 keeps its earlier request, thinking switched off by name.
answer([{ type: "text", text: "{}" }]);
await client.generateContent({ model: analysis, contents: "fixture", config: { maxOutputTokens: 900 } });
assert.deepEqual([request.body.thinking, request.body.max_tokens, request.body.system], [{ type: "between_tools" }, 900, undefined]);

// A write-up 5.6 did not answer is asked once more on 5.5. The result names
// 5.5 and carries both calls' tokens; what the lost call cost is the extra.
const callUsd = (100 * 2 + 20 * 10) / 1e6;
const bodies = [];
const oneByOne = (...replies) => { bodies.length = 0; globalThis.fetch = async (url, options) => { bodies.push(JSON.parse(options.body)); return replies.shift(); }; };
const stubFetch = globalThis.fetch;
const ok = () => Response.json({ content: [{ type: "text", text: JSON.stringify(brief) }], usage, stop_reason: "end_turn" });
const logged = [];
const realLog = console.log;
console.log = (line) => logged.push(line);
const ask56 = { model: writing, contents: "fixture", config: { maxOutputTokens: 900 } };
for (const [first, why] of [
  [Response.json({ content: [{ type: "text", text: "I can't" }], usage, stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "private words" } }), /refusal: cyber/],
  [Response.json({ content: [{ type: "text", text: "{" }], usage, stop_reason: "schema_enforcement_failed" }), /schema_enforcement_failed/],
  [Response.json({ content: [{ type: "thinking", thinking: "" }], usage, stop_reason: "max_tokens" }), /max_tokens/],
]) {
  logged.length = 0;
  oneByOne(first, ok());
  const second = await client.generateContent(ask56);
  assert.deepEqual(bodies.map((b) => b.model), [writing, analysis]);
  assert.deepEqual([second.fallbackModel, JSON.parse(second.text).headline], [analysis, brief.headline]);
  assert.equal(second.usageMetadata.promptTokenCount, 200);
  assert.ok(Math.abs(second.usageMetadata.estimatedUsd - 2 * callUsd) < 1e-12);
  assert.equal(second.usageMetadata.extraUsd, callUsd);
  assert.equal(second.usageMetadata.usable, true);
  assert.match(logged.join("\n"), why);
  assert.doesNotMatch(logged.join("\n"), /private words|I can't/, "the public log gets the reason word only");
}
oneByOne(Response.json({ error: { type: "not_found_error" } }, { status: 404 }), ok());
const swapped = await client.generateContent(ask56);
assert.deepEqual([swapped.fallbackModel, swapped.usageMetadata.extraUsd], [analysis, undefined], "an HTTP error is not billed");
// 5.5 has no second model: its refusal comes back empty, once.
oneByOne(Response.json({ content: [], usage, stop_reason: "refusal" }));
assert.equal((await client.generateContent({ ...ask56, model: analysis })).text, "");
// A plain 5.6 answer: the extra is its thinking (4 tokens at $10 a million) and
// a fifth of the 16 tokens it wrote.
oneByOne(ok());
const plain = await client.generateContent(ask56);
assert.equal(plain.fallbackModel, undefined);
assert.ok(Math.abs(plain.usageMetadata.extraUsd - (4 + 0.2 * 16) * 10 / 1e6) < 1e-12);
console.log = realLog;
globalThis.fetch = stubFetch;

// The day's limit on that extra: at it, the write-ups step down to 5.5.
assert.deepEqual([{}, { AI_WRITEUPS_EXTRA_USD: "" }, { AI_WRITEUPS_EXTRA_USD: "0.5" }, { AI_WRITEUPS_EXTRA_USD: "x" }, { AI_WRITEUPS_EXTRA_USD: "0" }].map(writeupsExtraUsdFrom), [0.3, 0.3, 0.5, 0.3, 0]);
assert.equal(writeupModelNow(writing, {}), writing, "today's fixture calls added a fraction of a cent");
assert.equal(writeupModelNow(writing, { AI_WRITEUPS_EXTRA_USD: "0.00001" }), analysis);
assert.equal(writeupModelNow(writing, { AI_WRITEUPS_EXTRA_USD: "0" }), writing, "0 = no limit");
assert.equal(writeupModelNow(fast, { AI_WRITEUPS_EXTRA_USD: "0.00001" }), fast, "only the write-ups");
// Trades whose stories 5.6 wrote are stamped; the stamp has a dated divider
// note and stays on the archived trade.
assert.deepEqual([writing, analysis, "gemini-3.6-flash", null, undefined].map(storyModelVersion), [STORY_MODEL_VERSION, null, null, null, null]);
const appJs = await readFile(new URL("./render/app-js.mjs", import.meta.url), "utf8");
assert.ok(appJs.includes("key:'storymodel'") && appJs.includes(`storymodel: { '${STORY_MODEL_VERSION}': { note:`));
assert.equal(compactClosedForArchive({ symbol: "A", storyModelVersion: STORY_MODEL_VERSION }).storyModelVersion, STORY_MODEL_VERSION);

// Claude calls start one at a time, evenly, unless AI_CLAUDE_PACING is 0. On by
// default since 2027-01-05: it keeps stock news reads on Claude that a burst
// sent to Gemini.
const starts = [];
await Promise.all(Array.from({ length: 5 }, () => acquireAiSlot().then(() => starts.push(Date.now()))));
for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= 90, "slots are spread, not a burst");
assert.deepEqual(["", "0", "false", " OFF ", "1", "on"].map((AI_CLAUDE_PACING) => claudePacingOn({ AI_CLAUDE_PACING })), [true, false, false, false, true, true]);
assert.equal(claudePacingOn({}), true);
assert.equal(ownerSettingDef("AI_CLAUDE_PACING").default, true, "the settings page shows the same default as the code");
{
  // The Owner's switch reaches the build: a saved "off" becomes 0, and the
  // default saves nothing.
  const saved = (values) => { const env = {}; applyOwnerSettingsToEnv(JSON.stringify({ values }), env); return claudePacingOn(env); };
  assert.deepEqual([saved({}), saved({ AI_CLAUDE_PACING: false })], [true, false]);
}
// The upgrade guard: on under the guard, off at or past it, 0 = no guard.
assert.equal(aiUpgradeGuardFrom({}), 5.5);
assert.equal(aiUpgradeGuardFrom({ AI_UPGRADE_GUARD_USD: "" }), 5.5);
assert.equal(aiUpgradeGuardFrom({ AI_UPGRADE_GUARD_USD: "2.5" }), 2.5);
assert.equal(aiUpgradeGuardFrom({ AI_UPGRADE_GUARD_USD: "x" }), 5.5);
assert.equal(aiUpgradeOn("narrative", { AI_UPGRADE_GUARD_USD: "4" }), true, "today's fixture spend is far under $4");
assert.equal(aiUpgradeOn("narrative", { AI_UPGRADE_GUARD_USD: "0.0000001" }), false, "at or past the guard the upgrade steps down");
assert.equal(aiUpgradeOn("narrative", { AI_UPGRADE_GUARD_USD: "0" }), true, "0 turns the guard off");
assert.equal(aiUpgradeOn("news", { AI_NEWS_DEEPER: "0", AI_UPGRADE_GUARD_USD: "0" }), false, "a switch off is off");
assert.equal(aiUpgradeOn("research", { AI_RESEARCH_DEEPER: "1" }), true);
assert.throws(() => aiUpgradeOn("other", {}), /unknown AI upgrade/);
assert.equal(lastNewsReadBlock(null), "");
assert.equal(lastNewsReadBlock({ paragraph: "Old take.", fallback: true }), "");
assert.match(lastNewsReadBlock({ paragraph: "Old take.", sentiment: "bullish", builtAt: "2026-12-03T15:04:00Z" }), /^\n\nLast read \(2026-12-03 15:04 UTC, sentiment bullish\): Old take\.$/);

const base = { model: analysis, contents: "fixture", config: transcriptSummaryGenerateConfig() };
answer([{ type: "text", text: '{"headline":"partial",' }], { stop_reason: "max_tokens" });
const partial = await client.generateContent(base);
assert.equal(partial.candidates[0].finishReason, "MAX_TOKENS");
assert.match(partial.text, /partial/);
assert.equal(request.body.output_config.format, undefined);
assert.match(request.body.system, /Use this JSON schema: .*"guidance"/);
assert.equal(request.body.output_config.effort, "medium");
assert.equal(request.body.thinking, undefined);
assert.deepEqual([partial.usageMetadata.candidatesTokenCount, partial.usageMetadata.thoughtsTokenCount], [16, 4]);

const search = { model: fast, contents: "fixture", config: { tools: [{ googleSearch: {} }], maxOutputTokens: 1200 } };
const citation = { type: "web_search_result_location", title: "Report", url: "https://example.org/report" };
const searchBlocks = [
  { type: "text", text: "I will look." },
  { type: "web_search_tool_result", content: [{ type: "web_search_result", title: citation.title, url: citation.url }] },
  { type: "text", text: "Cited fact", citations: [citation] },
  { type: "text", text: "." },
];
answer(searchBlocks, { usage: { ...usage, server_tool_use: { web_search_requests: 2 } } });
const research = await client.generateContent(search);
assert.equal(request.body.tools[0].max_uses, 3);
assert.deepEqual(request.body.thinking, { type: "disabled" });
// AI_RESEARCH_DEEPER asks for up to five searches; the cap never passes 10.
answer(searchBlocks, { usage: { ...usage, server_tool_use: { web_search_requests: 2 } } });
await client.generateContent({ ...search, searchUses: 5, config: { ...search.config, thinkingConfig: { thinkingBudget: 1024 } } });
assert.equal(request.body.tools[0].max_uses, 5);
assert.equal(request.body.thinking, undefined);
assert.equal(request.body.output_config.effort, "medium");
assert.equal(request.body.searchUses, undefined, "searchUses is a request option, never sent");
answer(searchBlocks, { usage: { ...usage, server_tool_use: { web_search_requests: 2 } } });
await client.generateContent({ ...search, searchUses: 50 });
assert.equal(request.body.tools[0].max_uses, 10);
assert.equal(research.text, "Cited fact.");
assert.deepEqual(research.candidates[0].groundingMetadata.groundingChunks[0].web, { uri: citation.url, title: "Report" });
assert.equal(research.usageMetadata.searchQueries, 2);
assert.equal(research.usageMetadata.estimatedUsd, 0.02002);
assert.equal(estimateAiBucketCost(fast, { estimatedUsd: 0.02002 }), 0.02002);
answer(searchBlocks, { stop_reason: "pause_turn" });
assert.equal((await client.generateContent(search)).text, "");
answer([{ type: "text", text: "Unsupported claim." }]);
assert.equal((await client.generateContent(search)).text, "");
answer([{ type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }, searchBlocks[2]]);
assert.equal((await client.generateContent(search)).text, "");
answer([{ type: "text", text: "{}" }], { usage: { input_tokens: 100001, output_tokens: 1000 } });
const long = await client.generateContent({ ...base, model: fast });
assert.equal(long.usageMetadata.estimatedUsd, (100001 * 0.5 + 1000 * 2.5) / 1e6);
reply = Response.json({ error: { type: "rate_limit_error", message: "sensitive details" } }, {
  status: 429, headers: { "retry-after": "17", "request-id": "req_fixture" },
});
await assert.rejects(client.generateContent(base), error => {
  assert.match(error.message, /429.*retry in 17s.*req_fixture/);
  assert.doesNotMatch(error.message, /sensitive details|fixture-claude/);
  assert.equal(error.accountLimit, false, "a plain rate limit is not an account limit");
  return true;
});
// Out of credit or past a spend limit (2026-11-29): the three shapes the API
// uses are tagged so the build stops retrying them.
for (const [status, error] of [
  [400, { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." }],
  [402, { type: "billing_error", message: "Billing problem" }],
  [429, { type: "rate_limit_error", message: "Monthly spend cap", details: { error_code: "enforced_spend_limit_reached" } }],
]) {
  reply = Response.json({ error }, { status });
  await assert.rejects(client.generateContent(base), err => {
    assert.equal(err.accountLimit, true, "account limit on HTTP " + status);
    assert.match(err.message, /account limit/);
    assert.doesNotMatch(err.message, /credit balance|Monthly spend cap/, "the API's own text stays out of logs");
    return true;
  });
}
reply = Response.json({ error: { type: "invalid_request_error", message: "messages: roles must alternate" } }, { status: 400 });
await assert.rejects(client.generateContent(base), err => err.accountLimit === false);
// The cache mark on the system prompt, only when asked for.
answer([{ type: "text", text: "{}" }]);
await client.generateContent({ ...base, model: fast, cacheSystem: true });
assert.ok(Array.isArray(request.body.system), "a cached system prompt is sent as a text block");
assert.deepEqual(request.body.system.at(-1).cache_control, { type: "ephemeral" });
assert.match(request.body.system[0].text, /Use this JSON schema/);
assert.equal(request.body.cacheSystem, undefined, "the flag itself is not sent");
answer([{ type: "text", text: "{}" }]);
await client.generateContent({ ...base, model: fast });
assert.equal(typeof request.body.system, "string", "no cache mark unless asked");

const proxyFacts = { board: [], executives: [], classes: [], owners: [] };
answer([{ type: "text", text: JSON.stringify(proxyFacts) }]);
const proxy = await extractProxyFacts({
  message: "Fixture SEC proxy",
  model: fast,
  deps: { client, provider: "claude" },
});
assert.deepEqual(proxy.json, proxyFacts);
const proxySchema = request.body.output_config.format.schema;
const board = proxySchema.properties.board;
assert.equal(board.maxItems, undefined);
assert.match(board.description, /at most 40/);
assert.equal(board.items.properties.age.nullable, undefined);
assert.ok(!board.items.required.includes("age"));
assert.ok(board.items.required.includes("committees"));
function optionalCount(schema) {
  const properties = Object.entries(schema.properties || {});
  return properties.filter(([key]) => !schema.required?.includes(key)).length
    + properties.reduce((sum, [, property]) => sum + optionalCount(property), 0)
    + (schema.items ? optionalCount(schema.items) : 0);
}
assert.ok(optionalCount(proxySchema) <= 24);

const pendingItems = [{ sym: "BRK.B" }, { sym: "AAPL" }];
const src = buildTranscriptBatchRequests(pendingItems.map(({ sym }) => ({ sym, userMessage: sym })), { config: base.config });
const batchName = "msgbatch_fixture";
reply = Response.json({ id: batchName, processing_status: "in_progress" });
const submitted = await client.batches.create({ model: analysis, src });
assert.equal(submitted.name, batchName);
assert.equal(request.url, "https://api.anthropic.com/v1/messages/batches");
assert.deepEqual(request.body.requests.map(row => row.custom_id), ["0", "1"]);
assert.equal(request.body.requests[0].params.messages[0].content, "BRK.B");
assert.equal(request.body.requests[0].params.output_config.format, undefined);
assert.match(request.body.requests[0].params.system, /Use this JSON schema: .*"guidance"/);
const jobRequest = { name: batchName, items: pendingItems, model: analysis };
reply = Response.json({ id: batchName, processing_status: "in_progress" });
assert.equal((await client.batches.get(jobRequest)).state, "JOB_STATE_RUNNING");
assert.equal(request.method, "GET");

const summary = { headline: "A steady quarter", execSummary: ["Revenue was steady."] };
const message = { model: analysis, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(summary) }], usage };
const batchRows = [
  { custom_id: "1", result: { type: "errored", error: { type: "error", error: { type: "invalid_request_error", message: "provider detail" } } } },
  { custom_id: "0", result: { type: "succeeded", message } },
];
globalThis.fetch = async (url) => String(url).endsWith("/results")
  ? new Response(batchRows.map(row => JSON.stringify(row)).join("\n"))
  : Response.json({ id: batchName, processing_status: "ended" });
const finished = await client.batches.get(jobRequest);
const results = extractBatchResponses(finished, pendingItems);
assert.equal(results[0].response.text, JSON.stringify(summary));
assert.equal(results[0].response.usageMetadata.estimatedUsd, 0.0002);
assert.equal(results[1].error, "Claude batch item errored (invalid_request_error)");
const pending = pendingBatchRecord({ ...jobRequest, provider: "claude", submittedAtIso: new Date().toISOString() });
assert.equal(pending.provider, "claude");

// A prior Gemini batch created before the provider tag was added remains
// collectible in Claude mode with only the old batch's credentials present.
delete process.env.ANTHROPIC_API_KEY;
const legacyBatchName = "batches/legacy-fixture";
const legacyModel = "gemini-3.6-flash";
const legacyBatch = { ...pending, provider: undefined, name: legacyBatchName, model: legacyModel };
const legacyFetches = [];
globalThis.fetch = async (url) => {
  legacyFetches.push(new URL(url));
  return Response.json({
    name: legacyBatchName,
    metadata: { state: "JOB_STATE_SUCCEEDED", output: { inlinedResponses: { inlinedResponses: [
      { metadata: { sym: "AAPL" }, response: { candidates: [{ content: { parts: [{ text: JSON.stringify(summary) }] } }], usageMetadata: { promptTokenCount: 100 } } },
      { metadata: { sym: "BRK.B" }, error: { message: "unavailable" } },
    ] } } },
  });
};
const collected = await updateEarningsCallsData({ prior: { pendingBatch: legacyBatch } });
assert.equal(legacyFetches.length, 1);
assert.equal(legacyFetches[0].hostname, "generativelanguage.googleapis.com");
assert.ok(legacyFetches[0].pathname.endsWith("/" + legacyBatchName));
assert.equal(collected.index.pendingBatch, undefined);
assert.equal(collected.index.calls.AAPL.headline, summary.headline);
assert.equal(collected.keyless, true);

// Exercise the normal brief entry point with both transports. The API errors
// are synthetic and never leave the process, even when testing account errors.
process.env.AI_GEMINI_FALLBACK = "1";
process.env.ANTHROPIC_API_KEY = "fixture-claude";
const routed = createInsightClient(5000);
const hosts = [];
let firstResponse;
globalThis.fetch = async (url) => {
  const target = new URL(url);
  hosts.push(target.hostname);
  if (target.hostname === "api.anthropic.com") {
    if (firstResponse instanceof Error) throw firstResponse;
    return firstResponse.clone();
  }
  assert.equal(target.hostname, "generativelanguage.googleapis.com");
  assert.match(target.pathname, /gemini-3\.6-flash:generateContent$/);
  return Response.json({
    candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(brief) }] } }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
  });
};
firstResponse = Response.json({ content: [{ type: "text", text: JSON.stringify(brief) }], usage, stop_reason: "end_turn" });
assert.equal((await generateBrief(routed, "morning", "2026-11-02", {})).model, writing);
assert.deepEqual(hosts, ["api.anthropic.com"]);
// A short Claude rate limit (2026-12-03): wait out the retry-after and try
// Claude up to three times before Gemini, or once with AI_CLAUDE_PACING off. A
// wait over 30 s, or a 429 after the last try, goes on to Gemini.
assert.deepEqual([0, 1, 2, 3].map((attempt) => claudeRateLimitWaitMs({ status: 429, retryAfterS: null }, { env: {}, attempt })), [5000, 10000, 20000, null]);
assert.deepEqual([0, 1, 2, 3].map((attempt) => claudeRateLimitWaitMs({ status: 429, retryAfterS: null }, { env: { AI_CLAUDE_PACING: "0" }, attempt })), [5000, null, null, null]);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 15 }, { env: {}, attempt: 1 }), 15000, "a longer retry-after wins");
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 2 }, { env: {} }), 2000);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: null }, { env: {} }), 5000);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 0 }, { env: {} }), 1000);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 31 }, { env: {} }), null);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 2, accountLimit: true }, { env: {} }), null);
assert.equal(claudeRateLimitWaitMs({ status: 503, retryAfterS: 2 }, { env: {} }), null);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 2 }, { fallback: false, env: {} }), null);
assert.equal(claudeRateLimitWaitMs({ status: 429, retryAfterS: 2 }, { env: { AI_CLAUDE_429_RETRY: "0" } }), null);
{
  const claudeReplies = [
    Response.json({ error: { type: "rate_limit_error" } }, { status: 429, headers: { "retry-after": "1" } }),
    Response.json({ content: [{ type: "text", text: JSON.stringify(brief) }], usage, stop_reason: "end_turn" }),
  ];
  hosts.length = 0;
  firstResponse = { next: true };
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const target = new URL(url);
    hosts.push(target.hostname);
    if (target.hostname === "api.anthropic.com") return claudeReplies.shift();
    return saved(url);
  };
  assert.equal((await generateBrief(routed, "morning", "2026-11-02", {})).model, writing, "the retry stays on Claude");
  assert.deepEqual(hosts, ["api.anthropic.com", "api.anthropic.com"]);
  globalThis.fetch = saved;
}
// 402 is an account limit, which sticks for the rest of the run: tested last.
const unavailableReplies = [401, 403, 404, 408, 429, 503, 529].map(status =>
  Response.json({ error: { type: "test_error" } }, { status, headers: { "retry-after": "300" } }));
unavailableReplies.push(new DOMException("Provider timed out", "TimeoutError"));
for (const response of unavailableReplies) {
  hosts.length = 0;
  firstResponse = response;
  const result = await generateBrief(routed, "morning", "2026-11-02", {});
  assert.equal(result.model, "gemini-3.6-flash", "record the model that produced the brief");
  // What 5.5 may still answer is tried there first; a bad key, a timeout or a
  // lost connection would fail on 5.5 too.
  const both = [403, 404, 429, 503, 529].includes(response.status);
  assert.deepEqual(hosts, [...(both ? ["api.anthropic.com"] : []), "api.anthropic.com", "generativelanguage.googleapis.com"]);
}

// A content refusal and an invalid request, on 5.6 and then on 5.5, fail
// without sending the prompt to Gemini.
for (const response of [
  Response.json({ content: [], usage, stop_reason: "refusal" }),
  Response.json({ error: { type: "invalid_request_error" } }, { status: 400 }),
]) {
  hosts.length = 0;
  firstResponse = response;
  await assert.rejects(generateBrief(routed, "morning", "2026-11-02", {}), /empty AI response|Claude HTTP 400/);
  assert.deepEqual(hosts, ["api.anthropic.com", "api.anthropic.com"]);
}

delete process.env.ANTHROPIC_API_KEY;
hosts.length = 0;
assert.equal(hasInsightKey(), true);
assert.equal(hasInsightKey(process.env, "claude"), false, "pending Claude batches still require their original credential");
assert.equal(aiGraderMode(), "live");
assert.throws(() => createInsightClient(5000, "claude"), /ANTHROPIC_API_KEY/);
assert.equal(aiModelForAttempt(fast, 0), "gemini-3.1-flash-lite");
const keylessPrimary = await generateBrief(createInsightClient(5000), "morning", "2026-11-02", {});
assert.equal(keylessPrimary.model, "gemini-3.6-flash");
assert.deepEqual(hosts, ["generativelanguage.googleapis.com"]);
assert.ok(transcriptSummaryGenerateConfig("gemini").responseSchema, "Gemini transcripts keep their original request schema");

// Account limit (2026-11-29). With the fallback on, the first out-of-credit
// reply goes on to Gemini, and every later call skips Claude; the health
// report names it.
process.env.ANTHROPIC_API_KEY = "fixture-claude";
const limited = createInsightClient(5000);
hosts.length = 0;
firstResponse = Response.json({ error: { type: "billing_error", message: "Billing problem" } }, { status: 402 });
assert.equal((await generateBrief(limited, "morning", "2026-11-02", {})).model, "gemini-3.6-flash");
assert.deepEqual(hosts, ["api.anthropic.com", "generativelanguage.googleapis.com"]);
hosts.length = 0;
assert.equal((await generateBrief(limited, "morning", "2026-11-02", {})).model, "gemini-3.6-flash");
assert.deepEqual(hosts, ["generativelanguage.googleapis.com"], "later calls skip Claude once the account is out");
assert.equal(aiModelForAttempt(analysis, 0), "gemini-3.6-flash");
assert.equal(aiModelForAttempt(writing, 0), "gemini-3.6-flash");
const limitHealth = computeAiHealthReport();
assert.equal(limitHealth.status, "degraded");
assert.equal(limitHealth.accountLimit, "HTTP 402");
assert.ok(limitHealth.reasons.some(r => /Claude account limit reached .*went to Gemini/.test(r)));
// Without the fallback an account limit fails at once: one request, no
// rate-limit backoff (a spend-cap 429 used to wait out six retries per call).
delete process.env.AI_GEMINI_FALLBACK;
const alone = createInsightClient(5000);
hosts.length = 0;
firstResponse = Response.json({ error: { type: "rate_limit_error", details: { error_code: "enforced_spend_limit_reached" } } }, { status: 429 });
const started = Date.now();
await assert.rejects(generateBrief(alone, "morning", "2026-11-02", {}), /account limit/);
assert.deepEqual(hosts, ["api.anthropic.com"]);
assert.ok(Date.now() - started < 5000, "no backoff on an account limit");
assert.ok(computeAiHealthReport().reasons.some(r => /later Claude calls failed at once/.test(r)));

console.log("Insight providers passed: routing, failover, refusals, brief, Leadership, grounded search, transcript batching, and cost.");
