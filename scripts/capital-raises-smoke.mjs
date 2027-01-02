// Offline regression checks for the deterministic capital-raise classifier.

import assert from "node:assert/strict";
import {
  capitalRaiseActionIsExplicit,
  capitalRaiseHeadlineMatchesIssuer,
  capitalRaiseIssuerIsSubject,
  capitalRaiseFiledIsRecent,
  classifyCapitalRaiseHeadline,
  collectRaiseDealRows,
  icRaiseDeals,
  raiseDealContext,
} from "./build.mjs";
import { CHECKED_DEALS, dealAmount, dollarAmounts, raiseDeals, raiseKindOf, raiseTotals, readRaiseRow, sameAmount } from "../lib/raise-deals.mjs";
import { raiseEventsFrom } from "../lib/valuation-trends.mjs";

function accepted(sym, companyName, title) {
  const kind = classifyCapitalRaiseHeadline(title);
  return !!kind && capitalRaiseHeadlineMatchesIssuer(sym, companyName, title) &&
    capitalRaiseActionIsExplicit(kind, title) && capitalRaiseIssuerIsSubject(sym, companyName, kind, title);
}

assert.equal(accepted("BAC", "Bank of America Corporation", "Bank of America announces a $1 billion debt offering"), true);
assert.equal(accepted("BAC", "Bank of America Corporation", "Regional bank XYZ announces a $1 billion debt offering"), false);
assert.equal(accepted("GM", "General Motors Company", "General Motors announces a $5 billion debt offering"), true);
assert.equal(accepted("GM", "General Motors Company", "General Electric announces a $5 billion debt offering"), false);
assert.equal(accepted("SQ", "Block, Inc.", "Block announces a $750 million notes offering"), true);
assert.equal(accepted("TGT", "Target Corporation", "Analyst raises price target after Acme announces a debt offering"), false);
assert.equal(accepted("NVDA", "NVIDIA Corporation", "NVIDIA prices a $2 billion notes offering"), true);
assert.equal(accepted("NVDA", "NVIDIA Corporation", "Supplier prices a $2 billion notes offering; NVDA watches demand"), false);
assert.equal(accepted("NVDA", null, "NVDA prices a $2 billion notes offering"), true);
assert.equal(accepted("UBS", "UBS Group AG", "UBS: Micron could announce a $2 billion stock offering"), false);

// Audit 2026-11-12, real headlines from the live feed: a company named only
// after another issuer's deal, or as a buyer of it, is not the issuer.
const ORCL_DEAL = "Oracle Rallies 6% as $20 Billion Stock and Bond Sale Clears Funding Overhang; CoreWeave Climbs 7%, Microsoft Gains 2%";
assert.equal(accepted("ORCL", "Oracle Corporation", ORCL_DEAL), true);
assert.equal(accepted("CRWV", "CoreWeave, Inc.", ORCL_DEAL), false);
assert.equal(accepted("MSFT", "Microsoft Corporation", ORCL_DEAL), false);
assert.equal(accepted("NVDA", "NVIDIA Corporation", "Nvidia, AMD and Broadcom could buy Meta shares as part of $35 billion stock offering"), false);
assert.equal(accepted("AVGO", "Broadcom Inc.", "Meta Launches $35B Stock Offering, Plans Another $60B Program In 2027: Nvidia, AMD, Broadcom Eye Up To $5B Investment"), false);
assert.equal(accepted("META", "Meta Platforms, Inc.", "AMD To Invest $1B In Meta Stock Offering As AI Partnership Expands"), true);
assert.equal(accepted("MS", "Morgan Stanley", "Morgan Stanley (MS) Prices New Bond Offering"), true);
// 2026-11-22: a valuation piece that cites the deal is commentary, not a raise.
assert.equal(accepted("MS", "Morgan Stanley", "Morgan Stanley (MS) Could Be 18% Undervalued Following Its New Bond Offering"), false);
assert.equal(classifyCapitalRaiseHeadline("Is It Time to Buy Acme After Its $2 Billion Stock Offering?"), null);
// A filed amount from years ago is not "the latest filed" size.
assert.equal(capitalRaiseFiledIsRecent("2017-09-30", "2026-11-11T21:00:00Z"), false);
assert.equal(capitalRaiseFiledIsRecent("2026-06-30", "2026-11-11T21:00:00Z"), true);

