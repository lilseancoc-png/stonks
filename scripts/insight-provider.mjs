// Server-side adapter for the scheduled insights jobs. Callers retain their
// existing prompts, parsers, caches, request limiter and retry policy.
import { GoogleGenAI } from "@google/genai";

function providerFor(env) {
  const provider = env.AI_PROVIDER?.trim().toLowerCase() || "gemini";
  if (!["gemini", "claude"].includes(provider)) throw new Error("AI_PROVIDER must be gemini or claude");
  return provider;
}

function keyName(provider) {
  return provider === "claude" ? "ANTHROPIC_API_KEY" : "GEMINI_API_KEY";
}

export const INSIGHT_PROVIDER = providerFor(process.env);
export const INSIGHT_KEY_NAME = keyName(INSIGHT_PROVIDER);
export function geminiFallbackEnabled(env = process.env) {
  return providerFor(env) === "claude" && env.AI_GEMINI_FALLBACK === "1" && Boolean(env.GEMINI_API_KEY?.trim());
}

export function hasInsightKey(env = process.env, provider) {
  return Boolean(env[keyName(provider || providerFor(env))]?.trim()) ||
    (!provider && (geminiFallbackEnabled(env) || openaiFallbackEnabled(env)));
}

// ── OpenAI (ChatGPT) as the last fallback (2026-12-18) ──────────────────────
// On whenever OPENAI_API_KEY is set (AI_OPENAI_FALLBACK=0 turns it off). It
// sits after Claude and the Gemini backup (or after the Gemini ladder when
// AI_PROVIDER=gemini), so it only answers when every earlier model failed.
// Without the key nothing below runs and every call behaves as before.
// Defaults from OpenAI's model list (2026-12): GPT-6 Luna for the high-volume
// structured text (the Haiku / Flash-Lite tier), GPT-6.2 Sol for the analysis
// tier (Sonnet / full Flash). AI_OPENAI_MODEL / AI_OPENAI_ANALYSIS_MODEL
// override them.
export const OPENAI_FAST_MODEL_DEFAULT = "gpt-6-luna";
export const OPENAI_ANALYSIS_MODEL_DEFAULT = "gpt-6.2-sol";
export function openaiFallbackEnabled(env = process.env) {
  if (/^(?:0|false|off)$/i.test(String(env.AI_OPENAI_FALLBACK ?? "").trim())) return false;
  return Boolean(env.OPENAI_API_KEY?.trim());
}
export function openaiModels(env = process.env) {
  return {
    fast: env.AI_OPENAI_MODEL?.trim() || OPENAI_FAST_MODEL_DEFAULT,
    analysis: env.AI_OPENAI_ANALYSIS_MODEL?.trim() || OPENAI_ANALYSIS_MODEL_DEFAULT,
  };
}
export function isOpenAiModel(model, env = process.env) {
  if (typeof model !== "string" || !model) return false;
  if (/^(?:gpt-|chatgpt-|o\d)/.test(model)) return true;
  const { fast, analysis } = openaiModels(env);
  return model === fast || model === analysis;
}
// Analysis-tier primaries (Sonnet, full Flash) fall back to the analysis
// model; everything else (Haiku, Flash-Lite) to the fast one.
export function openaiFallbackModel(model, env = process.env) {
  const { fast, analysis } = openaiModels(env);
  const m = String(model || "");
  const heavy = isSonnet(m) || (/^gemini-/.test(m) && /flash/.test(m) && !/lite/.test(m)) || /pro\b/.test(m);
  return heavy ? analysis : fast;
}

export function isClaudeModel(model) {
  return typeof model === "string" && model.startsWith("claude-");
}

