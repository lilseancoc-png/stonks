// Valuation trends (2026-12-01, Owner-only, display only): the trends in
// money and prices, read early and priced into the Valuation lab's
// Mingstreet value.
//
// The lab values a stock on the analysts' path with today's rates, and the
// umbrella (lib/valuation-umbrella.mjs) sets odds on six worries from levels
// (the 2-year over fed funds today, the junk spread today, CPI today). Neither
// asks which way things are moving. This module does, from data the bake
// already has, and feeds the answer to the umbrella two ways:
//
// 1. Market trends tilt the odds of two umbrella factors:
//    rates      the 10-year and 2-year yields over 20 and 60 sessions and the
//               2-year over fed funds (FRED, the shared cache): a rising trend
//               raises the odds of "higher for longer"; a fresh turn counts
//               half.
//    spreads    the junk and investment-grade spreads over 20 and 60 sessions
//               and where they sit in their own three years (FRED): widening
//               raises the odds of "credit tightens"; widening from a low
//               base is flagged early.
//    issuance   US corporate bond sales over the last three months against
//               the same months a year earlier (SIFMA, ipo-credit.json): heavy
//               junk and convertible supply while spreads widen adds to
//               "credit tightens"; supply met by tightening spreads helps.
//    The company's own bond spread is the credit thread's (row.bond); this
//    module reads only the market-wide trend.
//
// 2. Stock trends make a seventh umbrella factor, "Trends in money and
//    prices", whose input moves are what a year more of each trend would do:
//    capex      the hyperscalers' capital spending (ai-capex.json: the
//               run-rate against the last full year, the year-on-year change,
//               guidance raised or cut) for the stock's Booms & busts role:
//               suppliers and power get more growth, debt-funded builders more
//               growth and a wider borrowing spread, the spenders lower
//               margins as the build is depreciated. Halved when the analysts
//               are already raising estimates.
//    raises     the company's own money raising in the last 90 days
//               (capital-raises.json): stock and convertible sales repeated
//               dilute earnings per share; large debt sales widen the
//               borrowing spread; sized buybacks add back half (the rest is
//               usually in the estimates).
//    flows      where money is going by sector: the stock's sector fund
//               against SPY over one and three months (the wide tier's stored
//               closes): money flowing in lowers the risk premium a little,
//               flowing out raises it; a fresh turn counts less.
//    price      the stock's own trend: price against its 50- and 200-day
//               averages, the 200-day's slope and its three months against
//               SPY: an uptrend lowers the risk premium a little, a downtrend
//               raises it; a fresh cross counts half. This is a momentum
//               premium, labeled as such, not cash flow.
//    The factor's states: "Trends go its way", "Trends stall" (no change) and
//    "Trends go against it". For a stock the trends help, going its way is
//    the moves in full and going against it is half the moves reversed; for
//    a stock they hurt, the other way round. The odds come from each trend's
//    stated persistence, weighted by how much it moves the value.
//
// Every rule and size is written below and was set before looking at any
// stock's result. No AI, no fetch. Changes no pick, grade, gate or engine.
// Kill switch VALUATION_TRENDS=0 (Owner Settings → Research): the factor
// does not apply and the rate and credit odds are untilted, so the umbrella
// is exactly as before.

import { closesOf } from "./price-explain.mjs";
import { SECTOR_FUNDS } from "./wide-tier.mjs";

export const VALUATION_TRENDS_VERSION = 1;

export function valuationTrendsEnabled(env = process.env) {
  return String(env?.VALUATION_TRENDS ?? "").trim() !== "0";
}

const fnum = (x) => (typeof x === "number" && Number.isFinite(x) ? x : null);
const clampN = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const r1 = (x) => (fnum(x) != null ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fnum(x) != null ? Math.round(x * 100) / 100 : null);
const DAY = 86400000;
const sgn = (x) => (x > 0 ? "+" : x < 0 ? "-" : "");
const pts = (x, d = 2) => `${sgn(x)}${Math.abs(x).toFixed(d)}`;
const pctS = (x) => `${sgn(x)}${Math.abs(x).toFixed(1)}%`;
const usdB = (x) => (Math.abs(x) >= 1e9 ? `$${(x / 1e9).toFixed(1)}B` : `$${Math.round(x / 1e6)}M`);

// ---- Rules (sizes fixed before any result was looked at) -------------------
export const TREND_RULES = Object.freeze({
  rates: { trendPts: 0.25, twoYPts: 0.30, turnPts: 0.15, flatTurnPts: 0.20, gapPts: 0.25, gapRisePts: 0.15,
    tilt: { up: [8, -5], earlyUp: [4, -2], down: [-5, 8], earlyDown: [-2, 4], gapRising: [3, 0] } },
  spreads: { wide20: 0.30, wide60: 0.50, tight: 0.25, earlyFrom: 0.15, lowPctile: 25, igConfirm: 0.10,
    tilt: { widening: [8, -4], igConfirms: [4, 0], early: [4, 0], tightening: [-3, 5] } },
  issuance: { change: 25, tilt: { supplyIntoWidening: [4, 0], metByTightening: [0, 3] } },
  // Sizes are a second year beyond the analysts' first-year path, which
  // already holds the guidance; a run-rate 15+ points under the last full
  // year's growth is "still rising but slowing" and counts half.
  capex: { up: 10, down: 0, strengthAt: 40, slowGap: 15, slowShare: 0.5,
    role: { supplier: { g1: 4, epsGrowth: 4 }, power: { g1: 3, epsGrowth: 3 }, borrower: { g1: 3, epsGrowth: 3, creditSpread: 0.15 }, spender: { marginDrift: -1 } },
    spenderRaised: -0.5, analystsCatchUp: 3, persistence: { guided: 55, plain: 45 } },
  // A share sale brings cash in, so only part of the earnings dilution is a
  // loss (the cash earns less than the business): equityNet of the share.
  // Buybacks the mirror. Raises never reverse: they continue or stop.
  raises: { days: 90, equityMinPct: 0.5, equityNet: 0.4, convertShare: 0.5, equityErp: 0.1, debtMinPct: 2, debtSpread: 0.15, buybackMinPct: 0.5, buybackNet: 0.4, persistence: 50, dedupeDays: 14, amountTol: 0.1 },
  // Market-wide raising (ipo-credit.json): tracked names' raises over the
  // last 90 days against the 90 before, and SEC 424B prospectus counts.
  raising: { days: 90, change: 25, minEvents: 4, tilt: { rising: [3, 0], risingIntoWidening: [2, 0] } },
  // Sector relative strength and the stock's own trend both move only the
  // risk premium (momentum, not cash flow), together at most 0.15 points.
  flows: { rel3m: 3, early1m: 3, erp: 0.1, earlyErp: 0.05, fullAt: 8, persistence: 40, earlyPersistence: 35 },
  price: { rel3m: 0, erp: 0.1, earlyErp: 0.05, crossDays: 15, priceCrossDays: 10, persistence: 45, earlyPersistence: 35 },
  momentumCap: 0.15,
  // Financing odds: the trend tilts together at most +10 / +8, and the
  // larger of the umbrella's own 5-day spread rule and the trend counts.
  finTrendCap: [10, 8],
  odds: { reverse: 15, earlyReverse: 25, minContinue: 25, maxContinue: 65, minEffectPct: 0.5 },
});