// ── One entry per deal (lib/raise-deals.mjs, 2026-12-29) ────────────────────
// Real headlines from the stored list. Names as the site has them.
const NAMES = { AAPL: "Apple Inc.", ASML: "ASML Holding N.V.", AMZN: "Amazon.com, Inc.", AVGO: "Broadcom Inc.", BABA: "Alibaba Group Holding Limited", CRWV: "CoreWeave, Inc.", DELL: "Dell Technologies Inc.",
  GOOGL: "Alphabet Inc.", GS: "The Goldman Sachs Group, Inc.", INTC: "Intel Corporation", JPM: "JPMorgan Chase & Co.", LLY: "Eli Lilly and Company", MA: "Mastercard Incorporated", META: "Meta Platforms, Inc.",
  MS: "Morgan Stanley", MSFT: "Microsoft Corporation", MU: "Micron Technology, Inc.", NVDA: "NVIDIA Corporation", ORCL: "Oracle Corporation", SNOW: "Snowflake Inc.", UNH: "UnitedHealth Group Incorporated", GLD: "SPDR Gold Shares", STX: "Seagate Technology Holdings plc" };
const T = Object.keys(NAMES);
const ctx = raiseDealContext((s) => NAMES[s] || s, T);
const row = (ticker, kind, day, headline) => ({ ticker, kind, publishedAt: `${day}T15:00:00Z`, headline });
const read = (ticker, kind, headline) => readRaiseRow(row(ticker, kind, "2026-11-04", headline), { ...ctx, name: NAMES[ticker] });
const fold = (rows) => raiseDeals(rows, ctx).deals;
const only = (rows) => { const d = fold(rows); assert.equal(d.length, 1, JSON.stringify(d.map((x) => [x.kind, x.day, x.amountUsd]))); return d[0]; };

// Amounts: US dollars only, the figure that belongs to the deal, never an order book.
assert.deepEqual(dollarAmounts("Upsizes to $20 bln, C$181.5M aside, and US$750M").map((a) => a.usd), [20e9, 750e6]);
assert.equal(dealAmount("debt", "Meta Just Paid 7.5% to Borrow for 30 Years as Bond Sale Drew $58 Billion in Orders"), null, "an order book is not money raised");
assert.equal(dealAmount("debt", "Alphabet Bond Sale Draws $115 Billion in Investor Orders"), null);
assert.equal(dealAmount("equity", "Meta Launches $35B Stock Offering, Plans Another $60B Program In 2027: Nvidia Eyes Up To $5B Investment").usd, 35e9);
assert.equal(dealAmount("buyback", "Eli Lilly (LLY) Raises Quarterly Dividend 15% to $1.99, Authorizes $30B Buyback").usd, 30e9);
assert.equal(dealAmount("buyback", "Micron Just Raised Its Buyback Authorization to $35 Billion").total, true);
const amt = (t) => dealAmount("buyback", t);
assert.equal(sameAmount(amt("$35 billion buyback"), amt("$35.16 Billion Buyback")), true);
assert.equal(sameAmount(amt("$36 billion buyback"), amt("$35.16 Billion Buyback")), false);

// Whose deal it is, and whether it is one.
const why = (t, k, h) => { const r = read(t, k, h); return r.own ? r.step : r.why; };
assert.equal(why("CRWV", "debt", ORCL_DEAL), "another company");
assert.equal(why("MSFT", "debt", ORCL_DEAL), "another company");
assert.equal(why("NVDA", "equity", "Nvidia supplier Wistron slides 6% after pricing $1.5B stock offering"), "not a deal");
assert.equal(why("NVDA", "equity", "NVIDIA Expresses Interest in Meta Platforms Equity Offering"), "another company");
assert.equal(why("ASML", "buyback", "ASML reports transactions under its current share buyback program"), "routine notice");
assert.equal(why("ASML", "buyback", "ASML reports transactions and completion of its current share buyback program"), "routine notice");
assert.equal(why("BABA", "buyback", "Alibaba (BABA) Reports Share Buyback of 72,800 Shares"), "routine notice");
assert.equal(why("GLD", "buyback", "Treasury Yields Fall, Gold Jumps On Bessent Buyback Plan; GDX Flashes Buy Signal"), "another company", "a fund has no deals of its own");
assert.equal(why("GOOGL", "buyback", "Alphabet Just Cut Share Buybacks To $0, While Acquiring A $40 Billion Stake In A Rival AI Company"), "no buyback");
assert.equal(why("AVGO", "buyback", "Broadcom Expands Debt Buyback to $3 Billion"), "no buyback");
assert.equal(why("STX", "debt", "Seagate (STX) Is Redeeming $150.7 Million Of Notes Due 2028"), "debt paid back");
assert.equal(why("ORCL", "equity", "Oracle CEO Files Notice of Proposed Stock Sale"), "insider sale");
assert.equal(why("GS", "debt", "Goldman Sachs Raises $10 Billion in High-Grade Bond Offering"), "priced");
assert.equal(why("GS", "buyback", "Goldman Sachs International Executes Share Buyback for Lloyds Banking Group"), "another company", "a bank working for someone else");
assert.equal(why("MS", "debt", "Morgan Stanley Launches $2.3 Billion Baldwin Debt Offering"), "another company");
assert.equal(why("JPM", "debt", "JPMorgan Chase Considers New Debt Sale for Qualtrics"), "another company");
assert.equal(raiseKindOf("Snowflake Prices $3.75 Billion Debt Offering to Fund Capped Calls and Note Repurchases"), "convertible");
assert.equal(raiseKindOf("Netflix Partners with Hearst for New Content Offering"), null);

