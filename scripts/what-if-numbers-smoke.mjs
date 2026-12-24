// Offline checks for the fitted-together What-if rule (2026-12-24,
// lib/scenario-engine.mjs, Owner Settings SCENARIO_MEASURED_BETAS):
//   1. the engine counts the S&P 500 once, and the off switch gives the earlier
//      numbers exactly;
//   2. the stock grade may move, by no more than the overlay allows;
//   3. Top Picks do not move: same names, side, score, order, contract, size;
//   4. a grade that moved cannot close (or keep open) a Top Picks trade or a
//      practice exit;
//   5. the Valuation line the AI grader reads does not move;
//   6. records people judge later carry the date of the change.
// Made-up stocks only. Run: node scripts/what-if-numbers-smoke.mjs
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildScenarioEngine, jointBetas, JOINT_MIN_DAYS, measuredBetasEnabled, scenarioImpactFactory, whatIfRuleMarks, WHOLE_FIT_FUNDS,
} from "../lib/scenario-engine.mjs";
import {
  appendGradesDaily, buildGradesIndex, buildTopPicks, closingGradeOf, computeRegimeOverlay, isDominantHighGrossContinuation, prepareTopPicksScoring, SECTORS, TICKERS,
} from "./build.mjs";
import { renderAppJs } from "./render/app-js.mjs";
import { entryPolicyFixture } from "./entry-policy-smoke.mjs";
import { topPicksMarket } from "../lib/top-picks-market.mjs";
import { buildValuationLab, valuationLabFactory } from "../lib/valuation-lab.mjs";
import { valuationGraderLines } from "../lib/grader-context.mjs";
import { updateUnifiedRecord } from "../lib/unified-signal-record.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";