export function geminiFallbackModel(model) {
  return isSonnet(model) ? "gemini-3.6-flash" : "gemini-3.1-flash-lite";
}

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
// The Briefs use Sonnet 5.6 since 2026-12-23. The earnings-call summaries and
// the market stories can too, each behind its own switch, off by default
// because an engine or the stock grade reads them. Every other Sonnet job, the
// Top Picks grader first, stays on 5.5. Same list price, but 5.6 always thinks
// and writes a longer answer (writeupModelNow in build.mjs holds the day's
// limit on what that adds).
export const CLAUDE_WRITEUP_MODEL = "claude-sonnet-5-6";
// Of the text 5.6 writes, the share counted as added over 5.5. Its stories ran
// about a tenth longer over twelve test calls on 2026-12-23 (11,800 tokens to
// 10,600) and up to a third in one pair, so a fifth errs on the high side.
const WRITEUP_LONGER_SHARE = 0.2;
export const CLAUDE_ANALYSIS_MODEL = SONNET;
function isSonnet(model) { return model === SONNET || model === CLAUDE_WRITEUP_MODEL; }
// Which write-ups run on Sonnet 5.6 (Owner Settings, AI & cost). The Briefs do
// unless AI_BRIEFS_SONNET56=0, which gives them back the requests they had
// before; the other two only with AI_CALLS_SONNET56=1 / AI_STORIES_SONNET56=1.
export function onSonnet56(tier, env = process.env) {
  const says = (value, words) => words.test(String(value ?? "").trim());
  if (tier === "briefs") return !says(env.AI_BRIEFS_SONNET56, /^(?:0|false|off)$/i);
  if (tier === "calls") return says(env.AI_CALLS_SONNET56, /^(?:1|true|on)$/i);
  if (tier === "stories") return says(env.AI_STORIES_SONNET56, /^(?:1|true|on)$/i);
  return false;
}
// The Claude models share one account: when its credit or spend limit runs
// out, all stop at once (classifyAiError in build.mjs marks them together).
export const CLAUDE_INSIGHT_MODELS = Object.freeze([HAIKU, SONNET, CLAUDE_WRITEUP_MODEL]);
// Tiers: "fast" (Haiku), "analysis" (Sonnet 5.5) and the three write-ups,
// "briefs", "calls" (earnings-call summaries) and "stories" (the market
// narratives), on 5.5 or 5.6.
export function insightModel(geminiModel, tier = "fast") {
  if (INSIGHT_PROVIDER === "gemini") return geminiModel;
  if (onSonnet56(tier)) return CLAUDE_WRITEUP_MODEL;
  return ["analysis", "briefs", "calls", "stories"].includes(tier) ? SONNET : HAIKU;
}

// Convert the OpenAPI subset used by these jobs. Claude closes each object,
// omits unknown optional scalars, and receives list caps as descriptions.
function claudeSchema(schema) {
  const { propertyOrdering, maxItems, nullable, ...out } = schema;
  if (maxItems != null) out.description = [out.description, `Return at most ${maxItems} items.`].filter(Boolean).join(" ");
  if (schema.type === "object") {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties || {}).map(([name, property]) => [name, claudeSchema(property)]),
    );
    out.additionalProperties = false;
  }
  if (schema.items) out.items = claudeSchema(schema.items);
  return out;
}

// Price per request: Haiku's long-context rate depends on a single prompt's
// size and cannot be reconstructed from the aggregated daily ledger.
export function claudeUsage(model, usage, batch) {
  const input = usage.input_tokens || 0;
  const cached = usage.cache_read_input_tokens || 0;
  const writes = usage.cache_creation_input_tokens || 0;
  const hourWrites = usage.cache_creation?.ephemeral_1h_input_tokens || 0;
  const prompt = input + cached + writes;
  const output = usage.output_tokens || 0;
  const thoughts = usage.output_tokens_details?.thinking_tokens || 0;
  const searches = usage.server_tool_use?.web_search_requests || 0;
  const inputRate = isSonnet(model) ? 2 : (prompt > 100_000 ? 0.50 : 0.10);
  const cacheRate = isSonnet(model) ? 0.10 : inputRate / 10;
  const writeCost = inputRate * (1.25 * (writes - hourWrites) + 2 * hourWrites);
  const tokenCost = (inputRate * input + cacheRate * cached + writeCost + 5 * inputRate * output) / 1_000_000;
  const usd = tokenCost * (batch ? 0.5 : 1) + 0.01 * searches;
  // What Sonnet 5.6 costs over 5.5 at the same prices: thinking, longer text.
  const extraTokens = model === CLAUDE_WRITEUP_MODEL ? thoughts + WRITEUP_LONGER_SHARE * (output - thoughts) : 0;
  const extraUsd = 5 * inputRate * extraTokens / 1_000_000 * (batch ? 0.5 : 1);
  return {
    promptTokenCount: prompt, cachedContentTokenCount: cached, candidatesTokenCount: output - thoughts,
    thoughtsTokenCount: thoughts, totalTokenCount: prompt + output, searchQueries: searches, estimatedUsd: usd,
    ...(extraUsd ? { extraUsd } : {}),
  };
}

