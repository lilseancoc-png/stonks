// scripts/tastytrade-smoke.mjs — offline checks for lib/tastytrade.mjs and the
// places that read it (2026-12-10): credentials, symbols, the metrics file,
// the engines' and Top Picks' feeds, the grader line, the live option quote
// fetcher with its Yahoo fallback, the Webull mirror's quote labels, the MCP
// tool, and that nothing leaks a credential. No network: every call goes to
// a fake fetch. Run: node scripts/tastytrade-smoke.mjs
import assert from "node:assert/strict";
import {
  parseTastyCredentials, createTastyClient, clearTastyTokenCache, tastyOptionSymbol, expiryFromSec, toTastySymbol,
  normalizeMetric, normalizeQuote, sessionOf, refreshTastyMetrics, tastyOffPayload, tastyIvFeed, tastyEarningsMap,
  chainsWithTastyEarnings, tastyChecks, tastyGraderLine, makeTastyContractFetcher, liveContractFetcher, tastyEnabled,
  TASTY_METRICS_KEY, TASTY_UA, TASTY_THIN_IV_HISTORY, ivMismatchOf, tastyShadowLog, tastyShadowSummary, TASTY_SHADOW_FIELDS,
} from "../lib/tastytrade.mjs";
import { makeQuoteFn } from "../lib/webull-mirror.mjs";
import { brokerTools } from "../lib/mcp/broker-tools.mjs";
import { liveSourceTracker } from "../lib/mcp/position-tools.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { SOURCES, assessSource } from "../lib/source-health.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";

let passed = 0;
const ok = async (name, fn) => {
  try { await fn(); passed++; }
  catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; }
};

// Made-up credentials in the real shapes (never real values).
const CID = "11111111-2222-4333-8444-555555555555";
const SECRET = "s".repeat(20) + "SECRETVALUE1234567890";
const REFRESH = "eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJlLXRlc3QtdmFsdWU";
const ACCESS = "eyJhbGciOiJIUzI1NiJ9.eyJhY2Nlc3MiOiJ0b2tlbiJ9.YWNjZXNzLXNpZ25hdHVyZQ";
const COMBINED = `TASTYTRADE_CLIENT_ID=${CID}\nTASTYTRADE_CLIENT_SECRET=${SECRET}\nTASTYTRADE_REFRESH_TOKEN=${REFRESH}\n`;
const env = { TASTYTRADE_API_KEY: COMBINED };

// A /market-metrics row as tastytrade sent it in the 2026-12-10 test run
// (values from that run's log: AAPL).
const AAPL_METRIC = {
  symbol: "AAPL", "implied-volatility-index": "0.2755", "implied-volatility-index-5-day-change": "-0.0102",
  "implied-volatility-index-rank": "0.5119", "implied-volatility-percentile": "0.4293", "implied-volatility-index-rank-source": "tw",
  "implied-volatility-updated-at": "2026-12-10T21:00:00.000Z", "updated-at": "2026-12-10T21:00:05.000Z",
  "historical-volatility-30-day": "19.03", "historical-volatility-60-day": "21.5", "historical-volatility-90-day": "22.1",
  beta: "1.12", "corr-spy-3month": "0.71", "borrow-rate": "0.0", lendability: "Easy To Borrow", "liquidity-rating": 4, "liquidity-rank": "0.12",
  earnings: { "expected-report-date": "2027-01-29", "time-of-day": "AMC" },
  "dividend-yield": "0.0042", "dividend-ex-date": "2026-11-10", "price-earnings-ratio": "35.2", "earnings-per-share": "7.4",
  "option-expiration-implied-volatilities": [
    { "expiration-date": "2026-12-19", "implied-volatility": "0.251", "option-chain-type": "Standard", "settlement-type": "PM" },
    { "expiration-date": "2026-12-12", "implied-volatility": "0.31", "option-chain-type": "Standard", "settlement-type": "PM" },
    { "expiration-date": "2026-12-19", "implied-volatility": "0.4", "option-chain-type": "Non-standard", "settlement-type": "PM" },
    { "expiration-date": "2027-01-16", "implied-volatility": "0.27", "option-chain-type": "Standard", "settlement-type": "AM" },
  ],
};
const HYG_METRIC = { symbol: "HYG", "implied-volatility-index": "0.06", "implied-volatility-index-rank": "0.9", "implied-volatility-percentile": "0.95", "historical-volatility-30-day": "3.54", "updated-at": "2026-12-10T21:00:00.000Z" };