let checks = 0;
const check = async (name, fn) => { await fn(); checks++; console.log(`ok - ${name}`); };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || "near"}: ${a} vs ${b}`);

// ---- 1. The engine ----------------------------------------------------------
// Seeded daily moves, so every run sees the same numbers.
let seed = 20261224;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const dates = [];
for (let d = Date.UTC(2026, 0, 2); dates.length < 201; d += 86400000) {
  const day = new Date(d).getUTCDay();
  if (day !== 0 && day !== 6) dates.push(new Date(d).toISOString().slice(0, 10));
}
const N = dates.length - 1;
const each = (fn) => Array.from({ length: N }, (_, i) => fn(i));
// Yields, the dollar and oil all move with the market here, as they often do.
const spx = each(() => gauss());
const ten = each((i) => 2.5 * spx[i] + 3 * gauss());   // basis points
const two = each((i) => 0.7 * ten[i] + 2 * gauss());   // basis points
const dxy = each((i) => -0.25 * spx[i] + 0.3 * gauss()); // %
const oil = each((i) => 0.8 * spx[i] + 1.6 * gauss());   // %
const closes = (moves, from = 100) => { let v = from; return { t: dates, c: [v, ...moves.map((m) => (v *= 1 + m / 100))] }; };
const level = (moves, from, scale) => { let v = from; return [v, ...moves.map((m) => (v += m * scale))]; };
const levels = { tenY: level(ten, 4.2, 0.01), twoY: level(two, 4.0, 0.01), dxy: (() => { let v = 100; return [v, ...dxy.map((m) => (v *= 1 + m / 100))]; })() };
const macroHistory = { entries: dates.map((date, i) => ({ date, tenY: levels.tenY[i], twoY: levels.twoY[i], dxy: levels.dxy[i], vix: 17 })) };
const stock = (moves, beta) => ({ priceSeries: closes(moves), technicals: { volRegime: { rv30: 0.3 } }, fundamentals: { name: "made up", beta } });
const chains = {
  SPY: stock(spx, 1), USO: stock(oil, 0.8),
  PURE: stock(each((i) => 1.5 * spx[i] + 0.4 * gauss()), 1.5),                 // only the market
  DOLL: stock(each((i) => spx[i] - 1.5 * dxy[i] + 0.4 * gauss()), 1),          // its own dollar link
  TLT: stock(each((i) => -0.15 * ten[i] + 0.1 * spx[i] + 0.1 * gauss()), 0.1), // a bond fund
  NEWCO: { ...stock([], 1.2), priceSeries: { t: dates.slice(-31), c: closes(each((i) => 1.2 * spx[i])).c.slice(-31) } }, // listed 30 days ago
};
const kinds = { DOLL: "materials", NEWCO: "energy" };
const engineOf = (measuredBetas, over = {}) => buildScenarioEngine({
  builtAtIso: "2026-10-12T15:00:00Z", asOfDate: "2026-10-12", chains, macroHistory, kindOf: (s) => kinds[s] || "broad",
  macroRegime: { state: "neutral", stress: 0, axes: {} }, measuredBetas, ...over,
});
const on = engineOf(true), off = engineOf(false);
const rowOf = (engine, s) => engine.sensitivities.find((r) => r.symbol === s);
const vec = (engine, s) => Object.fromEntries(Object.entries(rowOf(engine, s).vector).map(([k, v]) => [k, v.value]));

await check("a stock that only follows the market gets almost nothing from yields, the dollar and oil", () => {
  const a = vec(off, "PURE"), b = vec(on, "PURE");
  near(b.marketBeta, 1.5, 0.08, "its own beta is unchanged");
  assert.equal(b.marketBeta, a.marketBeta);
  assert.ok(Math.abs(a.rate10y) > 0.8 && Math.abs(a.commodity) > 0.15, `the earlier rule counted the market again: ${JSON.stringify(a)}`);
  // The dollar keeps 35% of the industry guess (broad: -0.2), nothing measured.
  assert.ok(Math.abs(b.rate10y) < 0.12 && Math.abs(b.rate2y) < 0.2 && Math.abs(b.commodity) < 0.08 && Math.abs(b.usd + 0.07) < 0.06, JSON.stringify(b));
});
await check("a stock's own link to the dollar is kept, at a third", () => {
  const b = vec(on, "DOLL");
  near(b.usd, 0.65 * (-1.5 / 3) + 0.35 * -0.65, 0.06, "a third of the fit at 65% plus the industry guess at 35%");
  assert.ok(rowOf(on, "DOLL").vector.usd.source.includes("a third of the joint fit"));
});
await check("a VIX move adds nothing on top of the market move, and the row says why", () => {
  assert.deepEqual(rowOf(on, "PURE").vector.volatility, { value: 0, source: "in the S&P 500 number" });
  const I = scenarioImpactFactory();
  assert.equal(I.impact(rowOf(on, "PURE").vector, 30, { vixPoints: 10 }).mid, 0);
  assert.ok(I.impact(rowOf(off, "PURE").vector, 30, { vixPoints: 10 }).mid < -0.5, "the earlier rule still has it");
});
await check("bond and commodity funds keep the whole fit; a new fund has to be placed by hand", () => {
  assert.deepEqual([...WHOLE_FIT_FUNDS], ["TLT", "HYG", "GLD", "SLV", "USO"]);
  const b = vec(on, "TLT");
  near(b.rate10y, -1.5, 0.12, "10 basis points on a -0.15 link");
  assert.equal(rowOf(on, "TLT").vector.marketBeta.source, "fitted together with yields, dollar and oil");
  near(vec(on, "USO").commodity * 0.35, 1, 0.05, "the oil fund moves with oil");
  // Every covered fund, sorted by hand. Stock funds use the third; a fund that
  // is on neither list fails here until someone decides which one it is.
  const stockFunds = ["SPY", "QQQ", "SMH", "IWM", "DRAM", "KWEB", "EWY", "UVXY"];
  const funds = TICKERS.filter((s) => SECTORS[s] === "ETF");
  assert.ok(funds.length >= 12, "the fund list is read from the ticker list");
  assert.deepEqual(funds.filter((s) => !WHOLE_FIT_FUNDS.includes(s) && !stockFunds.includes(s)), [], "a covered fund with no decision");
});
await check("a young stock keeps the industry guesses only, and says its confidence is medium", () => {
  const r = rowOf(on, "NEWCO");
  assert.deepEqual([r.vector.rate10y.value, r.vector.rate2y.value], [0, 0]);
  assert.equal(r.vector.commodity.value, 0.45, "energy's guess at 45%");
  assert.equal(r.vector.usd.value, -0.07, "energy's guess at 35%");
  assert.deepEqual([r.vector.commodity.source, r.vector.rate10y.source, r.confidence], ["industry guess", "no history, not counted", "medium"]);
  assert.equal(rowOf(on, "PURE").confidence, "high");
});
await check("the joint fit needs the market and 60 shared days, and drops a series that has none", () => {
  const map = (xs, n = N) => new Map(xs.slice(0, n).map((x, i) => [dates[i + 1], x]));
  const y = map(each((i) => 1.2 * spx[i] - 0.1 * ten[i]));
  const all = jointBetas(y, map(spx), { tenY: map(ten), oil: map(oil) });
  near(all.market, 1.2, 0.03); near(all.tenY, -0.1, 0.01); near(all.oil, 0, 0.01);
  assert.equal(jointBetas(y, new Map(), { tenY: map(ten) }), null, "no market, no fit");
  assert.equal(jointBetas(y, map(spx, JOINT_MIN_DAYS - 1), { tenY: map(ten) }), null, "59 shared days are not enough");
  const short = jointBetas(y, map(spx), { tenY: map(ten), oil: map(oil, 20) });
  assert.ok(Number.isFinite(short.tenY) && short.oil === undefined && short.n === N, "a short oil history leaves the rest standing");
  assert.equal(jointBetas(y, map(spx), { tenY: map(each(() => 0)) }), null, "a series that never moved is not fitted");
});
await check("without oil or macro history the build still finishes", () => {
  const { USO, ...noOil } = chains;
  const a = engineOf(true, { chains: noOil });
  assert.ok(Math.abs(rowOf(a, "PURE").vector.commodity.value) < 1e-9);
  const b = engineOf(true, { macroHistory: null });
  assert.equal(rowOf(b, "PURE").vector.rate10y.value, 0);
  assert.ok(b.sensitivities.every((r) => Object.values(r.scenarios).every((s) => Number.isFinite(s.mid))));
});
await check("the off switch gives the earlier engine, and each new row carries the earlier scenario moves", () => {
  assert.equal(off.version, 1); assert.equal(on.version, 2);
  assert.equal(off.betaRule, undefined); assert.equal(on.betaRule, "together");
  assert.ok(off.sensitivities.every((r) => !r.oldRuleMid && !r.vector.volatility && !r.alone));
  assert.ok(on.sensitivities.every((r) => !r.alone));
  for (const r of on.sensitivities) {
    const old = rowOf(off, r.symbol);
    assert.deepEqual(r.oldRuleMid, Object.fromEntries(Object.entries(old.scenarios).map(([k, s]) => [k, s.mid])), r.symbol);
  }
  assert.deepEqual(on.transition, off.transition, "the market transition read does not use these numbers");
  assert.deepEqual(on.decision, off.decision, "nor does the gross size line");
});
await check("the switch: on unless set to 0, off, false or no", () => {
  for (const v of [undefined, "", "1", "on"]) assert.equal(measuredBetasEnabled({ SCENARIO_MEASURED_BETAS: v }), true, String(v));
  for (const v of ["0", "off", "FALSE", " no "]) assert.equal(measuredBetasEnabled({ SCENARIO_MEASURED_BETAS: v }), false, v);
  const def = ownerSettingDef("SCENARIO_MEASURED_BETAS");
  assert.ok(def && def.default === true, "Owner Settings has the row, on by default");
});

// ---- 2. The grade -----------------------------------------------------------
// One leading scenario. MOVED is a name whose move under it changes sign with
// the rule; STAYS reads the same both ways. OLD and NEW are what the engine
// hands the build with the switch off and on.
const now = new Date().toISOString(), ms = Date.parse(now), DAY = 86400000;
// Option prices read the clock, so two builds a few milliseconds apart can
// differ in a last decimal. A side-by-side check runs with the clock held.
const clockHeld = (run) => () => {
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [ms])); } static now() { return ms; } };
  try { return run(); } finally { globalThis.Date = RealDate; }
};
const scenarioEngine = (rows, probs = { riskOffShiftPct: 20, riskOnContinuationPct: 60, riskOnExhaustionPct: 20 }) => ({
  transition: { probabilities: probs, fragility: { state: "stable", warningCount: 0, leadingCount: 6 } },
  decision: { grossMultiplier: 1 }, scenarios: [{ key: "lead", probability: { mid: 40 } }], sensitivities: rows,
});
const MIDS = { MOVED: [2.5, -7.5], SECOND: [-3, 4], STAYS: [2, 2] };
const engineRows = (together) => Object.entries(MIDS).map(([symbol, [old, mid]]) => (together
  ? { symbol, scenarios: { lead: { mid } }, oldRuleMid: { lead: old } } : { symbol, scenarios: { lead: { mid: old } } }));
const macroRegime = (state = "neutral", stress = 0) => ({ state, stress, dataQuality: { sufficient: true },
  axes: { indexes: { score: 0, available: true }, vix: { score: 0, available: true } },
  inputs: { indexes: { asOf: now, spy: { pctChange1d: 0 }, qqq: { pctChange1d: 0 } }, vix: { asOf: now, value: 18 } } });
const backdrop = (together, state, stress) => ({ macroRegime: macroRegime(state, stress), scenarioEngine: scenarioEngine(engineRows(together)) });
const fixture = entryPolicyFixture();
const universe = { MOVED: fixture.data, SECOND: fixture.data, STAYS: fixture.data };

await check("the grade can move, and the closing grade is the earlier one for every stock", clockHeld(() => {
  // A narrative vote gives these made-up stocks a grade for the overlay to move.
  const data = structuredClone(fixture.data);
  data.fundamentals = { ...data.fundamentals, earningsGrowthYoy: 60, revenueGrowthYoy: 45, targetMeanPrice: 150, forwardPE: 18, trailingPE: 20 };
  const u = { MOVED: data, SECOND: data, STAYS: data };
  let moved = 0;
  for (const [state, stress] of [["neutral", 0], ["risk-on", 4], ["risk-off", -4]]) {
    const a = buildGradesIndex(u, [], null, null, backdrop(false, state, stress)), b = buildGradesIndex(u, [], null, null, backdrop(true, state, stress));
    for (const s of Object.keys(u)) {
      assert.equal(closingGradeOf(b[s]), a[s].total, `${s} ${state}: the closing grade is the off-switch grade`);
      assert.equal(a[s].closingTotal, undefined, "nothing extra is stored with the switch off");
      assert.equal("closingTotal" in b[s], b[s].total !== a[s].total, "stored only where it differs");
      if (b[s].total !== a[s].total) moved++;
    }
    assert.equal(b.STAYS.total, a.STAYS.total);
  }
  assert.ok(moved > 0, "the fixture must show a grade that moves, or this check proves nothing");
  assert.equal(closingGradeOf(null), null); assert.equal(closingGradeOf({ total: 3.2 }), 3.2); assert.equal(closingGradeOf({ total: 3.2, closingTotal: 0 }), 0);
}));
await check("the largest move the overlay allows: 2.5 points in a dominant risk-on market, 0.6 in any other", () => {
  const worst = { dominant: 0, other: 0 };
  const probs = [[20, 60, 20], [5, 90, 5], [10, 80, 10], [60, 20, 20], [34, 33, 33], [0, 100, 0], [15, 70, 15]];
  for (const [riskOffShiftPct, riskOnContinuationPct, riskOnExhaustionPct] of probs) for (const state of ["risk-on", "neutral", "risk-off", "severe-risk-off"])
    for (const stress of [-6, -2, 0, 2, 5, 8]) for (const side of ["call", "put"]) for (const pre of [1, 3.9, 4, 5.5, 6.9, 7, 9, 14]) {
      const bd = (mid) => ({ macroRegime: macroRegime(state, stress), scenarioEngine: scenarioEngine([{ symbol: "X", scenarios: { lead: { mid } } }], { riskOffShiftPct, riskOnContinuationPct, riskOnExhaustionPct }) });
      const got = [-9, 0, 9].map((mid) => computeRegimeOverlay(bd(mid), "X", side, side === "put" ? -pre : pre).adjustedTotal);
      const k = isDominantHighGrossContinuation(bd(0)) ? "dominant" : "other";
      worst[k] = Math.max(worst[k], Math.round((Math.max(...got) - Math.min(...got)) * 10) / 10);
    }
  assert.equal(worst.dominant, 2.5);
  assert.ok(worst.other > 0 && worst.other <= 0.6, String(worst.other));
});

// ---- 3. Top Picks -----------------------------------------------------------
// The same three stocks through the real scoring step and the real roster, with
// the switch off and on. MOVED and SECOND swap places in the stock grade.
const graded = (together, state, stress, side = "call") => Object.keys(MIDS).map((sym, i) => {
  const pre = (12 - i * 0.2) * (side === "put" ? -1 : 1);
  const overlay = computeRegimeOverlay(backdrop(together, state, stress), sym, side, pre);
  return { ...structuredClone(fixture.row), sym, side, preRegimeTotal: pre, base: pre, total: overlay.adjustedTotal, regimeOverlay: overlay };
});
const thesisMap = Object.fromEntries(Object.keys(MIDS).flatMap((s) => [[`${s}:call`, fixture.aiThesis], [`${s}:put`, fixture.aiThesis]]));
const rosterOf = (together, state, stress, side, legacyAi = false) => {
  const bd = backdrop(together, state, stress);
  const assessment = legacyAi ? null : topPicksMarket.assess({ macroRegime: bd.macroRegime, asOf: now });
  return buildTopPicks(universe, [], null, null, bd, null, 0.045, {
    preScored: { scored: graded(together, state, stress, side), peerIndex: {}, regimeBand: "neutral" }, marketAssessment: assessment, aiThesisMap: thesisMap, builtAtIso: now });
};
// Kept on a pick for the record only: what the stock grade and the forward
// scenarios said when it was shown. They follow the new numbers on purpose, and
// nothing chooses, sizes or draws by them (its size multiplier stays 1, below).
const RECORD_ONLY = new Set(["legacyTotal", "legacyRegimeOverlay", "legacyTiming", "alignment", "primaryScenario", "scenarioImpact", "tradeAdjustment", "scenarioOverlay"]);
const strip = (x) => (Array.isArray(x) ? x.map(strip) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).filter(([k]) => !RECORD_ONLY.has(k)).map(([k, v]) => [k, strip(v)])) : x);

await check("Top Picks: same names, order, side, score, contract and size with the switch on and off", clockHeld(() => {
  let shown = 0, gradeMoved = 0, orderMoved = 0;
  for (const [state, stress] of [["neutral", 0], ["risk-on", 4], ["risk-off", -4], ["severe-risk-off", -8]]) for (const side of ["call", "put"]) {
    const a = rosterOf(false, state, stress, side), b = rosterOf(true, state, stress, side);
    const ga = graded(false, state, stress, side), gb = graded(true, state, stress, side);
    gradeMoved += ga.filter((r, i) => r.total !== gb[i].total).length;
    const rank = (rows) => [...rows].sort((x, y) => Math.abs(y.total) - Math.abs(x.total)).map((r) => r.sym).join();
    if (rank(ga) !== rank(gb)) orderMoved++;
    assert.deepEqual(strip(JSON.parse(JSON.stringify([...b]))), strip(JSON.parse(JSON.stringify([...a]))), `${state} ${side}`);
    assert.deepEqual(b.map((p) => [p.symbol, p.side, p.total, p.group, p.conviction]), a.map((p) => [p.symbol, p.side, p.total, p.group, p.conviction]));
    for (const p of [...a, ...b]) assert.ok(!p.scenarioOverlay || p.scenarioOverlay.sizeMultiplier === 1, "the scenarios never size a pick");
    shown += b.length;
  }
  assert.ok(shown > 6, `the roster must not be empty (${shown})`);
  assert.ok(gradeMoved > 3 && orderMoved > 0, `the stock grades must move and swap places (${gradeMoved}, ${orderMoved})`);
}));
await check("Top Picks: the market score is worked out before the overlay, so it never sees the What-if numbers", clockHeld(() => {
  for (const state of ["neutral", "risk-on", "risk-off"]) {
    const bd = (t) => backdrop(t, state, 0), as = topPicksMarket.assess({ macroRegime: macroRegime(state), asOf: now });
    const score = (t) => prepareTopPicksScoring({ scored: graded(t, state, 0) }, bd(t), as).scored.map((r) => [r.sym, r.total, r.tradeScore, r.side, r.recommendation, r.timing.state, r.stockConviction]);
    assert.deepEqual(score(true), score(false), state);
  }
}));

// ---- 4. Closing a trade -----------------------------------------------------
const storage = await mkdtemp(join(tmpdir(), "what-if-"));
try {
  await mkdir(join(storage, "data"));
  // The record code writes to data/, so run a copy of the build that points at
  // a temporary folder (the way event-play-smoke.mjs does).
  let source = await readFile(new URL("./build.mjs", import.meta.url), "utf8");
  source = source.replace(/^(import(?:\s*\{[^}]*\}|\s+[^\n;]+?)\s+from\s+|export\s*\{[^}]*\}\s*from\s+)(["'])([^"']+)\2/gm, (whole, prefix, quote, spec) => (spec.startsWith("node:") ? whole
    : prefix + quote + (spec.startsWith(".") ? new URL(spec, new URL("./build.mjs", import.meta.url)).href : import.meta.resolve(spec)) + quote));
  source = source.replace('const ROOT = resolve(__dirname, "..");', "const ROOT = " + JSON.stringify(storage) + ";");
  await writeFile(join(storage, "engine.mjs"), source);
  const engine = await import(pathToFileURL(join(storage, "engine.mjs")).href);
  const etDay = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
  const built = rosterOf(false, "neutral", 0, "call").filter((p) => p.group === "actionable").slice(0, 1);
  assert.equal(built.length, 1, "one ready pick to open");
  const picks = built.map((p) => ({ ...p, symbol: "AAPL", eventPlay: { kind: "macro", label: "CPI", key: "macro:cpi", date: etDay(new Date(ms - DAY)), ok: true } }));
  const meta = rosterOf(false, "neutral", 0, "call").rosterMeta;
  const book = { AAPL: fixture.data };
  await writeFile(join(storage, "data/picks.json"), JSON.stringify({ builtAtIso: now, rosterMeta: meta, picks }));
  await engine.updatePicksAccuracyFile(book, now, { open: [], closed: [] });
  const first = await engine.readPicksAccuracyState();
  assert.equal(first.open.length, 1, "the trade opened");
  const keys = first.open[0].thesis?.driverKeys || [];
  const later = new Date(ms + 60000).toISOString();
  const read = async () => JSON.parse(await readFile(join(storage, "data/picks-accuracy.json"), "utf8"));
  const mark = async (row, prep = (s) => s) => {
    await engine.updatePicksAccuracyFile(book, later, prep(structuredClone(first)), { AAPL: { ...row, drivers: keys.map((key) => ({ key, score: 1 })) } }, { enrollNewPicks: false });
    return read();
  };
  const plain = (s) => { delete s.open[0].eventPlay; return s; };
  const verdict = (s) => ({ open: s.open.length, status: s.closed[0]?.status || null, pnl: s.closed[0]?.optionPnlPct ?? s.open[0]?.optionPnlPct ?? null });

  await check("after an event, a grade that only the new numbers pushed under 4 does not close the trade", async () => {
    const off_ = await mark({ total: 4.4 }), on_ = await mark({ total: 3.5, closingTotal: 4.4 });
    assert.deepEqual(verdict(on_), verdict(off_)); assert.equal(on_.open.length, 1);
    assert.equal(on_.open[0].eventPlay.reviewed.sideGrade, 4.4);
    assert.equal((await mark({ total: 3.5 })).closed[0].status, "event-review", "without the closing grade it would have closed");
  });
  await check("nor does a grade the new numbers lifted keep a trade the old one closes", async () => {
    const off_ = await mark({ total: 3.5 }), on_ = await mark({ total: 4.4, closingTotal: 3.5 });
    assert.deepEqual(verdict(on_), verdict(off_)); assert.equal(on_.closed[0].status, "event-review");
  });
  await check("the thesis-broken close reads the earlier numbers too, both ways", async () => {
    const stay = await mark({ total: -4.4, closingTotal: -3.6 }, plain), stayOff = await mark({ total: -3.6 }, plain);
    assert.deepEqual(verdict(stay), verdict(stayOff)); assert.equal(stay.open.length, 1);
    const close = await mark({ total: -3.6, closingTotal: -4.4 }, plain), closeOff = await mark({ total: -4.4 }, plain);
    assert.deepEqual(verdict(close), verdict(closeOff)); assert.equal(close.closed[0].status, "thesis-broken");
  });
  await check("the open trade shows the grade its close check reads, and the site grade beside it only when it differs", async () => {
    const a = (await mark({ total: 5.1, closingTotal: 6 }, plain)).open[0].thesisStatus, b = (await mark({ total: 6 }, plain)).open[0].thesisStatus;
    assert.equal(a.gradeNow, b.gradeNow); assert.equal(a.gradeNow, 6); assert.equal(a.siteGrade, 5.1); assert.equal(b.siteGrade, undefined);
  });
  await check("the practice exits close on the same grade as before", async () => {
    // A closed trade the practice record is still following.
    const e = first.open[0];
    const follow = (s) => { s.open = []; s.shadowOpen = [{ id: "x", symbol: e.symbol, side: e.side, entryDate: e.entryDate, entrySpot: e.entrySpot, exitDate: now, contract: e.contract, cut: null, vehicleCut: null, exitPolicy: e.exitPolicy, shadowExit: structuredClone(e.shadowExit || {}) }]; return s; };
    const shape = (s) => JSON.parse(JSON.stringify({ open: s.shadowOpen || [], closed: (s.closed || []).map((c) => c.shadowExit || null) }));
    for (const [site, closing] of [[-4.4, -3.6], [-3.6, -4.4]]) assert.deepEqual(shape(await mark({ total: site, closingTotal: closing }, follow)), shape(await mark({ total: closing }, follow)), `${site}/${closing}`);
    assert.notDeepEqual(shape(await mark({ total: -4.4 }, follow)), shape(await mark({ total: -3.6 }, follow)), "the check would show a difference if there were one");
  });
} finally { await rm(storage, { recursive: true, force: true }); }

// ---- 5. The AI grader's valuation line --------------------------------------
await check("the Valuation line the AI grader reads is the same, though the dials' numbers moved", () => {
  const F = valuationLabFactory();
  const fundamentals = { name: "Made Up Inc", beta: 1.2, marketCap: 2e11, trailingEps: 5, forwardEps: 6, trailingPE: 20, forwardPE: 16.7, totalRevenue: 5e10, revenueGrowthYoy: 12,
    earningsGrowthYoy: 15, freeCashFlow: 9e9, operatingMargin: 25, profitMargin: 20, targetMeanPrice: 115, bookValue: 30 };
  const symbols = ["PURE", "DOLL"], names = Object.fromEntries(symbols.map((s) => [s, { ...chains[s], spot: 100, fundamentals }]));
  const rows = (engine) => buildValuationLab({ builtAtIso: now, chains: names, symbols, sectors: { PURE: "Software", DOLL: "Materials" }, scenarioEngine: engine, macro: { tenY: { value: 4.3 }, twoY: { value: 4.1 } }, rfrPct: 4.4 }).rows;
  // The build's own steps for the grader's line (calcFor in build.mjs).
  const lines = (row, sym, side) => {
    const { inputs } = F.defaults(row), calc = F.compute(row, inputs), implied = F.implied(row, inputs) || {};
    return { calc, implied, text: valuationGraderLines({ sym, data: { spot: 100 } }, side, { row, calc: { value: calc.value, street: row.street?.mean, used: calc.used, impliedG1: implied.g1, inputG1: inputs.g1 }, asOf: now, spot: 100 }) };
  };
  const a = rows(off), b = rows(on);
  for (const s of symbols) {
    assert.ok(a[s] && b[s], "the lab has the row");
    assert.notDeepEqual([b[s].sens.usd, b[s].sens.commodity, b[s].sens.rate10y], [a[s].sens.usd, a[s].sens.commodity, a[s].sens.rate10y], "the dollar, oil and rate dials do read the new numbers");
    assert.equal(b[s].sens.marketBeta, a[s].sens.marketBeta);
    for (const side of ["call", "put"]) {
      const x = lines(a[s], s, side), y = lines(b[s], s, side);
      assert.ok(x.calc.value > 0 && x.text.length > 0, "the line is there to compare");
      assert.equal(y.calc.value, x.calc.value); assert.deepEqual(y.implied, x.implied); assert.deepEqual(y.text, x.text, `${s} ${side}`);
    }
  }
});

// ---- 6. Dated marks ---------------------------------------------------------
await check("a record gets one dated mark when the numbers change, and one more if they change back", () => {
  let marks = whatIfRuleMarks([], { on: false, nowIso: "2027-01-05T16:00:00Z" });
  assert.deepEqual(marks, [], "never switched on, nothing to mark");
  marks = whatIfRuleMarks(marks, { on: true, nowIso: "2027-01-06T04:30:00Z" });
  assert.equal(marks.length, 1); assert.equal(marks[0].rule, "together"); assert.equal(marks[0].date, "2027-01-05", "the New York day");
  assert.equal(whatIfRuleMarks(marks, { on: true, nowIso: "2027-01-07T16:00:00Z" }).length, 1, "one mark, not one a build");
  marks = whatIfRuleMarks(marks, { on: false, nowIso: "2027-01-08T16:00:00Z" });
  assert.deepEqual(marks.map((m) => m.rule), ["together", "earlier"]);
});

await check("a saved idea on the watchlist reads the same grade as the real exit check", () => {
  const js = renderAppJs(), from = js.indexOf("function watchThesisHealth(w){"), to = js.indexOf("function watchHealthChipsHtml(w){");
  assert.ok(from > 0 && to > from);
  const health = (grade, side = "call") => new Function("picksGradesState", "picksLive", "watchSideOf", `${js.slice(from, to)}; return watchThesisHealth;`)(
    { data: { minConviction: 4, grades: { AAA: grade } } }, { quotes: {} }, (s) => s)({ pick: { symbol: "AAA", side } });
  for (const side of ["call", "put"]) for (const [total, closingTotal] of [[-4.4, -3.5], [-3.5, -4.4], [4.4, 3.5], [3.5, 4.4], [-5, undefined], [2, 0], [5, undefined]]) {
    const g = { total, ...(closingTotal === undefined ? {} : { closingTotal }) }, h = health(g, side), real = closingGradeOf(g);
    assert.equal(h.gradeFlip, side === "call" ? real <= -4 : real >= 4, `${side} ${total} / ${closingTotal}`);
    assert.equal(h.gradeNow, total, "the grade shown is the site grade");
  }
});

await check("the saved daily grades keep the earlier grade beside the new one, only where they differ", () => {
  const grades = { AAA: { total: 4.4, closingTotal: 3.5 }, BBB: { total: 2 }, CCC: { total: -1, closingTotal: 0 } }, off_ = { AAA: { total: 3.5 }, BBB: { total: 2 }, CCC: { total: 0 } };
  const shadow = { v: 1, keys: ["x"], rows: { AAA: [1] } };
  const day = (g, iso, prev = null, sh = null) => appendGradesDaily(prev, g, iso, sh);
  const a = day(grades, "2027-01-06T16:00:00Z", null, shadow).days[0], b = day(off_, "2027-01-06T16:00:00Z", null, shadow).days[0];
  assert.deepEqual(a.earlierTotals, { AAA: 3.5, CCC: 0 }); assert.equal(b.earlierTotals, undefined, "nothing differs, nothing extra");
  for (const s of Object.keys(b.totals)) assert.equal(a.earlierTotals[s] ?? a.totals[s], b.totals[s], "one rule across the change can be rebuilt");
  // Later the day drops its shadow block to save room; the earlier grades stay.
  let file = { days: [a] };
  for (let i = 0; i < 170; i++) file = day(off_, new Date(Date.UTC(2027, 0, 7 + i, 16)).toISOString(), file, shadow);
  assert.equal(file.days[0].date, "2027-01-06"); assert.equal(file.days[0].shadow, undefined); assert.deepEqual(file.days[0].earlierTotals, a.earlierTotals);
  // The next build of the same day replaces them.
  assert.equal(day(off_, "2027-01-06T20:00:00Z", { days: [a] }).days[0].earlierTotals, undefined);
});

console.log(`what-if-numbers-smoke: ${checks} checks passed`);