// From Anthropic's Sonnet 5.6 prompting guide, for calls that ran with
// thinking off before. Unspent output room costs nothing.
const MINIMAL_THINKING = "Use absolutely minimal thinking, however long or hard the request is. Go on instinct and reply immediately. "
  + "Even one line of thinking is a noticeable delay. The one exception is arithmetic that takes several steps: always work that out "
  + "in your thinking, using only numbers. Your reply should still be complete.";
const ALWAYS_THINKS_ROOM = 4000;

// `cacheSystem` (a request field, not a Gemini config field) marks the system
// prompt for Anthropic's prompt cache, for a pass that sends the same long
// instructions many times within five minutes. The Gemini wrapper drops it.
// `searchUses` (a request field, like cacheSystem) caps the web searches one
// grounded call may run; unset keeps 3. The Gemini wrapper drops it.
function claudeRequest({ model, contents, config, cacheSystem = false, searchUses }) {
  if (!CLAUDE_INSIGHT_MODELS.includes(model)) throw new Error("Unsupported Claude insight model: " + model);
  const search = Boolean(config.tools?.some(tool => tool.googleSearch));
  const useThinking = config.thinkingConfig?.thinkingBudget > 0;
  const output = { effort: useThinking ? "medium" : "low" };
  if (config.responseSchema) {
    output.format = { type: "json_schema", schema: claudeSchema(config.responseSchema) };
  }
  let system = config.systemInstruction || "";
  if (!config.responseSchema && config.responseMimeType === "application/json") {
    system += "\nReturn only the JSON object specified in the instructions.";
  }
  // Sonnet 5.6 cannot turn thinking off (a `thinking` field that tries to is a
  // 400), and what it thinks counts toward max_tokens, so every call gets room
  // on top of the answer. A call that asked for no thinking runs at low effort
  // with Anthropic's own short-thinking instruction last in the prompt.
  const alwaysThinks = model === CLAUDE_WRITEUP_MODEL;
  if (alwaysThinks && !useThinking) system = [system, MINIMAL_THINKING].filter(Boolean).join("\n\n");
  const request = {
    model, max_tokens: config.maxOutputTokens + (alwaysThinks ? ALWAYS_THINKS_ROOM : 0), output_config: output,
    messages: [{ role: "user", content: contents }],
  };
  // Haiku and Sonnet 5.5 otherwise think by default. Keep the short extraction
  // tasks' existing output budgets available for the answer. Sonnet 5.5 uses
  // between_tools when it should answer without any up-front thinking.
  if (!useThinking && !alwaysThinks) request.thinking = { type: model === SONNET ? "between_tools" : "disabled" };
  if (system) {
    request.system = cacheSystem
      ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]
      : system;
  }
  const maxUses = Number.isInteger(searchUses) && searchUses > 0 ? Math.min(searchUses, 10) : 3;
  if (search) request.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: maxUses }];
  return request;
}

