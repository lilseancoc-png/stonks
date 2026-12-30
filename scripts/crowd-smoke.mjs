// Crowd & positioning smoke test (lib/crowd/, 2026-11-09). Offline: every
// fetcher runs against fixtures through its injected fetch, so the test
// covers parsing, carry-forward, the once-a-day guards, the public rollup and
// the Owner join. Run: node scripts/crowd-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseShortVolumeFile, fetchShortVolume, summarizeShortVolume } from "../lib/crowd/short-volume.mjs";
import { parsePutCallPage, fetchPutCall } from "../lib/crowd/put-call.mjs";
import { parseBorrowFile, fetchBorrow } from "../lib/crowd/borrow.mjs";
import { buildCotContract, fetchCot, cotReleaseReread, weeklyReads, COT_CONTRACTS, COT_WEEKS } from "../lib/crowd/cot.mjs";
import { parseRedditRows, fetchReddit } from "../lib/crowd/reddit.mjs";
import { parseWikiRows, fetchWikipedia, WIKI_TITLES, parseTitleResolution } from "../lib/crowd/wikipedia.mjs";
import { levFundList, quoteRead, fetchLevFlows, assetFlowUsd, flowsFrom } from "../lib/crowd/lev-flows.mjs";
import { parseTrending, fetchStocktwitsCrowd, watchersFromChain } from "../lib/crowd/stocktwits.mjs";
import { parseMarginPage, summarizeMargin, fetchMarginDebt, monthKey } from "../lib/crowd/margin-debt.mjs";
import { KALSHI_SERIES, compactMarket, rangeDistribution, thresholdLadder, buildKalshiSeries, fetchKalshi } from "../lib/crowd/kalshi.mjs";
import { perpRows, fetchPerps, baseSymbol } from "../lib/crowd/perps.mjs";
import { fetchKalshiPerps, kalshiPerpSymbol, kalshiPerpRow, kalshiPerpUnit, fundingByTicker, KALSHI_PERPS_BASES } from "../lib/crowd/kalshi-perps.mjs";
import { buildCrowdPayload, buildCrowdOwner, buildSymbolRollup, crowdScoresForRow, CROWD_SOURCE_IDS, sessionDatesFromChain, refClosesFromChains } from "../lib/crowd/index.mjs";
import { publicDataPayload } from "../lib/public-data-policy.mjs";
import { buildShadowSignals } from "../lib/shadow-signals.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { TICKERS, crowdGraderLines, shadowRowFor } from "./build.mjs";
import { pacedFetch, retryAfterOf, PACED_GAP_MS } from "../lib/crowd/util.mjs";

let passed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
}
const asyncTests = [];
function okAsync(name, fn) { asyncTests.push([name, fn]); }

const SYMS = ["AAPL", "TSLA", "NVDA", "SPY", "HOOD"];
const TODAY = "2026-11-09";
const NOW = "2026-11-09T15:05:00.000Z";