// ---- Series helpers ---------------------------------------------------------

// FRED rows ({ date, value }) as a clean sorted series.
export function cleanSeries(rows) {
  const m = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = String(r?.date ?? r?.t ?? "").slice(0, 10), v = Number(r?.value ?? r?.v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(t) && Number.isFinite(v)) m.set(t, v);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([t, v]) => ({ t, v }));
}

// The change over the last n observations: { now, then, chg, from, to }.
export function changeOver(series, n) {
  if (!Array.isArray(series) || series.length < n + 1) return null;
  const a = series[series.length - 1 - n], b = series[series.length - 1];
  return { now: b.v, then: a.v, chg: b.v - a.v, from: a.t, to: b.t };
}

// Where the last value sits in the series (0-100, midrank).
export function pctileOf(series) {
  if (!Array.isArray(series) || series.length < 60) return null;
  const x = series[series.length - 1].v;
  let below = 0, eq = 0;
  for (const p of series) { if (p.v < x) below++; else if (p.v === x) eq++; }
  return r1(((below + eq / 2) / series.length) * 100);
}

// A series is stale when its last point is more than `days` old.
const staleSeries = (s, nowMs, days) => !s.length || nowMs - Date.parse(`${s[s.length - 1].t}T00:00:00Z`) > days * DAY;

// ---- Market trends ----------------------------------------------------------

export function ratesTrend({ dgs10 = [], dgs2 = [], dff = [], nowMs = Date.now() } = {}) {
  const R = TREND_RULES.rates;
  const t10 = cleanSeries(dgs10), t2 = cleanSeries(dgs2), ff = cleanSeries(dff);
  if (t10.length < 61 || staleSeries(t10, nowMs, 10)) return { key: "rates", label: "Rates path", dir: "unknown", read: "Not enough recent 10-year yield history in the shared FRED cache." };
  const a60 = changeOver(t10, 60), a20 = changeOver(t10, 20);
  const b60 = t2.length >= 61 ? changeOver(t2, 60) : null, b20 = t2.length >= 21 ? changeOver(t2, 20) : null;
  // The 2-year over fed funds, now and 20 sessions ago (matched by date).
  const ffAt = (t) => { let v = null; for (const p of ff) { if (p.t <= t) v = p.v; else break; } return v; };
  const gapNow = b20 && ffAt(b20.to) != null ? b20.now - ffAt(b20.to) : null;
  const gapThen = b20 && ffAt(b20.from) != null ? b20.then - ffAt(b20.from) : null;
  let dir = "flat", early = false;
  if (a60.chg >= R.trendPts || (b60 && b60.chg >= R.twoYPts)) dir = "up";
  else if (a60.chg <= -R.trendPts || (b60 && b60.chg <= -R.twoYPts)) dir = "down";
  // A fresh turn: the last 20 sessions against the 60-session direction, or
  // a clear 20-session move out of a flat 60.
  if (dir === "up" && a20.chg <= -R.turnPts) { dir = "down"; early = true; }
  else if (dir === "down" && a20.chg >= R.turnPts) { dir = "up"; early = true; }
  else if (dir === "flat" && Math.abs(a20.chg) >= R.flatTurnPts) { dir = a20.chg > 0 ? "up" : "down"; early = true; }
  // The umbrella already counts a gap at the hiking level; the rising gap
  // adds only below it, so the same evidence is not counted twice.
  const gapRising = gapNow != null && gapThen != null && gapNow - gapThen >= R.gapRisePts && gapNow < R.gapPts;
  const t = R.tilt, tilt = [0, 0];
  const add = (p) => { tilt[0] += p[0]; tilt[1] += p[1]; };
  if (dir === "up") add(early ? t.earlyUp : t.up);
  else if (dir === "down") add(early ? t.earlyDown : t.down);
  if (gapRising) add(t.gapRising);
  const parts = [`10-year ${a60.now.toFixed(2)}%, ${pts(a60.chg)} points over 60 sessions and ${pts(a20.chg)} over 20`];
  if (b60) parts.push(`2-year ${b60.now.toFixed(2)}%, ${pts(b60.chg)} over 60`);
  if (gapNow != null) parts.push(`2-year ${gapNow >= 0 ? "over" : "under"} fed funds by ${Math.abs(gapNow).toFixed(2)} points${gapThen != null ? ` (${gapThen >= 0 ? "+" : "-"}${Math.abs(gapThen).toFixed(2)} 20 sessions ago)` : ""}`);
  const head = dir === "up" ? (early ? "Rates have turned up (early)" : "Rates are rising") : dir === "down" ? (early ? "Rates have turned down (early)" : "Rates are falling") : "Rates are flat";
  const hiking = gapNow != null && gapNow >= R.gapPts;
  return {
    key: "rates", label: "Rates path", dir, early, hiking, gapRising,
    tenY: { now: r2(a60.now), chg20: r2(a20.chg), chg60: r2(a60.chg) },
    twoY: b60 ? { now: r2(b60.now), chg20: b20 ? r2(b20.chg) : null, chg60: r2(b60.chg) } : null,
    gap: gapNow != null ? { now: r2(gapNow), then: r2(gapThen) } : null,
    asOf: a60.to, source: "FRED DGS10, DGS2, DFF",
    tilt: { worse: tilt[0], lifted: tilt[1] },
    read: `${head}: ${parts.join("; ")}.${hiking ? " Markets price hikes over the next year." : ""}`,
  };
}