// A fake tastytrade: counts calls, checks headers, answers per path.
function fakeTasty({ tokenStatus = 200, metrics = [AAPL_METRIC, HYG_METRIC], quotes = null, quoteStatus = 200, expireFirst = false } = {}) {
  const calls = [];
  let served401 = false;
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ path: u.pathname, search: u.search, headers, body: init.body || null });
    assert.equal(headers["user-agent"], TASTY_UA, "every call sends the product/version User-Agent");
    const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) });
    if (u.pathname === "/oauth/token") {
      const b = JSON.parse(init.body);
      assert.equal(b.grant_type, "refresh_token");
      assert.equal(b.refresh_token, REFRESH);
      assert.equal(b.client_secret, SECRET);
      return tokenStatus === 200 ? reply(200, { access_token: ACCESS, expires_in: 900, token_type: "Bearer" }) : reply(tokenStatus, { error: "invalid_grant", error_description: `bad grant ${REFRESH} ${SECRET}` });
    }
    assert.equal(headers.authorization, `Bearer ${ACCESS}`);
    if (expireFirst && !served401) { served401 = true; return reply(401, { error: { message: "expired" } }); }
    if (u.pathname === "/market-metrics") {
      const want = (u.searchParams.get("symbols") || "").split(",");
      return reply(200, { data: { items: metrics.filter((m) => want.includes(m.symbol)) } });
    }
    if (u.pathname === "/market-data/by-type") {
      if (quoteStatus !== 200) return reply(quoteStatus, { error: { message: `down ${ACCESS}` } });
      const eq = (u.searchParams.get("equity") || "").split(",").filter(Boolean);
      const op = (u.searchParams.get("equity-option") || "").split(",").filter(Boolean);
      const items = (typeof quotes === "function" ? quotes() : quotes || []).filter((q) => eq.includes(q.symbol) || op.includes(q.symbol));
      return reply(200, { data: { items } });
    }
    return reply(404, { error: { message: "no route" } });
  };
  return { fetchImpl, calls };
}

await ok("credentials: one combined secret of name=value lines, JSON, separate variables; never partial", () => {
  assert.deepEqual(parseTastyCredentials(env), { clientId: CID, clientSecret: SECRET, refreshToken: REFRESH });
  assert.deepEqual(parseTastyCredentials({ TASTYTRADE_API_KEY: JSON.stringify({ client_id: CID, client_secret: SECRET, refresh_token: REFRESH }) }), { clientId: CID, clientSecret: SECRET, refreshToken: REFRESH });
  assert.deepEqual(parseTastyCredentials({ TASTYTRADE_CLIENT_SECRET: SECRET, TASTYTRADE_REFRESH_TOKEN: REFRESH }), { clientId: null, clientSecret: SECRET, refreshToken: REFRESH });
  assert.deepEqual(parseTastyCredentials({ TASTYTRADE_API_KEY: `${CID}\n${SECRET}\n${REFRESH}` }), { clientId: CID, clientSecret: SECRET, refreshToken: REFRESH });
  assert.equal(parseTastyCredentials({}), null);
  assert.equal(parseTastyCredentials({ TASTYTRADE_API_KEY: `TASTYTRADE_CLIENT_ID=${CID}` }), null);
  assert.equal(tastyEnabled({}), true);
  assert.equal(tastyEnabled({ TASTYTRADE: "0" }), false);
});

await ok("symbols: OCC option symbols padded to six, expiry from Yahoo's seconds", () => {
  assert.equal(tastyOptionSymbol("AAPL", "2026-12-18", "call", 310), "AAPL  261218C00310000");
  assert.equal(tastyOptionSymbol("SPY", "2026-12-18", "put", 590.5), "SPY   261218P00590500");
  assert.equal(tastyOptionSymbol("GOOGL", "2027-01-15", "CALL", 172.5), "GOOGL 270115C00172500");
  assert.equal(tastyOptionSymbol("AAPL", "2026-12-18", "call", 0), null);
  assert.equal(tastyOptionSymbol("AAPL", "12/18/2026", "call", 310), null);
  assert.equal(tastyOptionSymbol("TOOLONGX", "2026-12-18", "call", 310), null);
  assert.equal(expiryFromSec(Date.UTC(2026, 11, 18) / 1000), "2026-12-18");
  assert.equal(toTastySymbol("brk.b"), "BRK/B");
  assert.equal(toTastySymbol("AAPL"), "AAPL");
  assert.equal(toTastySymbol("bad sym"), null);
});

await ok("normalizers: ranks 0-100, realized vol as a decimal, standard PM expiries only, report time", () => {
  const r = normalizeMetric(AAPL_METRIC);
  assert.equal(r.symbol, "AAPL");
  assert.equal(r.ivr, 51.2);
  assert.equal(r.ivp, 42.9);
  assert.equal(r.iv, 0.2755);
  assert.equal(r.hv30, 0.1903);
  assert.equal(r.ivHv, 0.0852);
  assert.equal(r.borrow, 0, "a zero borrow rate is kept, not dropped");
  assert.deepEqual(r.earn, { date: "2027-01-29", session: "PM" });
  assert.deepEqual(r.term, [{ exp: "2026-12-12", iv: 0.31 }, { exp: "2026-12-19", iv: 0.251 }]);
  assert.equal(normalizeMetric(HYG_METRIC).hv30, 0.0354);
  assert.equal(normalizeMetric(HYG_METRIC).earn, undefined, "fields with no value are left out");
  assert.equal(normalizeMetric({}), null);
  assert.equal(sessionOf("BMO"), "AM"); assert.equal(sessionOf("AMC"), "PM"); assert.equal(sessionOf(""), "TBD"); assert.equal(sessionOf(null), "TBD");
  const q = normalizeQuote({ symbol: "AAPL  261218C00310000", "instrument-type": "Equity Option", bid: "4.1", ask: "4.3", volatility: "0.27", delta: "0.42", "open-interest": 1200, "updated-at": "2026-12-10T20:59:00Z" });
  assert.equal(q.option, true); assert.equal(q.bid, 4.1); assert.equal(q.iv, 0.27); assert.equal(q.oi, 1200);
  assert.equal(normalizeQuote({ symbol: "AAPL", "instrument-type": "Equity", bid: "250", ask: "250.1" }).option, false);
});

