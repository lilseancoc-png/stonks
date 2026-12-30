// Offline checks for the ChatGPT (OpenAI) fallback (2026-12-18). Synthetic
// keys and a fetch stub only: nothing leaves the process.
import assert from "node:assert/strict";

process.env.AI_PROVIDER = "claude";
process.env.CLAUDE_RPM = "600"; // one slot every 100 ms, so evenly spaced calls stay quick
process.env.AI_GEMINI_FALLBACK = "1";
process.env.ANTHROPIC_API_KEY = "fixture-claude";
process.env.GEMINI_API_KEY = "fixture-google";
delete process.env.OPENAI_API_KEY;
delete process.env.AI_OPENAI_FALLBACK;
delete process.env.AI_OPENAI_MODEL;
delete process.env.AI_OPENAI_ANALYSIS_MODEL;

const provider = await import("./insight-provider.mjs");
const {
  createInsightClient, hasInsightKey, insightModel, isOpenAiModel, openaiFallbackEnabled,
  openaiFallbackModel, openaiRequest, openaiResult, openaiUsage,
} = provider;
const { aiModelForAttempt, computeAiHealthReport, estimateAiBucketCost, generateBrief } = await import("./build.mjs");
const { providerOfModel } = await import("../lib/running-costs.mjs");

const fast = insightModel("gemini-3.1-flash-lite");
const analysis = insightModel("gemini-3.6-flash", "analysis");
const chain = (model) => [0, 1, 2, 3, 4, 5].map((attempt) => aiModelForAttempt(model, attempt))
  .filter((m, i, a) => a.indexOf(m) === i);

// Without the key nothing changes: same chains, same client.
assert.equal(openaiFallbackEnabled(), false);
assert.deepEqual(chain(analysis), [analysis, "gemini-3.6-flash"]);
assert.deepEqual(chain(fast), [fast, "gemini-3.1-flash-lite"]);

// With the key, ChatGPT is the last step after Claude and Gemini.
process.env.OPENAI_API_KEY = "fixture-openai";
assert.equal(openaiFallbackEnabled(), true);
assert.equal(openaiFallbackEnabled({ OPENAI_API_KEY: "x", AI_OPENAI_FALLBACK: "0" }), false, "a switch turns it off");
assert.deepEqual(chain(analysis), [analysis, "gemini-3.6-flash", "gpt-6.2-sol"]);
assert.deepEqual(chain(fast), [fast, "gemini-3.1-flash-lite", "gpt-6-luna"]);
assert.equal(openaiFallbackModel("gemini-3.6-flash"), "gpt-6.2-sol");
assert.equal(openaiFallbackModel("gemini-3.1-flash-lite"), "gpt-6-luna");
assert.equal(openaiFallbackModel(fast, { AI_OPENAI_MODEL: "gpt-fixture" }), "gpt-fixture", "the model can be overridden");
assert.ok(isOpenAiModel("gpt-6-luna") && !isOpenAiModel(analysis) && !isOpenAiModel("gemini-3.6-flash"));
assert.equal(providerOfModel("gpt-6.2-sol"), "openai", "spend is booked under OpenAI");

// Request translation: the Gemini-shaped request becomes a Responses API call.
const schema = { type: "OBJECT", properties: { headline: { type: "STRING" } }, required: ["headline"] };
const plain = openaiRequest({
  model: "gpt-6-luna", contents: "fixture prompt",
  config: { systemInstruction: "Be brief.", maxOutputTokens: 500, responseMimeType: "application/json", responseSchema: schema },
});
assert.equal(plain.input, "fixture prompt");
assert.equal(plain.instructions, "Be brief.");
assert.equal(plain.store, false, "responses are not stored on OpenAI's side");
assert.deepEqual(plain.reasoning, { effort: "none" });
assert.equal(plain.max_output_tokens, 500);
assert.equal(plain.text.format.type, "json_schema");
assert.equal(plain.text.format.strict, false);
assert.equal(plain.tools, undefined);
const heavy = openaiRequest({
  model: "gpt-6.2-sol", contents: [{ role: "user", parts: [{ text: "a" }, { text: "b" }] }],
  config: { maxOutputTokens: 500, responseMimeType: "application/json", tools: [{ googleSearch: {} }], thinkingConfig: { thinkingBudget: 1024 } },
  searchUses: 4,
});
assert.equal(heavy.input, "ab");
assert.equal(heavy.reasoning.effort, "medium");
assert.ok(heavy.max_output_tokens > 500, "reasoning tokens get their own room");
assert.match(heavy.instructions, /Return only the JSON object/);
assert.deepEqual(heavy.tools, [{ type: "web_search" }]);
assert.equal(heavy.max_tool_calls, 4);
assert.throws(() => openaiRequest({ model: "gpt-6-luna", contents: "x", config: { cachedContent: "cachedContents/abc" } }), /cached-content/);

