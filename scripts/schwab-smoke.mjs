// scripts/schwab-smoke.mjs — offline checks for lib/schwab.mjs and the places
// that read it (2026-12-13): credentials, the sign-in routes, the encrypted
// token record, the market-data-only client, the daily read, the live option
// quote fetcher with its fallback, the file's registrations, the MCP tool,
// and that nothing leaks a key, a code or a token. No network: every call
// goes to a fake fetch. Run: node scripts/schwab-smoke.mjs
import assert from "node:assert/strict";
import {
  parseSchwabCredentials, schwabAuthorizeUrl, schwabCallbackUrl, exchangeSchwabCode, sealSchwabToken, openSchwabToken,
  schwabStatus, loadSchwabToken, saveSchwabToken, createSchwabClient, clearSchwabTokenCache, toSchwabSymbol, fromSchwabSymbol,
  schwabOptionSymbol, normalizeSchwabQuote, schwabChainContracts, normalizeSchwabMovers, normalizeSchwabHours,
  refreshSchwabMarket, makeSchwabContractFetcher, liveSchwabFetcher, schwabEnabled, schwabOffPayload,
  SCHWAB_TOKEN_KEY, SCHWAB_FILE_KEY, SCHWAB_CALLBACK_DEFAULT, SCHWAB_MARKET_BASE, SCHWAB_OAUTH_BASE,
} from "../lib/schwab.mjs";
import { runSchwabRead } from "./refresh-schwab.mjs";
import { brokerTools } from "../lib/mcp/broker-tools.mjs";
import { schwabTools } from "../lib/mcp/schwab-tools.mjs";
import { SCHWAB_TRADER_BASE, maskAccount } from "../lib/schwab.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { SOURCES, assessSource } from "../lib/source-health.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let passed = 0;
const ok = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; }
};

// Made-up values in plausible shapes (never real ones).
const KEY = "AppKeyTestValue0123456789abcdefABCD";
const SECRET = "AppSecretTestValue9876543210";
const CODE = "C0.b2F1dGgyLmJkYy5zY2h3YWIuY29t.testcode@";
const REFRESH = "RefreshTokenTestValue-abcdefghijklmnopqrstuvwxyz0123";
const REFRESH2 = "RefreshTokenRotatedValue-zyxwvutsrqponmlk";
const ACCESS = "I0.AccessTokenTestValue.abcdefghijklmnop@";
const env = { SCHWAB_APP_KEY: KEY, SCHWAB_APP_SECRET: SECRET };
const creds = { appKey: KEY, appSecret: SECRET };
const SECRETS = [KEY, SECRET, CODE, REFRESH, REFRESH2, ACCESS];
const leaks = (text) => SECRETS.filter((s) => String(text).includes(s));
const NOW = Date.parse("2026-12-14T15:00:00Z");

const memStore = () => {
  const m = new Map();
  return { m, backend: "memory", rawGet: async (k) => (m.has(k) ? Buffer.from(m.get(k)) : null), rawPut: async (k, v) => { m.set(k, String(v)); }, rawDel: async (k) => { m.delete(k); } };
};