async function claudeFetch(path, { apiKey, workspaceId, timeout }, request) {
  const response = await fetch("https://api.anthropic.com/v1/messages" + path, {
    method: request ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: {
      "content-type": "application/json", "anthropic-version": "2026-10-21",
      authorization: "Bearer " + apiKey,
      ...(workspaceId ? { "anthropic-workspace-id": workspaceId } : {}),
    },
    body: request ? JSON.stringify(request) : undefined,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const type = detail.error?.type || "request_error";
    const retry = response.headers.get("retry-after");
    const hint = retry && /^\d+(\.\d+)?$/.test(retry) ? ", retry in " + retry + "s" : "";
    const requestId = response.headers.get("request-id");
    const reference = requestId ? ", request " + requestId : "";
    const code = detail.error?.details?.error_code;
    const model = request?.model ? " for model " + request.model : "";
    // Out of credit or past a spend limit (2026-11-29): a 402 billing error,
    // a spend-cap 429, or the older 400 "credit balance is too low". No retry
    // clears it until the account is topped up, so it must not be retried
    // like a rate limit; build.mjs sends later calls to Gemini when allowed.
    const accountLimit = response.status === 402 || type === "billing_error" ||
      /spend_limit|billing/i.test(String(code || "")) ||
      /credit balance|spend(?:ing)? limit|usage limits?/i.test(String(detail.error?.message || ""));
    const tag = accountLimit ? ", account limit" : "";
    const error = new Error(`Claude HTTP ${response.status} (${type}${code ? "/" + code : ""}${tag})${model}${hint}${reference}`);
    error.status = response.status;
    error.retryAfterS = retry && /^\d+(\.\d+)?$/.test(retry) ? Number(retry) : null;
    error.accountLimit = accountLimit;
    error.schemaRejected = response.status === 400 && /schema|grammar/i.test(detail.error?.message || code || "");
    throw error;
  }
  return response;
}

// The stop reason, with a refusal's category, as plain words for a public log.
function stopWord(message) {
  const word = value => (/^[a-z_]{1,40}$/.test(String(value || "")) ? value : "");
  const reason = word(message.stop_reason) || "no stop reason";
  const category = word(message.stop_details?.category);
  return category ? `${reason}: ${category}` : reason;
}

function claudeResult(message, { model = message.model, search = false, batch = false } = {}) {
  const lastSearch = search ? message.content.findLastIndex(block => block.type === "web_search_tool_result") : -1;
  const foundResults = search && message.content.some(block => block.type === "web_search_tool_result"
    && Array.isArray(block.content) && block.content.length > 0);
  const blocks = message.content.slice(lastSearch + 1).filter(block => block.type === "text");
  const sources = blocks.flatMap(block => block.citations || [])
    .filter(citation => citation.type === "web_search_result_location" && /^https?:\/\//i.test(citation.url))
    .map(citation => ({ web: { uri: citation.url, title: citation.title } }));
  // Keep partial JSON for the transcript recovery path. A paused or uncited
  // search must never turn the model's preliminary prose into fresh evidence.
  const complete = message.stop_reason === "end_turn";
  // Sonnet 5.6 may write a line before the answer; its JSON is in the last block.
  const answer = !search && model === CLAUDE_WRITEUP_MODEL ? blocks.slice(-1) : blocks;
  const text = answer.map(block => block.text).join("");
  const usable = Boolean(text.trim()) && (search
    ? complete && foundResults && sources.length > 0
    : complete || message.stop_reason === "max_tokens");
  // Why an answer was lost (refusal, schema_enforcement_failed, ...): the
  // reason word only, since the build log is public.
  if (!usable && !search) console.log(`    ⚠ no usable answer from ${model} (${stopWord(message)})`);
  return {
    text: usable ? text : "",
    modelVersion: message.model || model,
    candidates: [{
      finishReason: message.stop_reason === "max_tokens" ? "MAX_TOKENS" : message.stop_reason,
      groundingMetadata: { groundingChunks: sources },
    }],
    usageMetadata: { ...claudeUsage(message.model || model, message.usage, batch), usable },
  };
}

function claudeBatches(options) {
  return {
    async create({ model, src }) {
      const requests = src.map(({ contents, config }, index) => ({
        // Use array indices because ticker symbols can contain dots, which
        // Anthropic's custom IDs do not allow. Results can arrive out of order.
        custom_id: String(index),
        params: claudeRequest({ model, contents: contents[0].parts[0].text, config }),
      }));
      const response = await claudeFetch("/batches", options, { requests });
      const batch = await response.json();
      return { name: batch.id, state: "JOB_STATE_RUNNING" };
    },
    async get({ name, items, model }) {
      const path = "/batches/" + encodeURIComponent(name);
      const response = await claudeFetch(path, options);
      const batch = await response.json();
      if (batch.processing_status !== "ended") return { name: batch.id, state: "JOB_STATE_RUNNING" };
      let results;
      try {
        results = await claudeFetch(path + "/results", options);
      } catch (error) {
        // A results download failure is retryable next slot. The batch itself
        // has already been found, so don't treat a download 404 as a lost job.
        throw new Error("Claude batch results unavailable: " + error.message);
      }
      const inlinedResponses = (await results.text()).trim().split("\n").filter(Boolean).map(line => {
        const { custom_id: id, result } = JSON.parse(line);
        const sym = /^\d+$/.test(id) ? items[Number(id)]?.sym : null;
        if (!sym) throw new Error("Claude batch returned an unknown transcript ID");
        const metadata = { sym };
        if (result.type === "succeeded") {
          return { metadata, response: claudeResult(result.message, { model, batch: true }) };
        }
        const errorType = result.error?.error?.type || result.error?.type;
        return { metadata, error: "Claude batch item " + result.type + (errorType ? " (" + errorType + ")" : "") };
      });
      if (inlinedResponses.length !== items.length || new Set(inlinedResponses.map(r => r.metadata.sym)).size !== items.length) {
        throw new Error("Claude batch results did not contain one outcome per transcript");
      }
      return { name: batch.id, state: "JOB_STATE_SUCCEEDED", dest: { inlinedResponses } };
    },
  };
}

// ── OpenAI adapter ───────────────────────────────────────────────────────────
// Takes the same Gemini-shaped request as the Claude adapter and returns the
// same Gemini-shaped result ({ text, modelVersion, candidates, usageMetadata }),
// so callers' parsers, caches and cost ledger need no change. Responses API,
// fetched directly (no SDK). Stored responses are off (store: false).
// List prices per 1M tokens (OpenAI pricing page, 2026-12). An unknown model
// is priced at the dearest row so fallback spend is never under-counted.
export const OPENAI_TOKEN_PRICES = Object.freeze({
  "gpt-6-luna": { input: 0.10, cached: 0.01, write: 0.125, output: 0.50 },
  "gpt-6.2-sol": { input: 2.00, cached: 0.10, write: 2.50, output: 10.00 },
});
// A web search call is billed per call; priced like Claude's ($10 / 1,000).
const OPENAI_SEARCH_USD = 0.01;
const OPENAI_LONG_CONTEXT_TOKENS = 272_000;

function openaiPrice(model) {
  return OPENAI_TOKEN_PRICES[model] || Object.values(OPENAI_TOKEN_PRICES)
    .reduce((a, b) => (b.output > a.output ? b : a));
}

export function openaiUsage(model, usage = {}, searches = 0) {
  const input = usage.input_tokens || 0; // includes cached tokens
  const cached = Math.min(input, usage.input_tokens_details?.cached_tokens || 0);
  const writes = Math.min(input - cached, usage.input_tokens_details?.cache_write_tokens || 0);
  const output = usage.output_tokens || 0; // includes reasoning tokens
  const thoughts = Math.min(output, usage.output_tokens_details?.reasoning_tokens || 0);
  const price = openaiPrice(model);
  const long = input > OPENAI_LONG_CONTEXT_TOKENS;
  const inMul = long ? 2 : 1, outMul = long ? 1.5 : 1;
  const tokenCost = (inMul * (price.input * (input - cached - writes) + price.cached * cached + price.write * writes) +
    outMul * price.output * output) / 1_000_000;
  return {
    promptTokenCount: input, cachedContentTokenCount: cached, candidatesTokenCount: output - thoughts,
    thoughtsTokenCount: thoughts, totalTokenCount: input + output, searchQueries: searches,
    estimatedUsd: tokenCost + OPENAI_SEARCH_USD * searches,
  };
}

function contentsText(contents) {
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) return contents.map(contentsText).filter(Boolean).join("\n\n");
  if (contents && typeof contents === "object") {
    if (Array.isArray(contents.parts)) return contents.parts.map((p) => (typeof p === "string" ? p : p?.text || "")).join("");
    if (typeof contents.text === "string") return contents.text;
  }
  return "";
}

// Reasoning room when a job asked for no thinking: the cheaper GPT-6 models
// take effort "none"; the others need at least "low", whose tokens count
// against max_output_tokens, so they get extra room to keep the answer whole.
const OPENAI_REASONING_ROOM = 4000;
function openaiTakesNoReasoning(model) {
  return /luna|terra/i.test(model);
}

export function openaiRequest({ model, contents, config = {}, searchUses }) {
  if (config.cachedContent) throw new Error("A Gemini cached-content request cannot be sent to OpenAI");
  const search = Boolean(config.tools?.some((tool) => tool.googleSearch));
  const thinking = config.thinkingConfig?.thinkingBudget > 0;
  const effort = thinking ? "medium" : (openaiTakesNoReasoning(model) ? "none" : "low");
  let instructions = contentsText(config.systemInstruction);
  if (!config.responseSchema && config.responseMimeType === "application/json") {
    instructions += "\nReturn only the JSON object specified in the instructions.";
  }
  const request = { model, input: contentsText(contents), store: false, reasoning: { effort } };
  if (instructions.trim()) request.instructions = instructions;
  if (config.maxOutputTokens) {
    request.max_output_tokens = config.maxOutputTokens + (effort === "none" ? 0 : OPENAI_REASONING_ROOM);
  }
  // Not strict: strict mode needs every property required, which the jobs'
  // schemas (optional fields, Gemini's nullable) do not follow. The callers'
  // own parsers still check every answer.
  if (config.responseSchema) {
    request.text = { format: { type: "json_schema", name: "result", strict: false, schema: claudeSchema(config.responseSchema) } };
  }
  if (search) {
    request.tools = [{ type: "web_search" }];
    request.max_tool_calls = Number.isInteger(searchUses) && searchUses > 0 ? Math.min(searchUses, 10) : 3;
  }
  return request;
}

async function openaiFetch({ apiKey, timeout, organization, project }, request) {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(timeout),
    headers: {
      "content-type": "application/json", authorization: "Bearer " + apiKey,
      ...(organization ? { "openai-organization": organization } : {}),
      ...(project ? { "openai-project": project } : {}),
    },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const type = detail.error?.type || "request_error";
    const code = detail.error?.code;
    const retry = response.headers.get("retry-after");
    const hint = retry && /^\d+(\.\d+)?$/.test(retry) ? ", retry in " + retry + "s" : "";
    const requestId = response.headers.get("x-request-id");
    const reference = requestId ? ", request " + requestId : "";
    // Out of credit or past the billing limit: no retry clears it.
    const accountLimit = code === "insufficient_quota" || type === "insufficient_quota" ||
      /billing_hard_limit|billing_not_active/i.test(String(code || ""));
    const tag = accountLimit ? ", account limit" : "";
    const error = new Error(`OpenAI HTTP ${response.status} (${type}${code ? "/" + code : ""}${tag}) for model ${request.model}${hint}${reference}`);
    error.status = response.status;
    error.retryAfterS = retry && /^\d+(\.\d+)?$/.test(retry) ? Number(retry) : null;
    error.openaiAccountLimit = accountLimit;
    throw error;
  }
  return response.json();
}

