// Smoke test for the Mingstreet MCP server (lib/mcp/) and its OAuth layer.
// No network: Discord and the store are faked. Run: node scripts/mcp-smoke.mjs
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const ENV = {
  PRIVATE_DATA_ENABLED: "1",
  SESSION_SECRET: "test-session-secret-0123456789abcdef",
  DISCORD_CLIENT_ID: "dc-id",
  DISCORD_CLIENT_SECRET: "dc-secret",
  DISCORD_GUILD_ID: "guild-1",
  DISCORD_TOPPICKS_ROLE_ID: "owner-role",
};
Object.assign(process.env, ENV);
delete process.env.MCP_PUBLIC_ACCESS;
delete process.env.MCP_ENABLED;
delete process.env.MCP_TOKEN_VERSION;

const { handleMcpRequest, SUPPORTED_VERSIONS, SERVER_INFO, SERVER_BASE_VERSION, toolCatalogHash } = await import("../lib/mcp/server.mjs");
const oauth = await import("../lib/mcp/oauth.mjs");
const { boundedJson, TOOLS, FEATURE_KEYS, FEATURE_DATASETS, NOT_SERVED_KEYS } = await import("../lib/mcp/tools.mjs");
const { default: authHandler, mcpRouteOf } = await import("../api/auth/[action].js");

const HOST = "mingstreet.test";
const ORIGIN = `https://${HOST}`;

function mkReq({ method = "GET", query = {}, headers = {}, body } = {}) {
  return { method, query, body, headers: { host: HOST, "x-forwarded-proto": "https", ...headers }, url: "/" };
}
function mkRes() {
  const res = {
    statusCode: 200, headers: {}, body: undefined, ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    status(c) { this.statusCode = c; return this; },
    json(v) { this.body = v; this.ended = true; return this; },
    end(v) { if (v !== undefined) this.body = v; this.ended = true; return this; },
  };
  return res;
}
async function call(fn, reqOpts, ...rest) {
  const req = mkReq(reqOpts), res = mkRes();
  await fn(req, res, ...rest);
  return res;
}
function cookiesFrom(res) {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return Object.fromEntries(list.map((c) => { const [kv] = c.split(";"); const i = kv.indexOf("="); return [kv.slice(0, i), decodeURIComponent(kv.slice(i + 1))]; }));
}
const cookieHeader = (obj) => Object.entries(obj).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");

// ---- fake store -------------------------------------------------------------
const now = Date.parse("2026-11-02T15:00:00Z");
const files = {
  "audit-report.json": { finishedAt: "2026-11-30T08:27:22Z", results: { "psych.reactive": { state: "pass", items: [{ subject: "a" }] } } },
  "briefs.json": { builtAtIso: "2026-11-02T14:00:00Z", current: { headline: "Stocks rise", sections: Array.from({ length: 40 }, (_, i) => ({ symbol: i === 3 ? "NVDA" : "SPY", text: "x".repeat(2000) })) } },
  "market-analysis.json": { builtAtIso: "2026-11-02T14:00:00Z", macroRegime: { band: "risk-on" } },
  "grades.json": { builtAtIso: "2026-11-02T14:00:00Z", gradeModelVersion: 9, regimeBand: "neutral", minConviction: 4, grades: {
    NVDA: { symbol: "NVDA", side: "call", total: 8, conviction: 8, recommendation: { tier: "strong" }, pillars: { trend: { score: 3 }, flow: 2 }, spot: 200, sector: "Semis", rsi: 61.123456789, ivPctile: 40 },
    AAPL: { symbol: "AAPL", side: "put", total: -5, conviction: 5, recommendation: { tier: "lean" }, pillars: {}, spot: 230, sector: "Hardware", rsi: 45, ivPctile: 20 },
  } },
  "NVDA.json": { builtAtIso: "2026-11-02T14:00:00Z", symbol: "NVDA", spot: 200, technicals: { rsi: 61 }, fundamentals: { revenue: 1e11 },
    news: Array.from({ length: 30 }, (_, i) => ({ title: "n" + i })), sessionToken: "must-not-leak",
    priceSeries: { t: ["2026-10-30", "2026-10-31", "2026-11-02"], o: [1, 2, 3], h: [1, 2, 3], l: [1, 2, 3], c: [190, 195, 200], v: [10, 20, 30] },
    bigSection: { rows: Array.from({ length: 500 }, (_, i) => ({ i, note: "y".repeat(50) })) },
    quoteAsOf: "2026-11-02T14:58:00Z",
    chains: Object.fromEntries(["2026-11-06", "2026-11-20"].map((d) => [String(Date.parse(d + "T00:00:00Z") / 1000), {
      c: [180, 185, 190, 195, 200, 205, 210, 215, 220].map((s) => ({ s, b: Math.max(0.05, 202 - s), a: Math.max(0.1, 203 - s), l: 202.5 - s, iv: 0.45, oi: 1000, v: 50 })),
      p: [180, 190, 200, 210].map((s) => ({ s, b: Math.max(0.05, s - 199), a: Math.max(0.1, s - 198), l: null, iv: 0.5, oi: 500, v: 5 })),
    }])) },
  "heatmap.json": { builtAtIso: "2026-11-02T14:00:00Z", tickers: [{ t: "NVDA", n: "NVIDIA Corporation", s: "Technology", i: "Semiconductors" }, { t: "AAPL", n: "Apple Inc.", s: "Technology", i: "Consumer Electronics" }] },
  "picks-run-2026-10-30.json": { builtAtIso: "2026-10-30T19:31:00Z", runs: [{ at: "2026-10-30T15:00:00Z", scored: [{ symbol: "NVDA", total: 9 }] }] },
  "quant-history.json": { days: Array.from({ length: 30 }, (_, i) => ({ d: new Date(Date.parse("2026-09-20T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10), impliedCorr: 0.1 })) },
  "picks-outcomes.json": { v: 1, keys: ["d", "et", "s"], rows: Array.from({ length: 30 }, (_, i) => [new Date(Date.parse("2026-10-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10), "11:07", i % 2 ? "NVDA" : "AAPL"]) },
  "evidence-board.json": { v: 1, builtAt: "2026-11-02T14:10:00.000Z", asOf: "2026-11-02", tests: [] },
  "link-map.json": { asOf: "2026-11-02", nodes: { "ticker:NVDA": { type: "ticker", symbol: "NVDA" }, "industry:semis": { type: "industry", label: "Semis" } },
    edges: [{ from: "industry:semis", to: "ticker:NVDA", kind: "industry-member" }, { from: "industry:semis", to: "ticker:AMD", kind: "industry-member" }, { from: "ticker:NVDA", to: "ticker:TSM", kind: "supplier" }] },
  "sector-rotation-log.json": { entries: Array.from({ length: 40 }, (_, i) => ({ date: new Date(Date.parse("2026-09-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10), leader: "XLK" })) },
  "picks-accuracy.json": { builtAtIso: "2026-11-02T14:00:00Z",
    open: [{ symbol: "NVDA", side: "call", entryDate: "2026-10-28T15:05:00Z", optionPnlPct: 12, entrySpot: 190, lastSpot: 200,
      contract: { structure: "long", strike: 200, expiry: 1797638400, mid: 10 }, marks: Array.from({ length: 400 }, (_, i) => ({ i, note: "m".repeat(80) })) }],
    closed: [
      { symbol: "AAPL", side: "put", status: "hit-target", outcome: "win", optionPnlPct: 25, entryDate: "2026-10-20T15:05:00Z", exitDate: "2026-10-30T19:30:00Z", contract: { structure: "debit_vertical", longStrike: 230, shortStrike: 220, netDebit: 4, expiry: 1797638400 } },
      { symbol: "MSFT", side: "call", status: "hit-stop-prem", outcome: "loss", optionPnlPct: -50, entryDate: "2026-10-01T15:05:00Z", exitDate: "2026-10-10T19:30:00Z", contract: { structure: "long", strike: 500, mid: 8, expiry: 1797638400 } },
    ],
    allTimeStats: { closed: 40 } },
  "transcript-NVDA.json": { builtAtIso: "2026-11-02T14:00:00Z", symbol: "NVDA", quarter: "Q3 2026", summary: "Strong quarter", session: "regular" },
  "picks-changes.json": { builtAtIso: "2026-11-02T14:00:00Z", events: [{ symbol: "NVDA", kind: "in" }] },
  "volume-flags.json": { scannedAt: "2026-11-02T15:00:00Z", marketState: "REGULAR", tickers: [] },
  "regime-history.json": { builtAtIso: "2026-11-02T14:00:00Z", days: [{ d: "2026-11-02", band: "risk-on" }] },
  "unified-signal.json": { builtAtIso: "2026-11-02T14:00:00Z", validUntil: "2026-11-02T14:30:00Z", rows: [] },
  "picks-fills.json": { rows: [{ secret: true }] },
  "webull-paper-ledger.json": { rows: [] },
};
// Top Picks fixture that reaches the site's real approval step (which, on the
// site, saves market holds). A sharp sell-off makes it hold the pick.
{
  const { topPicksMarket } = await import("../lib/top-picks-market.mjs");
  const asOf = new Date(now - 60_000).toISOString();
  const macroRegime = { state: "neutral", stress: 0, dataQuality: { sufficient: true }, axes: { indexes: { score: 0, available: true }, vix: { score: 0, available: true } },
    inputs: { indexes: { asOf, spy: { pctChange1d: 0 }, qqq: { pctChange1d: 0 } }, vix: { asOf, value: 18 } } };
  const assessment = topPicksMarket.assess({ macroRegime, asOf });
  files["picks.json"] = { builtAtIso: asOf, rosterMeta: { marketAssessment: assessment, actionableBar: 7, turnedAway: [
    { sym: "AMD", side: "call", total: 6.5, gate: "below-strong" }, { sym: "NVDA", side: "call", total: 10, gate: "picked" }, { sym: "TSLA", side: "put", total: -7.2, gate: "ai-wait" }, { sym: "AMD", side: "call", total: 6.5, gate: "sector-cap" }] },
    picks: [{ symbol: "NVDA", side: "call", stockConviction: 10, optionAdjustedConviction: 10, tradeScore: 10, total: 10, group: "actionable", entry: { now: true },
      marketAdjustment: topPicksMarket.score(assessment, { conviction: 10 }), marketApproval: { held: false } }] };
}
const shockQuotes = async () => ({ legs: { spy: { pctChange1d: -3, asOf: new Date(now).toISOString() }, qqq: { pctChange1d: -4, asOf: new Date(now).toISOString() }, vix: { value: 35, pctChange1d: 20, asOf: new Date(now).toISOString() } } });
// Every write-capable method records the attempt; the MCP must never call one.
const writeAttempts = [];
const store = { backend: "memory", async get(k) { return k in files ? Buffer.from(JSON.stringify(files[k])) : null; } };
for (const m of ["put", "del", "list", "withLease", "publishGeneration", "gcGenerations", "rawPut", "rawDel", "rawList"]) store[m] = async (...a) => { writeAttempts.push([m, a[0]]); return { busy: false, result: null }; };
// The live single-contract quote (evaluate_position); null = Yahoo had none.
let contractFake = null;
const deps = (extra = {}) => ({ env: { ...ENV, ...extra }, store, now: () => now, fetchQuote: async (s) => (s === "QQQ" ? { spot: 632.6, bid: 717.24, ask: 717.49, marketState: "POSTPOST" } : { spot: 101, bid: 100.95, ask: 101.05, marketState: "REGULAR" }), fetchContract: async (...a) => (contractFake ? contractFake(...a) : null), topPicksLive: shockQuotes });

// ---- fake Discord -----------------------------------------------------------
let discordRoles = ["owner-role"];
let discordUser = { id: "u-owner", username: "owner" };
// Like Discord: a refresh token works once (it rotates), access tokens last
// `discordLife` seconds, and `discordDown` answers 503 everywhere.
let discordLife = 604800;
let discordDown = false;
let discordRefreshCalls = 0;
const usedDiscordRefresh = new Set();
globalThis.fetch = async (url, init = {}) => {
  url = String(url);
  if (discordDown && url.includes("discord.com")) return new Response("{}", { status: 503 });
  if (url.endsWith("/oauth2/token")) {
    const p = new URLSearchParams(init.body);
    if (p.get("grant_type") === "refresh_token") {
      discordRefreshCalls++;
      const rt = p.get("refresh_token");
      if (rt === "revoked" || usedDiscordRefresh.has(rt)) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      usedDiscordRefresh.add(rt);
    }
    return new Response(JSON.stringify({ access_token: "dat-" + randomBytes(4).toString("hex"), refresh_token: "drt-" + randomBytes(4).toString("hex"), expires_in: discordLife }), { status: 200 });
  }
  if (url.includes("/guilds/guild-1/member")) return new Response(JSON.stringify({ roles: discordRoles, user: discordUser }), { status: 200 });
  return new Response("not found", { status: 404 });
};

// ---- metadata ---------------------------------------------------------------
{
  const prm = await call(oauth.protectedResourceMetadata, {});
  assert.equal(prm.body.resource, `${ORIGIN}/mcp`);
  assert.deepEqual(prm.body.authorization_servers, [ORIGIN]);
  const asm = await call(oauth.authorizationServerMetadata, {});
  assert.equal(asm.body.issuer, ORIGIN);
  assert.deepEqual(asm.body.code_challenge_methods_supported, ["S256"]);
  assert.equal(asm.body.registration_endpoint, `${ORIGIN}/oauth/register`);
  assert.deepEqual(asm.body.token_endpoint_auth_methods_supported, ["none", "client_secret_post", "client_secret_basic"]);
  // Routed through the auth function, as vercel.json rewrites do.
  const routed = await call(authHandler, { query: { action: "mcp-meta", kind: "resource" } });
  assert.equal(routed.body.resource, `${ORIGIN}/mcp`);
}

// ---- registration -----------------------------------------------------------
const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
let clientId;
{
  for (const bad of [["javascript:alert(1)"], ["http://evil.example/cb"], ["https://x.example/cb#frag"], []]) {
    const r = await call(oauth.register, { method: "POST", body: { redirect_uris: bad } });
    assert.equal(r.statusCode, 400, "rejects " + JSON.stringify(bad));
  }
  const ok = await call(oauth.register, { method: "POST", body: { redirect_uris: [REDIRECT, "http://localhost:6274/oauth/callback"], client_name: "ChatGPT" } });
  assert.equal(ok.statusCode, 201);
  assert.equal(ok.body.token_endpoint_auth_method, "none");
  clientId = ok.body.client_id;
}

// ---- authorize --------------------------------------------------------------
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const authQuery = { client_id: clientId, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "client-state", resource: `${ORIGIN}/mcp`, scope: "mingstreet.owner" };
{
  const badRedirect = await call(oauth.authorize, { query: { ...authQuery, redirect_uri: "https://evil.example/cb" } });
  assert.equal(badRedirect.statusCode, 400);
  assert.match(badRedirect.body, /did not register/);
  const badClient = await call(oauth.authorize, { query: { ...authQuery, client_id: "forged" } });
  assert.equal(badClient.statusCode, 400);
  // Malformed requests never redirect (no open redirector before consent).
  const noPkce = await call(oauth.authorize, { query: { ...authQuery, code_challenge: undefined } });
  assert.equal(noPkce.statusCode, 400);
  assert.match(noPkce.body, /PKCE/);
  const badResource = await call(oauth.authorize, { query: { ...authQuery, resource: "https://other.example/mcp" } });
  assert.equal(badResource.statusCode, 400);
  assert.equal(badResource.headers.location, undefined);
}

const consentOf = (r) => decodeURIComponent(/consent=([^"]+)"/.exec(r.body)[1]);
async function fullLogin(query = authQuery) {
  const consentPage = await call(oauth.authorize, { query });
  assert.equal(consentPage.statusCode, 200);
  assert.match(consentPage.body, /Connect “ChatGPT” to Mingstreet/);
  assert.match(consentPage.body, /chatgpt\.com/);
  const consent = consentOf(consentPage);
  const opened = cookiesFrom(consentPage);
  const toDiscord = await call(oauth.authorize, { query: { consent }, headers: { cookie: cookieHeader(opened) } });
  assert.equal(toDiscord.statusCode, 302);
  const discordUrl = new URL(toDiscord.headers.location);
  assert.equal(discordUrl.hostname, "discord.com");
  assert.equal(discordUrl.searchParams.get("redirect_uri"), `${ORIGIN}/api/auth/discord-callback`);
  const jar = { ...opened, ...cookiesFrom(toDiscord) };
  assert.ok(jar.stonks_mcp_pending && jar.stonks_oauth_state);
  const cb = await call(authHandler, { query: { action: "discord-callback", code: "discord-code", state: discordUrl.searchParams.get("state") }, headers: { cookie: cookieHeader(jar) } });
  return { cb, jar, consent, discordState: discordUrl.searchParams.get("state") };
}

let accessToken, refreshToken;
{
  const { cb } = await fullLogin();
  assert.equal(cb.statusCode, 302);
  const back = new URL(cb.headers.location);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get("state"), "client-state");
  assert.equal(back.searchParams.get("iss"), ORIGIN);
  const set = cookiesFrom(cb);
  assert.equal(set.stonks_session, undefined, "MCP login does not mint a site session");
  const code = back.searchParams.get("code");

  const wrongVerifier = await call(oauth.token, { method: "POST", body: { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: randomBytes(32).toString("base64url") } });
  assert.equal(wrongVerifier.body.error, "invalid_grant");
  const other = (await call(oauth.register, { method: "POST", body: { redirect_uris: [REDIRECT] } })).body.client_id;
  const wrongClient = await call(oauth.token, { method: "POST", body: { grant_type: "authorization_code", code, client_id: other, redirect_uri: REDIRECT, code_verifier: verifier } });
  assert.equal(wrongClient.body.error, "invalid_grant");
  const tok = await call(oauth.token, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ORIGIN}/mcp` }).toString() });
  assert.equal(tok.statusCode, 200, JSON.stringify(tok.body));
  assert.equal(tok.body.token_type, "Bearer");
  accessToken = tok.body.access_token;
  refreshToken = tok.body.refresh_token;
}

// The connect page and the Discord step belong to one browser.
{
  const COOKIE = oauth.connectCookie(true);
  const open = (cookie, extra = {}) => call(oauth.authorize, { query: authQuery, headers: { ...(cookie ? { cookie } : {}), ...extra } });
  const next = (consent, cookie, extra = {}) => call(oauth.authorize, { query: { consent }, headers: { ...(cookie ? { cookie } : {}), ...extra } });
  const refused = (r, why) => {
    assert.equal(r.statusCode, 400, why);
    assert.equal(r.headers.location, undefined, why);
    assert.equal(r.headers["set-cookie"], undefined, why);
    assert.match(r.body, /Start again from your AI app/, why);
  };
  const one = await open(), two = await open();
  assert.match(String(one.headers["set-cookie"]), /^__Host-stonks_mcp_connect=[A-Za-z0-9_-]{43}; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(one.headers["cache-control"], "no-store");
  const id = cookiesFrom(one)[COOKIE], id2 = cookiesFrom(two)[COOKIE];
  assert.notEqual(id, id2, "each browser gets its own id");
  assert.ok(!one.body.includes(id), "the page never shows the id");
  refused(await next(consentOf(one)), "no cookie");
  refused(await next(consentOf(one), cookieHeader({ [COOKIE]: id2 })), "the cookie of another browser");
  for (const bad of ["", "x", id + "x", id.slice(1), "undefined"]) refused(await next(consentOf(one), cookieHeader({ [COOKIE]: bad })), "a made-up cookie " + bad);
  refused(await next(consentOf(one), cookieHeader({ stonks_mcp_connect: id })), "the name without its prefix, on https");
  const { tokens, hashId } = await import("../lib/mcp/tokens.mjs");
  const { br, ...bare } = await tokens.verifyConsent(ENV, consentOf(one));
  assert.equal(br, hashId(id));
  refused(await next(await tokens.signConsent(ENV, bare), cookieHeader({ [COOKIE]: id })), "a page from before this check");
  assert.equal((await next("not-a-token", cookieHeader({ [COOKIE]: id }))).statusCode, 400);
  const go = await next(consentOf(one), cookieHeader({ [COOKIE]: id }));
  assert.equal(go.statusCode, 302);
  assert.equal(new URL(go.headers.location).hostname, "discord.com");
  const pending = await tokens.verifyPending(ENV, cookiesFrom(go).stonks_mcp_pending);
  assert.equal(pending.br, undefined);
  assert.equal(pending.ruri, REDIRECT);
  // Two connect pages open in one browser both work, and so does a double click.
  const again = await open(cookieHeader({ [COOKIE]: id }));
  assert.equal(cookiesFrom(again)[COOKIE], id);
  for (const c of [consentOf(again), consentOf(one), consentOf(one)]) assert.equal((await next(c, cookieHeader({ [COOKIE]: id }))).statusCode, 302);
  // Discord's answer counts only in the browser that was sent to Discord.
  const state = new URL(go.headers.location).searchParams.get("state");
  const answer = (cookie) => call(authHandler, { query: { action: "discord-callback", code: "discord-code", state }, headers: cookie ? { cookie } : {} });
  for (const cookie of [undefined, cookieHeader({ [COOKIE]: id2 }), cookieHeader({ stonks_oauth_state: "0".repeat(32) })]) {
    const r = await answer(cookie);
    assert.match(r.headers.location, /denied=state/);
    assert.ok(!cookiesFrom(r).stonks_session);
  }
  // Discord down at that moment: no code, no session, and a later try works.
  discordDown = true;
  const down = await answer(cookieHeader({ [COOKIE]: id, ...cookiesFrom(go) }));
  assert.match(down.headers.location, /^\/welcome\.html\?denied=/);
  assert.ok(!cookiesFrom(down).stonks_session);
  discordDown = false;
  const done = await fullLogin();
  assert.ok(new URL(done.cb.headers.location).searchParams.get("code"));
  assert.equal(cookiesFrom(done.cb)[COOKIE], "", "the id is cleared once the app is connected");
  assert.match([].concat(done.cb.headers["set-cookie"]).find((c) => c.startsWith(COOKIE)), /Max-Age=0; Path=\/; HttpOnly; Secure/);
  refused(await next(done.consent, cookieHeader(cookiesFrom(done.cb))), "after it is cleared");
  // A local copy on http has no __Host- cookies.
  const http = { "x-forwarded-proto": "http" };
  const local = await call(oauth.authorize, { query: { ...authQuery, resource: undefined }, headers: http });
  assert.deepEqual(Object.keys(cookiesFrom(local)), ["stonks_mcp_connect"]);
  assert.doesNotMatch(String(local.headers["set-cookie"]), /Secure/);
  assert.equal((await next(consentOf(local), cookieHeader(cookiesFrom(local)), http)).statusCode, 302);
}

// A stale pending cookie never hijacks an ordinary site login.
{
  const { jar } = await fullLogin();
  const siteState = "site-login-state";
  const cb = await call(authHandler, { query: { action: "discord-callback", code: "c", state: siteState }, headers: { cookie: cookieHeader({ ...jar, stonks_oauth_state: siteState }) } });
  assert.equal(cb.headers.location, "/?tab=quant");
  assert.ok(cookiesFrom(cb).stonks_session);
}
// Non-owner Discord accounts never get a code.
{
  discordRoles = ["someone-else"];
  const { cb } = await fullLogin();
  assert.match(cb.headers.location, /denied=role/);
  discordRoles = ["owner-role"];
}
// Clients that insist on a client secret (client_secret_post / _basic) get one
// derived from their signed id; PKCE is still required, and a wrong secret fails.
{
  for (const method of ["client_secret_post", "client_secret_basic"]) {
    const reg = await call(oauth.register, { method: "POST", body: { redirect_uris: [REDIRECT], client_name: "ChatGPT", token_endpoint_auth_method: method } });
    assert.equal(reg.statusCode, 201);
    assert.equal(reg.body.token_endpoint_auth_method, method);
    assert.equal(reg.body.client_secret, oauth.clientSecretFor(ENV, reg.body.client_id));
    assert.equal(reg.body.client_secret_expires_at, 0);
    const cid = reg.body.client_id, secret = reg.body.client_secret;
    const { cb } = await fullLogin({ ...authQuery, client_id: cid });
    const code = new URL(cb.headers.location).searchParams.get("code");
    const basicOf = (sec) => ({ authorization: "Basic " + Buffer.from(encodeURIComponent(cid) + ":" + encodeURIComponent(sec)).toString("base64") });
    const send = (sec, extra = {}) => method === "client_secret_post"
      ? call(oauth.token, { method: "POST", body: { client_id: cid, client_secret: sec, ...extra } })
      : call(oauth.token, { method: "POST", headers: basicOf(sec), body: extra });
    const codeGrant = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier };
    const wrong = await send("not-the-secret", codeGrant);
    assert.equal(wrong.statusCode, 401, method);
    assert.equal(wrong.body.error, "invalid_client");
    const okTok = await send(secret, codeGrant);
    assert.equal(okTok.statusCode, 200, method + " " + JSON.stringify(okTok.body));
    const refreshed = await send(secret, { grant_type: "refresh_token", refresh_token: okTok.body.refresh_token });
    assert.equal(refreshed.statusCode, 200, method + " refresh");
    assert.equal((await send(secret.slice(1), { grant_type: "refresh_token", refresh_token: okTok.body.refresh_token })).statusCode, 401);
  }
  const secretMethodsOnPublic = await call(oauth.token, { method: "POST", body: { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, client_secret: "guess" } });
  assert.equal(secretMethodsOnPublic.statusCode, 401, "a public client cannot be talked into a made-up secret");
}

// Public discovery paths (vercel.json rewrites) reach the right handler,
// whether the function sees the original path or the rewrite destination.
{
  const route = (url) => mcpRouteOf({ url, query: {} });
  assert.deepEqual(route("/mcp/"), { action: "mcp" });
  assert.deepEqual(route("/.well-known/openid-configuration"), { action: "mcp-meta", kind: "as" });
  assert.deepEqual(route("/mcp/.well-known/openid-configuration"), { action: "mcp-meta", kind: "as" });
  assert.deepEqual(route("/.well-known/oauth-protected-resource/mcp"), { action: "mcp-meta", kind: "resource" });
  assert.deepEqual(route("/.well-known/oauth-authorization-server"), { action: "mcp-meta", kind: "as" });
  assert.deepEqual(route("/.well-known/mcp.json"), { action: "mcp-meta", kind: "card" });
  assert.deepEqual(route("/.well-known/mcp/server-card.json"), { action: "mcp-meta", kind: "card" });
  // The server card: where to connect and how to sign in, no tool names.
  const card = await call(authHandler, { query: { action: "mcp-meta", kind: "card" } });
  assert.equal(card.statusCode, 200, JSON.stringify(card.body));
  assert.deepEqual(card.body.remotes, [{ type: "streamable-http", url: `${ORIGIN}/mcp` }]);
  assert.equal(card.body.authentication.oauth2.protectedResourceMetadata, `${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
  assert.ok(!/get_top_picks|sports_/.test(JSON.stringify(card.body)));
  // The version carries the tool catalog hash, so a client that caches the
  // tool list by version re-reads it when a tool changes (2026-12-10).
  assert.equal(card.body.version, SERVER_INFO.version);
  assert.match(SERVER_INFO.version, /^\d+\.\d+\.\d+\+tools\.[0-9a-f]{10}$/);
  assert.ok(SERVER_INFO.version.startsWith(`${SERVER_BASE_VERSION}+tools.`));
  assert.equal(toolCatalogHash(), toolCatalogHash([...TOOLS].reverse()), "order of the catalog does not change the hash");
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS.slice(1)), "removing a tool changes the hash");
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS.map((t, i) => (i === 0 ? { ...t, description: t.description + " " } : t))), "a changed description changes the hash");
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS.map((t, i) => (i === 0 ? { ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, x: { type: "string" } } } } : t))), "a changed schema changes the hash");
  const cardOff = await call(authHandler, { query: { action: "mcp-meta", kind: "card" } });
  assert.equal(cardOff.headers["access-control-allow-origin"], "*");
  assert.deepEqual(route("/oauth/token/"), { action: "mcp-oauth", step: "token" });
  assert.equal(route("/.well-known/security.txt"), null);
  const { readFile } = await import("node:fs/promises");
  const vercel = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  const mcpRewrites = vercel.rewrites.filter((r) => r.destination.startsWith("/api/auth/mcp"));
  for (const need of ["/mcp", "/mcp/", "/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server", "/.well-known/openid-configuration", "/mcp/.well-known/openid-configuration"]) {
    assert.ok(mcpRewrites.some((r) => r.source === need), "vercel.json rewrites " + need);
  }
  for (const r of mcpRewrites) {
    const src = r.source.replace(":step(register|authorize|token)", "token");
    const dest = r.destination.replace(":step", "token");
    const byPath = route(src), byDest = route(dest);
    assert.ok(byPath, "routes " + src);
    assert.deepEqual(byPath, byDest, `${src} and ${dest} agree`);
  }
}

// ---- /mcp ---------------------------------------------------------------------
const auth = { authorization: `Bearer ${accessToken}` };
async function rpc(method, params, { headers = auth, extra = {}, scope } = {}) {
  const r = await call((req, res) => handleMcpRequest(req, res, { ...deps(extra), ...(scope ? { scope } : {}) }), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: { jsonrpc: "2.0", id: 1, method, params } });
  return r;
}
{
  const anon = await rpc("tools/list", {}, { headers: {} });
  assert.equal(anon.statusCode, 401);
  assert.match(anon.headers["www-authenticate"], /resource_metadata="https:\/\/mingstreet\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
  const forged = await rpc("tools/list", {}, { headers: { authorization: "Bearer abc.def.ghi" } });
  assert.equal(forged.statusCode, 401);
  assert.match(forged.headers["www-authenticate"], /invalid_token/);
  // A token minted for another origin (audience) is refused.
  const otherOrigin = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: { ...auth, host: "preview.example" }, body: { jsonrpc: "2.0", id: 1, method: "ping" } });
  assert.equal(otherOrigin.statusCode, 401);
  // Revoke-all switch.
  assert.equal((await rpc("ping", {}, { extra: { MCP_TOKEN_VERSION: "2" } })).statusCode, 401);
  // Kill switch.
  assert.equal((await rpc("ping", {}, { extra: { MCP_ENABLED: "0" } })).statusCode, 404);

  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(init.body.result.protocolVersion, "2025-06-18");
  assert.equal(init.headers["mcp-session-id"], undefined);
  assert.equal(init.body.result.serverInfo.version, SERVER_INFO.version);
  assert.equal(init.body.result.capabilities.tools.listChanged, false);
  assert.equal((await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "old", version: "1" } })).body.result.protocolVersion, "2024-11-05");
  const initUnknown = await rpc("initialize", { protocolVersion: "1999-01-01" });
  assert.equal(initUnknown.body.result.protocolVersion, "2025-11-25");
  const disc = await rpc("server/discover", { _meta: { "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" } } }, { headers: { ...auth, "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" } });
  assert.deepEqual(disc.body.result.supportedVersions, SUPPORTED_VERSIONS);
  assert.equal(disc.body.result.serverInfo.version, SERVER_INFO.version);
  const mismatch = await rpc("tools/list", {}, { headers: { ...auth, "mcp-method": "tools/call" } });
  assert.equal(mismatch.statusCode, 400);
  const badVersion = await rpc("tools/list", {}, { headers: { ...auth, "mcp-protocol-version": "2024-01-01" } });
  assert.equal(badVersion.statusCode, 400);
  // Bearer-only auth: any https browser origin may call with its own token,
  // a page without one gets 401, and plain http from a remote host is refused.
  const otherSite = await rpc("ping", {}, { headers: { ...auth, origin: "https://chat.mistral.ai" } });
  assert.equal(otherSite.statusCode, 200);
  assert.equal(otherSite.headers["access-control-allow-origin"], "https://chat.mistral.ai");
  const noToken = await rpc("ping", {}, { headers: { origin: "https://evil.example" } });
  assert.equal(noToken.statusCode, 401);
  const plainHttp = await rpc("ping", {}, { headers: { ...auth, origin: "http://evil.example" } });
  assert.equal(plainHttp.statusCode, 403);
  assert.equal((await rpc("ping", {}, { headers: { ...auth, origin: "http://localhost:6274" } })).statusCode, 200, "the local MCP Inspector");
  assert.deepEqual((await rpc("resources/templates/list", {})).body.result, { resourceTemplates: [] });
  const note = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: auth, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
  assert.equal(note.statusCode, 202);
  // Batches (2025-03-26 clients): one reply per request, none for notifications.
  const batch = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: auth, body: [{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }] });
  assert.equal(batch.statusCode, 200);
  assert.deepEqual(batch.body.map((b) => b.id), [1, 2]);
  assert.ok(batch.body[1].result.tools.length > 0);
  const noteBatch = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: auth, body: [{ jsonrpc: "2.0", method: "notifications/initialized" }] });
  assert.equal(noteBatch.statusCode, 202);
  const bigBatch = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: auth, body: Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })) });
  assert.equal(bigBatch.statusCode, 400);
  const callBatch = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: auth, body: Array.from({ length: 5 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "list_features", arguments: {} } })) });
  assert.equal(callBatch.statusCode, 200);
  assert.equal(callBatch.body.filter((b) => b.result).length, 4, "four tool calls run");
  assert.match(callBatch.body[4].error.message, /At most 4 tool calls/);
  const get = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "GET", headers: auth });
  assert.equal(get.statusCode, 405);
  const getSse = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "GET", headers: { ...auth, accept: "text/event-stream" } });
  assert.equal(getSse.statusCode, 405, "no server-initiated stream");
  // A person opening /mcp in a browser gets a page, with no tool names on it.
  const page = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "GET", headers: { accept: "text/html,application/xhtml+xml" } });
  assert.equal(page.statusCode, 200);
  assert.match(String(page.body), /Mingstreet MCP server/);
  assert.ok(!/get_top_picks|sports_/.test(String(page.body)));
  // A client that accepts only an event stream gets one SSE-framed message.
  const sse = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: { ...auth, accept: "text/event-stream" }, body: { jsonrpc: "2.0", id: 7, method: "ping" } });
  assert.equal(sse.statusCode, 200);
  assert.match(String(sse.headers["content-type"]), /text\/event-stream/);
  assert.match(String(sse.body), /^event: message\ndata: \{"jsonrpc":"2.0","id":7,"result":\{\}\}\n\n$/);
  const both = await rpc("ping", {}, { headers: { ...auth, accept: "application/json, text/event-stream" } });
  assert.deepEqual(both.body, { jsonrpc: "2.0", id: both.body.id, result: {} }, "JSON when the client takes both");
  assert.deepEqual((await rpc("logging/setLevel", { level: "info" })).body.result, {});

  // Each website has its own catalog, even with a stale pre-split setting.
  const stockList = await rpc("tools/list", {});
  const sportsList = await rpc("tools/list", {}, { scope: "sports" });
  const stockNames = stockList.body.result.tools.map((t) => t.name);
  const sportsNames = sportsList.body.result.tools.map((t) => t.name);
  assert.ok(stockNames.length > 30 && !stockNames.some((n) => n.startsWith("sports_")), "/mcp has no Sports tool");
  assert.ok(sportsNames.length >= 28 && sportsNames.every((n) => n.startsWith("sports_")), "the Sports endpoint has only Sports tools");
  assert.deepEqual([...stockNames, ...sportsNames].sort(), TOOLS.map((t) => t.name).sort(), "the two lists are the whole catalog");
  const joined = await rpc("tools/list", {}, { extra: { MCP_SPLIT_SPORTS: "0" } });
  assert.deepEqual(joined.body.result.tools, stockList.body.result.tools, "a stale switch cannot join catalogs");
  assert.deepEqual((await rpc("tools/list", {}, { scope: "sports", extra: { MCP_SPLIT_SPORTS: "0" } })).body.result.tools.map((t) => t.name), sportsNames, "the Sports endpoint works either way");
  assert.deepEqual((await rpc("tools/list", {}, { scope: "sports", extra: { SPORTS_ENABLED: "0" } })).body.result.tools, [], "Sports off empties /mcp/sports");
  const stockBytes = Buffer.byteLength(JSON.stringify(stockList.body.result.tools)), allBytes = Buffer.byteLength(JSON.stringify([...stockList.body.result.tools, ...sportsList.body.result.tools]));
  assert.ok(stockBytes < allBytes * 0.6, `the stock list is under 60% of the joined list (${stockBytes} of ${allBytes} bytes)`);
  const list = { body: { result: { tools: [...stockList.body.result.tools, ...sportsList.body.result.tools] } } };
  // Every tool is read-only except the Sports entry check, which appends to the payout log (2026-12-02).
  assert.ok(list.body.result.tools.every((t) => t.annotations.readOnlyHint === (t.name !== "sports_evaluate_entry")));
  assert.ok(list.body.result.tools.every((t) => !t.annotations.destructiveHint));
  // Every advertised tool fits what OpenAI, Anthropic and Gemini accept: a
  // plain name, a description under 1,024 characters and a schema in the
  // common subset (an object, typed properties, no map-only keywords).
  const portable = new Set(["type", "properties", "required", "additionalProperties", "description", "enum", "items", "minimum", "maximum", "maxLength", "minLength", "pattern", "maxItems", "minItems", "title", "default"]);
  const checkSchema = (sch, where) => {
    for (const [k, v] of Object.entries(sch)) {
      assert.ok(portable.has(k), `${where}: keyword "${k}" is not portable`);
      if (k === "properties") for (const [p, ps] of Object.entries(v)) { assert.ok(ps.type || ps.enum, `${where}.${p} has a type`); assert.ok(!Array.isArray(ps.type), `${where}.${p} has one type`); checkSchema(ps, `${where}.${p}`); }
      if (k === "items" || (k === "additionalProperties" && typeof v === "object")) checkSchema(v, `${where}[${k}]`);
    }
  };
  // Name every over-long description at once, not only the first one found.
  const tooLong = list.body.result.tools.filter((t) => t.description.length > 1024).map((t) => `${t.name} (${t.description.length})`);
  assert.deepEqual(tooLong, [], `tool descriptions over 1,024 characters: ${tooLong.join(", ")}`);
  // Headroom (2026-12-23): 19 descriptions sat at 950-1,021 characters and
  // were cut; keep every one at 960 or less so the next addition still fits.
  const nearLimit = list.body.result.tools.filter((t) => t.description.length > 960).map((t) => `${t.name} (${t.description.length})`);
  assert.deepEqual(nearLimit, [], `tool descriptions over 960 characters: ${nearLimit.join(", ")}`);
  for (const t of list.body.result.tools) {
    assert.match(t.name, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.equal(t.inputSchema.type, "object", t.name);
    checkSchema(t.inputSchema, t.name);
  }
}

