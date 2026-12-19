// Offline API/security regression checks. No network calls or store writes.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHmac } from "node:crypto";
import quotesHandler from "../api/quotes.js";
import authHandler from "../api/auth/[action].js";
import macroLiveHandler, { parseTreasuryTwoYearXml } from "../api/macro-live.js";
import fedFuturesHandler from "../api/fed-futures.js";
import watchlistHandler from "../api/watchlist.js";
import {
  fetchChain,
  fetchContract,
  fetchQuote,
  selectYahooOptionSpot,
  selectYahooQuotePrice,
  yahooFinance,
} from "../lib/yahoo.mjs";
import { SESSION_COOKIE, signSession } from "../lib/session.mjs";

function mockResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return value; },
    end(value) { this.body = value; return value; },
  };
}

// PRE/POST prices must win even though Yahoo also keeps regularMarketPrice set.
assert.deepEqual(
  selectYahooQuotePrice({ marketState: "POST", regularMarketPrice: 100, postMarketPrice: 110 }),
  { spot: 110, extended: true },
);
assert.deepEqual(
  selectYahooQuotePrice({ marketState: "PRE", regularMarketPrice: 100, preMarketPrice: 97 }),
  { spot: 97, extended: true },
);
assert.deepEqual(
  selectYahooQuotePrice({ marketState: "CLOSED", regularMarketPrice: 100, postMarketPrice: 110 }),
  { spot: 100, extended: false },
);
assert.equal(
  selectYahooOptionSpot({ marketState: "POST", regularMarketPrice: 100, postMarketPrice: 110 }),
  100,
  "option analytics must pair frozen option marks with the regular-session underlying",
);
const originalQuote = yahooFinance.quote;
try {
  yahooFinance.quote = async () => ({
    symbol: "TEST",
    regularMarketTime: new Date("2026-09-04T20:00:00Z"),
    marketState: "POST",
    regularMarketPrice: 100,
    regularMarketPreviousClose: 95,
    regularMarketChange: 5,
    regularMarketChangePercent: 5.263,
    postMarketPrice: 110,
  });
  const quote = await fetchQuote("TEST");
  const batch = mockResponse();
  await quotesHandler({method:"GET",query:{symbols:"TEST"}}, batch);
  assert.equal(batch.body.quotes[0].regularSpot,100);
  assert.equal(batch.body.quotes[0].regularAsOf,"2026-09-04T20:00:00.000Z");
  assert.equal(batch.body.quotes[0].spot,110);
  assert.equal(quote.spot, 110);
  assert.equal(quote.change, 15);
  assert.ok(Math.abs(quote.changePct - 15.7894736842) < 1e-6);
  assert.equal(quote.prevClose, 95, "after hours: measured from the previous close (day plus after hours)");
  assert.ok(Math.abs(batch.body.quotes[0].changePct - quote.changePct) < 1e-9, "both quote routes agree after hours");
  // Before the bell (2026-12-18): Yahoo's regularMarketPrice is still the last
  // close and regularMarketPreviousClose is two closes back. The pre-market move
  // is measured from the last close, like Premarket movers and the Brief: a
  // name that closed up 10% yesterday and trades 10% higher pre-market shows
  // +10%, not +21%.
  const preQuote = {
    symbol: "TEST",
    regularMarketTime: new Date("2026-09-04T20:00:00Z"),
    marketState: "PRE",
    regularMarketPrice: 110,
    regularMarketPreviousClose: 100,
    regularMarketChange: 10,
    regularMarketChangePercent: 10,
    preMarketPrice: 121,
  };
  yahooFinance.quote = async (symbols) => (Array.isArray(symbols) ? [preQuote] : preQuote);
  const pre = await fetchQuote("TEST");
  const preBatch = mockResponse();
  await quotesHandler({method:"GET",query:{symbols:"TEST"}}, preBatch);
  const preRow = preBatch.body.quotes[0];
  assert.equal(pre.spot, 121);
  assert.equal(pre.prevClose, 110, "pre-market base is the last close");
  assert.ok(Math.abs(pre.change - 11) < 1e-9);
  assert.ok(Math.abs(pre.changePct - 10) < 1e-9, "pre-market % is from the last close, not two closes back");
  assert.equal(preRow.spot, 121);
  assert.equal(preRow.prevClose, 110);
  assert.ok(Math.abs(preRow.changePct - 10) < 1e-9, "/api/quotes uses the same pre-market base");
  // No pre-market price yet: the regular quote and Yahoo's own day change stand.
  yahooFinance.quote = async () => ({ ...preQuote, preMarketPrice: undefined });
  const preNone = await fetchQuote("TEST");
  assert.equal(preNone.spot, 110);
  assert.equal(preNone.changePct, 10);
  assert.equal(preNone.prevClose, 100);
} finally {
  yahooFinance.quote = originalQuote;
}