export function openaiResult(response, { model = response?.model, search = false } = {}) {
  const output = Array.isArray(response?.output) ? response.output : [];
  const parts = output.filter((item) => item.type === "message")
    .flatMap((item) => item.content || []).filter((part) => part.type === "output_text");
  const text = parts.map((part) => part.text || "").join("");
  const sources = parts.flatMap((part) => part.annotations || [])
    .filter((a) => a.type === "url_citation" && /^https?:\/\//i.test(a.url || ""))
    .map((a) => ({ web: { uri: a.url, title: a.title } }));
  const searches = output.filter((item) => item.type === "web_search_call").length;
  const complete = response?.status === "completed";
  const truncated = response?.status === "incomplete" && response?.incomplete_details?.reason === "max_output_tokens";
  // Same rule as Claude: a grounded call counts only when it finished, really
  // searched and cites a source; a plain call keeps partial JSON for the
  // transcript recovery path.
  const usable = Boolean(text.trim()) && (search
    ? complete && searches > 0 && sources.length > 0
    : complete || truncated);
  const modelVersion = response?.model || model;
  return {
    text: usable ? text : "",
    modelVersion,
    candidates: [{
      finishReason: truncated ? "MAX_TOKENS" : complete ? "STOP" : String(response?.status || "unknown"),
      groundingMetadata: { groundingChunks: sources },
    }],
    usageMetadata: { ...openaiUsage(model, response?.usage, searches), usable },
  };
}

export function createOpenAiClient(timeout, env = process.env, fetchImpl = null) {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is required for the OpenAI fallback");
  const options = {
    apiKey, timeout,
    organization: env.OPENAI_ORG_ID?.trim(), project: env.OPENAI_PROJECT_ID?.trim(),
  };
  return {
    async generateContent(request) {
      const params = openaiRequest(request);
      const body = fetchImpl ? await fetchImpl(params) : await openaiFetch(options, params);
      const result = openaiResult(body, { model: params.model, search: Boolean(params.tools) });
      console.log(`    ↪ OpenAI fallback answered on ${result.modelVersion}`);
      return result;
    },
  };
}

// Even pacing (Owner Settings AI_CLAUDE_PACING, on unless 0 since 2027-01-05):
// build.mjs starts Claude calls evenly instead of in bursts, and a busy Claude
// is asked again three times instead of once. It keeps about 15 stock news reads
// a trading day on Claude that used to go to Gemini, and the grade reads those.
// The settings file reaches the Daily jobs only: the Sports scans always ask a
// busy Claude three times unless their own environment sets 0.
export function claudePacingOn(env = process.env) {
  return !/^(?:0|false|off)$/i.test(String(env.AI_CLAUDE_PACING ?? "").trim());
}
// One Claude retry on a plain rate limit (2026-12-03). With the Gemini
// fallback on, build.mjs sends a Claude 429 straight to Gemini, so a short
// burst limit used to hand the call to the weaker model. Wait out the
// retry-after (5 s when the header is missing) and try Claude again. With even
// pacing on there are two more, after at least 10 and 20 s, because calls
// refused together all waited the same 5 s and 33 of 56 were refused again
// (12 builds, Dec 21-22); each wait is then also stretched by a random 0-50%.
// A wait over 30 s, an account or spend limit, or a 429 after the last try
// still goes to Gemini as before. Without the fallback, build.mjs's own
// backoff retries. AI_CLAUDE_429_RETRY=0 turns it off.
export const CLAUDE_429_MAX_WAIT_S = 30;
const CLAUDE_429_WAITS_S = [5, 10, 20];
function claude429Tries(env = process.env) { return claudePacingOn(env) ? CLAUDE_429_WAITS_S.length : 1; }
export function claudeRateLimitWaitMs(error, { fallback = true, env = process.env, attempt = 0 } = {}) {
  if (!fallback || error?.status !== 429 || error?.accountLimit || attempt >= claude429Tries(env)) return null;
  if (/^(?:0|false|off)$/i.test(String(env.AI_CLAUDE_429_RETRY ?? "").trim())) return null;
  const asked = Number.isFinite(error.retryAfterS) ? error.retryAfterS : CLAUDE_429_WAITS_S[0];
  if (asked > CLAUDE_429_MAX_WAIT_S) return null;
  return Math.max(1, asked, attempt ? CLAUDE_429_WAITS_S[attempt] : 0) * 1000;
}

async function claudeSend(options, params, fallback) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await claudeFetch("", options, params);
    } catch (error) {
      const wait = claudeRateLimitWaitMs(error, { fallback, attempt });
      if (wait == null) throw error;
      const spread = claudePacingOn() ? Math.round(wait * (1 + Math.random() / 2)) : wait;
      console.log(`    ⌛ Claude rate limit on ${params.model}; waiting ${Math.round(spread / 1000)}s and trying Claude again before the fallback (${attempt + 1}/${claude429Tries()})`);
      await new Promise((resolve) => setTimeout(resolve, spread));
    }
  }
}

