// Offline checks for Valuation trends (lib/valuation-trends.mjs, 2026-12-01):
// the market reads (rates, spreads, bond sales, hyperscaler capex, sector
// money flow), each stock's trend items and their input moves, the factor's
// orientation and odds, the umbrella's seventh factor and its rate and credit
// odds tilts, the switch-off equivalence, the MCP fields, the page card, the
// Owner Settings switch and the build wiring. Synthetic data only (made-up
// companies and numbers).
// Run: node scripts/valuation-trends-smoke.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { valuationLabFactory, VALUATION_LAB_KEY } from "../lib/valuation-lab.mjs";
import { valuationUmbrellaFactory, attachUmbrella, umbrellaExposure } from "../lib/valuation-umbrella.mjs";
import {
  ratesTrend, spreadsTrend, issuanceTrend, capexTrend, sectorFlows, marketTrends, priceTrend, raisesFor, stockTrendItems, priceTrendItems,
  attachTrends, valuationTrendsEnabled, cleanSeries, changeOver, pctileOf, TREND_RULES, raiseEventsFrom, raisingTrend, dedupeRaises, dropOpenBar,
} from "../lib/valuation-trends.mjs";
import { OWNER_SETTINGS } from "../lib/owner-settings.mjs";
import { valuationPayload } from "./valuation-lab-smoke.mjs";

const L = valuationLabFactory();
const U = valuationUmbrellaFactory(L);
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const NOW = Date.parse("2026-11-30T21:00:00Z");

// Business-day dates ending 2026-11-30.
function bdays(n, end = "2026-11-30") {
  const out = [];
  let t = Date.parse(`${end}T00:00:00Z`);
  while (out.length < n) { const d = new Date(t); const w = d.getUTCDay(); if (w !== 0 && w !== 6) out.unshift(d.toISOString().slice(0, 10)); t -= 86400000; }
  return out;
}
// A series from a function of the index (0 = oldest).
const series = (n, f, end) => bdays(n, end).map((date, i) => ({ date, value: Math.round(f(i, n) * 1000) / 1000 }));

// ---- Helpers ----
{
  const s = cleanSeries([{ date: "2026-01-02", value: 1 }, { date: "bad", value: 2 }, { date: "2026-01-01", value: "x" }, { date: "2026-01-01", value: 3 }]);
  ok(s.length === 2 && s[0].t === "2026-01-01" && s[0].v === 3, "cleanSeries sorts, drops bad rows, keeps the last value per day");
  ok(changeOver(s, 1).chg === -2 && changeOver(s, 5) === null, "changeOver needs n+1 points");
  ok(pctileOf(s) === null, "percentile needs 60 points");
  ok(pctileOf(cleanSeries(series(100, (i) => i))) > 99, "the newest high is near the 100th percentile");
}

// ---- Rates ----
{
  const up = ratesTrend({ dgs10: series(130, (i) => 4.0 + (i >= 70 ? (i - 70) * 0.008 : 0)), dgs2: series(130, (i) => 3.6 + (i >= 70 ? (i - 70) * 0.01 : 0)), dff: series(130, () => 3.6), nowMs: NOW });
  ok(up.dir === "up" && !up.early && up.hiking && !up.gapRising && up.tilt.worse === 8 && up.tilt.lifted === -5, `a steady rise reads up; the gap is already at the hiking level the umbrella counts, so its rise adds nothing (${up.dir} ${up.tilt.worse}/${up.tilt.lifted})`);
  const below = ratesTrend({ dgs10: series(130, (i) => 4.0 + (i >= 70 ? (i - 70) * 0.008 : 0)), dgs2: series(130, (i) => 3.3 + (i >= 70 ? (i - 70) * 0.008 : 0)), dff: series(130, () => 3.6), nowMs: NOW });
  ok(below.gapRising && !below.hiking && below.tilt.worse === 8 + 3, `a gap rising toward hikes adds +3 below the hiking level (${below.tilt.worse})`);
  ok(up.hiking && /Markets price hikes/.test(up.read) && /10-year/.test(up.read), "2-year well over fed funds reads as hikes priced");
  const turn = ratesTrend({ dgs10: series(130, (i) => (i < 110 ? 4.0 + i * 0.005 : 4.55 - (i - 110) * 0.012)), dgs2: series(130, () => 3.5), dff: series(130, () => 3.6), nowMs: NOW });
  ok(turn.dir === "down" && turn.early && turn.tilt.worse === -2 && turn.tilt.lifted === 4, `a 20-session drop against a 60-session rise is an early turn down (${turn.dir} ${turn.early})`);
  const flat = ratesTrend({ dgs10: series(130, () => 4.2), dgs2: series(130, () => 3.6), dff: series(130, () => 3.6), nowMs: NOW });
  ok(flat.dir === "flat" && flat.tilt.worse === 0 && flat.tilt.lifted === 0 && !flat.hiking, "flat yields tilt nothing");
  const stale = ratesTrend({ dgs10: series(130, () => 4.2, "2026-10-01"), nowMs: NOW });
  ok(stale.dir === "unknown", "a stale 10-year series reads unknown");
}