// The cash 2Y must come from Treasury's official CMT feed. 2YY=F is a yield
// future and can diverge materially; it must never be requested or substituted.
const treasuryXml = `<?xml version="1.0"?><feed>
  <entry><content><m:properties><d:NEW_DATE>2026-08-18T00:00:00</d:NEW_DATE><d:BC_2YEAR>4.19</d:BC_2YEAR></m:properties></content></entry>
  <entry><content><m:properties><d:NEW_DATE>2026-08-14T00:00:00</d:NEW_DATE><d:BC_2YEAR>4.17</d:BC_2YEAR></m:properties></content></entry>
  <entry><content><m:properties><d:NEW_DATE>2026-08-17T00:00:00</d:NEW_DATE><d:BC_2YEAR>4.19</d:BC_2YEAR></m:properties></content></entry>
</feed>`;
const parsedTreasury2y = parseTreasuryTwoYearXml(treasuryXml);
assert.equal(parsedTreasury2y.value, 4.19);
assert.equal(parsedTreasury2y.prevClose, 4.19);
assert.equal(parsedTreasury2y.pctChange1d, 0);
assert.equal(parsedTreasury2y.bpsChange1d, 0);
assert.equal(parsedTreasury2y.asOf, "2026-08-18");
assert.equal(parsedTreasury2y.source, "U.S. Treasury Daily Par Yield Curve");
const originalFetch = globalThis.fetch;
let macroSymbols = [];
try {
  globalThis.fetch = async () => new Response(treasuryXml, { status: 200 });
  yahooFinance.quote = async (symbols) => {
    macroSymbols = symbols;
    return [
      { symbol: "^TNX", regularMarketPrice: 4.7, regularMarketPreviousClose: 4.72, regularMarketTime: new Date("2026-08-18T20:00:00Z"), marketState: "REGULAR" },
      { symbol: "DX-Y.NYB", regularMarketPrice: 99.6, regularMarketPreviousClose: 99.5, marketState: "REGULAR" },
      { symbol: "^N225", regularMarketPrice: 67460.73, regularMarketPreviousClose: 69220.25, regularMarketTime: new Date("2026-08-18T06:45:00Z"), marketState: "PREPRE" },
    ];
  };
  const macroRes = mockResponse();
  await macroLiveHandler({ method: "GET", query: { tape: "1" } }, macroRes);
  assert.equal(macroRes.statusCode, 200);
  assert.equal(macroRes.body.legs.twoY.value, 4.19);
  assert.equal(macroRes.body.legs.twoY.asOf, "2026-08-18");
  assert.equal(macroRes.body.legs.tenY.asOf, "2026-08-18T20:00:00.000Z");
  assert.equal(macroRes.body.legs.tenY.marketState, "REGULAR");
  assert.ok(!macroSymbols.includes("2YY=F"));
  assert.ok(!macroSymbols.includes("^UST2YR"));
  for (const symbol of ["^N225", "^KS11", "005930.KS", "000660.KS", "HG=F"]) assert.ok(macroSymbols.includes(symbol));
  assert.ok(macroRes.body.crossAsset["^N225"].pctChange1d < -2.5);
  assert.equal(macroRes.body.crossAsset["^N225"].asOf, "2026-08-18T06:45:00.000Z");
  assert.equal(macroRes.body.crossAsset["^N225"].marketState, "PREPRE");
} finally {
  yahooFinance.quote = originalQuote;
  globalThis.fetch = originalFetch;
}