// ---- slim output: no opaque news links, no repeated notes ---------------------------
{
  const { tidyResults, REPEATED_TEXT } = await import("../lib/mcp/tools.mjs");
  const gnews = "https://news.google.com/rss/articles/" + "C".repeat(300) + "?oc=5";
  const note = "The closing line is the last line a pregame scan saw. ".repeat(4);
  const out = tidyResults({
    headlines: [{ title: "NVDA drops", publisher: "Yahoo Finance", bodyPublisher: "Yahoo Finance", link: gnews, bodyLink: gnews, sourceId: "e502d11a", publishedAt: "2026-11-10T20:00:37.000Z" },
      { title: "Direct story", publisher: "Reuters", link: "https://www.reuters.com/x", bodyLink: "https://www.reuters.com/x" }],
    summary: { closing_line: { n: 3, note } },
    by_stat: { points: { closing_line: { n: 1, note } }, assists: { closing_line: { n: 2, note } } },
  });
  assert.deepEqual(out.headlines[0], { title: "NVDA drops", publisher: "Yahoo Finance", publishedAt: "2026-11-10T20:00:37.000Z" });
  assert.deepEqual(out.headlines[1], { title: "Direct story", publisher: "Reuters", link: "https://www.reuters.com/x" }, "a real link is kept once");
  assert.equal(out.summary.closing_line.note, note, "the first copy of a note is kept");
  assert.equal(out.by_stat.points.closing_line.note, REPEATED_TEXT);
  assert.equal(out.by_stat.assists.closing_line.note, REPEATED_TEXT);
}

// ---- forgiving arguments: the forms models actually send ------------------------
{
  const callTool = async (name, args) => (await rpc("tools/call", { name, arguments: args })).body.result;
  const asString = await callTool("get_live_quotes", JSON.stringify({ tickers: ["SPY"] }));
  assert.equal(asString.isError, false, "arguments sent as a JSON string");
  const csv = await callTool("get_live_quotes", { tickers: "SPY, AAPL" });
  assert.equal(csv.isError, false, JSON.stringify(csv.structuredContent));
  const one = await callTool("get_live_quotes", { tickers: "SPY" });
  assert.equal(one.isError, false, "one ticker as a plain string");
  const numText = await callTool("get_stock_grades", { limit: "3" });
  assert.equal(numText.isError, false, "an integer sent as text");
  const nulls = await callTool("get_stock_grades", { limit: null });
  assert.equal(nulls.isError, false, "null for an optional argument");
  const unknown = await callTool("get_stock_grades", { bogus: 1 });
  assert.equal(unknown.isError, true);
  assert.match(unknown.structuredContent.error.message, /allowed: /, "the error lists the allowed arguments");
  const notNum = await callTool("get_stock_grades", { limit: "three" });
  assert.equal(notNum.isError, true, "text that is not a number still fails");
}