// ---- Spreads ----
{
  const wid = spreadsTrend({ hy: series(700, (i, n) => (i < n - 20 ? 3.0 : 3.0 + (i - (n - 20)) * 0.03)), ig: series(700, (i, n) => (i < n - 20 ? 0.8 : 0.8 + (i - (n - 20)) * 0.008)), nowMs: NOW });
  ok(wid.dir === "widening" && !wid.early && wid.igConfirms && wid.tilt.worse === 12 && wid.tilt.lifted === -4, `junk +0.57 in 20 sessions with investment grade confirming (${wid.tilt.worse})`);
  const early = spreadsTrend({ hy: series(700, (i, n) => (i < n - 40 ? 3.5 + Math.sin(i / 9) * 0.6 : i < n - 20 ? 2.6 : 2.6 + (i - (n - 21)) * 0.01)), nowMs: NOW });
  ok(early.dir === "widening" && early.early && early.tilt.worse === 4, `a small rise from a low base is an early widening (${early.dir} ${early.early} pctile ${early.hy.pctile3y})`);
  const tight = spreadsTrend({ hy: series(700, (i, n) => 4 - Math.max(0, i - (n - 70)) * 0.015), nowMs: NOW });
  ok(tight.dir === "tightening" && tight.tilt.lifted === 5 && tight.tilt.worse === -3, "a steady fall reads tightening");
}

// ---- Bond sales ----
{
  const months = [];
  for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= 12; m++) { const k = `${y}-${String(m).padStart(2, "0")}`; if (k > "2026-11") break; months.push({ m: k, ig: 150, hy: y === 2026 && m >= 8 ? 50 : 25, cv: y === 2026 && m >= 8 ? 20 : 10 }); }
  const ipo = { raises: { bonds: { months } } };
  const rising = issuanceTrend({ ipoCredit: ipo, spreads: { dir: "widening" }, nowMs: NOW });
  ok(rising.dir === "rising" && rising.months.join() === "2026-08,2026-09,2026-10" && rising.tilt.worse === 4, `the current month is left out and risky supply doubled into widening (${rising.months})`);
  ok(issuanceTrend({ ipoCredit: ipo, spreads: { dir: "tightening" }, nowMs: NOW }).tilt.lifted === 3, "supply met by tightening spreads helps");
  ok(issuanceTrend({ ipoCredit: { raises: { bonds: { months: months.slice(-4) } } }, nowMs: NOW }).dir === "unknown", "no year-earlier months reads unknown");
  const holed = months.map((x) => (x.m === "2025-09" ? { ...x, hy: null } : x));
  ok(issuanceTrend({ ipoCredit: { raises: { bonds: { months: holed } } }, spreads: { dir: "widening" }, nowMs: NOW }).dir === "unknown", "a blank year-earlier month is not read as zero");
}

