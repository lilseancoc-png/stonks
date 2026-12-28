// Offline checks for the Alpaca data integration (lib/alpaca/,
// lib/policy-news/alpaca-news.mjs, lib/mcp/alpaca-tools.mjs). No network:
// every request goes through a fake Alpaca that serves fixed answers, and
// every key below is made up.
// Run: node scripts/alpaca-smoke.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitAlpacaSecret, alpacaCredentials, createAlpacaClient, alpacaOn } from "../lib/alpaca/client.mjs";
import {
  normalizeArticle, newsDayDoc, bucketByEtDate, etMidnightMs, etDayBounds, etDateOf, addDays, newsDayKey,
  NEWS_ARCHIVE_START, mergeArticles, querySymbols, newsFirmRole, newsSubjects, recentHeadlines,
} from "../lib/alpaca/news.mjs";
import {
  updateAlpaca, alpacaSwitches, liveWindow, cleanAlpaca, readAlpacaPrior, readAlpacaNewsDays, writeAlpacaFiles,
  hydratedNewsDates, ALPACA_STATE_KEY,
} from "../lib/alpaca/index.mjs";
import { normalizeMovers, foldMoversHistory, repeatActives, normalizeCorpAction, corpActionNote, corpActionsFor, alpacaDesk } from "../lib/alpaca/market.mjs";
import { foldAlpacaCounts, alpacaNewsRead, alpacaNewsCoverage, addSpan, spanCovers } from "../lib/policy-news/alpaca-news.mjs";
import { policyNewsShadow, heldPolicyNews, cleanPolicyNews, alpacaNewsStatus, policyNewsSummary } from "../lib/policy-news/index.mjs";
import { foldOwnNews } from "../lib/policy-news/own-news.mjs";
import { alpacaNewsReady, assessSource, SOURCES } from "../lib/source-health.mjs";
import { isPremiumKey, isRoleRestrictedKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { hydrationPolicy } from "../lib/data-hydration.mjs";
import { isAlpacaNewsDayKey, isBakeOwnedKey, isDynamicBakeKey, OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { classifySiteKey } from "../lib/data-archive-site.mjs";
import { alpacaTools } from "../lib/mcp/alpaca-tools.mjs";
import { buildOwnerMarketBrief } from "../lib/owner-market-brief.mjs";
import { monthList, monthWindow, inRegularSession, stockBarRow, recordContracts, occOf, optionBarRow, contractDone } from "../lib/alpaca/history.mjs";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";

let n = 0;
const ok = (label, cond) => { assert.ok(cond, label); n += 1; };
const eq = (a, b, label) => { assert.deepEqual(a, b, label); n += 1; };

const KEY_ID = "PKTESTKEYID0000000000ABCD";
const SECRET = "s3cretS3cretS3cretS3cretS3cretS3cretS3cr";

// ---- 1. the secret ------------------------------------------------------------
eq(splitAlpacaSecret(`APCA_API_KEY_ID=${KEY_ID}\nAPCA_API_SECRET_KEY=${SECRET}`), { keyId: KEY_ID, secret: SECRET, format: "name=value lines" }, "name=value lines split");
eq(splitAlpacaSecret(`export ALPACA_KEY_ID="${KEY_ID}"\nexport ALPACA_SECRET="${SECRET}"\n`), { keyId: KEY_ID, secret: SECRET, format: "name=value lines" }, "quoted export lines split");
eq(splitAlpacaSecret(JSON.stringify({ key_id: KEY_ID, secret_key: SECRET })), { keyId: KEY_ID, secret: SECRET, format: "json" }, "JSON splits");
eq(splitAlpacaSecret(`${SECRET} ${KEY_ID}`), { keyId: KEY_ID, secret: SECRET, format: "two values" }, "two bare values split, key id found by shape");
ok("an empty secret is no secret", splitAlpacaSecret("") === null && splitAlpacaSecret("   ") === null);
ok("a separate pair wins over the combined secret", alpacaCredentials({ ALPACA_KEY_ID: "PKOTHER00000000000", ALPACA_SECRET_KEY: "x".repeat(40), ALPACA_API_KEY: `a=${KEY_ID}\nsecret=${SECRET}` }).from === "ALPACA_KEY_ID + ALPACA_SECRET_KEY");
const credFrom = alpacaCredentials({ ALPACA_API_KEY: `APCA_API_KEY_ID=${KEY_ID}\nAPCA_API_SECRET_KEY=${SECRET}` });
ok("the combined secret is read and `from` names the variable only", credFrom.keyId === KEY_ID && !credFrom.from.includes(KEY_ID) && !credFrom.from.includes(SECRET));
ok("ALPACA=0 is the master switch", alpacaOn({ ALPACA: "0" }) === false && alpacaOn({}) === true && alpacaOn({ ALPACA: "off" }) === false);
const sw = alpacaSwitches({ ALPACA_NEWS_GATE: "0" });
ok("the gate switch keeps the news read", sw.news === true && sw.gate === false && sw.movers && sw.corp);
ok("master off turns every part off", Object.entries(alpacaSwitches({ ALPACA: "0" })).every(([, v]) => v === false));

// ---- 2. the client --------------------------------------------------------------
{
  const seen = [];
  let rateCalls = 0;
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (url.includes("/rate")) { rateCalls += 1; return rateCalls === 1 ? resp(429, { message: "too many" }) : resp(200, { ok: 1 }); }
    if (url.includes("/leak")) return resp(403, { message: `forbidden for key ${KEY_ID}` });
    return resp(200, { ok: 1 });
  };
  const env = { ALPACA_API_KEY: `APCA_API_KEY_ID=${KEY_ID}\nAPCA_API_SECRET_KEY=${SECRET}` };
  const cl = createAlpacaClient({ env, fetchImpl, minGapMs: 0, sleepImpl: async () => {} });
  const a = await cl.data("/v1beta1/news", { symbols: ["AAPL", "MSFT"], limit: 50 });
  ok("GET to the data host with the two headers", a.status === 200 && seen[0].init.method === "GET" && seen[0].init.headers["APCA-API-KEY-ID"] === KEY_ID && seen[0].url.startsWith("https://data.alpaca.markets/v1beta1/news?") && seen[0].url.includes("symbols=AAPL%2CMSFT"));
  const r = await cl.data("/rate");
  ok("one wait-and-retry on a 429", r.status === 200 && cl.stats.rateLimited === 1);
  const leak = await cl.data("/leak");
  ok("errors never carry the key", leak.status === 403 && !leak.error.includes(KEY_ID) && leak.error.includes("[hidden]"));
  const trade = await cl.paper("/v2/orders");
  ok("the trading host serves the option contract list only", trade.error === "path not allowed on the trading host");
  const other = await cl.data("https://evil.example.com/x");
  ok("other hosts are refused", other.error === "host not allowed");
  const none = createAlpacaClient({ env: {}, fetchImpl });
  ok("no key = no requests", none.ok === false && (await none.data("/v1beta1/news")).error === "no Alpaca key");
  const capped = createAlpacaClient({ env, fetchImpl, minGapMs: 0, sleepImpl: async () => {}, maxCalls: 1 });
  await capped.data("/a");
  ok("a per-bake call budget", /call budget/.test((await capped.data("/b")).error));
}
function resp(status, body, headers = {}) {
  return { status, text: async () => JSON.stringify(body), headers: { get: (k) => headers[k.toLowerCase()] ?? null } };
}

// ---- 3. news helpers --------------------------------------------------------------
const COVERED = ["AAPL", "MSFT", "GOOGL", "NVDA", "TSLA", "SPY", "AMZN"];
ok("Alphabet's GOOG tag is asked for", querySymbols(COVERED).includes("GOOG"));
const art = normalizeArticle({ id: 7, created_at: "2026-12-09T14:00:00Z", updated_at: "2026-12-09T14:00:00Z", headline: "Alphabet &amp; <b>Nvidia</b> rally", summary: "", content: "<p>Line one.</p><p>Line two &amp; more.</p>", source: "fiscal.ai", url: "https://x.example/a", symbols: ["GOOG", "NVDA", "ZZZZ"] }, COVERED);
ok("an article keeps covered tickers (GOOG -> GOOGL) and the rest apart", eq2(art.sym, ["GOOGL", "NVDA"]) && eq2(art.oth, ["ZZZZ"]));
ok("HTML is stripped from the headline and the text", art.h === "Alphabet & Nvidia rally" && art.body === "Line one.\nLine two & more." && !art.u);
ok("an article with no id or time is dropped", normalizeArticle({ headline: "x" }) === null);
// A covered bank tagged only as the analyst, holder or adviser on another
// company's story is marked and not counted (2026-12-13 check).
ok("a bank's price target on another stock reads as the analyst", newsFirmRole("GS", "Goldman Sachs Adjusts Price Target on Vistra Corp.") === "analyst");
ok("a bank's rating change on another stock reads as the analyst", newsFirmRole("GS", "Goldman Sachs Downgrades Target Corporation to Sell") === "analyst" && newsFirmRole("BAC", "BofA Securities Initiates Coverage of Snowflake With Buy") === "analyst");
ok("a stake filing reads as a holder", newsFirmRole("GS", "The Goldman Sachs Group, Inc. Files Voting Rights Notification for Adtran Holdings, Inc.") === "holder");
ok("a deal adviser line reads as the adviser", newsFirmRole("GS", "Goldman Sachs & Co. LLC Acts as Financial Advisor to Ares Management") === "adviser");
ok("another firm's target on the bank stays news on the bank", newsFirmRole("GS", "Morgan Stanley Adjusts Price Target on Goldman Sachs") === null && newsFirmRole("MS", "Morgan Stanley Adjusts Price Target on Goldman Sachs") === "analyst");
ok("the bank's own news is not marked", newsFirmRole("GS", "Goldman Sachs Raises $6.2 Billion for Global Equity Fund") === null && newsFirmRole("GS", "Goldman Sachs Announces $5 Dividend Per Share") === null);
ok("a similar name does not match (Citizens is not Citi)", newsFirmRole("C", "Citizens Financial Upgrades Apple to Buy") === null && newsFirmRole("C", "Citi Raises Price Target on Apple") === "analyst");
ok("a firm we do not cover is never marked", newsFirmRole("AAPL", "Apple Raises Price Target") === null);
ok("the bank's own deals are not marked (the role words must follow the verb)", [
  ["GS", "Goldman Sachs Sets Deal to Buy Industry Ventures for $1 Billion"], ["GS", "Goldman Sachs Starts Talks to Buy Asset Manager"],
  ["JPM", "JPMorgan Raises $10 Billion to Buy Private Credit Loans"], ["C", "Citi Starts Process to Sell Banamex Stake"],
  ["JPM", "JPMorgan Cuts 2,000 Jobs as It Updates Its Rating Model"], ["C", "Citigroup Sells Stake in Banamex to Investor"],
  ["GS", "Goldman Sachs Takes 10% Stake in Startup"], ["MS", "Morgan Stanley Reports Fourth-Quarter Results; Raises Dividend"],
].every(([s, h]) => newsFirmRole(s, h) === null));
ok("other analyst and filing shapes are marked", newsFirmRole("GS", "Goldman Sachs Adjusts Salesforce Price Target") === "analyst" && newsFirmRole("JPM", "JPMorgan Initiates Nike at Overweight") === "analyst" && newsFirmRole("GS", "Goldman Sachs Maintains Neutral Rating on Keurig Dr Pepper") === "analyst" && newsFirmRole("GS", "The Goldman Sachs Group, Inc. Discloses Major Holding in LANXESS Aktiengesellschaft") === "holder");
const bankArt = normalizeArticle({ id: 8, created_at: "2026-12-10T14:00:00Z", headline: "Goldman Sachs Adjusts Price Target on Apple", symbols: ["GS", "AAPL"] }, ["GS", "AAPL"]);
ok("the stored story keeps both tags and marks the bank's role", eq2(bankArt.sym, ["GS", "AAPL"]) && eq2(bankArt.role, { GS: "analyst" }) && eq2(newsSubjects(bankArt), ["AAPL"]));
ok("the headline decides, not a role saved under older patterns", eq2(newsSubjects({ sym: ["GS"], h: "Goldman Sachs Starts Talks to Buy Asset Manager", role: { GS: "analyst" } }), ["GS"]));
ok("an older story with no role is read from its headline", eq2(newsSubjects({ sym: ["GS"], h: "Goldman Sachs Upgrades Micron Technology to Buy" }), []));
ok("the Owner headline list files the story under its subject", recentHeadlines([bankArt])[0]?.id === 8 && eq2(recentHeadlines([{ ...bankArt, sym: ["GS"], role: { GS: "analyst" } }]), []));
function eq2(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
ok("ET midnight is DST aware", new Date(etMidnightMs("2026-07-01")).toISOString() === "2026-07-01T04:00:00.000Z" && new Date(etMidnightMs("2026-12-01")).toISOString() === "2026-12-01T05:00:00.000Z");
ok("a day's bounds end a second before the next midnight", etDayBounds("2026-12-01").endMs === etMidnightMs("2026-12-02") - 1000);
const lateNight = { id: 1, t: "2026-12-10T04:30:00Z", h: "a", sym: ["AAPL"] }; // 23:30 ET Dec 9
const b = bucketByEtDate([lateNight, { id: 2, t: "2026-12-10T05:30:00Z", h: "b", sym: ["AAPL"] }]);
ok("stories bucket by their ET date", b.get("2026-12-09")?.length === 1 && b.get("2026-12-10")?.length === 1);
const day = newsDayDoc("2026-12-09", [lateNight], { prior: newsDayDoc("2026-12-09", [{ id: 9, t: "2026-12-09T15:00:00Z", h: "c", sym: ["MSFT"], src: "fiscal.ai" }], { complete: true }) });
ok("a day file merges with its prior copy and keeps complete", day.count === 2 && day.complete === true && day.bySymbol.AAPL === 1 && day.bySymbol.MSFT === 1);
ok("merge: a later update wins", mergeArticles([{ id: 1, t: "2026-12-09T15:00:00Z", h: "old" }], [{ id: 1, t: "2026-12-09T15:00:00Z", u: "2026-12-09T16:00:00Z", h: "new" }])[0].h === "new");

// ---- 4. a fake Alpaca ---------------------------------------------------------------
// Stories: four a day on AAPL, one a day on MSFT, from Nov 20 to Dec 10, plus
// a burst of twelve AAPL stories on Dec 10 (a spike), one GOOG story a day.
const STORIES = [];
let sid = 1000;
for (let d = "2026-11-20"; d <= "2026-12-10"; d = addDays(d, 1)) {
  const m = etMidnightMs(d);
  for (let i = 0; i < 4; i++) STORIES.push({ id: sid++, created_at: new Date(m + (2 + i * 5) * 3600000).toISOString(), headline: `Apple update ${i}`, content: "Apple said things.", source: "fiscal.ai", symbols: ["AAPL"] });
  STORIES.push({ id: sid++, created_at: new Date(m + 10 * 3600000).toISOString(), headline: "Microsoft note", content: "Text.", source: "fiscal.ai", symbols: ["MSFT"] });
  STORIES.push({ id: sid++, created_at: new Date(m + 11 * 3600000).toISOString(), headline: "Alphabet note", content: "Text.", source: "fiscal.ai", symbols: ["GOOG"] });
}
const NOW1 = Date.parse("2026-12-10T16:00:00Z"); // 11:00 ET
for (let i = 0; i < 12; i++) STORIES.push({ id: sid++, created_at: new Date(NOW1 - (i + 1) * 1800000).toISOString(), headline: `Apple plunges after lawsuit ${i}`, content: "Apple shares fell.", source: "fiscal.ai", symbols: ["AAPL"] });
STORIES.sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id - y.id);

function fakeAlpaca({ failNews = false, log = [] } = {}) {
  return async (url) => {
    const u = new URL(url);
    log.push(u.pathname);
    if (u.pathname === "/v1beta1/news") {
      if (failNews) return resp(500, { message: "down" });
      const syms = new Set(u.searchParams.get("symbols").split(","));
      const start = Date.parse(u.searchParams.get("start")), end = Date.parse(u.searchParams.get("end"));
      const limit = Number(u.searchParams.get("limit")) || 10;
      const off = Number(u.searchParams.get("page_token") || 0);
      const hit = STORIES.filter((s) => s.symbols.some((x) => syms.has(x)) && Date.parse(s.created_at) >= start && Date.parse(s.created_at) <= end);
      const page = hit.slice(off, off + limit);
      return resp(200, { news: page, next_page_token: off + limit < hit.length ? String(off + limit) : null });
    }
    if (u.pathname === "/v1beta1/screener/stocks/most-actives") return resp(200, { most_actives: [{ symbol: "NVDA", volume: 9e8, trade_count: 5e6 }, { symbol: "SOFI", volume: 4e8, trade_count: 1e6 }, { symbol: "bad sym", volume: 1 }], last_updated: "2026-12-10T15:59:00Z" });
    if (u.pathname === "/v1beta1/screener/stocks/movers") return resp(200, { gainers: [{ symbol: "PENY", price: 0.4, change: 0.2, percent_change: 100 }, { symbol: "BIGG", price: 25, change: 5, percent_change: 25 }], losers: [{ symbol: "DROP", price: 12, change: -4, percent_change: -25 }], market_type: "stocks", last_updated: "2026-12-10T15:59:00Z" });
    if (u.pathname === "/v1/corporate-actions") {
      return resp(200, { corporate_actions: {
        forward_splits: [{ id: "fs1", symbol: "NVDA", old_rate: 1, new_rate: 4, ex_date: "2026-12-20", record_date: "2026-12-18", payable_date: "2026-12-19", process_date: "2026-12-20", cusip: "x" }],
        cash_dividends: [{ id: "cd1", symbol: "AAPL", rate: 0.26, ex_date: "2026-12-15", record_date: "2026-12-15", payable_date: "2026-12-22", special: false, foreign: false, cusip: "y" }, { id: "cd2", symbol: "MSFT", rate: 0.91, ex_date: "2027-02-01", payable_date: "2027-03-01", special: false }],
        cash_mergers: [{ id: "cm1", acquiree_symbol: "ZZZZ", rate: 40, effective_date: "2026-12-30" }],
        name_changes: [{ id: "nc1", old_symbol: "GOOG", new_symbol: "GOOGX", process_date: "2026-12-12" }],
      }, next_page_token: null });
    }
    return resp(404, { message: "not found" });
  };
}
const ENV = { ALPACA_API_KEY: `APCA_API_KEY_ID=${KEY_ID}\nAPCA_API_SECRET_KEY=${SECRET}` };
const fastClient = (fetchImpl, env = ENV) => createAlpacaClient({ env, fetchImpl, minGapMs: 0, sleepImpl: async () => {} });

// First run (11:00 ET Dec 10, not a Top Picks run): yesterday and today live,
// then about two weeks of whole days back.
const log1 = [];
const run1 = await updateAlpaca({ prior: null, nowMs: NOW1, symbols: COVERED, decisionRun: false, env: ENV, client: fastClient(fakeAlpaca({ log: log1 })) });
ok("first run reads", run1.why === "read" && run1.ran.news && run1.ran.movers && run1.ran.corp);
ok("first run backfills 14 whole days", run1.ran.backfill === 14 && run1.state.news.backfill.oldest === "2026-11-25");
ok("today's day file is not complete; a backfilled day and a day read live end to end are", run1.days.get("2026-12-10").complete === false && run1.days.get("2026-11-30").complete === true && run1.days.get("2026-12-09").complete === true);
ok("day files hold every covered story of the day", run1.days.get("2026-11-30").count === 6 && run1.days.get("2026-11-30").bySymbol.GOOGL === 1);
ok("the cursor stands at now", run1.state.news.cursor === new Date(NOW1).toISOString());
ok("the newest headlines are kept without text", run1.state.news.recent.length > 0 && run1.state.news.recent.every((r) => !("body" in r)));
const read1 = alpacaNewsRead(run1.counts, "AAPL", NOW1);
ok("AAPL reads a spike: 12 burst stories plus the day's four", read1.ratio != null && read1.ratio >= 3 && read1.vol24 >= 12 && Number.isFinite(read1.tone24));
const msft1 = alpacaNewsRead(run1.counts, "MSFT", NOW1);
ok("one story a day is a base of 1, ratio 1", msft1.ratio === 1 && msft1.base === 1);
ok("a stock with no stories has no ratio (never a quiet day)", alpacaNewsRead(run1.counts, "TSLA", NOW1).ratio === null);
ok("the movers list keeps only real tickers and marks covered ones", run1.state.movers.snap.actives.length === 2 && run1.state.movers.snap.actives[0].cov === true && !run1.state.movers.snap.actives[1].cov);
ok("corporate actions: covered names only, GOOG name change mapped to GOOGL", run1.state.corp.items.some((a) => a.type === "forward_split" && a.symbol === "NVDA") && !run1.state.corp.items.some((a) => a.symbol === "ZZZZ") && run1.state.corp.items.some((a) => a.type === "name_change" && a.symbol === "GOOGL"));
ok("the split note says options adjust", /4-for-1 split, ex 2026-12-20: share counts, prices and option contracts adjust/.test(corpActionNote(run1.state.corp.items.find((a) => a.type === "forward_split"))));

// Write and read the files back the way the bake does.
const dir = mkdtempSync(join(tmpdir(), "alpaca-smoke-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const written = await writeAlpacaFiles(dir, { state: run1.state, days: run1.days });
ok("the state file and one file per day are written", written.includes(ALPACA_STATE_KEY) && written.includes(newsDayKey("2026-12-10")) && written.length === 1 + run1.days.size);
const prior = await readAlpacaPrior(dir);
const priorDays = await readAlpacaNewsDays(dir, NOW1 + 3 * 3600000);
ok("the bake reopens only the last four days", priorDays.size === 4 && priorDays.has("2026-12-07") && !priorDays.has("2026-12-06"));
eq(hydratedNewsDates(NOW1), ["2026-12-10", "2026-12-09", "2026-12-08", "2026-12-07"], "hydrated dates are the last four ET days");

// Second run, three hours later, on a Top Picks run: only the new stories, 4 backfill days.
const NOW2 = NOW1 + 3 * 3600000;
STORIES.push({ id: sid++, created_at: new Date(NOW1 + 3600000).toISOString(), headline: "Apple follow-up", content: "x", source: "fiscal.ai", symbols: ["AAPL"] });
const run2 = await updateAlpaca({ prior, priorDays, priorCounts: run1.counts, nowMs: NOW2, symbols: COVERED, decisionRun: true, env: ENV, client: fastClient(fakeAlpaca()) });
ok("a Top Picks run backfills fewer days", run2.ran.backfill === 4 && run2.state.news.backfill.oldest === "2026-11-21");
// New since run 1: the follow-up and the 12:00 ET AAPL story of the day.
const due10 = STORIES.filter((x) => Date.parse(x.created_at) >= etMidnightMs("2026-12-10") && Date.parse(x.created_at) <= NOW2).length;
ok("the new stories join today's file without losing the earlier ones", run2.days.get("2026-12-10").count === run1.days.get("2026-12-10").count + 2 && run2.days.get("2026-12-10").count === due10);
ok("corporate actions are read once a day", run2.ran.corp === false && run2.state.corp.items.length === run1.state.corp.items.length);

// Third run: the archive start is reached, the backfill is done.
const run3 = await updateAlpaca({ prior: run2.state, priorDays, priorCounts: run2.counts, nowMs: NOW2 + 3600000, symbols: COVERED, env: ENV, client: fastClient(fakeAlpaca()) });
let st = run3.state, cnt = run3.counts;
for (let i = 0; i < 20 && !st.news.backfill.done; i++) {
  const r = await updateAlpaca({ prior: st, priorDays, priorCounts: cnt, nowMs: NOW2 + 3600000, symbols: COVERED, env: ENV, client: fastClient(fakeAlpaca()) });
  st = r.state; cnt = r.counts;
}
ok("the backfill stops at the archive start", st.news.backfill.done === true && st.news.backfill.oldest === NEWS_ARCHIVE_START);

// A missed download: today's file did not come back, so the live read must
// not write a partial copy; the day is re-read whole instead.
const noToday = new Map([...priorDays].filter(([d]) => d !== "2026-12-10"));
STORIES.push({ id: sid++, created_at: new Date(NOW2 + 1200000).toISOString(), headline: "Apple late note", content: "x", source: "fiscal.ai", symbols: ["AAPL"] });
STORIES.sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id - y.id);
const run4 = await updateAlpaca({ prior: run2.state, priorDays: noToday, priorCounts: run2.counts, nowMs: NOW2 + 1800000, symbols: COVERED, env: ENV, client: fastClient(fakeAlpaca()) });
const t4 = run4.days.get("2026-12-10");
ok("a missed day file is re-read whole, not overwritten with the new stories only", t4 && t4.count >= run2.days.get("2026-12-10").count && !run4.state.news.backfill.redo.includes("2026-12-10"));

{
  // A live-read day with a hole in the reads stays partial.
  const holed = { ...run1.counts, spans: [[Math.floor(etMidnightMs("2026-12-09") / 1000), Math.floor(etMidnightMs("2026-12-09") / 1000) + 3600], [Math.floor(NOW1 / 1000) - 600, Math.floor(NOW1 / 1000)]] };
  const pd = new Map([["2026-12-09", { ...run1.days.get("2026-12-09"), complete: false }]]);
  const r = await updateAlpaca({ prior: { ...run1.state, news: { ...run1.state.news, backfill: { ...run1.state.news.backfill, done: true } } }, priorDays: pd, priorCounts: holed, nowMs: NOW1 + 60000, symbols: COVERED, env: { ...ENV, ALPACA_MOVERS: "0", ALPACA_CORP_ACTIONS: "0" }, client: fastClient(fakeAlpaca()) });
  ok("a day with a hole in the reads is not marked complete", !r.days.has("2026-12-09") || r.days.get("2026-12-09").complete === false);
}
// A long gap: the cursor is older than the reopened days, those days go to redo.
const gapState = cleanAlpaca({ ...run1.state, news: { ...run1.state.news, cursor: "2026-12-01T15:00:00Z" } });
const win = liveWindow(gapState, NOW1);
ok("a gap older than the reopened days goes to the redo list", win.redo.includes("2026-12-01") && win.redo.includes("2026-12-06") && !win.redo.includes("2026-12-07") && win.startMs === etMidnightMs("2026-12-07"));

// Failures and switches.
const runFail = await updateAlpaca({ prior: run1.state, priorDays, priorCounts: run1.counts, nowMs: NOW2, symbols: COVERED, env: ENV, client: fastClient(fakeAlpaca({ failNews: true })) });
ok("a failed news read keeps the cursor and marks the block stale", runFail.state.news.stale === true && runFail.state.news.cursor === run1.state.news.cursor && runFail.days.size === 0);
ok("a failed read keeps the counts", alpacaNewsRead(runFail.counts, "MSFT", NOW2).ratio === 1);
const runOff = await updateAlpaca({ prior: run1.state, priorCounts: run1.counts, nowMs: NOW2, symbols: COVERED, env: { ...ENV, ALPACA: "0" }, fetchImpl: () => { throw new Error("no request when off"); } });
ok("ALPACA=0 sends nothing and turns the gate off", runOff.why.startsWith("switched off") && runOff.calls === 0 && runOff.counts.gate === false);
const runNoKey = await updateAlpaca({ prior: null, nowMs: NOW2, symbols: COVERED, env: {}, fetchImpl: () => { throw new Error("no request without a key"); } });
ok("no key sends nothing", /no Alpaca key/.test(runNoKey.why) && runNoKey.calls === 0);
const runGateOff = await updateAlpaca({ prior: run1.state, priorDays, priorCounts: run1.counts, nowMs: NOW2, symbols: COVERED, env: { ...ENV, ALPACA_NEWS_GATE: "0" }, client: fastClient(fakeAlpaca()) });
ok("gate off keeps counting", runGateOff.counts.gate === false && Object.keys(runGateOff.counts.seen).length > 0);
const runMoversOff = await updateAlpaca({ prior: null, nowMs: NOW1, symbols: COVERED, env: { ...ENV, ALPACA_MOVERS: "0", ALPACA_CORP_ACTIONS: "0", ALPACA_NEWS: "0" }, client: fastClient(fakeAlpaca()) });
ok("each part has its own switch", !runMoversOff.ran.news && !runMoversOff.ran.movers && !runMoversOff.ran.corp && runMoversOff.calls === 0);

// ---- 5. counts rules and the engines' news rows -------------------------------------
ok("touching read stretches join", eq2(addSpan([[100, 200]], 230, 300, 400), [[100, 300]]) && spanCovers([[100, 300]], 120, 280));
const roleFold = foldAlpacaCounts(null, [
  { id: 11, t: new Date(NOW1 - 3600000).toISOString(), h: "Goldman Sachs Adjusts Price Target on Apple", sym: ["GS", "AAPL"], role: { GS: "analyst" } },
  { id: 12, t: new Date(NOW1 - 3600000).toISOString(), h: "Goldman Sachs Announces $5 Dividend Per Share", sym: ["GS"] },
], [[NOW1 - 2 * 86400000, NOW1]], { nowMs: NOW1 });
ok("the news counts skip a bank tagged only as the analyst", roleFold.seen.GS?.length === 1 && roleFold.seen.GS[0][0] === 12 && roleFold.seen.AAPL?.length === 1);
const partial = foldAlpacaCounts(null, [{ id: 1, t: new Date(NOW1 - 3600000).toISOString(), h: "x", sym: ["AAPL"] }], [[NOW1 - 2 * 86400000, NOW1]], { nowMs: NOW1 });
ok("no ratio until seven days have been read end to end", alpacaNewsRead(partial, "AAPL", NOW1).ratio === null && alpacaNewsRead(partial, "AAPL", NOW1).vol24 === 1);
ok("an old read is not fresh (30 hours)", alpacaNewsRead(run1.counts, "MSFT", NOW1 + 31 * 3600000).ratio === null);
ok("coverage counts stocks with a ratio", alpacaNewsCoverage(run1.counts, COVERED, NOW1).withRatio >= 2 && alpacaNewsCoverage(run1.counts, COVERED, NOW1).ready === true);
ok("source health's copy of the ready rule agrees", alpacaNewsReady(run1.counts, NOW1).ready === true && alpacaNewsReady({ ...run1.counts, gate: false }, NOW1).ready === false && alpacaNewsReady(partial, NOW1).ready === false);
{
  // The GDELT row: Alpaca's counts cover both a low read and a build where
  // GDELT answered for no stock (stale block, #1055), ahead of our own counts.
  const gdeltDef = SOURCES.find((d) => d.id === "gdelt-news");
  const low = assessSource(gdeltDef, { gdelt: { lastOkDate: etDateOf(NOW1), stale: false, coverage: { fresh: 1, of: 70, status: "low" } }, alpaca: run1.counts }, NOW1);
  const carried = assessSource(gdeltDef, { gdelt: { lastOkDate: etDateOf(NOW1 - 86400000), stale: true, coverage: { fresh: 0, of: 70, status: "none" } }, alpaca: run1.counts }, NOW1);
  const noAlpaca = assessSource(gdeltDef, { gdelt: { lastOkDate: etDateOf(NOW1 - 86400000), stale: true, coverage: { fresh: 0, of: 70, status: "none" } } }, NOW1);
  ok("GDELT row: Alpaca covers a low read", low.state === "ok" && low.standIn === "alpaca-news");
  ok("GDELT row: Alpaca covers a build that read no stock", carried.state === "ok" && carried.standIn === "alpaca-news" && /last read is kept|0 of 70/.test(carried.detail));
  ok("GDELT row: no stand-in stays carried", noAlpaca.state === "carried");
}

const today = etDateOf(NOW1);
const ownCounts = foldOwnNews(null, [{ symbol: "TSLA", title: "Tesla x", publishedAt: new Date(NOW1 - 3600000).toISOString() }], { nowMs: NOW1, symbols: COVERED });
const pn = cleanPolicyNews({ version: 1, alpaca: run1.counts, own: ownCounts, gdelt: { days: { NVDA: [{ d: today, ratio: 1.4, vol24: 30 }] }, lastOkDate: today, done: ["NVDA"], date: today } });
const shadow = policyNewsShadow(pn, { nowMs: NOW1, symbols: COVERED, fallback: true });
ok("GDELT first, then Alpaca", shadow.rows.NVDA?.src !== "alpaca" && shadow.rows.AAPL?.src === "alpaca" && shadow.rows.MSFT?.nvr === 1 && shadow.alpaca >= 2);
ok("the Alpaca spike carries a tone", Number.isFinite(shadow.rows.AAPL.ntn));
const research = policyNewsShadow(pn, { nowMs: NOW1, symbols: COVERED });
ok("the research log (no fallback) stays GDELT only", !research.rows.AAPL && research.alpaca === 0);
const gated = policyNewsShadow(cleanPolicyNews({ ...pn, alpaca: { ...run1.counts, gate: false } }), { nowMs: NOW1, symbols: COVERED, fallback: true });
ok("ALPACA_NEWS_GATE=0: the engines never read Alpaca's counts", !Object.values(gated.rows).some((r) => r.src === "alpaca") && gated.alpaca === 0);
const held = heldPolicyNews(pn, ["AAPL", "MSFT"], { nowMs: NOW1 });
ok("a held name's Alpaca spike reaches the Owner brief", held.some((r) => r.symbol === "AAPL" && r.spike?.src === "alpaca") && !held.some((r) => r.symbol === "MSFT"));
ok("status and summary report Alpaca", alpacaNewsStatus(pn, { nowMs: NOW1, symbols: COVERED }).withRatio >= 2 && policyNewsSummary(pn, { nowMs: NOW1 }).alpacaNews.names >= 3);

// ---- 6. movers and the Owner brief rows -------------------------------------------------
let hist = [];
for (let i = 0; i < 8; i++) hist = foldMoversHistory(hist, normalizeMovers({ most_actives: [{ symbol: "SOFI", volume: 1 }, { symbol: "NVDA", volume: 2 }] }, { gainers: [], losers: [] }, { covered: COVERED }), addDays("2026-12-01", i));
ok("one movers row per day", hist.length === 8 && foldMoversHistory(hist, null, "2026-12-08").length === 7);
eq(repeatActives(hist, COVERED), [{ s: "SOFI", days: 8, of: 8 }], "busy names outside coverage");
const dsk = alpacaDesk({ ...run1.state, movers: { ...run1.state.movers, history: hist } }, { held: ["AAPL"], covered: COVERED, today: "2026-12-10" });
ok("the brief lists the split, the held name's dividend, not an unheld dividend", dsk.corp.some((r) => r.type === "forward_split") && dsk.corp.some((r) => r.symbol === "AAPL" && r.type === "cash_dividend" && r.held) && !dsk.corp.some((r) => r.symbol === "MSFT"));
ok("held names come first", dsk.corp[0].held === true);
ok("busy names reach the brief", dsk.movers.repeatActives[0].s === "SOFI");
ok("movers older than four days say nothing", alpacaDesk({ ...run1.state, movers: { ...run1.state.movers, history: hist } }, { covered: COVERED, today: "2026-12-16" }).movers === null);
ok("plain dividends are routine unless asked for", corpActionsFor(run1.state, ["AAPL"], {}).length === 0 && corpActionsFor(run1.state, ["AAPL"], { dividends: true }).length === 1);
ok("a merger names both companies when both are covered", normalizeCorpAction("stock_mergers", { id: "m", acquirer_symbol: "MSFT", acquiree_symbol: "AAPL", acquirer_rate: 1, acquiree_rate: 0.5, effective_date: "2027-01-01" }, COVERED).length === 2);

// The brief turns the rows into findings (a split on a held name is material).
{
  const nowB = Date.parse("2026-12-10T21:00:00Z");
  let brief = null;
  try {
    brief = buildOwnerMarketBrief({ payloads: {}, builtAtIso: new Date(nowB).toISOString(), now: nowB, desk: { corpActions: [{ symbol: "NVDA", type: "forward_split", date: "2026-12-20", note: "4-for-1 split, ex 2026-12-20: share counts, prices and option contracts adjust that morning", held: true }], movers: { repeatActives: [{ s: "SOFI", days: 8, of: 20 }] } } });
  } catch (err) { brief = { error: String(err?.message || err) }; }
  const f = (brief?.findings || []).find((x) => x.id === "desk:corp-actions");
  ok(`the brief shows the split on a held name as material${brief?.error ? ` (${brief.error})` : ""}`, f && f.priority === 1 && /4-for-1/.test(f.detail) && /you hold it/.test(f.detail));
  ok("the brief shows busy names outside coverage, low priority", (brief.findings || []).some((x) => x.id === "desk:movers" && x.priority === 3 && /SOFI \(8\)/.test(x.detail)));
}

// ---- 7. publication: Owner-only, hydration, archive, freshness ----------------------------
for (const k of [ALPACA_STATE_KEY, "alpaca-news-2026-12-10.json", "alpaca-news-anything.json"]) {
  ok(`${k} is Owner-only`, isPremiumKey(k) && isRoleRestrictedKey(k) && eq2(roleClaimForKey(k), ["tr", "tp"]));
}
ok("the state file is an optional bake key", OPTIONAL_BAKE_KEYS.includes(ALPACA_STATE_KEY));
ok("day files are bake-owned and never delete-staled", isAlpacaNewsDayKey("alpaca-news-2026-12-10.json") && isBakeOwnedKey("alpaca-news-2026-12-10.json") && !isDynamicBakeKey("alpaca-news-2026-12-10.json"));
const hyd = hydrationPolicy({ bakeDate: "2026-12-10" });
ok("the bake reopens the last four days only", hyd("alpaca-news-2026-12-07.json") && !hyd("alpaca-news-2026-12-06.json") && !hyd("alpaca-news-2026-12-11.json"));
ok("scanners never download the archive", !hydrationPolicy({ owner: "unusual", bakeDate: "2026-12-10" })("alpaca-news-2026-12-10.json"));
ok("research can open the whole archive", hydrationPolicy({ bakeDate: "2026-12-10", includeArchives: true })("alpaca-news-2026-05-01.json"));
ok("the daily data archive leaves day files to the Mac copy", classifySiteKey("alpaca-news-2026-12-10.json").kind === null && classifySiteKey(ALPACA_STATE_KEY).kind === "site");
const fresh = readFileSync(new URL("./verify-data-freshness.mjs", import.meta.url), "utf8");
ok("the freshness check classifies day files (rewritten this run)", /isAlpacaNewsDayKey\(key\)\)[\s\S]{0,200}requireRewrittenJson/.test(fresh));
const seedSrc = readFileSync(new URL("./sync-data.mjs", import.meta.url), "utf8");
ok("seed's Owner-key check knows the archive", seedSrc.includes('"alpaca-news-2026-01-02.json"') && seedSrc.includes("isAlpacaNewsKey(key)"));

// ---- 8. MCP tools -------------------------------------------------------------------------
{
  const files = new Map([[ALPACA_STATE_KEY, run2.state]]);
  for (const [d, doc] of run1.days) files.set(newsDayKey(d), d === "2026-12-10" ? run2.days.get(d) : doc);
  class TE extends Error { constructor(code, m) { super(m); this.code = code; } }
  const fail = (code, m) => { throw new TE(code, m); };
  const readKey = async (ctx, key) => {
    if (!ctx.principal.owner && isPremiumKey(key)) fail("FORBIDDEN", "Owner sign-in required");
    if (!files.has(key)) fail("DATA_UNAVAILABLE", "none");
    return { payload: JSON.parse(JSON.stringify(files.get(key))), owner: true };
  };
  const envelope = (ctx, o) => o;
  const boundedJson = (v) => ({ value: v, reduced: false });
  const universe = new Set(COVERED);
  const coveredSymbol = (raw) => { const s = String(raw).toUpperCase(); if (!universe.has(s)) fail("NOT_COVERED", `${s} is not covered`); return s; };
  const tools = Object.fromEntries(alpacaTools({ fail, envelope, boundedJson, readKey, normSymbol: (x) => String(x).toUpperCase(), coveredSymbol, universe }).map((t) => [t.name, t]));
  ok("three Owner-only tools", Object.keys(tools).length === 3 && Object.values(tools).every((t) => t.audience === "owner"));
  const ctx = { principal: { owner: true }, now: () => NOW2 };
  const news = await tools.get_news_archive.run(ctx, { symbol: "AAPL", limit: 5 });
  ok("news archive: newest first, three days by default", news.results.stories.length === 5 && news.results.stories[0].time >= news.results.stories[1].time && news.results.range.from === "2026-12-08");
  ok("no text unless asked", !("text" in news.results.stories[0]));
  const words = await tools.get_news_archive.run(ctx, { query: "lawsuit", full_text: true, from: "2026-12-10" });
  ok("words filter and full text", words.results.stories_found === 12 && words.results.stories[0].text === "Apple shares fell.");
  const one = await tools.get_news_archive.run(ctx, { id: words.results.stories[3].id, date: "2026-12-10" });
  ok("one story by id with its text", one.results.stories.length === 1 && one.results.stories[0].text);
  const old = await tools.get_news_archive.run(ctx, { from: "2026-10-01", to: "2026-10-05" });
  ok("days the backfill has not reached say so", old.warnings.some((w) => w.startsWith("NOT_BACKFILLED")));
  await assert.rejects(() => tools.get_news_archive.run(ctx, { symbol: "ZZZZ" }), (e) => e.code === "NOT_COVERED"); n += 1;
  await assert.rejects(() => tools.get_news_archive.run({ principal: { owner: false }, now: () => NOW2 }, {}), (e) => e.code === "FORBIDDEN"); n += 1;
  const mv = await tools.get_market_movers.run(ctx, {});
  ok("movers: covered marked, $5+ cut, penny stocks only on request", mv.results.covered_among_most_active.includes("NVDA") && mv.results.gainers.every((g) => g.price >= 5) && !("gainers_all" in mv.results));
  const ca = await tools.get_corporate_actions.run(ctx, { symbol: "NVDA" });
  ok("corporate actions with dates and a note", ca.results.actions[0].type === "forward_split" && ca.results.actions[0].old_rate === 1 && ca.results.actions[0].new_rate === 4 && ca.results.actions[0].upcoming === true && /split/.test(ca.results.actions[0].note));
  const caAll = (await tools.get_corporate_actions.run({ ...ctx, now: () => Date.parse("2026-12-18T15:00:00Z") }, {})).results.actions;
  const upcoming = caAll.filter((a) => a.upcoming).map((a) => a.date), past = caAll.filter((a) => !a.upcoming).map((a) => a.date);
  ok("corporate actions: upcoming first, nearest first, then the newest past ones", upcoming.length >= 2 && past.length >= 2 && caAll.slice(0, upcoming.length).every((a) => a.upcoming) && eq2(upcoming, [...upcoming].sort()) && eq2(past, [...past].sort().reverse()));
  const caNoDiv = await tools.get_corporate_actions.run(ctx, { dividends: false });
  ok("plain dividends can be left out", !caNoDiv.results.actions.some((a) => a.type === "cash_dividend"));
}

// ---- 10. the Mac history collector (lib/alpaca/history.mjs, scripts/alpaca-history.mjs) ----------
eq(monthList("2025-11", "2026-02"), ["2025-11", "2025-12", "2026-01", "2026-02"], "month list crosses a year");
{
  const w = monthWindow("2026-12", NOW1);
  ok("this month: not complete, end held 16 minutes back", w.complete === false && Date.parse(w.end) === NOW1 - 16 * 60000 && w.start === "2026-12-01T00:00:00.000Z");
  const p = monthWindow("2026-11", NOW1);
  ok("last month: complete, ends at the month's last second", p.complete === true && p.end === "2026-11-30T23:59:59.000Z");
  ok("a future month is empty", monthWindow("2027-01", NOW1).empty === true);
}
ok("regular session: 09:30 ET in (EST), 09:29 out, 15:59 in, 16:00 out", inRegularSession("2026-12-10T14:30:00Z") && !inRegularSession("2026-12-10T14:29:00Z") && inRegularSession("2026-12-10T20:59:00Z") && !inRegularSession("2026-12-10T21:00:00Z"));
ok("regular session in summer time and on a half day", inRegularSession("2016-07-01T13:30:00Z") && !inRegularSession("2016-07-01T13:29:00Z") && inRegularSession("2026-11-27T17:59:00Z") && !inRegularSession("2026-11-27T18:00:00Z"));
ok("bar rows keep trades and VWAP, drop bars without a close", stockBarRow({ t: "2016-03-01T14:30:00Z", o: 1, h: 2, l: 0.5, c: 1.5, v: 10, n: 3, vw: 1.2 }).vw === 1.2 && stockBarRow({ t: "x" }) === null);
ok("OCC symbols as Alpaca writes them", occOf("AAPL", "2024-03-15", "CALL", 175) === "AAPL240315C00175000" && occOf("BRK.B", "2026-01-16", "PUT", 400.5) === "BRKB260116P00400500");
{
  const exp = Date.parse("2026-12-18T21:00:00Z") / 1000;
  const recs = [
    { open: [{ symbol: "NVDA", side: "call", entryDate: "2026-12-01", contract: { structure: "long", optionType: "call", strike: 190, expiry: exp } }], closed: [{ symbol: "NVDA", side: "call", entryDate: "2026-11-20", contract: { structure: "long", strike: 190, expiry: exp } }, { symbol: "MU", side: "call", entryDate: "2026-11-01", contract: { structure: "shares" } }] },
    { open: [], closed: [{ symbol: "AAPL", side: "put", entryDate: "2023-10-01", contract: { structure: "long", strike: 170, expiry: Date.parse("2023-11-17T21:00:00Z") / 1000 } }, { symbol: "MSFT", side: "call", entryDate: "2026-10-01", contract: { structure: "debit_vertical", optionType: "call", expiry: Date.parse("2026-11-20T21:00:00Z") / 1000, legs: [{ qty: 1, strike: 500 }, { qty: -1, strike: 520 }] } }] },
  ];
  const cs = recordContracts(recs, { nowMs: NOW1 });
  const nv = cs.find((c) => c.occ === "NVDA261218C00190000");
  ok("record contracts: one per OCC symbol with the widest dates, shares and pre-2024 left out", cs.length === 3 && nv && nv.from === "2026-10-21" && nv.to === "2026-12-10" && !cs.some((c) => c.underlying === "MU" || c.underlying === "AAPL"));
  ok("a spread gives both legs", cs.filter((c) => c.underlying === "MSFT").map((c) => c.occ).join() === "MSFT261120C00500000,MSFT261120C00520000");
  const row = optionBarRow(nv, { t: "2026-12-09T05:00:00Z", o: 4, h: 5, l: 3.5, c: 4.6, v: 1200, n: 80 });
  ok("option bar rows in the shared shape, no quotes", row.date === "2026-12-09" && row.symbol === nv.occ && row.close === 4.6 && row.bid === null && row.source === "alpaca" && row.underlying === "NVDA");
  ok("a contract read through its expiry is finished", contractDone({ expiry: "2026-11-20" }, { through: "2026-11-20" }) && !contractDone(nv, { through: "2026-12-10" }));
}
{
  // The command line, end to end, against a fake Alpaca loaded before it runs.
  const root = mkdtempSync(join(tmpdir(), "alpaca-history-"));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  const stub = join(root, "stub.mjs");
  writeFileSync(stub, `
const bar = (t, c) => ({ t, o: c, h: c, l: c, c, v: 100, n: 5, vw: c });
globalThis.fetch = async (url) => {
  const u = new URL(url);
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  if (u.pathname === "/v2/stocks/bars") {
    if (u.searchParams.get("feed") !== "sip" || u.searchParams.get("adjustment") !== "raw") return new Response("{}", { status: 400 });
    const start = u.searchParams.get("start").slice(0, 7), page = u.searchParams.get("page_token");
    const day = start + "-02";
    if (!page) return json({ bars: { AAPL: [bar(day + "T13:00:00Z", 1), bar(day + "T14:30:00Z", 2)] }, next_page_token: "p2" });
    return json({ bars: { AAPL: [bar(day + "T19:59:00Z", 3), bar(day + "T20:00:00Z", 4)] }, next_page_token: null });
  }
  if (u.pathname === "/v1beta1/options/bars") {
    const syms = u.searchParams.get("symbols").split(",");
    return json({ bars: Object.fromEntries(syms.map((s) => [s, [bar("2026-11-10T05:00:00Z", 2.5), bar("2026-11-11T05:00:00Z", 2.7)]])), next_page_token: null });
  }
  return new Response("{}", { status: 404 });
};`);
  const recDir = join(root, "records"), outDir = join(root, "out");
  execFileSync("mkdir", ["-p", recDir]);
  writeFileSync(join(recDir, "engines-record.json"), JSON.stringify({ open: [], closed: [{ symbol: "NVDA", side: "call", entryDate: "2026-11-05", contract: { structure: "long", strike: 190, expiry: Date.parse("2026-11-20T21:00:00Z") / 1000 } }] }));
  const run = (...a) => execFileSync(process.execPath, ["--import", stub, new URL("./alpaca-history.mjs", import.meta.url).pathname, ...a], { env: { PATH: process.env.PATH, HOME: root, ALPACA_API_KEY: `APCA_API_KEY_ID=${KEY_ID}\nAPCA_API_SECRET_KEY=${SECRET}` }, encoding: "utf8" });
  const log1h = run("stocks", "--out", outDir, "--symbols", "AAPL", "--from", "2026-10", "--to", "2026-11");
  const rowsOf = (f) => gunzipSync(readFileSync(f)).toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
  const oct = rowsOf(join(outDir, "stocks-1min", "AAPL", "2026-10.jsonl.gz"));
  ok("stocks: two pages read, regular session kept (09:30-15:59 ET only, summer time)", oct.length === 2 && oct[0].c === 2 && oct[1].c === 3);
  const man = JSON.parse(readFileSync(join(outDir, "stocks-1min", "manifest.json"), "utf8"));
  ok("stocks: finished months marked complete in the manifest", man.symbols.AAPL.months["2026-10"].complete === true && man.session === "regular");
  const log2h = run("stocks", "--out", outDir, "--symbols", "AAPL", "--from", "2026-10", "--to", "2026-11");
  ok("stocks: a second run skips finished months", /0 month files, 2 already finished, 0 calls/.test(log2h));
  run("options", "--out", outDir, "--records", recDir);
  const om = JSON.parse(readFileSync(join(outDir, "options-daily", "manifest.json"), "utf8"));
  ok("options: the record contract's bars are stored and it is finished", om.contracts.NVDA261120C00190000?.done === true && om.contracts.NVDA261120C00190000.bars === 2 && existsSync(join(outDir, "options-daily", "NVDA", "2026.jsonl.gz")));
  ok("options: a second run reads nothing", /0 to read/.test(run("options", "--out", outDir, "--records", recDir)));
  ok("the collector never prints the key", ![log1h, log2h].some((l) => l.includes(KEY_ID) || l.includes(SECRET)));
}

// ---- 9. no key or account data in what the bake logs or stores -------------------------------
const stored = JSON.stringify(run1.state) + [...run1.days.values()].map((d) => JSON.stringify(d)).join("") + JSON.stringify(run1.counts);
ok("nothing stored carries the key or the secret", !stored.includes(KEY_ID) && !stored.includes(SECRET));
const buildSrc = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
ok("build.mjs makes no Alpaca request itself (requests live in lib/alpaca)", !/fetch\([^)]*alpaca/i.test(buildSrc) && buildSrc.includes("updateAlpaca({"));
const wf = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
ok("the Daily build gets the key as a secret", /ALPACA_API_KEY: \$\{\{ secrets\.ALPACA_API_KEY \}\}/.test(wf));

console.log(`alpaca-smoke: ${n} passed`);