export function spreadsTrend({ hy = [], ig = [], nowMs = Date.now() } = {}) {
  const S = TREND_RULES.spreads;
  const h = cleanSeries(hy), g = cleanSeries(ig);
  if (h.length < 61 || staleSeries(h, nowMs, 10)) return { key: "spreads", label: "Credit spreads", dir: "unknown", read: "Not enough recent junk-bond spread history in the shared FRED cache." };
  const h20 = changeOver(h, 20), h60 = changeOver(h, 60), g20 = g.length >= 21 ? changeOver(g, 20) : null;
  const pctile = pctileOf(h);
  let dir = "flat", early = false;
  if (h20.chg >= S.wide20 || h60.chg >= S.wide60) dir = "widening";
  else if (h20.chg <= -S.tight && h60.chg <= -S.tight) dir = "tightening";
  else if (h20.chg >= S.earlyFrom && pctile != null && pctile <= S.lowPctile) { dir = "widening"; early = true; }
  const igConfirms = dir === "widening" && g20 && g20.chg >= S.igConfirm;
  const t = S.tilt, tilt = [0, 0];
  const add = (p) => { tilt[0] += p[0]; tilt[1] += p[1]; };
  if (dir === "widening") { add(early ? t.early : t.widening); if (igConfirms) add(t.igConfirms); }
  else if (dir === "tightening") add(t.tightening);
  const head = dir === "widening" ? (early ? "Spreads have started to widen from a low base (early)" : "Credit spreads are widening") : dir === "tightening" ? "Credit spreads are tightening" : "Credit spreads are steady";
  return {
    key: "spreads", label: "Credit spreads", dir, early, igConfirms: !!igConfirms,
    hy: { now: r2(h20.now), chg20: r2(h20.chg), chg60: r2(h60.chg), pctile3y: pctile },
    ig: g20 ? { now: r2(g20.now), chg20: r2(g20.chg) } : null,
    asOf: h20.to, source: "FRED BAMLH0A0HYM2, BAMLC0A0CM (ICE BofA)",
    tilt: { worse: tilt[0], lifted: tilt[1] },
    read: `${head}: junk ${h20.now.toFixed(2)}% (${pts(h20.chg)} over 20 sessions, ${pts(h60.chg)} over 60${pctile != null ? `, ${Math.round(pctile)}th percentile of its last three years` : ""})${g20 ? `; investment grade ${g20.now.toFixed(2)}% (${pts(g20.chg)} over 20)` : ""}.`,
  };
}

// SIFMA monthly sales ({ m, ig, hy, cv } in $B). Needs the same three months
// a year earlier; the latest month can be partial, so it is left out unless
// the next month has started.
export function issuanceTrend({ ipoCredit = null, spreads = null, nowMs = Date.now() } = {}) {
  const I = TREND_RULES.issuance;
  const months = (ipoCredit?.raises?.bonds?.months || []).filter((x) => /^\d{4}-\d{2}$/.test(String(x?.m)));
  const curMonth = new Date(nowMs).toISOString().slice(0, 7);
  const done = months.filter((x) => x.m < curMonth).sort((a, b) => (a.m < b.m ? -1 : 1));
  if (done.length < 3) return { key: "issuance", label: "Bond sales", dir: "unknown", read: "Not enough months of bond sales from SIFMA." };
  const last3 = done.slice(-3);
  const yearBack = (m) => `${Number(m.slice(0, 4)) - 1}${m.slice(4)}`;
  const byM = new Map(done.map((x) => [x.m, x]));
  const okRow = (x) => x && ["ig", "hy", "cv"].every((k) => fnum(Number(x[k])) != null && x[k] !== null);
  // A month with a missing value on either side is left out of both sides
  // (a blank read as zero once looked like a 20% drop).
  const pairs = last3.map((x) => [x, byM.get(yearBack(x.m))]).filter(([a, b]) => okRow(a) && okRow(b));
  const prior = pairs.length === 3 ? pairs.map((p) => p[1]) : [];
  const sum = (xs, k) => xs.reduce((s, x) => s + (Number(x?.[k]) || 0), 0);
  const tot = (xs) => sum(xs, "ig") + sum(xs, "hy") + sum(xs, "cv");
  const now = { total: tot(last3), hy: sum(last3, "hy"), cv: sum(last3, "cv"), ig: sum(last3, "ig") };
  if (prior.length < 3) return { key: "issuance", label: "Bond sales", dir: "unknown", months: last3.map((x) => x.m), now: { total: r1(now.total) }, read: `Bond sales ${usdB(now.total * 1e9)} over ${last3[0].m} to ${last3[2].m}; no three complete year-earlier months to compare yet.` };
  const was = { total: tot(prior), hy: sum(prior, "hy"), cv: sum(prior, "cv") };
  const ch = (a, b) => (b > 0 ? (a / b - 1) * 100 : null);
  const chTotal = ch(now.total, was.total), chRisky = ch(now.hy + now.cv, was.hy + was.cv);
  const dir = chRisky != null && chRisky >= I.change ? "rising" : chRisky != null && chRisky <= -I.change ? "falling" : "steady";
  const tilt = [0, 0];
  if (dir === "rising" && spreads?.dir === "widening") { tilt[0] += I.tilt.supplyIntoWidening[0]; }
  if (dir === "rising" && spreads?.dir === "tightening") { tilt[1] += I.tilt.metByTightening[1]; }
  const head = dir === "rising" ? "Junk and convertible bond sales are rising" : dir === "falling" ? "Junk and convertible bond sales are falling" : "Bond sales are steady";
  return {
    key: "issuance", label: "Bond sales", dir, months: last3.map((x) => x.m),
    now: { total: r1(now.total), ig: r1(now.ig), hy: r1(now.hy), cv: r1(now.cv) }, yearAgo: { total: r1(was.total), hy: r1(was.hy), cv: r1(was.cv) },
    chgPct: { total: r1(chTotal), risky: r1(chRisky) },
    source: "SIFMA US corporate bond statistics", asOf: last3[2].m,
    tilt: { worse: tilt[0], lifted: tilt[1] },
    read: `${head}: ${usdB(now.total * 1e9)} of US corporate bonds over ${last3[0].m} to ${last3[2].m}, ${chTotal != null ? pctS(chTotal) : "n/a"} on a year earlier; junk plus convertibles ${usdB((now.hy + now.cv) * 1e9)}, ${chRisky != null ? pctS(chRisky) : "n/a"}.${tilt[0] ? " Heavy risky supply while spreads widen." : tilt[1] ? " Supply is being met with tighter spreads." : ""}`,
  };
}