// ---- Today's unfinished bar ----
{
  const bars = [{ t: "2026-11-30", c: 100 }, { t: "2026-12-01", c: 104 }];
  ok(dropOpenBar(bars, Date.parse("2026-12-01T15:00:00Z")).length === 1, "an in-session build leaves today's unfinished bar out (10:00 ET)");
  ok(dropOpenBar(bars, Date.parse("2026-12-01T21:15:00Z")).length === 2, "after the 16:00 ET close today's bar counts");
  ok(dropOpenBar(bars, Date.parse("2026-12-02T15:00:00Z")).length === 2, "yesterday's bar is never dropped");
  ok(dropOpenBar([], NOW).length === 0 && dropOpenBar(null, NOW).length === 0, "no bars, no crash");
}

// ---- Capex ----
const AI = { totals: { runRateVsFyPct: 45, yoyPct: 50, revenue: { capexToRevenueTtmPct: 26, capexToRevenueFyPriorPct: 14 }, guidance: { period: "CY2026", latestAsOf: "2026-10-29", companies: [
  { ticker: "AAA", change: "lowered from $175B" }, { ticker: "BBB", change: "reiterated" }, { ticker: "MEGA", change: "raised from $130B" }, { ticker: "CCC", change: "reiterated" }] } } };
const CX = capexTrend({ aiCapex: AI, rates: { dir: "up" } });
{
  ok(CX.dir === "up" && CX.strength === 1 && CX.guided && CX.raised.join() === "MEGA" && CX.lowered.join() === "AAA", "spending 45% above the last year with guidance reads up at full strength");
  ok(/not slowing for rates/.test(CX.read), "capex climbing while rates rise is called out");
  ok(!/\+45/.test(CX.read) && /45\.0% above the last full year/.test(CX.read), "no doubled sign in the capex read");
  const slower = capexTrend({ aiCapex: { totals: { ...AI.totals, runRateVsFyPct: 45, yoyPct: 72 } } });
  ok(slower.dir === "up" && slower.slowing && slower.strength === 0.5 && /more slowly than last year/.test(slower.read), "still rising but 15+ points slower than last year counts half");
  const slow = capexTrend({ aiCapex: { totals: { runRateVsFyPct: 5, guidance: { companies: [{ ticker: "A", change: "lowered" }, { ticker: "B", change: "lowered" }] } } } });
  ok(slow.dir === "down" && slow.strength < 0, "more cuts than raises with a small run-rate reads down");
  ok(capexTrend({ aiCapex: null }).dir === "unknown", "no capex file reads unknown");
  const OL = { year: 2027, doubt: true, why: ["Outside forecasts: 2 cuts, 2 delays"], read: "2027 in doubt", supplierTape: { medianRelPct: -12 }, outside: { cuts: 2, delays: 2 } };
  const doubtFull = capexTrend({ aiCapex: { totals: { ...AI.totals, outlook: OL } } });
  ok(doubtFull.dir === "up" && doubtFull.slowing && doubtFull.strength === 0.5 && doubtFull.forward?.steppedDown === "slowing" && /Forward: 2027 in doubt/.test(doubtFull.read), "doubt about next year halves a speeding-up buildout");
  const doubtSlow = capexTrend({ aiCapex: { totals: { ...AI.totals, yoyPct: 72, outlook: OL } } });
  ok(doubtSlow.dir === "flat" && doubtSlow.strength === 0 && doubtSlow.forward?.steppedDown === "flat" && doubtSlow.forward.tapeRelPct === -12, "doubt about next year makes a slowing buildout hold pace");
  const noDoubt = capexTrend({ aiCapex: { totals: { ...AI.totals, outlook: { ...OL, doubt: false } } } });
  ok(noDoubt.dir === "up" && !noDoubt.slowing && noDoubt.forward?.steppedDown === null, "an outlook with no doubt changes nothing");
  ok(capexTrend({ aiCapex: { totals: { runRateVsFyPct: 5, outlook: OL, guidance: { companies: [{ ticker: "A", change: "lowered" }, { ticker: "B", change: "lowered" }] } } } }).dir === "down", "doubt never lifts a shrinking read");
}

