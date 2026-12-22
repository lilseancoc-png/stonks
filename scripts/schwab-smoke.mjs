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
  forgetSchwabToken, parseSchwabRecord, liveSchwabClient, canonicalSymbol, moverChangePct, schwabFileIsThisRun, SCHWAB_MOVER_INDEXES, schwabSignerId,
  schwabAccountReader, schwabMayReplace, loadSchwabToken as loadTok,
} from "../lib/schwab.mjs";
import { runSchwabRead, schwabRunId } from "./refresh-schwab.mjs";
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
      return json(200, { symbol: u.searchParams.get("symbol"), status: "SUCCESS", underlying: { bid: 309.9, ask: 310.1, last: 310, quoteTime: NOW - 1000 }, underlyingPrice: 310, callExpDateMap: put ? {} : map, putExpDateMap: put ? map : {} });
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
  assert.equal(err.code, "BAD_CODE", "a refused code is a bad code, not an expired sign-in");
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
  const mv = await c.movers("$SPX"); assert.equal(mv[0].symbol, "XYZ"); assert.equal(mv[0].changePct, 11.11, "from the price change: 1 on a prior close of 9");
  await assert.rejects(c.movers("$RUT"), { code: "INDEX" });
  assert.equal(fs.calls.filter((x) => x.url.includes("/oauth/token")).length, 1, "one token call, cached");
  // A server error is retried once and its text scrubbed.
  clearSchwabTokenCache();
  const f2 = fakeSchwab({ failPath: "/quotes" });
  const c2 = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f2.fetchImpl, env: {}, sleep: noSleep });
  const r2 = await c2.quotes(["AAPL"]);
  assert.equal(Object.keys(r2.rows).length, 0); assert.equal(f2.calls.filter((x) => x.url.includes("/quotes")).length, 2);
  assert.equal(f2.calls.filter((x) => x.url.includes("/oauth/token")).length, 1, "a server error retries without a new token");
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
  const clientFor = async ({ accounts, maxCalls }) => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, accounts, maxCalls }), status: { state: "expiring", expiresAt: "2026-12-15T00:00:00Z" }, signer: schwabSignerId("me") });
  const tools = Object.fromEntries(schwabTools({ fail, envelope, ToolError, clientFor }).map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(tools).sort(), ["schwab_account", "schwab_fundamentals", "schwab_market", "schwab_option_chain", "schwab_orders", "schwab_price_history", "schwab_quotes", "schwab_transactions"]);
  for (const t of Object.values(tools)) {
    assert.equal(t.audience, "owner", t.name);
    assert.ok(!/\b(place|submit|cancel|replace)_?order/i.test(t.name), t.name);
  }
  const owner = { principal: { owner: true, sub: "me" }, now: () => NOW };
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
  const expired = Object.fromEntries(schwabTools({ fail, envelope, ToolError, clientFor: async () => ({ client: { accountsList: async () => { const e = new Error(`refused ${REFRESH}`); e.code = "SIGN_IN_EXPIRED"; throw e; } }, status: { state: "connected" }, signer: schwabSignerId("me") }) }).map((t) => [t.name, t]));
  await assert.rejects(expired.schwab_account.run(owner, {}), (e) => e.code === "DATA_UNAVAILABLE" && !e.message.includes(REFRESH));
  // Registered in the MCP, with the switches.
  const { TOOLS } = await import("../lib/mcp/tools.mjs");
  assert.ok(TOOLS.some((t) => t.name === "schwab_account"));
  for (const k of ["MCP_SCHWAB_LIVE", "MCP_SCHWAB_ACCOUNT"]) assert.ok(OWNER_SETTINGS.some((d) => d.key === k && d.default === true), k);
});

// --- audit fixes (2026-12-13) --------------------------------------------------
const TE = class extends Error { constructor(code, msg) { super(msg); this.code = code; } };
const tfail = (code, msg) => { throw new TE(code, msg); };
const tenv = (_c, o) => o;
// A fake whose /chains answer is given by the test; the rest is fakeSchwab.
const chainFake = (bodyFor) => {
  const base = fakeSchwab();
  return { calls: base.calls, fetchImpl: async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/chains")) { base.calls.push({ url: String(url), init }); return { status: 200, text: async () => JSON.stringify(bodyFor(u)) }; }
    return base.fetchImpl(url, init);
  } };
};
const chainBody = (u, { quoteAt = NOW - 60_000, nonStandard = false, multiplier = 100, symbolOverride = null, underlying = { bid: 309.9, ask: 310.1, last: 310, quoteTime: NOW - 1000 } } = {}) => {
  const strike = Number(u.searchParams.get("strike")); const exp = u.searchParams.get("fromDate");
  const sym = symbolOverride || schwabOptionSymbol(u.searchParams.get("symbol"), exp, "call", strike);
  const c = { putCall: "CALL", symbol: sym, strikePrice: strike, expirationDate: `${exp}T21:00:00.000+00:00`, bid: 4.1, ask: 4.3, last: 4.2, mark: 4.2, totalVolume: 9, openInterest: 50, volatility: 27.5, delta: 0.5, gamma: 0.02, theta: -0.08, vega: 0.3, theoreticalOptionValue: -999, quoteTimeInLong: quoteAt, multiplier, nonStandard };
  return { symbol: u.searchParams.get("symbol"), status: "SUCCESS", underlying, underlyingPrice: 310, callExpDateMap: { [`${exp}:4`]: { [strike.toFixed(1)]: [c] } }, putExpDateMap: {} };
};

await ok("fix: the callback refuses a missing state", async () => {
  const { store } = await import("../lib/datastore.mjs");
  const mem = memStore();
  store.rawGet = mem.rawGet; store.rawPut = mem.rawPut; store.rawDel = mem.rawDel; store.backend = "memory";
  const { SESSION_COOKIE, signSession } = await import("../lib/session.mjs");
  const { default: auth } = await import("../api/auth/[action].js");
  const ownerCookie = `${SESSION_COOKIE}=${await signSession({ sub: "owner", tr: true, tp: true })}`;
  const call = async (query, cookie) => {
    const out = { headers: {}, statusCode: 200, body: null, setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return v; }, end(v) { this.body = v; return v; } };
    await auth({ query: { action: "schwab-callback", ...query }, method: "GET", headers: { host: "mingstreet.app", "x-forwarded-proto": "https", cookie } }, out);
    return out;
  };
  const realFetch = globalThis.fetch; let fetched = 0;
  globalThis.fetch = async () => { fetched++; throw new Error("no call expected"); };
  try {
    const st = "a".repeat(32);
    for (const [q, ck] of [[{ code: CODE }, ownerCookie], [{ code: CODE }, `${ownerCookie}; ms_schwab_state=${st}`], [{ code: CODE, state: st }, ownerCookie], [{ code: CODE, state: "" }, `${ownerCookie}; ms_schwab_state=`], [{ code: CODE, state: "xyz" }, `${ownerCookie}; ms_schwab_state=xyz`]]) {
      const out = await call(q, ck);
      assert.equal(out.statusCode, 400, JSON.stringify(q)); assert.equal(mem.m.size, 0);
    }
  } finally { globalThis.fetch = realFetch; }
  assert.equal(fetched, 0, "no token call without a state");
});

