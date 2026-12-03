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
    (!provider && geminiFallbackEnabled(env));
}

export function isClaudeModel(model) {
  return typeof model === "string" && model.startsWith("claude-");
}

export function geminiFallbackModel(model) {
  return model === SONNET ? "gemini-3.6-flash" : "gemini-3.1-flash-lite";
}

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
// Both Claude models share one account: when its credit or spend limit runs
// out, both stop at once (classifyAiError in build.mjs marks them together).
export const CLAUDE_INSIGHT_MODELS = Object.freeze([HAIKU, SONNET]);
export function insightModel(geminiModel, tier = "fast") {
  if (INSIGHT_PROVIDER === "gemini") return geminiModel;
  return tier === "analysis" ? SONNET : HAIKU;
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
function claudeUsage(model, usage, batch) {
  const input = usage.input_tokens || 0;
  const cached = usage.cache_read_input_tokens || 0;
  const writes = usage.cache_creation_input_tokens || 0;
  const hourWrites = usage.cache_creation?.ephemeral_1h_input_tokens || 0;
  const prompt = input + cached + writes;
  const output = usage.output_tokens || 0;
  const thoughts = usage.output_tokens_details?.thinking_tokens || 0;
  const searches = usage.server_tool_use?.web_search_requests || 0;
  const inputRate = model === SONNET ? 2 : (prompt > 100_000 ? 0.50 : 0.10);
  const cacheRate = model === SONNET ? 0.10 : inputRate / 10;
  const writeCost = inputRate * (1.25 * (writes - hourWrites) + 2 * hourWrites);
  const tokenCost = (inputRate * input + cacheRate * cached + writeCost + 5 * inputRate * output) / 1_000_000;
  const usd = tokenCost * (batch ? 0.5 : 1) + 0.01 * searches;
  return {
    promptTokenCount: prompt, cachedContentTokenCount: cached, candidatesTokenCount: output - thoughts,
    thoughtsTokenCount: thoughts, totalTokenCount: prompt + output, searchQueries: searches, estimatedUsd: usd,
  };
}

// `cacheSystem` (a request field, not a Gemini config field) marks the system
// prompt for Anthropic's prompt cache, for a pass that sends the same long
// instructions many times within five minutes. The Gemini wrapper drops it.
// `searchUses` (a request field, like cacheSystem) caps the web searches one
// grounded call may run; unset keeps 3. The Gemini wrapper drops it.
function claudeRequest({ model, contents, config, cacheSystem = false, searchUses }) {
  if (model !== HAIKU && model !== SONNET) throw new Error("Unsupported Claude insight model: " + model);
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
  const request = {
    model, max_tokens: config.maxOutputTokens, output_config: output,
    messages: [{ role: "user", content: contents }],
  };
  // Both models otherwise think by default. Keep the short extraction tasks'
  // existing output budgets available for the answer. Sonnet 5.5 uses
  // between_tools when it should answer without any up-front thinking.
  if (!useThinking) request.thinking = { type: model === SONNET ? "between_tools" : "disabled" };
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
  const text = blocks.map(block => block.text).join("");
  const usable = Boolean(text.trim()) && (search
    ? complete && foundResults && sources.length > 0
    : complete || message.stop_reason === "max_tokens");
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

// One Claude retry on a plain rate limit (2026-12-03). With the Gemini
// fallback on, build.mjs sends a Claude 429 straight to Gemini, so a short
// burst limit used to hand the call to the weaker model. Wait out the
// retry-after (5 s when the header is missing) and try Claude once more; a
// wait over 30 s, an account or spend limit, or a second 429 still goes to
// Gemini as before. Without the fallback, build.mjs's own backoff retries.
// AI_CLAUDE_429_RETRY=0 turns it off.
export const CLAUDE_429_MAX_WAIT_S = 30;
export function claudeRateLimitWaitMs(error, { fallback = true, env = process.env } = {}) {
  if (!fallback || error?.status !== 429 || error?.accountLimit) return null;
  if (/^(?:0|false|off)$/i.test(String(env.AI_CLAUDE_429_RETRY ?? "").trim())) return null;
  const s = Number.isFinite(error.retryAfterS) ? error.retryAfterS : 5;
  if (s > CLAUDE_429_MAX_WAIT_S) return null;
  return Math.max(1, s) * 1000;
}

export function createInsightClient(timeout, provider) {
  const fallback = !provider && INSIGHT_PROVIDER === "claude" && geminiFallbackEnabled();
  provider ||= INSIGHT_PROVIDER;
  const name = keyName(provider);
  const apiKey = process.env[name]?.trim();
  if (!apiKey && !fallback) throw new Error(name + " is required for " + provider);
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
  const gemini = fallback ? createInsightClient(timeout, "gemini") : null;
  return {
    async generateContent(request) {
      if (gemini && !isClaudeModel(request.model)) return gemini.generateContent(request);
      const params = claudeRequest(request);
      let response;
      try {
        response = await claudeFetch("", options, params);
      } catch (error) {
        const wait = claudeRateLimitWaitMs(error, { fallback: Boolean(gemini) });
        if (wait == null) throw error;
        console.log(`    ⌛ Claude rate limit on ${params.model}; waiting ${Math.round(wait / 1000)}s and trying Claude once more before Gemini`);
        await new Promise((resolve) => setTimeout(resolve, wait));
        response = await claudeFetch("", options, params);
      }
      return claudeResult(await response.json(), { model: params.model, search: Boolean(params.tools) });
    },
    batches: claudeBatches(options),
  };
}