// ---- Sector flows ----
const DATES = bdays(80);
const SPY = DATES.map((t, i) => ({ t, c: 500 + i }));
const WIDE = { bars: { dates: DATES, c: { XLK: DATES.map((t, i) => 200 * (1 + i * 0.004)), XLE: DATES.map((t, i) => 90 * (1 - i * 0.002)), XLU: DATES.map((t, i) => (i < 58 ? 70 * (1 - i * 0.002) : 70 * (1 - 58 * 0.002) * (1 + (i - 58) * 0.006))) } } };
const FLOWS = sectorFlows({ wideState: WIDE, spyCloses: SPY });
{
  const by = Object.fromEntries(FLOWS.rows.map((r) => [r.fund, r]));
  ok(by.XLK.dir === "in" && !by.XLK.early && by.XLE.dir === "out", `tech in, energy out (${by.XLK.rel3m} / ${by.XLE.rel3m})`);
  ok(by.XLU.dir === "in" && by.XLU.early, `utilities just turned in (${by.XLU.rel1m} / ${by.XLU.rel3m})`);
  ok(/money moving in/.test(FLOWS.read) && FLOWS.rows[0].fund === "XLK", "sorted by three-month flow");
  ok(/XLU \+[0-9.]+% vs SPY over the last month, a fresh turn/.test(FLOWS.read), "an early turn shows the one-month number that triggered it");
  ok(sectorFlows({ wideState: null, spyCloses: SPY }).rows.length === 0, "no stored closes, no rows");
}

// ---- Price trend ----
function chainOf(f) { const d = bdays(260); return { _bars: d.map((t, i) => ({ t, c: f(i) })) }; }
const SPY260 = bdays(260).map((t) => ({ t, c: 500 }));
{
  const up = priceTrend(chainOf((i) => 100 + i * 0.5), SPY260);
  ok(up.dir === "up" && !up.early && up.sma200Rising, "a steady climb is an uptrend");
  const dn = priceTrend(chainOf((i) => 300 - i * 0.5), SPY260);
  ok(dn.dir === "down", "a steady fall is a downtrend");
  // Falling, then a sharp turn up that has just pushed the 50-day over the 200-day.
  const cross = priceTrend(chainOf((i) => (i < 225 ? 200 - i * 0.2 : 155 + (i - 225) * 1.5)), SPY260);
  ok(cross.early && cross.dir === "up" && cross.crossAgo != null, `a fresh 50/200 cross reads as an early uptrend (${JSON.stringify({ d: cross.dir, c: cross.crossAgo })})`);
  const pcross = priceTrend(chainOf((i) => (i < 240 ? 200 - i * 0.2 : 152 + (i - 240) * 1.5)), SPY260);
  ok(pcross.early && pcross.dir === "up" && pcross.crossAgo == null && pcross.priceCrossAgo != null, `a fresh price cross over a falling 200-day reads as an early uptrend (${JSON.stringify({ d: pcross.dir, p: pcross.priceCrossAgo })})`);
  const old = priceTrend(chainOf((i) => (i < 200 ? 200 - i * 0.2 : 160 + (i - 200) * 2.2)), SPY260);
  ok(old.dir === "up" && !old.early, "a cross more than 15 sessions back is a full uptrend, not early");
  ok(priceTrend({ _bars: bdays(100).map((t) => ({ t, c: 1 })) }, SPY260) === null, "under 221 closes, no read");
}