await ok("fix: status says unreadable; forget is final", async () => {
  const s = memStore();
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  const other = { appKey: KEY, appSecret: "AnotherSecretValue000000" };
  assert.equal((await loadSchwabToken({ store: s, creds: other, nowMs: NOW })).status.connected, false);
  const st = (await loadSchwabToken({ store: s, creds: other, nowMs: NOW })).status.state;
  assert.ok(["unreadable", "other-app"].includes(st), st);
  // A rotation in flight after a forget does not bring the sign-in back.
  const rec = parseSchwabRecord(await s.rawGet(SCHWAB_TOKEN_KEY));
  await forgetSchwabToken({ store: s });
  assert.equal(await s.rawGet(SCHWAB_TOKEN_KEY), null);
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH2, issuedAtMs: NOW, onlyIfIssuedAt: rec.issuedAt });
  assert.equal(await s.rawGet(SCHWAB_TOKEN_KEY), null, "rotation after forget writes nothing");
  // A rotation over the same sign-in writes; over a newer one it does not.
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  const cur = parseSchwabRecord(await s.rawGet(SCHWAB_TOKEN_KEY));
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH2, issuedAtMs: NOW, onlyIfIssuedAt: cur.issuedAt });
  assert.equal(openSchwabToken(parseSchwabRecord(await s.rawGet(SCHWAB_TOKEN_KEY)), creds), REFRESH2);
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW + 1000 });
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH2, issuedAtMs: NOW, onlyIfIssuedAt: cur.issuedAt });
  assert.equal(openSchwabToken(parseSchwabRecord(await s.rawGet(SCHWAB_TOKEN_KEY)), creds), REFRESH, "a newer sign-in is kept");
});

await ok("fix: the real live client has no account paths unless asked", async () => {
  const s = memStore();
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  clearSchwabTokenCache();
  const { client } = await liveSchwabClient({ env, store: s, now: () => NOW, fetchImpl: fakeTrader().fetchImpl });
  assert.ok(client);
  await assert.rejects(client.get("/accounts"), (e) => e.code === "PATH_REFUSED");
  await assert.rejects(client.get("/orders"), (e) => e.code === "PATH_REFUSED");
  assert.equal(client.accountsList, undefined);
});

await ok("fix: every Schwab tool is Owner only", async () => {
  const f = fakeTrader();
  const clientFor = async ({ accounts, maxCalls }) => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, accounts, maxCalls }), status: { state: "connected" } });
  const tools = schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, clientFor });
  assert.equal(tools.length, 8);
  const args = { schwab_quotes: { symbols: ["AAPL"] }, schwab_option_chain: { symbol: "AAPL" }, schwab_price_history: { symbol: "AAPL" }, schwab_fundamentals: { symbols: ["AAPL"] } };
  for (const t of tools) for (const p of [{ owner: false }, {}, null]) await assert.rejects(t.run({ principal: p }, args[t.name] || {}), (e) => e.code === "FORBIDDEN", t.name);
  assert.equal(f.calls.length, 0, "no Schwab call for a non-Owner");
});

await ok("fix: class shares and dates", async () => {
  for (const x of ["BRK.B", "BRK/B", "brk-b", " Brk.b "]) assert.equal(canonicalSymbol(x), "BRK-B", x);
  const clientFor = async () => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab().fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW }), status: { state: "connected" } });
  const tools = Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, clientFor }).map((t) => [t.name, t]));
  const owner = { principal: { owner: true }, now: () => NOW };
  for (const sym of ["BRK.B", "BRK/B"]) {
    const q = await tools.schwab_quotes.run(owner, { symbols: [sym] });
    assert.equal(q.results.quotes.length, 1, sym); assert.equal(q.results.quotes[0].symbol, "BRK-B");
    assert.ok(!q.warnings.some((w) => /BRK/.test(w) && /no quote|NOT_FOUND|not found/i.test(w)), sym);
  }
  for (const [tool, a] of [["schwab_option_chain", { symbol: "AAPL", from: "2026-13-99" }], ["schwab_option_chain", { symbol: "AAPL", to: "2026-02-30" }], ["schwab_market", { hours_date: "2026-02-31" }]]) {
    await assert.rejects(tools[tool].run(owner, a), (e) => e.code === "INVALID_INPUT", JSON.stringify(a));
  }
});

await ok("fix: movers in both field shapes, carried with a date", async () => {
  assert.equal(moverChangePct({ lastPrice: 10, netChange: 1, netPercentChange: 0.1111 }), 11.11);
  assert.equal(moverChangePct({ last: 26, change: 16 }), 160, "a 160% move from its prices");
  assert.equal(moverChangePct({ netPercentChange: 1.6 }), 160, "netPercentChange is a fraction");
  assert.equal(moverChangePct({ percentChange: 160 }), 160, "percentChange is percent");
  assert.equal(moverChangePct({}), null);
  const pub = normalizeSchwabMovers({ screeners: [{ symbol: "BRK/B", description: "Berkshire", last: 26, change: 16, totalVolume: 7 }] });
  assert.equal(pub[0].symbol, "BRK-B"); assert.equal(pub[0].last, 26); assert.equal(pub[0].change, 16); assert.equal(pub[0].changePct, 160); assert.equal(pub[0].volume, 7);
  clearSchwabTokenCache();
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: fakeSchwab().fetchImpl, env: {}, sleep: noSleep, now: () => NOW, paceMs: 0 });
  const first = (await refreshSchwabMarket({ symbols: SYMS, client: c, status: { state: "connected", connected: true }, nowMs: NOW })).payload;
  assert.equal(first.movers.asOf, new Date(NOW).toISOString()); assert.ok(first.quotesAsOf);
  const day2 = (await refreshSchwabMarket({ symbols: SYMS, prior: first, client: null, nowMs: NOW + 86_400_000 })).payload;
  assert.equal(day2.movers.stale, true); assert.equal(day2.movers.asOf, first.movers.asOf); assert.ok(day2.movers.$SPX);
  const day5 = (await refreshSchwabMarket({ symbols: SYMS, prior: day2, client: null, nowMs: NOW + 5 * 86_400_000 })).payload;
  assert.deepEqual(day5.movers, {}, "carried movers drop after the carry window");
  // The MCP shows their date and a stale warning.
  const tool = brokerTools({ fail: tfail, envelope: tenv, readKey: async () => ({ payload: day2 }), normSymbol: (x) => String(x).toUpperCase(), ToolError: TE }).find((t) => t.name === "get_schwab_market");
  const got = await tool.run({ principal: { owner: true }, now: () => NOW + 86_400_000 }, {});
  assert.equal(got.results.movers.as_of, first.movers.asOf); assert.equal(got.results.movers.stale, true);
  assert.ok(got.warnings.some((w) => w.startsWith("STALE_MOVERS"))); assert.ok("quotes_as_of" in got.results);
  assert.ok(Array.isArray(got.results.movers.$SPX.gainers));
});