// /api/fed-futures must skip yahoo-finance2's shape check: Yahoo sends
// futures rows the SDK schema rejects, which made the endpoint answer 502
// on every call until 2026-11-18 (the live FedWatch widget stayed baked-only).
try {
  let fedOpts = null;
  yahooFinance.quote = async (symbols, query, moduleOpts) => {
    fedOpts = moduleOpts;
    if (!moduleOpts || moduleOpts.validateResult !== false) throw new Error("Failed Yahoo Schema validation");
    return [
      { symbol: "ZQZ26.CBT", regularMarketPrice: 96.36, marketState: "REGULAR", contractSymbol: false },
      { symbol: "ZQF27.CBT", regularMarketPrice: null, regularMarketPreviousClose: 96.4, contractSymbol: false },
      { symbol: "ZQG27.CBT", regularMarketPrice: "n/a" },
      { symbol: "AAPL", regularMarketPrice: 200 },
    ];
  };
  const fedRes = mockResponse();
  await fedFuturesHandler({ method: "GET", query: { symbols: "ZQZ26.CBT,ZQF27.CBT,ZQG27.CBT,AAPL" } }, fedRes);
  assert.equal(fedRes.statusCode, 200);
  assert.equal(fedOpts.validateResult, false);
  assert.deepEqual(fedRes.body.prices, { "ZQZ26.CBT": 96.36, "ZQF27.CBT": 96.4 });
  assert.equal(fedRes.body.marketState, "REGULAR");
} finally {
  yahooFinance.quote = originalQuote;
}

const originalOptions = yahooFinance.options;
try {
  const expDate = new Date("2026-08-21T00:00:00.000Z");
  yahooFinance.options = async () => ({
    quote: { marketState: "POST", regularMarketPrice: 100, postMarketPrice: 110 },
    expirationDates: [expDate],
    options: [{
      expirationDate: expDate,
      calls: [{ strike: 100, bid: 2, ask: 2.2, lastPrice: 2.1, impliedVolatility: 0.3, openInterest: 10, volume: 2 }],
      puts: [],
    }],
  });
  assert.equal((await fetchChain("TEST")).spot, 100);
  assert.equal((await fetchContract("TEST", expDate.getTime() / 1000, "call", 100)).spot, 100);
} finally {
  yahooFinance.options = originalOptions;
}

// Logout is state-changing: GET and cross-origin POST must not clear a cookie.
let res = mockResponse();
await authHandler({
  query: { action: "logout" }, method: "GET",
  headers: { host: "example.test", "x-forwarded-proto": "https" },
}, res);
assert.equal(res.statusCode, 405);

res = mockResponse();
await authHandler({
  query: { action: "logout" }, method: "POST",
  headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://evil.test" },
}, res);
assert.equal(res.statusCode, 403);

res = mockResponse();
await authHandler({
  query: { action: "logout" }, method: "POST",
  headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test" },
}, res);
assert.equal(res.statusCode, 204);
assert.match(String(res.headers["set-cookie"]), /Max-Age=0/);