// A fake Schwab: the token endpoint and the market data endpoints.
function fakeSchwab({ tokenStatus = 200, rotate = false, failPath = null, quoteAgeMs = 60_000, bookBid = 4.1, bookAsk = 4.3 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = new URL(url);
    const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
    if (u.href.startsWith(`${SCHWAB_OAUTH_BASE}/token`)) {
      assert.equal(init.method, "POST");
      assert.equal(init.headers.authorization, `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString("base64")}`);
      const form = new URLSearchParams(init.body);
      if (tokenStatus !== 200) return json(tokenStatus, { error: "invalid_grant", error_description: `bad token ${form.get("refresh_token") || form.get("code")}` });
      if (form.get("grant_type") === "authorization_code") {
        assert.equal(form.get("code"), CODE); assert.equal(form.get("redirect_uri"), SCHWAB_CALLBACK_DEFAULT);
        return json(200, { access_token: ACCESS, refresh_token: REFRESH, expires_in: 1800, token_type: "Bearer" });
      }
      assert.equal(form.get("grant_type"), "refresh_token");
      return json(200, { access_token: ACCESS, refresh_token: rotate ? REFRESH2 : form.get("refresh_token"), expires_in: 1800 });
    }
    assert.ok(u.href.startsWith(SCHWAB_MARKET_BASE), `only market data is called (${u.pathname})`);
    assert.equal(init.method, "GET");
    assert.equal(init.headers.authorization, `Bearer ${ACCESS}`);
    const path = u.pathname.replace("/marketdata/v1", "");
    if (failPath && path.startsWith(failPath)) return json(500, { errors: [{ detail: `boom ${ACCESS}` }] });
    if (path === "/quotes") {
      const out = {};
      for (const s of u.searchParams.get("symbols").split(",")) {
        if (s === "NOPE") continue;
        out[s] = { assetMainType: "EQUITY", symbol: s, realtime: true, quote: { bidPrice: 100, askPrice: 100.1, lastPrice: 100.05, mark: 100.05, closePrice: 99, netChange: 1.05, netPercentChange: 1.06, totalVolume: 123456, "52WeekHigh": 120, "52WeekLow": 80, quoteTime: NOW - 1000, tradeTime: NOW - 2000, securityStatus: "Normal" } };
      }
      return json(200, { ...out, errors: { invalidSymbols: ["NOPE"] } });
    }
    if (path.startsWith("/movers/")) return json(200, { screeners: [{ symbol: "XYZ", description: "XYZ Corp", lastPrice: 10, netChange: 1, netPercentChange: 0.1, volume: 5 }] });
    if (path === "/markets") return json(200, { equity: { EQ: { date: "2026-12-14", isOpen: true, sessionHours: { regularMarket: [{ start: "2026-12-14T09:30:00-05:00", end: "2026-12-14T16:00:00-05:00" }] } } }, option: { EQO: { date: "2026-12-14", isOpen: true, sessionHours: { regularMarket: [{ start: "2026-12-14T09:30:00-05:00", end: "2026-12-14T16:00:00-05:00" }] } } } });
    if (path === "/chains") {
      const strike = Number(u.searchParams.get("strike"));
      const put = u.searchParams.get("contractType") === "PUT";
      const exp = u.searchParams.get("fromDate");
      const sym = schwabOptionSymbol(u.searchParams.get("symbol"), exp, put ? "put" : "call", strike);
      const contract = { putCall: put ? "PUT" : "CALL", symbol: sym, strikePrice: strike, bid: bookBid, ask: bookAsk, last: 4.2, mark: 4.2, totalVolume: 900, openInterest: 5000, volatility: 27.5, delta: 0.51, gamma: 0.02, theta: -0.08, vega: 0.3, theoreticalOptionValue: 4.19, quoteTimeInLong: NOW - quoteAgeMs };
      const map = { [`${exp}:4`]: { [strike.toFixed(1)]: [contract] } };
      return json(200, { symbol: u.searchParams.get("symbol"), status: "SUCCESS", underlying: { bid: 309.9, ask: 310.1, last: 310 }, underlyingPrice: 310, callExpDateMap: put ? {} : map, putExpDateMap: put ? map : {} });
    }
    return json(404, { errors: [{ detail: "not found" }] });
  };
  return { fetchImpl, calls };
}
const noSleep = async () => {};

await ok("credentials", () => {
  assert.deepEqual(parseSchwabCredentials(env), creds);
  assert.deepEqual(parseSchwabCredentials({ SCHWAB_API_KEY: `SCHWAB_APP_KEY=${KEY}\nSCHWAB_APP_SECRET=${SECRET}\n` }), creds);
  assert.deepEqual(parseSchwabCredentials({ SCHWAB_API_KEY: JSON.stringify({ app_key: KEY, app_secret: SECRET }) }), creds);
  assert.equal(parseSchwabCredentials({ SCHWAB_APP_KEY: KEY }), null);
  assert.equal(parseSchwabCredentials({}), null);
  assert.equal(schwabCallbackUrl({}), "https://mingstreet.app/api/auth/schwab-callback");
  assert.equal(schwabCallbackUrl({ SCHWAB_CALLBACK_URL: "https://x.test/api/auth/schwab-callback" }), "https://x.test/api/auth/schwab-callback");
  assert.equal(schwabEnabled({}), true); assert.equal(schwabEnabled({ SCHWAB: "0" }), false);
});

await ok("authorize link carries the key, the callback and the state, never the secret", () => {
  const u = new URL(schwabAuthorizeUrl({ creds, state: "abc", env: {} }));
  assert.equal(u.origin + u.pathname, `${SCHWAB_OAUTH_BASE}/authorize`);
  assert.equal(u.searchParams.get("client_id"), KEY);
  assert.equal(u.searchParams.get("redirect_uri"), SCHWAB_CALLBACK_DEFAULT);
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("state"), "abc");
  assert.ok(!u.href.includes(SECRET));
});

await ok("code exchange, and its errors are scrubbed", async () => {
  const fs = fakeSchwab();
  const got = await exchangeSchwabCode({ creds, code: CODE, env: {}, fetchImpl: fs.fetchImpl });
  assert.equal(got.refreshToken, REFRESH);
  const bad = fakeSchwab({ tokenStatus: 400 });
  const err = await exchangeSchwabCode({ creds, code: CODE, env: {}, fetchImpl: bad.fetchImpl }).catch((e) => e);
  assert.equal(err.code, "SIGN_IN_EXPIRED");
  assert.deepEqual(leaks(err.message), []);
  await assert.rejects(exchangeSchwabCode({ creds, code: "", env: {} }), { code: "BAD_CODE" });
});