await ok("fix: live option quotes refuse future, adjusted and stale-spot answers", async () => {
  const EXP = Date.parse("2026-12-18T00:00:00Z") / 1000;
  const yahoo = async () => ({ s: 310, b: 4, a: 4.4, source: "yahoo" });
  const run = async (opts) => {
    clearSchwabTokenCache(); const ev = [];
    const f = makeSchwabContractFetcher({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: chainFake((u) => chainBody(u, opts)).fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW }), next: yahoo, onEvent: (k) => ev.push(k), now: () => NOW });
    return { row: await f("AAPL", EXP, "call", 310), ev };
  };
  let r = await run({});
  assert.equal(r.row.source, "schwab"); assert.equal(r.row.theo, null, "-999 is no value"); assert.equal(r.row.spot, 310);
  r = await run({ quoteAt: NOW + 10 * 60_000 });
  assert.equal(r.row.source, "yahoo"); assert.ok(r.ev.includes("fallback-stale"), "a quote from the future is not trusted");
  r = await run({ symbolOverride: "AAPL1 261218C00310000", nonStandard: true, multiplier: 50 });
  assert.equal(r.row.source, "yahoo"); assert.ok(r.ev.includes("fallback-missing"), "an adjusted contract is never matched");
  r = await run({ underlying: { bid: 309.9, ask: 310.1, last: 310, quoteTime: NOW - 1000, delayed: true } });
  assert.equal(r.row.source, "schwab"); assert.equal(r.row.spot, null, "a delayed stock price is dropped");
  r = await run({ underlying: { bid: 309.9, ask: 310.1, last: 310, quoteTime: NOW - 3 * 3_600_000 } });
  assert.equal(r.row.spot, null, "an old stock price is dropped");
  const c = schwabChainContracts(chainBody(new URL("https://x.test/chains?symbol=AAPL&strike=310&fromDate=2026-12-18"), { nonStandard: true, multiplier: 50 }))[0];
  assert.equal(c.nonStandard, true); assert.equal(c.multiplier, 50);
});

await ok("fix: results are capped and say so", async () => {
  const { boundedJson } = await import("../lib/mcp/tools.mjs");
  const many = Array.from({ length: 2000 }, (_, i) => ({ datetime: NOW - i * 60_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1000 + i, pad: "x".repeat(200) }));
  const fakeClient = { ready: true, priceHistory: async () => many, stats: { calls: 1 } };
  const tools = Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, boundedJson, clientFor: async () => ({ client: fakeClient, status: { state: "connected" } }) }).map((t) => [t.name, t]));
  const out = await tools.schwab_price_history.run({ principal: { owner: true }, now: () => NOW }, { symbol: "AAPL" });
  assert.ok(Buffer.byteLength(JSON.stringify(out.results)) <= 48 * 1024 + 1024, "under the cap");
  assert.ok(out.warnings.some((w) => w.startsWith("TRIMMED")));
  // A whole session of one-minute bars (390) comes back, not the first 200 (2026-12-22).
  const day = Array.from({ length: 450 }, (_, i) => ({ datetime: NOW - (449 - i) * 60_000, open: 101.25, high: 101.5, low: 101.1, close: 101.4, volume: 12345 + i }));
  const dayTools = Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, boundedJson, clientFor: async () => ({ client: { ...fakeClient, priceHistory: async () => day }, status: { state: "connected" } }) }).map((t) => [t.name, t]));
  const full = await dayTools.schwab_price_history.run({ principal: { owner: true }, now: () => NOW }, { symbol: "AAPL" });
  assert.equal(full.results.bars.length, 400, "the newest 400 bars");
  assert.equal(full.results.bars.at(-1).volume ?? full.results.bars.at(-1).v, 12345 + 449, "ending on the newest");
  assert.deepEqual(full.warnings.filter((w) => w.startsWith("TRIMMED")), ["TRIMMED: the last 400 of 450 bars."], "cut once, at 400");
});

await ok("fix: the MCP reads the sign-in through a reader that can't write", async () => {
  const { schwabTokenReader } = await import("../lib/mcp/read-only-store.mjs");
  const s = memStore();
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  const r = schwabTokenReader(s);
  assert.ok(await r.rawGet(SCHWAB_TOKEN_KEY));
  await assert.rejects(r.rawGet("_stonks/journal/v1/entries.json"));
  for (const m of ["rawPut", "rawDel", "put", "del"]) if (typeof r[m] === "function") await assert.rejects(r[m](SCHWAB_TOKEN_KEY, "x"), undefined, m);
  await assert.rejects(r.get("schwab.json"));
  assert.equal(await s.rawGet(SCHWAB_TOKEN_KEY) != null, true);
  // The MCP tools use it: a client from the reader works and writes nothing.
  clearSchwabTokenCache();
  Object.assign(process.env, { SCHWAB_APP_KEY: KEY, SCHWAB_APP_SECRET: SECRET });
  const realFetch = globalThis.fetch; globalThis.fetch = fakeSchwab().fetchImpl;
  try {
    const tools = Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE }).map((t) => [t.name, t]));
    const q = await tools.schwab_quotes.run({ principal: { owner: true }, now: () => NOW, schwabStore: r }, { symbols: ["AAPL"] });
    assert.equal(q.results.quotes[0].symbol, "AAPL");
  } finally { globalThis.fetch = realFetch; }
  const src = (await import("node:fs")).readFileSync(new URL("../lib/mcp/server.mjs", import.meta.url), "utf8");
  assert.match(src, /schwabTokenReader\(/); assert.ok(/LIVE_TOOLS[\s\S]{0,2000}schwab_quotes/.test(src), "Schwab tools in the live budget");
});