// One deal, many headlines: once, at the size it sold for, on the day it sold.
const apple = only([row("AAPL", "debt", "2026-11-05", "Apple seeks to raise up to $7 billion in seven-tranche bond offering"), row("AAPL", "debt", "2026-11-06", "Apple Is Borrowing $7.5 Billion, Its First Bond Sale Since 2025")]);
assert.deepEqual([apple.state, apple.amountUsd, apple.day, apple.firstDay, apple.stories], ["sold", 7.5e9, "2026-11-06", "2026-11-05", 2]);
const crwv = only([row("CRWV", "convertible", "2026-09-17", "CoreWeave Shares Sink on $3 Billion Convertible Notes"), row("CRWV", "convertible", "2026-09-18", "CoreWeave Prices Upsized $3.7 Billion Convertible Senior Notes Offering"), row("CRWV", "convertible", "2026-09-23", "CoreWeave Completes $4.2 Billion Convertible Notes Offering"), row("CRWV", "debt", "2026-09-19", "CoreWeave falls after $3.7 billion notes offering")]);
assert.deepEqual([crwv.kind, crwv.state, crwv.amountUsd], ["convertible", "sold", 4.2e9], "the closed size wins, and a debt row of one size is the same deal");
// A half-priced headline does not shrink the deal; a later program does not grow it.
const meta = only([row("META", "equity", "2026-10-26", "Meta Launches $35B Stock Offering, Plans Another $60B Program In 2027: Nvidia, AMD, Broadcom Eye Up To $5B Investment"), row("META", "equity", "2026-10-27", "Meta Prices Upsized $25 Billion Common Stock Offering and Depositary Shares"), row("META", "equity", "2026-10-28", "Meta Increases Equity Offering to $97.5 Billion for AI Infrastructure")]);
assert.deepEqual([meta.state, meta.amountUsd], ["sold", 35e9]);
// "Stock and bond offering" gives one figure for two deals: neither takes it.
const oracle = fold([row("ORCL", "debt", "2026-11-02", "Oracle Declines 4% as $10 Billion Bond Sale Revives AI Debt Worries"), row("ORCL", "debt", "2026-11-03", "Oracle (ORCL) Announces $20 Billion Stock and Bond Offering to B")]);
assert.deepEqual([oracle.length, oracle[0].amountUsd, oracle[0].state], [1, 10e9, "announced"]);
// Another money is another deal.
assert.equal(fold([row("META", "debt", "2026-11-04", "Meta Platforms Prices $15 Billion USD Bond Offering"), row("META", "debt", "2026-11-04", "Meta Platforms Launches Debut Euro-Denominated Bond Sale")]).length, 2);
// Buybacks: the new money, once, however long the commentary goes on; a program announced afresh is a new one.
const mu = [row("MU", "buyback", "2026-10-12", "Micron Technology Announces $33 Billion Share Repurchase Authorization"), row("MU", "buyback", "2026-10-13", "Micron Just Raised Its Buyback Authorization to $35 Billion. Prediction: It Spends More Buying Back Stock in the Next Year"), row("MU", "buyback", "2026-12-10", "Micron Stocks Climb 4% as $35.16 Billion Buyback Authorization Becomes Usable"), row("MU", "buyback", "2026-12-17", "Is Micron's $35B buyback program enough to jumpstart the stock?")];
assert.deepEqual([only(mu).amountUsd, only(mu).day, only(mu).stories, only(mu).state], [33e9, "2026-10-12", 4, "authorized"]);
assert.deepEqual(fold([...mu, row("MU", "buyback", "2026-12-18", "Micron Technology Reports Record Results and Announces $36 Billion Stock Repurchase Program")]).map((d) => d.amountUsd), [36e9, 33e9]);
assert.equal(fold([row("UNH", "buyback", "2026-07-20", "UnitedHealth Group Increases 2026 Share Repurchase Target to $5 Billion"), row("UNH", "buyback", "2026-12-16", "UnitedHealth Group Announces $5 Billion Share Repurchase Plan for 2027")]).length, 2);
// Money already spent, or left of an old program, is no new program (both were live on 2026-12-31). It still joins one of that size.
const buys = (h, t = "MU", d = "2026-12-31") => fold([row(t, "buyback", d, h)]).map((x) => x.amountUsd);
for (const h of ["Micron Boosts Buybacks to $1.5B: Will Returns Improve?", "What Is Micron (MU) Signaling With $10.5 Billion In Buybacks?", "Micron Spent $32 Billion on Buybacks in 5 Years. Somehow, Its Share Count Still Rose", "Micron Is Being Punished for Calling Its Buyback Opportunistic. It Has $52 Billion Left to Change That"]) assert.deepEqual(buys(h), [], h);
// New money in the plural still counts: grown by an amount, or committed.
assert.deepEqual(["Micron Increases Share Buybacks by $5 Billion", "Micron Expands Stock Buybacks by $70 Billion as Profit Jumps", "Micron raises buybacks by $10B, lifts dividend", "Micron Commits $10 Billion to Stock Buybacks", "Micron Pledges $25B in Share Repurchases", "Micron Sets Aside $8 Billion for Buybacks", "Micron to Return $12 Billion Through Buybacks", "Micron Targets $9B in Buybacks for 2027"].map((h) => buys(h)), [[5e9], [70e9], [10e9], [10e9], [25e9], [8e9], [12e9], [9e9]]);
// A yearly pace is a level too, not the size of a program.
assert.deepEqual(buys("Micron To Boost Buybacks to $15 Billion a Year"), []);
assert.deepEqual(["Micron board authorized up to $20B of buybacks through end of 2027", "Micron Launches $30B Buyback", "Micron approved an additional $1.5 billion share repurchase authorization, leaving $2.5 billion remaining"].map((h) => buys(h)), [[20e9], [30e9], [1.5e9]]);
assert.deepEqual(fold([row("LLY", "buyback", "2026-12-07", "Eli Lilly launches $30B buyback and raises dividend by 15%"), row("LLY", "buyback", "2026-12-20", "Eli Lilly (LLY) Could Do $30 Billion In Buybacks")]).map((d) => [d.amountUsd, d.stories]), [[30e9, 2]]);
assert.equal(raiseDeals([row("MU", "buyback", "2026-12-31", "Micron Boosts Buybacks to $1.5B: Will Returns Improve?")], ctx).leftOut["bought already or left over"], 1);
// Talk and commentary.
assert.equal(only([row("BABA", "debt", "2026-11-25", "Alibaba weighs offshore bond sale next year to fund AI expansion - Bloomberg")]).state, "talks");
assert.equal(fold([row("MSFT", "debt", "2026-11-25", "Could Microsoft raise money in a bond sale?")]).length, 0);
assert.equal(only([row("SNOW", "convertible", "2026-09-28", "Snowflake Shares Fall After $3.5 Billion Convertible Note Offering")]).state, "announced");
const pulled = only([row("SNOW", "convertible", "2026-09-28", "Snowflake announces $3.5 billion convertible notes offering"), row("SNOW", "convertible", "2026-09-30", "Snowflake withdraws convertible notes offering")]);
assert.equal(pulled.state, "stopped");
// Totals: sold apart from announced; stopped and talked-about deals nowhere.
const tot = raiseTotals([apple, oracle[0], pulled, only(mu)]);
assert.deepEqual([tot.sold.debt, tot.announced.debt, tot.authorized, tot.sold.convertible], [7.5e9, 10e9, 33e9, undefined]);
// "$66 billion in debt" is a sale only beside a word that sells it.
assert.deepEqual(["AVGO has $66 billion in debt", "Meta carries $30 billion of debt as sales slow", "Meta stock falls on worries over $30 billion in debt"].map((h) => read("META", "debt", h.replace("AVGO", "Meta")).own), [false, false, false]);
assert.deepEqual([only([row("META", "debt", "2026-11-04", "Meta sells $25 billion of bonds in eight parts")]).state, only([row("META", "debt", "2026-11-04", "Meta sells $25 billion of bonds in eight parts")]).amountUsd], ["sold", 25e9]);
assert.deepEqual([raiseKindOf("Meta sells $25 billion of bonds in eight parts"), only([row("META", "debt", "2026-11-04", "Meta Raises €9 Billion in Euro Bond Sale")]).state], ["debt", "sold"]);
// The result does not depend on the order of the rows.
const mixed = [...mu, ...[["2026-11-05", "Apple seeks to raise up to $7 billion in seven-tranche bond offering"], ["2026-11-06", "Apple Is Borrowing $7.5 Billion, Its First Bond Sale Since 2025"]].map(([d, h]) => row("AAPL", "debt", d, h))];
assert.deepEqual(fold(mixed), fold(mixed.slice().reverse()));