await ok("client: one token exchange, Bearer calls, a 401 re-exchanges once", async () => {
  clearTastyTokenCache();
  const f = fakeTasty({ expireFirst: true });
  const c = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: f.fetchImpl, env: {} });
  const out = await c.marketMetrics(["AAPL", "HYG"]);
  assert.deepEqual(Object.keys(out.rows).sort(), ["AAPL", "HYG"]);
  assert.equal(f.calls.filter((x) => x.path === "/oauth/token").length, 2, "the 401 forced one fresh exchange");
  const again = await c.marketMetrics(["AAPL"]);
  assert.ok(again.rows.AAPL);
  assert.equal(f.calls.filter((x) => x.path === "/oauth/token").length, 2, "the token is reused while it lives");
});

await ok("client: a failed login stops the client and its errors carry no credential", async () => {
  clearTastyTokenCache();
  const f = fakeTasty({ tokenStatus: 401 });
  const c = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: f.fetchImpl, env: {} });
  const out = await c.marketMetrics(["AAPL", "HYG"]);
  assert.deepEqual(out.rows, {});
  assert.equal(c.ready, false);
  const text = JSON.stringify([out.errors, c.stats]);
  for (const secret of [SECRET, REFRESH, ACCESS, CID]) assert.ok(!text.includes(secret), "no credential in errors or stats");
  assert.equal(f.calls.length, 1, "no metrics call after the failed login");
});

await ok("metrics file: fresh rows, carried rows within five days, coverage and the off file", async () => {
  clearTastyTokenCache();
  const nowMs = Date.parse("2026-12-10T21:30:00Z");
  const f = fakeTasty();
  const out = await refreshTastyMetrics({ symbols: ["AAPL", "HYG", "ZS"], env, nowMs, fetchImpl: f.fetchImpl });
  assert.equal(out.payload.coverage.fresh, 2);
  assert.equal(out.payload.coverage.of, 3);
  assert.equal(out.payload.coverage.status, "partial");
  assert.equal(out.payload.rows.AAPL.stale, false);
  assert.equal(out.payload.rows.ZS, undefined);
  // A failed login: rows up to five days old are carried, marked stale.
  clearTastyTokenCache();
  const prior = { rows: { AAPL: { ...out.payload.rows.AAPL }, ZS: { symbol: "ZS", ivp: 50, asOf: "2026-12-01T21:00:00Z" } } };
  const bad = await refreshTastyMetrics({ symbols: ["AAPL", "ZS"], prior, env, nowMs: nowMs + 86_400_000, fetchImpl: fakeTasty({ tokenStatus: 400 }).fetchImpl });
  assert.equal(bad.payload.rows.AAPL.stale, true);
  assert.equal(bad.payload.rows.ZS, undefined, "a row over five days old is dropped");
  assert.equal(bad.payload.coverage.status, "none");
  assert.ok(bad.payload.error && !bad.payload.error.includes(SECRET) && !bad.payload.error.includes(REFRESH));
  const none = await refreshTastyMetrics({ symbols: ["AAPL"], env: {}, nowMs });
  assert.match(none.payload.error, /no tastytrade credentials/);
  assert.equal(tastyOffPayload(nowMs).off, true);
  assert.deepEqual(tastyOffPayload(nowMs).rows, {});
});

await ok("engines feed: IV only for fresh rows whose own history is short", () => {
  const payload = { rows: { AAPL: { ivp: 42.9, iv: 0.27, hv30: 0.19 }, HYG: { ivp: 95, iv: 0.06, hv30: 0.035 }, ZS: { ivp: 70, stale: true }, BA: { iv: 0.3 } } };
  const own = { AAPL: { n: 300 }, HYG: { n: 7 } };
  const feed = tastyIvFeed(payload, ["AAPL", "HYG", "ZS", "BA", "DIS"], (s) => own[s] || null);
  assert.deepEqual(Object.keys(feed), ["HYG"]);
  assert.deepEqual(feed.HYG, { pctile: 95, iv: 0.06, hv30: 0.035, ownN: 7 });
  assert.equal(TASTY_THIN_IV_HISTORY, 60);
});