// A failure that another Sonnet may not share: the API turned this request or
// model down, or is overloaded. A timeout, a lost connection, a bad key or an
// account limit would hit Sonnet 5.5 too, so those go on to the next provider.
function sonnet55MayAnswer(error) {
  return Number.isInteger(error?.status) && !error.accountLimit && ![401, 402, 408].includes(error.status);
}

function addUsage(a, b) {
  const sum = { ...a };
  for (const [key, value] of Object.entries(b)) if (typeof value === "number") sum[key] = (a[key] || 0) + value;
  return sum;
}

export function createInsightClient(timeout, provider) {
  const explicit = Boolean(provider);
  // The OpenAI fallback only rides on the default client, like Gemini's: a
  // caller that names a provider keeps exactly that provider.
  const openai = !explicit && openaiFallbackEnabled() ? createOpenAiClient(timeout) : null;
  const primary = createPrimaryClient(timeout, provider, { optional: Boolean(openai) });
  if (!openai) return primary;
  return {
    async generateContent(request) {
      if (isOpenAiModel(request?.model)) return openai.generateContent(request);
      if (!primary) throw new Error(INSIGHT_KEY_NAME + " is required for " + INSIGHT_PROVIDER);
      return primary.generateContent(request);
    },
    caches: primary?.caches,
    batches: primary?.batches,
  };
}