// Deals looked up by hand: each has a size, a sale and a source page.
for (const d of CHECKED_DEALS) { assert.ok(d.usd > 0 && /^https:\/\//.test(d.link) && Number.isFinite(Date.parse(d.publishedAt)) && ["priced", "closed"].includes(d.step), d.headline); }

// The bake: the folded list sits beside the rows the grades and the Valuation
// lab read, which stay exactly as they were; old quarters drop out.
const events = [row("META", "debt", "2026-11-03", "Meta seeks at least $20 billion in bond sale as AI debt boom accelerates"), row("META", "debt", "2026-11-04", "Meta Just Paid 7.5% to Borrow for 30 Years as Bond Sale Drew $58 Billion in Orders"), row("CRWV", "debt", "2026-11-03", ORCL_DEAL)].map((e) => ({ ...e, amount: 1, day: e.publishedAt.slice(0, 10) }));
const before = JSON.stringify(events);
const chains = Object.fromEntries(T.map((s) => [s, { fundamentals: { name: NAMES[s] } }]));
const baked = icRaiseDeals({ events, prior: { raises: { universe: { dealRows: [row("AAPL", "debt", "2024-01-05", "Apple prices $5 billion bond offering"), row("AAPL", "debt", "2026-11-06", "Apple Is Borrowing $7.5 Billion, Its First Bond Sale Since 2025")] } } }, fresh: collectRaiseDealRows("AAPL", [{ title: "Apple Completes $7.5 Billion Bond Offering", publishedAt: "2026-11-06T20:00:00Z", link: "https://example.com/a" }, { title: "Apple unveils a new watch", publishedAt: "2026-11-06T20:00:00Z" }], NAMES.AAPL, Date.parse("2026-11-07T00:00:00Z")), chains, tickers: T, curKey: "2026Q4" });
assert.equal(JSON.stringify(events), before);
assert.equal(baked.dealRows.length, 2, "kept rows: this year's, each once");
assert.deepEqual(baked.deals.filter((d) => d.ticker === "META" && d.kind === "debt").map((d) => [d.amountUsd, d.state, d.name]), [[15e9, "sold", "Meta Platforms, Inc."]]);
assert.equal(baked.deals.some((d) => d.ticker === "CRWV" && d.kind === "debt"), false);
assert.deepEqual(baked.deals.filter((d) => d.ticker === "AAPL").map((d) => [d.amountUsd, d.stories]), [[7.5e9, 2]]);
const ic = { raises: { universe: { events } } };
assert.deepEqual(raiseEventsFrom({ ipoCredit: { raises: { universe: { events, deals: baked.deals, dealRows: baked.dealRows } } } }), raiseEventsFrom({ ipoCredit: ic }), "the Valuation lab reads the same rows");
assert.deepEqual(collectRaiseDealRows("SPCX", [{ title: "SpaceX Raises $32 Billion From Debt Sale at Yields Topping 8%", publishedAt: "2026-11-20T16:00:00Z" }], "Space Exploration Technologies Corp.", Date.parse("2026-11-21T00:00:00Z")).length, 1, "named as the news names it");

console.log("capital-raises smoke test passed");
