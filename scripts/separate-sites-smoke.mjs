// Exercise both Vercel entry points offline, even with identical signing secrets.
import assert from "node:assert/strict";
import "./nba-overview-smoke.mjs";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { renderSports } from "../sports/render.mjs";
import { siteLocale } from "../lib/site-locales.mjs";
import { SPORTS_PAGE_IDS } from "../lib/owner-access-policy.mjs";
import { SESSION_COOKIE, signSession } from "../lib/session.mjs";
import { OWNER_SETTINGS_KEY, OWNER_SETTINGS_APPLIED_KEY } from "../lib/owner-settings.mjs";

for (const k of Object.keys(process.env)) {
  if (/^(R2_|BLOB_|DISCORD_|SPORTS_|MCP_|SESSION_|CPU_METER)/.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  PRIVATE_DATA_ENABLED: "1", SESSION_SECRET: randomBytes(32).toString("hex"),
  DISCORD_CLIENT_ID: "fixture", DISCORD_CLIENT_SECRET: "fixture", DISCORD_GUILD_ID: "123",
  DISCORD_TOPPICKS_ROLE_ID: "456", MCP_SPLIT_SPORTS: "0", MCP_OWNER_KEY: randomBytes(32).toString("hex"),
});
const mem = new Map();
const { store } = await import("../lib/datastore.mjs");
store.backend = "memory";
store.get = store.rawGet = async k => mem.get(k) ?? null;
store.put = store.rawPut = async (k, v) => mem.set(k, Buffer.from(v));
let roles = ["456"];
globalThis.fetch = async url => {
  if (url === "https://discord.com/api/oauth2/token") return Response.json({ access_token: "fixture", refresh_token: "fixture", expires_in: 604800 });
  if (url === "https://discord.com/api/users/@me/guilds/123/member") return Response.json({ roles, user: { id: "789" } });
  throw Error("Unexpected network request");
};
const dataRoute = (await import("../api/data/[...path].js")).default;
const stocks = (await import("../api/auth/[action].js")).default;
const sports = (await import("../sports/api/auth/[action].js")).default;
const origin = handler => handler === sports ? "https://sports.example" : "https://stocks.example";
async function call(handler, action, { cookie, query, body, headers } = {}) {
  const host = origin(handler);
  const req = { url: (handler === dataRoute ? "/api/data/" : "/api/auth/") + action, method: body ? "POST" : "GET", query: { action, ...query }, body,
    headers: { host: new URL(host).host, origin: host, cookie, "content-type": "application/json", ...headers } };
  const res = {
    headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(n) { this.statusCode = n; return this; }, json(v) { this.body = v; }, end(v) { this.body = v; },
  };
  await handler(req, res);
  return res;
}
async function login(handler) {
  const start = await call(handler, "discord-login");
  const params = new URL(start.headers.location).searchParams;
  assert.equal(params.get("redirect_uri"), origin(handler) + "/api/auth/discord-callback");
  const cookie = start.headers["set-cookie"].split(";")[0];
  const query = { code: "fixture", state: params.get("state") };
  const result = await call(handler, "discord-callback", { cookie, query });
  assert.equal(result.statusCode, 302);
  if (!roles.length) return result.headers.location;
  assert.equal(result.headers.location, handler === sports ? "/" : "/?tab=quant");
  const session = result.headers["set-cookie"].find(s => s.startsWith(SESSION_COOKIE + "="));
  assert.doesNotMatch(session, /Domain=/i);
  return session.split(";")[0];
}
// Even a copied public-access flag must not enable guest access on Sports.
process.env.MCP_PUBLIC_ACCESS = "1";
assert.equal((await call(sports, "mcp", { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).statusCode, 401);
delete process.env.MCP_PUBLIC_ACCESS;
const stockCookie = await login(stocks);
const sportCookie = await login(sports);
roles = [];
assert.match(await login(sports), /denied=role/);
const legacy = SESSION_COOKIE + "=" + await signSession({ sub: "789", tr: true, tp: true });
assert.equal((await call(stocks, "me", { cookie: legacy })).body.authed, true);
assert.equal((await call(stocks, "me", { cookie: sportCookie })).body.authed, false);
const query = { sports: "status" };
for (const cookie of [undefined, stockCookie, legacy]) {
  assert.equal((await call(sports, "me", { cookie })).body.sports, false);
  assert.equal((await call(sports, "me", { cookie, query })).statusCode, 403);
}
assert.equal((await call(sports, "me", { cookie: sportCookie, query })).statusCode, 200);
assert.equal((await call(stocks, "me", { cookie: stockCookie, query })).statusCode, 404);
assert.equal((await call(sports, "me", { cookie: sportCookie, query: { data: "picks.json" } })).statusCode, 404);
assert.equal((await call(sports, "webull-mirror", { cookie: sportCookie })).statusCode, 404);
assert.equal((await call(sports, "me", { cookie: sportCookie, query: { sports: "save-entry" },
  body: {}, headers: { origin: origin(stocks) } })).statusCode, 403);

for (const [handler, cookie, own, other] of [
  [stocks, stockCookie, { PICKS_COUNT: 3 }, { SPORTS_BOOK_GRID: false }],
  [sports, sportCookie, { SPORTS_BOOK_GRID: false }, { PICKS_COUNT: 2 }],
]) {
  const settings = body => call(handler, "owner-settings", { cookie, body });
  const { body } = await settings();
  assert(body.settings.length && body.settings.every(s => s.key.startsWith("SPORTS_") === (handler === sports)));
  assert.equal((await settings({ act: "set", values: other, confirm: true })).statusCode, 400);
  assert.equal((await settings({ act: "set", values: own, confirm: true })).statusCode, 200);
  const metadata = await call(handler, "mcp-meta", { query: { kind: "resource" } });
  assert.equal(metadata.body.resource, origin(handler) + "/mcp");
  const rpc = (method, params) => call(handler, "mcp", {
    headers: { authorization: "Bearer " + process.env.MCP_OWNER_KEY },
    query: { scope: "stocks" }, body: { jsonrpc: "2.0", id: 1, method, params },
  });
  const names = (await rpc("tools/list", {})).body.result.tools.map(t => t.name);
  assert(names.includes(handler === sports ? "sports_get_data_health" : "get_data_health"));
  assert(names.every(n => n.startsWith("sports_") === (handler === sports)));
  const wrong = handler === sports ? "get_data_health" : "sports_get_data_health";
  assert((await rpc("tools/call", { name: wrong, arguments: {} })).body.error);
  const client = await call(handler, "mcp-oauth", { query: { step: "register" },
    body: { redirect_uris: ["https://client.example/cb"], client_name: "Smoke" } });
  const consent = await call(handler, "mcp-oauth", { query: { step: "authorize", response_type: "code",
    client_id: client.body.client_id, code_challenge_method: "S256", code_challenge: "a".repeat(43) } });
  assert.equal(consent.statusCode, 200);
  assert.equal(consent.body.includes("Schwab"), handler === stocks);
  assert.equal(consent.body.includes("sports journal"), handler === sports);
  // Connecting an app stays in one browser from the connect page to Discord.
  const verifier = "v".repeat(43), redirect_uri = "https://client.example/cb", client_id = client.body.client_id;
  const connectPage = await call(handler, "mcp-oauth", { query: { step: "authorize", response_type: "code", client_id,
    code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") } });
  const jar = r => [].concat(r.headers["set-cookie"] || []).map(c => c.split(";")[0]);
  const next = { step: "authorize", consent: decodeURIComponent(/consent=([^"]+)"/.exec(connectPage.body)[1]) };
  for (const cookie of [undefined, jar(consent).join("; ")]) {
    const stopped = await call(handler, "mcp-oauth", { query: next, cookie });
    assert.equal(stopped.statusCode, 400);
    assert.equal(stopped.headers.location, undefined);
  }
  const toDiscord = await call(handler, "mcp-oauth", { query: next, cookie: jar(connectPage).join("; ") });
  assert.equal(toDiscord.statusCode, 302);
  const discord = new URL(toDiscord.headers.location);
  assert.equal(discord.hostname, "discord.com");
  const answer = { code: "fixture", state: discord.searchParams.get("state") };
  assert.match((await call(handler, "discord-callback", { query: answer })).headers.location, /denied=state/);
  roles = ["456"];
  const back = await call(handler, "discord-callback", { query: answer, cookie: jar(connectPage).concat(jar(toDiscord)).join("; ") });
  assert.equal(jar(back).some(c => c.startsWith(SESSION_COOKIE + "=")), false);
  const connected = new URL(back.headers.location);
  assert.equal(connected.origin + connected.pathname, redirect_uri);
  const token = body => call(handler, "mcp-oauth", { query: { step: "token" }, body: { client_id, ...body } });
  const first = await token({ grant_type: "authorization_code", code: connected.searchParams.get("code"), redirect_uri, code_verifier: verifier });
  assert.equal(first.statusCode, 200);
  assert.equal((await token({ grant_type: "refresh_token", refresh_token: first.body.refresh_token })).statusCode, 200);
  const list = await call(handler, "mcp", { headers: { authorization: "Bearer " + first.body.access_token },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} } });
  assert.equal(list.body.result.tools.length, names.length);
  roles = [];
}
assert.equal((await call(stocks, "mcp", { query: { scope: "sports" } })).statusCode, 404);
for (const [handler, cookie, act, expected] of [
  [sports, sportCookie, "reset-all", { PICKS_COUNT: 3 }],
  [sports, sportCookie, "undo", { PICKS_COUNT: 3, SPORTS_BOOK_GRID: false }],
  [stocks, stockCookie, "reset-all", { SPORTS_BOOK_GRID: false }],
]) {
  const out = await call(handler, "owner-settings", { cookie, body: { act, confirm: true } });
  assert.equal(out.statusCode, 200);
  assert.deepEqual(JSON.parse(mem.get(OWNER_SETTINGS_KEY)).values, expected);
}
// Different release dates must not lose an unfamiliar setting or replace
// the other product's undo history. A retired switch must not trap Undo.
const stamp = "2026-12-04T00:00:00Z";
const stockChange = { id: 1, at: stamp, by: "Stock editor", kind: "set",
  changes: [{ key: "PICKS_COUNT", from: null, to: 2 }] };
const oldSwitch = { id: 2, kind: "set", changes: [{ key: "MCP_SPLIT_SPORTS", to: false }] };
mem.set(OWNER_SETTINGS_KEY, Buffer.from(JSON.stringify({ version: 1, seq: 2,
  values: { PICKS_COUNT: 2, FUTURE_SETTING: true }, history: [oldSwitch, stockChange] })));
const edit = async (handler, body) => {
  const out = await call(handler, "owner-settings", { cookie: handler === stocks ? stockCookie : sportCookie, body });
  assert.equal(out.statusCode, 200);
  return out.body;
};
for (let i = 0; i < 55; i++) {
  await edit(sports, { act: "set", values: { SPORTS_BOOK_GRID: !!(i % 2) }, confirm: true });
}
const stored = JSON.parse(mem.get(OWNER_SETTINGS_KEY));
assert.deepEqual(stored.values, { PICKS_COUNT: 2, FUTURE_SETTING: true, SPORTS_BOOK_GRID: false });
assert.equal((await edit(sports)).history.length, 50);
mem.set(OWNER_SETTINGS_APPLIED_KEY, Buffer.from(JSON.stringify({ seq: stored.seq,
  settingsUpdatedAt: stored.updatedAt, applied: { PICKS_COUNT: 2, SPORTS_BOOK_GRID: false },
  pinned: ["SPORTS_ENABLED"], skipped: [{ key: "SPORTS_BOOK_GRID" }] })));
const stockView = await edit(stocks);
assert.equal(stockView.by, stockChange.by);
assert.equal(stockView.updatedAt, stamp);
assert.equal(stockView.applied.settingsUpdatedAt, stamp);
assert.deepEqual(stockView.history, [stockChange]);
assert(!JSON.stringify(stockView).includes("SPORTS_"));
await edit(stocks, { act: "undo", confirm: true });
assert.deepEqual(JSON.parse(mem.get(OWNER_SETTINGS_KEY)).values, { FUTURE_SETTING: true, SPORTS_BOOK_GRID: false });
for (const key of [OWNER_SETTINGS_KEY, OWNER_SETTINGS_APPLIED_KEY]) {
  const direct = await call(dataRoute, key, { cookie: stockCookie });
  const compat = await call(stocks, "me", { cookie: stockCookie, query: { data: key } });
  for (const out of [direct, compat]) {
    assert.equal(out.statusCode, 404);
    assert.match(out.headers["cache-control"], /no-store/);
  }
}

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const stockAssets = ["index.html", "app.js", "styles.css", "vercel.json"].map(read).join("\n");
const { html, app, locales } = renderSports();
const catalog = JSON.parse(read('i18n/site-keys.json'));
for (const [lang, bytes] of Object.entries(locales)) {
  const source = read('i18n/' + lang + '.json');
  const market = JSON.parse(siteLocale('stocks', source)).strings;
  const boards = JSON.parse(bytes).strings;
  assert.deepEqual({ ...market, ...boards }, JSON.parse(source).strings);
  assert.deepEqual(Object.keys(boards).filter(k => k in market).sort(), [...catalog.shared].sort());
  assert.deepEqual(Object.keys(boards).filter(k => !(k in market)).sort(), [...catalog.sportsOnly].sort());
  assert(boards['Pick Builder'] && boards['Last {0} games'] && !boards['Add ticker']);
  assert(market['Add ticker'] && !market['Pick Builder'] && !market['Sports']);
  assert(!Object.keys(market).some(key => /\b(?:sports|NBA|NFL|MLB|PrizePicks|Pick Builder)\b/i.test(key)));
}
// Run the actual Stocks URL writer so old entry links cannot follow a share.
const syncTab = read("app.js").match(/function syncTabToUrl\(name, replace\)\{[\s\S]*?\n    \}/)[0];
for (const tab of ["news", "home", "stock"]) {
  const target = new URL("https://stocks.example/?tab=sports-pick-builder&player=1&entry=private&s=ABC#test");
  let updated;
  const navigate = (_, __, url) => { updated = new URL(url, target); };
  const { runInNewContext } = await import("node:vm");
  runInNewContext("(" + syncTab + ")(tab, true)", {
    tab, window: { location: target }, URL, history: { replaceState: navigate, pushState: navigate },
  });
  assert.equal(updated.searchParams.has("entry"), false);
  assert.equal(updated.searchParams.has("player"), false);
  assert.equal(updated.searchParams.get("s"), tab === "home" ? null : "ABC");
  assert.equal(updated.hash, "#test");
}
for (const id of SPORTS_PAGE_IDS) {
  assert(html.includes('id="page-pane-' + id + '"'));
  assert(!stockAssets.includes(id));
}
assert(!/\/mcp\/sports|\/api\/auth\/me\?sports=/.test(stockAssets));
assert(!/STONKS_MANIFEST|\/api\/(quote|chain|data)\/|webull-mirror|mingstreet\.app/.test(html + app));
console.log("Separate site builds, Discord access, APIs, settings, OAuth and connector catalogs passed.");