await ok("fix: the sealed sign-in is kept out of the archive", async () => {
  const { classifyRawKey } = await import("../lib/data-archive-site.mjs");
  assert.equal(classifyRawKey(SCHWAB_TOKEN_KEY, 500).kind, null);
  const src = (await import("node:fs")).readFileSync(new URL("./archive-export.mjs", import.meta.url), "utf8");
  assert.ok(src.includes("/^_stonks\\/schwab\\//"), "the export skips it too");
});

await ok("fix: data health while signed out, expiring and ran out", () => {
  const def = SOURCES.find((d) => d.id === "schwab");
  const at = new Date(NOW).toISOString();
  const none = { ranAt: at, signIn: { state: "none" }, coverage: { fresh: 0, carried: 0, of: 85, status: "none" }, quotes: {} };
  const r1 = assessSource(def, none, NOW);
  assert.equal(r1.state, "ok"); assert.match(r1.detail, /first Schwab sign-in/);
  const expired = { ...none, signIn: { state: "expired" } };
  assert.equal(assessSource(def, expired, NOW).state, "partial");
  assert.equal(assessSource(def, { ...none, signIn: { state: "other-app" } }, NOW).state, "partial");
  assert.equal(assessSource(def, { ...none, signIn: { state: "unreadable" } }, NOW).state, "partial");
  assert.doesNotMatch(assessSource(def, expired, NOW).detail || "", /first Schwab sign-in/, "a lapsed sign-in is not called a first sign-in");
  const fresh = { ranAt: at, asOf: at, signIn: { state: "expiring", expiresAt: "2026-12-15T00:00:00.000Z" }, coverage: { fresh: 85, carried: 0, of: 85, status: "ok" }, quotes: { AAPL: { asOf: at, stale: false, last: 1 } } };
  const r3 = assessSource(def, fresh, NOW);
  assert.equal(r3.state, "ok"); assert.match(r3.detail, /2026-12-15/);
});

await ok("fix: the build counts only this run's file", async () => {
  assert.equal(schwabRunId({ GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2" }), "123.2");
  assert.equal(schwabRunId({ GITHUB_RUN_ID: "123" }), "123.1");
  assert.equal(schwabRunId({}), null);
  const got = await runSchwabRead({ env: { ...env, GITHUB_RUN_ID: "77" }, store: memStore(), prior: null, nowMs: NOW, symbols: SYMS, log: () => {} });
  assert.equal(got.runId, "77.1");
  // The build's own decision (scripts/build.mjs calls schwabFileIsThisRun).
  const B = NOW;
  assert.equal(schwabFileIsThisRun({ runId: "77.1", ranAt: new Date(B).toISOString() }, { env: { GITHUB_RUN_ID: "77" }, builtMs: B }), true);
  assert.equal(schwabFileIsThisRun({ runId: "76.1", ranAt: new Date(B).toISOString() }, { env: { GITHUB_RUN_ID: "77" }, builtMs: B }), false, "an earlier run's file is not this run's, however recent");
  assert.equal(schwabFileIsThisRun({ runId: "77.1" }, { env: { GITHUB_RUN_ID: "77", GITHUB_RUN_ATTEMPT: "2" }, builtMs: B }), false, "a rerun attempt needs its own read");
  assert.equal(schwabFileIsThisRun({ ranAt: new Date(B - 3_600_000).toISOString() }, { env: {}, builtMs: B }), true, "off Actions: a read in the last 6 hours");
  assert.equal(schwabFileIsThisRun({ ranAt: new Date(B - 7 * 3_600_000).toISOString() }, { env: {}, builtMs: B }), false);
  assert.equal(schwabFileIsThisRun(null, { env: {}, builtMs: B }), false);
  const bsrc = (await import("node:fs")).readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  assert.ok(/schwabFileIsThisRun\(schwabMarket/.test(bsrc), "the build uses it");
});

await ok("fix: account hashes never reach an error", async () => {
  clearSchwabTokenCache();
  const f = fakeTrader();
  const failing = async (url, init) => {
    const u = new URL(url);
    if (u.pathname.includes(`/accounts/${HASH}/transactions`)) return { status: 500, text: async () => JSON.stringify({ errors: [{ detail: `boom at ${u.pathname}` }] }) };
    return f.fetchImpl(url, init);
  };
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: failing, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, accounts: true, maxCalls: 20 });
  const err = await c.transactions({ account: "5678", fromMs: NOW - 86_400_000, toMs: NOW }).catch((e) => e);
  assert.ok(err instanceof Error);
  const text = `${err.message} ${JSON.stringify(c.stats)}`;
  assert.ok(!text.includes(HASH), "no hash in the error"); assert.ok(!text.includes(ACCT));
});

await ok("fix 2: a busy sign-in lock is an error, never a quiet success", async () => {
  const s = memStore();
  const busy = { ...s, backend: "r2", withLease: async () => ({ busy: true, reason: "held", retryAfterMs: 5000 }) };
  await assert.rejects(saveSchwabToken({ store: busy, creds, refreshToken: REFRESH, issuedAtMs: NOW }), (e) => e.code === "BUSY");
  assert.equal(await s.rawGet(SCHWAB_TOKEN_KEY), null);
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  await assert.rejects(forgetSchwabToken({ store: busy }), (e) => e.code === "BUSY");
  assert.ok(await s.rawGet(SCHWAB_TOKEN_KEY), "still stored, and the caller was told");
  const free = { ...s, backend: "r2", withLease: async (_n, fn) => ({ busy: false, result: await fn() }) };
  await forgetSchwabToken({ store: free });
  assert.equal(await s.rawGet(SCHWAB_TOKEN_KEY), null);
  // The routes say so: forget answers 409, the callback does not say connected.
  const { store } = await import("../lib/datastore.mjs");
  const mem = memStore();
  const hadLease = Object.prototype.hasOwnProperty.call(store, "withLease"), origLease = store.withLease;
  const orig = { rawGet: store.rawGet, rawPut: store.rawPut, rawDel: store.rawDel, backend: store.backend };
  Object.assign(store, { rawGet: mem.rawGet, rawPut: mem.rawPut, rawDel: mem.rawDel, backend: "r2", withLease: async () => ({ busy: true }) });
  const { SESSION_COOKIE, signSession } = await import("../lib/session.mjs");
  const { default: auth } = await import("../api/auth/[action].js");
  const ownerCookie = `${SESSION_COOKIE}=${await signSession({ sub: "owner", tr: true, tp: true })}`;
  const mk = () => ({ headers: {}, statusCode: 200, body: null, setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return v; }, end(v) { this.body = v; return v; } });
  let out = mk();
  await auth({ query: { action: "schwab-status" }, method: "POST", body: { op: "forget" }, headers: { host: "mingstreet.app", "x-forwarded-proto": "https", origin: "https://mingstreet.app", cookie: ownerCookie } }, out);
  assert.equal(out.statusCode, 409);
  const st = "c".repeat(32);
  const realFetch = globalThis.fetch; globalThis.fetch = fakeSchwab().fetchImpl;
  try {
    out = mk();
    await auth({ query: { action: "schwab-callback", code: CODE, state: st }, method: "GET", headers: { host: "mingstreet.app", "x-forwarded-proto": "https", cookie: `${ownerCookie}; ms_schwab_state=${st}` } }, out);
  } finally { globalThis.fetch = realFetch; if (hadLease) store.withLease = origLease; else delete store.withLease; Object.assign(store, orig); }
  assert.notEqual(out.statusCode, 200); assert.doesNotMatch(String(out.body), /Schwab connected/); assert.equal(mem.m.size, 0);
});

await ok("fix 2: the daily read checks each quote", async () => {
  const rows = {
    AAPL: { bid: 10, ask: 9, last: 9.5, quoteTime: NOW + 3 * 86_400_000 },
    NVDA: { bid: 0, ask: 0, last: 0, mark: 0 },
    SPY: { bid: 5, ask: 5.1, last: 5.05, quoteTime: NOW - 20 * 86_400_000 },
    MSFT: { bid: 3, ask: 2.9, last: 2.95, quoteTime: NOW - 1000 },
    AMZN: { bid: 1, ask: 1.1, last: 1.05 },
  };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/quotes")) {
      const out = {};
      for (const sym of u.searchParams.get("symbols").split(",")) if (rows[sym]) { const r = rows[sym]; out[sym] = { symbol: sym, quote: { bidPrice: r.bid, askPrice: r.ask, lastPrice: r.last, mark: r.mark ?? r.last, quoteTime: r.quoteTime } }; }
      return { status: 200, text: async () => JSON.stringify(out) };
    }
    return fakeSchwab().fetchImpl(url, init);
  };
  clearSchwabTokenCache();
  const c = createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW });
  const p = (await refreshSchwabMarket({ symbols: Object.keys(rows), client: c, status: { state: "connected", connected: true }, nowMs: NOW })).payload;
  assert.equal(p.quotes.AAPL, undefined, "a quote dated ahead of the clock is dropped");
  assert.equal(p.quotes.NVDA, undefined, "no price is dropped");
  assert.equal(p.quotes.SPY.stale, true, "a 20-day-old quote is stale");
  assert.equal(p.quotes.AMZN.stale, true); assert.equal(p.quotes.AMZN.asOf, null, "no quote time is not shown as fresh");
  assert.equal(p.quotes.MSFT.stale, false); assert.equal(p.quotes.MSFT.crossed, true);
  assert.equal(p.coverage.fresh, 1);
  assert.ok(Date.parse(p.quotesAsOf) <= NOW, "quotesAsOf is never ahead of the clock");
  assert.ok(p.errors.some((e) => /dropped/.test(e)));
});