// ---- Raises ----
const EVENTS = [
  { ticker: "MEGA", kind: "equity", kindLabel: "Equity offering", headline: "Made-up proposed share sale", publishedAt: "2026-11-10T13:00:00Z", headlineAmount: 25e9 },
  { ticker: "MEGA", kind: "equity", kindLabel: "Equity offering", headline: "Made-up upsized share sale prices", publishedAt: "2026-11-11T14:00:00Z", headlineAmount: 30e9 },
  { ticker: "MEGA", kind: "debt", kindLabel: "Debt / notes", headline: "Made-up notes", publishedAt: "2026-10-01T13:00:00Z", headlineAmount: 1e9 },
  { ticker: "MEGA", kind: "buyback", kindLabel: "Buyback", headline: "Too old", publishedAt: "2026-07-01T13:00:00Z", headlineAmount: 50e9 },
  { ticker: "OTHER", kind: "debt", headline: "x", publishedAt: "2026-11-20T00:00:00Z" },
];
{
  const r = raisesFor(EVENTS, "MEGA", NOW);
  const eq = r.find((e) => e.kind === "equity");
  ok(r.length === 2 && r.every((e) => e.ticker === "MEGA"), "90-day window, own ticker");
  ok(eq && eq.amount === 30e9 && eq.reports === 2, "one deal reported on two days counts once, at its largest size");
  // The accumulated list (ipo-credit.json, field amount) and the page's list (headlineAmount) merge.
  const merged = raiseEventsFrom({ ipoCredit: { raises: { universe: { events: [{ ticker: "MEGA", kind: "debt", publishedAt: "2026-09-15T00:00:00Z", amount: 8e9 }] } } }, capitalRaises: { events: EVENTS } });
  ok(merged.length === EVENTS.length + 1 && merged.some((e) => e.amount === 8e9) && merged.some((e) => e.amount === 30e9), "both raise lists merge with one amount field");
}

// ---- Who is raising, market-wide ----
{
  const ev = [];
  const at = (d) => new Date(NOW - d * 86400000).toISOString();
  for (let i = 0; i < 8; i++) ev.push({ ticker: i < 2 ? "AAA" : `N${i}`, kind: i % 2 ? "debt" : "equity", publishedAt: at(10 + i * 9), amount: (i + 1) * 1e9 });
  for (let i = 0; i < 3; i++) ev.push({ ticker: `P${i}`, kind: "debt", publishedAt: at(100 + i * 20), amount: 1e9 });
  ev.push({ ticker: "Z", kind: "buyback", publishedAt: at(5), amount: 9e9 });
  const sec = { quarters: [{ key: "2025Q3", b4: 100, b5: 300 }, { key: "2026Q3", b4: 150, b5: 450 }, { key: "2026Q4", b4: 10, b5: 20 }] };
  const rt = raisingTrend({ events: ev, ipoCredit: { raises: { sec } }, aiCapex: AI, spreads: { dir: "widening" }, nowMs: NOW });
  ok(rt.dir === "rising" && rt.now.count === 8 && rt.before.count === 3, `raises in the last 90 days against the 90 before, buybacks apart (${rt.now.count} / ${rt.before.count})`);
  ok(rt.tilt.worse === 5 && rt.tilt.lifted === 0, "more raising into widening spreads tilts the credit odds");
  ok(rt.hyperscalerDebt.join() === "AAA" && /borrowed/.test(rt.read), "the hyperscalers' own debt sales are named");
  ok(rt.sec && rt.sec.quarter === "2026Q3" && rt.sec.chgPct === 50, "424B counts: the last complete quarter against a year earlier");
  ok(rt.top[0].ticker === "N7", "biggest raisers by disclosed size");
  ok(raisingTrend({ events: [], nowMs: NOW }).dir === "unknown", "no events and no SEC counts reads unknown");
}