// Hyperscaler capital spending (ai-capex.json totals).
export function capexTrend({ aiCapex = null, rates = null } = {}) {
  const C = TREND_RULES.capex;
  const t = aiCapex?.totals;
  const runRate = fnum(t?.runRateVsFyPct), yoy = fnum(t?.yoyPct);
  if (runRate == null && yoy == null) return { key: "capex", label: "Hyperscaler capex", dir: "unknown", read: "No AI CapEx totals on file." };
  const guides = t?.guidance?.companies || [];
  const word = (g) => { const s = String(g?.change || g?.callChange || "").toLowerCase(); return s.startsWith("raised") ? "raised" : s.startsWith("lowered") ? "lowered" : s ? "kept" : null; };
  const raised = guides.filter((g) => word(g) === "raised").map((g) => g.ticker);
  const lowered = guides.filter((g) => word(g) === "lowered").map((g) => g.ticker);
  const lead = runRate != null ? runRate : yoy;
  let dir = "flat";
  if (lead >= C.up + 5 || (lead >= C.up && raised.length >= lowered.length)) dir = "up";
  else if (lead <= C.down || (lowered.length > raised.length && lead < C.up)) dir = "down";
  // Read the slowdown, not only the level: still rising but at a slower pace
  // than the last full year counts half.
  let slowing = dir === "up" && runRate != null && yoy != null && yoy - runRate >= C.slowGap;
  // The forward read (ai-capex.json totals.outlook): the numbers above are
  // trailing. When outside forecasts were cut, projects slipped or the
  // suppliers' shares fell well behind SPY lately, the trend steps down one
  // level: speeding up counts as slowing (half), slowing counts as holding
  // pace (no second-year move). It never turns the trend down by itself.
  const ol = t?.outlook && typeof t.outlook === "object" ? t.outlook : null;
  const doubt = !!ol?.doubt && dir === "up";
  let steppedDown = null;
  if (doubt) {
    if (slowing) { dir = "flat"; slowing = false; steppedDown = "flat"; }
    else { slowing = true; steppedDown = "slowing"; }
  }
  const strength = dir === "flat" ? 0 : clampN(Math.abs(lead) / C.strengthAt, 0.25, 1) * (dir === "down" ? -1 : 1) * (slowing ? C.slowShare : 1);
  const intensity = fnum(t?.revenue?.capexToRevenueTtmPct), intensityPrior = fnum(t?.revenue?.capexToRevenueFyPriorPct);
  const parts = [];
  if (runRate != null) parts.push(`the last 12 months' spending runs ${Math.abs(runRate).toFixed(1)}% ${runRate >= 0 ? "above" : "below"} the last full year`);
  if (yoy != null) parts.push(`the last full year was ${Math.abs(yoy).toFixed(1)}% ${yoy >= 0 ? "above" : "below"} the year before`);
  if (t?.guidance?.period) parts.push(`${t.guidance.period} guidance: ${raised.length} raised${raised.length ? ` (${raised.join(", ")})` : ""}, ${lowered.length} cut${lowered.length ? ` (${lowered.join(", ")})` : ""}, ${Math.max(0, guides.length - raised.length - lowered.length)} kept`);
  if (intensity != null) parts.push(`capex is ${intensity.toFixed(0)}% of their revenue${intensityPrior != null ? ` (${intensityPrior.toFixed(0)}% in the full year before last)` : ""}`);
  const despite = dir === "up" && rates && rates.dir === "up";
  const head = steppedDown === "flat" ? "Counted as holding pace: the spending numbers still grow, more slowly than last year, and the forward signs below raise doubt"
    : steppedDown === "slowing" ? "Counted at half strength: the spending numbers still speed up, but the forward signs below raise doubt"
    : dir === "up" ? (slowing ? "The buildout is still growing, but more slowly than last year (counted at half strength)" : "The buildout is still speeding up") : dir === "down" ? "The buildout is shrinking" : "The buildout is holding pace";
  const forward = ol && ol.read ? ` Forward: ${String(ol.read).replace(/\.$/, "")}.` : "";
  return {
    key: "capex", label: "Hyperscaler capex", dir, slowing, strength: r2(strength), guided: guides.length >= 3,
    runRatePct: r1(runRate), yoyPct: r1(yoy), raised, lowered, intensityPct: r1(intensity), intensityPriorPct: r1(intensityPrior),
    period: t?.guidance?.period || null, asOf: t?.guidance?.latestAsOf || (t?.ttmAsOfRange || [])[1] || null, source: "SEC filings and earnings-call guidance (AI CapEx page)",
    forward: ol ? { year: ol.year ?? null, doubt: !!ol.doubt, why: Array.isArray(ol.why) ? ol.why.slice(0, 4) : [], steppedDown, tapeRelPct: ol.supplierTape?.medianRelPct ?? null, outsideCuts: ol.outside?.cuts ?? null, outsideDelays: ol.outside?.delays ?? null } : null,
    read: `${head}: ${parts.join("; ")}.${despite ? " Spending keeps climbing while rates rise, so for now the build is not slowing for rates." : ""}${forward}`,
  };
}

// Sector funds against SPY over one and three months, on the same dates.
export function sectorFlows({ wideState = null, spyCloses = [] } = {}) {
  const F = TREND_RULES.flows;
  const spy = new Map((spyCloses || []).map((r) => [r.t, r.c]));
  const bars = wideState?.bars;
  if (!bars?.dates || !spy.size) return { key: "flows", rows: [], read: "No stored sector fund closes yet." };
  const rows = [];
  for (const [fund, sector] of SECTOR_FUNDS) {
    const c = bars.c?.[fund];
    if (!c) continue;
    const pts2 = [];
    for (let i = 0; i < bars.dates.length; i++) { const t = bars.dates[i]; if (c[i] != null && spy.has(t)) pts2.push({ t, f: c[i], s: spy.get(t) }); }
    if (pts2.length < 64) continue;
    const last = pts2[pts2.length - 1];
    const rel = (n) => { const a = pts2[pts2.length - 1 - n]; return ((last.f / a.f) / (last.s / a.s) - 1) * 100; };
    const rel1m = rel(21), rel3m = rel(63);
    let dir = "flat", early = false;
    if (rel3m >= F.rel3m && rel1m >= 0) dir = "in";
    else if (rel3m <= -F.rel3m && rel1m <= 0) dir = "out";
    else if (rel1m >= F.early1m && rel3m <= 0) { dir = "in"; early = true; }
    else if (rel1m <= -F.early1m && rel3m >= 0) { dir = "out"; early = true; }
    rows.push({ fund, sector, rel1m: r1(rel1m), rel3m: r1(rel3m), dir, early, asOf: last.t });
  }
  rows.sort((a, b) => b.rel3m - a.rel3m);
  const ins = rows.filter((r) => r.dir === "in"), outs = rows.filter((r) => r.dir === "out");
  const name = (r) => `${r.sector} (${r.fund} ${r.early ? `${pctS(r.rel1m)} vs SPY over the last month, a fresh turn after ${pctS(r.rel3m)} over 3 months` : `${pctS(r.rel3m)} vs SPY over 3 months`})`;
  return {
    key: "flows", label: "Where money is going (sector relative strength)", rows, asOf: rows[0]?.asOf || null, source: "Sector SPDR funds vs SPY (wide tier closes)",
    read: rows.length ? `Sector funds beating SPY (money moving in): ${ins.length ? ins.map(name).join(", ") : "none clearly"}. Lagging SPY (money moving out): ${outs.length ? outs.map(name).join(", ") : "none clearly"}. This is relative price strength, the best free read of where money is moving.` : "No sector fund has three months of stored closes yet.",
  };
}

// One list of raise events: the tracked names' accumulated list in
// ipo-credit.json (four quarters) plus the capital-raises page (about three
// weeks, with headline sizes). Amounts in dollars.
export function raiseEventsFrom({ ipoCredit = null, capitalRaises = null } = {}) {
  const out = [];
  for (const e of ipoCredit?.raises?.universe?.events || []) if (e?.ticker && e.kind && e.publishedAt) out.push({ ticker: e.ticker, kind: e.kind, kindLabel: e.kindLabel || e.kind, headline: e.headline || "", publishedAt: e.publishedAt, amount: fnum(e.amount) });
  for (const e of capitalRaises?.events || []) if (e?.ticker && e.kind && e.publishedAt) out.push({ ticker: e.ticker, kind: e.kind, kindLabel: e.kindLabel || e.kind, headline: e.headline || "", publishedAt: e.publishedAt, amount: fnum(e.headlineAmount) });
  return out;
}