// ---- O1 short volume
const shortFile = `Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market\n20261106|AAPL|1200000.5|1000|3000000|B,Q,N\n20261106|TSLA|500000|0|800000|B,Q\n20261106|ZZZZ|1|0|2|Q\n20261106|SPY|9000000|200|20000000|B,Q,N\n`;
ok("short volume file parses with fractional volumes", () => {
  const p = parseShortVolumeFile(shortFile, SYMS);
  assert.equal(p.date, "2026-11-06");
  assert.equal(p.rows, 4);
  assert.equal(p.bySymbol.AAPL.short, 1200001);
  assert.equal(p.bySymbol.ZZZZ, undefined);
});
okAsync("short volume fetch backfills missing sessions and summarizes", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("20261105")) { const e = new Error("HTTP 404"); e.status = 404; throw e; }
    return shortFile.replace(/20261106/g, url.match(/CNMSshvol(\d{8})/)[1]);
  };
  const out = await fetchShortVolume({ prior: null, symbols: SYMS, sessionDates: ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", TODAY], todayEt: TODAY, nowIso: NOW, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.sessions.length, 3, "three sessions read, the 404 skipped");
  assert.ok(out.missing.includes("2026-11-05") === true, "an older 404 is remembered as missing");
  assert.equal(out.bySymbol.AAPL.shortPct, 40);
  assert.equal(out.market.latest[1], 49.2);
  // Second run: nothing new to fetch; still ok, no refetch of the missing day.
  const calls2 = [];
  const out2 = await fetchShortVolume({ prior: out, symbols: SYMS, sessionDates: ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", TODAY], todayEt: TODAY, nowIso: NOW, fetchImpl: async (u) => { calls2.push(u); throw new Error("boom"); } });
  assert.equal(calls2.length, 0);
  assert.equal(out2.ok, true);
  assert.equal(summarizeShortVolume(out2.bySymbol.TSLA.history).shortPct, 62.5);
  // Total failure with no prior carries nothing but says so.
  const bad = await fetchShortVolume({ prior: null, symbols: SYMS, sessionDates: ["2026-11-06", TODAY], todayEt: TODAY, nowIso: NOW, fetchImpl: async () => { throw new Error("down"); } });
  assert.equal(bad.ok, false);
  assert.equal(bad.stale, true);
});

// ---- O2 put/call
const cboeHtml = `<html><table><tr><th>Ratios</th><th>Value</th></tr><tr><td>TOTAL PUT/CALL RATIO</td><td>0.95</td></tr><tr><td>INDEX PUT/CALL RATIO</td><td>1.26</td></tr><tr><td>EXCHANGE TRADED PRODUCTS PUT/CALL RATIO</td><td>0.91</td></tr><tr><td>EQUITY PUT/CALL RATIO</td><td>0.59</td></tr><tr><td>CBOE VOLATILITY INDEX (VIX) PUT/CALL RATIO</td><td>1.49</td></tr><tr><td>SPX + SPXW PUT/CALL RATIO</td><td>1.22</td></tr></table>
<table><tr><td>SUM OF ALL PRODUCTS</td><td>7,752,661</td><td>7,339,138</td><td>15,091,799</td><td>412,161,934</td><td>306,294,001</td><td>718,455,935</td></tr><tr><td>EQUITY OPTIONS</td><td>2,749,110</td><td>1,609,514</td><td>4,358,624</td><td>1</td><td>2</td><td>3</td></tr></table></html>`;
ok("Cboe page parses ratios and volumes", () => {
  const p = parsePutCallPage(cboeHtml);
  assert.equal(p.ratios.total, 0.95);
  assert.equal(p.ratios.equity, 0.59);
  assert.equal(p.ratios.vix, 1.49);
  assert.equal(p.volume.total.puts, 7339138);
  assert.equal(p.volume.equity.oiTotal, 3);
});
// The live page (checked 2026-11-09): each product is a titled table of
// Name | Call | Put | Total with VOLUME and OPEN INTEREST rows.
const cboeLiveHtml = `<html><table><tr><th>Ratios</th><th>Value</th></tr><tr><td>TOTAL PUT/CALL RATIO</td><td>0.95</td></tr><tr><td>EQUITY PUT/CALL RATIO</td><td>0.59</td></tr><tr><td>EXCHANGE TRADED PRODUCTS PUT/CALL RATIO</td><td>0.91</td></tr></table>
<h4>SUM OF ALL PRODUCTS</h4><table><thead><tr><th>Name</th><th>Call</th><th>Put</th><th>Total</th></tr></thead><tbody><tr><td>VOLUME</td><td>7,752,661</td><td>7,339,138</td><td>15,091,799</td></tr><tr><td>OPEN INTEREST</td><td>412,161,934</td><td>306,294,001</td><td>718,455,935</td></tr></tbody></table>
<h4>EXCHANGE TRADED PRODUCTS</h4><table><tr><th>Name</th><th>Call</th><th>Put</th><th>Total</th></tr><tr><td>VOLUME</td><td>1,599,330</td><td>1,453,486</td><td>3,052,816</td></tr><tr><td>OPEN INTEREST</td><td>102,429,022</td><td>103,931,727</td><td>206,360,749</td></tr></table>
<h4>EQUITY OPTIONS</h4><table><tr><th>Name</th><th>Call</th><th>Put</th><th>Total</th></tr><tr><td>VOLUME</td><td>2,749,110</td><td>1,609,514</td><td>4,358,624</td></tr><tr><td>OPEN INTEREST</td><td>1</td><td>2</td><td>3</td></tr></table></html>`;
ok("Cboe live layout: titled product tables with VOLUME and OPEN INTEREST rows", () => {
  const p = parsePutCallPage(cboeLiveHtml);
  assert.equal(p.ratios.etp, 0.91);
  assert.deepEqual(p.volume.total, { calls: 7752661, puts: 7339138, total: 15091799, oiCalls: 412161934, oiPuts: 306294001, oiTotal: 718455935 });
  assert.equal(p.volume.etp.puts, 1453486);
  assert.equal(p.volume.equity.calls, 2749110);
  assert.equal(p.volume.equity.oiTotal, 3);
  assert.equal(p.volume.index, undefined);
});
okAsync("Cboe history backfills a few older sessions a build, and the z / percentile wait for 60", async () => {
  const days = [];
  for (let i = 0; i < 80; i++) days.push(new Date(Date.parse("2026-07-01T12:00:00Z") + i * 86400000).toISOString().slice(0, 10));
  const sessions = [...days, TODAY];
  const urls = [];
  const page = (u) => { urls.push(u); const d = u.slice(-10); const v = (0.5 + (Number(d.slice(-2)) % 7) / 20).toFixed(2); return cboeLiveHtml.replace("<td>0.59</td>", `<td>${v}</td>`); };
  let block = await fetchPutCall({ prior: null, todayEt: TODAY, sessionDates: sessions, nowIso: NOW, fetchImpl: async (u) => page(u) });
  assert.equal(block.history.length, 11, "latest session plus ten older ones");
  assert.equal(urls.length, 11);
  assert.equal(block.stats.equity.z250, null, "too few sessions for a z yet");
  assert.equal(block.stats.equity.n, 10);
  for (let i = 0; i < 6; i++) block = await fetchPutCall({ prior: block, todayEt: TODAY, sessionDates: sessions, nowIso: NOW, fetchImpl: async (u) => page(u) });
  assert.equal(block.history.length, 71);
  assert.equal(block.asOf, days[days.length - 1], "the latest read stays the newest session");
  assert.ok(block.stats.equity.z250 != null && block.stats.equity.pct250 != null, "60+ earlier sessions: the z and percentile read");
  const blocked = await fetchPutCall({ prior: block, todayEt: TODAY, sessionDates: sessions, nowIso: NOW, fetchImpl: async () => { throw new Error("HTTP 403"); } });
  assert.equal(blocked.history.length, 71, "a blocked page stops after three tries and keeps the history");
  const miss = await fetchPutCall({ prior: block, todayEt: TODAY, sessionDates: sessions, nowIso: NOW, fetchImpl: async () => "<html>maintenance</html>" });
  assert.ok(miss.backfillMisses.length >= 3, "a day with no table is remembered");
});
okAsync("Cboe fetch reads the last session once a day and carries forward on failure", async () => {
  const urls = [];
  const out = await fetchPutCall({ prior: null, todayEt: TODAY, sessionDates: ["2026-11-05", "2026-11-06", TODAY], nowIso: NOW, backfill: 0, fetchImpl: async (u) => { urls.push(u); return cboeHtml; } });
  assert.equal(out.ok, true);
  assert.equal(out.asOf, "2026-11-06");
  assert.ok(urls[0].endsWith("dt=2026-11-06"));
  assert.equal(out.history.length, 1);
  const again = await fetchPutCall({ prior: out, todayEt: TODAY, sessionDates: [], nowIso: NOW, fetchImpl: async () => { throw new Error("should not fetch"); } });
  assert.equal(again.ratios.total, 0.95);
  const failed = await fetchPutCall({ prior: { ...out, fetchedDate: "2026-11-06" }, todayEt: TODAY, sessionDates: ["2026-11-06", TODAY], nowIso: NOW, fetchImpl: async () => { throw new Error("HTTP 503"); } });
  assert.equal(failed.ok, true, "same session already stored counts as read");
  const failed2 = await fetchPutCall({ prior: { ...out, asOf: "2026-11-05", fetchedDate: "2026-11-06" }, todayEt: TODAY, sessionDates: ["2026-11-06", TODAY], nowIso: NOW, fetchImpl: async () => { throw new Error("HTTP 503"); } });
  assert.equal(failed2.ok, false);
  assert.equal(failed2.carriedForward, true);
  assert.equal(failed2.ratios.total, 0.95, "prior values ride along");
});

// ---- O3 borrow
const ibkrFile = `#BOF|2026.11.06|16:45:12\n#SYM|CUR|NAME|CON|ISIN|REBATERATE|FEERATE|AVAILABLE\nAAPL|USD|APPLE INC|265598|US0378331005|3.3|0.25|>10000000\nTSLA|USD|TESLA INC|76792991|US88160R1014|2.9|0.65|5000000\nHOOD|USD|ROBINHOOD|1|X|-8|12.5|150000\n${Array.from({ length: 120 }, (_, i) => `Z${i}|USD|Z|1|X|3|0.3|1000`).join("\n")}\n#EOF`;
ok("IBKR borrow file parses fee, rebate and capped availability", () => {
  const p = parseBorrowFile(ibkrFile, SYMS);
  assert.equal(p.asOf, "2026-11-06T16:45");
  assert.equal(p.bySymbol.AAPL.feePct, 0.25);
  assert.equal(p.bySymbol.AAPL.available, 10000000);
  assert.equal(p.bySymbol.AAPL.availableCapped, true);
  assert.equal(p.bySymbol.HOOD.rebatePct, -8);
  assert.ok(p.rows >= 120);
});
okAsync("IBKR fetch builds history and flags hard-to-borrow", async () => {
  const out = await fetchBorrow({ prior: null, symbols: SYMS, todayEt: TODAY, nowIso: NOW, readImpl: async () => ibkrFile });
  assert.equal(out.ok, true);
  assert.equal(out.untested, true);
  assert.equal(out.universe.hardToBorrow, 1);
  assert.equal(out.bySymbol.NVDA.missing, true);
  assert.deepEqual(out.bySymbol.TSLA.history, [[TODAY, 0.65, 5000000]]);
  const carried = await fetchBorrow({ prior: { ...out, fetchedDate: "2026-11-06" }, symbols: SYMS, todayEt: TODAY, nowIso: NOW, readImpl: async () => { throw new Error("ftp blocked"); } });
  assert.equal(carried.ok, false);
  assert.equal(carried.bySymbol.TSLA.feePct, 0.65);
});
okAsync("IBKR borrow read is off by default and carries nothing", async () => {
  const prevEnv = process.env.CROWD_BORROW;
  delete process.env.CROWD_BORROW;
  try {
    const off = await fetchBorrow({ prior: { ok: true, bySymbol: { TSLA: { feePct: 0.65 } } }, symbols: SYMS, todayEt: TODAY, nowIso: NOW });
    assert.equal(off.disabled, true);
    assert.equal(off.ok, false);
    assert.equal(off.carriedForward, false);
    assert.deepEqual(off.bySymbol, {});
    process.env.CROWD_BORROW = "0";
    const forced = await fetchBorrow({ prior: null, symbols: SYMS, todayEt: TODAY, nowIso: NOW, readImpl: async () => ibkrFile });
    assert.equal(forced.disabled, true, "CROWD_BORROW=0 wins even in tests");
  } finally {
    if (prevEnv == null) delete process.env.CROWD_BORROW; else process.env.CROWD_BORROW = prevEnv;
  }
});

// ---- O4 COT
const cotRows = [];
for (let w = 0; w < 10; w++) {
  const d = new Date(Date.UTC(2026, 8, 1 + w * 7)).toISOString().slice(0, 10);
  cotRows.push({ report_date_as_yyyy_mm_dd: `${d}T00:00:00.000`, market_and_exchange_names: "E-MINI S&P 500 - CHICAGO MERCANTILE EXCHANGE", cftc_contract_market_code: "13874A", open_interest_all: String(2000000 + w * 1000), dealer_positions_long_all: "100000", dealer_positions_short_all: "300000", asset_mgr_positions_long: "1200000", asset_mgr_positions_short: "400000", lev_money_positions_long: String(300000 + w * 5000), lev_money_positions_short: "500000", other_rept_positions_long: "50000", other_rept_positions_short: "40000", nonrept_positions_long_all: "100000", nonrept_positions_short_all: "90000" });
}
ok("COT contract read nets the groups and keeps weekly history", () => {
  const c = buildCotContract(COT_CONTRACTS[0], cotRows);
  assert.equal(c.asOf, "2026-11-03");
  assert.equal(c.groups.levFund.net, 345000 - 500000);
  assert.equal(c.groups.levFund.change, 5000);
  assert.equal(c.groups.assetMgr.net, 800000);
  assert.equal(c.history.length, 10);
  assert.ok(c.groups.levFund.z3y > 0);
});
// Twice a week since 2026-12-16: Monday positions (published Wednesday) and
// Wednesday positions (published Friday).
const cotRow = (date, lev) => ({ report_date_as_yyyy_mm_dd: `${date}T00:00:00.000`, open_interest_all: "2000000", lev_money_positions_long: String(500000 + lev), lev_money_positions_short: "500000", asset_mgr_positions_long: "800000", asset_mgr_positions_short: "0" });
const cotDay = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
ok("COT change is against the report a week earlier, not the row before", () => {
  const es = (rows) => buildCotContract(COT_CONTRACTS[0], rows);
  const rows = [cotRow("2026-12-01", -248360), cotRow("2026-12-08", -228878), cotRow("2026-12-14", -158377)];
  assert.equal(es(rows).groups.levFund.change, 70501, "Monday report against the Tuesday six days before");
  rows.push(cotRow("2026-12-16", -176284));
  const wed = es(rows);
  assert.equal(wed.asOf, "2026-12-16");
  assert.equal(wed.groups.levFund.change, 52594, "not the two-day -17,907");
  assert.deepEqual(wed.history.map((h) => h[0]), ["2026-12-01", "2026-12-08", "2026-12-16"]);
  rows.push(cotRow("2026-12-21", -150000));
  assert.equal(es(rows).groups.levFund.change, 8377, "Monday against Monday");
});
ok("COT three-year window stays three years with two reports a week", () => {
  const rows = [];
  for (let w = 0; w < 200; w++) for (const d of [0, 2]) rows.push(cotRow(cotDay("2026-12-14", w * 7 + d), w * 10 + d));
  const c = buildCotContract(COT_CONTRACTS[0], rows);
  assert.equal(c.history.length, COT_WEEKS);
  assert.equal((Date.parse(c.asOf) - Date.parse(c.history[0][0])) / 86400000, (COT_WEEKS - 1) * 7);
});
ok("COT weekly history is untouched, holiday Mondays included", () => {
  const dates = ["2025-10-28", "2025-11-04", "2025-11-10", "2025-11-18", "2025-11-25"];
  assert.deepEqual(weeklyReads(dates.map((date) => ({ date }))).map((r) => r.date), dates);
  assert.deepEqual(weeklyReads([]), []);
});
okAsync("COT fetch filters codes, carries on failure", async () => {
  const out = await fetchCot({ prior: null, todayEt: TODAY, nowIso: NOW, fetchImpl: async (u) => { assert.ok(u.includes("13874A")); return cotRows; } });
  assert.equal(out.ok, true);
  assert.ok(out.contracts.ES);
  assert.equal(out.contracts.NQ, undefined);
  const c = await fetchCot({ prior: { ...out, fetchedDate: "2026-11-06" }, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => [] });
  assert.equal(c.ok, false);
  assert.ok(c.contracts.ES);
});

// Review 2026-11-22: a read that lacks the report due is read again after the
// 15:30 ET release (up to the 16:10 ET bake) (2026-11-20 is a Friday; 15:35 ET = 20:35Z in EST).
okAsync("COT re-reads after a release", async () => {
  const fri = "2026-11-20";
  const morning = { ok: true, stale: false, fetchedAt: "2026-11-20T15:03:00.000Z", fetchedDate: fri, asOf: "2026-11-10", contracts: {} };
  assert.equal(cotReleaseReread(morning, fri, "2026-11-20T20:30:00.000Z"), false, "before 15:35 ET");
  assert.equal(cotReleaseReread(morning, fri, "2026-11-20T21:10:00.000Z"), true, "16:10 ET bake re-reads");
  assert.equal(cotReleaseReread({ ...morning, fetchedAt: "2026-11-20T20:40:00.000Z" }, fri, "2026-11-20T21:20:00.000Z"), true, "a 15:40 ET read that still lacks the report gets the 16:10 bake's try");
  assert.equal(cotReleaseReread({ ...morning, fetchedAt: "2026-11-20T21:10:00.000Z" }, fri, "2026-11-20T21:40:00.000Z"), false, "no more tries after 16:05 ET");
  assert.equal(cotReleaseReread({ ...morning, asOf: "2026-11-18" }, fri, "2026-11-20T21:10:00.000Z"), false, "already holds Wednesday's positions");
  const at = (day, asOf, utc = "21:10") => cotReleaseReread({ ...morning, asOf, fetchedAt: `${day}T15:03:00.000Z`, fetchedDate: day }, day, `${day}T${utc}:00.000Z`);
  assert.equal(at("2026-12-23", "2026-12-16"), true, "Wednesday: Monday's positions are out");
  assert.equal(at("2026-12-23", "2026-12-16", "20:30"), false, "Wednesday before 15:35 ET");
  assert.equal(at("2026-12-23", "2026-12-21"), false, "Wednesday, already holds Monday's positions");
  assert.equal(at("2026-12-24", "2026-12-21"), false, "Thursday, nothing new is due");
  assert.equal(at("2026-12-28", "2026-12-21"), true, "Monday after a holiday Friday: Wednesday's positions are late");
  assert.equal(at("2026-12-28", "2026-12-23"), false, "Monday, holds Wednesday's positions");
  assert.equal(at("2026-12-29", "2026-12-23"), false, "Tuesday, nothing new is due");
  assert.equal(at("2026-12-26", "2026-12-16"), false, "never on a weekend");
  let calls = 0;
  const kept = await fetchCot({ prior: morning, todayEt: fri, nowIso: "2026-11-20T18:00:00.000Z", fetchImpl: async () => { calls++; return cotRows; } });
  assert.equal(calls, 0); assert.equal(kept.asOf, "2026-11-10");
  const fresh = await fetchCot({ prior: morning, todayEt: fri, nowIso: "2026-11-20T21:10:00.000Z", fetchImpl: async () => { calls++; return cotRows; } });
  assert.equal(calls, 1); assert.equal(fresh.ok, true); assert.equal(fresh.fetchedAt, "2026-11-20T21:10:00.000Z");
});

// ---- R1 Reddit
const apeBody = { count: 2, pages: 1, current_page: 1, results: [{ rank: 1, ticker: "TSLA", name: "Tesla", mentions: 900, upvotes: 5000, rank_24h_ago: 2, mentions_24h_ago: 600 }, { rank: 2, ticker: "GME", name: "GameStop", mentions: 300, upvotes: 100, rank_24h_ago: 1, mentions_24h_ago: 900 }] };
ok("ApeWisdom rows parse", () => {
  const rows = parseRedditRows(apeBody);
  assert.equal(rows[0].symbol, "TSLA");
  assert.equal(rows[1].mentions24hAgo, 900);
});
okAsync("Reddit fetch marks tracked names, keeps the top list and a per-name history", async () => {
  const out = await fetchReddit({ prior: null, symbols: SYMS, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => apeBody });
  assert.equal(out.ok, true);
  assert.equal(out.top[0].tracked, true);
  assert.equal(out.top[1].tracked, false);
  assert.equal(out.bySymbol.TSLA.sharePct, 75);
  assert.equal(out.bySymbol.AAPL.mentions, 0);
  assert.equal(out.bySymbol.TSLA.history.length, 1);
  const soon = await fetchReddit({ prior: out, symbols: SYMS, todayEt: TODAY, nowIso: "2026-11-09T15:20:00.000Z", fetchImpl: async () => { throw new Error("no"); } });
  assert.equal(soon.ok, true, "within the hour the prior read stands");
  const later = await fetchReddit({ prior: out, symbols: SYMS, todayEt: TODAY, nowIso: "2026-11-09T17:20:00.000Z", fetchImpl: async () => { throw new Error("HTTP 429"); } });
  assert.equal(later.ok, false);
  assert.equal(later.top[0].symbol, "TSLA");
});

// ---- R2 Wikipedia
ok("Wikipedia rows parse and every tracked name has a decision", () => {
  const rows = parseWikiRows({ items: [{ timestamp: "2026110500", views: 12000 }, { timestamp: "2026110600", views: 15000 }] });
  assert.deepEqual(rows, [["2026-11-05", 12000], ["2026-11-06", 15000]]);
  for (const sym of TICKERS) assert.ok(sym in WIKI_TITLES, `${sym} needs a Wikipedia title (or null)`);
});
okAsync("Wikipedia fetch asks only for missing days and summarizes", async () => {
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(u);
    if (u.includes("/w/api.php")) return { batchcomplete: true, query: { pages: [] } };
    const m = u.match(/daily\/(\d{8})\/(\d{8})$/);
    const items = [];
    for (let d = new Date(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}T00:00:00Z`); d.toISOString().slice(0, 10).replace(/-/g, "") <= m[2]; d = new Date(d.getTime() + 86400000)) {
      items.push({ timestamp: `${d.toISOString().slice(0, 10).replace(/-/g, "")}00`, views: 1000 });
    }
    return { items };
  };
  const out = await fetchWikipedia({ prior: null, symbols: SYMS, todayEt: TODAY, nowIso: NOW, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.covered, 5, "all five fixture names have a Wikipedia title");
  assert.equal(out.bySymbol.AAPL.history.length, 60);
  assert.equal(out.bySymbol.AAPL.ratio30, 1);
  const n = urls.length;
  const next = await fetchWikipedia({ prior: { ...out, fetchedDate: "2026-11-08" }, symbols: SYMS, todayEt: TODAY, nowIso: NOW, fetchImpl });
  assert.equal(urls.length, n, "history already through yesterday: no new requests");
  assert.equal(next.ok, true);
});
ok("Wikipedia title check follows normalization and redirects", () => {
  const body = { query: {
    normalized: [{ from: "ASML_Holding", to: "ASML Holding" }, { from: "Nvidia", to: "Nvidia" }],
    redirects: [{ from: "ASML Holding", to: "ASML" }],
    pages: [{ title: "ASML" }, { title: "Nvidia" }, { title: "Gone Corp", missing: true }],
  } };
  assert.deepEqual(parseTitleResolution(body, ["ASML_Holding", "Nvidia", "Gone_Corp"]), { ASML_Holding: "ASML", Nvidia: "Nvidia", Gone_Corp: null });
});
okAsync("Wikipedia reads the canonical article, lines names up on one day and retries late ones", async () => {
  const titles = { AAPL: "Apple_Inc.", TSLA: "Tesla_Redirect", NVDA: "Nvidia", SPY: "Gone_Page", HOOD: null };
  const asked = [];
  let lateNvda = true;
  const fetchImpl = async (u) => {
    if (u.includes("/w/api.php")) {
      asked.push("resolve");
      return { query: { redirects: [{ from: "Tesla Redirect", to: "Tesla, Inc." }], pages: [{ title: "Apple Inc." }, { title: "Tesla, Inc." }, { title: "Nvidia" }, { title: "Gone Page", missing: true }] } };
    }
    const title = decodeURIComponent(u.split("/user/")[1].split("/daily/")[0]);
    asked.push(title);
    const m = u.match(/daily\/(\d{8})\/(\d{8})$/);
    const items = [];
    for (let d = new Date(`${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}T00:00:00Z`); d.toISOString().slice(0, 10).replace(/-/g, "") <= m[2]; d = new Date(d.getTime() + 86400000)) {
      const day = d.toISOString().slice(0, 10);
      if (title === "Nvidia" && lateNvda && day === "2026-11-08") continue;
      items.push({ timestamp: `${day.replace(/-/g, "")}00`, views: day === "2026-11-08" ? 3000 : 1000 });
    }
    return { items };
  };
  const prior = { ok: true, fetchedDate: "2026-11-08", titlesCheckedAt: "2026-11-01", resolvedTitles: {}, bySymbol: { TSLA: { title: "Tesla_Redirect", history: [["2026-11-07", 40]] } } };
  const out = await fetchWikipedia({ prior, symbols: SYMS, todayEt: TODAY, nowIso: NOW, fetchImpl, titles });
  assert.equal(asked[0], "resolve", "a week-old title check runs again");
  assert.equal(out.bySymbol.TSLA.title, "Tesla,_Inc.", "the redirect's article is counted");
  assert.equal(out.bySymbol.TSLA.history.length, 60, "a renamed title starts its history again");
  assert.equal(out.bySymbol.SPY, undefined, "a missing article is left out");
  assert.ok(out.renamed.includes("Tesla_Redirect -> Tesla,_Inc."));
  assert.equal(out.asOf, "2026-11-08", "most names reached Saturday");
  assert.equal(out.bySymbol.NVDA.behind, true);
  assert.equal(out.bySymbol.NVDA.date, "2026-11-07");
  assert.equal(out.bySymbol.AAPL.ratio30, 3);
  assert.equal(out.complete, false);
  lateNvda = false;
  asked.length = 0;
  const later = await fetchWikipedia({ prior: out, symbols: SYMS, todayEt: TODAY, nowIso: "2026-11-09T16:05:00.000Z", fetchImpl, titles });
  assert.deepEqual(asked, ["Nvidia"], "a later build that day asks only for the late name");
  assert.equal(later.complete, true);
  assert.equal(later.bySymbol.NVDA.date, "2026-11-08");
  asked.length = 0;
  const done = await fetchWikipedia({ prior: later, symbols: SYMS, todayEt: TODAY, nowIso: "2026-11-09T18:05:00.000Z", fetchImpl, titles });
  assert.equal(asked.length, 0, "complete for the day: no more requests");
  assert.equal(done.ok, true);
});

// ---- R3 leveraged flows
const singles = { NVDA: { bull: { sym: "NVDL", lev: 2 }, bear: { sym: "NVDD", lev: -1 } } };
const groups = { nasdaq: { label: "Nasdaq-100", kind: "index", proxy: "QQQ", bull: { sym: "TQQQ", lev: 3 }, bear: { sym: "SQQQ", lev: -3 } } };
ok("leveraged fund list and quote read", () => {
  const funds = levFundList(singles, groups);
  assert.equal(funds.length, 4);
  assert.equal(funds[0].label, "NVDA +2x");
  const q = quoteRead({ sharesOutstanding: 1000000, navPrice: 50.123, netAssets: null, regularMarketPrice: 50.2 });
  assert.equal(q.netAssets, 50123000);
});
okAsync("leveraged flows derive dollars from share-count changes", async () => {
  const funds = levFundList(singles, groups);
  const prior = { fetchedDate: "2026-11-06", rows: funds.map((f) => ({ ...f, history: [["2026-11-06", 1000000, 50, 50000000]] })) };
  const out = await fetchLevFlows({ prior, funds, enabled: true, todayEt: TODAY, nowIso: NOW, quoteFn: async (syms) => syms.map((s) => ({ symbol: s, sharesOutstanding: 1100000, navPrice: 52, netAssets: 57200000 })) });
  assert.equal(out.ok, true);
  assert.equal(out.rows[0].flowShares1d, 100000);
  assert.equal(out.rows[0].flowUsd1d, 5200000);
  assert.equal(out.withShares, 4);
  const failed = await fetchLevFlows({ prior: out, funds, enabled: true, todayEt: "2026-11-10", nowIso: NOW, quoteFn: async () => { throw new Error("yahoo down"); } });
  assert.equal(failed.ok, false);
  assert.equal(failed.rows.length, 4);
});
okAsync("leveraged flows fall back to net assets net of the NAV move when share counts are missing", async () => {
  // 50M at NAV 50 -> NAV 52 with no creations = 52M; 57.2M held = 5.2M created.
  assert.equal(assetFlowUsd(["d", null, 52, 57200000], ["d0", null, 50, 50000000]), 5200000);
  assert.equal(assetFlowUsd(["d", null, 52, null], ["d0", null, 50, 50000000]), null);
  const funds = levFundList(singles, groups);
  const prior = { fetchedDate: "2026-11-06", rows: funds.map((f) => ({ ...f, history: [["2026-11-06", null, 50, 50000000]] })) };
  const out = await fetchLevFlows({ prior, funds, enabled: true, todayEt: TODAY, nowIso: NOW, quoteFn: async (syms) => syms.map((s) => ({ symbol: s, navPrice: 52, netAssets: 57200000 })) });
  assert.equal(out.withShares, 0);
  assert.equal(out.withFlow, 4);
  assert.equal(out.rows[0].flowUsd1d, 5200000);
  assert.equal(out.rows[0].flowBasis, "assets");
  assert.equal(out.rows[0].flowUsd5d, null);
  assert.equal(out.totals.bullUsd1d, 10400000);
  assert.equal(out.totals.bullUsd5d, null, "no 5-day flow measured is empty, not $0");
  const first = await fetchLevFlows({ prior: {}, funds, enabled: true, todayEt: TODAY, nowIso: NOW, quoteFn: async (syms) => syms.map((s) => ({ symbol: s, navPrice: 52, netAssets: 57200000 })) });
  assert.equal(first.totals.bullUsd1d, null);
  assert.equal(first.withFlow, 0);
  assert.equal(first.aged, false, "a first read has nothing to compare, so it is not aged");
  assert.equal(out.aged, false);
  // Two stored days with frozen net assets: quotes came back but no flow can be measured.
  const flatPrior = { fetchedDate: "2026-11-06", rows: funds.map((f) => ({ ...f, history: [["2026-11-06", null, 50, 57200000]] })) };
  const flat = await fetchLevFlows({ prior: flatPrior, funds, enabled: true, todayEt: TODAY, nowIso: NOW, quoteFn: async (syms) => syms.map((s) => ({ symbol: s, navPrice: 52, netAssets: 57200000 })) });
  assert.equal(flat.withFlow, 0);
  assert.equal(flat.aged, true, "no measurable flow over two stored days is aged, not ok");
  assert.ok(/no fund has a flow/.test(flat.agedWhy));
});
ok("a flat (stale) net-asset figure gives no flow, not a flow equal to the NAV move", () => {
  // Live NVDL 2026-11-10..12: net assets 2,931,027,200 every day while NAV fell 20.91 -> 17.42.
  const live = [["2026-11-10", null, 20.37, 2931027200], ["2026-11-11", null, 20.91, 2931027200], ["2026-11-12", null, 17.42, 2931027200]];
  assert.equal(assetFlowUsd(live[2], live[1]), null);
  const f = flowsFrom(live);
  assert.equal(f.flowUsd1d, null);
  assert.equal(f.flowBasis, null);
  assert.equal(f.assetsChg5dPct, null);
  // One stale day inside the 5-day window blanks the 5-day flow but not a fresh 1-day one.
  const mixed = [["d0", null, 50, 50e6], ["d1", null, 51, 51e6], ["d2", null, 51, 51e6], ["d3", null, 52, 53e6], ["d4", null, 52, 54e6], ["d5", null, 53, 56e6]];
  const g = flowsFrom(mixed);
  assert.equal(g.flowUsd5d, null);
  assert.equal(g.flowUsd1d, Math.round(56e6 - 54e6 * (53 / 52)));
  assert.equal(g.flowBasis, "assets");
});

// ---- R4 Stocktwits
ok("Stocktwits trending parses and watchers read from the chain", () => {
  const t = parseTrending({ symbols: [{ symbol: "TSLA", title: "Tesla", watchlist_count: 1200000 }] });
  assert.equal(t[0].watchers, 1200000);
  assert.equal(watchersFromChain({ social: { sources: { stocktwits: { watchers: 55 } } } }), 55);
  assert.equal(watchersFromChain({ social: { sources: { stocktwits: { watchers: 55, stale: true } } } }), null);
});
okAsync("Stocktwits crowd block keeps watcher history and trending", async () => {
  const chains = { TSLA: { social: { msgCount24h: 40, sources: { stocktwits: { watchers: 1200000 } } } }, AAPL: { social: { sources: { stocktwits: { watchers: 900000 } } } } };
  const prior = { bySymbol: { TSLA: { history: [["2026-11-02", 1100000]] } } };
  const out = await fetchStocktwitsCrowd({ prior, symbols: SYMS, chains, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => ({ symbols: [{ symbol: "GME", title: "GameStop", watchlist_count: 1 }] }) });
  assert.equal(out.ok, true);
  assert.equal(out.covered, 2);
  assert.equal(out.bySymbol.TSLA.change1d, 100000);
  assert.equal(out.trending[0].tracked, false);
  const noTrend = await fetchStocktwitsCrowd({ prior: out, symbols: SYMS, chains, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => { throw new Error("HTTP 429"); } });
  assert.equal(noTrend.trendingStale, true);
  assert.equal(noTrend.trending.length, 1);
});

// ---- S3 margin debt
const finraHtml = `<table><tr><th>Month/Year</th><th>Debit Balances in Customers' Securities Margin Accounts</th><th>Free Credit Balances in Customers' Cash Accounts</th><th>Free Credit Balances in Customers' Securities Margin Accounts</th></tr>
<tr><td>Sep-26</td><td>1,480,054</td><td>180,000</td><td>230,000</td></tr><tr><td>Aug-26</td><td>1,400,000</td><td>170,000</td><td>220,000</td></tr><tr><td>Sep-25</td><td>1,000,000</td><td>150,000</td><td>200,000</td></tr></table>`;
ok("FINRA margin page parses months in $ millions", () => {
  assert.equal(monthKey("Sep-26"), "2026-09");
  assert.equal(monthKey("Sep 2026"), "2026-09");
  const rows = parseMarginPage(finraHtml);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].debit, 1480054);
  const s = summarizeMargin(rows);
  assert.equal(s.month, "2026-09");
  assert.equal(s.yoyPct, 48);
  assert.equal(s.momPct, 5.7);
  assert.equal(s.peak.fromPeakPct, 0);
});
okAsync("margin debt accumulates months across builds", async () => {
  const prior = { fetchedDate: "2026-10-20", rows: [{ month: "2024-01", debit: 700000, creditCash: 1, creditMargin: 1 }] };
  const out = await fetchMarginDebt({ prior, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => finraHtml });
  assert.equal(out.rows.length, 4);
  assert.equal(out.asOf, "2026-09");
});

// ---- P2 Kalshi
const kalshiEvents = { events: [{ event_ticker: "KXINX-26NOV09", title: "S&P 500 close on Nov 9", markets: [
  { ticker: "A", yes_sub_title: "6,900 or below", strike_type: "less", cap_strike: 6900, yes_bid_dollars: "0.08", yes_ask_dollars: "0.12", volume: 100, close_time: "2026-11-09T21:00:00Z" },
  { ticker: "B", yes_sub_title: "6,900 to 6,950", strike_type: "between", floor_strike: 6900, cap_strike: 6950, yes_bid: 30, yes_ask: 34, volume: 300, close_time: "2026-11-09T21:00:00Z" },
  { ticker: "C", yes_sub_title: "6,950 to 7,000", strike_type: "between", floor_strike: 6950, cap_strike: 7000, yes_bid_dollars: "0.40", yes_ask_dollars: "0.44", volume: 500, close_time: "2026-11-09T21:00:00Z" },
  { ticker: "D", yes_sub_title: "7,000 or above", strike_type: "greater", floor_strike: 7000, yes_bid_dollars: "0.12", yes_ask_dollars: "0.16", volume: 100, close_time: "2026-11-09T21:00:00Z" },
] }] };
ok("Kalshi range markets give an implied distribution", () => {
  const m = compactMarket(kalshiEvents.events[0].markets[1]);
  assert.equal(m.prob, 0.32);
  const dist = rangeDistribution(kalshiEvents.events[0].markets.map(compactMarket));
  assert.ok(dist.impliedMean > 6950 && dist.impliedMean < 6990, String(dist.impliedMean));
  assert.equal(dist.mostLikely.floor, 6950);
  assert.equal(dist.buckets.length, 4);
  assert.ok(Math.abs(dist.buckets.reduce((a, b) => a + b.prob, 0) - 1) < 0.01);
});
ok("Kalshi threshold ladder finds the median", () => {
  const markets = [
    { ticker: "a", strike_type: "greater", floor_strike: 0.2, yes_bid_dollars: "0.90", yes_ask_dollars: "0.92" },
    { ticker: "b", strike_type: "greater", floor_strike: 0.3, yes_bid_dollars: "0.58", yes_ask_dollars: "0.62" },
    { ticker: "c", strike_type: "greater", floor_strike: 0.4, yes_bid_dollars: "0.20", yes_ask_dollars: "0.24" },
  ].map(compactMarket);
  const l = thresholdLadder(markets);
  assert.equal(l.levels, 3);
  assert.ok(l.median > 0.3 && l.median < 0.4, String(l.median));
});
ok("CPI comes out in tenths, so a 0.1 step reads its ladder half a step up", () => {
  const markets = [[0.2, "0.90"], [0.3, "0.60"], [0.4, "0.22"]].map(([f, p]) => compactMarket({ ticker: `T${f}`, strike_type: "greater", floor_strike: f, yes_bid_dollars: p, yes_ask_dollars: p }));
  const plain = thresholdLadder(markets);
  const l = thresholdLadder(markets, 0.1);
  assert.ok(Math.abs(l.median - plain.median - 0.05) < 1e-9, `${plain.median} -> ${l.median}`);
  assert.deepEqual(l.rows.map((r) => r.at), [0.25, 0.35, 0.45]);
  assert.deepEqual(l.rows.map((r) => r.level), [0.2, 0.3, 0.4], "the level stays as the contract words it");
  assert.equal(plain.rows[0].at, undefined);
  const cpi = KALSHI_SERIES.find((d) => d.ticker === "KXCPI");
  const ev = [{ event_ticker: "KXCPI-26DEC", title: "CPI", markets: markets.map((m) => ({ ticker: m.ticker, strike_type: "greater", floor_strike: m.floor, close_time: "2027-01-13T13:29:00Z", yes_bid_dollars: String(m.prob), yes_ask_dollars: String(m.prob) })) }];
  assert.equal(buildKalshiSeries(cpi, ev)[0].ladder.median, l.median, "the CPI series carries the step");
});
okAsync("Kalshi history kept at the old reading moves up half a step once", async () => {
  const def = KALSHI_SERIES.find((d) => d.ticker === "KXU3");
  const { step, ...oldDef } = def;
  const body = { events: [{ event_ticker: "KXU3-26DEC", title: "Unemployment", markets: [[4.1, "0.80"], [4.2, "0.20"]].map(([f, p]) => ({ ticker: `U${f}`, strike_type: "greater", floor_strike: f, close_time: "2027-01-08T13:29:00Z", yes_bid_dollars: p, yes_ask_dollars: p })) }] };
  const prior = { series: { KXU3: { ...oldDef, ok: true, events: [], history: [["2026-11-05", 4.15, 10], ["2026-11-06", null, 10]] } } };
  const first = await fetchKalshi({ prior, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => body, series: [def] });
  assert.deepEqual(first.series.KXU3.history, [["2026-11-05", 4.2, 10, 0.1], ["2026-11-06", null, 10, 0.1], [TODAY, 4.2, first.series.KXU3.history[2][2], 0.1]]);
  assert.equal(first.series.KXU3.step, step);
  const second = await fetchKalshi({ prior: first, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => body, series: [def] });
  assert.deepEqual(second.series.KXU3.history, first.series.KXU3.history, "a second build leaves it alone");
  const failed = await fetchKalshi({ prior, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => { throw new Error("down"); }, series: [def] });
  assert.equal(failed.series.KXU3.history[0][1], 4.15, "a failed read keeps the old line, unmarked");
  assert.equal(failed.series.KXU3.step, undefined);
  const later = await fetchKalshi({ prior: failed, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => body, series: [def] });
  assert.equal(later.series.KXU3.history[0][1], 4.2, "so the next good read still moves it");
  // A build on the older code in between: it drops the series' step, keeps the
  // marked days and adds its own day unmarked at the old reading.
  const { step: _, ...older } = first.series.KXU3;
  const between = { series: { KXU3: { ...older, history: [...older.history, ["2099-01-01", 4.15, 10]] } } };
  const back = await fetchKalshi({ prior: between, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => body, series: [def] });
  assert.deepEqual(back.series.KXU3.history.slice(0, 3), first.series.KXU3.history, "marked days never move again");
  assert.deepEqual(back.series.KXU3.history[3], ["2099-01-01", 4.2, 10, 0.1], "the day the older code added moves once");
});
ok("Kalshi live shapes: fixed-point counts, x.9999 strikes, tails, claims and recession odds", () => {
  const m = compactMarket({ ticker: "T", strike_type: "greater", floor_strike: 7699.9999, yes_bid_dollars: "0.10", yes_ask_dollars: "0.14", volume_fp: "2540.03", open_interest_fp: "1786.01" });
  assert.equal(m.floor, 7700);
  assert.equal(m.volume, 2540.03);
  assert.equal(m.openInterest, 1786.01);
  // A wide open-ended tail out-prices every bounded bucket but is not "most likely".
  const dist = rangeDistribution([
    { ticker: "a", floor: 7600, cap: 7649.99, prob: 0.2 }, { ticker: "b", floor: 7650, cap: 7699.99, prob: 0.25 }, { ticker: "c", floor: 7700, cap: null, prob: 0.4 },
  ]);
  assert.equal(dist.mostLikely.floor, 7650);
  assert.ok(dist.impliedMean != null && dist.tail == null, "a 40% tail still has a mean");
  // The ladder drifted away from the market: almost all the odds sit in the
  // low tail (Nov 20: S&P near 6,940, 98.5% in "7,224.99 or below").
  const drift = rangeDistribution([
    { ticker: "lo", floor: null, cap: 7224.99, prob: 0.985 }, { ticker: "m", floor: 7225, cap: 7249.99, prob: 0.01 }, { ticker: "h", floor: 7250, cap: 7274.99, prob: 0.005 },
  ]);
  assert.equal(drift.impliedMean, null, "no mean from a tail's guessed midpoint");
  assert.equal(drift.band80, null);
  assert.deepEqual([drift.tail.side, drift.tail.level], ["below", 7224.99]);
  const claims = buildKalshiSeries({ ticker: "KXJOBLESSCLAIMS", kind: "threshold", unit: "k", scale: 1000, maxEvents: 1 }, [{ event_ticker: "KXJOBLESSCLAIMS-26NOV", title: "Claims", markets: [
    { ticker: "x1", strike_type: "greater_or_equal", floor_strike: 210000, last_price_dollars: "0.80", yes_bid_dollars: "0.79", yes_ask_dollars: "0.81" },
    { ticker: "x2", strike_type: "greater_or_equal", floor_strike: 220000, last_price_dollars: "0.40", yes_bid_dollars: "0.39", yes_ask_dollars: "0.41" },
  ] }]);
  assert.equal(claims[0].ladder.levels, 2, "greater_or_equal strikes read as above-levels");
  assert.equal(claims[0].ladder.median, 217.5, "levels in thousands");
  const rec = buildKalshiSeries({ ticker: "KXRECSSNBER", kind: "binary", maxEvents: 2 }, [
    { event_ticker: "KXRECSSNBER-27", title: "Recession in 2027?", markets: [{ ticker: "r27", yes_sub_title: "Yes", last_price_dollars: "0.2000", yes_bid_dollars: "0.19", yes_ask_dollars: "0.21", close_time: "2027-12-31T00:00:00Z", volume_fp: "970468.66" }] },
    { event_ticker: "KXRECSSNBER-26", title: "Recession this year?", markets: [{ ticker: "r26", yes_sub_title: "Starts", last_price_dollars: "0.0300", yes_bid_dollars: "0.02", yes_ask_dollars: "0.04", close_time: "2026-12-31T00:00:00Z", volume_fp: "4133314.73" }] },
  ]);
  assert.equal(rec.length, 2);
  assert.equal(rec[0].eventTicker, "KXRECSSNBER-26", "soonest first");
  assert.equal(rec[1].binary.prob, 0.2);
});
okAsync("Kalshi binary series headline the furthest year", async () => {
  const body = { events: [
    { event_ticker: "KXRECSSNBER-26", title: "Recession this year?", markets: [{ ticker: "r26", last_price_dollars: "0.03", yes_bid_dollars: "0.02", yes_ask_dollars: "0.04", close_time: "2026-12-31T00:00:00Z", volume_fp: "100" }] },
    { event_ticker: "KXRECSSNBER-27", title: "Recession in 2027?", markets: [{ ticker: "r27", last_price_dollars: "0.20", yes_bid_dollars: "0.19", yes_ask_dollars: "0.21", close_time: "2027-12-31T00:00:00Z", volume_fp: "50" }] },
  ] };
  const out = await fetchKalshi({ prior: null, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => body, series: [{ ticker: "KXRECSSNBER", label: "US recession", kind: "binary", group: "macro", maxEvents: 2 }] });
  assert.equal(out.series.KXRECSSNBER.headline.prob, 0.2);
  assert.deepEqual(out.series.KXRECSSNBER.history[0], [TODAY, 0.2, 50]);
});
okAsync("Kalshi fetch keeps per-series carry-forward", async () => {
  const out = await fetchKalshi({ prior: null, todayEt: TODAY, nowIso: NOW, fetchImpl: async (u) => (u.includes("KXINX") ? kalshiEvents : { events: [] }), series: [{ ticker: "KXINX", label: "S&P 500 close", kind: "range", group: "index", maxEvents: 2 }, { ticker: "KXCPI", label: "CPI", kind: "threshold", group: "macro", maxEvents: 1 }] });
  assert.equal(out.ok, true);
  assert.equal(out.seriesOk, 1);
  assert.ok(out.series.KXINX.headline.impliedMean > 6900);
  assert.equal(out.series.KXCPI.ok, false);
  assert.equal(out.series.KXINX.history.length, 1);
});
okAsync("Kalshi series between releases is not a failure, and a long gap is", async () => {
  const def = { ticker: "KXU3", label: "Unemployment rate", kind: "threshold", group: "macro", maxEvents: 2 };
  const settled = new Date(Date.parse(NOW) - 3 * 3600000).toISOString();
  const prior = { series: { KXU3: { ...def, ok: true, events: [{ eventTicker: "KXU3-26NOV", closeTime: settled, markets: [] }], history: [["2026-11-30", 4.05, 10]] } } };
  const out = await fetchKalshi({ prior, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => ({ events: [] }), series: [def] });
  const s = out.series.KXU3;
  assert.equal(out.ok, true);
  assert.equal(out.error, null);
  assert.ok(s.ok === true && s.between === true && s.stale === false && !s.carriedForward);
  assert.deepEqual(s.events, [], "a settled event's odds are not carried as current");
  assert.equal(s.history.length, 1);
  assert.equal(s.lastCloseTime, settled);
  // Next run: still between, measured from the same settled close.
  const again = await fetchKalshi({ prior: out, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => ({ events: [] }), series: [def] });
  assert.equal(again.series.KXU3.between, true);
  const late = new Date(Date.parse(settled) + 41 * 86400000).toISOString();
  const stuck = await fetchKalshi({ prior: out, todayEt: TODAY, nowIso: late, fetchImpl: async () => ({ events: [] }), series: [def] });
  assert.equal(stuck.ok, false, "40+ days with no open event fails again");
  const broken = await fetchKalshi({ prior, todayEt: TODAY, nowIso: NOW, fetchImpl: async () => ({}), series: [def] });
  assert.equal(broken.ok, false, "a body with no event list is a failure");
});

// Pacing and the 429 retry for the Kalshi reads (2026-12-28).
okAsync("paced fetch spaces calls, waits out a 429 and stops asking a closed door", async () => {
  let t = 0;
  const clock = { now: () => t, sleep: async (ms) => { t += ms; } };
  const busy = (extra = {}) => Object.assign(new Error("HTTP 429"), { status: 429, ...extra });
  const seen = [];
  let calls = 0;
  const get = pacedFetch(async (url) => { seen.push(t); if (++calls === 2) throw busy(); return url; }, { gapMs: 250, waitsMs: [1000, 3000], ...clock });
  assert.deepEqual([await get("a"), await get("b"), await get("c")], ["a", "b", "c"]);
  assert.deepEqual(seen, [0, 250, 1250, 1750], "the second call is asked again a second later, then the gap is wider");
  // Two calls at once share the queue.
  t = 0; const both = [];
  const pair = pacedFetch(async () => { both.push(t); }, { gapMs: 250, now: () => t, sleep: async (ms) => { t = Math.max(t, 0) + ms; } });
  await pair(); await Promise.all([pair(), pair()]);
  assert.equal(both.length, 3);
  // Another error is not retried; Retry-After is kept to the longest wait.
  let n = 0;
  await assert.rejects(pacedFetch(async () => { n++; throw Object.assign(new Error("HTTP 500"), { status: 500 }); }, clock)("x"), /HTTP 500/);
  assert.equal(n, 1);
  t = 0; const starts = [];
  await assert.rejects(pacedFetch(async () => { starts.push(t); throw busy({ retryAfterMs: 90000 }); }, { waitsMs: [1000, 3000], ...clock })("x"), /HTTP 429/);
  assert.deepEqual(starts, [0, 3000, 6000]);
  // A closed door: two calls use their tries, the rest get one each.
  n = 0; t = 0;
  const shut = pacedFetch(async () => { n++; throw busy(); }, { waitsMs: [1000, 3000], ...clock });
  for (let i = 0; i < 9; i++) await assert.rejects(shut("x"), /HTTP 429/);
  assert.equal(n, 3 + 3 + 7);
  assert.ok(t < 20000, `nine refused reads took ${t} ms`);
  // Kalshi sends no Retry-After, only the seconds until its allowance is full;
  // 200 points a second at 100 a call is two calls a second.
  const h = (o) => ({ get: (k) => o[k] ?? null });
  assert.equal(retryAfterOf(h({ "x-ratelimit-reset": "2.745" })), 2745);
  assert.equal(retryAfterOf(h({ "retry-after": "5", "x-ratelimit-reset": "2" })), 5000);
  assert.equal(retryAfterOf(h({ "x-ratelimit-reset": "1766889000" })), null);
  assert.equal(retryAfterOf(h({})), null);
  assert.ok(PACED_GAP_MS >= 500);
  // The whole Kalshi read survives one refused series.
  let k = 0;
  const kalshi = await fetchKalshi({ prior: null, todayEt: TODAY, nowIso: NOW, fetchImpl: pacedFetch(async () => { if (++k === 1) throw busy(); return kalshiEvents; }, clock), series: [{ ticker: "KXINX", label: "S&P 500 close", kind: "range", group: "index", maxEvents: 2 }] });
  assert.equal(kalshi.series.KXINX.ok, true);
});

// ---- P1 perps
const meta = { universe: [{ name: "xyz:TSLA", szDecimals: 2, maxLeverage: 10 }, { name: "xyz:NVDA", szDecimals: 2, maxLeverage: 10 }, { name: "xyz:SP500", szDecimals: 1, maxLeverage: 20 }, { name: "xyz:OLD", isDelisted: true }] };
const ctxs = [
  { funding: "0.0000125", openInterest: "1500.5", prevDayPx: "440", dayNtlVlm: "1000000", premium: "0.001", oraclePx: "445", markPx: "445.5", midPx: "445.4" },
  { funding: "-0.00005", openInterest: "9000", prevDayPx: "190", dayNtlVlm: "5000000", premium: "-0.002", oraclePx: "188", markPx: "187.6", midPx: "187.7" },
  { funding: "0", openInterest: "100", prevDayPx: "6900", dayNtlVlm: "1", oraclePx: "6950", markPx: "6951" },
  { funding: "0", openInterest: "1", markPx: "1" },
];
ok("perps rows join universe and contexts", () => {
  const rows = perpRows("xyz", meta, ctxs);
  assert.equal(rows.length, 3);
  assert.equal(baseSymbol("xyz:TSLA"), "TSLA");
  assert.equal(rows[0].fundingAnnualPct, 10.95);
  assert.equal(rows[0].oiUsd, Math.round(1500.5 * 445.5));
  assert.equal(rows[1].dayChangePct, -1.26);
});
okAsync("perps fetch keeps tracked names, indexes and the vs-close read", async () => {
  const fetchImpl = async (_u, opts) => {
    const body = JSON.parse(opts.body);
    if (body.type === "perpDexs") return [null, { name: "xyz", full_name: "trade.xyz" }, { name: "other" }];
    if (body.dex === "xyz") return [meta, ctxs];
    return [{ universe: [{ name: "other:TSLA" }] }, [{ markPx: "440", openInterest: "10", funding: "0" }]];
  };
  const out = await fetchPerps({ prior: null, symbols: SYMS, refCloses: { TSLA: { close: 440, date: "2026-11-06" } }, nowIso: NOW, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.covered, 2);
  assert.equal(out.bySymbol.TSLA.dex, "xyz", "deeper book wins");
  assert.equal(out.bySymbol.TSLA.vsRefClosePct, 1.25);
  assert.equal(out.bySymbol.SPX.isIndex, true);
  assert.equal(out.bySymbol.TSLA.history.length, 1);
  const failed = await fetchPerps({ prior: out, symbols: SYMS, refCloses: {}, nowIso: NOW, fetchImpl: async () => { throw new Error("blocked"); } });
  assert.equal(failed.ok, false);
  assert.equal(failed.bySymbol.TSLA.markPx, 445.5);
});

// ---- P1b Kalshi stock perps (2026-12-22)
const kMarkets = { markets: [
  { ticker: "TSLAPERP", title: "Tesla perpetual", status: "active", price: "446.50", bid: "446.40", ask: "446.60", settlement_mark_price: { price: "446.45", ts_ms: 1 }, reference_price: { price: "446.00", ts_ms: 1 }, open_interest: 1200, open_interest_notional_value_dollars: "53574000", volume_24h_notional_value_dollars: "9000000.5", leverage_estimate: 10, funding_limit_unit: "percentage", schedule: { is_open: true }, halt_sources: [] },
  { ticker: "KXNVDAPERP", title: "NVIDIA perpetual", status: "active", price: "187.0", bid: "", ask: "", open_interest_notional_value_dollars: "1000", product_metadata: {} },
  { ticker: "ABTPERP", title: "Abbott (ABT) perpetual", status: "active", price: "120" },
  { ticker: "SPXPERP", title: "S&P 500 perpetual", status: "active", price: "6950" },
  { ticker: "KXBTCPERP", title: "Bitcoin perpetual", status: "active", price: "90000" },
  { ticker: "HOODPERP", title: "Robinhood perpetual", status: "active", price: "0" },
  { ticker: "AAPL-X", title: "Apple (AAPL) daily range", status: "active", price: "0.5" },
  { ticker: "XYZ", title: "Mystery", product_metadata: { underlying_symbol: "AAPL" }, status: "active", price: "275" },
  // The live shape (checked 2026-12-22): prices per 0.02-share contract.
  { ticker: "KXSPYPERP", title: "SPY", underlying_ticker: "SPY", asset_class: "Equities", status: "active", contract_size: "0.020000", underlying_multiplier: "1.000000", price: "9.6012", bid: "9.6010", ask: "9.6014", settlement_mark_price: { price: "9.6010", ts_ms: 1 }, reference_price: { price: "9.5990", ts_ms: 1 }, open_interest: "50000.00", open_interest_notional_value_dollars: "480060.00", schedule: { is_open: true }, halt_sources: [] },
  { ticker: "KXUS500PERP", title: "US500", underlying_ticker: "MQ5CT", asset_class: "Indices", status: "active", contract_size: "0.001000", underlying_multiplier: "1.000000", price: "12.8950", settlement_mark_price: { price: "12.8950" }, reference_price: { price: "12.8940" }, open_interest_notional_value_dollars: "4696727" },
] };
const kFunding = { funding_rates: [
  { market_ticker: "TSLAPERP", funding_time: "2026-11-06T21:00:00Z", funding_rate: 0.0004, mark_price: "440" },
  { market_ticker: "TSLAPERP", funding_time: "2026-11-05T21:00:00Z", funding_rate: 0.0002, mark_price: "430" },
  { market_ticker: "TSLAPERP", funding_time: "bad", funding_rate: 1 },
  { market_ticker: "KXNVDAPERP", funding_time: "2026-11-06T21:00:00Z", funding_rate: -0.0001 },
] };
ok("Kalshi perps: ticker, metadata and title matching; rows per share", () => {
  const tracked = new Set(SYMS);
  assert.deepEqual(kalshiPerpSymbol({ ticker: "TSLAPERP" }, tracked), { symbol: "TSLA", isIndex: false });
  assert.deepEqual(kalshiPerpSymbol({ ticker: "KXNVDAPERP" }, tracked), { symbol: "NVDA", isIndex: false });
  assert.equal(kalshiPerpSymbol({ ticker: "SPXPERP" }, tracked).isIndex, true);
  assert.equal(kalshiPerpSymbol({ ticker: "KXBTCPERP" }, tracked), null, "crypto perps are not stocks");
  assert.equal(kalshiPerpSymbol({ ticker: "AAPL-X", title: "Apple (AAPL) daily range" }, tracked).symbol, "AAPL", "title fallback");
  assert.equal(kalshiPerpSymbol({ ticker: "XYZ", product_metadata: { underlying_symbol: "AAPL" } }, tracked).symbol, "AAPL", "metadata first");
  assert.deepEqual(kalshiPerpSymbol({ ticker: "KXSPYPERP", underlying_ticker: "SPY" }, tracked), { symbol: "SPY", isIndex: false }, "underlying_ticker first");
  assert.equal(kalshiPerpSymbol({ ticker: "KXUS500PERP", underlying_ticker: "MQ5CT" }, tracked).symbol, "SPX");
  assert.equal(kalshiPerpSymbol({ ticker: "KXUSTECH100PERP", underlying_ticker: "MQBUSTQT" }, tracked).symbol, "NDX");
  const live = kalshiPerpRow(kMarkets.markets.find((m) => m.ticker === "KXSPYPERP"));
  assert.equal(live.markPx, 480.05, "per contract / 0.02 shares = per share");
  assert.equal(live.referencePx, 479.95);
  assert.equal(live.bid, 480.05);
  assert.equal(live.contractShares, 0.02);
  assert.equal(live.premiumPct, 0.021, "the premium is a ratio, the same either way");
  assert.equal(live.oiUsd, 480060, "Kalshi's own dollar open interest");
  assert.equal(kalshiPerpUnit({ contract_size: "1000", underlying_multiplier: "1000" }), 1e6);
  assert.equal(kalshiPerpUnit({}), 1);
  const r = kalshiPerpRow(kMarkets.markets[0]);
  assert.equal(r.markPx, 446.45, "settlement mark first");
  assert.equal(r.premiumPct, 0.101);
  assert.equal(r.oiUsd, 53574000);
  assert.equal(r.dayVolumeUsd, 9000001);
  assert.equal(r.halted, false);
  assert.equal(kalshiPerpRow({ ticker: "X", price: "0", bid: "", ask: "" }), null, "no price, no row");
  assert.equal(kalshiPerpRow({ ticker: "X", bid: "10", ask: "12" }).markPx, 11, "mid when nothing traded");
  const f = fundingByTicker(kFunding.funding_rates);
  assert.deepEqual(f.TSLAPERP.map((x) => x[1]), [0.0002, 0.0004], "oldest first, bad time dropped");
  assert.equal(KALSHI_PERPS_BASES[0].startsWith("https://external-api.kalshi.com"), true);
});
okAsync("Kalshi perps fetch: vs close, daily funding, history, fallback host and carry-forward", async () => {
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(u);
    if (u.startsWith(KALSHI_PERPS_BASES[0])) throw new Error("HTTP 403");
    if (u.includes("/margin/markets?status=active")) return kMarkets;
    if (u.includes("/margin/funding_rates/historical?start_ts=")) return kFunding;
    throw new Error("unexpected " + u);
  };
  const refCloses = { TSLA: { close: 440, date: "2026-11-06", sessionOpen: false }, NVDA: { close: 900, date: "2026-11-06" }, SPY: { close: 470, date: "2026-11-06" }, SPX: { close: 6900, date: "2026-11-06" } };
  const out = await fetchKalshiPerps({ prior: null, symbols: SYMS, refCloses, nowIso: NOW, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.untested, false, "checked live 2026-12-22");
  assert.equal(out.covered, 4, "TSLA, NVDA, AAPL and SPY; the indexes apart");
  assert.equal(out.bySymbol.SPY.vsRefClosePct, 2.14, "per-share mark against the per-share close");
  assert.equal(out.bySymbol.SPX.label, "US500", "an index perp keeps Kalshi's own name");
  assert.equal(out.bySymbol.SPX.vsRefClosePct, null, "Kalshi's index series is never compared with an index close");
  assert.equal(out.bySymbol.TSLA.vsRefClosePct, 1.47);
  assert.equal(out.bySymbol.TSLA.fundingPct, 0.04);
  assert.equal(out.bySymbol.TSLA.fundingAvg5Pct, 0.03);
  assert.equal(out.bySymbol.NVDA.vsRefClosePct, null, "a mark 2x+ off the close is a scale mismatch");
  assert.equal(out.bySymbol.SPX.isIndex, true);
  assert.equal(out.bySymbol.HOOD, undefined, "no price, no row");
  assert.equal(out.bySymbol.TSLA.history.length, 1);
  assert.ok(urls.some((u) => u.startsWith(KALSHI_PERPS_BASES[1])), "second host tried");
  const startTs = Number(/start_ts=(\d+)/.exec(urls.find((u) => u.includes("funding_rates")))[1]);
  assert.equal(startTs, Math.floor(Date.parse(NOW) / 1000) - 8 * 86400);
  const again = await fetchKalshiPerps({ prior: out, symbols: SYMS, refCloses, nowIso: "2026-11-09T17:00:00.000Z", fetchImpl });
  assert.equal(again.bySymbol.TSLA.history.length, 2, "history accumulates");
  const noFunding = await fetchKalshiPerps({ prior: null, symbols: SYMS, refCloses, nowIso: NOW, fetchImpl: async (u) => { if (u.includes("funding")) throw new Error("HTTP 500"); return kMarkets; } });
  assert.equal(noFunding.ok, true, "a failed funding read keeps the prices");
  assert.equal(noFunding.bySymbol.TSLA.fundingPct, null);
  assert.match(noFunding.error, /funding read failed/);
  const failed = await fetchKalshiPerps({ prior: out, symbols: SYMS, refCloses, nowIso: NOW, fetchImpl: async () => { throw new Error("blocked"); } });
  assert.equal(failed.ok, false);
  assert.equal(failed.carriedForward, true);
  assert.equal(failed.bySymbol.TSLA.markPx, 446.45, "last good read carried");
  const none = await fetchKalshiPerps({ prior: null, symbols: SYMS, refCloses, nowIso: NOW, fetchImpl: async () => ({ markets: [{ ticker: "KXBTCPERP", price: "1" }] }) });
  assert.equal(none.ok, false, "no covered stock listed is not a fresh read");
  const off = await fetchKalshiPerps({ prior: out, symbols: SYMS, nowIso: NOW, enabled: false, fetchImpl });
  assert.equal(off.disabled, true);
});
ok("Kalshi perps: rollup gap, flags, Owner warning and shadow keys kpg / kpf", () => {
  const preopen = { asOf: "2026-11-09T14:00:00.000Z", bySymbol: { TSLA: { vsRefClosePct: -2.6 } } };
  const blocks = { kalshiPerps: { preopen, bySymbol: {
    TSLA: { markPx: 430, vsRefClosePct: -2.2, refSessionOpen: true, fundingPct: -0.05, oiUsd: 1e6 },
    NVDA: { markPx: 190, vsRefClosePct: 3, refSessionOpen: false, fundingPct: 0.01 },
  } } };
  const rows = buildSymbolRollup(SYMS, blocks, { todayEt: TODAY });
  const by = Object.fromEntries(rows.map((r) => [r.symbol, r]));
  assert.equal(by.TSLA.kperpGapPct, -2.6);
  assert.equal(by.TSLA.kperpGapFrom, "pre-open");
  assert.equal(by.NVDA.kperpGapFrom, "live");
  assert.equal(by.TSLA.kperpFundingPct, -0.05);
  assert.equal(by.TSLA.perpGapPct, null, "Hyperliquid fields stay apart");
  assert.ok(crowdScoresForRow(by.TSLA).flags.includes("kperp-gap-down"));
  assert.ok(crowdScoresForRow(by.NVDA).flags.includes("kperp-gap-up"));
  const owner = buildCrowdOwner({ crowd: { etDate: TODAY, rollup: rows }, prior: null, openTrades: [{ id: "T", symbol: "TSLA", side: "call" }], nowIso: NOW, todayEt: TODAY });
  assert.ok(owner.openTrades[0].warnings.includes("Kalshi perps gapped down vs close"));
  assert.equal(owner.openTrades[0].facts.kperpGapPct, -2.6);
  const sh = buildShadowSignals({ TSLA: { spot: 430 }, NVDA: { spot: 190 } }, { crowd: { rollup: rows }, builtAtIso: NOW });
  const i = sh.keys.indexOf("kpg"), j = sh.keys.indexOf("kpf");
  assert.ok(i > 0 && j > 0, "keys listed");
  assert.equal(sh.rows.TSLA?.[i], -2.6);
  assert.equal(sh.rows.TSLA?.[j], -0.05);
});

// ---- orchestrator + Owner + policy
okAsync("orchestrator runs every source fail-soft and the public payload passes the policy", async () => {
  const chains = {
    SPY: { _bars: [{ t: "2026-11-05", c: 690 }, { t: "2026-11-06", c: 692 }], spot: 692 },
    TSLA: { priceSeries: { t: ["2026-11-06"], c: [440] }, social: { sources: { stocktwits: { watchers: 1 } } } },
  };
  const offline = async () => { throw new Error("offline"); };
  const crowd = await buildCrowdPayload({ prior: null, symbols: SYMS, chains, todayEt: TODAY, nowIso: NOW, quoteFn: offline, levSingles: singles, levGroups: groups, fetchers: { text: offline, json: offline, borrow: offline } });
  assert.equal(crowd.okCount, 1, "only the Stocktwits watcher block has data offline (from the chain)");
  // Second pass with live-shaped fixtures for the two cheapest sources.
  const json = async (u, opts) => {
    if (u.includes("apewisdom")) return apeBody;
    if (u.includes("kalshi")) return u.includes("KXINX") ? kalshiEvents : { events: [] };
    if (u.includes("hyperliquid")) { const b = JSON.parse(opts.body); return b.type === "perpDexs" ? [null, { name: "xyz" }] : [meta, ctxs]; }
    throw new Error("offline");
  };
  const crowd2 = await buildCrowdPayload({ prior: crowd, symbols: SYMS, chains, todayEt: TODAY, nowIso: "2026-11-09T16:30:00.000Z", quoteFn: offline, levSingles: singles, levGroups: groups, fetchers: { text: offline, json, borrow: offline } });
  assert.equal(crowd2.reddit.ok, true);
  assert.equal(crowd2.kalshi.ok, true);
  assert.equal(crowd2.perps.ok, true);
  assert.equal(crowd2.rollup.find((r) => r.symbol === "TSLA").perpVsClosePct, 1.25);
  assert.equal(crowd.sources.length, CROWD_SOURCE_IDS.length);
  // Leveraged ETF flows are off by default (2026-11-22): empty block, nothing carried.
  assert.equal(crowd.levFlows.disabled, true, "lev flows off by default");
  assert.equal(crowd.levFlows.rows, undefined, "off carries no rows");
  assert.equal(crowd.sources.find((s) => s.id === "levFlows").disabled, true, "source row says off");
  assert.equal(crowd.rollup.length, SYMS.length);
  assert.deepEqual(sessionDatesFromChain(chains.SPY), ["2026-11-05", "2026-11-06"]);
  assert.equal(refClosesFromChains(chains, SYMS).TSLA.close, 440);
  const pub = publicDataPayload("crowd.json", crowd);
  assert.ok(pub && pub.sources, "public policy keeps the payload");
  assert.equal(JSON.stringify(pub).includes('"grade"'), false);
  assert.equal(isPremiumKey("crowd.json"), false, "crowd.json is public");
  assert.equal(isPremiumKey("crowd-owner.json"), true, "crowd-owner.json is Owner-only");
});

ok("rollup percentiles and Owner scores", () => {
  const blocks = {
    shortVolume: { bySymbol: Object.fromEntries(SYMS.map((s, i) => [s, { shortPct: 40 + i, avg20Pct: 40, z20: i - 2 }])) },
    reddit: { bySymbol: Object.fromEntries(SYMS.map((s, i) => [s, { rank: i + 1, mentions: 500 - i * 100, vsAvg7: i === 0 ? 4 : 1 }])) },
    wikipedia: { bySymbol: { TSLA: { views: 100, ratio30: 2.5 } } },
    stocktwits: { bySymbol: { TSLA: { watchers: 10, pct7d: 3 } } },
    borrow: { bySymbol: { HOOD: { feePct: 12.5 } } },
    perps: { bySymbol: { TSLA: { markPx: 445, vsRefClosePct: 2.5, refSessionOpen: false, fundingAnnualPct: 40, oiUsd: 1 } } },
  };
  const rows = buildSymbolRollup(SYMS, blocks);
  assert.equal(rows[0].symbol, "AAPL");
  assert.ok(rows.find((r) => r.symbol === "HOOD").shortZ20Pctile > rows[0].shortZ20Pctile);
  const tsla = rows.find((r) => r.symbol === "TSLA");
  const s = crowdScoresForRow(tsla);
  assert.ok(s.flags.includes("reddit-top10"));
  assert.ok(s.flags.includes("wiki-spike"));
  assert.ok(s.flags.includes("perp-longs-crowded"));
  assert.ok(s.flags.includes("perp-gap-up"));
  assert.ok(s.attention != null);
  const owner = buildCrowdOwner({ crowd: { etDate: TODAY, rollup: rows, putCall: { stats: { equity: { value: 0.6, z250: -1.2 } } } }, prior: { daily: [{ date: "2026-11-06", gauges: {}, scores: {} }] }, openTrades: [{ id: "TSLA-C-11/06/26-11:00", symbol: "TSLA", side: "call", entryDate: "2026-11-06" }], regime: { cell: "calm-trend", cellLabel: "Calm trend", era: "calm", character: "trend" }, nowIso: NOW, todayEt: TODAY });
  assert.equal(owner.openTrades[0].warnings.includes("perp longs crowded on a call"), true);
  assert.equal(owner.daily.length, 2);
  assert.equal(owner.gauges.putCallEquityZ, -1.2);
  assert.equal(owner.regime.label, "Calm trend");
  assert.equal(owner.mostCrowded[0].symbol, "AAPL", "most Reddit mentions in the fixture; the lone wiki / watcher values have no peer group yet");
  assert.ok(owner.mostCrowded.some((m) => m.symbol === "TSLA" && m.flags.includes("wiki-spike")));
});

// ---- first live day fixes (2026-11-09)
ok("perps compare with the last completed close, not the session in progress", () => {
  const now = new Date("2026-11-09T19:30:00.000Z"); // 14:30 ET Monday
  const bars = [{ t: "2026-11-06", c: 186.64 }, { t: "2026-11-09", c: 178.32 }];
  const live = refClosesFromChains({ NVDA: { _bars: bars, marketState: "REGULAR" } }, ["NVDA"], now).NVDA;
  assert.deepEqual(live, { close: 186.64, date: "2026-11-06", sessionOpen: true }, "mid-session: Friday's close, not the live bar");
  const post = refClosesFromChains({ NVDA: { _bars: bars, marketState: "POST" } }, ["NVDA"], new Date("2026-11-09T21:10:00.000Z")).NVDA;
  assert.deepEqual(post, { close: 178.32, date: "2026-11-09", sessionOpen: false }, "after the close: today's close");
  const unknown = refClosesFromChains({ NVDA: { _bars: bars } }, ["NVDA"], now).NVDA;
  assert.equal(unknown.close, 186.64, "no market state and a bar dated today: treated as in progress");
  assert.equal(unknown.sessionOpen, true);
  const pre = refClosesFromChains({ NVDA: { priceSeries: { t: ["2026-11-05", "2026-11-06"], c: [190, 186.64] }, marketState: "PRE" } }, ["NVDA"], new Date("2026-11-09T14:00:00.000Z")).NVDA;
  assert.deepEqual(pre, { close: 186.64, date: "2026-11-06", sessionOpen: false }, "pre-market keeps Friday's close");
});
ok("perp gap reads overnight: live outside the session, else today's 09:00 snapshot", () => {
  const preopen = { asOf: "2026-11-09T14:00:00.000Z", bySymbol: { NVDA: { vsRefClosePct: -5.88 }, TSLA: { vsRefClosePct: 0.4 } } };
  const blocks = { perps: { preopen, bySymbol: {
    NVDA: { markPx: 178.4, vsRefClosePct: -4.42, refSessionOpen: true },
    TSLA: { markPx: 450, vsRefClosePct: 2.3, refSessionOpen: false },
    AAPL: { markPx: 270, vsRefClosePct: 3.1, refSessionOpen: true },
  } } };
  const rows = buildSymbolRollup(SYMS, blocks, { todayEt: TODAY });
  const by = Object.fromEntries(rows.map((r) => [r.symbol, r]));
  assert.equal(by.NVDA.perpVsClosePct, -4.42, "the vs-close figure stays as read");
  assert.equal(by.NVDA.perpGapPct, -5.88);
  assert.equal(by.NVDA.perpGapFrom, "pre-open");
  assert.equal(by.NVDA.perpPreopenPct, -5.88);
  assert.equal(by.TSLA.perpGapPct, 2.3, "an after-hours read is the gap");
  assert.equal(by.TSLA.perpGapFrom, "live");
  assert.equal(by.AAPL.perpGapPct, null, "an in-session move with no snapshot is not a gap");
  assert.ok(!crowdScoresForRow(by.AAPL).flags.includes("perp-gap-up"));
  assert.ok(crowdScoresForRow(by.NVDA).flags.includes("perp-gap-down"));
  const stale = buildSymbolRollup(SYMS, { perps: { ...blocks.perps, preopen: { ...preopen, asOf: "2026-11-06T14:00:00.000Z" } } }, { todayEt: TODAY });
  assert.equal(stale.find((r) => r.symbol === "NVDA").perpGapPct, null, "a snapshot from another day is ignored");
});
ok("the bake builds the crowd block after the social pass and reads the prior files before the wipe", () => {
  const src = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  const main = src.slice(src.indexOf("async function main("));
  const social = main.indexOf("await attachSocialSentiment(chains);");
  const crowd = main.indexOf("crowdPayload = await buildCrowdPayload({");
  const prior = main.indexOf("const priorCrowd = await readCrowdPrior(");
  const wipe = main.indexOf("await writeChainFiles(");
  assert.ok(social > 0 && crowd > 0 && prior > 0 && wipe > 0, "markers found");
  assert.ok(social < crowd, "Stocktwits watchers come from the social pass, so it runs first");
  assert.ok(prior < wipe, "prior crowd files are read before data/ is wiped");
});

ok("grader lines add credit and forced-selling facts only when notable", () => {
  const shadow = { keys: ["epd", "fls", "hfp", "lrb", "csh", "ins", "ibr"], rows: { XYZ: [8.2, 72, 0.1, -12, 1, -2, 1.2], CALM: [0.4, null, 0, 1, 0, 0, 0.3] } };
  const row = shadowRowFor(shadow, "XYZ");
  assert.deepEqual(row, { epd: 8.2, fls: 72, hfp: 0.1, lrb: -12, csh: 1, ins: -2, ibr: 1.2 });
  assert.equal(shadowRowFor(shadow, "NONE"), null);
  const L = crowdGraderLines({ sym: "XYZ" }, "call", null, row);
  assert.equal(L.length, 1);
  assert.match(L[0], /^CREDIT AND FORCED SELLING ON XYZ/);
  assert.match(L[0], /default chance 8\.2%/);
  assert.match(L[0], /selling about 12% of daily volume/);
  assert.match(L[0], /2 more sellers than buyers/);
  assert.ok(!/hot funds hold|borrow/.test(L[0]), "small readings are left out");
  assert.equal(crowdGraderLines({ sym: "CALM" }, "put", null, shadowRowFor(shadow, "CALM")).length, 0, "nothing notable, no line");
  const src = readFileSync(new URL("./build.mjs", import.meta.url), "utf8");
  assert.match(src, /PICKS_CROWD_GRADER \? crowdGraderBlock\(r, tradeSide, graderCrowd, shadowRowFor\(opts\.shadow, r\.sym\)\) : ""/, "only behind the crowd-grader switch");
});

ok("grader lines leave out a missing reading instead of showing 0", () => {
  const G = ["cotEsLevZ", "cotEsAmZ", "cotNqLevZ", "putCallEquity", "putCallEquityZ", "marginDebtYoyPct", "shortVolumeMarketPct"];
  const C = ["sv", "svz", "bf", "att", "pf"];
  const fill = (keys, v) => Object.fromEntries(keys.map((k) => [k, v]));
  for (const none of [null, undefined, "", NaN]) {
    assert.deepEqual(crowdGraderLines({ sym: "XYZ", crowd: fill(C, none) }, "call", fill(G, none)), [], `every reading ${String(none)}`);
  }
  assert.deepEqual(crowdGraderLines({ sym: "XYZ", crowd: {} }, "put", {}), []);
  // The live shape since 2026-11-13: the borrow read is off, the rest is there.
  assert.deepEqual(crowdGraderLines({ sym: "XYZ", crowd: { ...fill(C, null), sv: 48.2, svz: null } }, "put", null), ["CROWD ON XYZ — FINRA short-volume share 48.2%."]);
  // A real zero still counts as a reading.
  const zero = crowdGraderLines({ sym: "XYZ", crowd: fill(C, 0) }, "call", fill(G, 0));
  assert.equal(zero.length, 2);
  assert.match(zero[0], /net S&P 500 futures z 0\.0 \(3y; unremarkable\)/);
  assert.match(zero[1], /IBKR borrow fee 0\.0%\/yr/);
});

for (const [name, fn] of asyncTests) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); } catch (err) { console.error(`  ✗ ${name}\n    ${err.stack?.split("\n").slice(0, 3).join("\n    ")}`); process.exitCode = 1; }
}
console.log(process.exitCode ? `crowd smoke: FAILED (${passed} passed)` : `crowd smoke: ${passed} checks passed`);