await ok("token record: sealed, opens only with this app's secret, plain metadata", () => {
  const rec = sealSchwabToken({ creds, refreshToken: REFRESH, issuedAtMs: NOW });
  assert.deepEqual(leaks(JSON.stringify(rec)), []);
  assert.equal(openSchwabToken(rec, creds), REFRESH);
  assert.equal(openSchwabToken(rec, { appKey: KEY, appSecret: "another-secret-value" }), null);
  assert.equal(openSchwabToken({ ...rec, data: Buffer.from("x").toString("base64") }, creds), null);
  assert.equal(rec.refreshExpiresAt, new Date(NOW + 7 * 86_400_000).toISOString());
  assert.equal(schwabStatus(rec, NOW + 86_400_000, creds).state, "connected");
  assert.equal(schwabStatus(rec, NOW + 6 * 86_400_000, creds).state, "expiring");
  assert.equal(schwabStatus(rec, NOW + 8 * 86_400_000, creds).state, "expired");
  assert.equal(schwabStatus(rec, NOW, { appKey: "OtherAppKey000000000", appSecret: SECRET }).state, "other-app");
  assert.equal(schwabStatus(null, NOW).state, "none");
});

await ok("store round trip", async () => {
  const s = memStore();
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  assert.ok(s.m.has(SCHWAB_TOKEN_KEY));
  assert.ok(SCHWAB_TOKEN_KEY.startsWith("_stonks/"), "never published or synced");
  const t = await loadSchwabToken({ store: s, creds, nowMs: NOW + 1000 });
  assert.equal(t.refreshToken, REFRESH); assert.equal(t.status.state, "connected");
  const late = await loadSchwabToken({ store: s, creds, nowMs: NOW + 8 * 86_400_000 });
  assert.equal(late.refreshToken, null); assert.equal(late.status.state, "expired");
});

await ok("client: market data only, paced, retries, budget, dead after a failed token", async () => {
  clearSchwabTokenCache();
  const fs = fakeSchwab();
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fs.fetchImpl, env: {}, sleep: noSleep, now: () => NOW });
  await assert.rejects(c.get("/accounts"), { code: "PATH_REFUSED" });
  await assert.rejects(c.get("/orders?x=1"), { code: "PATH_REFUSED" });
  await assert.rejects(c.get("/../trader/v1/accounts"), { code: "PATH_REFUSED" });
  const q = await c.quotes(["AAPL", "BRK-B", "NOPE"]);
  assert.equal(q.rows.AAPL.last, 100.05); assert.ok(q.rows["BRK-B"], "class share read back under our symbol");
  assert.ok(fs.calls.some((x) => x.url.includes("BRK%2FB")));
  const hrs = await c.marketHours(); assert.equal(hrs["equity.EQ"].open, true);
  const mv = await c.movers("$SPX"); assert.equal(mv[0].symbol, "XYZ"); assert.equal(mv[0].changePct, 10);
  await assert.rejects(c.movers("$RUT"), { code: "INDEX" });
  assert.equal(fs.calls.filter((x) => x.url.includes("/oauth/token")).length, 1, "one token call, cached");
  // A server error is retried once and its text scrubbed.
  clearSchwabTokenCache();
  const f2 = fakeSchwab({ failPath: "/quotes" });
  const c2 = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f2.fetchImpl, env: {}, sleep: noSleep });
  const r2 = await c2.quotes(["AAPL"]);
  assert.equal(Object.keys(r2.rows).length, 0); assert.equal(f2.calls.filter((x) => x.url.includes("/quotes")).length, 2);
  assert.deepEqual(leaks(JSON.stringify(r2.errors) + JSON.stringify(c2.stats)), []);
  // Budget.
  clearSchwabTokenCache();
  const c3 = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab().fetchImpl, env: {}, sleep: noSleep, maxCalls: 1 });
  await assert.rejects(c3.get("/quotes?symbols=AAPL"), { code: "BUDGET" });
  // A refused refresh stops the client.
  clearSchwabTokenCache();
  const c4 = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab({ tokenStatus: 400 }).fetchImpl, env: {}, sleep: noSleep });
  const r4 = await c4.quotes(["AAPL"]);
  assert.equal(c4.ready, false); assert.deepEqual(leaks(JSON.stringify(r4) + JSON.stringify(c4.stats)), []);
  // Pacing between requests.
  clearSchwabTokenCache();
  let t = NOW; const waits = [];
  const c5 = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab().fetchImpl, env: {}, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; }, paceMs: 550 });
  await c5.get("/quotes?symbols=AAPL"); await c5.get("/quotes?symbols=MSFT");
  assert.deepEqual(waits, [550]);
});