await ok("fix 2: live option quotes need a standard contract and a dated stock price", async () => {
  const EXP = Date.parse("2026-12-18T00:00:00Z") / 1000;
  const yahoo = async () => ({ s: 310, b: 4, a: 4.4, source: "yahoo" });
  const run = async (opts, edit = null) => {
    clearSchwabTokenCache(); const ev = [];
    const f = makeSchwabContractFetcher({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: chainFake((u) => { const b = chainBody(u, opts); return edit ? edit(b) : b; }).fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW }), next: yahoo, onEvent: (k) => ev.push(k), now: () => NOW });
    return { row: await f("AAPL", EXP, "call", 310), ev };
  };
  let r = await run({ nonStandard: true, multiplier: 10 });
  assert.equal(r.row.source, "yahoo", "an adjusted contract on the exact symbol is not used");
  r = await run({ underlying: { bid: 309.9, ask: 310.1, last: 310 } });
  assert.equal(r.row.source, "schwab"); assert.equal(r.row.spot, null, "an undated stock price is not used");
  r = await run({}, (b) => { delete b.underlying; b.underlyingPrice = 999; return b; });
  assert.equal(r.row.spot, null, "no underlying block, no stock price");
});

await ok("fix 2: the option chain keeps both sides and fits", async () => {
  const exps = Array.from({ length: 10 }, (_, i) => new Date(Date.parse("2026-12-15T12:00:00Z") + i * 7 * 86_400_000).toISOString().slice(0, 10));
  const big = (u) => {
    const callExpDateMap = {}, putExpDateMap = {};
    for (const e of exps) {
      const cm = {}, pm = {};
      for (let k = 0; k < 20; k++) {
        const strike = 600 + k * 5;
        const mk = (side) => ({ putCall: side.toUpperCase(), symbol: schwabOptionSymbol("SPY", e, side, strike), strikePrice: strike, expirationDate: `${e}T21:00:00.000+00:00`, bid: 1, ask: 1.1, last: 1.05, mark: 1.05, totalVolume: 10, openInterest: 100, volatility: 20, delta: 0.5, gamma: 0.01, theta: -0.1, vega: 0.2, theoreticalOptionValue: 1.05, quoteTimeInLong: NOW - 1000, multiplier: 100, description: "x".repeat(60) });
        cm[strike.toFixed(1)] = [mk("call")]; pm[strike.toFixed(1)] = [mk("put")];
      }
      callExpDateMap[`${e}:1`] = cm; putExpDateMap[`${e}:1`] = pm;
    }
    return { symbol: "SPY", status: "SUCCESS", underlying: { last: 650, quoteTime: NOW - 1000 }, callExpDateMap, putExpDateMap };
  };
  const { boundedJson } = await import("../lib/mcp/tools.mjs");
  const f = chainFake(big);
  const clientFor = async ({ maxCalls }) => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, maxCalls }), status: { state: "connected" } });
  clearSchwabTokenCache();
  const tools = Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, boundedJson, clientFor }).map((t) => [t.name, t]));
  const out = await tools.schwab_option_chain.run({ principal: { owner: true }, now: () => NOW }, { symbol: "SPY", strikes: 20 });
  const e0 = out.results.expiries[0];
  assert.ok(out.results.expiries.length >= 1 && out.results.expiries.length <= 4, "4 expiries by default");
  assert.equal(e0.calls.length, 20); assert.equal(e0.puts.length, 20, "puts are not cut to make room for calls");
  assert.ok(out.results.expiries.every((x) => x.calls.length === x.puts.length));
  assert.ok(out.warnings.some((w) => /TRIMMED: showing \d+ of 10 expiries/.test(w)));
  assert.ok(!out.warnings.some((w) => /lists were shortened/.test(w)), "fits without the generic cut");
});

