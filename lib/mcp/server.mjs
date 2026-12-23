// lib/mcp/server.mjs — the Mingstreet MCP endpoints (POST /mcp for stocks,
// POST /mcp/sports for the Owner Sports tools; one handler, one sign-in).
//
// Stateless Streamable HTTP, JSON responses (one SSE-framed message for a
// client that accepts only text/event-stream), no session IDs, batches OK:
//   * 2026-07-28 clients: per-request metadata, `server/discover`, and the
//     Mcp-Method / Mcp-Name headers (checked against the body when present).
//   * 2025-03-26 / 2025-06-18 / 2025-11-25 clients: `initialize` negotiates a
//     version; no Mcp-Session-Id is issued, so every request stands alone.
// Both families then use tools/list and tools/call. Every request is
// authorized on its own from the bearer token (lib/mcp/oauth.mjs).

import { createHash } from "node:crypto";
import { mcpEnabled, mcpOrigin, resourceMetadataUrl, verifyBearer, mcpScopeOf, mcpPath, MCP_SPORTS_SCOPE } from "./oauth.mjs";
import { toolsFor, toolDefinition, validateArgs, ToolError, TOOLS, splitSports } from "./tools.mjs";
import { PROMPTS, promptsFor, promptDefinition, getPrompt, completePromptArgument, PromptError } from "./prompts.mjs";
import { APP_CARDS, cardsFor, cardForUri, cardListing, cardContents, withAppMeta, cardsHash } from "./apps.mjs";
import { readOnlyStore, sportsReadOnlyStore, journalReadOnlyStore, bookSizesReader, sportsPayoutLogWriter, schwabTokenReader } from "./read-only-store.mjs";

export const SUPPORTED_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LEGACY_DEFAULT = "2025-11-25";
const MAX_BODY_BYTES = 64 * 1024;
const CALLS_PER_MINUTE = 120;
const LIVE_CALLS_PER_MINUTE = 20;
// The live Schwab tools are here too: up to 4 Schwab requests a call, so 20
// calls a minute stays under Schwab's ~120 requests a minute (audit 2026-12-13).
const LIVE_TOOLS = new Set(["get_live_quotes", "get_top_picks", "get_near_misses", "evaluate_position",
  "schwab_quotes", "schwab_option_chain", "schwab_price_history", "schwab_market", "schwab_fundamentals", "schwab_account", "schwab_orders", "schwab_transactions"]);
// The version carries a short hash of the whole tool catalog (names,
// descriptions, argument schemas) as semver build metadata, so a client that
// caches the tool list by server version sees a new version whenever a tool is
// added, removed or changed (2026-12-10: claude.ai kept a list from before
// `sports_futures` and the new team_odds text). The server is stateless, so it
// cannot send list_changed notifications; `listChanged` stays false.
// Since 1.3.0 (2026-12-22) the hash also covers the prompts (lib/mcp/prompts.mjs),
// and since 1.4.0 the answer cards (lib/mcp/apps.mjs). 1.5.0 (2026-12-23):
// Sports moved to its own address, /mcp/sports.
export const SERVER_BASE_VERSION = "1.5.0";
// The tool definitions as tools/list sends them: with the card link unless
// the cards are switched off (MCP_APPS=0).
export function listedDefinition(t, env = {}) {
  const def = toolDefinition(t);
  return env.MCP_APPS === "0" ? def : withAppMeta(def);
}
export function toolCatalogHash(tools = TOOLS, prompts = PROMPTS, cards = APP_CARDS) {
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const catalog = [...tools.map((t) => listedDefinition(t)).sort(byName), ...prompts.map((p) => ({ prompt: promptDefinition(p), tools: p.tools })).sort((a, b) => byName(a.prompt, b.prompt)), { cards: cardsHash(cards) }];
  return createHash("sha256").update(JSON.stringify(catalog)).digest("hex").slice(0, 10);
}
export const SERVER_INFO = Object.freeze({ name: "mingstreet", title: "Mingstreet research", version: `${SERVER_BASE_VERSION}+tools.${toolCatalogHash()}` });
export const SPORTS_SERVER_INFO = Object.freeze({ ...SERVER_INFO, name: "mingstreet-sports", title: "Mingstreet Sports" });
const serverInfoFor = (scope) => (scope === MCP_SPORTS_SCOPE ? SPORTS_SERVER_INFO : SERVER_INFO);
// What each address says about itself on initialize (rewritten 2026-12-23:
// the old text said Sports was NBA and NFL only and named none of the newer
// tools). With MCP_SPLIT_SPORTS off, /mcp carries both texts.
const STOCK_INSTRUCTIONS =
  "Mingstreet (mingstreet.app) is a stock and options research site covering about 80 US stocks and ETFs, plus a watch-only wide tier (the S&P 500 and Nasdaq-100). " +
  "Call list_features first: it names every page, the tool that reads it and the extra `datasets` behind it. " +
  "Data is saved research from scheduled site builds (several times per trading day), " +
  "so check `as_of` and `warnings` in every result and use get_live_quotes for current prices. " +
  "get_top_picks returns compact rows (pass `symbol` for one pick in full) and get_near_misses says why no pick is ready. " +
  "get_option_chain reads a stock's saved option chain; scan_options and price_strategy price ideas on it. " +
  "search and fetch find and read pages and stocks by keyword. " +
  "Everything is read-only research, not investment advice; no orders can be placed. " +
  "Owners also get value_stock (the Valuation lab), get_event_risk and get_event_desk (events before a trade), " +
  "evaluate_position ('hold, trim or exit?' for one held call, put or stock), get_book_exposure and stress_book (the Webull paper book as one position), " +
  "get_journal (their own dated market calls), schwab_* (live Schwab quotes, chains and history, and their read-only account, while signed in) " +
  "and get_trade_instructions (order-ready Top Picks fields for an agent with its own broker connector: a limit range, a valid-until time and agent_placeable). " +
  "prompts/list offers ready-made asks (check a stock, morning desk, check a position, book risk) that name the tools to call; " +
  "get_price_history and evaluate_position can show an answer card.";