await ok("a rotated refresh token is handed back to be stored", async () => {
  clearSchwabTokenCache();
  let got = null;
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab({ rotate: true }).fetchImpl, env: {}, sleep: noSleep, onRotate: (t) => { got = t; } });
  await c.quotes(["AAPL"]);
  assert.equal(got, REFRESH2);
});

await ok("symbols and normalizers", () => {
  assert.equal(toSchwabSymbol("brk-b"), "BRK/B"); assert.equal(toSchwabSymbol("$SPX"), "$SPX"); assert.equal(toSchwabSymbol("../x"), null);
  assert.equal(fromSchwabSymbol("BRK/B"), "BRK-B");
  assert.equal(schwabOptionSymbol("AAPL", "2026-12-18", "call", 310), "AAPL  261218C00310000");
  assert.equal(schwabOptionSymbol("SPY", "2027-01-15", "put", 612.5), "SPY   270115P00612500");
  const q = normalizeSchwabQuote({ symbol: "AAPL", quote: { bidPrice: 1, askPrice: 2, quoteTime: NOW } });
  assert.equal(q.bid, 1); assert.equal(q.quoteAt, new Date(NOW).toISOString());
  const cs = schwabChainContracts({ callExpDateMap: { "2026-12-18:4": { "310.0": [{ symbol: "AAPL  261218C00310000", putCall: "CALL", strikePrice: 310, volatility: 30, delta: -999 }] } } });
  assert.equal(cs[0].expiry, "2026-12-18"); assert.equal(cs[0].iv, 0.3); assert.equal(cs[0].delta, null);
  assert.deepEqual(normalizeSchwabMovers({ screeners: [{ symbol: "A", netPercentChange: -0.05 }] })[0].changePct, -5);
  assert.deepEqual(Object.keys(normalizeSchwabHours({ equity: { EQ: { isOpen: false } } })), ["equity.EQ"]);
});

const SYMS = ["SPY", "AAPL", "NVDA"];

await ok("daily read: quotes, movers, hours; carried when not signed in", async () => {
  clearSchwabTokenCache();
  const fs = fakeSchwab();
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fs.fetchImpl, env: {}, sleep: noSleep, now: () => NOW });
  const out = await refreshSchwabMarket({ symbols: SYMS, client: c, status: { state: "connected", connected: true, expiresAt: "2026-12-20T00:00:00.000Z", daysLeft: 5.4 }, nowMs: NOW });
  assert.equal(out.stats.fresh, 3); assert.equal(out.payload.coverage.status, "ok");
  assert.equal(out.payload.movers.$SPX.up.length, 1); assert.ok(out.payload.hours["equity.EQ"]);
  assert.ok(out.stats.calls <= 12, `about ten calls (${out.stats.calls})`);
  assert.deepEqual(leaks(JSON.stringify(out.payload)), []);
  const later = await refreshSchwabMarket({ symbols: SYMS, prior: out.payload, client: null, status: { state: "expired", connected: false }, nowMs: NOW + 86_400_000 });
  assert.equal(later.payload.quotes.AAPL.stale, true); assert.equal(later.payload.coverage.status, "none");
  const old = await refreshSchwabMarket({ symbols: SYMS, prior: out.payload, client: null, nowMs: NOW + 5 * 86_400_000 });
  assert.equal(Object.keys(old.payload.quotes).length, 0, "carried quotes drop after three days");
});

await ok("daily read script: off, no app key, not signed in, signed in", async () => {
  const quiet = () => {};
  assert.equal((await runSchwabRead({ env: { ...env, SCHWAB: "0" }, prior: null, log: quiet })).off, true);
  assert.equal((await runSchwabRead({ env: {}, prior: null, log: quiet })).reason, "no app key");
  const s = memStore();
  const lines = [];
  const none = await runSchwabRead({ env, store: s, prior: null, nowMs: NOW, symbols: SYMS, log: (l) => lines.push(l) });
  assert.equal(none.coverage.fresh, 0); assert.equal(none.signIn.state, "none");
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW - 6 * 86_400_000 });
  clearSchwabTokenCache();
  const fs = fakeSchwab();
  const got = await runSchwabRead({ env, store: s, prior: null, nowMs: NOW, symbols: SYMS, fetchImpl: fs.fetchImpl, paceMs: 0, log: (l) => lines.push(l) });
  assert.equal(got.coverage.fresh, 3); assert.equal(got.signIn.state, "expiring");
  assert.ok(lines.some((l) => /runs out in/.test(l)), "the log warns before the sign-in runs out");
  assert.deepEqual(leaks(lines.join("\n") + JSON.stringify(got)), []);
  assert.ok(!fs.calls.some((x) => /\/trader\//.test(x.url)), "no Trader API call");
});