// ---- Stock items, pricing and orientation ----
const P0 = valuationPayload();
const MEGA = P0.rows.MEGA;
const MARKET = { capex: CX, flows: FLOWS };
{
  const row = JSON.parse(JSON.stringify(MEGA));
  const mcap = row.facts.marketCap;
  const items = stockTrendItems({ row, data: chainOf((i) => 100 + i * 0.5), market: MARKET, role: "supplier", raises: raisesFor(EVENTS, "MEGA", NOW), sector: "Information Technology", spyCloses: SPY260 });
  const by = Object.fromEntries(items.map((i) => [i.key, i]));
  ok(by.capex && by.capex.moves.g1 > 0 && by.capex.moves.epsGrowth > 0, "a supplier gets more growth from rising capex");
  const share = 30e9 / mcap * 100;
  ok(by.raises && Math.abs(by.raises.moves.epsShock + share * TREND_RULES.raises.equityNet) < 0.02 && by.raises.moves.erp === TREND_RULES.raises.equityErp && !by.raises.moves.creditSpread, `a sized share sale dilutes by its share of market value net of the cash raised (${share.toFixed(2)}% x ${TREND_RULES.raises.equityNet}); a small note sale moves nothing`);
  ok(by.raises.noReverse && /never turned into the opposite/.test(by.raises.read), "raises continue or stop, never reverse");
  ok(by.flows && by.flows.moves.erp < 0 && by.price && by.price.moves.erp < 0, "money into the sector and an uptrend lower the risk premium");
  ok(Math.abs(by.flows.moves.erp + by.price.moves.erp) <= TREND_RULES.momentumCap + 0.011, `sector strength and the price trend together stay within ${TREND_RULES.momentumCap} points (${by.flows.moves.erp} + ${by.price.moves.erp})`);
  ok(/\$[0-9.]+ against a 50-day average of \$/.test(by.price.read), "the price line says dollars and averages");
  const pr = priceTrendItems(row, items, L);
  ok(pr.items.every((it) => it.effectPct == null || Number.isFinite(it.effectPct)), "each item has its own value effect");
  ok(pr.applies && Math.sign(pr.effectPct) === pr.orient && pr.odds && pr.odds.worse + pr.odds.lifted <= 95, `the factor is oriented by the total effect (${pr.effectPct}%)`);
  ok(Object.keys(pr.moves).length >= 3 && /keep going for a year/.test(pr.note), "total moves and a note");
  ok(!/\b(g1|erp|epsShock|epsGrowth)\b/.test(pr.note) && /stall: no change/.test(pr.note) && /set by rule, not measured/.test(pr.note), "the note names inputs in words, names the stall state and says the odds are a rule");
  ok(pr.reverseMoves && pr.reverseMoves.epsShock == null && pr.moves.epsShock != null, "turning back leaves the raises out");
  ok(pr.keepGoingPct === Math.max(pr.odds.worse, pr.odds.lifted) || pr.keepGoingPct === (pr.orient > 0 ? pr.odds.lifted : pr.odds.worse), "keep-going odds are the helpful side's when the trends help");
  // A spender: rising capex costs margin, so the trend hurts.
  const sp = JSON.parse(JSON.stringify(MEGA));
  const spItems = stockTrendItems({ row: sp, market: { capex: CX }, role: "spender" });
  ok(spItems[0].moves.marginDrift === TREND_RULES.capex.role.spender.marginDrift + TREND_RULES.capex.spenderRaised, "a spender that raised guidance loses more margin");
  const spr = priceTrendItems(sp, spItems, L);
  ok(spr.applies && spr.orient === -1 && spr.odds.worse > spr.odds.lifted, "a headwind puts the higher odds on 'against it'");
  // Analysts already raising: half the capex move.
  const caught = JSON.parse(JSON.stringify(MEGA)); caught.context = { ...(caught.context || {}), revision30: 5 };
  const ci = stockTrendItems({ row: caught, market: { capex: CX }, role: "supplier" });
  ok(Math.abs(ci[0].moves.g1 - TREND_RULES.capex.role.supplier.g1 / 2) < 1e-9 && /half the move/.test(ci[0].read), "analysts catching up halves the capex move");
  // No role, no sector, no data: nothing to price.
  const none = priceTrendItems(JSON.parse(JSON.stringify(MEGA)), [], L);
  ok(!none.applies && /No trend/.test(none.note), "no items, factor does not apply");
  // A user of the capacity: context only.
  const us = stockTrendItems({ row: MEGA, market: { capex: CX }, role: "user" });
  ok(us[0].dir === "context" && !Object.keys(us[0].moves).length, "a user of the capacity is context");
}