await ok("fix 2: get_schwab_market reads class shares and reports read problems", async () => {
  const at = new Date(NOW).toISOString();
  const file = { ranAt: at, asOf: at, errors: ["x"], signIn: { state: "connected" }, coverage: { fresh: 1, of: 1, status: "ok" }, quotes: { "BRK-B": { symbol: "BRK-B", asOf: at, stale: false, last: 500, bid: 501, ask: 500.5, crossed: true } }, movers: { asOf: at, $SPX: { up: [], down: [], failed: ["down"] } } };
  const tool = brokerTools({ fail: tfail, envelope: tenv, readKey: async () => ({ payload: file }), normSymbol: (x) => String(x).toUpperCase(), ToolError: TE }).find((t) => t.name === "get_schwab_market");
  const got = await tool.run({ principal: { owner: true }, now: () => NOW }, { symbols: ["BRK.B"] });
  assert.equal(got.results.quotes.length, 1); assert.equal(got.results.quotes[0].symbol, "BRK-B"); assert.equal(got.results.quotes[0].crossed, true);
  assert.ok(got.warnings.some((w) => w.startsWith("READ_ERRORS")));
  assert.ok(got.warnings.some((w) => w.startsWith("MOVERS_FAILED") && /\$SPX losers/.test(w)));
});

await ok("fix 3: when the client stops, every mover list not read is marked failed", async () => {
  const c = { ready: true, quotes: async () => ({ rows: {}, errors: [] }), marketHours: async () => ({}),
    movers: async () => { c.ready = false; throw new Error("sign-in lost"); } };
  const p = (await refreshSchwabMarket({ symbols: ["SPY"], client: c, status: { state: "connected", connected: true }, nowMs: NOW })).payload;
  for (const ix of SCHWAB_MOVER_INDEXES) assert.deepEqual(p.movers[ix].failed, ["up", "down"], `${ix} lists both failed`);
});

await ok("fix 3: an old quote read this run gives way to a newer carried one", async () => {
  const day = 86_400_000;
  const c = { ready: true, marketHours: async () => ({}), movers: async () => [],
    quotes: async () => ({ errors: [], rows: { SPY: { last: 5, quoteAt: new Date(NOW - 20 * day).toISOString() }, QQQ: { last: 4 } } }) };
  const prior = { quotes: { SPY: { last: 6, asOf: new Date(NOW - day).toISOString(), stale: false }, QQQ: { last: 7, asOf: new Date(NOW - 2 * day).toISOString() } } };
  const p = (await refreshSchwabMarket({ symbols: ["SPY", "QQQ"], prior, client: c, status: { state: "connected", connected: true }, nowMs: NOW })).payload;
  assert.equal(p.quotes.SPY.last, 6); assert.equal(p.quotes.SPY.carried, true); assert.equal(p.quotes.SPY.stale, true);
  assert.equal(p.quotes.QQQ.last, 7, "an undated row gives way to a dated carried one");
  const tool = brokerTools({ fail: tfail, envelope: tenv, readKey: async () => ({ payload: { ...p, quotes: { ...p.quotes, IWM: { last: 1, asOf: null, stale: true } } } }), normSymbol: (x) => String(x).toUpperCase(), ToolError: TE }).find((t) => t.name === "get_schwab_market");
  const got = await tool.run({ principal: { owner: true }, now: () => NOW }, {});
  assert.ok(got.warnings.some((w) => /^STALE_ROWS: 2 quote/.test(w)), "carried rows are named as carried");
  assert.ok(got.warnings.some((w) => /^OLD_QUOTES: Schwab returned 1 quote/.test(w)), "an old row from Schwab is not called carried");
});

await ok("fix 3: one long expiry keeps the strikes nearest the stock price", async () => {
  const e = "2026-12-18";
  const body = () => {
    const callExpDateMap = { [`${e}:5`]: {} }, putExpDateMap = { [`${e}:5`]: {} };
    for (let k = 0; k < 40; k++) {
      const strike = 600 + k * 5;
      const mk = (side, adj) => ({ putCall: side.toUpperCase(), symbol: schwabOptionSymbol("SPY", e, side, strike) + (adj ? "1" : ""), strikePrice: strike, expirationDate: `${e}T21:00:00.000+00:00`, bid: 1, ask: 1.1, last: 1.05, mark: 1.05, totalVolume: 10, openInterest: 100, volatility: 20, delta: 0.5, gamma: 0.01, theta: -0.1, vega: 0.2, theoreticalOptionValue: 1.05, quoteTimeInLong: NOW - 1000, multiplier: adj ? 10 : 100, nonStandard: adj, description: "x".repeat(200) });
      callExpDateMap[`${e}:5`][strike.toFixed(1)] = [mk("call", false), mk("call", true)];
      putExpDateMap[`${e}:5`][strike.toFixed(1)] = [mk("put", false), mk("put", true)];
    }
    return { symbol: "SPY", status: "SUCCESS", underlying: { last: 700, quoteTime: NOW - 1000 }, callExpDateMap, putExpDateMap };
  };
  const { boundedJson } = await import("../lib/mcp/tools.mjs");
  const f = chainFake(body);
  const clientFor = async ({ maxCalls }) => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl: f.fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, maxCalls }), status: { state: "connected" } });
  clearSchwabTokenCache();
  const tools = Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, boundedJson, clientFor }).map((t) => [t.name, t]));
  const out = await tools.schwab_option_chain.run({ principal: { owner: true }, now: () => NOW }, { symbol: "SPY", strikes: 40, expiries: 50 });
  const x = out.results.expiries[0];
  assert.equal(out.results.expiries.length, 1);
  const strikes = [...new Set(x.calls.map((k) => k.strike))];
  assert.ok(strikes.length < 40 && strikes.length > 1, "strikes were trimmed");
  assert.ok(strikes.includes(700), "the at-the-money strike is kept");
  assert.ok(Math.max(...strikes.map((s) => Math.abs(s - 700))) <= strikes.length * 5, "kept strikes sit around the stock price");
  assert.deepEqual(strikes, [...new Set(x.puts.map((k) => k.strike))], "both sides keep the same strikes");
  assert.ok(out.warnings.some((w) => w.startsWith("TRIMMED_STRIKES")));
  assert.ok(!out.warnings.some((w) => /lists were shortened/.test(w)), "fits without the generic cut");
});