function createPrimaryClient(timeout, provider, { optional = false } = {}) {
  const explicit = Boolean(provider);
  const fallback = !provider && INSIGHT_PROVIDER === "claude" && geminiFallbackEnabled();
  const openaiOn = !provider && openaiFallbackEnabled();
  provider ||= INSIGHT_PROVIDER;
  const name = keyName(provider);
  const apiKey = process.env[name]?.trim();
  if (!apiKey && !fallback) {
    if (optional) return null;
    throw new Error(name + " is required for " + provider);
  }
  if (provider === "gemini") {
    const { models, caches, batches } = new GoogleGenAI({ apiKey, httpOptions: { timeout } });
    return {
      generateContent: ({ cacheSystem, searchUses, ...request }) => models.generateContent(request),
      caches,
      batches: {
        create: request => batches.create(request),
        get: ({ name }) => batches.get({ name }),
      },
    };
  }
  const options = { apiKey, workspaceId: process.env.ANTHROPIC_WORKSPACE_ID?.trim(), timeout };
  const gemini = fallback ? createPrimaryClient(timeout, "gemini") : null;
  // A caller that names Claude (the Sports paragraphs) has no backoff of its
  // own, so it waits out a rate limit here too.
  const waitOut429 = Boolean(gemini) || openaiOn || explicit;
  const ask = async (request) => {
    const params = claudeRequest(request);
    const response = await claudeSend(options, params, waitOut429);
    return claudeResult(await response.json(), { model: params.model, search: Boolean(params.tools) });
  };
  return {
    async generateContent(request) {
      if (gemini && !isClaudeModel(request.model)) return gemini.generateContent(request);
      if (request.model !== CLAUDE_WRITEUP_MODEL) return ask(request);
      // A write-up Sonnet 5.6 did not answer (turned down, overloaded, refused,
      // broken JSON, all thinking and no text) is asked once more on Sonnet
      // 5.5, the model that wrote it before, instead of being lost.
      let first = null, reason;
      try {
        first = await ask(request);
        if (first.text) return first;
        reason = "no usable answer";
      } catch (error) {
        if (!sonnet55MayAnswer(error)) throw error;
        reason = "HTTP " + error.status;
      }
      console.log(`    ↪ ${CLAUDE_WRITEUP_MODEL}: ${reason}; asking ${CLAUDE_ANALYSIS_MODEL} once`);
      const second = await ask({ ...request, model: CLAUDE_ANALYSIS_MODEL });
      return {
        ...second, fallbackModel: CLAUDE_ANALYSIS_MODEL,
        ...(first ? { usageMetadata: { ...addUsage(second.usageMetadata, first.usageMetadata), extraUsd: first.usageMetadata.estimatedUsd, usable: second.usageMetadata.usable } } : {}),
      };
    },
    batches: claudeBatches(options),
  };
}