// The same deal reported on several days ("proposed", then "prices"): one
// event per ticker and kind inside dedupeDays, the largest size kept.
export function dedupeRaises(events) {
  const R = TREND_RULES.raises;
  const sorted = (events || []).filter((e) => Number.isFinite(Date.parse(e?.publishedAt || ""))).slice().sort((a, b) => Date.parse(a.publishedAt) - Date.parse(b.publishedAt));
  const out = [];
  for (const e of sorted) {
    const t = Date.parse(e.publishedAt);
    const hit = out.find((o) => o.ticker === e.ticker && o.kind === e.kind && t - Date.parse(o.firstAt) <= R.dedupeDays * DAY);
    if (hit) { if (fnum(e.amount) != null && (fnum(hit.amount) == null || e.amount > hit.amount)) { hit.amount = e.amount; hit.publishedAt = e.publishedAt; hit.headline = e.headline; } hit.reports++; continue; }
    out.push({ ...e, firstAt: e.publishedAt, reports: 1 });
  }
  return out;
}

// Who is raising money across the covered names: the last 90 days against
// the 90 before (tracked names' news-flagged raises, buybacks apart), the
// biggest raisers, the hyperscalers' own debt sales, and SEC 424B prospectus
// counts for the last complete quarter against a year earlier.
export function raisingTrend({ events = [], ipoCredit = null, aiCapex = null, spreads = null, nowMs = Date.now() } = {}) {
  const G = TREND_RULES.raising;
  const all = dedupeRaises(events);
  const inWin = (e, from, to) => { const t = Date.parse(e.publishedAt); return t > nowMs - from * DAY && t <= nowMs - to * DAY; };
  const raisesOnly = all.filter((e) => e.kind !== "buyback");
  const now = raisesOnly.filter((e) => inWin(e, G.days, 0)), was = raisesOnly.filter((e) => inWin(e, 2 * G.days, G.days));
  const usd = (xs) => xs.reduce((s, e) => s + (fnum(e.amount) || 0), 0);
  const byKind = (xs) => { const o = {}; for (const e of xs) o[e.kind] = (o[e.kind] || 0) + 1; return o; };
  const hyperscalers = new Set((aiCapex?.companies || aiCapex?.rows || []).map((c) => c?.ticker || c?.symbol).filter(Boolean));
  for (const c of aiCapex?.totals?.guidance?.companies || []) if (c?.ticker) hyperscalers.add(c.ticker);
  const hsDebt = now.filter((e) => hyperscalers.has(e.ticker) && (e.kind === "debt" || e.kind === "convertible"));
  const top = Object.entries(now.reduce((m, e) => { m[e.ticker] = (m[e.ticker] || 0) + (fnum(e.amount) || 0); return m; }, {}))
    .filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ticker, v]) => ({ ticker, usd: v }));
  // SEC 424B counts: last complete quarter against the same quarter a year earlier.
  const qs = (ipoCredit?.raises?.sec?.quarters || []).filter((q) => /^\d{4}Q[1-4]$/.test(String(q?.key)) && fnum(q.b4) != null && fnum(q.b5) != null);
  const curQ = (() => { const d = new Date(nowMs); return `${d.getUTCFullYear()}Q${Math.floor(d.getUTCMonth() / 3) + 1}`; })();
  const doneQ = qs.filter((q) => q.key < curQ).sort((a, b) => (a.key < b.key ? -1 : 1));
  const lastQ = doneQ[doneQ.length - 1] || null;
  const yearQ = lastQ ? qs.find((q) => q.key === `${Number(lastQ.key.slice(0, 4)) - 1}${lastQ.key.slice(4)}`) : null;
  const secChg = lastQ && yearQ && yearQ.b4 + yearQ.b5 > 0 ? ((lastQ.b4 + lastQ.b5) / (yearQ.b4 + yearQ.b5) - 1) * 100 : null;
  let dir = "unknown";
  if (now.length + was.length >= G.minEvents && was.length) {
    const ch = (now.length / was.length - 1) * 100;
    dir = ch >= G.change ? "rising" : ch <= -G.change ? "falling" : "steady";
  } else if (secChg != null) dir = secChg >= G.change ? "rising" : secChg <= -G.change ? "falling" : "steady";
  const tilt = [0, 0];
  if (dir === "rising") { tilt[0] += G.tilt.rising[0]; if (spreads?.dir === "widening") tilt[0] += G.tilt.risingIntoWidening[0]; }
  const kindWords = (o) => Object.entries(o).map(([k, n]) => `${n} ${({ debt: "debt", convertible: "convertible", equity: "share" })[k] || k}`).join(", ") || "none";
  const parts = [`${now.length} raise${now.length === 1 ? "" : "s"} by covered companies in the last 90 days (${kindWords(byKind(now))}${usd(now) > 0 ? `; ${usdB(usd(now))} where the headline gave a size` : ""}) against ${was.length} in the 90 before`];
  if (top.length) parts.push(`biggest raisers ${top.map((x) => `${x.ticker} ${usdB(x.usd)}`).join(", ")}`);
  if (hsDebt.length) parts.push(`the hyperscalers sold debt or convertibles ${hsDebt.length} time${hsDebt.length === 1 ? "" : "s"} (${[...new Set(hsDebt.map((e) => e.ticker))].join(", ")}), so part of the build is borrowed`);
  if (secChg != null) parts.push(`SEC offering prospectuses (424B) ${lastQ.b4 + lastQ.b5} in ${lastQ.key}, ${pctS(secChg)} on a year earlier`);
  const head = dir === "rising" ? "Companies are raising more money" : dir === "falling" ? "Companies are raising less money" : dir === "steady" ? "Money raising is steady" : "Not enough raise history yet";
  return {
    key: "raising", label: "Who is raising money", dir,
    now: { count: now.length, usd: r1(usd(now) / 1e9), byKind: byKind(now) }, before: { count: was.length, usd: r1(usd(was) / 1e9) },
    top, hyperscalerDebt: [...new Set(hsDebt.map((e) => e.ticker))], sec: lastQ ? { quarter: lastQ.key, count: lastQ.b4 + lastQ.b5, yearAgo: yearQ ? yearQ.b4 + yearQ.b5 : null, chgPct: r1(secChg) } : null,
    source: "Capital raises page and tracked raise events (news headlines, SEC-enriched); SEC EDGAR 424B counts",
    tilt: { worse: tilt[0], lifted: tilt[1] },
    read: `${head}: ${parts.join("; ")}.${tilt[0] ? " More supply of new money competes for buyers, a small tilt toward tighter credit." : ""}`,
  };
}