// ---- The umbrella: seventh factor and odds tilts ----
const CTX = { pricedPts: 0.8, cpi: 3.0, hyOas: 3.2, hyOasChg5d: 0.05, recessionOdds: 20 };
// Used by valuation-umbrella-browser.mjs for the page card.
export function trendsPayload() { return build({ trends: true }); }
function build({ trends }) {
  const p = valuationPayload();
  let market = null;
  if (trends) {
    market = {
      rates: { dir: "up", early: false, read: "Rates are rising: made-up.", tilt: { worse: 8, lifted: -5 } },
      spreads: { dir: "widening", early: false, read: "Credit spreads are widening: made-up.", tilt: { worse: 8, lifted: -4 } },
      issuance: { dir: "steady", read: "Bond sales are steady: made-up.", tilt: { worse: 0, lifted: 0 } },
      capex: CX, flows: FLOWS,
    };
    attachTrends(p, L, { market, chains: { SPY: { _bars: SPY260 }, MEGA: chainOf((i) => 100 + i * 0.5) }, roles: { MEGA: "supplier" }, raiseEvents: EVENTS, sectorOf: (s) => (s === "MEGA" ? "Information Technology" : null), nowMs: NOW });
  }
  attachUmbrella(p, L, { chains: {}, ctx: market ? { ...CTX, trends: market } : CTX, creditBySym: {}, nowMs: NOW });
  return p;
}
{
  const off = build({ trends: false }), on = build({ trends: true });
  const r0 = off.rows.MEGA, r1 = on.rows.MEGA;
  ok(r0.umbrella.exposure.trends.applies === false && /off/.test(r0.umbrella.exposure.trends.note), "switch off: the seventh factor does not apply");
  ok(r1.umbrella.exposure.trends.applies === true && r1.umbrella.odds.trends, "switch on: the seventh factor applies with odds");
  ok(r1.umbrella.odds.rates.worse === r0.umbrella.odds.rates.worse + 8 && r1.umbrella.odds.rates.lifted === r0.umbrella.odds.rates.lifted - 5, "the rate trend tilts the rates odds");
  ok(r1.umbrella.odds.financing.worse > r0.umbrella.odds.financing.worse, "widening spreads raise the financing worse odds");
  ok(r1.umbrella.why.rates.some((w) => /^Trend: Rates are rising/.test(w)) && r1.umbrella.why.financing.some((w) => /^Trend: Credit spreads/.test(w)), "the trend reads are in the evidence");
  ok(r1.umbrella.why.trends.length >= 3, "the trends factor lists each item");
  const e0 = U.evaluate(r0, L.defaults(r0).inputs), e1 = U.evaluate(r1, L.defaults(r1).inputs);
  ok(e0.factors.length === 7 && e0.combos === e1.combos / 3, `the trends factor triples the combinations only when it applies (${e0.combos} / ${e1.combos})`);
  ok(Math.abs(e0.clean - e1.clean) < 0.011, "the clean value is the same either way");
  const T = e1.factors.find((f) => f.key === "trends");
  ok(T.applies && T.states.length === 3 && T.states.some((s) => s.label === "Trends go its way"), "three states with their labels");
  const up = r1.trends.orient > 0;
  ok(up ? T.states.find((s) => s.id === "lifted").value > T.states.find((s) => s.id === "worse").value : true, "going its way is worth more than going against it");
  // A trend that goes its way in full is the moves; against it is half reversed.
  const d = L.normalize(L.defaults(r1).inputs);
  const lift = U.deltas(r1, d, "trends", "lifted", r1.umbrella.exposure.trends), worse = U.deltas(r1, d, "trends", "worse", r1.umbrella.exposure.trends);
  const k0 = Object.keys(r1.trends.moves)[0];
  ok(up ? lift.add[k0] === r1.trends.moves[k0] && Math.abs(worse.add[k0] + 0.5 * r1.trends.moves[k0]) < 1e-9 : true, "full moves one way, half reversed the other");
  // The bridge still adds up with seven factors.
  const sum = e1.bridge.reduce((s, b) => s + (b.delta || 0), 0);
  ok(Math.abs(e1.clean + sum - e1.today) < 0.05, "the bridge from clean to ours adds up");
  ok(e1.bridge.some((b) => b.key === "trends"), "trends has a step in the bridge");
  // The lifted case keeps trends at "stall", like demand.
  const liftedNoTrend = U.evaluate(r1, L.defaults(r1).inputs, { trends: { worse: 0, lifted: 0 } });
  ok(Math.abs(liftedNoTrend.lifted - e1.lifted) < 0.011, "the lifted case does not depend on the trends odds");
  // Old file without trends at all: same as off.
  const r2 = JSON.parse(JSON.stringify(r0)); delete r2.trends;
  const ex2 = umbrellaExposure({ row: r2, ctx: CTX });
  ok(ex2.exposure.trends.applies === false, "a row with no trend read does not count the factor");
  ok(on.trends && on.trends.capex && on.trends.flows && on.trends.priced >= 1 && /Display only/.test(on.trends.note), "file-level market read");
}