async function tool(name, args, opts) {
  const r = await rpc("tools/call", { name, arguments: args }, opts);
  return r.body.result ?? r.body;
}
{
  const lf = await tool("list_features", {});
  assert.equal(lf.isError, false);
  const feats = lf.structuredContent.results.features;
  assert.ok(feats.find((f) => f.id === "market" && f.access === "owner"));
  assert.ok(!feats.some((f) => f.id.startsWith("sports-")), "Sports pages stay out of the MCP feature list");
  assert.ok(lf.structuredContent.results.covered_symbols.includes("NVDA"));

  const brief = await tool("get_feature", { feature_id: "brief" });
  assert.equal(brief.isError, false);
  assert.equal(brief.structuredContent.ai_calls, 0);
  assert.equal(brief.structuredContent.as_of, "2026-11-02T14:00:00Z");
  const vol = await tool("get_feature", { feature_id: "volume" });
  assert.equal(vol.structuredContent.as_of, "2026-11-02T15:00:00Z", "scanner payloads are dated by their scan time");
  assert.ok(!vol.structuredContent.warnings.some((w) => /UNDATED_SOURCE/.test(w)));
  assert.ok(Buffer.byteLength(brief.content[0].text) <= 60_000);
  const briefNvda = await tool("get_feature", { feature_id: "brief", ticker: "nvda" });
  assert.equal(briefNvda.structuredContent.results.matches.length, 1);
  const pathed = await tool("get_feature", { feature_id: "market", path: "macroRegime" });
  assert.equal(pathed.structuredContent.results.band, "risk-on");
  assert.equal(pathed.structuredContent.access, "owner");
  // Report keys can hold dots ("psych.reactive" in the audit report).
  const dotted = await tool("get_feature", { feature_id: "quant", dataset: "audit", path: "results.psych.reactive.items.0" });
  assert.equal(dotted.isError, false, JSON.stringify(dotted.structuredContent?.error));
  assert.equal(dotted.structuredContent.results.subject, "a");
  for (const id of ["picks-fills", "webull-paper-ledger", "../picks-fills"]) {
    const denied = await tool("get_feature", { feature_id: id });
    assert.equal(denied.isError, true);
    assert.equal(denied.structuredContent.error.code, "NOT_FOUND");
  }
  const redirect = await tool("get_feature", { feature_id: "track" });
  assert.equal(redirect.structuredContent.error.code, "USE_TOOL");
  const extraArg = await tool("get_feature", { feature_id: "brief", key: "picks-fills.json" });
  assert.equal(extraArg.structuredContent.error.code, "INVALID_INPUT");

  const stock = await tool("get_stock", { ticker: "NVDA" });
  assert.equal(stock.isError, false);
  const text = stock.content[0].text;
  assert.ok(!text.includes("must-not-leak"), "secret-named fields are dropped");
  assert.ok(stock.structuredContent.results.available_sections.some((s) => s.section === "bigSection"));
  assert.equal(stock.structuredContent.results.data.bigSection, undefined);
  const stockFull = await tool("get_stock", { ticker: "NVDA", sections: ["bigSection", "sessionToken"] });
  assert.ok(stockFull.structuredContent.results.data.bigSection);
  assert.ok(!stockFull.content[0].text.includes("must-not-leak"));
  assert.equal(stock.structuredContent.results.available_sections.find((s) => s.section === "priceSeries").read_with, "get_price_history");
  const stockSeries = await tool("get_stock", { ticker: "NVDA", sections: ["priceSeries"] });
  assert.ok(stockSeries.structuredContent.warnings.includes('USE_TOOL: read "priceSeries" with get_price_history.'), "a series section points to its own tool");
  const uncovered = await tool("get_stock", { ticker: "ZZZZ" });
  assert.equal(uncovered.structuredContent.error.code, "NOT_COVERED");
  assert.equal(stock.structuredContent.results.credit_read, undefined, "no Booms & busts file, no credit read");
  files["history-rhymes-owner.json"] = { version: 1, builtAtIso: new Date(now - 60_000).toISOString(), asOf: "2026-11-02", stage: { id: "boom", label: "Boom" }, buildout: [{ symbol: "NVDA", role: "supplier", model: { pdPct: 0.1, spreadBp: 0 }, cds: [], flags: [] }], others: [] };
  const credit = (await tool("get_stock", { ticker: "NVDA" })).structuredContent.results.credit_read;
  assert.equal(credit.role, "supplier");
  assert.equal(credit.model.pdPct, 0.1);
  assert.equal(credit.market_stage, "Boom");
  assert.match(credit.note, /not a market CDS quote/);
  const hrOwner = await tool("get_feature", { feature_id: "history-rhymes", dataset: "owner" });
  assert.equal(hrOwner.isError, false, JSON.stringify(hrOwner));
  assert.equal(hrOwner.structuredContent.access, "owner");
  delete files["history-rhymes-owner.json"];

  const ph = await tool("get_price_history", { ticker: "NVDA", bars: 2 });
  assert.deepEqual(ph.structuredContent.results.bars.map((b) => b.c), [195, 200]);

  const grades = await tool("get_stock_grades", { side: "call" });
  assert.deepEqual(grades.structuredContent.results.rows.map((r) => r.symbol), ["NVDA"]);
  assert.equal(grades.structuredContent.results.rows[0].pillars.trend, 3);
  assert.equal(grades.structuredContent.results.rows[0].rsi, 61.1235, "every tool rounds long float tails");

  const quotes = await tool("get_live_quotes", { tickers: ["NVDA", "AAPL"] });
  assert.equal(quotes.structuredContent.results.quotes.length, 2);
  const tooMany = await tool("get_live_quotes", { tickers: Array.from({ length: 11 }, () => "NVDA") });
  assert.equal(tooMany.structuredContent.error.code, "INVALID_INPUT");
  // One symbol the MCP cannot quote no longer fails the batch; a book far
  // from the last price is left out (2026-12-11).
  const mixed = await tool("get_live_quotes", { tickers: ["NVDA", "^VIX", "QQQ", "ZZZZ"] });
  assert.equal(mixed.isError, false, JSON.stringify(mixed.structuredContent).slice(0, 300));
  const mq = Object.fromEntries(mixed.structuredContent.results.quotes.map((q) => [q.symbol, q]));
  assert.deepEqual(Object.keys(mq).sort(), ["NVDA", "QQQ", "ZZZZ", "^VIX"]);
  assert.ok(mq["^VIX"].error && mq.ZZZZ.error && mq.NVDA.spot === 101 && mq.NVDA.bid === 100.95, "refused rows carry their own error; good rows keep the book");
  assert.ok(mq.QQQ.spot === 632.6 && mq.QQQ.bid === null && mq.QQQ.ask === null && /13\.4% from the last price/.test(mq.QQQ.book_note), JSON.stringify(mq.QQQ));
  assert.ok(mixed.structuredContent.warnings.some((w) => /^NOT_QUOTED: \^VIX, ZZZZ/.test(w)) && mixed.structuredContent.warnings.some((w) => /^STALE_BOOK: .*QQQ/.test(w)));
  assert.equal((await tool("get_live_quotes", { tickers: ["^VIX"] })).structuredContent.error.code, "INVALID_INPUT", "nothing quotable: the refusal stands");

  const tp = await tool("get_top_picks", {});
  assert.equal(tp.isError, false, JSON.stringify(tp).slice(0, 400));
  assert.equal(tp.structuredContent.results.picks[0].symbol, "NVDA");
  assert.equal(tp.structuredContent.results.picks[0].market_approval.held, true, "the live market check still runs");
  assert.equal(tp.structuredContent.results.total_picks, 1);
  assert.ok(tp.structuredContent.results.gated_names.turnedAway.includes("TSLA"), "gate lists come back as names");
  const tpOne = await tool("get_top_picks", { symbol: "nvda" });
  assert.equal(tpOne.isError, false, JSON.stringify(tpOne).slice(0, 300));
  assert.equal(tpOne.structuredContent.results.pick.symbol, "NVDA");
  assert.equal(tpOne.structuredContent.results.pick.marketApproval.held, true, "symbol returns the full pick");
  assert.equal((await tool("get_top_picks", { symbol: "AAPL" })).structuredContent.error.code, "NOT_FOUND");
  assert.equal(writeAttempts.length, 0, "the market hold is previewed, never saved: " + JSON.stringify(writeAttempts));
  assert.ok(tp.structuredContent.limitations.some((l) => /read-only preview/.test(l)));
  assert.equal(tp.structuredContent.results.owner_controls, null, "no control saved = owner_controls null");
  assert.ok(!tp.structuredContent.warnings.some((w) => /NEW_TRADES_STOPPED/.test(w)));
  // A stop (and an avoid-and-close) comes back with the picks (wave-1 integration).
  files["owner-controls.json"] = { version: 1, stop: { at: new Date(now - 3_600_000).toISOString(), by: "owner" }, avoid: [{ sym: "TSLA", close: true, at: new Date(now - 3_600_000).toISOString() }], watch: [], catalysts: [], dial: null, past: [], log: [] };
  const tpStop = await tool("get_top_picks", {});
  assert.equal(tpStop.structuredContent.results.owner_controls.stop, true);
  assert.deepEqual(tpStop.structuredContent.results.owner_controls.closing, ["TSLA"]);
  assert.ok(/NEW_TRADES_STOPPED/.test(tpStop.structuredContent.warnings[0]));
  files["owner-settings.json"] = { version: 1, values: { OWNER_CONTROLS: false }, history: [] };
  assert.deepEqual((await tool("get_top_picks", {})).structuredContent.results.owner_controls, { enabled: false }, "the Owner Settings switch off = nothing in force");
  delete files["owner-settings.json"]; delete files["owner-controls.json"];
  assert.equal(writeAttempts.length, 0, "reading the controls writes nothing");
  // The Owner brief's Webull fill counts (Home tile) never reach the MCP.
  const wbFinding = { id: "desk:webull", tab: "track", source: "Webull paper", title: "Filled at Webull vs the record", detail: "Top Picks, last 7 days: 1 of 3 filled, 2 missed.", priority: 1 };
  const ctlFinding = { id: "desk:controls", tab: "engines", source: "Owner controls", title: "New trades are stopped", detail: "Stop new trades is on.", priority: 1 };
  files["owner-market-brief.json"] = { version: 1, builtAtIso: new Date(now - 600_000).toISOString(), headline: wbFinding.title, findings: [wbFinding, ctlFinding], priorities: [wbFinding, ctlFinding], changes: [{ kind: "new", id: "desk:webull", tab: "track", title: wbFinding.title, detail: wbFinding.detail }], desk: { controls: { enabled: true, stop: true }, webull: { n: 3, picks: { filled: 1, missed: 2 } }, limitHolds: null } };
  const ob = await tool("get_feature", { feature_id: "owner-market-brief" });
  assert.equal(ob.isError, false, JSON.stringify(ob).slice(0, 400));
  const obText = JSON.stringify(ob.structuredContent);
  assert.ok(!/Filled at Webull|"webull"/.test(obText), "no Webull fills through the MCP: " + obText.slice(0, 600));
  assert.ok(/New trades are stopped/.test(obText), "the controls finding stays");
  delete files["owner-market-brief.json"];
  const nm = await tool("get_near_misses", {});
  assert.equal(nm.isError, false, JSON.stringify(nm).slice(0, 400));
  const nmr = nm.structuredContent.results;
  assert.equal(nmr.ready_to_buy, 0, "the held pick is not ready, as on the tab");
  assert.deepEqual(nmr.near_misses.map((m) => `${m.symbol}:${m.gate}`), ["TSLA:ai-wait", "AMD:below-strong"], "closest first, one row per name, picked names left out");
  assert.ok(nmr.near_misses[0].next.includes("next run"));
  assert.equal(nmr.stopped_by_rule.length, 3);
  assert.equal(writeAttempts.length, 0, "near misses save nothing");
  const tr = await tool("get_track_record", {});
  assert.equal(tr.isError, false, JSON.stringify(tr));
  const trr = tr.structuredContent.results;
  assert.equal(trr.open_count, 1);
  assert.equal(trr.stats.wins, 1);
  assert.equal(trr.all_time_stats.closed, 40);
  assert.equal(trr.open_trades[0].id, "NVDA-C-10/28/26-11:05");
  assert.equal(trr.open_trades[0].entry_price, 10);
  assert.equal(trr.open_trades[0].mark_price, 11.2);
  assert.equal(trr.open_trades[0].marks, undefined, "compact rows drop mark histories");
  assert.deepEqual(trr.recent_closed.map((r) => r.symbol), ["AAPL", "MSFT"], "newest close first");
  assert.equal(trr.recent_closed[0].long_strike, 230);
  assert.equal(trr.recent_closed[1].close_reason, "premium stop hit", "closes say why in words");
  assert.equal(trr.open_trades[0].close_reason, undefined);
  assert.ok(trr.trade_lines.includes("NVDA-C-10/28/26-11:05"));
  // Order-ready instructions (lib/trade-instructions.mjs): the raw record,
  // closes first, codes not prose, and nothing written.
  const ti = await tool("get_trade_instructions", {});
  assert.equal(ti.isError, false, JSON.stringify(ti).slice(0, 400));
  const tir = ti.structuredContent.results;
  assert.equal(ti.structuredContent.access, "owner");
  assert.equal(tir.feed.status, "fresh");
  assert.deepEqual(tir.instructions.map((x) => `${x.kind}:${x.symbol}`), ["CLOSE:AAPL", "OPEN:NVDA"], "closes from the last 7 days, then opens");
  assert.deepEqual(tir.instructions[0].blocked_by, ["multi_leg"]);
  assert.equal(tir.instructions[1].trade_id, "NVDA-C-10/28/26-11:05");
  assert.equal(tir.instructions[1].occ_symbol, "NVDA261219C00200000");
  assert.deepEqual(tir.instructions[1].blocked_by, ["act_by_passed"], "an OPEN from an earlier session is listed, not placeable");
  assert.equal(tir.instructions[1].price.worst, 10.5);
  assert.equal((await tool("get_trade_instructions", { placeable_only: true })).structuredContent.results.instructions.length, 0);
  assert.deepEqual((await tool("get_trade_instructions", { kind: "close" })).structuredContent.results.instructions.map((x) => x.symbol), ["AAPL"]);
  assert.equal((await tool("get_trade_instructions", { since: "2026-10-31T00:00:00Z" })).structuredContent.results.instructions.length, 0);
  assert.equal((await tool("get_trade_instructions", { since: "yesterday" })).structuredContent.error.code, "INVALID_INPUT");
  files["owner-controls.json"] = { version: 1, stop: { at: new Date(now - 3_600_000).toISOString(), by: "owner" }, avoid: [], watch: [], catalysts: [], dial: null, past: [], log: [] };
  const tiStop = await tool("get_trade_instructions", {});
  assert.equal(tiStop.structuredContent.results.new_trades_stopped, true);
  assert.ok(tiStop.structuredContent.results.instructions[1].blocked_by.includes("new_trades_stopped"));
  assert.ok(tiStop.structuredContent.warnings.some((w) => /^NEW_TRADES_STOPPED/.test(w)));
  delete files["owner-controls.json"];
  // A held contract two sessions from expiry gets a sell instruction and a warning.
  const accSaved = files["picks-accuracy.json"];
  const accNear = JSON.parse(JSON.stringify(accSaved));
  accNear.open[0].contract.expiry = Date.UTC(2026, 10, 4) / 1000;
  files["picks-accuracy.json"] = accNear;
  const tiExp = await tool("get_trade_instructions", { kind: "close" });
  const exitRow = tiExp.structuredContent.results.instructions.find((x) => x.reason === "expiry_exit");
  assert.equal(exitRow?.trade_id, "NVDA-C-10/28/26-11:05", JSON.stringify(tiExp.structuredContent.results.instructions).slice(0, 400));
  assert.equal(exitRow.action, "sell_to_close");
  assert.ok(tiExp.structuredContent.warnings.some((w) => /^EXPIRY_EXIT/.test(w)));
  files["picks-accuracy.json"] = accSaved;
  assert.equal(writeAttempts.length, 0, "instructions save nothing");

  // ---- page datasets ----
  const lf2 = await tool("list_features", {});
  assert.ok(lf2.structuredContent.results.features.find((f) => f.id === "calls").datasets.includes("transcript"));
  const tx = await tool("get_feature", { feature_id: "calls", dataset: "transcript", ticker: "nvda" });
  assert.equal(tx.isError, false, JSON.stringify(tx));
  assert.equal(tx.structuredContent.results.summary, "Strong quarter", "per-stock dataset returned whole, not ticker-filtered");
  assert.equal(tx.structuredContent.results.session, "regular", "a plain 'session' field is not treated as a secret");
  assert.equal((await tool("get_feature", { feature_id: "calls", dataset: "transcript" })).structuredContent.error.code, "INVALID_INPUT");
  assert.equal((await tool("get_feature", { feature_id: "calls", dataset: "transcript", ticker: "ZZZZ" })).structuredContent.error.code, "NOT_COVERED");
  assert.equal((await tool("get_feature", { feature_id: "calls", dataset: "nope" })).structuredContent.error.code, "NOT_FOUND");
  const ch = await tool("get_feature", { feature_id: "track", dataset: "changes" });
  assert.equal(ch.isError, false, "a dedicated page's extra dataset is readable");
  assert.equal(ch.structuredContent.access, "owner");
  const rh = await tool("get_feature", { feature_id: "market", dataset: "regime-history" });
  assert.equal(rh.structuredContent.results.days[0].band, "risk-on");
  const use = await tool("get_feature", { feature_id: "unified-signal-engine" });
  assert.ok(use.structuredContent.warnings.some((w) => w.startsWith("EXPIRED")), "validUntil in the past is flagged");
}

// ---- prediction market odds: public board + Owner reaction tests ----
{
  const { predictionFixture } = await import("./prediction-fixture.mjs");
  const fx = await predictionFixture();
  files["prediction-odds.json"] = { ...fx.pub, builtAt: new Date(now - 3_600_000).toISOString() };
  files["prediction-odds-owner.json"] = { ...fx.owner, builtAt: new Date(now - 3_600_000).toISOString() };
  const all = await tool("get_prediction_markets", {});
  assert.equal(all.isError, false, JSON.stringify(all).slice(0, 400));
  const ar = all.structuredContent.results;
  assert.ok(ar.contracts.length >= 6 && ar.topics.length >= 8, "contracts and topics listed");
  assert.ok(ar.contracts.every((c) => typeof c.chance_pct === "number" && Array.isArray(c.stocks)), "each row has a chance and its stocks");
  assert.equal(ar.contracts[0].daily_chance_30d, undefined, "the 30-day line comes only with contract_id");
  const nv = (await tool("get_prediction_markets", { ticker: "nvda" })).structuredContent.results;
  assert.ok(nv.contracts.some((c) => c.id === "K:KXNVDACEO-26-JH" && c.stocks.some((x) => x.ticker === "NVDA" && x.why === "Names the company")), "ticker filter finds the Jensen Huang contract with its rule label");
  const one = (await tool("get_prediction_markets", { contract_id: "K:KXNVDACEO-26-JH" })).structuredContent.results;
  assert.equal(one.contract.daily_chance_30d.length, 30, "one contract carries its 30-day line");
  assert.equal(one.contract.chance_pct, 82);
  assert.equal((await tool("get_prediction_markets", { contract_id: "K:NOPE" })).structuredContent.error.code, "NOT_FOUND");
  const fed = (await tool("get_prediction_markets", { topic: "fed" })).structuredContent.results;
  assert.ok(fed.contracts.length && fed.contracts.every((c) => c.topic === "fed"));
  // The fixture's last trades sum past 100% (cut 42 + hold + hike); the gauge
  // scales them back to 100 (audit 2026-11-22).
  const fg = fed.gauges;
  assert.ok(fg.chance_of_cut_next_fed_pct > 38 && fg.chance_of_cut_next_fed_pct < 42, `cut ${fg.chance_of_cut_next_fed_pct}`);
  assert.ok(Math.abs(fg.chance_of_cut_next_fed_pct + fg.chance_of_hold_next_fed_pct + fg.chance_of_hike_next_fed_pct - 100) < 0.2, "the next-meeting odds total 100");
  assert.equal(fg.next_fed_meeting, "Dec 2026");
  const q = (await tool("get_prediction_markets", { query: "tariffs china" })).structuredContent.results;
  assert.deepEqual(q.contracts.map((c) => c.id), ["K:KXTARIFFCN-26-T60"]);
  const rel = (await tool("get_prediction_markets", { view: "releases" })).structuredContent.results;
  assert.ok(rel.upcoming.some((u) => u.cal === "cpi-mom") && rel.recent.length, "release guesses listed");
  assert.ok(Array.isArray((await tool("get_prediction_markets", { view: "moves" })).structuredContent.results.moves));
  const rx = await tool("get_odds_reactions", {});
  assert.equal(rx.isError, false, JSON.stringify(rx).slice(0, 400));
  assert.equal(rx.structuredContent.access, "owner");
  assert.ok((await tool("get_odds_reactions", { limit: 1 })).structuredContent.results.alerts.length <= 1, "limit applies to the summary's lists");
  // A contract past its end date with no result yet goes last and says so.
  {
    const theme = files["prediction-odds.json"].themes.find((t) => t.contracts.length > 1), first = theme.contracts[0], end = first.closeTime;
    first.closeTime = new Date(now - 5 * 86_400_000).toISOString();
    const past = (await tool("get_prediction_markets", { topic: theme.id, limit: 60 })).structuredContent;
    const last = past.results.contracts[past.results.contracts.length - 1];
    assert.ok(last.id === first.id && last.awaiting_result === true && past.results.contracts.filter((c) => c.awaiting_result).length === 1, "listed last, marked");
    assert.ok(past.warnings.some((w) => /^AWAITING_RESULT: 1 /.test(w)));
    assert.ok((await tool("get_prediction_markets", { contract_id: first.id })).structuredContent.warnings.some((w) => /^AWAITING_RESULT/.test(w)));
    first.closeTime = end;
  }
  assert.ok(rx.structuredContent.results.alerts.length >= 1 && rx.structuredContent.results.verdict_counts, "summary has alerts and verdict counts");
  const tests = (await tool("get_odds_reactions", { view: "tests", ticker: "SPY" })).structuredContent.results;
  assert.ok(tests.families.length && tests.families.every((f) => f.ticker === "SPY" && f.jumps.verdict), "tests filtered by stock");
  assert.ok(tests.families.every((f) => typeof f.direction_proven === "boolean" && (f.sign_set_in_advance ? f.direction_proven : true)), "each test row says whether its direction is proven");
  assert.ok((await tool("get_odds_reactions", { view: "alerts", ticker: "NVDA" })).structuredContent.results.alerts.every((a) => a.symbol === "NVDA"));
  assert.ok((await tool("get_odds_reactions", { view: "shadow", ticker: "NVDA" })).structuredContent.results.by_stock.NVDA.pmn >= 1);
  const feat = (await tool("list_features", {})).structuredContent.results.features.find((f) => f.id === "prediction-markets");
  assert.equal(feat.read_with, "get_prediction_markets");
  assert.ok(feat.datasets.includes("owner"));
  assert.equal((await tool("get_feature", { feature_id: "prediction-markets", dataset: "owner" })).isError, false);
}