export function marketTrends({ fred = () => [], aiCapex = null, ipoCredit = null, capitalRaises = null, wideState = null, spyCloses = [], nowMs = Date.now() } = {}) {
  const rates = ratesTrend({ dgs10: fred("DGS10"), dgs2: fred("DGS2"), dff: fred("DFF"), nowMs });
  const spreads = spreadsTrend({ hy: fred("BAMLH0A0HYM2"), ig: fred("BAMLC0A0CM"), nowMs });
  const issuance = issuanceTrend({ ipoCredit, spreads, nowMs });
  const capex = capexTrend({ aiCapex, rates });
  const flows = sectorFlows({ wideState, spyCloses });
  const raising = raisingTrend({ events: raiseEventsFrom({ ipoCredit, capitalRaises }), ipoCredit, aiCapex, spreads, nowMs });
  return { v: VALUATION_TRENDS_VERSION, rates, spreads, issuance, raising, capex, flows };
}

// ---- Stock trends -----------------------------------------------------------

function sma(closes, n, end = closes.length) {
  if (end < n) return null;
  let s = 0;
  for (let i = end - n; i < end; i++) s += closes[i].c;
  return s / n;
}

// The stock's own price trend against its 50- and 200-day averages and SPY.
export function priceTrend(data, spyCloses = [], nowMs = Date.now()) {
  const P = TREND_RULES.price;
  const cl = dropOpenBar(closesOf(data), nowMs);
  if (cl.length < 221) return null;
  const n = cl.length, c = cl[n - 1].c;
  const s50 = sma(cl, 50), s200 = sma(cl, 200), s200Then = sma(cl, 200, n - 20);
  const spy = new Map((spyCloses || []).map((r) => [r.t, r.c]));
  const relN = (k) => { const a = cl[n - 1 - k]; const sa = spy.get(a.t), sb = spy.get(cl[n - 1].t); return sa && sb ? ((c / a.c) / (sb / sa) - 1) * 100 : null; };
  const rel3m = relN(63), rel1m = relN(21);
  // Days since the 50-day last crossed the 200-day, and the price the 200-day.
  let crossAgo = null, priceCrossAgo = null;
  for (let k = 1; k <= P.crossDays && n - k - 1 >= 200; k++) {
    const a = sma(cl, 50, n - k + 1) - sma(cl, 200, n - k + 1), b = sma(cl, 50, n - k) - sma(cl, 200, n - k);
    if (Math.sign(a) !== Math.sign(b) && a !== 0) { crossAgo = k - 1; break; }
  }
  for (let k = 1; k <= P.priceCrossDays && n - k - 1 >= 200; k++) {
    const a = cl[n - k].c - sma(cl, 200, n - k + 1), b = cl[n - k - 1].c - sma(cl, 200, n - k);
    if (Math.sign(a) !== Math.sign(b) && a !== 0) { priceCrossAgo = k - 1; break; }
  }
  let dir = "sideways", early = false;
  const above = c > s200, rising = s200 > s200Then;
  if (above && s50 > s200 && rising && (rel3m == null || rel3m >= P.rel3m)) dir = "up";
  else if (!above && s50 < s200 && !rising && (rel3m == null || rel3m <= -P.rel3m)) dir = "down";
  // A trend whose 50-day crossed the 200-day inside the window is still
  // early, even when the full test already passes.
  if (dir !== "sideways" && crossAgo != null && (dir === "up") === (s50 > s200)) early = true;
  if (dir === "sideways") {
    if (crossAgo != null) { dir = s50 > s200 ? "up" : "down"; early = true; }
    else if (priceCrossAgo != null && rel1m != null && ((above && rel1m > 0) || (!above && rel1m < 0))) { dir = above ? "up" : "down"; early = true; }
  }
  return { dir, early, close: r2(c), sma50: r2(s50), sma200: r2(s200), sma200Rising: rising, rel3m: r1(rel3m), rel1m: r1(rel1m), crossAgo, priceCrossAgo, asOf: cl[n - 1].t };
}