// Result parsing back to the Gemini shape.
const completed = (output, extra = {}) => ({
  model: "gpt-6-luna", status: "completed", output,
  usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 200 }, output_tokens: 100, output_tokens_details: { reasoning_tokens: 10 } },
  ...extra,
});
const message = (text, annotations = []) => ({ type: "message", content: [{ type: "output_text", text, annotations }] });
const ok = openaiResult(completed([message('{"headline":"x"}')]));
assert.equal(ok.text, '{"headline":"x"}');
assert.equal(ok.candidates[0].finishReason, "STOP");
assert.equal(ok.usageMetadata.usable, true);
assert.equal(ok.usageMetadata.promptTokenCount, 1000);
assert.equal(ok.usageMetadata.cachedContentTokenCount, 200);
assert.equal(ok.usageMetadata.thoughtsTokenCount, 10);
assert.equal(ok.usageMetadata.candidatesTokenCount, 90);
const cut = openaiResult(completed([message('{"headline":')], { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }));
assert.equal(cut.candidates[0].finishReason, "MAX_TOKENS");
assert.equal(cut.usageMetadata.usable, true, "partial JSON is kept for the recovery path");
const grounded = openaiResult(completed([
  { type: "web_search_call", status: "completed" },
  message("Shares rose.", [{ type: "url_citation", url: "https://example.com/a", title: "A" }]),
]), { search: true });
assert.equal(grounded.usageMetadata.usable, true);
assert.equal(grounded.usageMetadata.searchQueries, 1);
assert.deepEqual(grounded.candidates[0].groundingMetadata.groundingChunks, [{ web: { uri: "https://example.com/a", title: "A" } }]);
const ungrounded = openaiResult(completed([message("Shares rose.")]), { search: true });
assert.equal(ungrounded.text, "", "a grounded call with no source is not used");
assert.equal(ungrounded.usageMetadata.usable, false);

// Cost at list price: Luna 800 × $0.10 + 200 × $0.01 input, 100 × $0.50 output.
const cost = openaiUsage("gpt-6-luna", completed([]).usage).estimatedUsd;
assert.ok(Math.abs(cost - (800 * 0.10 + 200 * 0.01 + 100 * 0.50) / 1e6) < 1e-12);
assert.ok(openaiUsage("gpt-unknown", { input_tokens: 1000 }).estimatedUsd >= openaiUsage("gpt-6.2-sol", { input_tokens: 1000 }).estimatedUsd,
  "an unknown model is never under-counted");
assert.equal(estimateAiBucketCost("gpt-6-luna", { estimatedUsd: 0.25 }), 0.25);

// End to end: Claude and Gemini both fail, ChatGPT writes the brief.
const brief = { headline: "Fixture open", summary: "The index held steady overnight.", highlights: [] };
const hosts = [];
let sent;
let openaiReply = () => Response.json(completed([message(JSON.stringify(brief))], { model: "gpt-6.2-sol" }));
globalThis.fetch = async (url, options = {}) => {
  const target = new URL(url);
  hosts.push(target.hostname);
  if (target.hostname === "api.openai.com") {
    assert.equal(target.pathname, "/v1/responses");
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer fixture-openai");
    sent = JSON.parse(options.body);
    return openaiReply();
  }
  return Response.json({ error: { type: "overloaded_error", message: "fixture outage" } }, { status: 503 });
};
const client = createInsightClient(5000);
const result = await generateBrief(client, "morning", "2026-11-02", {});
assert.equal(result.model, "gpt-6.2-sol", "record the model that produced the brief");
// The Brief is a write-up: Sonnet 5.6, then 5.5, before Gemini and ChatGPT.
assert.deepEqual(hosts, ["api.anthropic.com", "api.anthropic.com", "generativelanguage.googleapis.com", "api.openai.com"]);
assert.equal(sent.model, "gpt-6.2-sol");
const health = computeAiHealthReport();
assert.ok(health.openaiAnswers >= 1);
assert.ok(health.reasons.some((r) => /answered by the ChatGPT fallback/.test(r)));