const SPORTS_INSTRUCTIONS =
  "Mingstreet Sports is the Owners' private research for NBA, NFL, MLB and soccer (seven competitions in one feed; rows carry `league`): " +
  "game logs, forecasts, the sportsbooks' read-only prices and pick'em entry checks. " +
  "Start with sports_game_day (one report per game) or sports_best_bets (the day's ranked picks with reasons). " +
  "sports_list_games and sports_find_players give the ids; sports_get_game and sports_get_player give the detail; " +
  "sports_get_board lists every posted PrizePicks line; sports_team_odds prices game bets; " +
  "sports_compare_books and sports_line_moves show the books; sports_distribution gives ranges. " +
  "sports_evaluate_entry checks a 1-6 pick entry as the Pick Builder does and returns a Pick Builder link to save it on the site; " +
  "an entry with a payout is added to the payout log (never stakes), the only thing these tools write. " +
  "Data is saved by the twice-daily data job and the props scans, so check `as_of`, `data_check` and `warnings`. " +
  "Chances are research, not advice; nothing is bet or placed. " +
  "prompts/list offers tonight's slate and an entry check; sports_game_day can show an answer card.";
export function instructionsFor(scope, env = {}, origin = "") {
  if (scope === MCP_SPORTS_SCOPE) return `${SPORTS_INSTRUCTIONS} Stock and options tools are a separate server at ${origin}/mcp.`;
  if (!splitSports(env)) return `${STOCK_INSTRUCTIONS} Owners also get the sports_* tools here. ${SPORTS_INSTRUCTIONS}`;
  return `${STOCK_INSTRUCTIONS} Owner Sports tools are a separate server at ${origin}/mcp/sports; add it as its own connector.`;
}

// Browser-based MCP clients (ChatGPT, Claude, Le Chat, Copilot, the MCP
// Inspector, ...) send an Origin. Access is a bearer token in the
// Authorization header, never a cookie, so a page on another site cannot ride
// the owner's login: any https origin (and a local inspector) may call, and
// still needs its own token. Plain http from a non-local host is refused.
const ALLOWED_BROWSER_ORIGINS = [/^https:\/\/[a-z0-9.-]+(:\d+)?$/i, /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/];

// Per-instance call budget. Vercel instances are short-lived, so this only
// blunts bursts; owner-only access and zero AI calls are the real cost guard.
const buckets = new Map();
function overBudget(subject, now, limit) {
  const minute = Math.floor(now / 60_000);
  const b = buckets.get(subject);
  if (!b || b.minute !== minute) {
    if (buckets.size > 500) buckets.clear();
    buckets.set(subject, { minute, n: 1 });
    return false;
  }
  return ++b.n > limit;
}

const rpcResult = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id, code, message, data) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });

function originAllowed(req, origin) {
  const o = req.headers?.origin;
  if (!o) return true;
  return o === origin || ALLOWED_BROWSER_ORIGINS.some((re) => re.test(o));
}

function setCors(req, res) {
  const o = req.headers?.origin;
  if (!o) return;
  res.setHeader("Access-Control-Allow-Origin", o);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID");
  res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id");
  res.setHeader("Access-Control-Max-Age", "600");
}

function unauthorized(req, res, env, error, scope) {
  const origin = mcpOrigin(req, env);
  res.setHeader(
    "WWW-Authenticate",
    `Bearer resource_metadata="${resourceMetadataUrl(origin, scope)}", scope="mingstreet.owner"${error ? `, error="${error}"` : ""}`,
  );
  return res.status(401).json(rpcError(null, -32001, "Sign in to Mingstreet to use this server"));
}

function readJsonBody(req) {
  let b;
  try { b = req.body; } catch { return { error: "parse" }; } // Vercel's getter throws on bad JSON
  if (b == null || b === "") return { error: "empty" };
  if (typeof b === "string" || Buffer.isBuffer(b)) {
    const text = b.toString();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return { error: "too_large" };
    try { return { body: JSON.parse(text) }; } catch { return { error: "parse" }; }
  }
  if (typeof b === "object") {
    if (Buffer.byteLength(JSON.stringify(b)) > MAX_BODY_BYTES) return { error: "too_large" };
    return { body: b };
  }
  return { error: "parse" };
}

function principalLabel(p) {
  if (p.via === "owner-key") return "owner-key";
  return p.sub ? createHash("sha256").update(p.sub).digest("base64url").slice(0, 12) : "anon";
}