await ok("fix 3: a rotation is skipped when the stored sign-in has no usable date", async () => {
  for (const issuedAt of [undefined, "", "not-a-date"]) {
    const s = memStore();
    await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
    const rec = parseSchwabRecord(await s.rawGet(SCHWAB_TOKEN_KEY));
    if (issuedAt === undefined) delete rec.issuedAt; else rec.issuedAt = issuedAt;
    await s.rawPut(SCHWAB_TOKEN_KEY, JSON.stringify(rec));
    const before = JSON.stringify(await s.rawGet(SCHWAB_TOKEN_KEY));
    const fs = fakeSchwab({ rotate: true });
    clearSchwabTokenCache();
    await runSchwabRead({ env, store: s, prior: null, nowMs: NOW, symbols: SYMS, fetchImpl: fs.fetchImpl, paceMs: 0, log: () => {} });
    assert.equal(JSON.stringify(await s.rawGet(SCHWAB_TOKEN_KEY)), before, `nothing written for issuedAt ${JSON.stringify(issuedAt)}`);
  }
});

await ok("account data opens only for the Owner who signed in to Schwab", async () => {
  assert.equal(schwabSignerId("owner-key"), null); assert.equal(schwabSignerId(""), null); assert.equal(schwabSignerId(null), null);
  assert.notEqual(schwabSignerId("me"), schwabSignerId("lilsean"));
  // The signer is bound into the sealed record: changing it breaks the record.
  const rec = sealSchwabToken({ creds, refreshToken: REFRESH, issuedAtMs: NOW, by: schwabSignerId("me") });
  assert.equal(rec.by, schwabSignerId("me")); assert.equal(openSchwabToken(rec, creds), REFRESH);
  assert.equal(openSchwabToken({ ...rec, by: schwabSignerId("lilsean") }, creds), null, "a swapped signer can't be opened");
  const { by, ...noBy } = rec; assert.equal(openSchwabToken(noBy, creds), null, "a dropped signer can't be opened");
  assert.equal(openSchwabToken(sealSchwabToken({ creds, refreshToken: REFRESH, issuedAtMs: NOW }), creds), REFRESH, "a record with no signer still opens");
  // The live client reports the signer; the daily rotation keeps it.
  const s = memStore();
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW, by: schwabSignerId("me") });
  const live = await liveSchwabClient({ env, store: s, accounts: true, now: () => NOW, fetchImpl: fakeSchwab().fetchImpl });
  assert.equal(live.signer, schwabSignerId("me"));
  clearSchwabTokenCache();
  await runSchwabRead({ env, store: s, prior: null, nowMs: NOW, symbols: SYMS, fetchImpl: fakeSchwab({ rotate: true }).fetchImpl, paceMs: 0, log: () => {} });
  const after = parseSchwabRecord(await s.rawGet(SCHWAB_TOKEN_KEY));
  assert.equal(after.by, schwabSignerId("me"), "a rotation keeps the signer");
  assert.equal(openSchwabToken(after, creds), REFRESH2);
  // The tools: the signer reads accounts; another Owner, the owner key and a
  // sign-in with no signer don't; market tools stay open to every Owner.
  const f = fakeTrader(), fm = fakeSchwab();
  const fetchImpl = (url, init) => (String(url).startsWith(SCHWAB_TRADER_BASE) ? f.fetchImpl(url, init) : fm.fetchImpl(url, init));
  const mkTools = (signer) => Object.fromEntries(schwabTools({ fail: tfail, envelope: tenv, ToolError: TE, clientFor: async ({ accounts, maxCalls }) => ({ client: createSchwabClient({ creds, refreshToken: REFRESH, fetchImpl, env: {}, sleep: noSleep, paceMs: 0, now: () => NOW, accounts, maxCalls }), status: { state: "connected" }, signer }) }).map((t) => [t.name, t]));
  const tools = mkTools(schwabSignerId("me"));
  const as = (sub) => ({ principal: { owner: true, sub }, now: () => NOW });
  clearSchwabTokenCache();
  assert.ok((await tools.schwab_account.run(as("me"), {})).results.accounts.length);
  for (const name of ["schwab_account", "schwab_orders", "schwab_transactions"]) {
    for (const who of ["lilsean", "owner-key", null]) await assert.rejects(tools[name].run(as(who), {}), (e) => e.code === "FORBIDDEN", `${name} for ${who}`);
    await assert.rejects(mkTools(null)[name].run(as("me"), {}), (e) => e.code === "FORBIDDEN", `${name} with no signer`);
  }
  assert.ok((await tools.schwab_quotes.run(as("lilsean"), { symbols: ["AAPL"] })).results.quotes.length, "market tools stay open to every Owner");
  // The routes: the callback ties the sign-in to the session, the status
  // route says whose it is.
  const { store } = await import("../lib/datastore.mjs");
  const mem = memStore();
  const orig = { rawGet: store.rawGet, rawPut: store.rawPut, rawDel: store.rawDel, backend: store.backend };
  Object.assign(store, { rawGet: mem.rawGet, rawPut: mem.rawPut, rawDel: mem.rawDel, backend: "memory" });
  const { SESSION_COOKIE, signSession } = await import("../lib/session.mjs");
  const { default: auth } = await import("../api/auth/[action].js");
  const cookieOf = async (sub) => `${SESSION_COOKIE}=${await signSession({ sub, tr: true, tp: true })}`;
  const mk = () => ({ headers: {}, statusCode: 200, body: null, setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return v; }, end(v) { this.body = v; return v; } });
  const st = "d".repeat(32);
  const realFetch = globalThis.fetch; globalThis.fetch = fakeSchwab().fetchImpl;
  try {
    let out = mk();
    await auth({ query: { action: "schwab-callback", code: CODE, state: st }, method: "GET", headers: { host: "mingstreet.app", "x-forwarded-proto": "https", cookie: `${await cookieOf(null)}; ms_schwab_state=${st}` } }, out);
    assert.equal(out.statusCode, 400, "no account id, nothing stored"); assert.equal(mem.m.size, 0);
    out = mk();
    await auth({ query: { action: "schwab-callback", code: CODE, state: st }, method: "GET", headers: { host: "mingstreet.app", "x-forwarded-proto": "https", cookie: `${await cookieOf("me")}; ms_schwab_state=${st}` } }, out);
    assert.equal(out.statusCode, 200);
    assert.equal(parseSchwabRecord(mem.m.get(SCHWAB_TOKEN_KEY)).by, schwabSignerId("me"));
    assert.doesNotMatch(String(mem.m.get(SCHWAB_TOKEN_KEY)), /"me"/, "the raw account id is not stored");
    for (const [who, yes] of [["me", true], ["lilsean", false]]) {
      out = mk();
      await auth({ query: { action: "schwab-status" }, method: "GET", headers: { host: "mingstreet.app", "x-forwarded-proto": "https", cookie: await cookieOf(who) } }, out);
      assert.equal(out.body.accountReadsForYou, yes, who);
    }
  } finally { globalThis.fetch = realFetch; Object.assign(store, orig); }
});