// A caller that names its provider keeps only that provider.
hosts.length = 0;
await assert.rejects(createInsightClient(5000, "claude").generateContent({ model: fast, contents: "x", config: {} }), /Claude HTTP 503/);
assert.deepEqual(hosts, ["api.anthropic.com"]);

// Claude hits its account limit on the first try (2026-12-20 fix): the same
// call goes to Gemini next, not straight to ChatGPT. The limit sticks for the
// run, so this runs after the checks that need Claude.
hosts.length = 0;
let geminiReply = () => Response.json({
  candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(brief) }] } }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
});
globalThis.fetch = async (url, options = {}) => {
  const target = new URL(url);
  hosts.push(target.hostname);
  if (target.hostname === "api.anthropic.com") return Response.json({ error: { type: "billing_error", message: "fixture credit balance is too low" } }, { status: 402 });
  if (target.hostname === "generativelanguage.googleapis.com") return geminiReply();
  sent = JSON.parse(options.body);
  return openaiReply();
};
const afterLimit = await generateBrief(client, "morning", "2026-11-02", {});
assert.equal(afterLimit.model, "gemini-3.6-flash", "the try after the account limit goes to Gemini");
assert.deepEqual(hosts, ["api.anthropic.com", "generativelanguage.googleapis.com"]);
assert.ok(computeAiHealthReport().accountLimit, "the account limit is recorded");
assert.equal(aiModelForAttempt(analysis, 1), "gemini-3.6-flash", "try 2 of the call that lost Claude is Gemini");
assert.deepEqual(chain(analysis), ["gemini-3.6-flash", "gpt-6.2-sol"], "later calls skip Claude");
assert.deepEqual([0, 1, 2, 3].map((a) => aiModelForAttempt(analysis, a)), ["gemini-3.6-flash", "gemini-3.6-flash", "gpt-6.2-sol", "gpt-6.2-sol"],
  "a later call tries Gemini twice, then ChatGPT");
// Gemini down as well: ChatGPT still answers, and Claude is not asked again.
hosts.length = 0;
geminiReply = () => Response.json({ error: { code: 503, status: "UNAVAILABLE", message: "fixture outage" } }, { status: 503 });
assert.equal((await generateBrief(client, "morning", "2026-11-02", {})).model, "gpt-6.2-sol");
assert.ok(!hosts.includes("api.anthropic.com") && hosts.at(-1) === "api.openai.com", "Claude stays skipped and ChatGPT answers last");

// Out of OpenAI credit: tagged, stops retrying, and the health report says so.
openaiReply = () => Response.json({ error: { type: "insufficient_quota", code: "insufficient_quota", message: "fixture" } }, { status: 429 });
hosts.length = 0;
await assert.rejects(generateBrief(client, "morning", "2026-11-02", {}));
assert.equal(hosts.filter((h) => h === "api.openai.com").length, 1, "no retries against an empty OpenAI account");
const limited = computeAiHealthReport();
assert.ok(limited.openaiAccountLimit);
assert.ok(limited.reasons.some((r) => /OpenAI fallback account limit/.test(r)));
assert.doesNotMatch(JSON.stringify(limited), /fixture-openai/, "the key never reaches the report");

// With only the OpenAI key, the default client still works.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GEMINI_API_KEY;
assert.equal(hasInsightKey(), true);
assert.equal(hasInsightKey(process.env, "claude"), false);

console.log("OpenAI fallback passed: off without a key, chain order, request and result shapes, cost, failover, and account limit.");