await ok("earnings: backup dates and report times on a copy, past dates and funds skipped", () => {
  const today = "2026-12-10";
  const payload = { rows: {
    AAA: { earn: { date: "2026-12-16", session: "PM" } },   // no main date: filled
    BBB: { earn: { date: "2027-01-29", session: "AM" } },   // same day, main time TBD: time filled
    CCC: { earn: { date: "2027-02-10", session: "PM" } },   // main 2027-01-28: disagree
    DDD: { earn: { date: "2026-11-02", session: "PM" } },   // past: dropped
    SPY: { earn: { date: "2026-12-20", session: "AM" } },   // fund: skipped
    EEE: { earn: { date: "2027-01-29", session: "AM" } },   // main time known: kept
  } };
  const chains = {
    AAA: { fundamentals: {} },
    BBB: { fundamentals: { nextEarningsDate: "2027-01-29", nextEarningsSession: "TBD" } },
    CCC: { fundamentals: { nextEarningsDate: "2027-01-28", nextEarningsSession: "PM" } },
    DDD: { fundamentals: {} },
    SPY: { fundamentals: {} },
    EEE: { fundamentals: { nextEarningsDate: "2027-01-29", nextEarningsSession: "PM" } },
  };
  const before = JSON.stringify(chains);
  const isEtf = (s) => s === "SPY";
  const out = chainsWithTastyEarnings(chains, payload, today, { isEtf });
  assert.equal(JSON.stringify(chains), before, "the shared chains are never changed");
  assert.equal(out.chains.AAA.fundamentals.nextEarningsDate, "2026-12-16");
  assert.equal(out.chains.AAA.fundamentals.nextEarningsSession, "PM");
  assert.equal(out.chains.AAA.fundamentals.nextEarningsSource, "tastytrade-backup");
  assert.equal(out.chains.BBB.fundamentals.nextEarningsSession, "AM");
  assert.equal(out.chains.EEE.fundamentals.nextEarningsSession, "PM", "a known time is never replaced");
  assert.equal(out.chains.DDD, chains.DDD);
  assert.deepEqual(out.filled.map((x) => x.symbol), ["AAA"]);
  assert.deepEqual(out.sessions.map((x) => x.symbol), ["BBB"]);
  assert.deepEqual(out.disagree, [{ symbol: "CCC", main: "2027-01-28", tasty: "2027-02-10", days: 13 }]);
  assert.deepEqual(tastyEarningsMap(payload, today, { isEtf }), { AAA: { date: "2026-12-16", session: "PM" }, BBB: { date: "2027-01-29", session: "AM" }, CCC: { date: "2027-02-10", session: "PM" }, EEE: { date: "2027-01-29", session: "AM" } });
  const ck = tastyChecks({ rows: { ...payload.rows, HYG: { ivp: 95, ivr: 90 } } }, chains, today, { isEtf, ownOf: (s) => (s === "HYG" ? { n: 7, pctile: 80 } : null) });
  assert.deepEqual(ck.thinIv, [{ symbol: "HYG", ownN: 7, ownPctile: 80, ivp: 95, ivr: 90 }]);
});

// 2026-12-13 check: tastytrade lists the expiry that settles today, and a
// 1970-01-01 ex-dividend date when a name has none.
await ok("normalizers: drop the expiry that settles today and a 1970 date", () => {
  const sameDay = normalizeMetric({ ...AAPL_METRIC, "updated-at": "2026-12-12T15:00:00.000Z", "dividend-ex-date": "1970-01-01" });
  assert.deepEqual(sameDay.term, [{ exp: "2026-12-19", iv: 0.251 }], "the 12-12 expiry is gone on 12-12 (ET)");
  assert.equal(sameDay.exDiv, undefined, "1970-01-01 means no date");
  const late = normalizeMetric({ ...AAPL_METRIC, "updated-at": "2026-12-12T03:00:00.000Z" });
  assert.equal(late.term[0].exp, "2026-12-12", "11 PM ET on 12-11 is still 12-11 in New York");
  assert.deepEqual(normalizeMetric(AAPL_METRIC, { todayEt: "2026-12-12" }).term.map((t) => t.exp), ["2026-12-19"], "an explicit today wins");
  const line = tastyGraderLine(normalizeMetric(AAPL_METRIC), "2026-12-12");
  assert.ok(line && !/12-12/.test(line), "the grader line skips an expiry that has settled (one expiry left, so no term list)");
});

await ok("IV check: our IV far from tastytrade's is listed, a normal gap is not", () => {
  assert.equal(ivMismatchOf({ iv: 0.30, asOf: "2026-12-10" }, { iv: 0.28 }, "2026-12-10"), null, "a small gap");
  assert.equal(ivMismatchOf({ iv: 0.10, asOf: "2026-12-10" }, { iv: 0.18 }, "2026-12-10"), null, "1.8x but under 15 points (a calm fund)");
  assert.deepEqual(ivMismatchOf({ iv: 0.93, asOf: "2026-12-10" }, { iv: 0.41 }, "2026-12-10"), { own: 0.93, tasty: 0.41, ratio: 2.27, high: "own" });
  assert.equal(ivMismatchOf({ iv: 0.93, asOf: "2026-12-09" }, { iv: 0.41 }, "2026-12-10"), null, "our read from another day is not compared");
  assert.equal(ivMismatchOf({ iv: 0.93 }, { iv: 0.41, stale: true }, "2026-12-10"), null, "a stale tastytrade row is not compared");
  assert.equal(ivMismatchOf({ iv: 0.93, asOf: "2026-12-10" }, { iv: 0.41, ivAsOf: "2026-12-09T21:00:00Z" }, "2026-12-10"), null, "tastytrade's IV from the prior session is not compared");
  assert.ok(ivMismatchOf({ iv: 0.93, asOf: "2026-12-10" }, { iv: 0.41, ivAsOf: "2026-12-10T15:00:00Z" }, "2026-12-10"), "same ET day on both sides");
  const ck = tastyChecks({ rows: { AAA: { iv: 0.41, ivp: 50 }, BBB: { iv: 0.30, ivp: 40 } } }, {}, "2026-12-10", { ownOf: (s) => (s === "AAA" ? { n: 200, pctile: 90, iv: 0.93, asOf: "2026-12-10" } : { n: 200, pctile: 40, iv: 0.31, asOf: "2026-12-10" }) });
  assert.deepEqual(ck.ivMismatch.map((m) => m.symbol), ["AAA"]);
});

