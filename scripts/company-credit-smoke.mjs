// Company credit (2026-12-01, lib/company-credit.mjs): each covered
// company's own bond spread over Treasuries (iShares USIG + HYG holdings),
// its trend and distress read, its ratings from SEC bond term sheets, and the
// places that read it (Top Picks distress block + grader line, the engines'
// credit gate, the Valuation lab and umbrella, data checks, the Owner brief,
// the MCP, the stock page). Fixtures only; no network.
// Run: node scripts/company-credit-smoke.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseRatingsText, parseHoldingsCsv, issuerSpreads, creditRead, creditBlock, bucketReader, cleanIssuerName,
  issuerSymbolOf, holdingsPlan, ratingNewsOf, ratingsDue, refreshCompanyCredit, creditFetchers, creditFeed,
  creditGateRead, creditLine, companyCreditEnabled, notchOf, isInvestmentGrade, impliedBucket, addHistoryPoint,
  fwpHits, holdingsUrl, COMPANY_CREDIT_KEY, CDS_NOTE, HIST_MAX, ISSUER_PATTERNS, isRatingAction, keptRatingNews, normalizeCreditState,
} from "../lib/company-credit.mjs";
import { TREASURY_TENORS, TICKERS, companyCreditContext, creditDistress, structuralVeto, headlineIsAboutSubject } from "./build.mjs";
import { issuerCreditRatingFor } from "../lib/issuer-credit-ratings.mjs";
import { creditBlock as engineCreditBlock, creditSizeMult, CREDIT_GATE, engineSwitches } from "../lib/engines/config.mjs";
import { isPremiumKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";
import { buildOwnerMarketBrief } from "../lib/owner-market-brief.mjs";
import { valuationLabFactory } from "../lib/valuation-lab.mjs";
import { umbrellaExposure } from "../lib/valuation-umbrella.mjs";
import { noPicksFactory } from "../lib/no-picks.mjs";
const { GATE_LABEL } = noPicksFactory();

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const src = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");

// --- ratings from term sheets ------------------------------------------------
const r1 = parseRatingsText("Trade Date:\tAugust 6, 2026\nExpected Ratings*:\t \tMoody’s: Aa2 (Stable); S&P: AA+ (Stable)\n\t\nJoint Book-Running Managers:\nBofA Securities, Inc.");
ok(r1 && r1.moodys === "Aa2" && r1.sp === "AA+" && r1.outlook.sp === "stable", "Moody's and S&P with outlooks");
const r2 = parseRatingsText("Ratings (Moody’s / S&P)*: A1 / AA- (stable / negative)");
ok(r2 && r2.moodys === "A1" && r2.sp === "AA-", "slash form");
const r3 = parseRatingsText("Expected Ratings (Moody's/S&P/Fitch)**: Baa2 / BBB / BBB+");
ok(r3 && r3.moodys === "Baa2" && r3.sp === "BBB" && r3.fitch === "BBB+", "three agencies in order");
const r4 = parseRatingsText("Expected Ratings: Aa2 (Moody's) / AA+ (S&P)");
ok(r4 && r4.moodys === "Aa2" && r4.sp === "AA+", "rating before the agency name");
const r5 = parseRatingsText("Ratings*: Moody's Investors Service, Inc.: A2; S&P Global Ratings: A; Fitch Ratings, Inc.: A+");
ok(r5 && r5.moodys === "A2" && r5.sp === "A" && r5.fitch === "A+", "long agency names and a bare A next to S&P");
const r6 = parseRatingsText("Issuer: Intel Corporation Ratings*:\t Baa2 (stable) / BBB (stable), BBB (negative) Security Type: SEC Registered");
ok(r6 && r6.moodys === "Baa2" && r6.sp === "BBB" && r6.fitch === "BBB" && r6.outlook.fitch === "negative" && r6.order === "listed", "no agency names: the usual Moody's / S&P / Fitch order, marked listed");
ok(parseRatingsText("Ratings: BBB / Baa2") === null, "listed order only when Moody's scale comes first");
const r7 = parseRatingsText("Ratings:* Aaa (stable) by Moody's Investors Service, Inc. AA+ (stable) by Standard & Poor's Ratings Services Net Proceeds: x");
ok(r7 && r7.moodys === "Aaa" && r7.sp === "AA+" && r7.outlook.moodys === "stable" && !r7.order, "rating before 'by <agency>' (Apple's term sheet)");
const r8 = parseRatingsText("Expected Ratings (Moody's / S&P / Fitch):* Baa2 (negative) / BBB- (stable) / BBB (stable) Global Coordinator: BofA");
ok(r8 && r8.sp === "BBB-" && r8.fitch === "BBB" && r8.outlook.moodys === "negative", "labels first, ratings in order with outlooks (Oracle's term sheet)");
ok(parseRatingsText("Note: A securities rating is not a recommendation to buy, sell or hold securities.") === null, "disclaimer alone is no rating");
ok(parseRatingsText("Underwriters: Morgan Stanley & Co. LLC") === null, "no agency, no rating");
ok(notchOf("AAA") === 1 && notchOf("Aa2") === 3 && notchOf("BBB-") === 10 && notchOf("Ba1") === 11 && notchOf("junk") === null, "notches on both scales");
ok(isInvestmentGrade("BBB-") === true && isInvestmentGrade("BB+") === false && isInvestmentGrade("Baa3") === true && isInvestmentGrade(null) === null, "investment grade cut at BBB- / Baa3");

// --- issuer names ---------------------------------------------------------------
ok(cleanIssuerName("VISTRA OPERATIONS CO LLC (NC10.25) 144A") === "VISTRA OPERATIONS CO LLC", "suffixes stripped");
ok(issuerSymbolOf("VISTRA OPERATIONS CO LLC (NC10.25)") === "VST" && issuerSymbolOf("GOLDMAN SACHS GROUP INC (FXD-FRN)") === "GS" && issuerSymbolOf("THE CHARLES SCHWAB CORPORATION") === "SCHW", "issuer forms map to the stock");
ok(issuerSymbolOf("BANK OF AMERICA CORP (FXD-FLT) MTN") === "BAC" && issuerSymbolOf("BANK OF AMERICA NA") === null, "the holding company only, not the bank subsidiary");
ok(Object.keys(ISSUER_PATTERNS).every((s) => TICKERS.includes(s)), "every issuer pattern is a covered stock");

// --- holdings file and spreads --------------------------------------------------
const csv = `iShares iBoxx $ Investment Grade Corporate Bond ETF
Fund Holdings as of,"Nov 27, 2026"
Inception Date,"Jul 22, 2002"

Name,Sector,Asset Class,Market Value,Weight (%),Notional Value,Par Value,CUSIP,ISIN,SEDOL,Price,Location,Exchange,Currency,Duration,YTM (%),FX Rate,Maturity,Coupon (%),Mod. Duration,Yield to Call (%),Yield to Worst (%),Real Duration,Real YTM (%),Market Currency,Accrual Date,Effective Date
"BLK CSH FND TREASURY SL AGENCY","Cash and/or Derivatives","Money Market","268,130,000.23","0.80","268,130,000.23","268,130,000.00","066922477","US0669224778","6922477","1.00","United States","-","USD","0.10","3.96","1.00","-","4.07","0.10","-","3.96","0.10","3.96","USD","-","Feb 04, 2009"
"ALPHABET INC","Technology","Fixed Income","39,390,204.61","0.12","39,390,204.61","39,482,000.00","02079KCU9","US02079KCU97","-","97.87","United States","-","USD","12.65","6.54","1.00","Aug 15, 2056","6.38","12.85","-","6.54","12.85","6.54","USD","Aug 10, 2026","Aug 10, 2026"
"ALPHABET INC","Technology","Fixed Income","36,554,346.50","0.11","36,554,346.50","36,894,000.00","02079KCS4","US02079KCS42","-","97.46","United States","-","USD","7.28","4.75","1.00","Aug 15, 2033","4.45","7.31","-","4.75","7.31","4.75","USD","Aug 10, 2026","Aug 10, 2026"
"ORACLE CORPORATION","Technology","Fixed Income","35,035,791.54","0.10","35,035,791.54","41,911,000.00","68389XDZ5","US68389XDZ50","-","81.81","United States","-","USD","6.71","6.60","1.00","Feb 04, 2034","5.70","6.60","-","6.60","6.60","6.60","USD","Feb 04, 2026","Feb 04, 2026"
"SOME OTHER CO","Technology","Fixed Income","1,000.00","0.00","1,000.00","1,000.00","999999999","US9999999999","-","100.00","United States","-","USD","5.00","5.00","1.00","Feb 04, 2034","5.00","5.00","-","5.00","5.00","5.00","USD","Feb 04, 2026","Feb 04, 2026"
`;
const p = parseHoldingsCsv(csv);
ok(p && p.asOf === "2026-11-27" && p.bonds === 4 && p.rows.length === 3 && p.issuers.join() === "GOOGL,ORCL", "holdings: fixed income of covered issuers only");
ok(parseHoldingsCsv("<html>error</html>") === null && parseHoldingsCsv("") === null, "an error page is not a holdings file");
const curve = { "1Y": 3.9, "2Y": 3.95, "3Y": 4.0, "5Y": 4.1, "7Y": 4.25, "10Y": 4.45, "20Y": 4.9, "30Y": 4.95 };
const sp = issuerSpreads(p.rows, curve, p.asOf, TREASURY_TENORS);
ok(sp.GOOGL && sp.GOOGL.n === 2 && sp.GOOGL.nMid === 1 && Math.abs(sp.GOOGL.bp - 46) < 8, "Alphabet: the 2-12 year bond sets the spread (about 46bp)");
ok(sp.ORCL && sp.ORCL.bp > 200 && sp.ORCL.rep?.cusip === "68389XDZ5", "Oracle: wider spread, representative bond kept");
ok(Object.keys(issuerSpreads([{ sym: "X", maturity: "2030-01-01", ytm: 1.0, price: 100 }], curve, "2026-11-27", TREASURY_TENORS)).length === 0, "a yield far under Treasuries is a bad row, not a read");
ok(holdingsUrl(239460, "2026-11-27").includes("asOfDate=20261127") && !holdingsUrl(239460).includes("asOfDate"), "dated and latest holdings links");

// --- history, buckets and the read ----------------------------------------------
const days = [];
for (let d = Date.parse("2026-08-03T00:00:00Z"); days.length < 70; d += 86400000) {
  const wd = new Date(d).getUTCDay();
  if (wd !== 0 && wd !== 6) days.push(new Date(d).toISOString().slice(0, 10));
}
const fred = Object.fromEntries([["BAMLC0A2CAA", 0.55], ["BAMLC0A3CA", 0.8], ["BAMLC0A4CBBB", 1.1], ["BAMLH0A1HYBB", 2.2], ["BAMLH0A2HYB", 3.4], ["BAMLH0A3HYC", 8]].map(([id, v]) => [id, { rows: days.map((t) => ({ t, v })) }]));
const buckets = bucketReader(fred);
ok(buckets.has && buckets.labels.length === 6 && Math.round(buckets.at("BBB", days[10])) === 110, "bucket reader in basis points");
ok(impliedBucket(105, buckets).rating === "BBB" && impliedBucket(50, buckets).rating === "AA" && impliedBucket(900, buckets).rating === "CCC", "implied bucket by nearest level");
const flat = days.map((d) => [d, 110]);
const today = days[days.length - 1];
const quiet = creditRead({ hist: flat, rating: { rating: "BBB" }, buckets, today });
ok(quiet.level === "ok" && quiet.trend === "flat" && !quiet.fast && quiet.implied.vs === "in line", "a flat BBB spread reads ok");
const widen = days.map((d, i) => [d, i < 64 ? 110 : 110 + (i - 63) * 30]);
const hot = creditRead({ hist: widen, rating: { rating: "BBB" }, buckets, today });
ok(hot.level === "distress" && hot.fast && hot.trend === "widening" && hot.idio5Bp >= 100 && hot.why.some((w) => /5 sessions beyond the market/.test(w)), "a fast, company-only widening reads distress");
const mktWide = { BAMLC0A4CBBB: { rows: days.map((t, i) => ({ t, v: i < 64 ? 1.1 : 1.1 + (i - 63) * 0.3 })) } };
const both = creditRead({ hist: widen, rating: { rating: "BBB" }, buckets: bucketReader({ ...fred, ...mktWide }), today });
ok(both.level !== "distress" && Math.abs(both.idio5Bp) < 5, "the same widening across the whole bucket is not the company's distress");
const mild = creditRead({ hist: days.map((d, i) => [d, i < 50 ? 100 : 100 + (i - 49) * 3]), rating: { rating: "BBB" }, buckets, today });
ok(mild.level === "warn" || mild.level === "watch", "a slower widening reads as watch or warning");
const junk = creditRead({ hist: days.map((d) => [d, 1200]), rating: { rating: "CCC" }, buckets, today });
ok(junk.level === "distress" && junk.why[0].includes("1,000bp"), "1,000bp+ is distress on its own");
const gap = creditRead({ hist: days.map((d) => [d, 340]), rating: { rating: "A" }, buckets, today });
ok(gap.level === "warn" && gap.implied.vs === "below" && gap.implied.gapNotches >= 4, "bonds trading 4+ notches under the rating is a warning");
ok(creditRead({ hist: flat, buckets, today: "2026-12-20" }).stale === true, "a read over six days old is stale");
let h = [];
for (let i = 0; i < HIST_MAX + 5; i++) h = addHistoryPoint(h, `2027-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, 100);
ok(h.length === HIST_MAX && addHistoryPoint([["2026-01-02", 1]], "2026-01-02", 5).length === 1, "history capped, one point per date");

// --- the per-stock block -----------------------------------------------------------
const verified = { agency: "S&P", rating: "BBB-", outlook: "Stable", asOf: "2026-11-01", sourceUrl: "https://example.com/x" };
const blk = creditBlock({ sym: "ORCL", spreads: sp, hist: widen, ratingInfo: { ratings: r3, filedAt: "2026-08-07", url: "https://www.sec.gov/x" }, verified, buckets, today, headlines: [{ title: "Moody's downgrades Oracle to Baa3 on AI debt", publishedAt: "2026-11-20T10:00:00Z", link: "https://example.com/n" }] });
ok(blk.status === "ok" && blk.rating === "BBB-" && blk.ratingSource === "verified rating action" && blk.ratings === null, "a newer verified rating wins over the term sheet");
ok(blk.level === "distress" && blk.spark.length === 60 && blk.bonds === 1 && blk.cds === null && blk.cdsNote === CDS_NOTE, "bond read, spark, no CDS (paid data, said so)");
ok(blk.ratingNews && blk.ratingNews.dir === "down" && blk.ratingNews.date === "2026-11-20", "rating news after the rating date is flagged");
ok(ratingNewsOf([{ title: "Moody's upgrades X", publishedAt: "2026-10-01T00:00:00Z" }], "2026-11-01T00:00:00Z") === null, "older rating news is not flagged");
const fromSec = creditBlock({ sym: "GOOGL", spreads: sp, hist: days.map((d) => [d, 50]), ratingInfo: { ratings: r1, filedAt: "2026-08-07", url: "u" }, buckets, today });
ok(fromSec.rating === "AA+" && fromSec.ratingAgency === "S&P" && fromSec.ratingAge === "current" && fromSec.ratings.moodys === "Aa2", "term-sheet rating with every agency kept");
const none = creditBlock({ sym: "PLTR", spreads: {}, hist: null, buckets, today });
ok(none.status === "no-bonds" && /No bonds/.test(none.note) && none.cds === null && creditGateRead(none) === null, "no bonds: said plainly, no gate read");
const ratedOnly = creditBlock({ sym: "NFLX", spreads: {}, hist: null, ratingInfo: { ratings: r2, filedAt: "2025-01-02", url: "u" }, buckets, today });
ok(ratedOnly.status === "no-bonds" && ratedOnly.rating === "AA-" && ratedOnly.ratingAge === "dated" && creditGateRead(ratedOnly) === null, "a rating with no index bonds: no gate read, rating dated");
const feed = creditFeed({ ORCL: blk, PLTR: none, GOOGL: fromSec });
ok(feed.ORCL?.level === "distress" && feed.GOOGL?.level === "ok" && !("PLTR" in feed), "engine feed: names with a bond read only");
const line = creditLine("ORCL", blk);
ok(/ORCL credit: BBB- \(S&P, 2026-11-01\) stable outlook; bond spread \d+bp over Treasuries/.test(line) && /credit distress/.test(line) && /rating news/.test(line), "the grader line");

// --- rating news: what counts, whose it is, and how long it is kept (2026-12-26) ----
for (const t of ["Moody's downgrades Oracle to Baa3 on AI debt", "S&P cuts Nvidia credit rating to AA-, outlook negative", "Nvidia Credit Rating Cut to AA- as Governance Concerns Mount, S&P Says", "S&P Downgrades Nvidia by One Notch", "Moody\u2019s Ratings revises Oracle outlook to negative", "S&P Global Ratings lowers Nvidia to AA-", "Nvidia's S&amp;P downgrade explained"])
  ok(isRatingAction(t), `a rating action: ${t}`);
for (const t of ["S&P 500 cuts gains as Nvidia slips", "S&P, Nasdaq end lower as Nvidia outlook disappoints", "S&P cuts losses as Nvidia rebounds", "S&P, Nasdaq rise after Nvidia gets analyst upgrade", "S&P 500 futures cut losses; Nvidia outlook in focus", "HSBC downgrades Nvidia"])
  ok(!isRatingAction(t), `not a rating action: ${t}`);
const nvAbout = (t) => headlineIsAboutSubject(t, { symbol: "NVDA", name: "NVIDIA Corporation" });
const nvNews = [{ title: "Moody's downgrades Oracle to Baa3", publishedAt: "2026-12-23T10:00:00Z" }, { title: "S&P cuts Nvidia credit rating to AA-", publishedAt: "2026-12-22T21:00:00Z", link: "https://example.com/nv" }];
ok(ratingNewsOf(nvNews, "2026-08-01T00:00:00Z", { about: nvAbout }).title.includes("Nvidia") && ratingNewsOf(nvNews.slice(0, 1), null, { about: nvAbout }) === null, "another company's rating cut in the feed is not this company's news");
const later = [{ title: "S&P cuts Nvidia credit rating to AA-", publishedAt: "2026-12-24T10:00:00Z" }];
const vSp = { agency: "S&P" };
ok(ratingNewsOf(later, "2026-12-22T00:00:00Z", { verified: vSp }) === null, "headlines about the verified action itself are not news against it");
ok(ratingNewsOf([{ title: "Moody's downgrades Nvidia", publishedAt: "2026-12-24T10:00:00Z" }], "2026-12-22T00:00:00Z", { verified: vSp })?.dir === "down"
  && ratingNewsOf([{ title: "S&P cuts Nvidia credit rating to A+", publishedAt: "2027-02-01T10:00:00Z" }], "2026-12-22T00:00:00Z", { verified: vSp })?.dir === "down", "another agency, or the same one weeks later, still is");
const kept = { title: "S&P cuts Nvidia credit rating to AA-", date: "2026-12-22", dir: "down", link: null };
ok(keptRatingNews({ kept, ratingAsOf: "2026-08-01", today: "2027-01-20" }) === kept && keptRatingNews({ kept, ratingAsOf: "2026-12-22", today: "2027-01-20" }) === null && keptRatingNews({ kept, ratingAsOf: null, today: "2027-07-20" }) === null, "news is kept until a rating dated on or after it, or 180 days");
ok(keptRatingNews({ fresh: { title: "x", date: "2027-01-02" }, kept, today: "2027-01-20" }).title === "x" && keptRatingNews({ fresh: { title: "x", date: "2026-12-01" }, kept, today: "2027-01-20" }) === kept, "the newer of today's and the kept one shows");
const nvRating = issuerCreditRatingFor("NVDA");
ok(nvRating.rating === "AA-" && nvRating.outlook === "Negative" && nvRating.asOf === "2026-12-22" && nvRating.agency === "S&P" && /^https:\/\/www\.spglobal\.com\//.test(nvRating.sourceUrl), "the verified entry carries S&P's December 22 action and its link");
const nvBlk = creditBlock({ sym: "NVDA", spreads: sp, hist: days.map((d) => [d, 60]), ratingInfo: { ratings: { sp: "AA", moodys: "Aa2", outlook: { sp: "stable" } }, filedAt: "2025-06-01", url: "u" }, verified: nvRating, buckets, today: "2026-12-26", headlines: nvNews, about: nvAbout });
ok(nvBlk.rating === "AA-" && nvBlk.outlook === "negative" && nvBlk.ratingNews === null, "a dated cut wins over the older bond sale, and its own headline is not flagged against it");

// --- bake plan and the refresh -----------------------------------------------------
const plan = holdingsPlan({ dates: [], fetchedDay: null, tried: {} }, "2026-12-01");
ok(plan.latest && plan.backfill.length === 6 && plan.backfill[0] === "2026-11-30", "latest once a day plus six backfill dates");
ok(holdingsPlan({ dates: [], fetchedDay: "2026-12-01", tried: { "2026-11-30": 2 } }, "2026-12-01", { perRun: 0 }).latest === false, "latest fetched once a day; Top Picks runs do no backfill");
ok(ratingsDue({ ratings: { A: { checkedAt: new Date().toISOString() } } }, ["A", "B", "C"], Date.now(), { perRun: 1 }).join() === "B", "ratings re-read weekly, a few per run");
const hits = fwpHits({ hits: { hits: [{ _id: "0001193125-26-1:d1.htm", _source: { file_date: "2026-08-07", ciks: ["0000320193"] } }, { _id: "0001193125-25-2:d2.htm", _source: { file_date: "2025-05-01", ciks: ["0000320193"] } }] } });
ok(hits.length === 2 && hits[0].date === "2026-08-07" && hits[0].url === "https://www.sec.gov/Archives/edgar/data/320193/000119312526000001/d1.htm".replace("000119312526000001", "0001193125261"), "term-sheet search hits, newest first");

const treasuryRows = [{ date: "2026-11-27", curve }, { date: "2026-11-30", curve }];
const calls = [];
const fetchText = async (url) => {
  calls.push(url);
  if (url.includes("sec.gov/Archives")) return "<table><tr><td>Expected Ratings*:</td><td>Moody's: Aa2 (Stable); S&P: AA+ (Stable)</td></tr></table>";
  if (url.includes("asOfDate=20261127")) return csv;
  if (url.includes("asOfDate")) return "";
  return csv;
};
const fetchJson = async () => ({ hits: { hits: [{ _id: "0001193125-26-1:d1.htm", _source: { file_date: "2026-08-07", ciks: ["0001652044"] } }] } });
const res = await refreshCompanyCredit({ prior: null, symbols: ["GOOGL", "ORCL", "PLTR"], today: "2026-12-01", treasuryRows, tenors: TREASURY_TENORS, fredContext: fred, fetchText, fetchJson, cikOf: (s) => (s === "GOOGL" ? "0001652044" : null), backfill: true, sleep: async () => {} });
ok(res.state.fetchedDay === "2026-12-01" && res.state.dates.includes("2026-11-27") && res.state.hist.GOOGL?.length === 1, "refresh stores the latest date and each issuer's point");
ok(res.blocks.GOOGL.rating === "AA+" && res.blocks.GOOGL.ratingSource === "SEC term sheet (FWP)" && res.blocks.PLTR.status === "no-bonds" && res.blocks.ORCL.rating === null, "ratings from the SEC search, none without a CIK");
ok(res.stats.holidays >= 1 && Object.values(res.state.tried).every((v) => v >= 1), "an empty dated file counts as a holiday try");
ok(calls.filter((u) => u.includes("asOfDate")).length <= 12, "backfill stays inside its per-run budget (6 dates x 2 funds)");
const res2 = await refreshCompanyCredit({ prior: res.state, symbols: ["GOOGL", "ORCL", "PLTR"], today: "2026-12-01", treasuryRows, tenors: TREASURY_TENORS, fredContext: fred, fetchText: async () => { throw new Error("down"); }, fetchJson: null, backfill: false, sleep: async () => {} });
ok(res2.state.hist.GOOGL?.length === 1 && res2.blocks.GOOGL.status !== "no-bonds" && res2.state.errors.length === 0, "a second run the same day fetches nothing and keeps the read");
const res3 = await refreshCompanyCredit({ prior: { ...res.state, fetchedDay: "2026-11-30" }, symbols: ["GOOGL"], today: "2026-12-01", treasuryRows, tenors: TREASURY_TENORS, fredContext: fred, fetchText: async () => { throw new Error("HTTP 503"); }, backfill: false, sleep: async () => {} });
ok(res3.state.errors.some((e) => /503/.test(e)) && res3.state.fetchedDay === "2026-11-30" && res3.blocks.GOOGL.spreadBp != null, "a failed download keeps the prior read and tries again next bake");

// Rating news outlives the headline: remembered in the state, dropped once a
// rating dated on or after it is on file.
const rnArgs = { symbols: ["ORCL"], treasuryRows, tenors: TREASURY_TENORS, fredContext: fred, fetchText: async () => { throw new Error("down"); }, backfill: false, sleep: async () => {} };
const rn1 = await refreshCompanyCredit({ ...rnArgs, prior: res.state, today: "2026-12-01", verifiedOf: () => verified, headlinesOf: () => [{ title: "Moody's downgrades Oracle to Baa3 on AI debt", publishedAt: "2026-11-20T10:00:00Z" }] });
const rn2 = await refreshCompanyCredit({ ...rnArgs, prior: JSON.parse(JSON.stringify(rn1.state)), today: "2026-12-10", verifiedOf: () => verified, headlinesOf: () => [] });
ok(rn1.state.ratingNews.ORCL?.date === "2026-11-20" && rn2.blocks.ORCL.ratingNews?.title.includes("Baa3") && rn2.state.ratingNews.ORCL, "the news still shows after its headline has left the feed");
const rn3 = await refreshCompanyCredit({ ...rnArgs, prior: rn2.state, today: "2026-12-11", verifiedOf: () => ({ ...verified, asOf: "2026-12-05" }), headlinesOf: () => [] });
ok(rn3.blocks.ORCL.ratingNews === null && !("ORCL" in rn3.state.ratingNews), "a newer verified rating clears it");
ok(JSON.stringify(normalizeCreditState({ v: 1, ratings: {} }).ratingNews) === "{}", "an older state file without the field reads as none");
ok(/aboutOf: \(sym\) => \(title\) => headlineIsAboutSubject\(title, \{ symbol: sym/.test(src("scripts/build.mjs")), "the bake checks whose rating the headline is about");

// Audit 2026-12-04: Treasury's feed went down, so the latest holdings file
// was read with no curve to price it and the day was marked done anyway. Now
// a file with no curve is not stored, the day stays open, and it is counted.
const resNC = await refreshCompanyCredit({ prior: null, symbols: ["GOOGL"], today: "2026-12-01", treasuryRows: [], tenors: TREASURY_TENORS, fredContext: fred, fetchText, fetchJson: null, backfill: true, sleep: async () => {} });
ok(resNC.state.fetchedDay === null && resNC.stats.latest === null && resNC.stats.noCurve >= 1 && !resNC.state.dates.length && resNC.stats.backfilled === 0, "no Treasury curve: the latest file is not stored or marked done, and the miss is counted");
const resNC2 = await refreshCompanyCredit({ prior: resNC.state, symbols: ["GOOGL"], today: "2026-12-01", treasuryRows, tenors: TREASURY_TENORS, fredContext: fred, fetchText, fetchJson: null, backfill: false, sleep: async () => {} });
ok(resNC2.state.fetchedDay === "2026-12-01" && resNC2.state.dates.includes("2026-11-27") && resNC2.stats.noCurve === 0, "the next bake with a curve reads and stores it the same day");
ok(/date\(s\) with no Treasury curve/.test(src("scripts/build.mjs")), "the bake log names dates with no curve");

let tick = 0;
const res4 = await refreshCompanyCredit({ prior: null, symbols: ["GOOGL"], today: "2026-12-01", treasuryRows, tenors: TREASURY_TENORS, fredContext: fred, fetchText, fetchJson, cikOf: () => "0001652044", sleep: async () => {}, maxMs: 1000, clock: () => (tick += 5000) });
ok(res4.stats.timedOut && res4.state.fetchedDay === "2026-12-01" && res4.stats.backfilled === 0 && res4.stats.ratingsChecked === 0, "time budget: the latest file is read, then no backfill or ratings");
ok(/maxMs: decisionRun \? 45000 : 150000/.test(src("scripts/build.mjs")), "the bake caps the step at 45 s on Top Picks runs");

// creditFetchers: SEC gets the named agent, iShares a browser agent; non-200 throws.
const seen = [];
const fakeFetch = async (url, opts) => { seen.push([url, opts.headers["user-agent"]]); return { ok: !url.includes("bad"), status: url.includes("bad") ? 404 : 200, text: async () => "{\"a\":1}" }; };
const f = creditFetchers({ secUserAgent: "Mingstreet research", fetchImpl: fakeFetch });
await f.fetchText("https://www.blackrock.com/x.csv");
ok((await f.fetchJson("https://efts.sec.gov/LATEST/search-index?q=x")).a === 1, "JSON reader");
ok(seen[0][1].startsWith("Mozilla/") && seen[1][1] === "Mingstreet research", "user agents per host");
await assert.rejects(f.fetchText("https://www.blackrock.com/bad"), /HTTP 404/); n++;

// --- switches, storage and access ------------------------------------------------
ok(companyCreditEnabled({}) && !companyCreditEnabled({ COMPANY_CREDIT: "0" }) && !companyCreditEnabled({ COMPANY_CREDIT: "off" }), "COMPANY_CREDIT=0 turns it off");
ok(isPremiumKey(COMPANY_CREDIT_KEY) && OPTIONAL_BAKE_KEYS.includes(COMPANY_CREDIT_KEY), "the state file is Owner-only and read before the wipe");
for (const key of ["COMPANY_CREDIT", "PICKS_CREDIT_VETO"]) {
  const s = OWNER_SETTINGS.find((x) => x.key === key);
  ok(s && s.default === true && s.impact === "high" && s.warn, `${key} is an Owner Settings switch, on by default, marked high impact`);
}
const eg = OWNER_SETTINGS.find((x) => x.key === "ENGINES_CREDIT_GATE");
ok(eg && eg.default === true && eg.group === "Strategy engines" && /Changes no Top Pick/.test(eg.help), "ENGINES_CREDIT_GATE sits with the other engine gates, on by default");

// --- Top Picks: the distress block and the grader line -------------------------------
const ctx = companyCreditContext("ORCL", blk);
ok(ctx.level === "distress" && ctx.rating === "BBB-" && /ORCL credit/.test(ctx.line), "scored row carries the credit context");
ok(companyCreditContext("PLTR", none) === null && companyCreditContext("X", null) === null, "no context without bonds or a rating");
ok(creditDistress({ credit: ctx }) && !creditDistress({ credit: companyCreditContext("GOOGL", fromSec) }), "distress only on a distress read");
ok(structuralVeto({ sym: "ORCL", credit: ctx }, "call") === "credit-distress" && structuralVeto({ sym: "ORCL", credit: ctx }, "put") !== "credit-distress", "no new call on a distress name; puts untouched");
ok(GATE_LABEL["credit-distress"] && /credit distress/i.test(GATE_LABEL["credit-distress"]), "the turned-away label");
const build = src("scripts/build.mjs");
ok(/COMPANY CREDIT \(its own bonds over Treasuries; context, weigh it\)/.test(build) && /creditGraderBlock\(r\) \+/.test(build), "the grader prompt gets one credit line (no new AI call)");
ok(/creditFetchers\(\{ secUserAgent: SEC_USER_AGENT \}\)/.test(build) && /credit: companyCreditBlocks \? creditFeed\(companyCreditBlocks\) : null/.test(build), "the bake fetches through the lib and hands the engines the feed");
ok(!/recordAiUsage|generateContent|gemini/i.test(src("lib/company-credit.mjs")), "no AI in the credit module");

// --- engines: the credit gate --------------------------------------------------------
ok(/distress/.test(engineCreditBlock({ level: "distress", spreadBp: 1200, chg5Bp: 150 }, "call") || "") && engineCreditBlock({ level: "distress" }, "put") === null && engineCreditBlock({ level: "warn" }, "call") === null, "engines: distress blocks new longs only");
ok(creditSizeMult({ level: "warn" }, "call") === CREDIT_GATE.warnMult && creditSizeMult({ level: "warn" }, "put") === 1 && creditSizeMult({ level: "ok" }, "call") === 1 && creditSizeMult(null, "call") === 1, "engines: a warning long buys half size");
ok(engineSwitches({}).fixes.creditGate === true && engineSwitches({ ENGINES_CREDIT_GATE: "0" }).fixes.creditGate === false, "ENGINES_CREDIT_GATE switch");
const book = src("lib/engines/book.mjs");
ok(/creditBlock\(view\?\.live\?\.credit, c\.side\)/.test(book) && /spec\.creditGate !== false/.test(book) && /!spec\.core/.test(book), "the gate reads the live view, skips core engines, honors the switch");

// --- Valuation lab and umbrella ------------------------------------------------------
const lab = valuationLabFactory();
const baseRow = { symbol: "ORCL", price: 100, facts: { debtToEquity: 400 }, financial: false };
ok(lab.defaults(baseRow).sources.creditSpread === "rule of thumb from leverage", "no bond: leverage rule of thumb");
const withBond = lab.defaults({ ...baseRow, bond: { spreadBp: 215, asOf: "2026-11-27" } });
ok(withBond.inputs.creditSpread === 2.15 && /own bond spread/.test(withBond.sources.creditSpread), "the lab's borrowing spread starts from the company's own bonds");
const ux = (bond) => umbrellaExposure({ row: { symbol: "ORCL", facts: {}, bond }, ctx: {} });
const calm = ux({ spreadBp: 110, level: "ok", trend: "flat", chg20Bp: 0 }), hotU = ux({ spreadBp: 1200, level: "distress", trend: "widening", chg20Bp: 300 });
ok(hotU.odds.financing.worse > calm.odds.financing.worse && hotU.exposure.financing.exposure > calm.exposure.financing.exposure && hotU.exposure.financing.bondLevel === "distress", "umbrella: distress raises the financing odds and exposure");
ok(hotU.why.financing.some((w) => /1200bp over Treasuries/.test(w)), "umbrella says why");
ok(ux({ spreadBp: 80, level: "ok", trend: "tightening" }).odds.financing.lifted > ux(null).odds.financing.lifted, "tightening spreads lift the good side");

// --- Owner brief ----------------------------------------------------------------------
const brief = buildOwnerMarketBrief({ builtAtIso: "2026-12-01T16:00:00.000Z", payloads: {}, desk: { credit: [{ symbol: "ORCL", level: "distress", spreadBp: 1200, chg20Bp: 300, why: "spread is at distressed levels", held: true }, { symbol: "X", level: "ok" }] } });
const fnd = (brief.findings || []).find((x) => x.id === "desk:credit");
ok(fnd && fnd.priority === 1 && /ORCL \(you hold it\): distress, 1200bp/.test(fnd.detail) && !/\bX\b:/.test(fnd.detail), "Owner brief: held distress names first, ok names left out");
ok(!(buildOwnerMarketBrief({ builtAtIso: "2026-12-01T16:00:00.000Z", payloads: {}, desk: { credit: [] } }).findings || []).some((x) => x.id === "desk:credit"), "no finding without stress");

// --- MCP and the stock page -----------------------------------------------------------
const tools = src("lib/mcp/tools.mjs");
ok(/company_credit/.test(tools) && tools.includes('CREDIT_${cb.level === "distress" ? "DISTRESS" : "WARNING"}') && /cds_note/.test(tools), "MCP get_stock returns company_credit and a distress warning");
ok(/company_bond: row\.bond \|\| null/.test(src("lib/mcp/valuation-tools.mjs")), "MCP value_stock returns the bond read");
const app = src("scripts/render/app-js.mjs");
ok(/function creditMetricsHtml\(c\)/.test(app) && /Bond spread over Treasuries/.test(app) && /CDS spread/.test(app), "stock page fundamentals show the bond spread and the CDS note");
const checks = src("lib/data-checks.mjs");
ok(/id: "credit"/.test(checks) && /function checkCredit/.test(checks), "data checks watch the feed");

console.log(`company-credit-smoke: ${n} checks pass`);