function textResult(envelope) {
  return {
    content: [{ type: "text", text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    isError: false,
  };
}

function toolErrorResult(code, message) {
  const payload = { error: { code, message } };
  return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload, isError: true };
}

// Some clients accept only an event stream; they get the same single reply
// framed as one SSE message. Everyone else gets plain JSON.
function wantsEventStream(req) {
  const accept = String(req.headers?.accept || "").toLowerCase();
  return accept.includes("text/event-stream") && !accept.includes("application/json") && !accept.includes("*/*");
}

function send(req, res, status, body) {
  if (body == null) return res.status(status).end();
  if (status === 200 && wantsEventStream(req)) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    return res.status(200).end(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
  }
  return res.status(status).json(body);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// A person who opens /mcp or /mcp/sports in a browser gets a short page saying
// what it is and how to add it, instead of a bare 405. It names no tools
// (they are Owner-only).
function infoPage(res, origin, scope) {
  const sports = scope === MCP_SPORTS_SCOPE;
  const url = escapeHtml(`${origin}${mcpPath(scope)}`);
  const other = escapeHtml(`${origin}${mcpPath(sports ? "stocks" : MCP_SPORTS_SCOPE)}`);
  const name = sports ? "Mingstreet Sports MCP server" : "Mingstreet MCP server";
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(200).end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${name}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#1b1b1f;background:#fff}code{background:#f1f1f4;padding:2px 5px;border-radius:4px}@media (prefers-color-scheme:dark){body{color:#e8e8ec;background:#141417}code{background:#26262b}}</style></head>
<body><h1>${name}</h1><p>This address is for AI apps, not browsers. Add <code>${url}</code> as a custom connector (remote MCP server, Streamable HTTP) in ChatGPT, Claude, Cursor, VS Code, Gemini CLI or any other MCP client, then sign in with Discord.</p>
<p>${sports ? "The stock and options tools are a separate connector" : "The Sports tools are a separate connector"}: <code>${other}</code>. One Discord sign-in works for both.</p>
<p>Access is Owner-only and read-only. Server details: <code>${escapeHtml(origin)}/.well-known/mcp.json</code>. Setup guide: <code>docs/mcp.md</code> in the site repository.</p></body></html>`);
}

// /.well-known/mcp.json (and /.well-known/mcp/server-card.json): a public
// description of this server for AI apps, registries and people setting one
// up: where to connect, which transport and how to sign in. It names no tools
// (they are Owner-only) and reveals nothing an unauthenticated 401 does not.
export function serverCard(req, res, { env = process.env } = {}) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (!mcpEnabled(env) || env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  const origin = mcpOrigin(req, env);
  res.setHeader("Cache-Control", "public, max-age=300");
  return res.status(200).json({
    name: "app.mingstreet/research",
    title: SERVER_INFO.title,
    description: `Read-only stock and options research from mingstreet.app (about 80 US stocks and ETFs): grades, Top Picks, option chains, flow, macro and more. Owner-only. The Owner Sports tools are a separate server at ${origin}/mcp/sports.`,
    version: SERVER_INFO.version,
    websiteUrl: origin,
    remotes: [{ type: "streamable-http", url: `${origin}/mcp` }],
    // The second address (2026-12-23): same sign-in, Sports tools only.
    related: [{ name: "app.mingstreet/sports", title: SPORTS_SERVER_INFO.title, remotes: [{ type: "streamable-http", url: `${origin}/mcp/sports` }], protectedResourceMetadata: resourceMetadataUrl(origin, MCP_SPORTS_SCOPE) }],
    protocolVersions: SUPPORTED_VERSIONS,
    capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
    authentication: {
      required: true,
      schemes: ["oauth2", "bearer"],
      oauth2: { protectedResourceMetadata: resourceMetadataUrl(origin), authorizationServer: origin, dynamicClientRegistration: true, pkce: "S256", scopes: ["mingstreet.owner"] },
      bearer: "Optional Owner key for clients without OAuth; off unless the site owner turns it on.",
    },
    readOnly: true,
    aiCalls: 0,
  });
}

const MAX_BATCH = 20;
// Tool calls run one after another inside one function run (10 s on Vercel
// Hobby), so a batch may carry only a few of them.
const MAX_BATCH_TOOL_CALLS = 4;

export async function handleMcpRequest(req, res, deps = {}) {
  const env = deps.env || process.env;
  const now = deps.now || Date.now;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  const origin = mcpOrigin(req, env);
  const scope = deps.scope || mcpScopeOf(req);
  setCors(req, res);

  if (!mcpEnabled(env) || env.PRIVATE_DATA_ENABLED !== "1") return res.status(404).json({ error: "not found" });
  if (!originAllowed(req, origin)) return res.status(403).json(rpcError(null, -32000, "Origin not allowed"));
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "GET" && /text\/html/i.test(String(req.headers?.accept || "")) && !/text\/event-stream/i.test(String(req.headers?.accept || ""))) {
    return infoPage(res, origin, scope);
  }
  if (req.method !== "POST") {
    // No server-initiated stream: this server never pushes messages.
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json(rpcError(null, -32000, "Use POST for MCP requests"));
  }

  // --- authorization: every request on its own -----------------------------
  let principal = await verifyBearer(req, env).catch(() => null);
  if (!principal) {
    if (req.headers?.authorization) return unauthorized(req, res, env, "invalid_token", scope);
    if (env.MCP_PUBLIC_ACCESS !== "1") return unauthorized(req, res, env, undefined, scope);
    principal = { sub: null, name: null, client: null, owner: false };
  }

  // --- protocol checks --------------------------------------------------------
  const headerVersion = req.headers?.["mcp-protocol-version"];
  if (headerVersion && !SUPPORTED_VERSIONS.includes(String(headerVersion))) {
    return res.status(400).json(rpcError(null, -32600, `Unsupported MCP-Protocol-Version ${headerVersion}`, { supported: SUPPORTED_VERSIONS }));
  }
  const parsed = readJsonBody(req);
  if (parsed.error === "too_large") return res.status(413).json(rpcError(null, -32600, "Request too large"));
  if (parsed.error) return res.status(400).json(rpcError(null, -32700, "Parse error"));
  const msg = parsed.body;
  const ctx = { req, res, env, now, origin, principal, deps, scope };

  // JSON-RPC batches (sent by some 2025-03-26 clients): each message is
  // answered on its own; notifications in the batch get no entry.
  if (Array.isArray(msg)) {
    if (!msg.length || msg.length > MAX_BATCH) return res.status(400).json(rpcError(null, -32600, `A batch needs 1 to ${MAX_BATCH} messages`));
    const replies = [];
    let toolCalls = 0;
    for (const one of msg) {
      if (one?.method === "tools/call" && ++toolCalls > MAX_BATCH_TOOL_CALLS && one.id != null) {
        replies.push(rpcError(one.id, -32600, `At most ${MAX_BATCH_TOOL_CALLS} tool calls per batch; send the rest separately`));
        continue;
      }
      const r = await dispatch(one, ctx, { batch: true });
      if (r.body) replies.push(r.body);
    }
    return replies.length ? send(req, res, 200, replies) : res.status(202).end();
  }
  const r = await dispatch(msg, ctx, { batch: false });
  if (r.headers) for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v);
  return send(req, res, r.status, r.body);
}

async function dispatch(msg, { req, env, now, origin, principal, deps, scope }, { batch }) {
  const reply = (status, body, headers) => ({ status, body, headers });
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return reply(400, rpcError(msg?.id, -32600, "Invalid request"));
  }
  if (!batch) {
    const headerMethod = req.headers?.["mcp-method"];
    if (headerMethod && headerMethod !== msg.method) return reply(400, rpcError(msg.id, -32600, "Mcp-Method header does not match the request body"));
    const headerName = req.headers?.["mcp-name"];
    if (headerName && ["tools/call", "prompts/get"].includes(msg.method) && headerName !== msg.params?.name) {
      return reply(400, rpcError(msg.id, -32600, `Mcp-Name header does not match the ${msg.method === "prompts/get" ? "prompt" : "tool"} name`));
    }
  }

  // Notifications and client responses get 202 with no body.
  if (msg.id === undefined || msg.id === null) return reply(202, null);
  if (!["string", "number"].includes(typeof msg.id)) return reply(400, rpcError(null, -32600, "Invalid id"));

  const id = msg.id;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};
  const capabilities = { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } };

  switch (msg.method) {
    case "initialize": {
      const requested = String(params.protocolVersion || "");
      const version = SUPPORTED_VERSIONS.includes(requested) ? requested : LEGACY_DEFAULT;
      return reply(200, rpcResult(id, { protocolVersion: version, capabilities, serverInfo: serverInfoFor(scope), instructions: instructionsFor(scope, env, origin) }), { "MCP-Protocol-Version": version });
    }
    case "server/discover":
      return reply(200, rpcResult(id, { supportedVersions: SUPPORTED_VERSIONS, capabilities, serverInfo: serverInfoFor(scope), instructions: instructionsFor(scope, env, origin) }));
    case "ping":
      return reply(200, rpcResult(id, {}));
    case "logging/setLevel":
      // Nothing is logged to clients; accept so clients that set a level go on.
      return reply(200, rpcResult(id, {}));
    case "tools/list": {
      // Filtered per principal: an anonymous caller never sees Owner tool
      // names, arguments or descriptions.
      const list = toolsFor(principal, env, scope).map((t) => listedDefinition(t, env));
      return reply(200, rpcResult(id, { tools: list, ttlMs: 300_000, cacheScope: "private" }));
    }
    case "resources/list": {
      // The answer cards this caller's tools use (lib/mcp/apps.mjs).
      const cards = env.MCP_APPS === "0" ? [] : cardsFor(toolsFor(principal, env, scope));
      return reply(200, rpcResult(id, { resources: cards.map(cardListing), ttlMs: 300_000, cacheScope: "private" }));
    }
    case "resources/read": {
      const uri = typeof params.uri === "string" ? params.uri : "";
      const card = env.MCP_APPS === "0" ? null : cardForUri(toolsFor(principal, env, scope), uri);
      // Same answer for a card this caller can't see and one that doesn't exist.
      if (!card) return reply(200, rpcError(id, -32002, `Resource not found: ${uri.slice(0, 80)}`));
      log({ resource: card.name, outcome: "ok", who: principalLabel(principal), client: principal.client });
      return reply(200, rpcResult(id, cardContents(card)));
    }
    case "resources/templates/list":
      return reply(200, rpcResult(id, { resourceTemplates: [] }));
    case "prompts/list": {
      // Same filter as the tools: a prompt shows only when every tool it
      // names is in this caller's list (lib/mcp/prompts.mjs).
      const list = promptsFor(toolsFor(principal, env, scope)).map(promptDefinition);
      return reply(200, rpcResult(id, { prompts: list, ttlMs: 300_000, cacheScope: "private" }));
    }
    case "prompts/get": {
      const name = typeof params.name === "string" ? params.name : "";
      const prompt = promptsFor(toolsFor(principal, env, scope)).find((p) => p.name === name);
      // Same answer whether the prompt is Owner-only or does not exist.
      if (!prompt) return reply(200, rpcError(id, -32602, `Unknown prompt: ${name.slice(0, 60)}`));
      try {
        const out = getPrompt(prompt, params.arguments);
        log({ prompt: name, outcome: "ok", who: principalLabel(principal), client: principal.client });
        return reply(200, rpcResult(id, out));
      } catch (err) {
        if (err instanceof PromptError) return reply(200, rpcError(id, -32602, err.message.slice(0, 200)));
        throw err;
      }
    }
    case "completion/complete": {
      const ref = params.ref && typeof params.ref === "object" ? params.ref : {};
      const prompt = ref.type === "ref/prompt" ? promptsFor(toolsFor(principal, env, scope)).find((p) => p.name === ref.name) : null;
      const completion = prompt ? completePromptArgument(prompt, params.argument?.name, params.argument?.value) : { values: [], hasMore: false };
      return reply(200, rpcResult(id, { completion }));
    }
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const tool = toolsFor(principal, env, scope).find((t) => t.name === name);
      const started = now();
      if (!tool) {
        // Same answer whether the tool is Owner-only or does not exist.
        log({ tool: name.slice(0, 40), outcome: "unknown_tool", who: principalLabel(principal), client: principal.client });
        // A tool this caller may use at the other address says where it is.
        const otherScope = scope === MCP_SPORTS_SCOPE ? "stocks" : MCP_SPORTS_SCOPE;
        if (toolsFor(principal, env, otherScope).some((t) => t.name === name)) {
          return reply(200, rpcError(id, -32602, `Unknown tool here: ${name.slice(0, 60)} is on the ${otherScope === MCP_SPORTS_SCOPE ? "Sports" : "stock"} server at ${origin}${mcpPath(otherScope)}`));
        }
        return reply(200, rpcError(id, -32602, `Unknown tool: ${name.slice(0, 60)}`));
      }
      if (overBudget(principal.sub || "anon", started, CALLS_PER_MINUTE)) {
        return reply(200, rpcResult(id, toolErrorResult("QUOTA_EXCEEDED", `Over ${CALLS_PER_MINUTE} calls per minute; wait a moment`)));
      }
      // Tools that call Yahoo get a tighter budget so an agent can't get the
      // site's shared Yahoo access throttled for real visitors.
      if (LIVE_TOOLS.has(name) && overBudget(`live:${principal.sub || "anon"}`, started, LIVE_CALLS_PER_MINUTE)) {
        return reply(200, rpcResult(id, toolErrorResult("QUOTA_EXCEEDED", `Live tools are limited to ${LIVE_CALLS_PER_MINUTE} calls per minute; wait a moment`)));
      }
      // Tools only ever see a get-only store (lib/mcp/read-only-store.mjs);
      // Sports tools get one that reads Sports records and nothing else, the
      // journal tool one that reads the journal record and nothing else.
      const base = deps.store || (await import("../datastore.mjs")).store;
      const store = readOnlyStore(base);
      const ctx = { principal, store, sportsStore: sportsReadOnlyStore(base), journalStore: journalReadOnlyStore(base), bookSizes: tool.bookExposure || tool.eventDesk ? bookSizesReader(base) : null, payoutLog: tool.payoutLog ? sportsPayoutLogWriter(base) : null, schwabStore: /^schwab_/.test(name) || name === "evaluate_position" ? schwabTokenReader(base) : null, env, origin, now, fetchQuote: deps.fetchQuote, fetchContract: deps.fetchContract, topPicksLive: deps.topPicksLive, loadPropSources: deps.loadPropSources, nflWeather: deps.nflWeather };
      try {
        const args = validateArgs(tool.inputSchema, params.arguments);
        const envelope = await tool.run(ctx, args);
        log({ tool: name, outcome: "ok", ms: now() - started, who: principalLabel(principal), client: principal.client });
        return reply(200, rpcResult(id, textResult(envelope)));
      } catch (err) {
        const code = err instanceof ToolError ? err.code : "UNAVAILABLE";
        const message = err instanceof ToolError ? err.message : "Mingstreet data is temporarily unavailable; try again shortly";
        if (!(err instanceof ToolError)) console.error("mcp tool failed", { tool: name, message: String(err?.message || err).slice(0, 300) });
        log({ tool: name, outcome: code, ms: now() - started, who: principalLabel(principal), client: principal.client });
        return reply(200, rpcResult(id, toolErrorResult(code, message)));
      }
    }
    default:
      return reply(200, rpcError(id, -32601, `Method not found: ${String(msg.method).slice(0, 60)}`));
  }
}

function log(fields) {
  console.log(JSON.stringify({ evt: "mcp.call", ...fields }));
}

export { TOOLS };