await ok("side-by-side log: one entry per ET day, carried forward, capped, summarized", () => {
  const payload = { rows: { AAA: { iv: 0.41, ivp: 50 }, BBB: { iv: 0.30, ivp: 20, stale: true }, CCC: { iv: 0.2, ivp: 80 } } };
  const ownOf = (s) => ({ AAA: { n: 200, pctile: 90, iv: 0.45 }, CCC: { n: 12, pctile: 30, iv: 0.21 } })[s] || null;
  const d1 = tastyShadowLog(null, payload, "2026-12-10", ownOf);
  assert.deepEqual(d1.fields, TASTY_SHADOW_FIELDS);
  assert.deepEqual(d1.days, [{ date: "2026-12-10", names: { AAA: [0.45, 90, 0.41, 50, 200, 0], CCC: [0.21, 30, 0.2, 80, 12, 1] } }], "stale rows are left out; CCC's engines read tastytrade");
  assert.equal(tastyShadowLog(null, payload, "2026-12-10", ownOf, { enginesRead: false }).days[0].names.CCC[5], 0, "with the engines' tastytrade read off, nothing reads as used");
  const again = tastyShadowLog(d1, { rows: { AAA: { iv: 0.5, ivp: 60 } } }, "2026-12-10", ownOf);
  assert.equal(again.days.length, 1, "a later build the same day replaces the entry");
  assert.equal(again.days[0].names.AAA[2], 0.5);
  let log = d1;
  for (let d = 11; d <= 30; d++) log = tastyShadowLog(log, payload, `2026-12-${d}`, ownOf, { keep: 5 });
  assert.deepEqual(log.days.map((x) => x.date), ["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30"]);
  assert.deepEqual(tastyShadowLog({ fields: ["old"], days: [{ date: "2026-12-01", names: {} }] }, payload, "2026-12-10", ownOf).days.map((x) => x.date), ["2026-12-10"], "an old shape is started over");
  const sum = tastyShadowSummary(d1);
  assert.deepEqual(sum, { days: 1, from: "2026-12-10", to: "2026-12-10", nameDays: 2, medianIvGapPts: 2.5, pctilePairs: 2, pctileFarApart: 2, engineReadTasty: 1 });
  assert.equal(tastyShadowSummary(null), null);
});

await ok("grader line: facts in words, nothing for a stale or missing row", () => {
  const line = tastyGraderLine(normalizeMetric(AAPL_METRIC), "2026-12-10");
  assert.match(line, /^IV 27\.6% \(rank 51, percentile 43 of the past year\); 30-day realized 19\.0% \(IV \+8\.5 pts over it\); IV by expiry 12-12 31%, 12-19 25%; beta 1\.12; next report 2027-01-29 after the close$/);
  assert.ok(!/undefined|NaN|null/.test(line));
  assert.equal(tastyGraderLine({ ...normalizeMetric(AAPL_METRIC), stale: true }, "2026-12-10"), null);
  assert.equal(tastyGraderLine(null, "2026-12-10"), null);
});

const NOW = Date.parse("2026-12-10T19:00:00Z");
const EXP = Date.UTC(2026, 11, 18) / 1000;
const OPT = "AAPL  261218C00310000", OPT2 = "AAPL  261218C00320000";
const yahooRow = (symbol, expirySec, side, strike) => ({ s: strike, b: 1, a: 1.2, l: 1.1, iv: 0.3, oi: 10, v: 5, spot: 250, marketState: "REGULAR", yahoo: true });
const liveQuotes = (over = {}) => [
  { symbol: OPT, "instrument-type": "Equity Option", bid: "4.10", ask: "4.30", last: "4.2", volatility: "0.27", delta: "0.42", "open-interest": 1200, volume: 300, "updated-at": "2026-12-10T18:59:30Z", ...(over[OPT] || {}) },
  { symbol: OPT2, "instrument-type": "Equity Option", bid: "2.00", ask: "2.10", "updated-at": "2026-12-10T18:59:00Z", ...(over[OPT2] || {}) },
  { symbol: "AAPL", "instrument-type": "Equity", bid: "250.00", ask: "250.10", "updated-at": "2026-12-10T18:59:59Z" },
];