await ok("live option quote: Schwab first, falls back", async () => {
  clearSchwabTokenCache();
  const EXP = Date.parse("2026-12-18T00:00:00Z") / 1000;
  const yahoo = async () => ({ s: 310, b: 4, a: 4.4, source: "yahoo" });
  const events = [];
  const mk = (opts = {}) => makeSchwabContractFetcher({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab(opts).fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW }), next: yahoo, onEvent: (k) => events.push(k), now: () => NOW, sessionOf: () => ({ id: "core" }) });
  const row = await mk()("AAPL", EXP, "call", 310);
  assert.equal(row.source, "schwab"); assert.equal(row.b, 4.1); assert.equal(row.a, 4.3); assert.equal(row.iv, 0.275); assert.equal(row.spot, 310); assert.equal(row.marketState, "REGULAR"); assert.equal(row.delta, 0.51);
  for (const k of ["s", "b", "a", "l", "iv", "oi", "v", "spot", "marketState", "source", "quoteAsOf", "delta", "gamma", "theta", "vega", "theo"]) assert.ok(k in row, `row has ${k}`);
  clearSchwabTokenCache();
  assert.equal((await mk({ quoteAgeMs: 3_600_000 })("AAPL", EXP, "call", 310)).source, "yahoo");
  clearSchwabTokenCache();
  assert.equal((await mk({ bookBid: 5, bookAsk: 4 })("AAPL", EXP, "put", 300)).source, "yahoo");
  assert.equal((await makeSchwabContractFetcher({ client: null, next: yahoo, onEvent: (k) => events.push(k) })("AAPL", EXP, "call", 310)).source, "yahoo");
  assert.ok(events.includes("schwab") && events.includes("fallback-stale") && events.includes("fallback-book") && events.includes("fallback-no-login"));
});

await ok("live fetcher: switch, keys and sign-in decide", async () => {
  const next = async () => null;
  const s = memStore();
  assert.equal((await liveSchwabFetcher({ env: { ...env, MCP_SCHWAB_QUOTES: "0" }, next, switchKey: "MCP_SCHWAB_QUOTES", store: s })).fetchContract, next);
  assert.equal((await liveSchwabFetcher({ env: {}, next, store: s })).why, "no app key");
  assert.equal((await liveSchwabFetcher({ env, next, store: s, now: () => NOW })).why, "none");
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  const on = await liveSchwabFetcher({ env, next, store: s, now: () => NOW, fetchImpl: fakeSchwab().fetchImpl });
  assert.equal(on.schwab, true); assert.notEqual(on.fetchContract, next);
});

await ok("registrations: Owner-only, bake-owned, health row, switches", () => {
  assert.equal(SCHWAB_FILE_KEY, "schwab.json");
  assert.ok(isPremiumKey(SCHWAB_FILE_KEY), "Owner-only file");
  assert.ok(OPTIONAL_BAKE_KEYS.includes(SCHWAB_FILE_KEY), "kept with the bake");
  const def = SOURCES.find((d) => d.id === "schwab");
  assert.ok(def && def.key === SCHWAB_FILE_KEY);
  assert.equal(assessSource(def, schwabOffPayload(NOW, "no app key"), NOW).state, "ok", "not set up is not a fault");
  assert.equal(assessSource(def, { ranAt: new Date(NOW).toISOString(), coverage: { fresh: 0, carried: 0, of: 85, status: "none" }, quotes: {} }, NOW).state, "partial", "signed out reads partial");
  for (const k of ["SCHWAB", "MCP_SCHWAB_QUOTES"]) assert.ok(OWNER_SETTINGS.some((d) => d.key === k), `${k} switch`);
});

await ok("MCP get_schwab_market: Owner only, reads the saved file", async () => {
  class ToolError extends Error { constructor(code, m) { super(m); this.code = code; } }
  const fail = (code, m) => { throw new ToolError(code, m); };
  const payload = (await refreshSchwabMarket({ symbols: SYMS, client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab().fetchImpl, env: {}, sleep: noSleep, paceMs: 0 }), status: { state: "expiring", connected: true, expiresAt: "2026-12-15T00:00:00.000Z" }, nowMs: NOW })).payload;
  const tool = brokerTools({ fail, envelope: (_c, o) => o, readKey: async () => ({ payload }), normSymbol: (s) => String(s).toUpperCase(), ToolError }).find((t) => t.name === "get_schwab_market");
  await assert.rejects(tool.run({ principal: { owner: false } }, {}), { code: "FORBIDDEN" });
  const out = await tool.run({ principal: { owner: true }, now: () => NOW }, { symbols: ["aapl", "ZZZ"] });
  assert.equal(out.results.quotes.length, 1); assert.equal(out.results.quotes[0].symbol, "AAPL");
  assert.ok(out.warnings.some((w) => w.startsWith("NOT_IN_FILE"))); assert.ok(out.warnings.some((w) => w.startsWith("SCHWAB_SIGN_IN_EXPIRING")));
  assert.ok(out.results.movers.$DJI);
});