// In-session bakes carry today's unfinished bar; a cross read on it could
// flip between the 10:00 and 15:30 builds, so it is left out before 16:00 ET.
export function dropOpenBar(cl, nowMs = Date.now()) {
  if (!Array.isArray(cl) || !cl.length) return cl || [];
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(nowMs)).map((p) => [p.type, p.value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const beforeClose = Number(parts.hour) * 60 + Number(parts.minute) < 16 * 60;
  return beforeClose && String(cl[cl.length - 1].t).slice(0, 10) === today ? cl.slice(0, -1) : cl;
}

// The company's own raises in the last 90 days (capital-raises.json events).
export function raisesFor(events, sym, nowMs = Date.now()) {
  const R = TREND_RULES.raises;
  const from = nowMs - R.days * DAY;
  const mine = (events || []).filter((e) => e?.ticker === sym).map((e) => ({ ...e, amount: fnum(e.amount) ?? fnum(e.headlineAmount) }));
  return dedupeRaises(mine).filter((e) => { const t = Date.parse(e.publishedAt); return t >= from && t <= nowMs + DAY; });
}

// One stock's trend items, each with the input moves a year more of the trend
// would make. `role` is the Booms & busts role; `sector` the GICS sector.
export function stockTrendItems({ row, data = null, market = {}, role = null, raises = [], sector = null, spyCloses = [], nowMs = Date.now() } = {}) {
  const items = [];
  const mcap = fnum(row?.facts?.marketCap);
  const rev30 = fnum(row?.context?.revision30);
  // 1. Hyperscaler capex by role.
  const cx = market.capex;
  if (cx && (cx.dir === "up" || cx.dir === "down") && role) {
    const C = TREND_RULES.capex;
    const base = C.role[role];
    const s = fnum(cx.strength) || 0;
    if (base) {
      const moves = {};
      for (const [k, v] of Object.entries(base)) moves[k] = k === "creditSpread" ? (cx.dir === "up" ? v * Math.abs(s) : 0) : v * s;
      if (role === "spender" && cx.dir === "up" && (cx.raised || []).includes(row.symbol)) moves.marginDrift += C.spenderRaised;
      let catchUp = false;
      if (rev30 != null && ((cx.dir === "up" && rev30 >= C.analystsCatchUp && role !== "spender") || (cx.dir === "down" && rev30 <= -C.analystsCatchUp))) {
        catchUp = true;
        for (const k of Object.keys(moves)) moves[k] /= 2;
      }
      const roleWord = { supplier: "a supplier to the build (chips and equipment)", power: "power for the build", borrower: "a builder that borrows to build", spender: "one of the spenders" }[role];
      const why = role === "spender" ? (cx.dir === "up" ? "a bigger build takes more of its cash, so its free-cash-flow margin gives" : "a smaller build frees cash, so its free-cash-flow margin recovers")
        : role === "borrower" ? (cx.dir === "up" ? "more spending is more work, paid for with more debt" : "less spending is less work")
        : cx.dir === "up" ? "more spending is more orders" : "less spending is fewer orders";
      items.push({ key: "capex", label: "Hyperscaler capex", dir: cx.dir, early: false, persistence: cx.guided ? C.persistence.guided : C.persistence.plain, moves: clean(moves),
        read: `${cx.read} This stock is ${roleWord}: ${why}. Priced as a second year of the trend beyond the analysts' first-year path, which already holds the guidance.${catchUp ? " The analysts are already moving their estimates the same way, so half the move is counted." : ""}`,
        source: cx.source });
    } else if (role === "user") {
      items.push({ key: "capex", label: "Hyperscaler capex", dir: "context", early: false, persistence: 0, moves: {}, read: `${cx.read} This stock rents or uses the capacity; no input moved.`, source: cx.source });
    }
  } else if (cx && cx.dir === "flat" && cx.forward?.steppedDown && role) {
    // Stepped down to holding pace by the forward read: no input moves, but
    // the stock's page still says why.
    items.push({ key: "capex", label: "Hyperscaler capex", dir: "context", early: false, persistence: 0, moves: {}, read: `${cx.read} No input moved for this stock.`, source: cx.source });
  }
  // 2. The company's own money raising.
  if (raises.length) {
    const R = TREND_RULES.raises;
    const moves = {}, lines = [];
    let sized = false;
    for (const e of raises) {
      const amt = fnum(e.amount) ?? fnum(e.headlineAmount);
      const share = amt != null && mcap ? (amt / mcap) * 100 : null;
      const when = String(e.publishedAt || "").slice(0, 10);
      const label = e.kindLabel || e.kind;
      if ((e.kind === "equity" || e.kind === "convertible") && share != null && share >= R.equityMinPct) {
        const dil = share * R.equityNet * (e.kind === "convertible" ? R.convertShare : 1);
        moves.epsShock = (moves.epsShock || 0) - dil;
        moves.erp = Math.max(moves.erp || 0, R.equityErp);
        sized = true;
        lines.push(`${label} ${usdB(amt)} on ${when} (${share.toFixed(1)}% of market value${e.kind === "convertible" ? "; half counted as likely to convert" : ""})`);
      } else if (e.kind === "debt" && share != null && share >= R.debtMinPct) {
        moves.creditSpread = Math.max(moves.creditSpread || 0, R.debtSpread);
        sized = true;
        lines.push(`${label} ${usdB(amt)} on ${when} (${share.toFixed(1)}% of market value)`);
      } else if (e.kind === "buyback" && share != null && share >= R.buybackMinPct) {
        moves.epsShock = (moves.epsShock || 0) + share * R.buybackNet;
        sized = true;
        lines.push(`${label} ${usdB(amt)} on ${when} (${share.toFixed(1)}% of market value)`);
      } else lines.push(`${label} on ${when}${amt != null ? ` (${usdB(amt)}, too small to move the value)` : " (no size in the headline)"}`);
    }
    const kinds = new Set(raises.map((e) => e.kind));
    const dir = sized ? (fnum(moves.epsShock) != null && moves.epsShock > 0 && !moves.creditSpread ? "up" : "down") : "context";
    items.push({ key: "raises", label: "Raising money", dir, early: false, noReverse: true, persistence: sized ? R.persistence : 0, moves: clean(moves),
      read: `In the last 90 days: ${lines.slice(0, 4).join("; ")}${lines.length > 4 ? `; ${lines.length - 4} more` : ""}. ${sized ? "If it raises this much again in the next year: " + [moves.epsShock < 0 ? "new shares dilute earnings per share (the cash raised offsets part of it, so 40% of the dilution is counted)" : null, moves.epsShock > 0 ? "buybacks lift earnings per share (40% counted, net of the cash spent)" : null, moves.creditSpread ? "more debt widens its borrowing spread" : null].filter(Boolean).join("; ") + ". Raising either continues or stops; it is never turned into the opposite." : kinds.has("buyback") && kinds.size === 1 ? "Buyback news without a size; assumed already in the estimates." : "No size to price; shown as context."}`,
      source: "Capital raises page (company headlines, SEC-enriched)" });
  }
  // 3. Money flowing into or out of its sector.
  const fr = sector ? (market.flows?.rows || []).find((r) => r.sector === sector) : null;
  if (fr && fr.dir !== "flat") {
    const F = TREND_RULES.flows;
    // An established flow never weighs less than a fresh turn.
    const k = Math.min(1, Math.abs(fr.rel3m) / F.fullAt);
    const e = (fr.early ? F.earlyErp : Math.max(F.earlyErp, F.erp * k)) * (fr.dir === "in" ? -1 : 1);
    items.push({ key: "flows", label: "Sector money flow", dir: fr.dir === "in" ? "up" : "down", early: fr.early, persistence: fr.early ? F.earlyPersistence : F.persistence, moves: clean({ erp: e }),
      read: `Money is ${fr.dir === "in" ? "moving into" : "moving out of"} ${sector}: its fund ${fr.fund} is ${pctS(fr.rel3m)} against SPY over three months and ${pctS(fr.rel1m)} over the last month${fr.early ? " (a fresh turn)" : ""}. Priced as a small change in the risk premium (buyers' money, not cash flow); with the price trend it moves the risk premium by at most ${TREND_RULES.momentumCap} points.`,
      source: market.flows.source });
  } else if (fr) {
    items.push({ key: "flows", label: "Sector money flow", dir: "context", early: false, persistence: 0, moves: {}, read: `${sector}: ${fr.fund} ${pctS(fr.rel3m)} against SPY over three months and ${pctS(fr.rel1m)} over one; no clear flow either way.`, source: market.flows.source });
  }
  // 4. Its own price trend.
  const pt = data ? priceTrend(data, spyCloses, nowMs) : null;
  if (pt && pt.dir !== "sideways") {
    const P = TREND_RULES.price;
    const e = (pt.early ? P.earlyErp : P.erp) * (pt.dir === "up" ? -1 : 1);
    const cross = pt.crossAgo != null ? ` The 50-day crossed the 200-day ${pt.crossAgo === 0 ? "today" : `${pt.crossAgo} session${pt.crossAgo === 1 ? "" : "s"} ago`}.` : pt.priceCrossAgo != null ? ` The price crossed its 200-day ${pt.priceCrossAgo === 0 ? "today" : `${pt.priceCrossAgo} session${pt.priceCrossAgo === 1 ? "" : "s"} ago`}.` : "";
    items.push({ key: "price", label: "Price trend", dir: pt.dir, early: pt.early, persistence: pt.early ? P.earlyPersistence : P.persistence, moves: clean({ erp: e }),
      read: `${pt.dir === "up" ? "Uptrend" : "Downtrend"}${pt.early ? " (early)" : ""}: last close $${pt.close} against a 50-day average of $${pt.sma50} and a ${pt.sma200Rising ? "rising" : "falling"} 200-day average of $${pt.sma200}${pt.rel3m != null ? `; ${pctS(pt.rel3m)} against SPY over three months` : ""}.${cross} Priced as a small momentum premium in the risk premium, not cash flow.`,
      source: "Daily closes", detail: pt });
  } else if (pt) {
    items.push({ key: "price", label: "Price trend", dir: "context", early: false, persistence: 0, moves: {}, read: `No clear trend: last close $${pt.close} against a 50-day average of $${pt.sma50} and a 200-day average of $${pt.sma200}${pt.rel3m != null ? `; ${pctS(pt.rel3m)} against SPY over three months` : ""}.`, source: "Daily closes", detail: pt });
  }
  // Sector strength and the stock's own trend are largely the same move:
  // together they move the risk premium by at most momentumCap.
  const mom = items.filter((it) => (it.key === "flows" || it.key === "price") && fnum(it.moves?.erp) != null);
  const tot = mom.reduce((a, it) => a + it.moves.erp, 0);
  if (Math.abs(tot) > TREND_RULES.momentumCap) {
    const k = TREND_RULES.momentumCap / Math.abs(tot);
    for (const it of mom) it.moves = clean({ ...it.moves, erp: it.moves.erp * k });
  }
  return items;
}

function clean(moves) {
  const out = {};
  for (const [k, v] of Object.entries(moves || {})) if (fnum(v) != null && Math.abs(v) >= 0.005) out[k] = r2(v);
  return out;
}

// Each item's own value effect, the total moves and the factor's odds.
// labF = valuationLabFactory(). Values with the street weight at zero (the
// analysts' target does not move with our inputs), as the umbrella does.
export function priceTrendItems(row, items, labF) {
  const O = TREND_RULES.odds;
  const d0 = labF.normalize(labF.defaults(row).inputs);
  const dn = { ...d0, weights: { ...d0.weights, street: 0 } };
  const base = labF.compute(row, dn).value;
  const valueWith = (moves) => {
    const dd = { ...dn };
    for (const [k, v] of Object.entries(moves)) dd[k] = (fnum(dd[k]) ?? 0) + v;
    return labF.compute(row, dd).value;
  };
  const total = {};
  for (const it of items) {
    if (!Object.keys(it.moves || {}).length || !(fnum(base) > 0)) { it.effectPct = null; continue; }
    const v = valueWith(it.moves);
    it.effectPct = fnum(v) != null ? r1((v / base - 1) * 100) : null;
    for (const [k, x] of Object.entries(it.moves)) total[k] = (total[k] || 0) + x;
  }
  const moves = clean(total);
  // What "turning back" reverses: every item but raises, which continue or
  // stop and never become the opposite.
  const revTotal = {};
  for (const it of items) if (!it.noReverse && fnum(it.effectPct) != null) for (const [k, x] of Object.entries(it.moves || {})) revTotal[k] = (revTotal[k] || 0) + x;
  const reverseMoves = clean(revTotal);
  const vAll = Object.keys(moves).length && fnum(base) > 0 ? valueWith(moves) : null;
  const effectPct = fnum(vAll) != null ? r1((vAll / base - 1) * 100) : null;
  const live = items.filter((it) => fnum(it.effectPct) != null && Math.abs(it.effectPct) >= 0.05);
  if (effectPct == null || Math.abs(effectPct) < O.minEffectPct || !live.length) {
    return { applies: false, items, moves, reverseMoves, effectPct, note: live.length ? `The trends move the value by under ${O.minEffectPct}% together.` : "No trend with a priced move for this stock." };
  }
  let w = 0, p = 0;
  for (const it of live) { const a = Math.abs(it.effectPct); w += a; p += a * it.persistence; }
  const cont = clampN(p / w, O.minContinue, O.maxContinue);
  const biggest = live.slice().sort((a, b) => Math.abs(b.effectPct) - Math.abs(a.effectPct))[0];
  const reverse = biggest.early ? O.earlyReverse : O.reverse;
  const orient = effectPct > 0 ? 1 : -1;
  const names = Object.fromEntries((labF.INPUTS || []).map((i) => [i.key, { label: i.label, unit: i.unit }]));
  const said = (m) => Object.entries(m).map(([k, v]) => `${(names[k]?.label || k).toLowerCase()} ${v > 0 ? "+" : ""}${v}${names[k]?.unit === "%" || names[k]?.unit === "pp" ? (names[k].unit === "%" ? "%" : " pt") : ""}`).join(", ");
  return {
    applies: true, items, moves, reverseMoves, effectPct, orient,
    odds: orient > 0 ? { worse: r1(reverse), lifted: r1(cont) } : { worse: r1(cont), lifted: r1(reverse) },
    keepGoingPct: r1(cont), turnBackPct: r1(reverse),
    note: `If the trends keep going for a year: ${said(moves)} (${effectPct > 0 ? "+" : ""}${effectPct}% on the value). If they turn back: half of that reversed${Object.keys(reverseMoves).length < Object.keys(moves).length || JSON.stringify(reverseMoves) !== JSON.stringify(moves) ? " (money raising is never reversed, it only stops)" : ""}. If they stall: no change. We assume a ${Math.round(cont)}% chance they keep going and ${Math.round(reverse)}% that they turn back (set by rule, not measured).`,
  };
}

// Joins the trend read onto every lab row (row.trends) and the market read
// onto the file (labFile.trends). Run before attachUmbrella, which reads
// row.trends for the seventh factor and ctx.trends for the odds tilts.
export function attachTrends(labFile, labF, { market, chains = {}, roles = {}, raiseEvents = [], sectorOf = () => null, nowMs = Date.now() } = {}) {
    const spyCloses = closesOf(chains.SPY);
  let n = 0, priced = 0;
  for (const row of Object.values(labFile?.rows || {})) {
    const sym = row.symbol;
    try {
      const items = stockTrendItems({ row, data: chains[sym] || null, market, role: roles[sym] || null, raises: raisesFor(raiseEvents, sym, nowMs), sector: sectorOf(sym), spyCloses, nowMs });
      const read = priceTrendItems(row, items, labF);
      row.trends = { v: VALUATION_TRENDS_VERSION, ...read };
      n++; if (read.applies) priced++;
    } catch (err) {
      row.trends = { v: VALUATION_TRENDS_VERSION, applies: false, items: [], error: String(err?.message || err).split("\n")[0].slice(0, 200) };
    }
  }
  labFile.trends = {
    v: VALUATION_TRENDS_VERSION, count: n, priced,
    rates: market?.rates || null, spreads: market?.spreads || null, issuance: market?.issuance || null, raising: market?.raising || null, capex: market?.capex || null, flows: market?.flows || null,
    note: "Trends read early from data the site already has. Market trends (rates, credit spreads, bond sales, who is raising money) tilt the umbrella's rates and credit odds; each stock's trends (hyperscaler capex by role, its own money raising, its sector's money flow, its price trend) are the umbrella's seventh factor. Display only; nothing here changes a pick, a grade, a gate or an engine.",
  };
  return { n, priced };
}