await ok("live quotes: one call for contracts asked together, Yahoo-shaped rows with the source", async () => {
  clearTastyTokenCache();
  const f = fakeTasty({ quotes: liveQuotes() });
  const events = [];
  const client = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: f.fetchImpl, env: {}, now: () => NOW });
  const fetchContract = makeTastyContractFetcher({ client, yahoo: yahooRow, onEvent: (k) => events.push(k), now: () => NOW, sessionOf: () => ({ id: "core" }) });
  const [a, b] = await Promise.all([fetchContract("AAPL", EXP, "call", 310), fetchContract("AAPL", EXP, "call", 320)]);
  assert.equal(f.calls.filter((x) => x.path === "/market-data/by-type").length, 1, "both contracts in one call");
  assert.equal(a.source, "tastytrade"); assert.equal(a.b, 4.1); assert.equal(a.a, 4.3); assert.equal(a.s, 310);
  assert.equal(a.spot, 250.05); assert.equal(a.iv, 0.27); assert.equal(a.oi, 1200); assert.equal(a.delta, 0.42);
  assert.equal(a.marketState, "REGULAR");
  assert.equal(a.quoteAsOf, "2026-12-10T18:59:30.000Z");
  assert.equal(b.b, 2);
  assert.deepEqual(events, ["tasty", "tasty"]);
});

await ok("live quotes: one answer shared for a few seconds, then asked again (a later re-price never reuses an old quote)", async () => {
  clearTastyTokenCache();
  const f = fakeTasty({ quotes: liveQuotes() });
  let t = NOW;
  const client = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: f.fetchImpl, env: {}, now: () => t });
  const fc = makeTastyContractFetcher({ client, yahoo: yahooRow, now: () => t });
  const calls = () => f.calls.filter((x) => x.path === "/market-data/by-type").length;
  await Promise.all([fc("AAPL", EXP, "call", 310), fc("AAPL", EXP, "call", 310)]);
  assert.equal(calls(), 1, "the same contract twice in one tick: one call");
  t = NOW + 3_000; await fc("AAPL", EXP, "call", 310);
  assert.equal(calls(), 1, "within 5 seconds: the same answer");
  t = NOW + 9_000; const again = await fc("AAPL", EXP, "call", 310);
  assert.equal(calls(), 2, "later: asked again");
  assert.equal(again.source, "tastytrade");
});
await ok("live quotes: Yahoo when the quote is missing, stale, halted or crossed, or tastytrade is down", async () => {
  const cases = [
    ["missing", liveQuotes().filter((q) => q.symbol !== OPT)],
    ["stale", liveQuotes({ [OPT]: { "updated-at": "2026-12-10T17:00:00Z" } })],
    ["halted", liveQuotes({ [OPT]: { "is-trading-halted": true } })],
    ["book", liveQuotes({ [OPT]: { bid: "4.5", ask: "4.3" } })],
  ];
  for (const [why, quotes] of cases) {
    clearTastyTokenCache();
    const events = [];
    const client = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: fakeTasty({ quotes }).fetchImpl, env: {}, now: () => NOW });
    const row = await makeTastyContractFetcher({ client, yahoo: yahooRow, onEvent: (k) => events.push(k), now: () => NOW })("AAPL", EXP, "call", 310);
    assert.equal(row.yahoo, true, why);
    assert.deepEqual(events, [`fallback-${why}`], why);
    // The position check's quote_source reads the same events (2026-12-13).
    const src = liveSourceTracker();
    clearTastyTokenCache();
    const client2 = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: fakeTasty({ quotes }).fetchImpl, env: {}, now: () => NOW });
    await makeTastyContractFetcher({ client: client2, yahoo: yahooRow, onEvent: src.onEvent, now: () => NOW })("AAPL", EXP, "call", 310);
    const d = src.describe({ live: true, rowFrom: "live Yahoo" });
    assert.equal(d.priced_from, "live Yahoo", why);
    assert.match(d.tastytrade, /^tried; fell back because (?!of an unknown)/, why);
    assert.equal(src.tastyReads, 1, why);
  }
  {
    const used = liveSourceTracker(); used.onEvent("tasty");
    assert.deepEqual(used.describe({ rowFrom: "live tastytrade" }), { priced_from: "live tastytrade", tastytrade: "used" });
    const noLogin = liveSourceTracker(); noLogin.onEvent("fallback-no-login");
    assert.equal(noLogin.tastyReads, 0, "no quote read is counted when the login failed");
    assert.equal(noLogin.describe({ rowFrom: null }).priced_from, "none: no live quote and not in the saved chain");
    assert.equal(liveSourceTracker().describe({ live: false, rowFrom: "saved chain" }).priced_from, "saved chain (live: false)");
  }
  // Two failed calls in a row: tastytrade is skipped for the rest of the run.
  clearTastyTokenCache();
  const f = fakeTasty({ quoteStatus: 500, quotes: liveQuotes() });
  const events = [];
  const client = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: f.fetchImpl, env: {}, now: () => NOW });
  const fc = makeTastyContractFetcher({ client, yahoo: yahooRow, onEvent: (k) => events.push(k), now: () => NOW });
  await fc("AAPL", EXP, "call", 310); await fc("AAPL", EXP, "call", 320); await fc("AAPL", EXP, "put", 300);
  assert.deepEqual(events, ["fallback-missing", "fallback-missing", "fallback-down"]);
  assert.equal(f.calls.filter((x) => x.path === "/market-data/by-type").length, 2);
  assert.ok(!JSON.stringify(client.stats).includes(ACCESS), "the access token never reaches the stats");
  // No login at all.
  clearTastyTokenCache();
  const ev2 = [];
  const dead = createTastyClient({ creds: parseTastyCredentials(env), fetchImpl: fakeTasty({ tokenStatus: 401, quotes: liveQuotes() }).fetchImpl, env: {}, now: () => NOW });
  const fc2 = makeTastyContractFetcher({ client: dead, yahoo: yahooRow, onEvent: (k) => ev2.push(k), now: () => NOW });
  assert.equal((await fc2("AAPL", EXP, "call", 310)).yahoo, true);
  assert.equal((await fc2("AAPL", EXP, "call", 320)).yahoo, true);
  assert.deepEqual(ev2, ["fallback-missing", "fallback-no-login"]);
});