// --- sign-in routes ----------------------------------------------------------
await ok("sign-in routes: Owner only, state checked, token stored encrypted", async () => {
  const { store } = await import("../lib/datastore.mjs");
  const mem = memStore();
  store.rawGet = mem.rawGet; store.rawPut = mem.rawPut; store.rawDel = mem.rawDel; store.backend = "memory";
  Object.assign(process.env, { PRIVATE_DATA_ENABLED: "1", SESSION_SECRET: "offline-schwab-secret", SCHWAB_APP_KEY: KEY, SCHWAB_APP_SECRET: SECRET });
  delete process.env.SCHWAB_CALLBACK_URL;
  const { SESSION_COOKIE, signSession } = await import("../lib/session.mjs");
  const { default: auth } = await import("../api/auth/[action].js");
  const owner = await signSession({ sub: "owner", tr: true, tp: true });
  const res = () => ({ headers: {}, statusCode: 200, body: null, setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return v; }, end(v) { this.body = v; return v; } });
  const call = async (action, { query = {}, cookie = "", host = "mingstreet.app", method = "GET", body = null, origin = null } = {}) => {
    const out = res();
    await auth({ query: { action, ...query }, method, body, headers: { host, "x-forwarded-proto": "https", ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) } }, out);
    return out;
  };
  const ownerCookie = `${SESSION_COOKIE}=${owner}`;
  let out = await call("schwab-login");
  assert.equal(out.statusCode, 401); assert.match(out.body, /Sign in to Mingstreet/);
  out = await call("schwab-login", { cookie: ownerCookie, host: "preview.vercel.app" });
  assert.equal(out.statusCode, 302); assert.equal(out.headers.location, "https://mingstreet.app/api/auth/schwab-login");
  out = await call("schwab-login", { cookie: ownerCookie });
  assert.equal(out.statusCode, 302);
  const loc = new URL(out.headers.location);
  assert.equal(loc.origin + loc.pathname, `${SCHWAB_OAUTH_BASE}/authorize`);
  const state = loc.searchParams.get("state");
  assert.match(String(out.headers["set-cookie"]), new RegExp(`ms_schwab_state=${state}.*HttpOnly.*Secure`));
  assert.ok(!out.headers.location.includes(SECRET));
  // Callback: wrong state, no state cookie, then the real one.
  out = await call("schwab-callback", { cookie: ownerCookie, query: { code: CODE, state } });
  assert.equal(out.statusCode, 400); assert.equal(mem.m.size, 0);
  out = await call("schwab-callback", { cookie: `${ownerCookie}; ms_schwab_state=${state}`, query: { code: CODE, state: "f".repeat(32) } });
  assert.equal(out.statusCode, 400); assert.equal(mem.m.size, 0);
  out = await call("schwab-callback", { cookie: `ms_schwab_state=${state}`, query: { code: CODE, state } });
  assert.equal(out.statusCode, 401, "no Owner session, nothing stored"); assert.equal(mem.m.size, 0);
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeSchwab().fetchImpl;
  try {
    out = await call("schwab-callback", { cookie: `${ownerCookie}; ms_schwab_state=${state}`, query: { code: CODE, state } });
  } finally { globalThis.fetch = realFetch; }
  assert.equal(out.statusCode, 200); assert.match(out.body, /Schwab connected/);
  assert.deepEqual(leaks(out.body + JSON.stringify(out.headers)), []);
  const stored = mem.m.get(SCHWAB_TOKEN_KEY);
  assert.ok(stored); assert.deepEqual(leaks(stored), []);
  // Status: no secret in the answer; forget needs a same-origin POST.
  out = await call("schwab-status", { cookie: ownerCookie });
  assert.equal(out.statusCode, 200); assert.equal(out.body.signIn.state, "connected"); assert.equal(out.body.appKeySet, true);
  assert.deepEqual(leaks(JSON.stringify(out.body)), []);
  out = await call("schwab-status", { cookie: ownerCookie, method: "POST", body: { op: "forget" }, origin: "https://evil.test" });
  assert.equal(out.statusCode, 403); assert.ok(mem.m.has(SCHWAB_TOKEN_KEY));
  out = await call("schwab-status", { cookie: ownerCookie, method: "POST", body: { op: "forget" }, origin: "https://mingstreet.app" });
  assert.equal(out.statusCode, 200); assert.ok(!mem.m.has(SCHWAB_TOKEN_KEY));
  out = await call("schwab-status");
  assert.equal(out.statusCode, 401);
});

