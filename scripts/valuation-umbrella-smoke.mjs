// Offline checks for the Valuation umbrella (lib/valuation-umbrella.mjs,
// 2026-11-30): the six factors' input changes, the clean / Mingstreet /
// lifted / stress values, the bridge that adds up, the odds the price
// implies (solved back to the price), Owner odds overrides, the "why it is
// priced this way / where we sit" read, the rule-set odds and their evidence
// from each data source, the Taiwan line, the SEC loss-contingency frames
// read, the daily log and the three-month check, the bake join, the page
// copy of the factory, the MCP fields, the Owner-only key, the switch and the
// build wiring. Synthetic data only (made-up companies and numbers).
// Run: node scripts/valuation-umbrella-smoke.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { valuationLabFactory, VALUATION_LAB_KEY } from "../lib/valuation-lab.mjs";
import {
  valuationUmbrellaFactory, valuationUmbrellaEnabled, umbrellaExposure, umbrellaContext, attachUmbrella, geoShares, linkedLines, frDocsFor,
  policyLadder, VALUATION_UMBRELLA_VERSION, fetchLegalFrames, legalPeriods, legalDue, updateUmbrellaLog, umbrellaCheck, VALUATION_UMBRELLA_KEY, FINANCING_ROLE_EXPOSURE,
} from "../lib/valuation-umbrella.mjs";
import { isPremiumKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";
import { valuationPayload } from "./valuation-lab-smoke.mjs";

const L = valuationLabFactory();
const U = valuationUmbrellaFactory(L);
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const close = (a, b, tol, m) => { assert.ok(Math.abs(a - b) <= tol, `${m}: ${a} vs ${b}`); checks++; };
const NOW = Date.parse("2026-11-30T16:00:00Z");

// A made-up chip company: the fixture's MEGA numbers under a ticker on the
// chip export-rule list, with a China line in its revenue split.
export const CHIP_SEGMENTS = { geographic: [{ name: "United States", value: 60 }, { name: "Taiwan", value: 20 }, { name: "China (including Hong Kong)", value: 13 }, { name: "Singapore", value: 7 }] };
export const CTX = {
  fed: { cut: 2, hike: 90, hold: 8, meeting: "December 2026", venue: "kalshi" }, pricedPts: 0.73, cpi: 4.1, hyOas: 3.77, hyOasChg5d: 0.25,
  aiStage: { id: "bust", label: "Bust signs showing" }, recessionOdds: 30, taiwan: { pct: 8.5, pYear: 7.8, daysLeft: 397, title: "Made-up Taiwan line", url: null },
};
export const PRED = { contracts: {
  a: { status: "open", last: { p: 0.14 }, links: [{ sym: "NVDA", sign: 0, rule: "company" }], theme: "policy", title: "Made-up government stake line", closeTime: "2027-06-30T00:00:00Z" },
  b: { status: "open", last: { p: 0.3 }, links: [{ sym: "NVDA", sign: -1, rule: "chip-curbs" }], theme: "policy", title: "Made-up export curbs line", closeTime: "2027-03-31T00:00:00Z" },
  c: { status: "open", last: { p: 0.085 }, links: [{ sym: "NVDA", sign: -1, rule: "taiwan" }, { sym: "TSM", sign: -1, rule: "taiwan" }], theme: "geopolitics", eventTitle: "Made-up Taiwan conflict", title: "Before 2028?", closeTime: "2027-12-31T00:00:00Z", volume24h: 900 },
  d: { status: "closed", last: { p: 0.9 }, links: [{ sym: "NVDA", sign: -1, rule: "chip-curbs" }], title: "Settled line", closeTime: "2026-10-01T00:00:00Z" },
} };
const FR = { fr: { docs: [
  { date: "2026-11-10", title: "Made-up export controls notice", type: "Rule", tickers: ["NVDA", "AMD"], why: { NVDA: ["topic:chips-export"] }, url: "https://example.com/fr1" },
  { date: "2026-06-01", title: "Too old to count", tickers: ["NVDA"], why: { NVDA: ["name"] } },
] } };
const NEWS = [
  { id: "news-1", type: "regulatory", label: "Regulator or government", surprise: -2, impact: "high", review: true, title: "Made-up export stop", at: "2026-11-20T00:00:00Z", priced: { state: "partly" } },
  { id: "news-2", type: "management", label: "Leadership change", surprise: -1, review: true, title: "Made-up leadership filing", at: "2026-11-21T00:00:00Z" },
];
export function umbrellaPayload() {
  const p = valuationPayload();
  const nv = JSON.parse(JSON.stringify(p.rows.MEGA));
  nv.symbol = "NVDA"; nv.name = "Made-up chip company"; nv.news = NEWS;
  p.rows.NVDA = nv; p.count += 1;
  attachUmbrella(p, L, {
    chains: { NVDA: { fundamentals: { segments: CHIP_SEGMENTS } }, MEGA: { fundamentals: { segments: { geographic: [{ name: "United States", value: 180 }, { name: "Europe", value: 70 }, { name: "Asia Pacific", value: 50 }] } } } },
    ctx: CTX, creditBySym: { NVDA: { symbol: "NVDA", role: "supplier", roleLabel: "Chip and equipment supplier", debtToMcapPct: 1, model: { pdPct: 0.1 }, flags: [] }, PEER3: { symbol: "PEER3", role: null, debtToMcapPct: 60, model: { pdPct: 6 }, flags: ["Debt at least half of market value"] } },
    policyNewsState: FR, predictionState: PRED, legalBySym: { NVDA: { accrualUsd: 2e9, possibleHighUsd: 5e9, period: "CY2026Q3I" } }, nowMs: NOW,
  });
  p.umbrella.check = { status: "collecting", firstCheck: "2027-03-01", pairs: 0 };
  return p;
}

const payload = umbrellaPayload();
const nv = payload.rows.NVDA, mega = payload.rows.MEGA, bank = payload.rows.BANKX;
const dn = L.defaults(nv).inputs;

// ---- Factor input changes ----------------------------------------------------
{
  const d = U.deltas(nv, dn, "rates", "worse", {});
  ok(d.add.rateShiftBp === 50 && d.add.creditSpread === 0.25, "rates worse: +50bp and a wider spread");
  ok(U.deltas(nv, dn, "rates", "lifted", {}).add.rateShiftBp === -50, "rates lifted: -50bp");
  ok(Object.keys(U.deltas(nv, dn, "demand", "now", {}).add).length === 0, "the 'now' state changes nothing");
  const dw = U.deltas(nv, dn, "demand", "worse", {});
  close(dw.add.g1, -Math.max(5, 0.6 * dn.g1), 1e-9, "demand breaks: growth falls by the larger of 5 points or 60%");
  ok(dw.add.epsShock <= -10 && dw.add.epsShock >= -35 && dw.add.marginDrift === -3, "demand breaks: a 10-35% earnings hit and 3 points of margin");
  const fw = U.deltas(nv, dn, "financing", "worse", { exposure: 0.7, demandLinked: true });
  close(fw.add.creditSpread, 1.05, 1e-9, "financing worse scales with exposure");
  ok(fw.add.g1 < 0, "a supplier's customers slow orders when credit tightens");
  ok(U.deltas(nv, dn, "financing", "worse", { exposure: 0.7, demandLinked: false }).add.g1 === undefined, "no demand hit for a non-supplier");
  const pw = U.deltas(nv, dn, "policy", "worse", { atRisk: 0.078 });
  close(pw.add.tradeHitPct, 0.078 * 100 / (1 - nv.facts.usShare), 1e-9, "tighter rules: revenue at risk as a share of foreign sales");
  const lw = U.deltas(nv, dn, "legal", "worse", { worseUsd: 5e9, governance: true });
  close(lw.cash, -5e9 / nv.facts.shares, 1e-9, "a legal loss comes off each share in cash");
  ok(lw.add.erp === 0.25, "a governance hit adds risk premium");
  ok(Object.keys(U.deltas(nv, dn, "geo", "lifted", { exposure: 1 }).add).length === 0, "the Taiwan tail has no lifted change");
  ok(/rates \+50bp/.test(U.describe(d, nv)) && /\$0?\.?\d|a share in cash/.test(U.describe(lw, nv)), "input changes read in words");
}

// ---- Values ------------------------------------------------------------------
const ev = U.evaluate(nv, dn);
{
  close(ev.clean, L.compute(nv, dn).value, 0.01, "clean = the lab's own value at the same inputs");
  ok(ev.stress < ev.today && ev.today < ev.lifted && ev.lifted < ev.best, "stress < Mingstreet < lifted < best");
  ok(ev.today < ev.clean, "with these worries the Mingstreet value sits under the clean value");
  ok(ev.combos === 3 * 3 * 3 * 3 * 3 * 2, "every combination of the six factors valued once (geo has two states)");
  const sum = ev.bridge.reduce((a, b) => a + b.delta, 0);
  close(ev.clean + sum, ev.today, 0.05, "the bridge from clean adds up to the Mingstreet value");
  ok(ev.bridge.length === 6 && ev.bridge.every((b) => Number.isFinite(b.delta)), "a bridge step for each factor that applies");
  ok(ev.p10 <= ev.p50 && ev.p50 <= ev.p90, "weighted quantiles in order");
  // The trends factor is left out of "our odds average", where "worse" means
  // the trends turning back rather than a worry.
  const nvT = JSON.parse(JSON.stringify(nv));
  nvT.umbrella.exposure.trends = { applies: true, orient: 1, effectPct: 3, moves: { g1: 2, epsShock: -1 }, reverseMoves: { g1: 2 } };
  nvT.umbrella.odds.trends = { worse: 30, lifted: 45 };
  const evT = U.evaluate(nvT, dn);
  ok(evT.oursAvgWorse === ev.oursAvgWorse, "trends do not move our average worry odds");
  const tb = U.deltas(nvT, dn, "trends", "worse", nvT.umbrella.exposure.trends);
  ok(tb.add.g1 === -1 && tb.add.epsShock === undefined, "trends turning back reverse half the move and leave the raises out");
  ok(U.deltas(nvT, dn, "trends", "lifted", nvT.umbrella.exposure.trends).add.epsShock === -1, "trends that keep going carry the raises");
  ok(ev.chanceAbove >= 0 && ev.chanceAbove <= 100, "chance above the price in range");
  // Every factor at "now" with certainty equals clean.
  const noOdds = {}; for (const k of U.KEYS) noOdds[k] = { worse: 0, lifted: 0 };
  close(U.evaluate(nv, dn, noOdds).today, ev.clean, 0.01, "zero odds everywhere = the clean value");
  // Factor alone values.
  const dem = ev.factors.find((f) => f.key === "demand");
  ok(dem.moveIfWorse < 0 && dem.moveIfLifted > 0, "demand: worse lowers, beats raises the value");
  ok(dem.states.length === 3 && dem.states[0].label === "Demand breaks", "demand states labeled");
  const geo = ev.factors.find((f) => f.key === "geo");
  ok(geo.applies && geo.states.length === 2 && geo.odds.lifted === 0, "the Taiwan tail: shock or none");
  // Owner odds override.
  const more = U.evaluate(nv, dn, { demand: { worse: 60, lifted: 5 } });
  ok(more.today < ev.today && more.factors.find((f) => f.key === "demand").changed, "raising the demand-break odds lowers the value and is marked");
  const capped = U.oddsOf({ worse: 80, lifted: 80 });
  close(capped.worse + capped.lifted, 0.95, 1e-9, "worse + lifted never pass 95%");
  ok(U.oddsOf({ worse: "x" }, { worse: 12, lifted: 7 }).worse === 0.12, "bad input falls back to the build's odds");
  // The analysts' target does not cushion the states: each state moves by
  // the ratio our own methods (street weight 0) say.
  const own = { ...dn, weights: { ...dn.weights, street: 0 } };
  const allWorse = {}; for (const k of U.KEYS) allWorse[k] = { worse: 95, lifted: 0 };
  const allNow = {}; for (const k of U.KEYS) allNow[k] = { worse: 0, lifted: 0 };
  const ownRatio = U.evaluate(nv, own, allWorse).stress / U.evaluate(nv, own, allNow).clean;
  const legalCash = U.deltas(nv, dn, "legal", "worse", nv.umbrella.exposure.legal).cash;
  close((ev.stress - legalCash) / ev.clean, (U.evaluate(nv, own).stress - legalCash) / U.evaluate(nv, own).clean, 0.002, "stress moves as far as our own methods say, the street target left out of the move");
  ok(ownRatio > 0 && dn.weights.street > 0, "the fixture blends a street target");
  const usOnly = { ...nv, facts: { ...nv.facts, usShare: 1 } };
  ok(U.deltas(usOnly, dn, "policy", "worse", { atRisk: 0.05 }).add.tradeHitPct === undefined, "no foreign sales: no export hit");
}

// ---- What the price implies --------------------------------------------------
{
  // Put the price inside the reachable span and solve it back.
  const row = { ...nv, spot: Math.round((ev.today * 0.9) * 100) / 100 };
  const e2 = U.evaluate(row, dn);
  const dem = e2.factors.find((f) => f.key === "demand");
  ok(dem.implied && dem.implied.why === "ok" && dem.implied.pct > dem.odds.worse, "a lower price implies higher demand-break odds than ours");
  const o = {}; o.demand = { worse: dem.implied.pct, lifted: row.umbrella.odds.demand.lifted * (1 - dem.implied.pct / 100) / (1 - row.umbrella.odds.demand.worse / 100) };
  close(U.evaluate(row, dn, o).today, row.spot, row.spot * 0.004, "the implied demand odds give back the price");
  ok(e2.together && e2.together.why === "ok" && e2.together.pct > 0 && e2.together.pct < 100, "all-at-once implied chance found");
  // Price above lifted: no chance gets there.
  const hi = U.evaluate({ ...nv, spot: ev.lifted * 1.5 }, dn);
  ok(hi.together.why === "above" && /every worry clears/.test(hi.together.note), "a price above the lifted case says so");
  const lo = U.evaluate({ ...nv, spot: ev.stress * 0.5 }, dn);
  ok(lo.together.why === "below", "a price under the stress case says so");
  ok(lo.factors.filter((f) => f.applies).every((f) => f.implied.why === "below"), "no single factor explains a price under stress");
}

// ---- Why it is priced this way ------------------------------------------------
{
  const row = { ...nv, spot: Math.round(ev.today * 0.85 * 100) / 100 };
  const e2 = U.evaluate(row, dn);
  const w = U.whyPriced(row, e2, L.implied(row, dn), dn);
  ok(w.lines.some((l) => l.k === "price" && /below our risk-weighted value/.test(l.text)), "price line: below our value");
  ok(w.lines.some((l) => l.k === "worry"), "worry line");
  ok(w.lines.some((l) => l.k === "street" && /Analysts' mean target/.test(l.text)), "analysts' target compared");
  ok(w.verdict && w.verdict.position === "between" && /between the market and the analysts/.test(w.verdict.text), "where we sit: between price and street");
  ok(w.ladder.length >= 6 && w.ladder.every((x, i) => !i || x.value >= w.ladder[i - 1].value), "ladder sorted low to high");
  const noStreet = U.whyPriced({ ...row, street: {} }, e2, null, dn);
  ok(noStreet.verdict && /No analyst target/.test(noStreet.verdict.text), "no target: says so");
  ok(U.whyPriced(row, null) === null, "no umbrella, no read");
}

// ---- Rule-set odds and evidence ---------------------------------------------
{
  const u = nv.umbrella;
  ok(u.odds.rates.worse > u.odds.rates.lifted && u.why.rates.some((x) => /2-year yield sits 0.73/.test(x)) && u.why.rates.some((x) => /hike/.test(x)) && u.why.rates.some((x) => /CPI/.test(x)), "rates: hikes priced, a hike line and hot CPI tilt to higher for longer");
  ok(u.exposure.financing.exposure === FINANCING_ROLE_EXPOSURE.supplier && u.exposure.financing.demandLinked, "financing: the supplier role");
  ok(u.odds.financing.worse >= 15 + 8 + 15 && u.why.financing.some((x) => /Bust signs/.test(x)), "financing: widening spreads and bust signs raise the odds");
  ok(u.exposure.policy.topics.includes("chips-export") && Math.abs(u.exposure.policy.atRisk - 0.13) < 1e-9 && u.exposure.policy.atRiskFrom === "china" && Math.abs(u.exposure.policy.regain - 0.065) < 1e-9, "policy: China share drives revenue at risk and regained");
  ok(u.why.policy.some((x) => /Federal Register: 1 rule/.test(x)), "policy: one Federal Register doc in 90 days (the old one is left out)");
  ok(u.why.policy.some((x) => /Made-up export curbs line/.test(x)) && !u.why.policy.some((x) => /Settled line/.test(x)), "policy: open linked line counted, settled one not");
  ok(u.why.policy.some((x) => /Watch: "Made-up government stake line"/.test(x)), "policy: a company line with no set direction is shown to watch");
  ok(u.odds.policy.worse === 12 + 2 + 5 + 10, "policy odds: base + doc + line + negative regulatory news");
  ok(u.exposure.legal.applies && u.exposure.legal.worseUsd === 5e9 && u.exposure.legal.governance, "legal: the reasonably possible loss and the leadership filing");
  ok(u.why.legal.some((x) => /legal reserve \$2\.0B/.test(x)), "legal: the SEC reserve shown");
  ok(u.odds.demand.worse >= 15 + 10 && u.why.demand.some((x) => /recession odds 30%/.test(x)), "demand: bust stage and recession odds");
  ok(u.exposure.geo.applies && u.exposure.geo.exposure === 0.6 && u.odds.geo.worse === 7.8, "geo: a Taiwan-linked name takes the line's yearly chance");
  // Names without the exposure.
  ok(!mega.umbrella.exposure.geo.applies && !mega.umbrella.exposure.legal.applies, "no Taiwan link and no legal data: those factors are not counted");
  ok(mega.umbrella.exposure.policy.applies && mega.umbrella.exposure.policy.atRisk > 0, "40% foreign sales: a small policy exposure");
  ok(!bank.umbrella.exposure.policy.applies || bank.umbrella.exposure.policy.topics.length === 0, "a made-up bank with no tag: no or small policy factor");
  ok(bank.umbrella.exposure.financing.exposure === 0.5, "financials: half exposure to credit");
  const p3 = payload.rows.PEER3.umbrella;
  ok(p3.exposure.financing.exposure === 1 && p3.odds.financing.worse >= 15 + 8 + 3, "leverage and a default chance raise financing exposure; flags raise the odds");
  ok(Object.values(payload.rows).every((r) => r.umbrella && r.umbrella.base && Number.isFinite(r.umbrella.base.today)), "every row gets a baked umbrella value");
  ok(payload.umbrella.count === Object.keys(payload.rows).length && /Display only/.test(payload.umbrella.note), "file-level summary");
  // Cuts priced flip the rates tilt.
  const dove = umbrellaExposure({ row: nv, ctx: { pricedPts: -0.6, fed: { cut: 80, hike: 0, hold: 20 }, cpi: 2.2 } });
  ok(dove.odds.rates.lifted > dove.odds.rates.worse, "cuts priced and cool CPI tilt to cuts");
  // Positive legal news lifts the overhang odds.
  const good = umbrellaExposure({ row: { ...nv, news: [{ type: "legal", label: "Legal", surprise: 2, title: "Made-up dismissal" }] }, ctx: {}, legal: null });
  ok(good.exposure.legal.applies === false || good.odds.legal.lifted > 8, "good legal news: no loss counted, or better odds of lifting");
  // Credit trends tilt financing: the larger of the five-day rule and the
  // trend counts (one widening is not counted twice), and the trends together
  // are capped.
  const fin = (ctx) => umbrellaExposure({ row: { ...nv, news: [] }, ctx }).odds.financing;
  const base = fin({ hyOas: 3.5, hyOasChg5d: 0 });
  const five = fin({ hyOas: 3.5, hyOasChg5d: 0.3 });
  const both = fin({ hyOas: 3.5, hyOasChg5d: 0.3, trends: { spreads: { dir: "widening", read: "Made-up widening.", tilt: { worse: 6, lifted: 0 } } } });
  ok(five.worse - base.worse === 8 && both.worse === five.worse, "a widening seen by both the five-day rule and the trend counts once, at the larger");
  const huge = fin({ hyOas: 3.5, hyOasChg5d: 0, trends: { spreads: { dir: "widening", read: "a", tilt: { worse: 9, lifted: 0 } }, issuance: { dir: "falling", read: "b", tilt: { worse: 9, lifted: 0 } }, raising: { dir: "rising", read: "c", tilt: { worse: 9, lifted: 0 } } } });
  ok(huge.worse - base.worse <= 10, `credit trends together move the worse odds by at most 10 points (${huge.worse - base.worse})`);
  const ease = fin({ hyOas: 3.5, hyOasChg5d: 0, trends: { spreads: { dir: "tightening", read: "d", tilt: { worse: -4, lifted: 4 } } } });
  ok(ease.worse < base.worse && ease.lifted > base.lifted, "tightening spreads lower the worse odds and raise the lifted odds");
}

// ---- Market context -----------------------------------------------------------
{
  const ctx = umbrellaContext({
    macro: { macroContext: { factors: { rates: { detail: { pricedPct: 0.73, fedFunds: 3.96, twoYear: 4.69, source: "2Y vs fed funds" } }, inflation: { detail: { cpiYoy: 4.1 } } } }, credit: { oas: 3.77, oasChg5d: 0.25, oasAsOf: "2026-11-26" } },
    fedNext: { cut: 1, hike: 96, hold: 3, meeting: "December 2026", venue: "kalshi" },
    historyRhymesOwner: { stage: { id: "bust", label: "Bust signs showing" } }, predictionState: PRED, recessionOdds: 30, nowMs: NOW,
  });
  ok(ctx.pricedPts === 0.73 && ctx.cpi === 4.1 && ctx.hyOas === 3.77 && ctx.aiStage.id === "bust" && ctx.fed.hike === 96, "context reads rates, CPI, credit, stage and the Fed line");
  ok(ctx.taiwan && ctx.taiwan.pct === 8.5 && ctx.taiwan.pYear < 8.5 && ctx.taiwan.pYear > 7, "Taiwan line scaled to about a year");
  ok(umbrellaContext({}).taiwan === null && umbrellaContext({}).fed === null, "no data: empty context, no crash");
  const g = geoShares(CHIP_SEGMENTS);
  ok(g.china === 0.13 && g.taiwan === 0.2 && g.us === 0.6, "revenue split: China with Hong Kong, Taiwan, US");
  ok(geoShares(null).china === null, "no split: nulls");
  ok(linkedLines(PRED, "NVDA", NOW).length === 3, "open linked lines only");
  ok(frDocsFor(FR, "NVDA", NOW).length === 1 && frDocsFor(null, "NVDA", NOW).length === 0, "Federal Register docs in 90 days");
}

// ---- The policy ladder and the filing's own warning of a loss (fix 7) --------
{
  const g = geoShares(CHIP_SEGMENTS);
  ok(Math.abs(g.asia - 0.4) < 1e-9 && geoShares({ geographic: [{ name: "Americas", value: 60 }, { name: "Asia Pacific", value: 40 }] }).asia === 0.4 && geoShares(null).asia === null, "revenue split: every Asian line");
  const amt = (n) => ({ type: "regulatory", surprise: -2, hits: "revenue", period: "year", ...n });
  const lad = policyLadder({ geo: g, revenue: 200e9, analysts: { nextSales90: -3.2, nextSales30: -1 }, news: [amt({ title: "Company says about 1%", amountUsdM: 2000, source: "SEC EDGAR" }), amt({ title: "Analyst says a fifth", amountUsdM: 40000, source: "CNBC" })] });
  ok(lad.map((r) => r.id).join() === "company,consensus,china,report,asia", "rungs from the smallest claim to the largest, each from its own source");
  ok(lad[0].share === 0.01 && lad[1].share === 0.032 && lad[1].usd === 6.4e9 && lad[3].share === 0.2 && lad[4].share === 0.4, "shares and dollars of a year's sales");
  ok(!policyLadder({ geo: g, revenue: null, analysts: { nextSales90: 4 } }).some((r) => r.id === "consensus" || r.usd != null), "a raised estimate is no rung; no revenue, no dollars");
  const L2 = nv.umbrella.exposure.policy.ladder;
  ok(L2 && L2.map((r) => r.id).join() === "china,asia" && L2[0].used && !L2[1].used && L2.every((r) => Number.isFinite(r.value)), "the chip name's ladder is baked with a value per rung, the one in use marked");
  const worse = ev.factors.find((x) => x.key === "policy").states.find((x) => x.id === "worse").value;
  close(L2[0].value, worse, 0.02, "the rung in use gives the same value as the worse case");
  ok(L2[1].value < L2[0].value, "a bigger share at risk is worth less");
  // A split that never names China: the rule of thumb, never "0% of sales".
  const noChina = umbrellaExposure({ row: { ...nv, news: [] }, ctx: {}, segments: { geographic: [{ name: "United States", value: 60 }, { name: "Asia Pacific", value: 40 }] } }).exposure.policy;
  ok(noChina.atRisk === 0.05 && noChina.atRiskFrom === "rule" && noChina.ladder.map((r) => r.id).join() === "rule,asia" && noChina.ladder[0].used && /No China line/.test(noChina.note), "no China line in the split: 5% rule of thumb, shown as its own rung");
  ok(!mega.umbrella.exposure.policy.ladder, "no export exposure and no sized report: no ladder");
  // Legal: the newest report's own words, no bad news needed.
  const base = { ...nv, news: [], filings: { items: [], legalPossible: { quote: "Fines are reasonably possible and could be material.", form: "10-Q", filed: "2026-12-09" } } };
  const said = umbrellaExposure({ row: base, ctx: {} });
  ok(said.exposure.legal.applies && said.exposure.legal.worseUsd === Math.round(0.01 * nv.facts.marketCap) && said.why.legal.some((x) => /filed 2026-12-09 calls legal losses/.test(x)), "a filing that says a loss could be material takes 1% of market value");
  ok(umbrellaExposure({ row: base, ctx: {}, legal: { possibleHighUsd: 4e9 } }).exposure.legal.worseUsd === 4e9, "a stated size replaces the 1%");
  const lateNews = [{ type: "legal", surprise: -1, hard: "late-filing", label: "Lawsuit or investigation", title: "Told the SEC a report will be late" }];
  const lateRow = { ...nv, news: lateNews, filings: { items: [{ kind: "late", open: true, date: "2026-12-04", label: "Late" }] } };
  const once = umbrellaExposure({ row: lateRow, ctx: {} }), alone = umbrellaExposure({ row: { ...lateRow, filings: null }, ctx: {} });
  ok(once.exposure.legal.worseUsd === 0 && once.exposure.legal.governance && alone.exposure.legal.worseUsd > 0, "a late-filing notice counts once: as the red flag when the filing list has it, else as legal news");
}

// ---- SEC loss contingencies ---------------------------------------------------
{
  ok(JSON.stringify(legalPeriods(NOW)) === JSON.stringify(["CY2026Q3I", "CY2026Q2I"]), "the two latest quarter ends with 10-Qs filed");
  ok(JSON.stringify(legalPeriods(Date.parse("2026-02-25T00:00:00Z"))) === JSON.stringify(["CY2025Q4I", "CY2025Q3I"]) || legalPeriods(Date.parse("2026-02-25T00:00:00Z"))[0] === "CY2025Q4I", "year turn handled");
  ok(JSON.stringify(legalPeriods(Date.parse("2026-03-10T00:00:00Z"))) === JSON.stringify(["CY2025Q4I", "CY2025Q3I"]), "early March reads the December quarter");
  ok(legalDue({}, NOW) && !legalDue({ legal: { fetchedAt: new Date(NOW - 2 * 86400000).toISOString() } }, NOW) && legalDue({ legal: { fetchedAt: new Date(NOW - 8 * 86400000).toISOString() } }, NOW), "weekly refresh");
  const urls = [];
  const fetchJson = async (url) => {
    urls.push(url);
    if (/LossContingencyAccrualAtCarryingValue\/USD\/CY2026Q3I/.test(url)) return { data: [{ cik: 1045810, val: 2e9, end: "2026-09-28" }, { cik: 999, val: 5 }] };
    if (/LossContingencyEstimateOfPossibleLoss\/USD\/CY2026Q2I/.test(url)) return { data: [{ cik: 1045810, val: 4e9, end: "2026-06-29" }] };
    if (/RangeOfPossibleLossMaximum\/USD\/CY2026Q3I/.test(url)) throw new Error("HTTP 404");
    return { data: [] };
  };
  const read = await fetchLegalFrames({ cikMap: new Map([["NVDA", "0001045810"]]), fetchJson, nowMs: NOW });
  ok(read.calls === 6 && urls.every((u) => u.startsWith("https://data.sec.gov/api/xbrl/frames/us-gaap/")), "six frames calls, SEC frames only");
  ok(read.bySym.NVDA.accrualUsd === 2e9 && read.bySym.NVDA.period === "CY2026Q3I", "reserve from the latest quarter");
  ok(read.bySym.NVDA.possibleHighUsd === 4e9, "an older quarter fills only what the newer lacks");
  ok(read.errors.length === 1 && /404/.test(read.errors[0]), "a failed call is noted, not fatal");
  ok(!read.bySym.ZZZ && Object.keys(read.bySym).length === 1, "filers outside the universe are dropped");
  const rng = umbrellaExposure({ row: { ...nv, news: [] }, ctx: {}, legal: { accrualUsd: 1e9, rangeMaxUsd: 3e9 } });
  ok(rng.exposure.legal.worseUsd === 2e9, "the top of the possible-loss range counts beyond the reserve (range max less the accrual)");
  const two = await fetchLegalFrames({ cikMap: new Map([["GOOGL", "0001652044"], ["GOOG", "0001652044"], ["XYZ", "0000000999"]]), symbols: ["GOOGL", "GOOG"], nowMs: NOW,
    fetchJson: async (url) => (/AccrualAtCarryingValue\/USD\/CY2026Q3I/.test(url) ? { data: [{ cik: 1652044, val: 1e9, end: "2026-09-30" }, { cik: 999, val: 7e9 }] } : { data: [] }) });
  ok(two.bySym.GOOG?.accrualUsd === 1e9 && two.bySym.GOOGL?.accrualUsd === 1e9 && !two.bySym.XYZ, "both share classes get the row; names outside the covered list are dropped");
}

// ---- Daily log and three-month check -----------------------------------------
{
  let st = updateUmbrellaLog({}, payload, { nowMs: Date.parse("2026-08-03T15:00:00Z") });
  ok(Object.keys(st.log).length === 1 && st.log["2026-08-03"].rows.NVDA.length === 7, "one row per stock per ET day");
  ok(umbrellaCheck(st, { nowMs: Date.parse("2026-09-01T15:00:00Z") }).status === "collecting" && umbrellaCheck(st, { nowMs: Date.parse("2026-09-01T15:00:00Z") }).firstCheck === "2026-11-02", "collecting until 91 days pass");
  // Ninety-one days later the prices have moved.
  const later = JSON.parse(JSON.stringify(payload));
  for (const r of Object.values(later.rows)) r.spot = Math.round(r.umbrella.base.today * 100) / 100;
  st = updateUmbrellaLog(st, later, { nowMs: Date.parse("2026-11-02T15:00:00Z") });
  const ck = umbrellaCheck(st, { nowMs: Date.parse("2026-11-02T20:00:00Z") });
  ok(ck.status === "checked" && ck.pairs === Object.keys(payload.rows).length && ck.medianMissPct.mingstreet === 0, "a price that lands on the Mingstreet value scores a zero miss");
  ok(ck.medianMissPct.noChange > 0 && ck.direction && ck.direction.hitPct === 100, "no-change misses; direction right");
  ok(ck.byVersion && ck.byVersion[VALUATION_UMBRELLA_VERSION] && ck.byVersion[VALUATION_UMBRELLA_VERSION].pairs === ck.pairs, "the check splits rows by umbrella version, so a rule change is checked on its own");
  st = updateUmbrellaLog(st, later, { nowMs: Date.parse("2028-01-02T15:00:00Z") });
  ok(!st.log["2026-08-03"], "days past the keep window drop out");
  ok(umbrellaCheck({}, {}).status === "collecting", "empty log");
}

// ---- The page copy is the same code ----------------------------------------
{
  const src = valuationUmbrellaFactory.toString();
  ok(!src.includes("\\") && !src.includes("`") && !src.includes("${"), "factory is safe to paste into the app.js template");
  const copyLab = new Function("return (" + valuationLabFactory.toString() + ")()")();
  const copy = new Function("lab", "return (" + src + ")(lab)")(copyLab);
  close(copy.evaluate(nv, dn).today, ev.today, 1e-9, "toString copy gives the same Mingstreet value");
  const client = await readFile(new URL("./render/valuation-lab-client.mjs", import.meta.url), "utf8");
  ok(/var VU = \(\$\{valuationUmbrellaFactory\.toString\(\)\}\)\(VL\)/.test(client) && /stonks-valuation-umbrella-v1/.test(client), "the page pastes the factory and keeps odds per device");
  const app = await readFile(new URL("../app.js", import.meta.url), "utf8");
  ok(app.includes("function vuHtml(") && app.includes("data-vu-odds") && !app.includes("valuation-umbrella.json"), "app.js has the umbrella and never reads the state file");
}

// ---- MCP ---------------------------------------------------------------------
{
  const { TOOLS } = await import("../lib/mcp/tools.mjs");
  const tool = TOOLS.find((t) => t.name === "value_stock");
  ok(tool.inputSchema.properties.umbrella_odds && tool.inputSchema.properties.umbrella_odds.properties.demand, "value_stock takes umbrella odds");
  const store = { get: async (k) => (k === VALUATION_LAB_KEY ? Buffer.from(JSON.stringify(payload)) : null) };
  const ctx = { principal: { owner: true }, store, now: () => NOW };
  const out = await tool.run(ctx, { symbol: "NVDA" });
  const u = out.results.umbrella;
  ok(u && Math.abs(u.mingstreet_value - ev.today) < 0.011 && Math.abs(u.clean_value - ev.clean) < 0.011, "MCP umbrella = page umbrella");
  ok(u.factors.length === 7 && u.factors.find((f) => f.key === "policy").evidence.length > 0 && Array.isArray(u.why_priced_this_way), "factors with evidence and the why-priced read");
  const out2 = await tool.run(ctx, { symbol: "NVDA", umbrella_odds: { demand: { worse: 60 } } });
  ok(out2.results.umbrella.mingstreet_value < u.mingstreet_value && out2.results.umbrella.factors.find((f) => f.key === "demand").changed_by_caller, "caller odds change the value");
  ok(out.ai_calls === 0, "zero AI calls");
  const noU = JSON.parse(JSON.stringify(payload)); delete noU.rows.NVDA.umbrella;
  const out3 = await tool.run({ ...ctx, store: { get: async (k) => (k === VALUATION_LAB_KEY ? Buffer.from(JSON.stringify(noU)) : null) } }, { symbol: "NVDA" });
  ok(out3.results.umbrella === null, "no umbrella in the file: null, the rest still works");
}

// ---- Access, ownership, switch, build wiring --------------------------------
{
  ok(isPremiumKey(VALUATION_UMBRELLA_KEY) && JSON.stringify(roleClaimForKey(VALUATION_UMBRELLA_KEY)) === JSON.stringify(["tr", "tp"]), "valuation-umbrella.json is Owner-only");
  ok(OPTIONAL_BAKE_KEYS.includes(VALUATION_UMBRELLA_KEY), "optional bake key (a failure or off keeps the prior file)");
  const s = OWNER_SETTINGS.find((x) => x.key === "VALUATION_UMBRELLA");
  ok(s && s.default === true && s.scope === "build" && s.tab === "Research" && !s.picks, "Owner Settings switch, not a picks setting");
  ok(valuationUmbrellaEnabled({}) && !valuationUmbrellaEnabled({ VALUATION_UMBRELLA: "0" }) && !valuationUmbrellaEnabled({ VALUATION_UMBRELLA: "off" }), "kill switch");
  const build = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
  ok(/const valuationUmbrellaPrev = await readPriorDataJson\(VALUATION_UMBRELLA_KEY\)/.test(build), "state read before the wipe");
  ok(/if \(valuationUmbrellaEnabled\(\)\)/.test(build) && /attachUmbrella\(lab, valuationLabFactory\(\)/.test(build), "joined onto the lab rows behind the switch");
  const iUmb = build.indexOf("attachUmbrella(lab, valuationLabFactory()"), iWrite = build.indexOf("await writeFile(resolve(DATA_DIR, VALUATION_LAB_KEY), JSON.stringify(lab)");
  ok(iUmb > 0 && iWrite > iUmb, "the lab file is written after the umbrella joins");
  const src = await readFile(new URL("../lib/valuation-umbrella.mjs", import.meta.url), "utf8");
  ok(!/anthropic|insight-provider|gemini|generateContent/i.test(src), "no AI call in the umbrella");
}

console.log(`valuation-umbrella smoke: ${checks} checks passed`);