// ---- MCP ----
{
  const { valuationTools } = await import("../lib/mcp/valuation-tools.mjs");
  const payloadOf = { current: null };
  const tool = valuationTools({
    fail: (code, msg) => { throw new Error(`${code}: ${msg}`); },
    envelope: (_ctx, body) => body,
    readKey: async () => ({ payload: payloadOf.current }),
    normSymbol: (s) => String(s || "").toUpperCase(),
  })[0];
  ok(tool.inputSchema.properties.umbrella_odds.properties.trends, "value_stock takes trends odds");
  const payload = build({ trends: true });
  payloadOf.current = payload;
  const out = await tool.run({ principal: { owner: true }, now: () => NOW }, { symbol: "MEGA" });
  const t = out.results.trends;
  ok(t && t.market.capex.dir === "up" && t.stock.priced && t.stock.items.length >= 3 && t.stock.items.every((i) => typeof i.reading === "string"), "MCP returns the market and stock trends");
  ok(out.results.umbrella.factors.length === 7 && out.results.umbrella.factors.find((f) => f.key === "trends").counted, "MCP umbrella has the trends factor");
  const forced = await tool.run({ principal: { owner: true }, now: () => NOW }, { symbol: "MEGA", umbrella_odds: { trends: { worse: 0, lifted: 0 } } });
  ok(Math.abs(forced.results.umbrella.mingstreet_value - out.results.umbrella.mingstreet_value) > 0.001, "trends odds change the Mingstreet value");
}

// ---- Switch, settings, page, build ----
{
  ok(valuationTrendsEnabled({}) && !valuationTrendsEnabled({ VALUATION_TRENDS: "0" }) && valuationTrendsEnabled({ VALUATION_TRENDS: "1" }), "VALUATION_TRENDS=0 turns it off");
  const st = OWNER_SETTINGS.find((s) => s.key === "VALUATION_TRENDS");
  ok(st && st.default === true && st.scope === "build" && /Changes no pick/.test(st.help), "Owner Settings switch");
  const { renderValuationLabJs } = await import("./render/valuation-lab-client.mjs");
  const js = renderValuationLabJs();
  ok(/function vlTrendsHtml/.test(js) && /vlTrendsHtml\(row\) \+ vuHtml/.test(js), "the page draws the trends card before the umbrella");
  const build = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
  ok(/valuationTrendsEnabled\(\)/.test(build) && /attachTrends\(lab, valuationLabFactory\(\)/.test(build) && /if \(trendsMarket\) ctx\.trends = trendsMarket;/.test(build), "the bake reads the trends before the umbrella and hands them to its context");
  ok(build.indexOf("attachTrends(lab,") < build.indexOf("attachUmbrella(lab,"), "trends are attached before the umbrella");
  // market reads end to end from synthetic inputs
  const m = marketTrends({ fred: (id) => (id === "DGS10" ? series(130, () => 4.2) : id === "BAMLH0A0HYM2" ? series(700, () => 3) : []), aiCapex: AI, wideState: WIDE, spyCloses: SPY, nowMs: NOW });
  ok(m.rates.dir === "flat" && m.spreads.dir === "flat" && m.issuance.dir === "unknown" && m.capex.dir === "up" && m.flows.rows.length === 3, "marketTrends joins the five reads");
}

console.log(`valuation-trends smoke: ${checks} checks passed`);