// A fake Schwab trader API (read only) on top of the market fake.
const ACCT = "12345678", ACCT2 = "87654321", HASH = "A".repeat(64), HASH2 = "B".repeat(64);
function fakeTrader() {
  const base = fakeSchwab();
  const calls = base.calls;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (!u.href.startsWith(SCHWAB_TRADER_BASE)) return base.fetchImpl(url, init);
    calls.push({ url: String(url), init });
    assert.equal(init.method, "GET", "the trader API is only ever read");
    const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
    const path = u.pathname.replace("/trader/v1", "");
    if (path === "/accounts/accountNumbers") return json(200, [{ accountNumber: ACCT, hashValue: HASH }, { accountNumber: ACCT2, hashValue: HASH2 }]);
    if (path === "/accounts") return json(200, [{ securitiesAccount: { accountNumber: ACCT, type: "MARGIN", currentBalances: { liquidationValue: 25000, cashBalance: 1000, buyingPower: 50000 }, positions: [{ instrument: { symbol: "AAPL  261218C00250000", assetType: "OPTION", description: `AAPL call acct ${ACCT}` }, longQuantity: 2, shortQuantity: 0, averagePrice: 4.1, marketValue: 900, currentDayProfitLoss: 20, longOpenProfitLoss: 80 }] } }]);
    if (path === `/accounts/${HASH}/orders` || path === "/orders") return json(200, [{ orderId: 99, accountNumber: Number(ACCT), status: "FILLED", enteredTime: "2026-12-12T15:00:00+0000", orderType: "LIMIT", price: 4.1, quantity: 2, filledQuantity: 2, orderLegCollection: [{ instruction: "BUY_TO_OPEN", quantity: 2, instrument: { symbol: "AAPL  261218C00250000", assetType: "OPTION" } }] }]);
    if (path === `/accounts/${HASH}/transactions`) return json(200, [{ activityId: 7, accountNumber: ACCT, type: "TRADE", time: "2026-12-12T15:00:01+0000", netAmount: -820, description: `Bought from ${ACCT}`, transferItems: [{ instrument: { symbol: "AAPL  261218C00250000", assetType: "OPTION" }, amount: 2, price: 4.1 }] }]);
    return json(404, { errors: [{ detail: "not found" }] });
  };
  return { fetchImpl, calls };
}

await ok("account data: read only, only with accounts on, numbers masked", async () => {
  clearSchwabTokenCache();
  const f = fakeTrader();
  const market = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW });
  assert.equal(market.accountsList, undefined, "no account methods without accounts: true");
  await assert.rejects(market.get("/accounts"), (e) => e.code === "PATH_REFUSED");
  await assert.rejects(market.get("/orders"), (e) => e.code === "PATH_REFUSED");
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, accounts: true, maxCalls: 20 });
  for (const bad of ["/userPreference", `/accounts/${HASH}/previewOrder`, `/accounts/${HASH}/orders/99`, "/accounts/123/orders", "/../marketdata"]) await assert.rejects(c.get(bad), (e) => e.code === "PATH_REFUSED", bad);
  assert.equal(maskAccount(ACCT), "...5678");
  const accts = await c.accountsList();
  assert.equal(accts[0].account, "...5678"); assert.equal(accts[0].balances.liquidationValue, 25000);
  assert.equal(accts[0].positions[0].strike, 250); assert.equal(accts[0].positions[0].expiry, "2026-12-18");
  assert.deepEqual(await c.accountLast4s(), ["5678", "4321"]);
  const orders = await c.orders({ account: "5678", fromMs: NOW - 7 * 86_400_000, toMs: NOW });
  assert.equal(orders[0].status, "FILLED"); assert.equal(orders[0].account, "...5678");
  const txns = await c.transactions({ account: "5678", fromMs: NOW - 30 * 86_400_000, toMs: NOW });
  assert.equal(txns[0].netAmount, -820);
  await assert.rejects(c.transactions({ account: "0000", fromMs: NOW - 1, toMs: NOW }), (e) => e.code === "ACCOUNT");
  const text = JSON.stringify({ accts, orders, txns });
  assert.ok(!text.includes(ACCT) && !text.includes(HASH), "no full account number or hash in the output");
  assert.ok(f.calls.every((x) => (x.init.method || "GET") === "GET" || x.url.includes("/oauth/token")), "only GETs besides the token call");
});