await ok("fix 4: a co-owner can't replace or remove a live sign-in, and the checks agree", async () => {
  const s = memStore();
  const at = (sub) => schwabSignerId(sub);
  // Predicates on a live signed record, an unsigned one, and one that can't be opened.
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW, by: at("me") });
  let tok = await loadTok({ store: s, creds, nowMs: NOW });
  assert.equal(schwabAccountReader(tok, "me"), true); assert.equal(schwabAccountReader(tok, "lilsean"), false);
  assert.equal(schwabMayReplace(tok, "me"), true); assert.equal(schwabMayReplace(tok, "lilsean"), false);
  assert.equal(schwabMayReplace(await loadTok({ store: s, creds, nowMs: NOW + 8 * 86_400_000 }), "lilsean"), true, "a sign-in that ran out can be replaced by any Owner");
  const other = parseSchwabCredentials({ SCHWAB_APP_KEY: "OtherAppKey0123456789abcdefghijkl", SCHWAB_APP_SECRET: "OtherSecret0123456789" });
  tok = await loadTok({ store: s, creds: other, nowMs: NOW });
  assert.equal(schwabAccountReader(tok, "me"), false, "no reads from a record that can't be opened");
  await saveSchwabToken({ store: s, creds, refreshToken: REFRESH, issuedAtMs: NOW });
  tok = await loadTok({ store: s, creds, nowMs: NOW });
  assert.equal(schwabAccountReader(tok, "me"), false); assert.equal(schwabMayReplace(tok, "lilsean"), true);
  // The routes.
  const { store } = await import("../lib/datastore.mjs");
  const mem = memStore();
  const orig = { rawGet: store.rawGet, rawPut: store.rawPut, rawDel: store.rawDel, backend: store.backend };
  Object.assign(store, { rawGet: mem.rawGet, rawPut: mem.rawPut, rawDel: mem.rawDel, backend: "memory" });
  const { SESSION_COOKIE, signSession } = await import("../lib/session.mjs");
  const { default: auth } = await import("../api/auth/[action].js");
  const cookieOf = async (sub) => `${SESSION_COOKIE}=${await signSession({ sub, tr: true, tp: true })}`;
  const mk = () => ({ headers: {}, statusCode: 200, body: null, setHeader(n, v) { this.headers[n.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return v; }, end(v) { this.body = v; return v; } });
  const st = "e".repeat(32);
  const callback = async (sub) => { const out = mk(); await auth({ query: { action: "schwab-callback", code: CODE, state: st }, method: "GET", headers: { host: "mingstreet.app", "x-forwarded-proto": "https", cookie: `${await cookieOf(sub)}; ms_schwab_state=${st}` } }, out); return out; };
  const forget = async (sub) => { const out = mk(); await auth({ query: { action: "schwab-status" }, method: "POST", body: { op: "forget" }, headers: { host: "mingstreet.app", "x-forwarded-proto": "https", origin: "https://mingstreet.app", cookie: await cookieOf(sub) } }, out); return out; };
  const realFetch = globalThis.fetch; const fs = fakeSchwab(); globalThis.fetch = fs.fetchImpl;
  try {
    assert.equal((await callback(null)).statusCode, 400);
    assert.equal(fs.calls.length, 0, "no Schwab token call before the account id check");
    assert.equal((await callback("me")).statusCode, 200);
    const mine = String(mem.m.get(SCHWAB_TOKEN_KEY));
    const calls = fs.calls.length;
    const blocked = await callback("lilsean");
    assert.equal(blocked.statusCode, 409); assert.equal(fs.calls.length, calls, "no token minted for a refused replace");
    assert.equal(String(mem.m.get(SCHWAB_TOKEN_KEY)), mine, "the live sign-in stays");
    assert.equal((await forget("lilsean")).statusCode, 403); assert.ok(mem.m.get(SCHWAB_TOKEN_KEY));
    assert.equal((await forget("me")).statusCode, 200); assert.equal(mem.m.get(SCHWAB_TOKEN_KEY) ?? null, null);
  } finally { globalThis.fetch = realFetch; Object.assign(store, orig); }
  // The MCP consent page names the Schwab account reads.
  const src = await import("node:fs").then((m) => m.readFileSync(new URL("../lib/mcp/oauth.mjs", import.meta.url), "utf8"));
  assert.match(src, /read your Schwab balances, positions, orders and transactions/);
});

await ok("evaluate_position names Schwab in quote_source apart from tastytrade", async () => {
  const { liveSourceTracker } = await import("../lib/mcp/position-tools.mjs");
  const a = liveSourceTracker();
  a.onSchwab("schwab"); a.tasty = "not reached";
  const da = a.describe({ live: true, rowFrom: "live Schwab" });
  assert.equal(da.schwab, "used"); assert.equal(da.tastytrade, "not reached"); assert.equal(a.schwabReads, 1); assert.equal(a.tastyReads, 0);
  const b = liveSourceTracker();
  b.onSchwab("fallback-no-login"); b.onEvent("tasty");
  const db = b.describe({ live: true, rowFrom: "live tastytrade" });
  assert.match(db.schwab, /^tried; fell back because the Owner's Schwab sign-in/); assert.equal(db.tastytrade, "used"); assert.equal(b.schwabReads, 0);
  const c = liveSourceTracker(); c.tasty = "not set up";
  assert.equal("schwab" in c.describe({ live: true }), false, "no Schwab field when Schwab was never set up");
});

console.log(`schwab smoke: ${passed} groups passed${process.exitCode ? " (with failures)" : ""}`);