await ok("live fetcher: Yahoo alone with the switch off or no credentials", () => {
  assert.equal(liveContractFetcher({ env: { ...env, WEBULL_TASTY_QUOTES: "0" }, yahoo: yahooRow, switchKey: "WEBULL_TASTY_QUOTES" }).fetchContract, yahooRow);
  assert.equal(liveContractFetcher({ env: {}, yahoo: yahooRow }).fetchContract, yahooRow);
  assert.equal(liveContractFetcher({ env, yahoo: yahooRow, fetchImpl: fakeTasty().fetchImpl }).tasty, true);
});

await ok("Webull mirror: option quotes say where they came from", async () => {
  const leg = (strike, side) => ({ expirySec: EXP, type: "CALL", strike, side });
  const tasty = async (symbol, expirySec, side, strike) => ({ s: strike, b: strike === 310 ? 4.1 : 2, a: strike === 310 ? 4.3 : 2.1, spot: 250, source: "tastytrade", quoteAsOf: strike === 310 ? "2026-12-10T18:59:30.000Z" : "2026-12-10T18:59:00.000Z" });
  const mixed = async (symbol, expirySec, side, strike) => (strike === 310 ? tasty(symbol, expirySec, side, strike) : yahooRow(symbol, expirySec, side, strike));
  const single = await makeQuoteFn(tasty)({ symbol: "AAPL", legs: [leg(310, "BUY")] });
  assert.equal(single.source, "tastytrade option quote");
  assert.equal(single.quoteTimestampIso, "2026-12-10T18:59:30.000Z");
  const spread = await makeQuoteFn(tasty)({ symbol: "AAPL", structure: "debit-call-spread", legs: [leg(310, "BUY"), leg(320, "SELL")] });
  assert.equal(spread.source, "tastytrade synthetic net quote");
  assert.equal(spread.quoteTimestampIso, "2026-12-10T18:59:00.000Z", "the older leg's stamp");
  const mix = await makeQuoteFn(mixed)({ symbol: "AAPL", structure: "debit-call-spread", legs: [leg(310, "BUY"), leg(320, "SELL")] });
  assert.equal(mix.source, "tastytrade and Yahoo synthetic net quote");
  assert.equal(mix.quoteTimestampIso, null);
  const yahoo = await makeQuoteFn(yahooRow)({ symbol: "AAPL", legs: [leg(310, "BUY")] });
  assert.equal(yahoo.source, "Yahoo option quote", "Yahoo's label is unchanged");
});