// A malformed side must be rejected before it can alias to and remove a call.
const priorFlag = process.env.PRIVATE_DATA_ENABLED;
const priorSecret = process.env.SESSION_SECRET;
try {
  process.env.PRIVATE_DATA_ENABLED = "1";
  process.env.SESSION_SECRET = "offline-api-smoke-secret";
  const token = await signSession({ sub: "owner", tr: true, tp: true });
  res = mockResponse();
  await watchlistHandler({
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
    body: { action: "remove", symbol: "AAPL", side: "garbage" },
  }, res);
  assert.equal(res.statusCode, 400);

  // The Owner trade-log upload: signed-out and claim-less sessions are denied,
  // and a cross-origin POST is refused before anything is parsed or stored.
  res = mockResponse();
  await authHandler({ query: { action: "picks-fills" }, method: "GET", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 401);
  const partial = await signSession({ sub: "owner", tr: true });
  res = mockResponse();
  await authHandler({ query: { action: "picks-fills" }, method: "GET", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${partial}` } }, res);
  assert.equal(res.statusCode, 401);
  res = mockResponse();
  await authHandler({
    query: { action: "picks-fills" }, method: "POST",
    headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://evil.test", cookie: `${SESSION_COOKIE}=${token}` },
    body: { csv: "trade_id\nX-1" },
  }, res);
  assert.equal(res.statusCode, 403);
  res = mockResponse();
  await authHandler({
    query: { action: "picks-fills" }, method: "POST",
    headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", cookie: `${SESSION_COOKIE}=${token}` },
    body: { csv: "" },
  }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.headers["cache-control"], "private, no-store");
  // A took / skipped mark is validated before anything is read or stored.
  for (const mark of [{ trade_id: "not an id", took: true }, { trade_id: "NVDA-C-11/06/26-11:03", took: false }, { trade_id: "NVDA-C-11/06/26-11:03", took: "yes" }]) {
    res = mockResponse();
    await authHandler({
      query: { action: "picks-fills" }, method: "POST",
      headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", cookie: `${SESSION_COOKIE}=${token}` },
      body: { mark },
    }, res);
    assert.equal(res.statusCode, 400);
  }
  // The Owner watchlist: same session rules; bad requests stop before the store.
  res = mockResponse();
  await authHandler({ query: { action: "owner-watchlist" }, method: "GET", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 401);
  res = mockResponse();
  await authHandler({ query: { action: "owner-watchlist" }, method: "GET", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${partial}` } }, res);
  assert.equal(res.statusCode, 401);
  res = mockResponse();
  await authHandler({
    query: { action: "owner-watchlist" }, method: "POST",
    headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://evil.test", cookie: `${SESSION_COOKIE}=${token}` },
    body: { op: "add", symbol: "AAPL" },
  }, res);
  assert.equal(res.statusCode, 403);
  for (const body of [{ op: "add", symbol: "not a ticker" }, { op: "drop", symbol: "AAPL" }, { op: "sync", local: "AAPL" }]) {
    res = mockResponse();
    await authHandler({
      query: { action: "owner-watchlist" }, method: "POST",
      headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", cookie: `${SESSION_COOKIE}=${token}` },
      body,
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.headers["cache-control"], "private, no-store");
  }
  // The Top Picks market mode: Owner session only, same-origin POST, and a
  // bad mode is refused before anything is read or stored.
  res = mockResponse();
  await authHandler({ query: { action: "top-picks-mode" }, method: "GET", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.headers["cache-control"], "private, no-store");
  res = mockResponse();
  await authHandler({ query: { action: "top-picks-mode" }, method: "GET", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${partial}` } }, res);
  assert.equal(res.statusCode, 401);
  res = mockResponse();
  await authHandler({ query: { action: "top-picks-mode" }, method: "DELETE", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${token}` } }, res);
  assert.equal(res.statusCode, 405);
  res = mockResponse();
  await authHandler({
    query: { action: "top-picks-mode" }, method: "POST",
    headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://evil.test", cookie: `${SESSION_COOKIE}=${token}` },
    body: { mode: "pause" },
  }, res);
  assert.equal(res.statusCode, 403);
  for (const body of [{ mode: "sell-everything" }, { mode: "" }, {}, null]) {
    res = mockResponse();
    await authHandler({
      query: { action: "top-picks-mode" }, method: "POST",
      headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", cookie: `${SESSION_COOKIE}=${token}` },
      body,
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.headers["cache-control"], "private, no-store");
  }
  // The Owner controls (Stop new trades, Avoid, Watch, catalysts, the risk
  // dial): Owner session only, same-origin POST, a bad or unconfirmed change
  // is refused before anything is read or stored.
  res = mockResponse();
  await authHandler({ query: { action: "owner-controls" }, method: "GET", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.headers["cache-control"], "private, no-store");
  res = mockResponse();
  await authHandler({ query: { action: "owner-controls" }, method: "GET", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${partial}` } }, res);
  assert.equal(res.statusCode, 401);
  res = mockResponse();
  await authHandler({ query: { action: "owner-controls" }, method: "DELETE", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${token}` } }, res);
  assert.equal(res.statusCode, 405);
  res = mockResponse();
  await authHandler({
    query: { action: "owner-controls" }, method: "POST",
    headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://evil.test", cookie: `${SESSION_COOKIE}=${token}` },
    body: { act: "stop", confirm: true },
  }, res);
  assert.equal(res.statusCode, 403);
  for (const body of [{ act: "sell-everything" }, { act: "avoid", sym: "not a ticker" }, { act: "stop" }, { act: "dial", level: "riskier" }, {}, null]) {
    res = mockResponse();
    await authHandler({
      query: { action: "owner-controls" }, method: "POST",
      headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", cookie: `${SESSION_COOKIE}=${token}` },
      body,
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.headers["cache-control"], "private, no-store");
    if (body?.act === "stop") assert.equal(res.body?.confirm, "stop");
  }
  // The self-tuning control (Owner Lab, Loop tab): Owner session only,
  // same-origin POST, and a bad action is refused before anything is read.
  res = mockResponse();
  await authHandler({ query: { action: "picks-loop" }, method: "GET", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.headers["cache-control"], "private, no-store");
  res = mockResponse();
  await authHandler({ query: { action: "picks-loop" }, method: "GET", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${partial}` } }, res);
  assert.equal(res.statusCode, 401);
  res = mockResponse();
  await authHandler({ query: { action: "picks-loop" }, method: "DELETE", headers: { host: "example.test", cookie: `${SESSION_COOKIE}=${token}` } }, res);
  assert.equal(res.statusCode, 405);
  res = mockResponse();
  await authHandler({
    query: { action: "picks-loop" }, method: "POST",
    headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://evil.test", cookie: `${SESSION_COOKIE}=${token}` },
    body: { act: "approve", target: "ev-gate" },
  }, res);
  assert.equal(res.statusCode, 403);
  for (const body of [{ act: "sell" }, { act: "approve" }, { act: "approve", target: "mute:../x" }, { act: "approve", target: "bar:9" }, { act: "restore", version: -1 }, { act: "restore" }, {}, null]) {
    res = mockResponse();
    await authHandler({
      query: { action: "picks-loop" }, method: "POST",
      headers: { host: "example.test", "x-forwarded-proto": "https", origin: "https://example.test", cookie: `${SESSION_COOKIE}=${token}` },
      body,
    }, res);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
    assert.equal(res.headers["cache-control"], "private, no-store");
  }
  // Calendar subscribe: GET/HEAD only; a forged Owner link is a plain 404
  // (before anything is read), and the route is off with the store flag.
  res = mockResponse();
  await authHandler({ query: { action: "calendar-ics", s: "AAPL" }, method: "POST", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 405);
  for (const o of ["0123456789abcdef01234567.0123456789abcdef0123456789abcdef", "not-a-token", "../owner"]) {
    res = mockResponse();
    await authHandler({ query: { action: "calendar-ics", o }, method: "GET", headers: { host: "example.test" } }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(res.headers["cache-control"], "no-store");
  }
  // A genuine Owner link passes the check and reaches the store (no store
  // here, so it ends at 502 rather than the forged-link 404).
  const icsKey = "0123456789abcdef01234567";
  const icsToken = icsKey + "." + createHmac("sha256", process.env.SESSION_SECRET).update("calendar-ics:" + icsKey).digest("hex").slice(0, 32);
  res = mockResponse();
  await authHandler({ query: { action: "calendar-ics", o: icsToken }, method: "GET", headers: { host: "example.test" } }, res);
  assert.notEqual(res.statusCode, 404);
  process.env.PRIVATE_DATA_ENABLED = "0";
  res = mockResponse();
  await authHandler({ query: { action: "calendar-ics", s: "AAPL" }, method: "GET", headers: { host: "example.test" } }, res);
  assert.equal(res.statusCode, 404);
  process.env.PRIVATE_DATA_ENABLED = "1";
} finally {
  if (priorFlag == null) delete process.env.PRIVATE_DATA_ENABLED;
  else process.env.PRIVATE_DATA_ENABLED = priorFlag;
  if (priorSecret == null) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = priorSecret;
}

// The private picks feed (text and ?format=json) stays a 404 without the
// right key, before anything is read.
{
  const saved = { key: process.env.PICKS_FEED_KEY, flag: process.env.PRIVATE_DATA_ENABLED };
  try {
    process.env.PRIVATE_DATA_ENABLED = "1";
    process.env.PICKS_FEED_KEY = "k".repeat(32);
    for (const query of [{}, { key: "wrong" }, { key: "k".repeat(31) }, { key: ["k".repeat(32)] }]) {
      for (const format of [undefined, "json"]) {
        const r = mockResponse();
        await authHandler({ query: { action: "picks-feed", ...query, ...(format ? { format } : {}) }, method: "GET", headers: { host: "example.test" } }, r);
        assert.equal(r.statusCode, 404, JSON.stringify(query) + " " + format);
        assert.equal(r.headers["cache-control"], "private, no-store");
      }
    }
    process.env.PICKS_FEED_KEY = "short";
    const r = mockResponse();
    await authHandler({ query: { action: "picks-feed", key: "short", format: "json" }, method: "GET", headers: { host: "example.test" } }, r);
    assert.equal(r.statusCode, 404, "a key under 24 characters keeps the feed off");
  } finally {
    if (saved.key === undefined) delete process.env.PICKS_FEED_KEY; else process.env.PICKS_FEED_KEY = saved.key;
    if (saved.flag === undefined) delete process.env.PRIVATE_DATA_ENABLED; else process.env.PRIVATE_DATA_ENABLED = saved.flag;
  }
}

// Root output deployments must explicitly exclude local secrets/private data.
const vercelIgnore = await readFile(new URL("../.vercelignore", import.meta.url), "utf8");
for (const pattern of ["/data/", "/r2.env", "*.env", ".env*", "/ai-health.json", "/data-health.json", "/.codex/"]) {
  assert.ok(vercelIgnore.split(/\r?\n/).includes(pattern), `.vercelignore missing ${pattern}`);
}

// Request-time files saved from the site are read, changed and written under
// a store lease (2026-11-26): the trade log (marks, notes, uploads) and the
// shared Top Picks watchlist, like every other Owner write.
{
  const authSrc = await readFile(new URL("../api/auth/[action].js", import.meta.url), "utf8");
  const fillsFn = authSrc.slice(authSrc.indexOf("async function picksFills("), authSrc.indexOf("// --- Owner watchlist"));
  assert.match(fillsFn, /store\.withLease\("picks-fills", save\)/);
  assert.equal((fillsFn.match(/store\.put\(FILLS_KEY/g) || []).length, 1, "the trade log has one write, inside the lease");
  assert.match(fillsFn, /const save = async \(guard\) => \{\s*const out = change\(await readPrev\(\)\);\s*if \(guard\) guard\(\);/);
  const wlSrc = await readFile(new URL("../api/watchlist.js", import.meta.url), "utf8");
  assert.match(wlSrc, /store\.withLease\("picks-watchlist", save\)/);
  assert.equal((wlSrc.match(/store\.put\(KEY/g) || []).length, 1, "the watchlist has one write, inside the lease");
  assert.match(wlSrc, /if \(guard\) guard\(\);\s*await store\.put\(KEY/);
}

const buildSource = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
assert.ok(buildSource.includes("fetchTwoYearFromTreasury(),"), "build must source the primary 2Y leg from Treasury");
assert.ok(!buildSource.includes('fetchLeg("2YY=F"'), "build must not substitute a 2Y yield future for the cash CMT");

// Sequential upstream deadlines must fit inside the configured function cap.
const fedSource = await readFile(new URL("../api/fed-rate.js", import.meta.url), "utf8");
const nyMs = Number(fedSource.match(/NYFED_TIMEOUT_MS\s*=\s*(\d+)/)?.[1]);
const fredMs = Number(fedSource.match(/FRED_TIMEOUT_MS\s*=\s*(\d+)/)?.[1]);
const vercelConfig = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
const fedBudgetMs = Number(vercelConfig.functions["api/fed-rate.js"].maxDuration) * 1000;
assert.ok(nyMs > 0 && fredMs > 0 && nyMs + fredMs + 3000 <= fedBudgetMs);

console.log("api smoke test passed");