// ---- AI disruption tracker: launch log, capability board, company exposure ----
{
  const { buildDisruptionFiles, emptyState } = await import("../lib/ai-disruption/log.mjs");
  const { TICKERS } = await import("./build.mjs");
  const built = buildDisruptionFiles({ state: emptyState(), review: null, tickers: TICKERS, builtAt: new Date(now - 3_600_000).toISOString() });
  files["ai-disruption.json"] = built.pub;
  files["ai-disruption-owner.json"] = built.owner;
  // Its own principal (the Owner key) so these calls don't spend the OAuth
  // token's 120-a-minute budget that later blocks count on.
  const aidKey = "a".repeat(20) + randomBytes(16).toString("hex");
  const ao = { headers: { authorization: `Bearer ${aidKey}` }, extra: { MCP_OWNER_KEY: aidKey } };
  const all = await tool("get_ai_launches", {}, ao);
  assert.equal(all.isError, false, JSON.stringify(all).slice(0, 400));
  const ar = all.structuredContent.results;
  assert.equal(ar.launches.length, 20, "20 rows by default");
  assert.ok(ar.more > 0 && ar.counts.launches === 88);
  assert.ok(ar.launches.every((l, i, a) => !i || a[i - 1].date >= l.date), "newest first");
  assert.ok(ar.launches.every((l) => typeof l.capture_score === "number" && l.capabilities.every((c) => c.name)), "each row has a score and named capabilities");
  const adbe = (await tool("get_ai_launches", { company: "adbe", limit: 60 }, ao)).structuredContent.results;
  assert.ok(adbe.launches.length && adbe.launches.every((l) => l.targets.some((t) => t.company === "ADBE") || l.more_targets), "company filter by ticker");
  const byName = (await tool("get_ai_launches", { company: "Adobe", limit: 60 }, ao)).structuredContent.results;
  assert.equal(byName.launches.length, adbe.launches.length, "company filter by name");
  const oa = (await tool("get_ai_launches", { lab: "openai", capability: "slides" }, ao)).structuredContent.results;
  assert.ok(oa.launches.every((l) => l.lab === "openai" && l.capabilities.some((c) => c.id === "slides")));
  const one = (await tool("get_ai_launches", { id: ar.launches[0].id }, ao)).structuredContent.results;
  assert.equal(one.launch.id, ar.launches[0].id, "one launch by id");
  assert.equal((await tool("get_ai_launches", { id: "2020-01-01-openai-nope" }, ao)).structuredContent.error.code, "NOT_FOUND");
  assert.equal((await tool("get_ai_launches", { company: "ZZZZ" }, ao)).structuredContent.error.code, "NOT_FOUND");
  assert.equal((await tool("get_ai_launches", { lab: "acme" }, ao)).structuredContent.error.code, "INVALID_INPUT");
  const board = (await tool("get_ai_capability_board", {}, ao)).structuredContent.results;
  assert.equal(board.capabilities.length, 32);
  assert.ok(board.capabilities.every((c, i, a) => !i || a[i - 1].top_score >= c.top_score), "strongest capability first");
  const slides = (await tool("get_ai_capability_board", { capability: "slides" }, ao)).structuredContent.results.capabilities;
  assert.equal(slides.length, 1);
  assert.ok(slides[0].labs.length && slides[0].sold_by.some((s) => s.company === "MSFT"), "board names labs and sellers");
  const ex = await tool("get_ai_exposure", { company: "ADBE", days: 1500 }, ao);
  assert.equal(ex.isError, false, JSON.stringify(ex).slice(0, 400));
  assert.equal(ex.structuredContent.results.company.coverage, "covered");
  assert.ok(ex.structuredContent.results.launches > 0 && ex.structuredContent.results.company.sells.length);
  assert.ok(!ex.structuredContent.warnings.some((w) => w.startsWith("MENTION_ONLY")));
  const chgg = await tool("get_ai_exposure", { company: "Chegg" }, ao);
  assert.ok(chgg.structuredContent.warnings.some((w) => w.startsWith("MENTION_ONLY")), "an uncovered company is mention-only");
  assert.ok(!JSON.stringify(ex.structuredContent).match(/"(pressure|queue|rulesKept|grade)"/), "no Owner fields in the public tools");
  const feat = (await tool("list_features", {}, ao)).structuredContent.results.features.find((f) => f.id === "ai-disruption");
  assert.equal(feat.read_with, "get_ai_launches");
  assert.ok(feat.datasets.includes("owner"));
  const q = await tool("get_feature", { feature_id: "ai-disruption", dataset: "owner" }, ao);
  assert.equal(q.isError, false, JSON.stringify(q).slice(0, 300));
  assert.equal(q.structuredContent.access, "owner");
}