await ok("MCP get_vol_metrics: Owner only, sorted rows in percent, the checks", async () => {
  class ToolError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
  const fail = (code, msg) => { throw new ToolError(code, msg); };
  const file = { asOfIso: "2026-12-10T21:00:05.000Z", coverage: { fresh: 2, of: 2, status: "ok" },
    rows: { AAPL: { ...normalizeMetric(AAPL_METRIC), stale: false }, HYG: { ...normalizeMetric(HYG_METRIC), stale: false } },
    checks: { thinIv: [{ symbol: "HYG", ownN: 7, ownPctile: 80, ivp: 95, ivr: 90 }], earningsFilled: [], earningsSessions: [{ symbol: "AAPL", date: "2027-01-29", session: "PM" }], earningsDisagree: [], ivMismatch: [{ symbol: "AAPL", own: 0.6, tasty: 0.2755, ratio: 2.18, high: "own" }] },
    shadow: { keep: 40, fields: TASTY_SHADOW_FIELDS, days: [{ date: "2026-12-10", names: { AAPL: [0.28, 60, 0.2755, 42.9, 140, 0] } }] },
    shadowSummary: { days: 1, from: "2026-12-10", to: "2026-12-10", nameDays: 1, medianIvGapPts: 0.5, pctilePairs: 1, pctileFarApart: 0, engineReadTasty: 0 } };
  const readKey = async (ctx, key) => { assert.equal(key, TASTY_METRICS_KEY); return { payload: file }; };
  const envelope = (ctx, o) => o;
  const [tool] = brokerTools({ fail, envelope, readKey, normSymbol: (s) => String(s).toUpperCase(), ToolError });
  assert.equal(tool.name, "get_vol_metrics");
  await assert.rejects(tool.run({ principal: { owner: false } }, {}), (e) => e.code === "FORBIDDEN");
  const out = await tool.run({ principal: { owner: true } }, { sort: "iv_rank" });
  assert.deepEqual(out.results.rows.map((r) => r.symbol), ["HYG", "AAPL"]);
  const aapl = out.results.rows[1];
  assert.equal(aapl.iv_pct, 27.6); assert.equal(aapl.hv30_pct, 19); assert.equal(aapl.iv_over_hv30_pts, 8.5);
  assert.deepEqual(aapl.next_report, { date: "2027-01-29", time: "after the close" });
  assert.equal(out.results.checks.thin_own_iv_history.names[0].tastytrade_percentile, 95);
  assert.equal(out.results.checks.earnings_times_filled[0].time, "after the close");
  assert.deepEqual(out.results.checks.own_iv_vs_tastytrade.names, [{ symbol: "AAPL", own_iv_pct: 60, tastytrade_iv_pct: 27.6, times_apart: 2.18, higher: "own" }]);
  assert.equal(out.results.side_by_side.summary.median_iv_gap_pts, 0.5);
  assert.equal(out.results.side_by_side.names, undefined, "daily rows only when names are asked for");
  const byName = await tool.run({ principal: { owner: true } }, { symbols: ["AAPL"] });
  assert.deepEqual(byName.results.side_by_side.names.AAPL, [{ date: "2026-12-10", own_iv_pct: 28, own_percentile: 60, tastytrade_iv_pct: 27.6, tastytrade_percentile: 42.9, own_sessions: 140, engines_read: "own" }]);
  const one = await tool.run({ principal: { owner: true } }, { symbols: ["aapl", "zzz"], checks: false });
  assert.deepEqual(one.results.rows.map((r) => r.symbol), ["AAPL"]);
  assert.ok(one.warnings.some((w) => w.startsWith("NOT_IN_FILE")));
  assert.equal(one.results.checks, undefined);
  // tastytrade keeps the last report date until the next is set: a past date is the last report, not the next (2026-12-11).
  const later = await tool.run({ principal: { owner: true }, now: () => Date.parse("2027-02-02T15:00:00Z") }, { symbols: ["AAPL"] });
  assert.equal(later.results.rows[0].next_report, null);
  assert.deepEqual(later.results.rows[0].last_report, { date: "2027-01-29", time: "after the close" });
  const sameDay = await tool.run({ principal: { owner: true }, now: () => Date.parse("2027-01-30T03:00:00Z") }, { symbols: ["AAPL"] });
  assert.equal(sameDay.results.rows[0].next_report?.date, "2027-01-29", "still the report day in New York");
  assert.equal(sameDay.results.rows[0].last_report, undefined);
});

await ok("wiring: Owner-only key read before the wipe, a data health row, six switches", () => {
  assert.equal(isPremiumKey(TASTY_METRICS_KEY), true, "broker data is Owner only");
  assert.ok(OPTIONAL_BAKE_KEYS.includes(TASTY_METRICS_KEY));
  const row = SOURCES.find((s) => s.id === "tastytrade");
  assert.ok(row && row.key === TASTY_METRICS_KEY);
  const nowMs = Date.parse("2026-12-10T21:30:00Z");
  const good = { asOfIso: "2026-12-10T21:00:00Z", coverage: { fresh: 2, of: 2, status: "ok" }, rows: { AAPL: { asOf: "2026-12-10T21:00:00Z", stale: false }, HYG: { asOf: "2026-12-10T21:00:00Z", stale: false } }, checks: { earningsFilled: [{ symbol: "X", date: "2027-02-01" }] } };
  assert.equal(assessSource(row, good, nowMs).state, "ok");
  assert.equal(assessSource(row, { ...good, coverage: { fresh: 0, of: 2, status: "none" }, rows: {} }, nowMs).state, "partial");
  assert.equal(assessSource(row, { ...good, rows: { AAPL: { asOf: "2026-12-09T21:00:00Z", stale: true }, HYG: { asOf: "2026-12-09T21:00:00Z", stale: true } } }, nowMs).state, "carried");
  assert.equal(assessSource(row, tastyOffPayload(nowMs), nowMs).state, "ok", "switched off is not a failing source");
  const keys = OWNER_SETTINGS.map((d) => d.key);
  for (const k of ["TASTYTRADE", "TASTYTRADE_EARNINGS", "ENGINES_TASTY_IV", "PICKS_GRADER_BROKER", "WEBULL_TASTY_QUOTES", "MCP_TASTY_QUOTES"]) assert.ok(keys.includes(k), k);
});

await ok("grader: the context stamp names the tastytrade line", async () => {
  const cfg = await import("../lib/top-picks-config.mjs");
  assert.equal(cfg.PICKS_GRADER_BROKER, process.env.PICKS_GRADER_BROKER !== "0");
  if (cfg.PICKS_GRADER_BROKER) assert.match(cfg.PICKS_GRADER_CONTEXT_VERSION, /^2026-12-(?:10|22)-full:.*broker(?:,memory)?$/);
});

if (process.exitCode) console.error(`tastytrade smoke: FAILED (${passed} passed)`);
else console.log(`tastytrade smoke: ${passed} checks passed`);