await ok("live Schwab MCP tools: Owner only, switches, read-only text", async () => {
  clearSchwabTokenCache();
  const ToolError = class extends Error { constructor(code, msg) { super(msg); this.code = code; } };
  const fail = (code, msg) => { throw new ToolError(code, msg); };
  const envelope = (ctx, o) => o;
  const f = fakeTrader();
  const clientFor = async ({ accounts, maxCalls }) => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, accounts, maxCalls }), status: { state: "expiring", expiresAt: "2026-12-15T00:00:00Z" } });
  const tools = Object.fromEntries(schwabTools({ fail, envelope, ToolError, clientFor }).map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(tools).sort(), ["schwab_account", "schwab_fundamentals", "schwab_market", "schwab_option_chain", "schwab_orders", "schwab_price_history", "schwab_quotes", "schwab_transactions"]);
  for (const t of Object.values(tools)) {
    assert.equal(t.audience, "owner", t.name);
    assert.ok(!/\b(place|submit|cancel|replace)_?order/i.test(t.name), t.name);
  }
  const owner = { principal: { owner: true }, now: () => NOW };
  await assert.rejects(tools.schwab_quotes.run({ principal: { owner: false } }, { symbols: ["AAPL"] }), (e) => e.code === "FORBIDDEN");
  await assert.rejects(tools.schwab_account.run({ principal: {} }, {}), (e) => e.code === "FORBIDDEN");
  const q = await tools.schwab_quotes.run(owner, { symbols: ["aapl", "NOPE"] });
  assert.equal(q.results.quotes[0].symbol, "AAPL");
  assert.ok(q.warnings.some((w) => /NOPE/.test(w)) && q.warnings.some((w) => /SCHWAB_SIGN_IN_EXPIRING/.test(w)));
  assert.ok(q.limitations.some((l) => /Nothing can be placed/.test(l)));
  const m = await tools.schwab_market.run(owner, { index: "$COMPX", sort: "losers" });
  assert.equal(m.results.movers.length > 0 || Object.keys(m.results.movers).length > 0, true);
  const a = await tools.schwab_account.run(owner, {});
  assert.equal(a.results.accounts[0].account, "...5678");
  const o = await tools.schwab_orders.run(owner, { days: 7 });
  assert.equal(o.results.orders[0].id, "99");
  const tx = await tools.schwab_transactions.run(owner, {});
  assert.equal(tx.results.transactions[0].type, "TRADE");
  assert.ok(!JSON.stringify([q, a, o, tx]).includes(ACCT), "no full account number");
  assert.deepEqual(leaks(JSON.stringify([q, m, a, o, tx])), []);
  // The Owner Settings switches.
  process.env.MCP_SCHWAB_ACCOUNT = "0";
  try { await assert.rejects(tools.schwab_account.run(owner, {}), (e) => e.code === "FEATURE_OFF"); } finally { delete process.env.MCP_SCHWAB_ACCOUNT; }
  process.env.MCP_SCHWAB_LIVE = "0";
  try { await assert.rejects(tools.schwab_quotes.run(owner, { symbols: ["AAPL"] }), (e) => e.code === "FEATURE_OFF"); } finally { delete process.env.MCP_SCHWAB_LIVE; }
  // Signed out: a clear message, no call.
  const signedOut = Object.fromEntries(schwabTools({ fail, envelope, ToolError, clientFor: async () => ({ client: null, why: "none" }) }).map((t) => [t.name, t]));
  await assert.rejects(signedOut.schwab_quotes.run(owner, { symbols: ["AAPL"] }), (e) => e.code === "DATA_UNAVAILABLE" && /schwab-login/.test(e.message));
  // A refused sign-in maps to one line with no detail.
  const expired = Object.fromEntries(schwabTools({ fail, envelope, ToolError, clientFor: async () => ({ client: { accountsList: async () => { const e = new Error(`refused ${REFRESH}`); e.code = "SIGN_IN_EXPIRED"; throw e; } }, status: { state: "connected" } }) }).map((t) => [t.name, t]));
  await assert.rejects(expired.schwab_account.run(owner, {}), (e) => e.code === "DATA_UNAVAILABLE" && !e.message.includes(REFRESH));
  // Registered in the MCP, with the switches.
  const { TOOLS } = await import("../lib/mcp/tools.mjs");
  assert.ok(TOOLS.some((t) => t.name === "schwab_account"));
  for (const k of ["MCP_SCHWAB_LIVE", "MCP_SCHWAB_ACCOUNT"]) assert.ok(OWNER_SETTINGS.some((d) => d.key === k && d.default === true), k);
});

console.log(`schwab smoke: ${passed} groups passed${process.exitCode ? " (with failures)" : ""}`);