// ---- new pages' datasets, dated files, trimming, option chains, search/fetch ----
{
  const lf = (await tool("list_features", {})).structuredContent.results.features;
  const byId = Object.fromEntries(lf.map((f) => [f.id, f]));
  for (const [id, ds] of [["quant", "evidence"], ["quant", "regime-lab"], ["quant", "loop"], ["quant", "labs"], ["quant", "source-health"], ["crowd", "owner"], ["history-rhymes", "owner"], ["picks", "runs"], ["picks", "mode"], ["grade", "auto-picks"], ["past-day", "picks-run"], ["leaps", "paper"], ["bonds-usd", "auctions"], ["unified-signal-engine", "link-map"]]) {
    assert.ok(byId[id]?.datasets?.includes(ds), `${id} lists dataset ${ds}`);
  }
  assert.equal(byId.picks.read_with, "get_top_picks");
  assert.ok(byId.picks.dataset_notes.runs, "non-obvious datasets carry a note");

  // Per-day files: the newest saved day by default, or the day asked for.
  const run = await tool("get_feature", { feature_id: "picks", dataset: "runs" });
  assert.equal(run.isError, false, JSON.stringify(run).slice(0, 300));
  assert.equal(run.structuredContent.source.key, "picks-run-2026-10-30.json", "walks back to the newest saved day");
  assert.equal(run.structuredContent.results.runs[0].scored[0].symbol, "NVDA");
  assert.equal((await tool("get_feature", { feature_id: "past-day", dataset: "picks-run", date: "2026-10-30" })).structuredContent.source.key, "picks-run-2026-10-30.json");
  assert.equal((await tool("get_feature", { feature_id: "picks", dataset: "runs", date: "2026-10-29" })).structuredContent.error.code, "DATA_UNAVAILABLE");
  assert.equal((await tool("get_feature", { feature_id: "market", dataset: "regime-history", date: "2026-10-30" })).structuredContent.error.code, "INVALID_INPUT", "date only for per-day files");
  assert.equal((await tool("get_feature", { feature_id: "picks", dataset: "runs", date: "2026-13-45" })).structuredContent.error.code, "INVALID_INPUT");

  // Oldest-first logs keep their newest rows and are dated by them.
  const log = await tool("get_feature", { feature_id: "rotation", dataset: "log", max_items: 5 });
  const entries = log.structuredContent.results.entries;
  assert.equal(entries.length, 6);
  assert.equal(entries[0], '…35 earlier items (paths "entries.0" to "entries.34", or raise max_items)', "the cut says where the rest is");
  assert.equal(entries[5].date, "2026-10-10", "the newest row survives the trim");
  assert.equal(log.structuredContent.as_of, "2026-10-10T00:00:00.000Z", "an undated log is dated by its newest row");
  assert.ok(log.structuredContent.warnings.some((w) => /STALE_SOURCE/.test(w)));
  // Compact `d` rows and packed array rows are dated and trimmed the same way.
  const qh = await tool("get_feature", { feature_id: "quant", dataset: "history", max_items: 3 });
  assert.equal(qh.structuredContent.as_of, "2026-10-19T00:00:00.000Z");
  assert.equal(qh.structuredContent.results.days[3].d, "2026-10-19");
  const po = await tool("get_feature", { feature_id: "quant", dataset: "outcomes", max_items: 2 });
  assert.equal(po.structuredContent.results.rows[2][0], "2026-10-30", "packed rows keep the newest");
  assert.equal(po.structuredContent.as_of, "2026-10-30T00:00:00.000Z");
  assert.equal((await tool("get_feature", { feature_id: "quant", dataset: "evidence" })).structuredContent.as_of, "2026-11-02T14:10:00.000Z", "builtAt beats a date-only asOf");
  // Ticker filters reach link-map edges and compact `s` rows.
  const lm = (await tool("get_feature", { feature_id: "unified-signal-engine", dataset: "link-map", ticker: "NVDA" })).structuredContent.results.matches;
  assert.deepEqual(lm.map((m) => m.path).sort(), ["edges.0", "edges.2", "nodes.ticker:NVDA"]);
  assert.deepEqual((await tool("get_feature", { feature_id: "quant", dataset: "outcomes", ticker: "NVDA" })).structuredContent.results.matches.length, 0, "packed rows are not objects; no false match");
  // The Owner market mode reads as Auto until it is first changed.
  const mode = await tool("get_feature", { feature_id: "picks", dataset: "mode" });
  assert.equal(mode.isError, false, JSON.stringify(mode).slice(0, 200));
  assert.equal(mode.structuredContent.results.mode, "auto");
  files["top-picks-mode.json"] = { version: 1, mode: "no-puts", updatedAt: "2026-11-02T13:00:00Z", by: "owner", history: [] };
  assert.equal((await tool("get_feature", { feature_id: "picks", dataset: "mode" })).structuredContent.results.mode, "no-puts");
  delete files["top-picks-mode.json"];
  // max_items stays a ceiling when the payload falls to a smaller budget.
  const wide = Array.from({ length: 20 }, (_, i) => Object.fromEntries(Array.from({ length: 60 }, (_, k) => ["k" + k, String(i).repeat(1200)])));
  const capped = boundedJson(wide, { maxItems: 2 });
  assert.equal(capped.value.length, 3, "2 rows and a 'more' marker");
  assert.equal(boundedJson(wide, { maxItems: 100 }).value.length <= 13, true, "a large max_items still shrinks to fit");
  // A list that runs into the future keeps today and the days after; a log
  // keeps its newest rows (fixed 2026-12-26: the calendar kept its last days).
  const daysFrom = (d, n) => Array.from({ length: n }, (_, i) => ({ date: new Date(Date.parse(d) + i * 86_400_000).toISOString().slice(0, 10) }));
  const datesOf = (v) => v.filter((x) => typeof x === "object").map((x) => x.date);
  const ahead = boundedJson(daysFrom("2026-10-30", 30), { maxItems: 4, nowMs: now }).value;
  assert.deepEqual(datesOf(ahead), ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"], "today and the days after it");
  assert.ok(/3 earlier items/.test(ahead[0]) && /23 later items/.test(ahead[ahead.length - 1]), JSON.stringify([ahead[0], ahead[ahead.length - 1]]));
  assert.deepEqual(datesOf(boundedJson(daysFrom("2026-10-04", 30), { maxItems: 4, nowMs: now }).value), ["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"], "a log that ends today keeps its newest rows");
  assert.deepEqual(datesOf(boundedJson(daysFrom("2026-10-06", 30), { maxItems: 4, nowMs: now }).value), ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"], "two days ahead of today: the last rows still fill the list");

  // Option chains.
  const oc = await tool("get_option_chain", { ticker: "nvda", strikes: 3 });
  assert.equal(oc.isError, false, JSON.stringify(oc).slice(0, 300));
  const ocr = oc.structuredContent.results;
  assert.deepEqual(ocr.expirations.map((e) => e.date), ["2026-11-06", "2026-11-20"]);
  assert.equal(ocr.expiry, "2026-11-20", "defaults to the first expiry at least a week out");
  assert.equal(ocr.dte, 18, "calendar days from today's Eastern date (counting hours to midnight UTC read 17)");
  // 9:30 PM ET is already the next day in UTC; the count stays on the Eastern date.
  const lateCtx = { principal: { owner: true }, store, env: {}, now: () => Date.parse("2026-11-03T02:30:00Z") };
  assert.equal((await TOOLS.find((t) => t.name === "get_option_chain").run(lateCtx, { ticker: "NVDA" })).results.dte, 18, "same count late in the evening");
  assert.equal(ocr.spot_as_of, "2026-11-02T14:58:00Z");
  assert.deepEqual(ocr.calls.map((c) => c.strike), [195, 200, 205], "nearest strikes to spot, in strike order");
  assert.deepEqual(ocr.calls[1], { strike: 200, bid: 2, ask: 3, mid: 2.5, last: 2.5, iv: 0.45, oi: 1000, volume: 50, moneyness_pct: 0 });
  assert.equal(ocr.puts.length, 3);
  const ocPut = (await tool("get_option_chain", { ticker: "NVDA", expiry: "2026-11-06", side: "put" })).structuredContent.results;
  assert.equal(ocPut.calls, undefined);
  assert.deepEqual(ocPut.puts.map((p) => p.strike), [180, 190, 200, 210]);
  assert.equal(ocPut.puts[3].moneyness_pct, 5);
  assert.equal((await tool("get_option_chain", { ticker: "NVDA", expiry: "2026-12-18" })).structuredContent.error.code, "NOT_FOUND");
  assert.equal((await tool("get_option_chain", { ticker: "AAPL" })).structuredContent.error.code, "DATA_UNAVAILABLE");
  assert.equal((await tool("get_option_chain", { ticker: "ZZZZ" })).structuredContent.error.code, "NOT_COVERED");
  const stockAgain = await tool("get_stock", { ticker: "NVDA" });
  assert.ok(!JSON.stringify(stockAgain.structuredContent.results.data).includes("\"c\":["), "get_stock still leaves the chain out");

  // search / fetch in the plain shape ChatGPT deep research expects.
  const sr = await tool("search", { query: "nvidia" });
  assert.equal(sr.isError, false);
  assert.deepEqual(Object.keys(sr.structuredContent), ["results"]);
  assert.deepEqual(sr.structuredContent.results[0], { id: "stock:NVDA", title: "NVDA: NVIDIA Corporation", url: `${ORIGIN}/?tab=stock&s=NVDA` });
  assert.equal(JSON.parse(sr.content[0].text).results[0].id, "stock:NVDA");
  assert.equal((await tool("search", { query: "AAPL" })).structuredContent.results[0].id, "stock:AAPL", "an exact ticker ranks first");
  assert.ok((await tool("search", { query: "brief" })).structuredContent.results.some((r) => r.id === "feature:brief"));
  assert.ok((await tool("search", { query: "top picks" })).structuredContent.results.some((r) => r.id === "feature:picks"));
  assert.equal((await tool("search", { query: "!" })).structuredContent.error.code, "INVALID_INPUT");
  const fs = await tool("fetch", { id: "stock:NVDA" });
  assert.equal(fs.isError, false, JSON.stringify(fs).slice(0, 300));
  assert.deepEqual(Object.keys(fs.structuredContent).sort(), ["id", "metadata", "text", "title", "url"]);
  assert.equal(fs.structuredContent.title, "NVDA: NVIDIA Corporation");
  assert.ok(JSON.parse(fs.structuredContent.text).ticker === "NVDA" || fs.structuredContent.text.includes("NVDA"));
  assert.ok(!fs.structuredContent.text.includes("must-not-leak"));
  assert.equal(fs.structuredContent.metadata.as_of, "2026-11-02T14:00:00Z");
  const ff = await tool("fetch", { id: "feature:brief" });
  assert.ok(ff.structuredContent.text.includes("Stocks rise"));
  assert.ok(ff.structuredContent.metadata.warnings.some((w) => w.includes('get_feature with feature_id "brief"')), "a trimmed fetch points at the tool that can narrow it");
  assert.ok(!ff.structuredContent.metadata.warnings.some((w) => /Narrow with/.test(w)));
  const fp = await tool("fetch", { id: "feature:picks" });
  assert.equal(fp.isError, false, "a dedicated page fetches through its tool");
  assert.equal(JSON.parse(fp.structuredContent.text).picks[0].symbol, "NVDA");
  assert.equal((await tool("fetch", { id: "feature:nope" })).structuredContent.error.code, "NOT_FOUND");
  assert.equal((await tool("fetch", { id: "stock:../../x" })).structuredContent.error.code, "INVALID_INPUT");
  assert.equal(writeAttempts.length, 0, "search and fetch save nothing");
}

// Every data file a page loads is served (FEATURE_KEYS, FEATURE_DATASETS, a
// dedicated tool) or deliberately left out (NOT_SERVED_KEYS).
{
  const { readFile, readdir } = await import("node:fs/promises");
  const { EXPORT_SOURCES } = await import("./render/export-js.mjs");
  const dir = new URL("./render/", import.meta.url);
  const loaded = new Map();
  for (const f of await readdir(dir)) {
    const src = await readFile(new URL(f, dir), "utf8");
    for (const m of src.matchAll(/\b(?:dataUrl|vnJson|quantFetchJson)\(\s*['"`]([^'"`$]+)/g)) if (!loaded.has(m[1])) loaded.set(m[1], f);
  }
  for (const keys of Object.values(EXPORT_SOURCES)) for (const k of keys) if (!loaded.has(k)) loaded.set(k, "export-js.mjs");
  assert.ok(loaded.size > 40, "found the pages' data loads: " + loaded.size);
  const DEDICATED_KEYS = ["picks.json", "picks-accuracy.json", "grades.json"];
  const served = new Set([...Object.values(FEATURE_KEYS).filter(Boolean), ...Object.values(FEATURE_DATASETS).flatMap((d) => Object.values(d)), ...DEDICATED_KEYS]);
  const prefixes = [...served].filter((k) => /\{(SYMBOL|DATE)\}/.test(k)).map((k) => k.split("{")[0]);
  const missing = [...loaded].filter(([k]) => !served.has(k) && !NOT_SERVED_KEYS.has(k) && !(prefixes.includes(k))).map(([k, f]) => `${k} (${f})`);
  assert.deepEqual(missing, [], "add these to FEATURE_DATASETS in lib/mcp/tools.mjs or to NOT_SERVED_KEYS");
}

// ---- anonymous public mode (off by default) ----------------------------------
{
  const pub = { headers: {}, extra: { MCP_PUBLIC_ACCESS: "1" } };
  const list = await rpc("tools/list", {}, pub);
  assert.equal(list.statusCode, 200);
  const names = list.body.result.tools.map((t) => t.name);
  for (const owner of ["get_stock", "get_stock_grades", "get_top_picks", "get_near_misses", "get_track_record", "get_trade_instructions", "get_book_exposure", "evaluate_position"]) assert.ok(!names.includes(owner), owner + " hidden");
  assert.ok(!JSON.stringify(list.body).includes("track record"), "owner descriptions hidden");
  const lf = await tool("list_features", {}, pub);
  assert.ok(lf.structuredContent.results.features.every((f) => f.access === "public"));
  assert.equal((await tool("get_feature", { feature_id: "market" }, pub)).structuredContent.error.code, "FORBIDDEN");
  assert.equal((await tool("get_feature", { feature_id: "narratives" }, pub)).structuredContent.error.code, "FORBIDDEN");
  const guess = await rpc("tools/call", { name: "get_track_record", arguments: {} }, pub);
  assert.equal(guess.body.error.code, -32602, "owner tool name guess looks like an unknown tool");
  assert.equal((await tool("get_feature", { feature_id: "brief" }, pub)).isError, false);
  assert.equal((await tool("get_feature", { feature_id: "calls", dataset: "transcript", ticker: "NVDA" }, pub)).isError, false);
  assert.equal((await tool("get_feature", { feature_id: "track", dataset: "changes" }, pub)).structuredContent.error.code, "FORBIDDEN");
  assert.equal((await tool("get_feature", { feature_id: "market", dataset: "regime-history" }, pub)).structuredContent.error.code, "FORBIDDEN");
  const pubFeats = Object.fromEntries((await tool("list_features", {}, pub)).structuredContent.results.features.map((f) => [f.id, f]));
  assert.ok(!(pubFeats["past-day"]?.datasets || []).includes("picks-run"), "Owner-only files on public pages are not listed");
  assert.ok(!(pubFeats.crowd?.datasets || []).includes("owner"));
  assert.ok(!(pubFeats["history-rhymes"]?.datasets || []).includes("owner"), "the per-stock credit read stays Owner-only");
  assert.ok(!(pubFeats["prediction-markets"]?.datasets || []).includes("owner"), "the odds tests stay Owner-only");
  assert.ok(!names.includes("get_odds_reactions"), "the Owner odds tests are hidden");
  const pubOdds = await tool("get_prediction_markets", { ticker: "NVDA" }, pub);
  assert.equal(pubOdds.isError, false, "the odds board is public");
  assert.equal(pubOdds.structuredContent.access, "public");
  assert.equal((await rpc("tools/call", { name: "get_odds_reactions", arguments: {} }, pub)).body.error.code, -32602);
  assert.ok(!(pubFeats["ai-disruption"]?.datasets || []).includes("owner"), "the AI review queue stays Owner-only");
  assert.equal((await tool("get_ai_launches", { company: "CRM" }, pub)).structuredContent.access, "public", "the AI launch log is public");
  assert.equal((await tool("get_feature", { feature_id: "ai-disruption", dataset: "owner" }, pub)).structuredContent.error.code, "FORBIDDEN");
  assert.equal((await tool("get_feature", { feature_id: "past-day", dataset: "picks-run" }, pub)).structuredContent.error.code, "FORBIDDEN");
  assert.equal((await tool("get_option_chain", { ticker: "NVDA" }, pub)).isError, false, "option chains are public data");
  const pubSearch = (await tool("search", { query: "picks market nvidia" }, pub)).structuredContent.results;
  assert.ok(pubSearch.every((r) => !r.id.startsWith("feature:") || pubFeats[r.id.slice(8)]), "search lists only pages this caller can read");
  assert.equal((await tool("fetch", { id: "feature:market" }, pub)).structuredContent.error.code, "NOT_FOUND");
  const pubStock = await tool("fetch", { id: "stock:NVDA" }, pub);
  assert.equal(pubStock.isError, false);
  assert.ok(JSON.parse(pubStock.structuredContent.text).bars, "the public stock fetch is price history, not the Owner research");
}

// ---- refresh re-checks the owner role ----------------------------------------
{
  const basic = "Basic " + Buffer.from(encodeURIComponent(clientId) + ":").toString("base64");
  const ok = await call(oauth.token, { method: "POST", headers: { authorization: basic }, body: { grant_type: "refresh_token", refresh_token: refreshToken, resource: `${ORIGIN}/mcp/` } });
  assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.access_token && ok.body.refresh_token);
  discordRoles = [];
  const downgraded = await call(oauth.token, { method: "POST", body: { grant_type: "refresh_token", refresh_token: ok.body.refresh_token, client_id: clientId } });
  assert.equal(downgraded.body.error, "invalid_grant");
  discordRoles = ["owner-role"];
  const garbage = await call(oauth.token, { method: "POST", body: { grant_type: "refresh_token", refresh_token: accessToken, client_id: clientId } });
  assert.equal(garbage.body.error, "invalid_grant", "an access token is not a refresh token");
}

// ---- refresh is race-safe and survives Discord hiccups ----------------------------
{
  const loginTokens = async () => {
    const { cb } = await fullLogin();
    const code = new URL(cb.headers.location).searchParams.get("code");
    const tok = await call(oauth.token, { method: "POST", body: { grant_type: "authorization_code", code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier } });
    assert.equal(tok.statusCode, 200, JSON.stringify(tok.body));
    return tok.body;
  };
  const refresh = (rt) => call(oauth.token, { method: "POST", body: { grant_type: "refresh_token", refresh_token: rt, client_id: clientId } });

  // A fresh Discord login (7 days) answers the role check without rotating.
  const fresh = await loginTokens();
  const calls0 = discordRefreshCalls;
  const r0 = await refresh(fresh.refresh_token);
  assert.equal(r0.statusCode, 200, JSON.stringify(r0.body));
  assert.equal(discordRefreshCalls, calls0, "no Discord rotation while its access token has days left");
  discordRoles = [];
  assert.equal((await refresh(r0.body.refresh_token)).body.error, "invalid_grant", "the role is still re-checked on every refresh");
  discordRoles = ["owner-role"];

  // Rotation due (1 day left): two refreshes of one token at once both work,
  // and so does the old MCP refresh token after Discord rotated.
  discordLife = 86400;
  const due = await loginTokens();
  discordLife = 604800;
  const [a, b] = await Promise.all([refresh(due.refresh_token), refresh(due.refresh_token)]);
  assert.equal(a.statusCode, 200, JSON.stringify(a.body));
  assert.equal(b.statusCode, 200, JSON.stringify(b.body));
  const again = await refresh(due.refresh_token);
  assert.equal(again.statusCode, 200, "a retried refresh after rotation still works");
  // The winner now carries a 7-day Discord token: no further rotation.
  const calls1 = discordRefreshCalls;
  const winner = [a, b].find((x) => x.body.refresh_token);
  assert.equal((await refresh(winner.body.refresh_token)).statusCode, 200);

  // A Discord outage is "try again" (503), never a forced re-login.
  discordDown = true;
  const down = await refresh(a.body.refresh_token);
  assert.equal(down.statusCode, 503);
  assert.equal(down.body.error, "temporarily_unavailable");
  assert.equal(down.headers["retry-after"], "30");
  discordDown = false;
  assert.equal((await refresh(a.body.refresh_token)).statusCode, 200, "works again after the outage");
  assert.ok(discordRefreshCalls >= calls1);

  // Saved Discord token about to expire and its refresh token already used:
  // only then is a new sign-in needed.
  discordLife = 30;
  const dying = await loginTokens();
  discordLife = 604800;
  assert.equal((await refresh(dying.refresh_token)).statusCode, 200, "rotates near expiry");
  assert.equal((await refresh(dying.refresh_token)).body.error, "invalid_grant", "dead refresh token + expired access token = sign in again");
}

// ---- optional Owner key (MCP_OWNER_KEY), off unless set ----------------------------
{
  const key = "k".repeat(20) + randomBytes(16).toString("hex");
  const viaKey = (k, extra) => rpc("tools/list", {}, { headers: { authorization: `Bearer ${k}` }, extra });
  assert.equal((await viaKey(key, {})).statusCode, 401, "unset = off");
  const ok = await viaKey(key, { MCP_OWNER_KEY: key });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.body.result.tools.map((t) => t.name).sort(), TOOLS.filter((t) => !t.sports).map((t) => t.name).sort(), "the key is the Owner (every /mcp tool)");
  assert.equal((await viaKey(key + "x", { MCP_OWNER_KEY: key })).statusCode, 401, "a wrong key fails");
  assert.equal((await viaKey("short-key", { MCP_OWNER_KEY: "short-key" })).statusCode, 401, "a key under 32 characters never works");
  const called = await call((req, res) => handleMcpRequest(req, res, deps({ MCP_OWNER_KEY: key })), { method: "POST", headers: { authorization: `Bearer ${key}` }, body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_features", arguments: {} } } });
  assert.equal(called.body.result.isError, false);
  assert.equal(called.body.result.structuredContent.access, "owner");
  assert.equal(oauth.ownerKeyMatches(key, { MCP_OWNER_KEY: ` ${key} ` }), true, "a pasted space is trimmed");
}

// ---- read-only guarantees -------------------------------------------------------
{
  const { readOnlyStore, dryRunStore } = await import("../lib/mcp/read-only-store.mjs");
  const ro = readOnlyStore(store);
  for (const m of ["put", "del", "list", "withLease", "rawPut", "publishGeneration"]) {
    await assert.rejects(() => ro[m]("picks-accuracy.json", "{}"), (e) => e.code === "READ_ONLY", m + " is blocked");
  }
  assert.ok(Object.isFrozen(ro));
  assert.throws(() => { ro.put = async () => {}; }, TypeError);
  const dry = dryRunStore(store);
  await dry.put("top-picks-approval.json", "{\"x\":1}");
  assert.equal((await dry.get("top-picks-approval.json")).toString(), "{\"x\":1}", "a dry run sees its own write");
  assert.equal(await store.get("top-picks-approval.json"), null, "but the real store never does");
  await assert.rejects(() => dry.del("picks.json"), (e) => e.code === "READ_ONLY");
  assert.equal(writeAttempts.length, 0, "no tool or helper reached a write method: " + JSON.stringify(writeAttempts));

  // Every advertised tool is annotated read-only and none takes a write-like argument.
  for (const t of TOOLS) {
    const props = Object.keys(t.inputSchema.properties || {});
    assert.ok(!props.some((p) => p.split("_").some((w) => /^(write|delete|update|create|order|trade|post|put|set|remove|place|cancel|buy|sell)$/i.test(w))), t.name + " has no write-like argument");
    assert.ok(!/^(set|put|post|delete|update|create|place|cancel|buy|sell|write)_/.test(t.name), t.name + " is not a write verb");
  }

  // Prototype-ish argument names and paths are rejected, not walked.
  for (const bad of ['{"__proto__":{"x":1},"feature_id":"brief"}', '{"constructor":"x","feature_id":"brief"}', '{"toString":"x","feature_id":"brief"}']) {
    const r = await call((req, res) => handleMcpRequest(req, res, deps()), { method: "POST", headers: { "content-type": "application/json", ...auth },
      body: `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"get_feature","arguments":${bad}}}` });
    assert.equal(r.body.result.structuredContent.error.code, "INVALID_INPUT", bad);
  }
  for (const path of ["constructor", "__proto__", "current.constructor.name", "current.headline.length"]) {
    assert.equal((await tool("get_feature", { feature_id: "brief", path })).structuredContent.error.code, "NOT_FOUND", path);
  }

  // An MCP token is not a site session, so it can't reach Owner site actions.
  const me = await call(authHandler, { query: { action: "me" }, headers: { cookie: `stonks_session=${accessToken}` } });
  assert.equal(me.body.authed, false, "an MCP token is not a site session cookie");
  const meBearer = await call(authHandler, { query: { action: "me" }, headers: { authorization: `Bearer ${accessToken}` } });
  assert.equal(meBearer.body.authed, false);
  const fills = await call(authHandler, { method: "POST", query: { action: "picks-fills" }, headers: { authorization: `Bearer ${accessToken}`, cookie: `stonks_session=${accessToken}` }, body: { rows: [] } });
  assert.ok(fills.statusCode >= 400, "an MCP token can't upload fills: " + fills.statusCode);
  assert.equal(writeAttempts.length, 0);

  // Live (Yahoo) tools have their own tighter per-minute budget.
  let limited = null;
  for (let i = 0; i < 25 && !limited; i++) {
    const r = await tool("get_live_quotes", { tickers: ["NVDA"] });
    if (r.isError && r.structuredContent.error.code === "QUOTA_EXCEEDED") limited = i;
  }
  assert.ok(limited != null && limited <= 20, "live calls are capped at 20 a minute");
  assert.equal((await tool("get_feature", { feature_id: "brief" })).isError, false, "the cap does not block saved-data tools");
}

// ---- bounded output ------------------------------------------------------------
{
  const huge = { rows: Array.from({ length: 5000 }, (_, i) => ({ i, text: "z".repeat(500), nested: { a: { b: { c: { d: { e: 1 } } } } } })) };
  const b = boundedJson(huge);
  assert.ok(Buffer.byteLength(JSON.stringify(b.value)) <= 48_000);
  assert.equal(b.reduced, true);

  // Readable output: float tails rounded (not counted as a trim), and every
  // cut names the path that reads the rest.
  const tidy = boundedJson({ a: -22.191887675507026, b: 0.49999999999998934, c: 0.29442, d: 1731000000000, e: 0.000012345678, f: 3, g: 102166765020.9092, h: 7549.93994140625 });
  assert.deepEqual(tidy.value, { a: -22.1919, b: 0.5, c: 0.29442, d: 1731000000000, e: 0.000012346, f: 3, g: 102166765020.91, h: 7549.94 });
  assert.equal(tidy.reduced, false, "rounding alone is not a trim");
  const deep = { engine: { sens: [{ v: { w: { x: { y: { z: { q: 1 } } } } } }] }, rules: { history: { a: 1 }, logs: { history: [1, 2] } }, wide: Object.fromEntries(Array.from({ length: 70 }, (_, k) => ["k" + k, k])) };
  const hinted = boundedJson(deep, { pathBase: "" }).value;
  assert.equal(hinted.engine.sens[0].v.w.x.y, '{object with 1 key; read with path "engine.sens.0.v.w.x.y"}');
  assert.equal(hinted.rules.history, '[omitted: large series; read with path "rules.history"]');
  assert.equal(hinted.rules.logs.history, '[omitted: 2 items; read with path "rules.logs.history"]');
  assert.match(hinted.wide["…"], /^10 more keys: k60, k61, .*k69; read one with path "wide\.k60"$/);
  assert.equal(boundedJson(deep.rules, { pathBase: "rules" }).value.history, '[omitted: large series; read with path "rules.history"]', "hints start from the caller's path");
  assert.equal(boundedJson(deep).value.rules.history, "[omitted: large series]", "no path hints where `path` is not an argument");
  const epochs = boundedJson({ expSec: 1794268800, closeMs: 1794258000000, exp: 1794182400, tookMs: 1234, expiry: "2026-12-18", asOfSec: 12 }).value;
  assert.deepEqual(epochs, { expSec: "2026-11-10", closeMs: "2026-11-09T21:00:00.000Z", exp: "2026-11-09", tookMs: 1234, expiry: "2026-12-18", asOfSec: 12 }, "epoch times read as dates; durations stay numbers");
  const blobs = boundedJson({ inputs: { encoding: "deflate-raw-json-base64", data: "dX1rji05yu1c8vfu+/".repeat(40) + "==" }, coverage: { inspected: { "a:https://x": { checkedAt: "2026-10-28" }, "b:https://y": {} } } }, { pathBase: "" });
  assert.equal(blobs.value.inputs.data, "[encoded data omitted: 722 characters]");
  assert.equal(blobs.value.coverage.inspected, '[omitted: internal bookkeeping, 2 entries; read with path "coverage.inspected"]');
  assert.equal(boundedJson({ f: { holdingsParts: ["13f-books/summary-1.json"] } }).value.f.holdingsParts, "[omitted: internal bookkeeping, 1 entry]");
  assert.equal(boundedJson({ s: "word ".repeat(80) }).value.s, "word ".repeat(80), "ordinary long text is not an encoded blob");
  assert.equal(boundedJson({ s: "a".repeat(300) }).value.s, "a".repeat(300), "nor is a run of one letter");
  const many = boundedJson({ list: Array.from({ length: 30 }, (_, i) => ({ i })) }, { pathBase: "" }).value.list;
  assert.equal(many.at(-1), '…5 more items (paths "list.25" to "list.29", or raise max_items)');
  // A bigger payload keeps its nesting and loses rows first.
  const nested = { sectors: Array.from({ length: 40 }, (_, i) => ({ name: "S" + i, scenarios: { up: { p: [1, 2, 3] } }, ...Object.fromEntries(Array.from({ length: 8 }, (_, k) => ["note" + k, "word ".repeat(400)])) })) };
  const kept = boundedJson(nested, { pathBase: "" });
  assert.equal(kept.value.sectors.length, 9, "8 rows and a 'more' marker");
  assert.deepEqual(kept.value.sectors[0].scenarios.up.p, [1, 2, 3], "depth survives when rows and text can shrink instead");
}

// ---- get_book_exposure (2026-11-25): the paper book at Webull-held sizes ----
{
  const { pickTradeId } = await import("../lib/pick-trade-text.mjs");
  const nvdaId = pickTradeId(files["picks-accuracy.json"].open[0]);
  const exp = Math.round(now / 1000) + 30 * 86400;
  files["engines.json"] = { builtAtIso: "2026-11-02T14:00:00Z", engines: [
    { id: "rotation", open: [{ tradeId: "ROT-SPY-1", engine: "rotation", symbol: "SPY", side: "call", lastSpot: 600, contract: { structure: "shares", shares: 14 } }] },
    { id: "macro", open: [{ tradeId: "MAC-SPY-2", engine: "macro", symbol: "SPY", side: "put", lastSpot: 600, contract: { strike: 600, expiry: exp, qty: 2, iv: 0.2 } },
      { tradeId: "MAC-QQQ-3", engine: "macro", symbol: "QQQ", side: "put", lastSpot: 500, contract: { strike: 500, expiry: exp, qty: 1, iv: 0.25 } }] },
  ] };
  const dates = Array.from({ length: 80 }, (_, i) => new Date(now - (80 - i) * 86_400_000).toISOString().slice(0, 10));
  const wave = (k, amp) => dates.map((_, i) => Math.round(amp * Math.sin(i * k) + 10 * Math.cos(i * 0.7)));
  files["market-days.json"] = { builtAtIso: "2026-11-02T14:00:00Z", dates, moves: { SPY: wave(0.9, 80), NVDA: wave(0.9, 200), QQQ: wave(0.9, 110) } };
  const secretOrder = "msmac-secret-order-77";
  files["webull-paper-ledger.json"] = { trades: {
    "ROT-SPY-1": { tradeId: "ROT-SPY-1", engine: "rotation", symbol: "SPY", side: "call", structure: "shares", state: "open", requestedQty: 17, filledQty: 17, closedQty: 0, openQty: 17, fillPrice: 598.77, engineEntryIso: "2026-10-30T15:00:00Z",
      entryAttempts: [{ phase: "entry", n: 1, clientOrderId: secretOrder, sentIso: "2026-10-30T15:01:00Z", status: "FILLED" }] },
    "MAC-SPY-2": { tradeId: "MAC-SPY-2", engine: "macro", symbol: "SPY", side: "put", structure: "long", state: "open", requestedQty: 2, filledQty: 2, closedQty: 0, openQty: 2, fillPrice: 7.31, engineEntryIso: "2026-10-30T15:00:00Z" },
    "MAC-QQQ-3": { tradeId: "MAC-QQQ-3", engine: "macro", symbol: "QQQ", side: "put", structure: "long", state: "missed", requestedQty: 1, filledQty: 0, closedQty: 0, automaticEntryOutcome: "missed", engineEntryIso: "2026-10-30T15:00:00Z" },
    [nvdaId]: { tradeId: nvdaId, symbol: "NVDA", side: "call", structure: "long", state: "open", requestedQty: 3, filledQty: 3, closedQty: 0, openQty: 3, fillPrice: 9.42, engineEntryIso: "2026-10-28T15:05:00Z" },
  } };
  const bkKey = "b".repeat(20) + randomBytes(16).toString("hex");
  const bo = { headers: { authorization: `Bearer ${bkKey}` }, extra: { MCP_OWNER_KEY: bkKey } };
  const listed = (await rpc("tools/list", {}, bo)).body.result.tools.map((t) => t.name);
  assert.ok(listed.includes("get_book_exposure"), "the Owner sees get_book_exposure");
  const res = await tool("get_book_exposure", {}, bo);
  assert.equal(res.isError, false, JSON.stringify(res).slice(0, 500));
  const r = res.structuredContent.results;
  assert.equal(res.structuredContent.access, "owner");
  assert.equal(res.structuredContent.ai_calls, 0);
  assert.equal(r.book.trades, 3, "NVDA call, SPY shares, SPY put; the missed QQQ put is left out");
  assert.equal(r.left_out["missed at Webull"], 1);
  const spy = r.by_stock.find((x) => x.symbol === "SPY");
  assert.ok(spy.opposite_bets && spy.opposite_bets.long_by[0] === "Multi-asset rotation" && spy.opposite_bets.short_by[0] === "Macro", "SPY shares vs the Macro put is an opposite bet");
  const shares = spy.trades.find((t) => t.kind === "shares");
  assert.ok(shares.size === 17 && shares.size_from === "held", "shares at the Webull-held 17, not the record's 14");
  assert.equal(spy.trades.find((t) => t.kind === "put").size, 2);
  assert.equal(r.by_stock.find((x) => x.symbol === "NVDA").trades[0].size, 3, "the Top Pick at its Webull size");
  assert.deepEqual(r.book.opposite_bet_symbols, ["SPY"]);
  assert.ok(Number.isFinite(r.book.sp500_usd), "S&P 500 $ present");
  assert.ok(Number.isFinite(r.book.bad_day_1_in_20_usd) && r.book.bad_day_1_in_20_usd <= 0, "bad day present");
  assert.ok(Number.isFinite(r.book.decay_per_day_usd) && r.book.decay_per_day_usd < 0 && r.book.decay_per_week_usd < 0 && Math.abs(r.book.decay_per_week_usd / (r.book.decay_per_day_usd * 7) - 1) < 0.15, "weekly decay is the next seven days repriced");
  assert.ok(Number.isFinite(r.book.sp500_shares_equiv), "SPY-share equivalent present");
  assert.ok(r.by_engine.some((e) => e.made_by === "Macro") && r.by_engine.some((e) => e.made_by === "Top Picks"));
  const text = JSON.stringify(res);
  assert.ok(!text.includes(secretOrder) && !/598\.77|7\.31|9\.42/.test(text) && !/clientOrderId|fillPrice|orderPrefix|attempts/.test(text), "no order ID, fill price or attempt leaves the ledger");
  const only = (await tool("get_book_exposure", { opposite_bets_only: true }, bo)).structuredContent.results;
  assert.deepEqual(only.by_stock.map((x) => x.symbol), ["SPY"]);
  const nvClash = (await tool("get_book_exposure", { symbol: "NVDA", opposite_bets_only: true }, bo)).structuredContent;
  assert.ok(!nvClash.results.by_stock.length && !nvClash.warnings.some((w) => w.startsWith("NOT_HELD")), "a held stock with no clash is not called not held");
  const one = (await tool("get_book_exposure", { symbol: "$nvda" }, bo)).structuredContent.results;
  assert.ok(one.by_stock.length === 1 && one.book.trades === 3, "symbol filters the rows, not the totals");
  const off = { headers: bo.headers, extra: { MCP_OWNER_KEY: bkKey, MCP_BOOK_EXPOSURE: "0" } };
  assert.ok(!(await rpc("tools/list", {}, off)).body.result.tools.some((t) => t.name === "get_book_exposure"), "the switch removes the tool");
  assert.match(JSON.stringify(await tool("get_book_exposure", {}, off)), /Unknown tool/);
  assert.equal((await tool("get_feature", { feature_id: "webull-paper-ledger" }, bo)).structuredContent.error.code, "NOT_FOUND", "the ledger itself stays unreadable");
  // No ledger: record sizes, said so.
  const saved = files["webull-paper-ledger.json"]; delete files["webull-paper-ledger.json"];
  const noL = (await tool("get_book_exposure", {}, bo)).structuredContent;
  assert.ok(noL.warnings.some((w) => w.startsWith("WEBULL_SIZES_UNAVAILABLE")) && noL.results.by_stock.find((x) => x.symbol === "SPY").trades.find((t) => t.kind === "shares").size === 14, "no ledger: the record's own size");
  files["webull-paper-ledger.json"] = saved;
}

// ---- evaluate_position (2026-12-02): hold / trim / exit for a held position ----
{
  const kKey = "k".repeat(20) + randomBytes(16).toString("hex");
  const ko = { headers: { authorization: `Bearer ${kKey}` }, extra: { MCP_OWNER_KEY: kKey } };
  assert.ok((await rpc("tools/list", {}, ko)).body.result.tools.some((t) => t.name === "evaluate_position"), "the Owner sees evaluate_position");
  const calls = [];
  contractFake = async (sym, expSec, side, strike) => { calls.push([sym, expSec, side, strike]); return { s: strike, b: 3.9, a: 4.1, l: 4, iv: 0.45, oi: 900, v: 40, spot: 201, marketState: "REGULAR" }; };
  const args = { symbol: "nvda", kind: "call", strike: 210, expiry: "2026-11-20", quantity: 2, cost: 3, prices: "195, 215", dates: ["2026-11-10"] };
  const res = await tool("evaluate_position", args, ko);
  assert.equal(res.isError, false, JSON.stringify(res).slice(0, 600));
  const sc = res.structuredContent, r = sc.results;
  assert.equal(sc.access, "owner");
  assert.equal(sc.ai_calls, 0);
  assert.deepEqual(calls[0], ["NVDA", Date.parse("2026-11-20T00:00:00Z") / 1000, "call", 210], "one live contract lookup");
  assert.equal(r.position.spot, 201, "live spot");
  assert.equal(r.position.option.quote_from, "live Yahoo");
  assert.equal(r.quote_source.priced_from, "live Yahoo", "quote_source says what priced it (2026-12-13)");
  assert.equal(r.position.cost_basis_usd, 600);
  assert.equal(r.position.pnl_mid_usd, 200);
  assert.equal(r.odds.breakeven_at_expiry_on_your_cost, 213);
  assert.deepEqual(r.scenarios.stock_prices, [195, 201, 215], "comma-string prices accepted");
  assert.ok(r.scenarios.rows.some((x) => x.date === "2026-11-10"));
  assert.ok(["hold", "trim", "exit"].includes(r.verdict.verdict) && Array.isArray(r.verdict.reasons_for));
  assert.ok(r.signals.grade && r.signals.grade.side === "call", "the grade comes along");
  assert.ok(r.signals.top_picks && r.signals.top_picks.side === "call", "the Top Pick comes along");
  assert.ok(r.alternatives.some((a) => a.id === "sell"));
  assert.equal(r.cost.ai_calls, 0);
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(sc)));
  assert.ok(JSON.stringify(sc).length < 48_000, "fits the result budget");
  // Yahoo down: the saved chain, said so.
  contractFake = async () => { throw new Error("down"); };
  const saved = (await tool("evaluate_position", { ...args, strike: 205 }, ko)).structuredContent;
  assert.ok(saved.warnings.some((w) => w.startsWith("LIVE_QUOTE_UNAVAILABLE")) && saved.results.position.option.quote_from === "saved chain" && saved.results.position.spot === 200);
  // live: false never calls Yahoo.
  calls.length = 0; contractFake = async (...a) => { calls.push(a); return null; };
  const off = (await tool("evaluate_position", { ...args, live: false }, ko)).structuredContent;
  assert.equal(calls.length, 0);
  assert.equal(off.results.cost.live_yahoo_calls, 0);
  assert.equal(off.results.quote_source.priced_from, "saved chain (live: false)");
  // Input checks.
  assert.equal((await tool("evaluate_position", { symbol: "NVDA", kind: "call", quantity: 1, cost: 3 }, ko)).structuredContent.error.code, "INVALID_INPUT", "options need a strike and expiry");
  assert.equal((await tool("evaluate_position", { ...args, cost: 300 }, ko)).structuredContent.error.code, "INVALID_INPUT", "cost per contract is caught");
  assert.equal((await tool("evaluate_position", { ...args, expiry: "2026-10-01" }, ko)).structuredContent.error.code, "INVALID_INPUT", "expired");
  assert.equal((await tool("evaluate_position", { ...args, prices: ["abc"] }, ko)).structuredContent.error.code, "INVALID_INPUT", "prices must be numbers");
  // Shares.
  const sh = (await tool("evaluate_position", { symbol: "NVDA", kind: "shares", quantity: 150, cost: 180 }, ko)).structuredContent;
  assert.equal(sh.results.position.pnl_usd, Math.round((101 - 180) * 150), "live stock quote");
  assert.ok(!sh.warnings.some((w) => /^STALE_BOOK/.test(w)), "a bid beside the last price is used");
  // A closed market's old bid (717.24 against a last price of 632.60) is left
  // out: selling is priced at the last price, and the answer says so.
  files["QQQ.json"] = { builtAtIso: "2026-11-02T14:00:00Z", symbol: "QQQ", spot: 632.6 };
  const qq = (await tool("evaluate_position", { symbol: "QQQ", kind: "shares", quantity: 10, cost: 600 }, ko)).structuredContent;
  assert.ok(qq.warnings.some((w) => /^STALE_BOOK/.test(w)), JSON.stringify(qq.warnings || qq).slice(0, 300));
  const sellAll = qq.results.alternatives.find((a) => a.id === "sell");
  assert.ok(!/717/.test(JSON.stringify(sellAll)) && /6,?326/.test(JSON.stringify(sellAll)), JSON.stringify(sellAll));
  delete files["QQQ.json"];
  // Switch off: hidden.
  const offSw = { headers: ko.headers, extra: { MCP_OWNER_KEY: kKey, MCP_POSITION_EVAL: "0" } };
  assert.ok(!(await rpc("tools/list", {}, offSw)).body.result.tools.some((t) => t.name === "evaluate_position"), "the switch removes the tool");
  contractFake = null;
  assert.equal(writeAttempts.length, 0, "no store writes");
}

// ---- stress_book and the stock tools (2026-12-02) ----
{
  const sKey = "s".repeat(20) + randomBytes(16).toString("hex");
  const so = { headers: { authorization: `Bearer ${sKey}` }, extra: { MCP_OWNER_KEY: sKey } };
  const pub = { headers: {}, extra: { MCP_PUBLIC_ACCESS: "1" } };
  const R = async (name, args, opts = so) => { const res = await tool(name, args, opts); return res.structuredContent; };
  const listed = (await rpc("tools/list", {}, so)).body.result.tools.map((t) => t.name);
  const STOCK = ["get_house_view", "scan_options", "get_event_risk", "price_strategy", "get_earnings_setup", "compare_stocks", "screen_wide", "whats_changed_for_me", "get_data_health", "get_site_settings", "get_running_costs", "stress_book"];
  for (const n of STOCK) assert.ok(listed.includes(n), n + " listed for the Owner");
  const publicListed = (await rpc("tools/list", {}, pub)).body.result.tools.map((t) => t.name);
  for (const n of ["scan_options", "get_event_risk", "price_strategy", "get_earnings_setup", "compare_stocks", "screen_wide"]) assert.ok(publicListed.includes(n), n + " is public");
  for (const n of ["get_house_view", "whats_changed_for_me", "get_data_health", "get_site_settings", "get_running_costs", "stress_book"]) assert.ok(!publicListed.includes(n), n + " is Owner only");

  // stress_book: the grid, a scenario and the replays.
  const st = await R("stress_book", { spy_move_pct: -8, days_forward: 5 });
  assert.ok(st.results && st.results.grid.length === 6, JSON.stringify(st).slice(0, 400));
  const down = st.results.grid.find((g) => g.spy_move_pct === -10), up = st.results.grid.find((g) => g.spy_move_pct === 5);
  assert.ok(Number.isFinite(down.pnl_usd) && Number.isFinite(up.pnl_usd) && down.worst_trades.length >= 1);
  assert.equal(st.results.your_scenario.days_forward, 5);
  assert.equal(st.results.your_scenario.iv_change_points, 8, "IV +1 point per 1% fall");
  assert.ok(st.results.replays.length >= 1 && st.results.replays.every((x) => Number.isFinite(x.pnl_usd)));
  assert.ok(!/fillPrice|clientOrderId|msmac-secret/.test(JSON.stringify(st)), "no ledger detail");

  // get_event_desk (event desk build C): cards with the book's dollars.
  {
    const { buildEventCards, buildEventDeskFile, updateEventJournal } = await import("../lib/event-desk.mjs");
    const nowIso = new Date(now).toISOString();
    const cards = buildEventCards({
      calendar: { events: [{ type: "report", subtype: "cpi-mom", date: "2026-11-05", time: "08:30 ET", title: "CPI" }] },
      odds: { consensus: { upcoming: [{ series: "KXCPI", release: "2026-11-05", expected: 0.3, lo: 0.2, hi: 0.4 }], recent: [] } },
      history: { events: { studies: { econ: { rows: [{ id: "cpi", n: 200, since: "2003", meanAbsPct: 0.8 }] } } } },
      chains: { NVDA: { earningsHx: { next: { date: "2026-11-04", session: "PM", impliedMovePct: 0.08 }, events: [{ date: "2026-08-27", movePct: 0.06, ivPre: 0.7, ivPost: 0.5 }] } } },
      held: new Set(["NVDA"]), nowIso,
    });
    const journal = updateEventJournal(null, { cards, nowIso });
    files["event-desk.json"] = buildEventDeskFile({ cards, reads: { "cpi-mom|2026-11-05": { on: "2026-11-02", text: "The market expects 0.3." } }, journal, nowIso, today: "2026-11-02" });
    files["event-desk.json"].suggest = { live: [
      { id: "rich-sale|earnings|2026-11-04|NVDA", kind: "rich-sale", event: "earnings|2026-11-04|NVDA", sym: "NVDA", startMs: now + 86400000, exitMs: now + 2 * 86400000, spread: { structure: "iron condor", credit: 2, maxLoss: 300 }, decision: { act: "approve" } },
      { id: "stand-aside|cpi-mom|2026-11-05", kind: "stand-aside", event: "cpi-mom|2026-11-05", sym: "SPY", startMs: now + 2 * 86400000, exitMs: now + 2 * 86400000 } ],
      scored: [], record: { "rich-sale": { n: 0, status: "proving" } } };
    assert.ok(listed.includes("get_event_desk"), "get_event_desk listed for the Owner");
    assert.ok(!publicListed.includes("get_event_desk"), "get_event_desk is Owner only");
    const ed = await R("get_event_desk", {});
    assert.equal(ed.results.cards.length, 2, JSON.stringify(ed).slice(0, 400));
    const nv = ed.results.cards.find((c) => c.sym === "NVDA");
    assert.ok(nv.book.length === 4 && nv.book.every((b) => b.trades === 1 && Number.isFinite(b.pnl_usd)), "only NVDA trades, in dollars");
    const up = nv.book.find((b) => b.scenario === "up-implied"), dn = nv.book.find((b) => b.scenario === "down-implied");
    assert.ok(up.pnl_usd > dn.pnl_usd, "a held call gains on the up move");
    const cpi = ed.results.cards.find((c) => c.kind === "cpi-mom");
    assert.equal(cpi.read.text, "The market expects 0.3.");
    assert.ok(cpi.starts_at && !("startMs" in cpi));
    assert.equal(ed.results.journal.length, 2);
    assert.equal(ed.results.suggestions.live.length, 2);
    assert.ok(ed.results.suggestions.live[0].exit_at && !("exitMs" in ed.results.suggestions.live[0]));
    assert.equal(ed.results.suggestions.live[0].decision.act, "approve");
    const only = await R("get_event_desk", { kind: "earnings", book: false });
    assert.ok(only.results.cards.length === 1 && !only.results.cards[0].book);
    assert.deepEqual(only.results.suggestions.live.map((x) => x.kind), ["rich-sale"], "kind filter on suggestions");
    const off = await R("get_event_desk", {}, { ...so, extra: { ...so.extra, MCP_BOOK_EXPOSURE: "0" } });
    assert.ok(off.results.cards.length === 2 && !off.results.cards[0].book && off.warnings.some((w) => /BOOK_OFF/.test(w)), "book off: cards without dollars");
    assert.ok(!/fillPrice|clientOrderId|msmac-secret/.test(JSON.stringify(ed)), "no ledger detail");
  }

  // get_storylines (2026-12-22): one running story per company, Owner only.
  {
    const line = (sym, status, severity) => ({ sym, name: sym, status, severity, dir: -1, title: `${sym} probe widens`, openedAt: "2026-10-20T14:00:00Z", lastAt: "2026-11-01T14:00:00Z", rule: { status, severity, dir: -1 }, threads: [{ subject: "probe", label: "Investigations", status, severity, dir: -1, openedAt: "2026-10-20T14:00:00Z", lastAt: "2026-11-01T14:00:00Z", count: 3, days: 3, items: [] }] });
    files["news-storylines.json"] = { v: 1, updatedAt: new Date(now).toISOString(), lines: { NVDA: line("NVDA", "escalating", 3), AAPL: line("AAPL", "developing", 1) }, corrections: {}, measure: null };
    assert.ok(listed.includes("get_storylines") && !publicListed.includes("get_storylines"), "get_storylines is Owner only");
    const all = await R("get_storylines", {}); assert.deepEqual(all.results.storylines.map((x) => x.symbol), ["NVDA"], "severity 2 and up unless asked");
    assert.deepEqual((await R("get_storylines", { min_severity: 1 })).results.storylines.map((x) => x.symbol), ["NVDA", "AAPL"], "worst first");
    assert.equal((await R("get_storylines", { symbol: "nvda" })).results.storylines.length, 1);
    // What the status rests on, and which way each story points: the newest
    // can be good news on a matter that has been getting worse (2026-12-26).
    const turned = files["news-storylines.json"].lines.NVDA;
    Object.assign(turned, { lead: "probe" });
    Object.assign(turned.threads[0], { why: "4 bad-news items in 5 days, 1 in the 5 before", items: [{ at: "2026-11-01T14:00:00Z", title: "Judge tosses the made-up probe", dir: 1 }, { at: "2026-10-31T14:00:00Z", title: "Made-up probe widens", dir: -1 }] });
    let sl = (await R("get_storylines", { symbol: "NVDA" })).results.storylines[0];
    assert.deepEqual([sl.status, sl.direction, sl.latest_direction, sl.status_why, sl.threads[0].status_why], ["escalating", "bad news", "good news", "4 bad-news items in 5 days, 1 in the 5 before", "4 bad-news items in 5 days, 1 in the 5 before"]);
    assert.deepEqual(sl.threads[0].latest.map((x) => x.direction), ["good news", "bad news"]);
    // The model's read set the status: the story it quotes, not the rule's reason.
    Object.assign(turned, { status: "developing", by: "read", read: { on: "2026-11-01", statusTitle: "Judge tosses the made-up probe" } });
    sl = (await R("get_storylines", { symbol: "NVDA" })).results.storylines[0];
    assert.equal(sl.status_why, "Judge tosses the made-up probe");
  }

  // Fixtures for the stock tools.
  const exp1 = String(Date.parse("2026-11-20T00:00:00Z") / 1000);
  files["iv-trending.json"] = { builtAtIso: "2026-11-02T14:00:00Z", summary: { text: "x" }, tickers: [
    { symbol: "NVDA", name: "Nvidia", sector: "Semis", spot: 200, iv: 0.55, mean: 0.45, pctile: 91, z: 1.4, band: "very-rich", chg1dPct: 2, chg5dPct: 12, chg20dPct: 20, risingStreak: 3, tier: "trending", score: 3, earnings: { date: "2026-11-19", session: "PM", inDays: 17, impliedMovePct: 8.2 } },
    { symbol: "AAPL", name: "Apple", sector: "Hardware", spot: 230, iv: 0.2, mean: 0.25, pctile: 12, z: -1, band: "cheap", chg1dPct: -1, chg5dPct: -6, chg20dPct: -8, risingStreak: 0, tier: null, score: 0.5 },
  ] };
  files["wide-tier.json"] = { builtAtIso: "2026-11-02T14:00:00Z", enabled: true, today: { n: 3, up: 2, down: 1 }, worth: { list: [{ t: "XYZ", why: ["volume"], ch: 3, rv: 3 }] }, tickers: [
    { t: "NVDA", n: "Nvidia", s: "Information Technology", i: "Semiconductors", mc: 4e12, sp: 200, ch: 2, perf: { "1w": 3, "1m": 10, "3m": 5, "1y": 40, ytd: 30 }, ma50: 190, ma200: 170, hi52: 210, lo52: 120, rv: 1.4, er: "2026-11-19", tr: 1 },
    { t: "AAPL", n: "Apple", s: "Information Technology", i: "Hardware", mc: 3e12, sp: 230, ch: -1, perf: { "1w": -2, "1m": -4, "3m": 1, "1y": 10, ytd: 8 }, ma50: 235, ma200: 220, hi52: 260, lo52: 180, rv: 0.8, er: "2027-01-28", tr: 1 },
    { t: "XYZ", n: "Block", s: "Financials", i: "Payments", mc: 4.8e10, sp: 70, ch: 3, perf: { "1w": 5, "1m": 15, "3m": -10, "1y": -5, ytd: 1 }, ma50: 65, ma200: 72, hi52: 90, lo52: 50, rv: 3, er: "2026-11-06", tr: 0 },
  ] };
  files["earnings-week.json"] = { builtAtIso: "2026-11-02T14:00:00Z", season: { beatRate: 0.75 }, rows: [{ symbol: "NVDA", date: "2026-11-05", session: "PM", sessionsOut: 3, impliedMovePct: 8, avgMovePct: 6, maxMovePct: 12, prints: 8, vsHistory: "rich", runInPct: 2, ivPctile: 90 }] };
  files["calendar.json"] = { builtAtIso: "2026-11-02T14:00:00Z", companyCalendar: { events: [{ symbol: "NVDA", title: "GTC DC", date: "2026-11-04", category: "conference" }] },
    events: [{ type: "fed", date: "2026-11-04", time: "14:00 ET", title: "FOMC decision", importance: "high" }, { type: "report", date: "2026-11-06", title: "Jobs report", importance: "high" }, { type: "report", date: "2026-11-30", title: "Far away", importance: "high" }, { type: "report", date: "2026-11-03", title: "Minor", importance: "low" }] };
  // bySymbol holds links only; the contract lives in the themes (the shape
  // lib/prediction publishes). The AAPL row is an older inline shape.
  files["prediction-odds.json"] = { builtAtIso: "2026-11-02T14:00:00Z",
    themes: [{ key: "chips", contracts: [{ id: "K-EXP", title: "Export rule by Dec?", p: 30, ch7: 6, daysLeft: 20, venue: "Kalshi" }, { id: "K-OTHER", title: "Other", p: 50, ch7: 1, daysLeft: 5, venue: "Kalshi" }] }],
    bySymbol: { NVDA: [{ id: "K-EXP", sign: -1, rule: "export" }, { id: "K-MISSING", sign: 1 }], AAPL: [{ title: "Old inline line", yes: 0.4, dir: "up" }] } };
  files["NVDA.json"].earningsHx = { events: [
    // As the bake stores them: moves as fractions, the EPS surprise in percent.
    { date: "2026-02-25", session: "PM", surprisePct: 5, impliedMovePct: 0.07, movePct: 0.09, pre10Pct: 0.03, week1Pct: 0.01 },
    { date: "2026-05-27", session: "PM", surprisePct: 3, impliedMovePct: 0.08, movePct: -0.04, pre10Pct: 0.04, week1Pct: -0.02 },
    { date: "2026-08-26", session: "PM", surprisePct: -2, impliedMoveEstPct: 0.06, movePct: 0.02, pre10Pct: -0.01, week1Pct: 0.03 },
  ], longRun: { n: 30, since: "2018-01-01", avgAbsMovePct: 0.0662, maxAbsMovePct: 0.1618 } };
  files["NVDA.json"].fundamentals = { revenue: 1e11, forwardPE: 30, revenueGrowthYoy: 50, grossMargin: 0.75, nextEarningsDate: "2026-11-05" };
  // A rating shown beside newer news of a cut says so in the warnings.
  const nvFile = files["NVDA.json"];
  files["NVDA.json"] = { ...nvFile, credit: { v: 1, status: "ok", rating: "AA", ratingAgency: "S&P", ratingAsOf: "2025-06-01", outlook: "stable", spreadBp: 60, level: "ok", why: [], ratingNews: { title: "Moody's downgrades Nvidia", date: "2026-10-20", dir: "down", link: null } } };
  const rated = await R("get_stock", { ticker: "NVDA" });
  assert.ok(rated.warnings.some((w) => w.startsWith("RATING_NEWS: NVDA's rating here is AA from S&P as of 2025-06-01, but newer news (2026-10-20) says \"Moody's downgrades Nvidia\"")), JSON.stringify(rated.warnings));
  files["NVDA.json"].credit.ratingNews = null;
  assert.ok(!(await R("get_stock", { ticker: "NVDA" })).warnings.some((w) => w.startsWith("RATING_NEWS")), "no rating news, no warning");
  files["NVDA.json"] = nvFile;
  // The earnings files in the shapes the build writes them: the call index
  // keyed by symbol (rows name it `sym`), the call's detail, the event plan
  // keyed by symbol, and the forecast's `companies` array.
  files["earnings-calls.json"] = { builtAtIso: "2026-11-02T14:00:00Z", calls: { NVDA: { sym: "NVDA", company: "Nvidia", quarter: "Q2 FY2027", callDate: "2026-08-26", published: "2026-08-27", source: "fool", headline: "Data center sales rose again", mgmtTone: "confident", stance: "hawkish", analystTone: "positive", epsVerdict: "beat" } } };
  files["transcript-NVDA.json"] = { builtAtIso: "2026-11-02T14:00:00Z", sym: "NVDA", callDate: "2026-08-26", quarter: "Q2 FY2027", summary: { headline: "Data center sales rose again", execSummary: ["Revenue beat.", "Guide raised."], guidance: [{ metric: "Revenue", value: "$54B", period: "Q3", change: "raised" }], mgmtTone: { label: "confident", stance: "hawkish", summary: "s", phrases: [] } } };
  files["earnings-week-plan.json"] = { version: 1, builtAtIso: "2026-11-02T14:00:00Z", plans: { NVDA: { side: "call", conviction: 6.2, openTrade: false, action: "wait", votes: { tape: 1 }, reason: "the run-in is already large" } } };
  files["earnings-forecast.json"] = { builtAtIso: "2026-11-02T14:00:00Z", companies: [{ symbol: "AAPL", forecast: { status: "ready" } }, { symbol: "NVDA", forecast: { status: "ready", target: { label: "Quarter ending 2026-10-31", end: "2026-10-31" }, currency: "USD", cutoffAt: "2026-11-01T00:00:00Z",
    outputs: { revenue: 54123456789.4, eps: 1.23456, netIncome: 3e10 }, bands: { revenue: { p50: [5.2e10, 5.6e10], p80: [5e10, 5.8e10] }, eps: { p50: [1.1, 1.3], p80: [1, 1.4] } }, baseline: { revenue: 3.5e10, eps: 0.8 }, history: { label: "Drivers", active: true, status: "in use" }, warnings: [], manifest: { big: "x" } } }] };
  files["AAPL.json"] = { builtAtIso: "2026-11-02T14:00:00Z", symbol: "AAPL", spot: 230, fundamentals: { forwardPE: 28 }, technicals: { rsi: 45 } };
  files["rfr-history.json"] = { rate: 0.04 };
  files["owner-market-brief.json"] = { builtAtIso: "2026-11-02T14:10:00Z", headline: "Market posture · neutral", summary: "s", changesSince: "2026-11-01T20:00:00Z", changes: [{ kind: "new", title: "t", tab: "market" }],
    priorities: [{ title: "Credit", detail: "d", tab: "valuation-lab" }], findings: [{ title: "F", detail: "d", priority: 0, tab: "market" }],
    coverage: [{ id: "market", label: "Market analysis", key: "market-analysis.json", status: "available", asOf: "2026-11-02T14:00:00Z", staleAt: "2026-11-06T14:00:00Z" }, { id: "x", label: "Old desk", key: "x.json", status: "available", asOf: "2026-10-01T14:00:00Z", staleAt: "2026-10-05T14:00:00Z" }],
    desk: { dataChecks: { mode: "guard", counts: { feeds: 12, ok: 11, fail: 1 }, failed: ["news"] } } };
  files["bottom-tracker.json"] = { builtAtIso: "2026-11-02T14:00:00Z", asOf: "2026-11-02", verdict: "pullback" };
  files["quant-labs.json"] = { builtAt: "2026-11-02T14:00:00Z", card: { asOf: "2026-10-31", inDecline: false, fall: [{ id: "fall10_6m", label: "10% fall in 6 months", p: 0.22, base: 0.18 }], recovery: [] } };
  files["history-rhymes.json"] = { builtAtIso: "2026-11-02T14:00:00Z", now: { stage: "late boom", market: { stage: "boom" } } };
  files["engines-record.json"] = { builtAtIso: "2026-11-02T14:00:00Z", open: [{ tradeId: "MAC-SPY-2", engine: "macro", symbol: "SPY", side: "put", entryDate: "2026-11-02T15:00:00Z" }],
    closed: [{ tradeId: "REV-AMD-1", engine: "reversion", symbol: "AMD", side: "call", entryDate: "2026-10-20T15:00:00Z", exitDate: "2026-11-02T14:30:00Z", status: "target", optionPnlPct: 40 }] };
  files["grades-history.json"] = { changes: [{ symbol: "NVDA", date: "2026-11-02T14:00:00Z", prevTotal: 7, total: 8.5, deltaScore: 1.5 }, { symbol: "TSLA", date: "2026-11-02T14:00:00Z", prevTotal: 1, total: -3, deltaScore: -4 }, { symbol: "MSFT", date: "2026-11-02T14:00:00Z", prevTotal: 1, total: 2, deltaScore: 1 }] };
  files["source-health.json"] = { builtAtIso: "2026-11-02T14:00:00Z", counts: { sources: 2, ok: 1 }, sources: [{ id: "yahoo", label: "Yahoo", state: "ok" }, { id: "gdelt", label: "GDELT", state: "failing", note: "rate limited" }] };
  files["ai-cost-history.json"] = { v: 2, target: 4, updatedAt: "2026-11-02T14:00:00Z", days: [{ d: "2026-11-01", usd: 1.2, calls: 100 }, { d: "2026-11-02", usd: 0.8, calls: 50 }],
    etDays: [{ d: "2026-10-30", usd: 2, calls: 120 }, { d: "2026-11-01", usd: 1.25, calls: 100, providers: { claude: 1.2 }, models: { m: 1.2 } }, { d: "2026-11-02", usd: 0.75, calls: 50, providers: { claude: 0.7 }, models: { m: 0.7 }, types: { brief: { calls: 3, usd: 0.2 } } }],
    config: { at: "2026-11-02T14:00:00Z", budgetPerTradingDay: 4, monthlyCredit: 100 } };

  // scan_options: bands, earnings filter, Owner grade.
  const sc = await R("scan_options", { band: ["very-rich"] });
  assert.deepEqual(sc.results.rows.map((x) => x.symbol), ["NVDA"]);
  assert.equal(sc.results.rows[0].grade.side, "call", "the Owner sees the grade");
  const scPub = await R("scan_options", { no_earnings_within_days: 30 }, pub);
  assert.deepEqual(scPub.results.rows.map((x) => x.symbol), ["AAPL"]);
  assert.ok(!JSON.stringify(scPub).includes('"grade"'), "no grade (call/put) in public results");
  assert.equal((await R("scan_options", { sort: "change_5d", ascending: true }, pub)).results.rows[0].symbol, "AAPL");

  // get_event_risk: the Owner's book by default, macro in the window only.
  const evr = await R("get_event_risk", { days: 7 });
  assert.equal(evr.results.symbols_from, "open book");
  assert.ok(evr.results.macro.some((m) => m.title === "FOMC decision") && !evr.results.macro.some((m) => m.title === "Far away" || m.title === "Minor"));
  const nv = evr.results.by_symbol.find((x) => x.symbol === "NVDA");
  assert.ok(nv && nv.earnings.implied_move_pct === 8 && nv.held_by && nv.company_events.length === 1 && nv.odds_lines[0].yes_pct === 30, JSON.stringify(nv));
  assert.equal(nv.odds_lines.length, 1, "a link with no contract is left out");
  assert.deepEqual({ t: nv.odds_lines[0].title, c: nv.odds_lines[0].change_7d_pts, m: nv.odds_lines[0].moves_stock, d: nv.odds_lines[0].days_left, v: nv.odds_lines[0].venue }, { t: "Export rule by Dec?", c: 6, m: "down if yes", d: 20, v: "Kalshi" });
  const evAapl = (await R("get_event_risk", { symbols: ["AAPL"] }, pub)).results.by_symbol[0];
  assert.equal(evAapl.odds_lines[0].title, "Old inline line"); assert.equal(evAapl.odds_lines[0].yes_pct, 40);
  const evPub = await R("get_event_risk", { symbols: ["nvda"] }, pub);
  assert.ok(evPub.results.by_symbol[0].held_by === null && !("big_news" in evPub.results.by_symbol[0]), "public: no book, no Owner news");
  assert.equal((await R("get_event_risk", {}, pub)).results.symbols_from, "none (market-wide view)");
  assert.equal((await R("get_event_risk", { symbols: ["ZZZZ"] }, pub)).error.code, "NOT_COVERED");

  // price_strategy: a call spread from the saved chain.
  const ps = await R("price_strategy", { symbol: "NVDA", legs: [{ type: "call", side: "buy", strike: 200, expiry: "2026-11-20" }, { type: "call", side: "sell", strike: 210, expiry: "2026-11-20" }] }, pub);
  assert.ok(ps.results, JSON.stringify(ps).slice(0, 300));
  assert.equal(ps.results.net.debit_usd, (2.5 - 0.075) * 100 > 0 ? ps.results.net.debit_usd : -1);
  assert.equal(ps.results.net.debit_usd, Math.round(((2.5) - (0.1 + 0.05) / 2) * 100 * 100) / 100, "mid of 2/3 minus mid of 0.05/0.1");
  const atx = ps.results.at_first_expiry;
  assert.ok(atx.max_profit_usd > 0 && atx.max_loss_usd < 0 && atx.breakevens.length === 1 && atx.chance_of_profit_pct > 0 && atx.chance_of_profit_pct < 100, JSON.stringify(atx));
  assert.ok(Math.abs(atx.max_profit_usd - (1000 - ps.results.net.debit_usd)) <= 2, "max profit = width - debit");
  const naked = await R("price_strategy", { symbol: "NVDA", legs: [{ type: "call", side: "sell", strike: 210, expiry: "2026-11-20" }], price_at: "natural", days_forward: 5, iv_change_points: 5 }, pub);
  assert.equal(naked.results.at_first_expiry.max_loss_usd, "unlimited");
  assert.equal(naked.results.net.credit_usd, 5, "natural: sell at the 0.05 bid");
  assert.equal(naked.results.after_days.days, 5);
  assert.equal((await R("price_strategy", { symbol: "NVDA", legs: [{ type: "call", side: "buy", strike: 201, expiry: "2026-11-20" }] }, pub)).error.code, "NOT_FOUND");
  assert.match((await R("price_strategy", { symbol: "NVDA", legs: [{ type: "call", side: "buy", strike: 200, expiry: "2026-12-18" }] }, pub)).error.message, /2026-11-20/);
  const cov = await R("price_strategy", { symbol: "NVDA", legs: [{ type: "shares", side: "buy", quantity: 100 }, { type: "call", side: "sell", strike: 210, expiry: "2026-11-20" }] }, pub);
  assert.ok(cov.results.at_first_expiry.max_profit_usd > 0 && cov.results.at_first_expiry.max_loss_usd < 0, "covered call has a capped profit");

  // get_earnings_setup
  const es = await R("get_earnings_setup", { symbol: "NVDA" });
  assert.equal(es.results.next_report.implied_move_pct, 8);
  assert.equal(es.results.past_reports.count, 3);
  assert.equal(es.results.past_reports.beat_implied, "1 of 3");
  assert.equal(es.results.past_reports.avg_abs_move_pct, 5, "moves in percent (stored as fractions)");
  assert.equal(es.results.past_reports.largest_move_pct, 9);
  assert.equal(es.results.past_reports.prints[0].implied_move_pct, 7);
  assert.equal(es.results.past_reports.prints[2].implied_estimated, true);
  assert.equal(es.results.past_reports.long_run.avgAbsMovePct, 6.6); assert.equal(es.results.past_reports.long_run.n, 30);
  assert.equal(es.results.past_reports.eps_beats, "2 of 3 beat by more than 1%");
  assert.ok("top_picks_event_plan" in es.results, "Owner fields present");
  // 2026-12-11: these three read shapes the files never had, so they were null for every stock.
  const lc = es.results.last_call;
  assert.ok(lc && lc.quarter === "Q2 FY2027" && lc.date === "2026-08-26" && lc.headline === "Data center sales rose again" && lc.management_tone === "confident" && lc.eps_verdict === "beat", JSON.stringify(lc));
  assert.deepEqual(lc.guidance, [{ metric: "Revenue", value: "$54B", period: "Q3", change: "raised" }]);
  assert.deepEqual(lc.summary, ["Revenue beat.", "Guide raised."]);
  assert.equal(lc.page, "/?tab=calls&s=NVDA");
  assert.deepEqual([es.results.top_picks_event_plan.action, es.results.top_picks_event_plan.side, es.results.top_picks_event_plan.conviction, es.results.top_picks_event_plan.reason], ["wait", "call", 6.2, "the run-in is already large"]);
  const ef = es.results.earnings_forecast;
  assert.ok(ef && ef.quarter === "Quarter ending 2026-10-31" && ef.revenue === 54123456789 && ef.eps === 1.23 && ef.revenue_range.p50[0] === 5.2e10 && ef.eps_range.p80[1] === 1.4 && ef.history_rule.in_use === true && !("manifest" in ef), JSON.stringify(ef));
  const esPub = await R("get_earnings_setup", { symbol: "NVDA" }, pub);
  assert.ok(!("top_picks_event_plan" in esPub.results) && !("earnings_forecast" in esPub.results), "public: no Owner fields");
  assert.equal(esPub.results.last_call.headline, "Data center sales rose again", "the call is public");
  assert.equal((await R("get_earnings_setup", { symbol: "AAPL" })).results.last_call, null, "no call saved: null");
  // A stock outside the earnings week board reads its own upcoming report
  // (`earningsHx.next`): date, session and implied move (fixed 2026-12-26).
  files["AAPL.json"].earningsHx = { events: [], next: { date: "2026-12-03", session: "PM", impliedMovePct: 0.045 } };
  const esNext = (await R("get_earnings_setup", { symbol: "AAPL" })).results.next_report;
  assert.deepEqual([esNext.date, esNext.session, esNext.implied_move_pct], ["2026-12-03", "PM", 4.5]);
  // Sources that name another day are listed and warned about; tastytrade's
  // date is the Owner's only; a day apart, or the last report under a wrong
  // date, is not a disagreement (2026-12-26).
  const calWas = files["calendar.json"].events, tastyWas = files["tastytrade-metrics.json"];
  files["calendar.json"].events = [...calWas, { type: "earnings", symbol: "AAPL", date: "2026-11-24", session: "AM", source: "Nasdaq" }, { type: "earnings", symbol: "NVDA", date: "2026-11-12", session: "PM", source: "Nasdaq" }];
  files["tastytrade-metrics.json"] = { asOf: "2026-11-02T14:00:00Z", rows: { AAPL: { earn: { date: "2026-12-10", session: "PM" } } } };
  const esOwn = await R("get_earnings_setup", { symbol: "AAPL" }), esAny = await R("get_earnings_setup", { symbol: "AAPL" }, pub);
  assert.deepEqual(esOwn.results.next_report.other_dates, [{ date: "2026-11-24", session: "AM", sources: ["Calendar page (Nasdaq)"] }, { date: "2026-12-10", session: "PM", sources: ["tastytrade"] }]);
  assert.ok(esOwn.warnings.some((x) => /^DATE_DISAGREES: .*2026-12-03 here, 2026-11-24 from Calendar page \(Nasdaq\); 2026-12-10 from tastytrade/.test(x)), JSON.stringify(esOwn.warnings));
  assert.deepEqual(esAny.results.next_report.other_dates.map((x) => x.date), ["2026-11-24"], "public: the Calendar's date only");
  assert.ok(!/tastytrade/i.test(JSON.stringify(esAny)), "public: nothing from the Owner's feed, not even its name");
  files["AAPL.json"].earningsHx.events = [{ date: "2026-10-29", session: "PM", epsActual: 1.9 }];
  files["tastytrade-metrics.json"].rows.AAPL.earn = { date: "2026-12-04", session: "AM" };
  const esSame = await R("get_earnings_setup", { symbol: "AAPL" });
  assert.ok(!("other_dates" in esSame.results.next_report) && !esSame.warnings.some((x) => /DATE_DISAGREES/.test(x)), "one day apart, or 26 days after the last report: the same report");
  files["calendar.json"].events = calWas;
  if (tastyWas === undefined) delete files["tastytrade-metrics.json"]; else files["tastytrade-metrics.json"] = tastyWas;
  delete files["AAPL.json"].earningsHx;

  // compare_stocks
  const cs = await R("compare_stocks", { symbols: ["NVDA", "aapl"] });
  assert.deepEqual(cs.results.stocks.map((x) => x.symbol), ["NVDA", "AAPL"]);
  assert.equal(cs.results.stocks[0].fundamentals.forwardPE, 30);
  assert.equal(cs.results.stocks[0].options.band, "very-rich");
  assert.ok(cs.results.stocks[0].grade && cs.results.stocks[0].above_200d === true);
  const csPub = await R("compare_stocks", { symbols: ["NVDA", "AAPL"] }, pub);
  assert.ok(!JSON.stringify(csPub).includes('"grade"'), "public compare has no grade");
  assert.equal((await R("compare_stocks", { symbols: ["NVDA", "NVDA"] }, pub)).error.code, "INVALID_INPUT");

  // screen_wide
  const sw = await R("screen_wide", { trend: "golden", window: "1m" }, pub);
  assert.deepEqual(sw.results.rows.map((x) => x.symbol), ["NVDA", "AAPL"], "golden cross, by 1-month return");
  assert.deepEqual((await R("screen_wide", { min_relative_volume: 2 }, pub)).results.rows.map((x) => x.symbol), ["XYZ"]);
  assert.deepEqual((await R("screen_wide", { earnings_within_days: 10, covered_only: true }, pub)).results.rows.map((x) => x.symbol), []);
  assert.deepEqual((await R("screen_wide", { within_pct_of_high: 5 }, pub)).results.rows.map((x) => x.symbol), ["NVDA"]);

  // Owner-only reads.
  const hv = await R("get_house_view", {});
  assert.equal(hv.results.market_risk.bottom_tracker.verdict, "pullback");
  assert.equal(hv.results.market_risk.fall_odds[0].chance_pct, 22);
  assert.equal(hv.results.market_risk.booms_busts.whole_market_stage, "boom");
  assert.equal(hv.results.book.engine_open, 1);
  assert.ok(!("not_at_webull" in hv.results.book), "a brief from before the labels says nothing");
  assert.equal(hv.results.top_picks_mode, "auto");
  assert.match(JSON.stringify(await tool("get_house_view", {}, pub)), /Unknown tool/, "hidden from public");

  // A news-positions.json row as lib/news-positions.mjs writes it (level,
  // rule, acted, event {type, title, surprise}).
  files["news-positions.json"] = { version: 1, rows: [{ tradeId: "FUN:AMD-C", src: "engine", engine: "fundamentals", symbol: "AMD", long: true, option: true, level: "close", rule: "guide-cut", acted: true,
    event: { type: "guidance", surprise: -2, confidence: "high", title: "AMD cuts its outlook" }, flaggedAt: "2026-11-02T14:00:00Z" }] };
  // A share trade sits on the record as side "call"; held_now names it shares.
  files["engines-record.json"].open.push({ tradeId: "FUN-MU-S", engine: "fundamentals", symbol: "MU", side: "call", contract: { structure: "shares" }, entryDate: "2026-10-20T15:00:00Z" });
  const wc = await R("whats_changed_for_me", { since: "2026-11-01" });
  assert.deepEqual(wc.results.held_now.MU, ["fundamentals shares"]);
  assert.deepEqual(wc.results.held_now.SPY, ["macro put"]);
  // A trade the paper account never bought is labeled and still counted
  // (Owner decision, 2026-12-24); the label hides with MCP_BOOK_EXPOSURE.
  files["owner-market-brief.json"].desk.notAtWebull = ["MAC-SPY-2"];
  const wcTag = await R("whats_changed_for_me", { since: "2026-10-01" });
  assert.deepEqual(wcTag.results.held_now.SPY, ["macro put (not at Webull)"]);
  assert.deepEqual(wcTag.results.held_now.MU, ["fundamentals shares"], "a bought trade has no label");
  assert.equal(wcTag.results.engines.opened.find((t) => t.symbol === "SPY").note, "not at Webull");
  assert.ok(!("note" in wcTag.results.engines.opened.find((t) => t.symbol === "MU")));
  const hvTag = (await R("get_house_view", {})).results.book;
  assert.deepEqual([hvTag.engine_open, hvTag.not_at_webull], [2, { top_picks: 0, engines: 1 }], "still counted as open");
  const noBook = { headers: so.headers, extra: { ...so.extra, MCP_BOOK_EXPOSURE: "0" } };
  assert.deepEqual((await R("whats_changed_for_me", { since: "2026-11-01" }, noBook)).results.held_now.SPY, ["macro put"], "the book switch hides the label");
  delete files["owner-market-brief.json"].desk.notAtWebull;
  files["engines-record.json"].open.pop();
  assert.deepEqual(wc.results.news_flags.map((f) => [f.symbol, f.made_by, f.action, f.rule, f.acted, f.label, f.surprise, f.title]),
    [["AMD", "fundamentals", "close", "guide-cut", true, "guidance", -2, "AMD cuts its outlook"]], "news flags read the rows' own fields");
  assert.ok(wc.results.engines.closed.some((t) => t.symbol === "AMD") && wc.results.engines.opened.some((t) => t.symbol === "SPY"));
  const gm = wc.results.grade_moves.map((x) => x.symbol).sort();
  assert.deepEqual(gm, ["NVDA", "TSLA"], "held NVDA, plus TSLA's 4-point move; MSFT's 1-point move is left out");
  assert.equal(wc.results.brief_changes.changes.length, 1);

  const dh = await R("get_data_health", { problems_only: true });
  assert.deepEqual(dh.results.feeds.rows.map((f) => f.id), ["gdelt"]);
  assert.deepEqual(dh.results.desks.map((d) => d.status), ["stale"], "a desk past its stale-at time reads stale");
  assert.equal(dh.results.desks_checked_at, "2026-11-02T14:10:00Z", "desk times are the brief's");
  assert.ok(dh.results.audit && dh.results.data_checks.failed[0] === "news");

  const ss = await R("get_site_settings", {});
  assert.ok(Array.isArray(ss.results.settings) && ss.results.changed_count === 0, "no saved settings: nothing changed");
  assert.ok((await R("get_site_settings", { all: true })).results.settings.length > 20);

  const rc = await R("get_running_costs", {});
  assert.equal(rc.results.budget_per_trading_day_usd, 4);
  assert.equal(rc.results.month.so_far_usd, 2, "Eastern-day rows add up");
  assert.equal(rc.results.today.usd, 0.75);
  assert.equal(rc.results.month.by, "US Eastern day");
  // The page's numbers (2026-12-11): November 2026 has 20 trading days
  // (Thanksgiving off), 19 left after Nov 2, and 9 closed days left; the run
  // rate is Oct 30 ($2) a trading day and Nov 1 ($1.25) a closed day.
  assert.deepEqual([rc.results.month.trading_days, rc.results.month.trading_days_left, rc.results.month.budget_usd], [20, 19, 80]);
  assert.equal(rc.results.avg_per_trading_day_usd, 2);
  assert.equal(rc.results.month.at_this_pace_usd, 2 + 2 * 19 + 1.25 * 9, "the page's projection, not calendar days");
  assert.equal(rc.results.today.trading_day, true);
  assert.equal(rc.results.recent_days.find((d) => d.date === "2026-11-01").trading_day, false);
  assert.ok(rc.warnings.some((w) => /^NO_BILL/.test(w)), "no bill read: say so");

  // Coverage: every site page is reachable through a tool or a reference note.
  const lf = (await R("list_features", {})).results;
  const feats = lf.features || lf;
  for (const id of ["compare", "strategies", "mission-control", "running-costs", "owner-settings", "update-checker", "stock"]) {
    const f = feats.find((x) => x.id === id);
    assert.ok(f && f.read_with, id + " has a tool");
  }
  assert.match(JSON.stringify(await R("get_feature", { feature_id: "compare" })), /compare_stocks/);
  for (const n of STOCK) assert.ok(!/NaN|Infinity/.test(JSON.stringify(await R(n, n === "price_strategy" ? { symbol: "NVDA", legs: [{ type: "put", side: "buy", strike: 200, expiry: "2026-11-20" }] } : n === "get_earnings_setup" ? { symbol: "NVDA" } : n === "compare_stocks" ? { symbol: undefined, symbols: ["NVDA", "AAPL"] } : {}))), n + " has no NaN");
  assert.equal(writeAttempts.length, 0, "no store writes");
}

// ---- prompts (2026-12-22) ----
{
  const { PROMPTS, promptsFor } = await import("../lib/mcp/prompts.mjs");
  const { TOOLS: ALL } = await import("../lib/mcp/tools.mjs");
  const allNames = new Set(ALL.map((t) => t.name));
  for (const p of PROMPTS) for (const t of p.tools) assert.ok(allNames.has(t), `${p.name} names a real tool: ${t}`);
  assert.equal(new Set(PROMPTS.map((p) => p.name)).size, PROMPTS.length, "prompt names are unique");
  for (const p of PROMPTS) assert.ok(!allNames.has(p.name), `${p.name} does not reuse a tool name`);
  const pKey = "p".repeat(20) + randomBytes(16).toString("hex");
  const po = { headers: { authorization: `Bearer ${pKey}` }, extra: { MCP_OWNER_KEY: pKey } };
  const pub = { headers: {}, extra: { MCP_PUBLIC_ACCESS: "1" } };
  // The Sports prompts sit with the Sports tools at the Sports endpoint (2026-12-23).
  const ps = { ...po, scope: "sports" };
  const stockPrompts = (await rpc("prompts/list", {}, po)).body.result.prompts;
  const sportsPrompts = (await rpc("prompts/list", {}, ps)).body.result.prompts;
  assert.ok(!stockPrompts.some((p) => p.name.startsWith("sports_")) && sportsPrompts.length && sportsPrompts.every((p) => p.name.startsWith("sports_")), "each address lists its own prompts");
  const ownerList = [...stockPrompts, ...sportsPrompts];
  assert.equal(ownerList.length, PROMPTS.length, "the Owner sees every prompt across the two addresses");
  assert.equal((await rpc("prompts/list", {}, { ...po, extra: { ...po.extra, MCP_SPLIT_SPORTS: "0" } })).body.result.prompts.length, stockPrompts.length, "a stale switch cannot mix prompts");
  for (const p of ownerList) {
    assert.ok(p.name && p.title && p.description && Array.isArray(p.arguments), p.name);
    for (const a of p.arguments) assert.deepEqual(Object.keys(a).sort(), ["description", "name", "required"], "no internal fields leak");
  }
  const pubList = (await rpc("prompts/list", {}, pub)).body.result.prompts.map((p) => p.name);
  assert.deepEqual(pubList.sort(), ["check_stock", "compare_side_by_side", "price_options_idea"], "public callers see only the public prompts");
  // Signed out with public access off: no prompts at all (401 like tools/list).
  assert.equal((await rpc("prompts/list", {}, { headers: {} })).statusCode, 401);
  // A switch that removes a tool hides the prompts that need it.
  const noSports = (await rpc("prompts/list", {}, { ...po, extra: { ...po.extra, SPORTS_ENABLED: "0", MCP_SPLIT_SPORTS: "0" } })).body.result.prompts.map((p) => p.name);
  assert.ok(!noSports.some((n) => n.startsWith("sports_")), "SPORTS_ENABLED=0 hides the sports prompts");
  assert.ok(noSports.includes("morning_desk"));
  const noPos = (await rpc("prompts/list", {}, { ...po, extra: { ...po.extra, MCP_POSITION_EVAL: "0" } })).body.result.prompts.map((p) => p.name);
  assert.ok(!noPos.includes("check_position"), "MCP_POSITION_EVAL=0 hides check_position");
  // promptsFor is the same filter: a tool list without stress_book drops book_risk.
  assert.ok(!promptsFor(ALL.filter((t) => t.name !== "stress_book")).some((p) => p.name === "book_risk"));

  // prompts/get
  const get = (name, args, opts = po) => rpc("prompts/get", { name, arguments: args }, opts);
  const ok = await get("check_stock", { symbol: " $aapl " }, pub);
  assert.equal(ok.statusCode, 200);
  const msg = ok.body.result.messages;
  assert.equal(msg.length, 1);
  assert.equal(msg[0].role, "user");
  assert.equal(msg[0].content.type, "text");
  assert.match(msg[0].content.text, /AAPL/);
  assert.match(msg[0].content.text, /as_of/);
  assert.match(msg[0].content.text, /not investment advice/);
  for (const p of PROMPTS) for (const t of p.tools) {
    const args = Object.fromEntries(p.arguments.filter((a) => a.required).map((a) => [a.name, { symbol: "MSFT", symbols: "AAPL, MSFT", sport: "nfl", kind: "shares", number: "10", view: "up", text: "Mahomes passing yards over 250.5", date: "2027-01-15" }[a.kind]]));
    const r = await get(p.name, args, p.name.startsWith("sports_") ? ps : po);
    assert.ok(r.body.result, `${p.name}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.ok(r.body.result.messages[0].content.text.includes(t), `${p.name} text names ${t}`);
  }
  const err = async (name, args, opts = po) => (await get(name, args, opts)).body.error;
  assert.equal((await err("morning_desk", {}, pub)).code, -32602, "an Owner prompt is unknown to a public caller");
  assert.equal((await err("morning_desk", {}, pub)).message, (await err("no_such_prompt", {}, pub)).message.replace("no_such_prompt", "morning_desk"), "same answer as a prompt that does not exist");
  assert.match((await err("check_stock", {}, pub)).message, /Missing argument: symbol/);
  assert.match((await err("check_stock", { symbol: "not a ticker!" }, pub)).message, /symbol/);
  assert.match((await err("check_stock", { symbol: "AAPL", extra: "x" }, pub)).message, /Unknown argument/);
  assert.match((await err("check_stock", { symbol: { a: 1 } }, pub)).message, /must be text/);
  assert.match((await err("sports_slate", { sport: "nhl" }, ps)).message, /sport/);
  assert.equal((await err("sports_slate", { sport: "nba" })).code, -32602, "a Sports prompt is unknown at /mcp");
  assert.match((await err("check_position", { symbol: "TSLA", kind: "call", quantity: "2", cost: "4.2" })).message, /strike and expiry/);
  assert.match((await err("check_position", { symbol: "TSLA", kind: "call", quantity: "2", cost: "4.2", strike: "250", expiry: "Jan 15" })).message, /YYYY-MM-DD/);
  assert.match((await err("compare_side_by_side", { symbols: "AAPL" }, pub)).message, /2 to 6/);
  assert.match((await err("compare_side_by_side", { symbols: "AAPL, aapl" }, pub)).message, /2 to 6 different/, "repeats count once");
  assert.match((await get("check_stock", { symbol: "AAPL" }, pub)).body.result.messages[0].content.text, /bars 260/, "a year of bars for the 200-day average");
  assert.match((await err("sports_check_entry", { sport: "nba", picks: "x".repeat(401) }, ps)).message, /400/);
  const pos = (await get("check_position", { symbol: "tsla", kind: "Call", quantity: "2", cost: "$4.20", strike: "250", expiry: "2027-01-15" })).body.result.messages[0].content.text;
  assert.match(pos, /2 TSLA 250 calls expiring 2027-01-15 at 4.20/);
  assert.match(pos, /strike 250, expiry 2027-01-15/);
  const shares = (await get("check_position", { symbol: "TSLA", kind: "stock", quantity: "10", cost: "200" })).body.result.messages[0].content.text;
  assert.match(shares, /10 shares of TSLA/);
  assert.ok(!/strike/.test(shares.split("2)")[0].split("1)")[1]), "shares pass no strike");
  const entry = (await get("sports_check_entry", { sport: "NBA", picks: "Jokic points over 26.5\nMurray assists over 6.5" }, ps)).body.result.messages[0].content.text;
  assert.match(entry, /"Jokic points over 26\.5 Murray assists over 6\.5"/, "control characters become spaces");
  assert.match(entry, /do not invent a payout/);
  assert.ok(!/sports_weather/.test((await get("sports_slate", { sport: "nba" }, ps)).body.result.messages[0].content.text), "NBA is indoors: no weather step");
  // The Mcp-Name header is checked for prompts/get too.
  const badHeader = await rpc("prompts/get", { name: "check_stock", arguments: { symbol: "AAPL" } }, { headers: { ...pub.headers, "mcp-name": "book_risk" }, extra: pub.extra });
  assert.equal(badHeader.statusCode, 400);

  // completion/complete
  const comp = async (name, arg, value, opts = po) => (await rpc("completion/complete", { ref: { type: "ref/prompt", name }, argument: { name: arg, value } }, opts)).body.result.completion;
  assert.deepEqual((await comp("sports_slate", "sport", "n", ps)).values, ["nba", "nfl"]);
  assert.deepEqual((await comp("check_position", "kind", "")).values, ["call", "put", "shares"]);
  assert.deepEqual((await comp("price_options_idea", "view", "d", pub)).values, ["down"]);
  assert.deepEqual((await comp("check_stock", "symbol", "A", pub)).values, [], "free arguments get no list");
  assert.deepEqual((await comp("sports_slate", "sport", "n", pub)).values, [], "a hidden prompt completes nothing");
  assert.deepEqual((await rpc("completion/complete", { ref: { type: "ref/resource", uri: "x" }, argument: { name: "a", value: "" } }, po)).body.result.completion.values, []);

  // The catalog hash covers prompts.
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS, PROMPTS.slice(1)), "removing a prompt changes the hash");
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS, PROMPTS.map((p, i) => (i === 0 ? { ...p, description: p.description + " " } : p))), "a changed prompt changes the hash");
  assert.equal(toolCatalogHash(), toolCatalogHash(TOOLS, [...PROMPTS].reverse()), "prompt order does not change the hash");
  const init = (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }, po)).body.result;
  assert.deepEqual(init.capabilities.prompts, { listChanged: false });
  assert.equal(writeAttempts.length, 0, "prompts write nothing");
}

// ---- MCP Apps answer cards (2026-12-22) ----
{
  const { APP_CARDS, UI_MIME, cardHtml } = await import("../lib/mcp/apps.mjs");
  const { TOOLS: ALL } = await import("../lib/mcp/tools.mjs");
  for (const c of APP_CARDS) {
    assert.ok(ALL.some((t) => t.name === c.tool), `${c.name} reads a real tool`);
    assert.match(c.uri, /^ui:\/\/mingstreet\/[a-z-]+\.html$/);
    const html = cardHtml(c);
    assert.ok(html.startsWith("<!DOCTYPE html>"), "an HTML5 document");
    assert.ok(Buffer.byteLength(html) < 40_000, `${c.name} stays small`);
    for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /innerHTML/, /<script[^>]+src=/i, /<link[^>]+href=/i, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, /tools\/call/, /ui\/open-link/, /eval\(/]) {
      assert.ok(!bad.test(html), `${c.name}: no ${bad}`);
    }
  }
  const aKey = "a".repeat(20) + randomBytes(16).toString("hex");
  // An old switch cannot restore the merged card list.
  const ao = { headers: { authorization: `Bearer ${aKey}` }, extra: { MCP_OWNER_KEY: aKey, MCP_SPLIT_SPORTS: "0" } };
  const pub = { headers: {}, extra: { MCP_PUBLIC_ACCESS: "1" } };
  const metaOf = (list, name) => list.find((t) => t.name === name)?._meta;
  // Split (the default, 2026-12-23): the game-day card goes with the Sports tools.
  const splitOwner = { ...ao, extra: { MCP_OWNER_KEY: aKey } };
  const stockCards = (await rpc("resources/list", {}, splitOwner)).body.result.resources.map((r) => r.uri);
  const sportsCards = (await rpc("resources/list", {}, { ...splitOwner, scope: "sports" })).body.result.resources.map((r) => r.uri);
  assert.ok(!stockCards.includes("ui://mingstreet/game-day.html") && stockCards.length === APP_CARDS.length - 1, "/mcp has the stock cards");
  assert.deepEqual(sportsCards, ["ui://mingstreet/game-day.html"], "the Sports endpoint has the game-day card");
  assert.equal((await rpc("resources/read", { uri: "ui://mingstreet/game-day.html" }, splitOwner)).body.error.code, -32002, "and only there");
  const ownerTools = [...(await rpc("tools/list", {}, ao)).body.result.tools, ...(await rpc("tools/list", {}, { ...ao, scope: "sports" })).body.result.tools];
  for (const c of APP_CARDS) {
    assert.deepEqual(metaOf(ownerTools, c.tool), { ui: { resourceUri: c.uri }, "ui/resourceUri": c.uri }, `${c.tool} links its card`);
  }
  assert.equal(ownerTools.filter((t) => t._meta).length, APP_CARDS.length, "only the card tools carry _meta");
  const ownerRes = [...(await rpc("resources/list", {}, ao)).body.result.resources, ...(await rpc("resources/list", {}, { ...ao, scope: "sports" })).body.result.resources];
  assert.deepEqual(ownerRes.map((r) => r.uri).sort(), APP_CARDS.map((c) => c.uri).sort());
  for (const r of ownerRes) assert.equal(r.mimeType, UI_MIME);
  const pubRes = (await rpc("resources/list", {}, pub)).body.result.resources.map((r) => r.uri);
  assert.deepEqual(pubRes, ["ui://mingstreet/price-chart.html"], "public callers see only the public card");
  assert.equal((await rpc("resources/list", {}, { headers: {} })).statusCode, 401, "signed out with public access off");
  const read = await rpc("resources/read", { uri: "ui://mingstreet/price-chart.html" }, pub);
  const content = read.body.result.contents[0];
  assert.equal(content.mimeType, UI_MIME);
  assert.equal(content.uri, "ui://mingstreet/price-chart.html");
  assert.equal(content.text, cardHtml(APP_CARDS[0]));
  assert.deepEqual(content._meta, { ui: { prefersBorder: true } });
  const hidden = (await rpc("resources/read", { uri: "ui://mingstreet/position-check.html" }, pub)).body.error;
  const missing = (await rpc("resources/read", { uri: "ui://mingstreet/nope.html" }, pub)).body.error;
  assert.equal(hidden.code, -32002, "an Owner card is not found for a public caller");
  assert.equal(hidden.message.replace("position-check", "x"), missing.message.replace("nope", "x"), "same answer as a card that does not exist");
  assert.equal((await rpc("resources/read", {}, pub)).body.error.code, -32002);
  // Switches: Sports off drops the game-day card; MCP_APPS=0 drops every card and link.
  const noSports = (await rpc("resources/list", {}, { ...ao, extra: { ...ao.extra, SPORTS_ENABLED: "0" } })).body.result.resources.map((r) => r.uri);
  assert.ok(!noSports.includes("ui://mingstreet/game-day.html") && noSports.length === APP_CARDS.length - 1);
  const off = { ...ao, extra: { ...ao.extra, MCP_APPS: "0" } };
  assert.equal((await rpc("tools/list", {}, off)).body.result.tools.filter((t) => t._meta).length, 0, "MCP_APPS=0 drops the links");
  assert.deepEqual((await rpc("resources/list", {}, off)).body.result.resources, []);
  assert.equal((await rpc("resources/read", { uri: "ui://mingstreet/price-chart.html" }, off)).body.error.code, -32002);
  // The tool answers are unchanged: the card reads the same result as the model.
  const ph = await tool("get_price_history", { ticker: "NVDA" }, pub);
  assert.ok(ph.content[0].type === "text" && ph.structuredContent.results.bars.length, "text answer kept for apps without cards");
  // The version hash covers the cards.
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS, undefined, APP_CARDS.slice(1)), "removing a card changes the hash");
  assert.notEqual(toolCatalogHash(), toolCatalogHash(TOOLS, undefined, APP_CARDS.map((c, i) => (i === 0 ? { ...c, title: c.title + "!" } : c))), "a changed card changes the hash");
  assert.equal(writeAttempts.length, 0, "cards write nothing");
}

// ---- Independent deployments, each with its own /mcp ----
{
  const route = (url) => mcpRouteOf({ url, query: {} });
  assert.equal(route("/mcp/sports"), null);
  assert.equal(route("/.well-known/oauth-protected-resource/mcp/sports"), null);
  assert.deepEqual(route("/mcp?scope=sports"), { action: "mcp" });
  assert.ok(!oauth.resourceAllowed(`${ORIGIN}/mcp/sports`, ORIGIN));
  assert.ok(!oauth.resourceAllowed("https://other.test/mcp", ORIGIN));
  const anon = await rpc("tools/list", {}, { headers: {}, scope: "sports" });
  assert.equal(anon.statusCode, 401);
  assert.ok(anon.headers["www-authenticate"].includes(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`));
  const iStock = (await rpc("initialize", { protocolVersion: "2025-06-18" })).body.result;
  const iSports = (await rpc("initialize", { protocolVersion: "2025-06-18" }, { scope: "sports" })).body.result;
  assert.equal(iStock.serverInfo.name, "mingstreet");
  assert.equal(iSports.serverInfo.name, "mingstreet-sports");
  assert.equal(iSports.serverInfo.version, iStock.serverInfo.version);
  assert.match(iStock.instructions, /list_features/);
  assert.ok(!/sports_/.test(iStock.instructions), "the stock text names no Sports tool");
  assert.match(iSports.instructions, /NBA, NFL, MLB and soccer/);
  assert.match(iSports.instructions, /sports_game_day/);
  for (const name of ["sports_best_bets", "sports_evaluate_entry", "sports_get_board"]) assert.ok(iSports.instructions.includes(name), `the Sports text names ${name}`);
  const joinedInit = (await rpc("initialize", { protocolVersion: "2025-06-18" }, { extra: { MCP_SPLIT_SPORTS: "0" } })).body.result.instructions;
  assert.equal(joinedInit, iStock.instructions);
  // Every tool the instructions name is a real tool.
  for (const text of [iStock.instructions, iSports.instructions]) {
    for (const n of text.match(/\b(?:get|sports|list|value|evaluate|stress|scan|price|schwab)_[a-z_]+\b/g) || []) {
      if (n === "schwab_") continue;
      assert.ok(TOOLS.some((t) => t.name === n), `instructions name a real tool: ${n}`);
    }
  }
  // Neither site advertises or executes the other catalog.
  const misplaced = await rpc("tools/call", { name: "sports_list_games", arguments: { sport: "nba" } });
  assert.equal(misplaced.body.error.message, "Unknown tool: sports_list_games");
  const back = await rpc("tools/call", { name: "list_features", arguments: {} }, { scope: "sports" });
  assert.equal(back.body.error.message, "Unknown tool: list_features");
  const pubCall = await rpc("tools/call", { name: "sports_list_games", arguments: { sport: "nba" } }, { headers: {}, extra: { MCP_PUBLIC_ACCESS: "1" } });
  assert.equal(pubCall.body.error.message, "Unknown tool: sports_list_games", "no hint for a tool the caller cannot use");
  // Sports identifies only its own connector.
  const page = await call((req, res) => handleMcpRequest(req, res, { ...deps(), scope: "sports" }), { method: "GET", headers: { accept: "text/html" } });
  assert.match(String(page.body), /Mingstreet Sports MCP server/);
  assert.ok(String(page.body).includes(`${ORIGIN}/mcp`));
  assert.ok(!/sports_/.test(String(page.body)));
  const card = await call(authHandler, { query: { action: "mcp-meta", kind: "card" } });
  assert.equal(card.body.related, undefined);
}

console.log("mcp-smoke: ok");
