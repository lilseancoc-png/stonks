// Offline synthetic smoke test for the rebuilt Top Picks engine. No Yahoo, no
// data/, no AI — builds fake chains and asserts the engine's behaviour + the
// output shapes the UI/serialization depend on. Run: node scripts/picks-smoke.mjs
import { factorCapFor, exposureCapBlock } from "../lib/top-picks-caps.mjs";
import { marketModeBlocks, marketModeForRun, readTopPicksModeDoc, applyTopPicksModeRequest } from "../lib/top-picks-mode.mjs";
import { activeControls, applyOwnerControlsRequest } from "../lib/owner-controls.mjs";
import {
  TICKERS, SECTORS, PICKS_MAX_NEW_PER_FACTOR_RUN, PICKS_CAPS_VERSION,
  buildTopPicks, buildGradesIndex, pickContractForPick, pickVerticalForPick, markOptionToMarket, computeEntryTiming, computeEntrySignal,
  entryPromotionBlocked,
  computeStandardizedMove, computeCapexQualityMetrics,
  computeIvUniverseContext, computeIvCostContribution, computeRegimeOverlay,
  isDominantHighGrossContinuation, regimePrimaryGateClears, compareRegimeCandidates,
  tradingSessionsBetween,
  detectMarketRegime, computeMacroRegime, applyMacroRegimePersistence,
  resolvePickOutcome, gradeTradeCut, buildPicksChanges, buildPicksRoster,
  diffGradesHistory, appendGradesDaily, appendRegimeHistory, applyPickFirstSeen,
  PICKS_MIN_CONVICTION, PICKS_TIER_STRONG, PICKS_TIMING_THRESHOLDS, PICKS_TACTICAL_SIZE_MULT, computeEdgeScale,
  computeFactorTrendHealth, edgeGatedConviction, realizedOptionEdge,
  assessThesisQuality, selectStrategy, buildPickContract, classifyPick, generateAiTheses, applyAiThesisGrade,
  buildMarketRead, macroKindOf, thesisCacheSig, thesisDecisionGuardSig, canReuseThesisCache, thesisInstructionSignature,
  thesisResearchInputSignature, PICKS_MAX_AI_THESES, buildThesisUserMessage,
  buildMacroCalendarAhead, transcriptGuidanceDirection, impliedMoveFromIvCrush, rescaleImpliedMoveEstimate, STRADDLE_SIGMA_RATIO, IMPLIED_MOVE_EST_VERSION,
  buildDcaPlan, DCA_BASE_USD,
  aiSignalsHeadlineSignature, canReuseAiSignals,
  attachIvRanks, computeAtmIvForDte,
  computeImpliedMoveForDate, earningsAnchorMs, repairSummerAmStamps,
  narrativeInputSignature, canReuseNarrativeExtraction,
  decisionNarratives, scannerPayloadIsFresh, quarantineScoringInputs, dropStaleMacroLiveLegs,
  socialSentimentIsCurrent,
  shortInterestIsCurrent,
  earningsSummaryInputSignature,
  earningsSummaryUserMessage,
  buildEarningsTrackerPayload,
  tickerJudgmentInstructionSignature,
  tickerJudgmentSignature,
  applyPickSizing, buildTopPicksPayload,
  canDiff13FFirmSnapshot, findLatestTwo13Fs, mergeForm4TransactionRows,
  asPctPoints, stockQualityGate, computeStreakForTicker, confirmedDailyBars,
  capexCohortYoy, earningsEpsVerdict, yahooEpsRow, repairEpsSurprise,
  freshMajorContractStatus, fiveSessionReturnPct, aiReserveBlocks, ensureTickerCoverage, GRADE_MODEL_VERSION, PICKS_STOCKTWITS_VOTE, PICKS_FLOW_ALL_TRADES, thesisDriverKeys,
  reconcileLevEtfLog, levEtfEntryInUniverse,
  scoreAllTickers, openPickPrecheck, prioritizeAiSlots, structuralVeto, aiGraderCandidates,
  appendGateLog, gateRowMoves, foldGateLog, computeGateStats, GATE_LOG_KEEP_DAYS, GATE_LOG_REPEAT_DAYS,
  PICKS_SINGLES_DEFAULT, PICKS_SINGLE_MAX_COST, PICKS_STRUCTURE_POLICY_VERSION, singleContractCost, rankVerticalPickContracts,
} from "./build.mjs";
import { PICKS_MIN_DTE } from "../lib/top-picks-config.mjs";
// Single options by default (2026-11-07) changes which structures some checks
// expect. `npm run test:picks` runs this file twice: once as shipped and once
// with PICKS_SINGLES_DEFAULT=0 (the earlier engine mix).
const SD = PICKS_SINGLES_DEFAULT;
console.log(`Structure policy: ${SD ? `singles by default (${PICKS_STRUCTURE_POLICY_VERSION}, cap $${PICKS_SINGLE_MAX_COST})` : "earlier engine mix (PICKS_SINGLES_DEFAULT=0)"}`);
import { buildFlowExplanation } from "../lib/flow-explanation.mjs";
import { legacyFlowVote } from "../lib/flow-direction.mjs";
import { computeGexSummary } from "../lib/gex.mjs";
import { spawnSync } from "node:child_process";
import { expiryCloseEpochSec, yearsToExpiry } from "../lib/greeks.mjs";

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log("  ✗ " + name); } };

const dayMs = 86400000;
const nowSec = Math.floor(Date.now() / 1000);
const exp30 = (Math.floor((Date.now() + 32 * dayMs) / dayMs)) * 86400; // ~32 DTE, UTC midnight
const etTodayParts = Object.fromEntries(
  new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date()).map((part) => [part.type, part.value]),
);
const etTodayUtcMs = Date.UTC(
  Number(etTodayParts.year),
  Number(etTodayParts.month) - 1,
  Number(etTodayParts.day),
);
const inEtDays = (days) => new Date(etTodayUtcMs + days * dayMs).toISOString().slice(0, 10);
const inEtSessions = (sessions) => {
  const today = inEtDays(0);
  for (let days = 1; days <= 20; days++) {
    const candidate = inEtDays(days);
    if (tradingSessionsBetween(today, candidate) >= sessions) return candidate;
  }
  throw new Error(`could not locate ${sessions} future trading sessions`);
};

// Build an option chain around spot with a delta-friendly strike ladder.
function mkChain(spot, ivCall = 0.4, ivPut = 0.42) {
  const c = [], p = [];
  for (let k = 0.80; k <= 1.20; k += 0.025) {
    const strike = Math.round(spot * k);
    const mid = Math.max(0.5, spot * 0.04 * (1.2 - Math.abs(1 - k)));
    c.push({ s: strike, b: mid * 0.98, a: mid * 1.02, l: mid, iv: ivCall, oi: 800, v: 200 });
    p.push({ s: strike, b: mid * 0.98, a: mid * 1.02, l: mid, iv: ivPut, oi: 800, v: 200 });
  }
  return { [String(exp30)]: { c, p } };
}

// Daily bars: `trend` is per-bar % drift; optional shock on the last CONFIRMED
// bar (index n-2; computeEntryTiming drops the in-progress last bar).
function mkBars(spot, n, trend, lastShockPct = 0) {
  const bars = [];
  let px = spot / (1 + trend * n);
  for (let i = 0; i < n; i++) {
    // Small alternating noise keeps synthetic RSI/MACD realistic. A perfectly
    // monotonic fixture produces RSI 100/0 and correctly trips entry-v2's
    // catastrophic exhaustion guard, which is not what most smoke rows test.
    const wiggleAmp = Math.max(0.003, Math.abs(trend) * 2);
    const wiggle = i % 2 === 0 ? wiggleAmp : -wiggleAmp;
    px = px * (1 + trend + wiggle);
    const close = i === n - 2 && lastShockPct ? px * (1 + lastShockPct / 100) : px;
    bars.push({
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      o: close * (1 - (trend + wiggle) / 2),
      c: close, h: close * 1.01, l: close * 0.99,
      v: i === n - 2 && lastShockPct ? 2_000_000 : 1_000_000 + (i % 5) * 20_000,
    });
  }
  return bars;
}

function mkPathBars(spot, tailMoves, tailVol = []) {
  const confirmedN = 44;
  const closes = [];
  const vols = [];
  let px = 100;
  const baseN = Math.max(1, confirmedN - tailMoves.length);
  for (let i = 0; i < baseN; i++) {
    px *= 1 + (i % 2 === 0 ? 0.003 : -0.003);
    closes.push(px); vols.push(1_000_000);
  }
  for (let i = 0; i < tailMoves.length; i++) {
    px *= 1 + tailMoves[i];
    closes.push(px); vols.push(1_000_000 * (tailVol[i] ?? 1));
  }
  const scale = spot / closes[closes.length - 1];
  const bars = closes.map((c, i) => {
    const close = c * scale;
    return {
      date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
      o: close, c: close, h: close * 1.01, l: close * 0.99, v: vols[i],
    };
  });
  const last = bars[bars.length - 1];
  bars.push({ ...last, date: "2026-02-20" }); // in-progress bar, deliberately dropped
  return bars;
}

function mkHealthyPullbackBars(spot) {
  // 10% impulse, orderly ~45% retracement on light volume, then a directional
  // turn on 1.6x volume. The recent pullback low leaves a real >=1.5:1 plan
  // back to prior resistance — the v2 model's intended Go fixture.
  return mkPathBars(
    spot,
    [0.02, 0.02, 0.02, 0.02, 0.02, -0.02, -0.02, -0.02, 0.015],
    [1, 1, 1, 1, 1, 0.72, 0.70, 0.68, 1.6],
  );
}

function mkSoftExtensionBars(spot) {
  return mkPathBars(spot, [0.01, 0.01, 0.01, 0.01, 0.01, 0.01], [1, 1, 1, 1, 1, 1.4]);
}

function mkPayoffReadyWaitBars(spot, extended = false) {
  // A small turn off a nearby pullback low leaves structure and payoff valid,
  // but lacks momentum confirmation. The extended variant uses a larger prior
  // impulse so it remains 4–8% above SMA20 after the reset.
  return extended
    ? mkPathBars(spot, [0.03, 0.03, 0.03, 0.03, 0.03, -0.025, -0.025, 0.005], [1, 1, 1, 1, 1, 0.72, 0.70, 1])
    : mkPathBars(spot, [0.02, 0.02, 0.02, 0.02, 0.02, -0.02, -0.02, -0.02, 0.005], [1, 1, 1, 1, 1, 0.72, 0.70, 0.68, 1]);
}

function mkExhaustionBars(spot) {
  return mkPathBars(spot, [0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03], [1, 1, 1, 1, 1, 1.3, 1.6, 2]);
}

// Long, low-noise history plus one confirmed shock. The final row is always an
// in-progress bar and must not affect standardized-move or timing decisions.
function mkStandardizedBars({ shock = 0.10, shockVolume = 3, inProgressShock = 0 } = {}) {
  const bars = [];
  let px = 100;
  const noise = [0.002, -0.0015, 0.001, -0.002, 0.0015, -0.0005];
  for (let i = 0; i < 79; i++) {
    px *= 1 + noise[i % noise.length];
    bars.push({
      date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      o: px, c: px, h: px * 1.006, l: px * 0.994,
      v: 1_000_000 * (1 + ((i % 5) - 2) * 0.04),
    });
  }
  px *= 1 + shock;
  bars.push({
    date: "2025-04-01", o: px / (1 + shock), c: px,
    h: px * 1.006, l: px * 0.994, v: 1_000_000 * shockVolume,
  });
  const live = px * (1 + inProgressShock);
  bars.push({
    date: "2025-04-02", o: px, c: live,
    h: Math.max(px, live) * 1.006, l: Math.min(px, live) * 0.994,
    v: inProgressShock ? 20_000_000 : 1_000_000,
  });
  return bars;
}

function mkMixedHorizonBars() {
  const bars = [];
  let px = 100;
  for (let i = 0; i < 100; i++) {
    const move = i < 80 ? (i % 2 ? 0.001 : -0.001) : i < 95 ? 0.015 : -0.01;
    px *= 1 + move;
    bars.push({
      date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
      o: px, c: px, h: px * 1.005, l: px * 0.995,
      v: i === 99 ? 3_000_000 : 1_000_000 * (1 + ((i % 5) - 2) * 0.04),
    });
  }
  bars.push({ ...bars[bars.length - 1], date: "2025-05-01" });
  return bars;
}

function mkOppositeVolumeExtremeBars() {
  const bars = mkStandardizedBars({ shock: 0.10, shockVolume: 1 });
  bars.pop();
  const prior = bars[bars.length - 1];
  const close = prior.c * 0.995;
  bars.push({
    date: "2025-04-02", o: prior.c, c: close,
    h: prior.c * 1.006, l: close * 0.994, v: 3_000_000,
  });
  bars.push({ ...bars[bars.length - 1], date: "2025-04-03" });
  return bars;
}

function mkWrongSideInvalidationBars(side) {
  const isCall = side === "call";
  const base = isCall ? 99.5 : 100.5;
  const closes = Array.from({ length: 43 }, (_, i) => base * (1 + (i % 2 ? 0.0002 : -0.0002)));
  closes.push(...(isCall ? [98.6, 99] : [101.4, 101]));
  const bars = closes.map((c, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    o: c, c, h: c * 1.006, l: c * 0.994,
    v: i === closes.length - 1 ? 1_600_000 : 1_000_000,
  }));
  bars.push({ ...bars[bars.length - 1], date: "2025-03-01" });
  return bars;
}

// A deliberately attractive payoff with its nearest real stop 2+ ATR away.
// Before the structure.clear prerequisite was explicit, this could incorrectly
// reach GO through setup + momentum even though the invalidation was too wide.
function mkUnclearStructureBars() {
  const pre = Array.from({ length: 25 }, (_, i) => 110 * (1 + (i % 2 ? 0.001 : -0.001)));
  const tail = [116, 116, 116, 116, 116, 100, 104, 108, 112, 116, 120, 119, 118, 117, 116, 115, 114, 113, 112, 113];
  const bars = [...pre, ...tail].map((c, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    o: c, c, h: c * 1.001, l: c * 0.999, v: 1_000_000,
  }));
  const off = pre.length;
  bars[off].h = 150; // old resistance leaves payoff attractive
  for (let j = 15; j <= 18; j++) bars[off + j].l = 100 + (j - 15);
  for (let j = 16; j <= 18; j++) bars[off + j].v = 700_000; // healthy dry pullback
  bars[bars.length - 1].v = 2_000_000; // directional turn confirmation
  bars.push({ ...bars[bars.length - 1], date: "2025-03-01" });
  return bars;
}

function mkTicker(over = {}) {
  const spot = over.spot ?? 100;
  return {
    spot,
    chains: over.chains ?? mkChain(spot),
    fundamentals: {
      sector: over.sector ?? "Software",
      trailingPE: 25, earningsGrowthYoy: 15, revenueGrowthYoy: 12,
      targetMeanPrice: spot * 1.15, numberOfAnalystOpinions: 12,
      analystRevisions: { upgrades: 3, downgrades: 0 },
      freeCashFlow: 1e9, netMarginHistory: [{ value: 18 }, { value: 19 }, { value: 20 }],
      fiftyTwoWeekHigh: spot * 1.4, fiftyTwoWeekLow: spot * 0.7,
      shortPercentOfFloat: 4, nextEarningsDate: inEtDays(60),
      growthEstimateCurY: 18,
      ...(over.fundamentals || {}),
    },
    technicals: {
      rsi: 58, rsi5d: 54, macd: { hist: 0.4, line: 1.0, signal: 0.6 },
      volume: { rvol: 1.4, priceMove1dPct: 0.8 },
      sr: { s20: spot * 0.95, r20: spot * 1.05, s50: spot * 0.9, r50: spot * 1.1, s100: spot * 0.85, r100: spot * 1.2 },
      sma: { sma20: spot * 0.99, sma50: spot * 0.95, sma100: spot * 0.9 },
      chartPattern: { pattern: "Bull Flag", stage: "confirmed" }, volRegime: { rv30Pctile: 40 },
      ...(over.technicals || {}),
    },
    news: { sentiment: over.sentiment ?? "bullish" },
    social: "social" in over ? over.social : { msgCount24h: 50, bullishPct: 60, bearishPct: 20 },
    ivRank: { pctile: over.ivPctile ?? 45, n: 60 },
    _bars: over._bars ?? mkHealthyPullbackBars(spot),
    aiSignals: { guidance: { direction: "inline" }, majorContract: null },
    catalysts: [],
  };
}

// --- universe -------------------------------------------------------------
const chains = {
  BULLA: mkTicker({ spot: 120, sector: "Software" }),
  BULLB: mkTicker({ spot: 80, sector: "Semis" }),
  KNIFE: mkTicker({ spot: 50, sector: "Banks", _bars: mkBars(50, 40, 0.003, -8) }), // -8% last bar
  BEAR: mkTicker({ spot: 200, sector: "Energy", sentiment: "bearish",
    fundamentals: { earningsGrowthYoy: -30, revenueGrowthYoy: -22, analystRevisions: { upgrades: 0, downgrades: 4 }, targetMeanPrice: 170, numberOfAnalystOpinions: 10, sector: "Energy", nextEarningsDate: inEtDays(60) },
    technicals: { rsi: 38, rsi5d: 44, macd: { hist: -0.5, line: -1, signal: -0.4 }, volume: { rvol: 1.5, priceMove1dPct: -1.2 }, sr: { s20: 190, r20: 210, s100: 180, r100: 230 }, sma: { sma20: 210, sma50: 220, sma100: 230 }, chartPattern: { pattern: "Double Top", stage: "confirmed" }, volRegime: { rv30Pctile: 55 } },
    _bars: mkBars(200, 40, -0.003) }),
  MEH: mkTicker({ spot: 30, sector: "Pharma", sentiment: "neutral",
    fundamentals: { earningsGrowthYoy: 2, revenueGrowthYoy: 1, analystRevisions: {}, targetMeanPrice: 31, numberOfAnalystOpinions: 6, sector: "Pharma", nextEarningsDate: inEtDays(60), netMarginHistory: [{ value: 10 }, { value: 10 }] },
    technicals: { rsi: 50, rsi5d: 50, macd: { hist: 0, line: 0, signal: 0 }, volume: { rvol: 1.0 }, sr: {}, sma: { sma20: 30, sma50: 30, sma100: 30 }, chartPattern: null, volRegime: { rv30Pctile: 50 } } }),
  SPY: mkTicker({ spot: 500, sector: "ETF" }),
};

// The live build must score volatility from the history map after today's ATM
// IV has been upserted. A disk-only read here would lag one session and could
// select a debit structure while premium has already become rich (or vice
// versa).
const freshIvChains = { LIVE: {} };
await attachIvRanks(freshIvChains, new Map([
  ["LIVE", {
    _sampledThisRun: true,
    entries: [
      ...Array.from({ length: 9 }, (_, index) => ({ date: `2026-07-${String(index + 1).padStart(2, "0")}`, iv: 0.2 })),
      { date: inEtDays(0), iv: 0.8 },
    ],
  }],
]));
ok("IV rank: current in-memory ATM IV drives scoring", freshIvChains.LIVE.ivRank?.iv === 0.8);
ok("IV rank: current volatility shock ranks as rich", freshIvChains.LIVE.ivRank?.pctile >= 90);
const staleIvChains = { STALE: {} };
await attachIvRanks(staleIvChains, new Map([
  ["STALE", {
    entries: Array.from({ length: 10 }, (_, index) => ({
      date: `2026-06-${String(index + 1).padStart(2, "0")}`,
      iv: 0.2 + index / 100,
    })),
  }],
]));
ok("IV rank: stale last sample is excluded from live scoring", staleIvChains.STALE.ivRank == null);
const surfaceIvChains = { SURF: {} };
await attachIvRanks(surfaceIvChains, new Map([[
  "SURF",
  {
    _sampledThisRun: true,
    entries: [
      ...Array.from({ length: 60 }, (_, index) => ({
        date: inEtDays(index - 60), iv: 0.30 + (index % 7) * 0.005,
        t: 0.01 + (index % 5) * 0.002,
        s: 0.02 + (index % 6) * 0.003,
      })),
      { date: inEtDays(0), iv: 0.40, t: -0.08, s: 0.14 },
    ],
  },
]]));
ok("IV surface: existing Quant term/skew observations are threaded into Top Picks after the history floor",
  surfaceIvChains.SURF.ivSurface?.termSlope === -0.08
    && surfaceIvChains.SURF.ivSurface?.skew25 === 0.14
    && surfaceIvChains.SURF.ivSurface.termZ < -1.5
    && surfaceIvChains.SURF.ivSurface.skewZ > 1.5);
const zIvChains = { ZIV: {} };
await attachIvRanks(zIvChains, new Map([["ZIV", {
  _sampledThisRun: true,
  entries: [
    ...Array.from({ length: 24 }, (_, index) => ({ date: inEtDays(index - 24), iv: 0.30 })),
    { date: inEtDays(0), iv: 0.60 },
  ],
}]]));
ok("IV z: current print is excluded from the baseline mean",
  Math.abs((zIvChains.ZIV.ivRank?.mean ?? 0) - 0.3) < 1e-6 && zIvChains.ZIV.ivRank.z > 2);
const ivReferenceDate = "2026-07-31";
const ivUniverseFixture = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
  `IV${index}`,
  { spot: 100, chains: mkChain(100), ivRank: { pctile: 5 + index * 8, n: 60, asOf: ivReferenceDate } },
]));
ivUniverseFixture.STALE = { spot: 100, chains: mkChain(100), ivRank: { pctile: 99, n: 60, asOf: "2026-07-30" } };
const ivUniverse = computeIvUniverseContext(ivUniverseFixture, { asOfDate: ivReferenceDate });
ok("IV cost: fresh adequately sampled universe activates cross-sectional standardization",
  ivUniverse.ready === true && ivUniverse.n === 12 && ivUniverse.stdPctile > 0 && ivUniverse.asOf === ivReferenceDate);
const ivRich = computeIvCostContribution(
  {
    ivRank: { pctile: 95, n: 60, z: 1.2, iv: 0.42, asOf: ivReferenceDate },
    ivSurface: { termSlope: -0.05, termZ: -2, asOf: ivReferenceDate },
  },
  ivUniverse,
);
const ivCheap = computeIvCostContribution({ ivRank: { pctile: 5, n: 60, asOf: ivReferenceDate } }, ivUniverse);
ok("IV cost: shared IV rule — Rich costs 2, Cheap earns 1, bounded and direction agnostic",
  ivRich.coreContribution === -2 && ivRich.contribution === -2 && ivRich.band === "very-rich"
    && ivCheap.coreContribution === 1 && ivCheap.contribution === 1 && ivCheap.band === "cheap"
    && ivRich.method === "2026-10-iv-rule");
const ivBelowRealized = computeIvCostContribution({
  ivRank: { pctile: 95, n: 60, iv: 0.30, asOf: ivReferenceDate },
  technicals: { volRegime: { rv30: 0.40 } },
}, ivUniverse);
const ivRichAboveRealized = computeIvCostContribution({
  ivRank: { pctile: 85, n: 60, iv: 0.50, asOf: ivReferenceDate },
  technicals: { volRegime: { rv30: 0.40 } },
}, ivUniverse);
const ivMid = computeIvCostContribution({ ivRank: { pctile: 65, n: 60, iv: 0.5, asOf: ivReferenceDate } }, ivUniverse);
ok("IV cost: a high percentile with IV at or below realized vol is Normal (no points)",
  ivBelowRealized.band === "normal" && ivBelowRealized.coreContribution === 0 && ivBelowRealized.ivOverRv === false);
ok("IV cost: 80th+ percentile with IV above realized vol is Rich (-2); the 65th is Normal",
  ivRichAboveRealized.band === "rich" && ivRichAboveRealized.coreContribution === -2 && ivRichAboveRealized.ivOverRv === true
    && ivMid.band === "normal" && ivMid.coreContribution === 0);
ok("IV cost: own-history value/z and rank/surface provenance ship alongside the band",
  ivRich.ownZ === 1.2 && ivRich.currentIv === 0.42
    && ivRich.rankAsOf === ivReferenceDate && ivRich.surfaceAsOf === ivReferenceDate
    && ivRich.universeAsOf === ivReferenceDate);
ok("IV cost: a rank outside the selected snapshot cannot vote",
  computeIvCostContribution({ ivRank: { pctile: 95, n: 60, asOf: "2026-07-30" } }, ivUniverse) == null);
const ivStaleSurface = computeIvCostContribution({
  ivRank: { pctile: 95, n: 60, asOf: ivReferenceDate },
  ivSurface: { termSlope: -0.08, termZ: -3, asOf: "2026-07-30" },
}, ivUniverse);
ok("IV cost: stale surface provenance ships but cannot apply a term penalty",
  ivStaleSurface.surfaceAsOf === "2026-07-30" && ivStaleSurface.surfaceFresh === false
    && ivStaleSurface.termZ == null && ivStaleSurface.termSlope == null && ivStaleSurface.termPenalty === 0);
const ivThin = computeIvCostContribution({ ivRank: { pctile: 99, n: 60 } }, { ready: false, n: 4 });
ok("IV cost: the band reads the name's own history, so a thin universe no longer zeroes it",
  ivThin.coreContribution === -2 && ivThin.band === "very-rich");
const ivMacroExplained = computeIvCostContribution(
  {
    ivRank: { pctile: 95, n: 60, asOf: ivReferenceDate },
    ivSurface: { termSlope: -0.05, termZ: -2, asOf: ivReferenceDate },
  },
  ivUniverse,
  { eventRisk: { active: true } },
);
ok("IV cost: unexplained front-IV inversion is capped, scheduled macro risk owns explained inversion",
  ivRich.termPenalty === -0.5 && ivMacroExplained.termPenalty === 0 && ivMacroExplained.termExplained === true);
const validAtmIv = computeAtmIvForDte({ spot: 100, chains: mkChain(100, 0.35, 0.37) }, 30);
ok("IV sample: live two-sided quotes produce decision-grade ATM IV",
  validAtmIv != null && validAtmIv >= 0.35 && validAtmIv <= 0.37);
const placeholderChain = mkChain(100, 0.00001, 0.00001);
for (const row of Object.values(placeholderChain)) {
  for (const contract of [...row.c, ...row.p]) { contract.b = 0; contract.a = 0; }
}
ok("IV sample: zero-quote Yahoo placeholders are rejected",
  computeAtmIvForDte({ spot: 100, chains: placeholderChain }, 30) == null);
// 2026-12-13: a call quote at ten times its put's IV averaged
// into a false 30-day spike; an expiry whose ATM call and put disagree by more
// than ATM_IV_SIDE_MAX_RATIO is left out, and a normal skew is not.
const badSideChain = mkChain(100, 0.41, 0.41);
for (const row of Object.values(badSideChain)) for (const contract of row.c) if (contract.s === 100) contract.iv = 4.18;
ok("IV sample: an expiry whose ATM call and put disagree far is left out",
  computeAtmIvForDte({ spot: 100, chains: badSideChain }, 30) == null);
// With a second, clean expiry the bad one drops and the read comes from the
// clean one alone (not averaged toward the bad quote).
const mixedChain = { ...mkChain(100, 0.41, 0.41) };
for (const row of Object.values(mixedChain)) for (const contract of row.c) if (contract.s === 100) contract.iv = 4.18;
const exp45 = exp30 + 15 * 86400;
mixedChain[String(exp45)] = Object.values(mkChain(100, 0.44, 0.44))[0];
const mixedIv = computeAtmIvForDte({ spot: 100, chains: mixedChain }, 30);
ok("IV sample: the bad expiry drops and the clean one alone sets the read",
  mixedIv != null && Math.abs(mixedIv - 0.44) < 0.001);
ok("IV sample: an ordinary put skew still averages",
  Math.abs(computeAtmIvForDte({ spot: 100, chains: mkChain(100, 0.3, 0.42) }, 30) - 0.36) < 0.001);
const flowNote = buildFlowExplanation({
  symbol: "TEST", side: "call", strike: 110, dte: 5,
  vol: 12_000, oi: 3_000, deltaVol: 4_500, tape: "ask",
  iv: 0.55, premium: 2_400_000, otmPct: 0.1,
}, 100);
ok("flow explanation: current mechanical metrics are rendered exactly",
  flowNote.includes("12,000") && flowNote.includes("3,000") &&
  flowNote.includes("4,500") && flowNote.includes("55%") && flowNote.includes("$2.4M"));
ok("flow explanation: no unsupported catalyst or trade direction is invented",
  flowNote.includes("not the trader's motive or a confirmed stock direction") &&
  !/earnings|contract win|news catalyst/i.test(flowNote));
const thinFlowNote = buildFlowExplanation({ symbol: "TEST", side: "put", tape: "mid" });
ok("flow explanation: missing metrics stay unknown instead of becoming zero",
  thinFlowNote.includes("context is incomplete") && !/0 contracts|0% implied|\$0/.test(thinFlowNote));

const earningsSig = earningsSummaryInputSignature("reports=5; beat=4; miss=1", "gemini-test");
ok("earnings summary cache: exact evidence and model produce a stable signature",
  earningsSig === earningsSummaryInputSignature("reports=5; beat=4; miss=1", "gemini-test"));
ok("earnings summary cache: changed evidence invalidates immediately",
  earningsSig !== earningsSummaryInputSignature("reports=6; beat=5; miss=1", "gemini-test"));
ok("earnings summary cache: a model change invalidates immediately",
  earningsSig !== earningsSummaryInputSignature("reports=5; beat=4; miss=1", "gemini-next"));
const earningsStore = {
  tickers: {
    AAPL: {
      events: Array.from({ length: 5 }, (_, index) => ({
        date: `2025-10-0${index + 1}`,
        epsActual: 1.2,
        epsEstimate: 1,
        surprisePct: 20,
        movePct: 0.02,
      })),
    },
  },
};
const earningsChains = {
  AAPL: {
    fundamentals: {
      name: "Apple",
      financialCurrency: "USD",
      revenueHistory: [{ date: "2025-09-30", value: 102466000000 }],
    },
  },
};
const priorGeminiKey = process.env.GEMINI_API_KEY;
delete process.env.GEMINI_API_KEY;
ok("ticker universe: WDC is tracked as Storage", TICKERS.includes("WDC") && SECTORS.WDC === "Storage");
const earningsBaseline = await buildEarningsTrackerPayload(earningsStore, earningsChains, "2026-07-31T15:00:00.000Z");
const earningsSeason = earningsBaseline.seasons[0];
ok("earnings tracker: reported revenue is matched from the fiscal-quarter actual",
  earningsSeason.rows.every((row) => row.revenueActual === 102466000000 && row.revenueCurrency === "USD"));
const recentDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
const recentEarnings = await buildEarningsTrackerPayload(
  { tickers: { WDC: { events: [{ date: recentDate, epsActual: 1.6, epsEstimate: 1.5, surprisePct: 6.67, movePct: 0.04 }] } } },
  { WDC: { fundamentals: { name: "Western Digital", financialCurrency: "USD" } } },
  new Date().toISOString(),
);
ok("earnings tracker: recently reported contains today's resolved WDC print",
  recentEarnings.recentlyReported.length === 1 && recentEarnings.recentlyReported[0].sym === "WDC" && recentEarnings.recentlyReported[0].daysSince === 0);
const prunedEarnings = await buildEarningsTrackerPayload(
  { tickers: {
    WDC: { events: [{ date: recentDate, epsActual: 1.6, epsEstimate: 1.5, surprisePct: 6.67, movePct: 0.04 }] },
    NET: { events: [{ date: recentDate, epsActual: 0.9, epsEstimate: 0.8, surprisePct: 12.5, movePct: -0.05 }] },
  } },
  { WDC: { fundamentals: { name: "Western Digital", financialCurrency: "USD" } } },
  new Date().toISOString(),
);
ok("earnings tracker: names that left TICKERS stay out of the scoreboard",
  !TICKERS.includes("NET") && prunedEarnings.recentlyReported.every((r) => r.sym !== "NET")
  && prunedEarnings.seasons.every((season) => season.rows.every((r) => r.sym !== "NET")));
const cachedEarningsAi = {
  seasonKey: earningsSeason.key,
  inputSig: earningsSummaryInputSignature(
    earningsSummaryUserMessage(earningsSeason, earningsBaseline.universe),
  ),
  summary: "Exact cached season read",
  headline: "Cached",
};
const earningsReused = await buildEarningsTrackerPayload(
  earningsStore,
  earningsChains,
  "2026-07-31T16:00:00.000Z",
  { ai: cachedEarningsAi },
);
ok("earnings summary cache: an exact prior read is reused on a keyless build",
  earningsReused.ai === cachedEarningsAi);
const changedEarningsStore = structuredClone(earningsStore);
changedEarningsStore.tickers.AAPL.events.push({
  date: "2025-10-06", epsActual: 0.8, epsEstimate: 1, surprisePct: -20, movePct: -0.03,
});
const earningsInvalidated = await buildEarningsTrackerPayload(
  changedEarningsStore,
  earningsChains,
  "2026-07-31T17:00:00.000Z",
  { ai: cachedEarningsAi },
);
ok("earnings summary cache: changed scoreboard ships without stale keyless prose",
  earningsInvalidated.ai == null);
if (priorGeminiKey == null) delete process.env.GEMINI_API_KEY;
else process.env.GEMINI_API_KEY = priorGeminiKey;

const narrativeSig = narrativeInputSignature("exact evidence payload", "gemini-test");
const narrativeNow = Date.parse("2026-07-31T15:00:00.000Z");
const narrativePrior = {
  aiInputSig: narrativeSig,
  aiGeneratedAtIso: "2026-07-31T12:00:00.000Z",
  narratives: [{ name: "AI infrastructure", stale: false }],
};
ok("narrative cache: exact input reuses a recent extraction",
  canReuseNarrativeExtraction(narrativePrior, narrativeSig, narrativeNow, 6 * 3600000));
ok("narrative cache: evidence change invalidates immediately",
  !canReuseNarrativeExtraction(narrativePrior, narrativeInputSignature("changed evidence", "gemini-test"), narrativeNow, 6 * 3600000));
ok("narrative cache: stale fallback never becomes a cache hit",
  !canReuseNarrativeExtraction({ ...narrativePrior, narratives: [{ name: "old", stale: true }] }, narrativeSig, narrativeNow, 6 * 3600000));
ok("narrative cache: age cap forces a periodic refresh",
  !canReuseNarrativeExtraction(narrativePrior, narrativeSig, narrativeNow + 7 * 3600000, 6 * 3600000));
ok("freshness quarantine: stale narratives cannot vote in grades",
  decisionNarratives([{ name: "fresh" }, { name: "old", stale: true }]).map((row) => row.name).join(",") === "fresh");
const scannerNow = Date.parse("2026-07-31T15:00:00.000Z");
ok("freshness quarantine: current same-day scanner payload is eligible",
  scannerPayloadIsFresh({ scannedAt: "2026-07-31T14:15:00.000Z" }, 90 * 60000, scannerNow));
ok("freshness quarantine: old scanner payload cannot vote",
  !scannerPayloadIsFresh({ scannedAt: "2026-07-31T12:00:00.000Z" }, 90 * 60000, scannerNow));
ok("freshness quarantine: prior-session payload cannot vote after midnight ET",
  !scannerPayloadIsFresh({ scannedAt: "2026-07-30T20:00:00.000Z" }, 24 * 3600000, scannerNow));
ok("freshness quarantine: stale social sentiment cannot vote",
  !socialSentimentIsCurrent({ msgCount24h: 100, bullishPct: 90, stale: true }));
ok("freshness quarantine: current social sentiment remains eligible",
  socialSentimentIsCurrent({ msgCount24h: 100, bullishPct: 60, stale: false }));
ok("freshness quarantine: current FINRA settlement remains eligible",
  shortInterestIsCurrent("2026-07-15", Date.parse("2026-07-31T15:00:00.000Z")));
ok("freshness quarantine: old FINRA settlement cannot vote",
  !shortInterestIsCurrent("2026-05-01", Date.parse("2026-07-31T15:00:00.000Z")));
const scoringNow = Date.parse("2026-07-31T20:00:00.000Z");
const scoringSameDay = quarantineScoringInputs({
  unusual: { scannedAt: "2026-07-31T14:15:00.000Z" },
  volumeFlags: { scannedAt: "2026-07-31T14:15:00.000Z" },
  oiTracker: { scannedAt: "2026-07-31T12:30:00.000Z" },
  flowLog: { entries: [{ symbol: "NVDA" }] },
  narratives: [{ name: "fresh" }, { name: "old", stale: true }],
  nowMs: scoringNow,
});
ok("scoring quarantine: same-ET-day scans several hours old still score",
  scoringSameDay.unusual && scoringSameDay.volumeFlags && scoringSameDay.oiTracker && scoringSameDay.flowLog);
ok("scoring quarantine: stale narratives are stripped", scoringSameDay.staleNarratives === 1 && scoringSameDay.narratives.length === 1);
const scoringPriorDay = quarantineScoringInputs({
  unusual: { scannedAt: "2026-07-30T20:00:00.000Z" },
  flowLog: { entries: [{ symbol: "NVDA" }] },
  nowMs: scoringNow,
});
ok("scoring quarantine: prior-day unusual drops flowLog too",
  !scoringPriorDay.unusual && scoringPriorDay.dropped.includes("unusual") && scoringPriorDay.dropped.includes("flowLog") && !scoringPriorDay.flowLog);
ok("macro live legs: prior-day asOf is dropped",
  dropStaleMacroLiveLegs({ asOf: "2026-07-30T20:00:00.000Z", vix: { last: 18 } }, scoringNow).dropped === true
  && dropStaleMacroLiveLegs({ asOf: "2026-07-30T20:00:00.000Z", vix: { last: 18 } }, scoringNow).macro.vix == null);
ok("macro live legs: missing asOf is left in place",
  dropStaleMacroLiveLegs({ vix: { last: 18 } }, scoringNow).dropped === false);

// --- 1. grades index ------------------------------------------------------
const grades = buildGradesIndex(chains, [], null, null, null, null, {});
ok("grades: every ticker graded", Object.keys(grades).length === Object.keys(chains).length);
ok("grades: BULLA is a call (positive total)", grades.BULLA.total > 0 && grades.BULLA.side === "call");
ok("grades: BEAR is a put (negative total)", grades.BEAR.total < 0 && grades.BEAR.side === "put");
ok("grades: pillars present w/ signals", grades.BULLA.pillars.fundamentals.signals.length > 0 && grades.BULLA.pillars.technicals.signals.length > 0);
ok("grades: timing pillar has state", !!grades.BULLA.pillars.timing.state);
ok("grades: timing is execution-only (not folded into conviction)", grades.BULLA.pillars.timing.executionOnly === true);
ok("grades: ivCost pillar present", grades.BULLA.pillars.ivCost && grades.BULLA.pillars.ivCost.signals.length === 1);
ok("model epoch: grades metadata stamps the new decision era",
  grades.modelEpoch === "2026-08-08.top-picks-v3" && grades.entryTimingVersion === 5);
const capexAsOfIso = "2026-08-08T16:00:00.000Z";
const capexDates = ["2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30"];
const capexRows = (values, dates = capexDates) => dates.map((date, index) => ({ date, value: values[index] }));
const unsupportedCapexFund = {
  revenue: 400, operatingCashFlow: 160,
  revenueHistory: capexRows([100, 100, 100, 100, 100, 100]),
  capexHistory: capexRows([5, 5, 5, 5, 5, 12]),
  operatingCashFlowHistory: capexRows([40, 40, 40, 40, 40, 40]),
  fcfHistory: capexRows([30, 30, 30, 30, 30, 15]),
  capitalAllocation: { capexTtm: 27 },
};
const unsupportedCapex = computeCapexQualityMetrics(unsupportedCapexFund, { asOfIso: capexAsOfIso });
ok("CapEx quality: sequential/YoY intensity, own history and honest confirmation fields are auditable",
  unsupportedCapex.available && unsupportedCapex.basis === "sales" && unsupportedCapex.acceleration
    && unsupportedCapex.sales.currentDate === "2026-06-30"
    && unsupportedCapex.sales.yoyPriorDate === "2025-06-30"
    && unsupportedCapex.sales.historyEligible === true
    && unsupportedCapex.sales.sequentialDeltaPp >= 6
    && unsupportedCapex.sales.yoyDeltaPp >= 6
    && unsupportedCapex.confirmations.managementRevenueGuidance == null
    && unsupportedCapex.confirmations.backlogGrowth == null
    && unsupportedCapex.confirmations.roicTrend == null);
const capexUnsupportedGrade = buildGradesIndex({ CAPX: mkTicker({ fundamentals: unsupportedCapexFund }) }, [], null, null, null, null, { builtAtIso: capexAsOfIso }).CAPX;
const capexUnsupportedSignal = capexUnsupportedGrade.pillars.fundamentals.signals.find((s) => s.key === "capexQuality");
ok("CapEx quality: material above-history acceleration without growth/cash confirmation is negative",
  capexUnsupportedSignal?.score < 0 && /without verified/.test(capexUnsupportedSignal.note || ""));
const supportedCapexFund = {
  ...unsupportedCapexFund,
  revenueEstimateCurY: 460,
  revenueGrowthYoy: 8,
  fcfHistory: capexRows([20, 20, 20, 20, 20, 30]),
};
const capexSupportedGrade = buildGradesIndex({ CAPG: mkTicker({ fundamentals: supportedCapexFund }) }, [], null, null, null, null, { builtAtIso: capexAsOfIso }).CAPG;
const capexSupportedSignal = capexSupportedGrade.pillars.fundamentals.signals.find((s) => s.key === "capexQuality");
ok("CapEx quality: supported acceleration is only modestly positive when revenue and FCF conversion both improve",
  capexSupportedSignal?.score === 0.5);
const staleCapexDates = ["2019-03-31", "2019-06-30", "2019-09-30", "2019-12-31", "2020-03-31", "2020-06-30"];
const staleCapex = computeCapexQualityMetrics({
  ...unsupportedCapexFund,
  revenueHistory: capexRows([100, 100, 100, 100, 100, 100], staleCapexDates),
  capexHistory: capexRows([5, 5, 5, 5, 5, 12], staleCapexDates),
  operatingCashFlowHistory: capexRows([40, 40, 40, 40, 40, 40], staleCapexDates),
  fcfHistory: capexRows([30, 30, 30, 30, 30, 15], staleCapexDates),
}, { asOfIso: capexAsOfIso });
ok("CapEx quality: a deep but stale history retains its dates and cannot vote",
  staleCapex.available === false && staleCapex.acceleration === false
    && staleCapex.availabilityReason === "history-stale"
    && staleCapex.sales.currentDate === "2020-06-30" && staleCapex.sales.fresh === false);
const thinCapex = computeCapexQualityMetrics({
  revenue: 400,
  revenueHistory: capexRows([100, 100], capexDates.slice(-2)),
  capexHistory: capexRows([5, 12], capexDates.slice(-2)),
  capitalAllocation: { capexTtm: 17 },
}, { asOfIso: capexAsOfIso });
ok("CapEx quality: fewer than five aligned quarters is display-only",
  thinCapex.available === false && thinCapex.acceleration === false
    && thinCapex.availabilityReason === "history-thin" && thinCapex.sales.n === 2);
const zeroTtmCapex = computeCapexQualityMetrics({
  revenue: 400,
  capitalAllocation: { capexTtm: 0 },
}, { asOfIso: capexAsOfIso });
ok("CapEx quality: a valid zero TTM CapEx remains zero but cannot bypass the history gate",
  zeroTtmCapex.sales.ttmPct === 0 && zeroTtmCapex.snapshotAvailable === true
    && zeroTtmCapex.available === false);
// The AI chart-pattern vote was retired (2026-10-19): a leftover cached read
// on old ticker JSON must not create a technicals signal or move the grade.
const leftoverChartChains = {
  LEFTOVER: mkTicker({
    technicals: {
      chartPattern: { pattern: "Bull Flag", direction: "bullish", stage: "confirmed" },
    },
  }),
  NOPATTERN: mkTicker({ technicals: { chartPattern: null } }),
};
const leftoverGrades = buildGradesIndex(leftoverChartChains, [], null, null, null, null, {});
ok("chart pattern: no technicals signal exists for it any more",
  !leftoverGrades.LEFTOVER.pillars.technicals.signals.some((signal) => signal.key === "chartPattern"));
ok("chart pattern: a leftover cached read does not move the grade",
  leftoverGrades.LEFTOVER.total === leftoverGrades.NOPATTERN.total);
ok("grades: recommendation tier/label", !!grades.BULLA.recommendation.tier && !!grades.BULLA.recommendation.label);
ok("grades: tierCutoffs stashed", grades.tierCutoffs && grades.tierCutoffs.tradeCut === PICKS_MIN_CONVICTION);
ok("grades: regimeBand stashed", grades.regimeBand === "neutral");
ok("grades: timing both-sides gate", grades.BULLA.timing && "call" in grades.BULLA.timing && "put" in grades.BULLA.timing);

// --- 1b. standardized price/volume moves ---------------------------------
const stdUp = computeStandardizedMove({ _bars: mkStandardizedBars() }, "neutral");
const stdExtremeHorizons = Object.values(stdUp.returnZ).filter((z) => Number.isFinite(z) && Math.abs(z) >= 2).length;
ok("standardized move: 5/10/20 extremes are one capped technical family",
  stdExtremeHorizons === 3 && stdUp.score === 1 && Math.abs(stdUp.score) <= 1);

const stdCrashBars = mkStandardizedBars({ shock: -0.10, shockVolume: 3 });
const stdCrash = computeStandardizedMove({ _bars: stdCrashBars }, "neutral");
ok("standardized move: expanding-volume crash is directional, never an unsigned positive",
  stdCrash.negativeExtreme === true && stdCrash.volumeConfirmed === true && stdCrash.score <= 0);
const stdMixed = computeStandardizedMove({ _bars: mkMixedHorizonBars() }, "neutral");
ok("standardized move: conflicting extreme horizons fail neutral",
  stdMixed.returnZ.d5 <= -2 && stdMixed.returnZ.d20 >= 2
    && stdMixed.positiveExtreme === true && stdMixed.negativeExtreme === true
    && stdMixed.volumeConfirmed === false && stdMixed.score === 0
    && stdMixed.state === "conflicting-horizons");
const stdOppositeVolume = computeStandardizedMove({ _bars: mkOppositeVolumeExtremeBars() }, "neutral");
ok("standardized move: opposite-direction volume cannot confirm an upside extreme",
  stdOppositeVolume.positiveExtreme === true && stdOppositeVolume.negativeExtreme === false
    && stdOppositeVolume.volumeZ >= 1 && stdOppositeVolume.volumeConfirmed === false
    && stdOppositeVolume.exhaustionUp === true && stdOppositeVolume.score === -1
    && stdOppositeVolume.state === "exhaustion-up");
const crashGrade = buildGradesIndex({ CRASHVOL: mkTicker({
  spot: stdCrashBars[stdCrashBars.length - 2].c,
  _bars: stdCrashBars,
  technicals: { volume: { rvol: 3, priceMove1dPct: -10 } },
}) }, [], null, null, null, null, {}).CRASHVOL;
const crashStdSignal = crashGrade.pillars.technicals.signals.find((s) => s.key === "standardizedMove");
ok("standardized move: Top Picks no longer carries the old unsigned raw-volume credit",
  crashStdSignal?.score <= 0 && !crashGrade.pillars.technicals.signals.some((s) => s.key === "volume" && s.score > 0));

const stdQuietBars = mkStandardizedBars({ shock: 0, shockVolume: 1 });
const stdLiveShockBars = mkStandardizedBars({ shock: 0, shockVolume: 1, inProgressShock: 0.50 });
const stdQuiet = computeStandardizedMove({ _bars: stdQuietBars }, "neutral");
const stdLiveShock = computeStandardizedMove({ _bars: stdLiveShockBars }, "neutral");
ok("standardized move: in-progress price/volume shock is ignored",
  stdQuiet.confirmedBars === stdLiveShock.confirmedBars
    && JSON.stringify(stdQuiet.returnZ) === JSON.stringify(stdLiveShock.returnZ)
    && stdQuiet.volumeZ === stdLiveShock.volumeZ
    && stdQuiet.score === stdLiveShock.score);

const thinStd = computeStandardizedMove({ _bars: mkStandardizedBars().slice(0, 25) }, "neutral");
const flatBars = Array.from({ length: 51 }, (_, i) => ({
  date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
  o: 100, c: 100, h: 100, l: 100, v: 1_000_000,
}));
const flatStd = computeStandardizedMove({ _bars: flatBars }, "neutral");
const allNumbersFinite = (value) => {
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(allNumbersFinite);
  if (value && typeof value === "object") return Object.values(value).every(allNumbersFinite);
  return true;
};
ok("standardized move: thin and zero-variance histories fail neutral without non-finite values",
  thinStd.score === 0 && flatStd.score === 0 && allNumbersFinite(thinStd) && allNumbersFinite(flatStd));

// --- 1c. directional volume is factored in -------------------------------
const uvSig = (g) => g.pillars.mechanicals.signals.find((s) => s.key === "unusualVolume");
ok("volume: daily-rvol fallback fires the unusual-volume signal", uvSig(grades.BULLA) && uvSig(grades.BULLA).available && uvSig(grades.BULLA).score === 1);
ok("volume: raw relative volume is not separately double-counted in technicals", !grades.BULLA.pillars.technicals.signals.some((s) => s.key === "volume"));
const vflags = { etDate: "2026-06-18", tickers: [{ symbol: "BULLA", bucketHits: [{ volRatio: 2.4, priceMovePct: 1.8, bucketLabel: "10-11am" }] }] };
const gradesVF = buildGradesIndex(chains, [], null, null, null, vflags, {});
const bvf = uvSig(gradesVF.BULLA);
ok("volume: hourly volume-flags read is attached + scored", bvf && bvf.available && bvf.score === 1 && /hrly/.test(bvf.value || ""));

// --- 1d. unusual flow is factored in ---------------------------------------
const ufSig = (g) => g.pillars.mechanicals.signals.find((s) => s.key === "unusualFlow");
ok("flow: unavailable without scanner data", ufSig(grades.BULLA) && !ufSig(grades.BULLA).available && ufSig(grades.BULLA).score === 0);
const mkFlag = (symbol, side, hoursAgo = 4, extra = {}) => ({ scannedAt: new Date(Date.now() - hoursAgo * 3600000).toISOString(), symbol, side, strike: 100, expSec: exp30, deltaVol: 800, vol: 1200, premium: 150000, ...extra });
const unusualNow = { scannedAt: new Date().toISOString(), tickers: [{ symbol: "BULLA", spot: 120, topDelta: 800, contracts: [mkFlag("BULLA", "call"), mkFlag("BULLA", "call"), mkFlag("BULLA", "call"), mkFlag("BULLA", "call"), mkFlag("BULLA", "call"), mkFlag("BULLA", "put")] }] };
const gradesUF = buildGradesIndex(chains, [], null, unusualNow, null, null, {});
const buf = ufSig(gradesUF.BULLA);
ok("flow: unsigned call/put counts without ask/abv tape do not score", buf && !buf.available && buf.score === 0);
const unusualTape = { scannedAt: new Date().toISOString(), tickers: [{ symbol: "BULLA", spot: 120, topDelta: 800, contracts: [mkFlag("BULLA", "call", 4, { tape: "ask" }), mkFlag("BULLA", "call", 4, { tape: "abv" }), mkFlag("BULLA", "call", 4, { tape: "ask" }), mkFlag("BULLA", "call", 4, { tape: "ask" }), mkFlag("BULLA", "call", 4, { tape: "ask" }), mkFlag("BULLA", "put", 4, { tape: "ask" })] }] };
// Signed flow (lib/flow-direction.mjs, FLOW_SIGNED on by default): the vote
// reads the 7-day log, each print signed by its side and weighted in delta
// dollars. Today's unusual.json contracts alone no longer vote; the older
// rule rides the signal as `legacy`.
const FLOW_ON = process.env.FLOW_SIGNED !== "0";
const sFlag = (symbol, side, tape, i, extra = {}) => mkFlag(symbol, side, 3 + i, {
  strike: 100 + i * 5, tape, delta: side === "call" ? 0.35 : -0.35, spot: 120, last: 2.5, dte: 30, oi: 500, deltaVol: 3000, vol: 3500, ...extra,
});
const signedLog = (symbol, side, tape, n = 4, extra = {}) => ({ updatedAt: new Date().toISOString(), entries: Array.from({ length: n }, (_, i) => sFlag(symbol, side, tape, i, extra)) });
// The reads that stand for a log's own labels: bought at the ask, sold at the
// bid, balanced at the middle (every trade, build 53).
const flowOpts = (log) => ({ flowLog: log, ...(PICKS_FLOW_ALL_TRADES ? { flowTape: { version: 1, reads: Object.fromEntries(log.entries.map((e) => [
  [e.scannedAt, e.symbol, e.side, e.strike, e.expSec].join("|"), { net: ["ask", "abv"].includes(e.tape) ? 0.6 : ["bid", "blw"].includes(e.tape) ? -0.6 : 0.02, single: 1, n: 40 }])) } } : {}) });
if (!FLOW_ON) {
  // FLOW_SIGNED=0: the older vote is back.
  const bOld = ufSig(buildGradesIndex(chains, [], null, unusualTape, null, null, {}).BULLA);
  ok("flow (FLOW_SIGNED=0): ask/abv tape >=5-print call-heavy scores +1", bOld && bOld.available && bOld.score === 1 && bOld.value === "5B/1S ask");
  const oldLog = { entries: [2, 8, 26, 32, 50, 74].map((h) => mkFlag("BEAR", "put", h)) };
  const pOld = ufSig(buildGradesIndex(chains, [], null, null, null, null, { flowLog: oldLog }).BEAR);
  ok("flow (FLOW_SIGNED=0): 7-day put-heavy log scores -1", pOld && pOld.available && pOld.score === -1 && /^persist -1/.test(pOld.value || ""));
}
if (FLOW_ON) {
const gradesTape = buildGradesIndex(chains, [], null, unusualTape, null, null, {});
const bTape = ufSig(gradesTape.BULLA);
ok("flow: ask-side call counts alone no longer vote; the older vote rides as legacy",
  bTape && !bTape.available && bTape.score === 0 && bTape.legacy === 1);
const ufFrom = (log, sym = "BULLA") => ufSig(buildGradesIndex(chains, [], null, null, null, null, flowOpts(log))[sym]);
const calBought = ufFrom(signedLog("BULLA", "call", "ask"));
ok("flow: calls bought at the ask vote +1", calBought && calBought.available && calBought.score === 1 && /^\+1\.00/.test(calBought.value || ""));
ok("flow: calls sold at the bid vote -1 (the selling side now counts)", ufFrom(signedLog("BULLA", "call", "bid"))?.score === -1);
ok("flow: puts sold at the bid vote +1", ufFrom(signedLog("BULLA", "put", "bid"))?.score === 1);
ok("flow: puts bought at the ask vote -1", ufFrom(signedLog("BULLA", "put", "ask"))?.score === -1);
ok("flow: midpoint prints have no side", !ufFrom(signedLog("BULLA", "call", "mid"))?.available);
ok("flow: same-day expiries are left out", !ufFrom(signedLog("BULLA", "call", "ask", 4, { dte: 0 }))?.available);
ok("flow: contracts under $0.10 are left out", !ufFrom(signedLog("BULLA", "call", "ask", 4, { last: 0.05 }))?.available);
if (PICKS_FLOW_ALL_TRADES) {
  // The side is every trade's in the hour (lib/flow-tape.mjs), so how old the
  // last trade was no longer matters; whether the trades were read does.
  const stale = signedLog("BULLA", "call", "ask", 4, { tapeStale: true });
  ok("flow (every trade): an old last trade still votes on the hour's own trades", ufFrom(stale)?.score === 1);
  const log = signedLog("BULLA", "call", "ask");
  const gradeWith = (tape) => buildGradesIndex(chains, [], null, null, null, null, { flowLog: log, flowTape: tape }).BULLA;
  const change = (f) => { const t = flowOpts(log).flowTape; for (const k of Object.keys(t.reads)) t.reads[k] = f(t.reads[k]); return t; };
  ok("flow (every trade): sold on the hour's trades votes -1 even when the last trade was at the ask", ufSig(gradeWith(change((x) => ({ ...x, net: -0.4 }))))?.score === -1);
  ok("flow (every trade): a balanced hour (under 10% either way) has no side", !ufSig(gradeWith(change((x) => ({ ...x, net: 0.09 }))))?.available);
  ok("flow (every trade): an hour that was all spreads has no vote", !ufSig(gradeWith(change((x) => ({ ...x, net: null, single: 0 }))))?.available);
  // No reads (Alpaca down): no vote, never the last trade's side, and a trade
  // opened on this driver is not closed for it.
  for (const [name, tape] of [["no file", null], ["an empty file", { version: 1, reads: {} }]]) {
    const g = gradeWith(tape), row = ufSig(g);
    ok(`flow (every trade): ${name} means no vote, marked unread`, row && !row.available && row.score === 0 && row.unread === true);
    ok(`flow (every trade): ${name} does not count against an open trade`, thesisDriverKeys(["unusualFlow", "smaStack"], g).join() === "smaStack");
  }
  const quiet = gradeWith(change((x) => ({ ...x, net: 0 })));
  ok("flow (every trade): a read that went quiet still counts against it", ufSig(quiet).unread === undefined && thesisDriverKeys(["unusualFlow"], quiet).length === 1);
} else ok("flow: stale prints are left out", !ufFrom(signedLog("BULLA", "call", "ask", 4, { tapeStale: true }))?.available);
ok("flow: fewer than 3 contracts stays unavailable", !ufFrom(signedLog("BULLA", "call", "ask", 2))?.available);
{
  // Two calls bought but closed next morning vs two puts bought and opened:
  // the opened side outweighs (1 vs 0.25), so the read is bearish.
  const mixed = { entries: [
    sFlag("BULLA", "call", "ask", 0, { oiRead: "closed" }), sFlag("BULLA", "call", "ask", 1, { oiRead: "closed" }),
    sFlag("BULLA", "put", "ask", 2, { oiRead: "opened" }), sFlag("BULLA", "put", "ask", 3, { oiRead: "opened" }),
  ] };
  ok("flow: next-morning OI weighs opened trades over closed ones", ufFrom(mixed)?.score === -1);
}
}
const flowLog = { updatedAt: new Date().toISOString(), entries: [2, 8, 26, 32, 50, 74].map((h) => mkFlag("BEAR", "put", h)) };
const gradesFP = buildGradesIndex(chains, [], null, null, null, null, { flowLog });
const bfp = ufSig(gradesFP.BEAR);
if (FLOW_ON) ok("flow: a side-blind put-heavy log no longer scores; the older -1 rides as legacy",
  bfp && !bfp.available && bfp.score === 0 && bfp.legacy === -1);
const gradesFPthin = buildGradesIndex(chains, [], null, null, null, null, { flowLog: { entries: flowLog.entries.slice(0, 4) } });
ok("flow: thin log (<5 flags in the window) stays unavailable", ufSig(gradesFPthin.BEAR) && !ufSig(gradesFPthin.BEAR).available && ufSig(gradesFPthin.BEAR).score === 0);
const gradesPosFam = buildGradesIndex(chains, [], null, unusualTape, null, vflags, {
  ...flowOpts(signedLog("BULLA", "call", "ask")),
  oiTracker: { scannedAt: new Date().toISOString(), tickers: [{ symbol: "BULLA", callOiTotal: 9000, putOiTotal: 1000 }] },
});
const mechPos = gradesPosFam.BULLA.pillars.mechanicals;
const posRaw = ["unusualFlow", "oiSkew", "unusualVolume"]
  .reduce((a, k) => a + (mechPos.signals.find((s) => s.key === k)?.score || 0), 0);
ok("mechanicals: flow + OI + volume are one family capped at ±2",
  posRaw > 2 && mechPos.positioning?.capped === 2 && mechPos.positioning.raw === posRaw);

// --- 1d. exact-input AI signal cache ---------------------------------------
const signalHeadlines = [
  { title: "Acme raises full-year guidance", publisher: "Reuters", publishedAt: "2026-07-30T14:00:00Z" },
];
const signalSig = aiSignalsHeadlineSignature("ACME", signalHeadlines, "gemini-3.1-flash-lite");
const signalCache = {
  signals: null,
  signalsSig: signalSig,
  signalsAt: "2026-07-30T14:05:00Z",
};
const signalNow = Date.parse("2026-07-30T15:00:00Z");
ok("ai-signals cache: identical headline/model input reuses a cached null result", canReuseAiSignals(signalCache, signalSig, signalNow, 72 * 3600000));
ok("ai-signals cache: a changed headline invalidates immediately", !canReuseAiSignals(
  signalCache,
  aiSignalsHeadlineSignature("ACME", [{ ...signalHeadlines[0], title: "Acme lowers full-year guidance" }], "gemini-3.1-flash-lite"),
  signalNow,
  72 * 3600000,
));
ok("ai-signals cache: a model change invalidates immediately", !canReuseAiSignals(
  signalCache,
  aiSignalsHeadlineSignature("ACME", signalHeadlines, "gemini-3.6-flash"),
  signalNow,
  72 * 3600000,
));
ok("ai-signals cache: the 72-hour age ceiling forces a refresh", !canReuseAiSignals(
  signalCache,
  signalSig,
  Date.parse("2026-08-02T15:00:01Z"),
  72 * 3600000,
));
const judgmentHeadlines = [
  { title: "Acme raises outlook", publisher: "Reuters", publishedAt: "2026-07-31T13:00:00Z" },
];
const judgmentFundamentals = {
  lastQuarter: { date: "2026-06-30", epsActual: 1.2 },
  nextEarningsDate: "2026-10-20",
  recommendationKey: "buy",
  numberOfAnalystOpinions: 20,
};
const judgmentInstructionSig = tickerJudgmentInstructionSignature();
const judgmentSig = tickerJudgmentSignature(judgmentHeadlines, judgmentFundamentals);
ok("ticker-judgment cache: prompt/schema identity participates in the cache key",
  /^[a-f0-9]{16}$/.test(judgmentInstructionSig) && judgmentSig.sig.includes(judgmentInstructionSig));
ok("ticker-judgment cache: a changed title invalidates the exact key",
  judgmentSig.sig !== tickerJudgmentSignature(
    [{ ...judgmentHeadlines[0], title: "Acme lowers outlook" }],
    judgmentFundamentals,
  ).sig);
ok("ticker-judgment cache: a changed slow fundamental invalidates the key",
  judgmentSig.sig !== tickerJudgmentSignature(
    judgmentHeadlines,
    { ...judgmentFundamentals, recommendationKey: "hold" },
  ).sig);
ok("ticker-judgment cache: ET date is not a cache-key component",
  !judgmentSig.sig.split("|").some((part) => /^\d{4}-\d{2}-\d{2}$/.test(part))
  && !judgmentSig.metaSig.split("|").some((part) => /^\d{4}-\d{2}-\d{2}$/.test(part)));

// --- 2. entry timing ------------------------------------------------------
const knifeTiming = computeEntryTiming("call", chains.KNIFE, chains.KNIFE.spot, {});
ok("timing: -8% last bar -> avoid (falling knife)", knifeTiming.state === "avoid");
const goTiming = computeEntryTiming("call", chains.BULLA, chains.BULLA.spot, {});
ok("timing: clean uptrend -> go or neutral (not avoid)", goTiming.state !== "avoid");
ok("entry-v2: trading-session distance skips weekends and is signed",
  tradingSessionsBetween("2026-07-31", "2026-08-04") === 2
  && tradingSessionsBetween("2026-08-04", "2026-07-31") === -2);
ok("entry-v3: trading-session distance skips exchange holidays",
  tradingSessionsBetween("2026-03-31", "2026-04-06") === 3
  && tradingSessionsBetween("2021-12-30", "2022-01-03") === 1);
const earnSoon = mkTicker({ spot: 100, fundamentals: { nextEarningsDate: inEtSessions(2) } });
const earnSoonTiming = computeEntryTiming("call", earnSoon, 100, {});
ok("timing: earnings inside the next two trading sessions is an absolute wait",
  earnSoonTiming.state === "wait" && earnSoonTiming.hardWait === "earnings" && earnSoonTiming.deferKind === "earnings");
const earnHardWaitScore = computeEntryTiming("call", mkTicker({
  spot: 100,
  fundamentals: { nextEarningsDate: inEtSessions(2) },
  _bars: mkSoftExtensionBars(100),
}), 100, {});
ok("timing: hard earnings wait stays wait even when the score is <= -5",
  earnHardWaitScore.hardWait === "earnings"
  && earnHardWaitScore.hardVeto == null
  && earnHardWaitScore.score <= -5
  && earnHardWaitScore.state === "wait");
const earnKnifeWait = computeEntryTiming("call", mkTicker({
  spot: 50,
  fundamentals: { nextEarningsDate: inEtSessions(2) },
  _bars: mkBars(50, 40, 0.003, -8),
}), 50, {});
ok("timing: falling-knife veto still beats a calendar wait",
  earnKnifeWait.hardVeto === "knife" && earnKnifeWait.state === "avoid");
const macroWeekendTiming = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, {
  eventRisk: { active: true, label: "FOMC decision", daysOut: 4, sessionsOut: 2 },
});
ok("timing: macro event two sessions away is hard even across four calendar days",
  macroWeekendTiming.state === "wait"
  && macroWeekendTiming.hardWait === "event"
  && macroWeekendTiming.components.event.macroSessionsOut === 2);
for (const sessionsOut of [3, 5, 7]) {
  const soft = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, {
    eventRisk: { active: true, label: "CPI", daysOut: sessionsOut + 2, sessionsOut },
  });
  const none = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, {});
  ok(`timing: macro event ${sessionsOut} sessions out no longer lowers the timing score`,
    !soft.hardWait && soft.score === none.score && soft.state === none.state
      && soft.components.event.score === 0
      && soft.components.event.macroSoftScore === (sessionsOut <= 3 ? -2 : -1)
      && soft.reasons.some((x) => /^- CPI in \d+ trading sessions \(noted; entry not held back\)/.test(x)));
}
// --- Event-aware Top Picks (2026-11-06) ----------------------------------
// The shared grade (no topPicksPolicy) keeps the waits above; the Top Picks
// timing call trades through when lib/event-play.mjs agrees.
const fomcRisk = { active: true, label: "FOMC decision", date: inEtSessions(1), daysOut: 1, sessionsOut: 1 };
const tpMacroCall = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, { eventRisk: fomcRisk, regime: "neutral", topPicksPolicy: true });
ok("events: a call trades through FOMC in a neutral tape (Top Picks only)",
  !tpMacroCall.hardWait && tpMacroCall.eventPlay?.kind === "macro" && tpMacroCall.eventPlay.ok
  && tpMacroCall.components.event.score === 0 && tpMacroCall.reasons.some((x) => /trading through it/.test(x)));
const tpMacroPutNeutral = computeEntryTiming("put", mkTicker({ spot: 100 }), 100, { eventRisk: fomcRisk, regime: "neutral", topPicksPolicy: true });
ok("events: a put does not trade through FOMC in a neutral tape",
  tpMacroPutNeutral.hardWait === "event" && !tpMacroPutNeutral.eventPlay && tpMacroPutNeutral.eventReads.some((x) => !x.ok));
const tpMacroCallRiskOff = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, { eventRisk: fomcRisk, regime: "risk-off", topPicksPolicy: true });
ok("events: a call into FOMC in a risk-off tape keeps the hard wait", tpMacroCallRiskOff.hardWait === "event");
const sharedMacro = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, { eventRisk: fomcRisk, regime: "neutral" });
ok("events: the shared grade (no Top Picks policy) keeps the macro wait", sharedMacro.hardWait === "event" && sharedMacro.eventPlay === undefined);
const hxUp = { events: [0.04, 0.03, -0.01, 0.05, 0.02, 0.03].map((m, i) => ({ date: `2025-0${i + 1}-15`, movePct: m })), next: { date: inEtSessions(1), session: "PM", pre10Pct: 0.01 } };
const hxDown = { events: [-0.04, -0.03, 0.01, -0.05, -0.02, -0.03].map((m, i) => ({ date: `2025-0${i + 1}-15`, movePct: m })), next: { date: inEtSessions(1), session: "PM", pre10Pct: 0.08 } };
const goodSeason = { n: 30, negativeShare: 0.3 }, sellSeason = { n: 30, negativeShare: 0.76 };
const tpEarnCall = computeEntryTiming("call", { ...mkTicker({ spot: 100, fundamentals: { nextEarningsDate: inEtSessions(1) } }), earningsHx: hxUp }, 100, { regime: "neutral", topPicksPolicy: true, earningsSeason: goodSeason, symbol: "UP" });
ok("events: a call trades through earnings when its record and the season agree",
  !tpEarnCall.hardWait && tpEarnCall.eventPlay?.kind === "earnings" && tpEarnCall.eventPlay.votes.total >= 1);
const tpEarnCallSold = computeEntryTiming("call", { ...mkTicker({ spot: 100, fundamentals: { nextEarningsDate: inEtSessions(1) } }), earningsHx: hxUp }, 100, { regime: "neutral", topPicksPolicy: true, earningsSeason: sellSeason, symbol: "UP" });
ok("events: a call into a season that sells prints waits when only its own record agrees",
  tpEarnCallSold.hardWait === "earnings" && !tpEarnCallSold.eventPlay);
const tpEarnPut = computeEntryTiming("put", { ...mkTicker({ spot: 100, fundamentals: { nextEarningsDate: inEtSessions(1) } }), earningsHx: hxDown }, 100, { regime: "neutral", topPicksPolicy: true, earningsSeason: sellSeason, symbol: "DN" });
ok("events: a put trades through earnings after a run-up into a season that sells prints",
  !tpEarnPut.hardWait && tpEarnPut.eventPlay?.kind === "earnings" && tpEarnPut.eventPlay.votes.runIn === 1);
const tpEarnThin = computeEntryTiming("call", { ...mkTicker({ spot: 100, fundamentals: { nextEarningsDate: inEtSessions(1) } }), earningsHx: { events: hxUp.events.slice(0, 2), next: hxUp.next } }, 100, { regime: "neutral", topPicksPolicy: true, earningsSeason: goodSeason, symbol: "THIN" });
ok("events: a thin earnings record keeps the hard wait", tpEarnThin.hardWait === "earnings");
ok("events: classifyPick opens a post-shock put at the regular trade bar",
  classifyPick(-5, "moderate", false, { shockLane: true, minConv: 4, pillarsAligned: 2, aiGraded: true, aiActive: true, entryConfirmed: true }).group === "actionable"
  && classifyPick(-5, "moderate", false, { strongBar: 7, pillarsAligned: 2, aiGraded: true, aiActive: true, entryConfirmed: true }).group === "watch"
  && classifyPick(-5, "weak", false, { shockLane: true, minConv: 4, pillarsAligned: 2, aiGraded: true, aiActive: true, entryConfirmed: true }).group === "watch");
const earnLater = mkTicker({ spot: 100, fundamentals: { nextEarningsDate: inEtSessions(5) } });
const earnLaterTiming = computeEntryTiming("call", earnLater, 100, {});
ok("entry-v2: earnings 4-7 sessions out is a soft -2 event penalty, not a hard defer", earnLaterTiming.components.event.score === -2 && !earnLaterTiming.hardWait);
const wetPullback = mkTicker({
  spot: 100,
  _bars: mkPathBars(
    100,
    [0.02, 0.02, 0.02, 0.02, 0.02, -0.015, -0.015, -0.015, 0.018],
    [1, 1, 1, 1, 1, 1, 1, 1, 1.6],
  ),
});
const dryPbTiming = computeEntryTiming("call", mkTicker({ spot: 100 }), 100, {});
const wetPbTiming = computeEntryTiming("call", wetPullback, 100, {});
ok("entry-v2: 25-50% impulse retracement is identified as a healthy pullback", dryPbTiming.setupKind === "healthy-pullback" && dryPbTiming.components.setup.retracePct >= 25 && dryPbTiming.components.setup.retracePct <= 50);
ok("entry-v2: pullback dry-up earns one point over identical normal volume", dryPbTiming.components.setup.score === wetPbTiming.components.setup.score + 1);
ok("entry-v2: execution score is clamped to -8…+2", [knifeTiming, goTiming, earnLaterTiming, dryPbTiming, wetPbTiming].every((x) => x.score >= -8 && x.score <= 2));

const unclearStructureName = mkTicker({ spot: 113, _bars: mkUnclearStructureBars() });
const unclearStructureTiming = computeEntryTiming("call", unclearStructureName, 113, {});
ok("entry-v2: GO requires a clear structure and mirrors it in readiness.structureOk",
  unclearStructureTiming.structure.clear === false
  && unclearStructureTiming.readiness.structureOk === false
  && unclearStructureTiming.readiness.payoffOk === true
  && unclearStructureTiming.state !== "go");

const wrongSideCallTiming = computeEntryTiming(
  "call",
  mkTicker({ spot: 99, _bars: mkWrongSideInvalidationBars("call") }),
  99,
  {},
);
const wrongSidePutTiming = computeEntryTiming(
  "put",
  mkTicker({ spot: 101, _bars: mkWrongSideInvalidationBars("put") }),
  101,
  {},
);
ok("entry-v2: a call cannot use an invalidation above entry to manufacture payoff",
  wrongSideCallTiming.structure.invalidation === null
  && wrongSideCallTiming.structure.riskAtr === null
  && wrongSideCallTiming.structure.rr === null
  && wrongSideCallTiming.structure.clear === false
  && wrongSideCallTiming.readiness.structureOk === false
  && wrongSideCallTiming.state !== "go");
ok("entry-v2: a put cannot use an invalidation below entry to manufacture payoff",
  wrongSidePutTiming.structure.invalidation === null
  && wrongSidePutTiming.structure.riskAtr === null
  && wrongSidePutTiming.structure.rr === null
  && wrongSidePutTiming.structure.clear === false
  && wrongSidePutTiming.readiness.structureOk === false
  && wrongSidePutTiming.state !== "go");

const heldAboveBars = mkPathBars(
  100,
  [-0.02, -0.005, 0.015, -0.01, 0.015, 0.015, 0.005, 0.005],
  [1, 1.3, 1.6, 1.7, 0.9, 1, 1.9, 1.85],
);
const noFreshReclaim = computeEntryTiming("call", mkTicker({ spot: 100, _bars: heldAboveBars }), 100, { regime: "risk-off" });
ok("entry-v2: merely holding above the 20D is not literal reclaim proof",
  noFreshReclaim.readiness.directionConfirmed === true
  && noFreshReclaim.structure.clear === true
  && noFreshReclaim.readiness.countertrendProof === false
  && noFreshReclaim.state !== "go");
const literalReclaimBars = mkPathBars(
  100,
  [0.02, 0.02, 0.02, -0.03, -0.03, 0.04],
  [1, 1, 1, 0.8, 0.8, 1.6],
);
const literalReclaim = computeEntryTiming("call", mkTicker({ spot: 100, _bars: literalReclaimBars }), 100, { regime: "risk-off" });
ok("entry-v2: a confirmed below-to-above 20D cross counts as literal reclaim proof",
  literalReclaim.components.momentum.score === 2 && literalReclaim.readiness.countertrendProof === true);

// --- 3. contract selection ------------------------------------------------
const ctr = pickContractForPick("call", chains.BULLA, 0.045, { requireClean: true });
ok("contract: found a clean call", !!ctr);
ok("contract: single-option delta 0.30-0.50", ctr && Math.abs(ctr.delta) >= 0.30 && Math.abs(ctr.delta) <= 0.50);
ok("contract: DTE within band (30-90, the 2026-07-10 hold-longer window)", ctr && ctr.dte >= 30 && ctr.dte <= 90);
ok("contract: shape fields present", ctr && ctr.strike != null && ctr.expiryLabel && ctr.mid != null && ctr.breakeven != null && ctr.contractQuality && ctr.contractQuality.overall);
ok("contract: pop computed", ctr && ctr.pop != null && ctr.pop >= 0 && ctr.pop <= 1);

// --- 4. buildTopPicks -----------------------------------------------------
const picks = buildTopPicks(chains, [], null, null, null, null, 0.045, {});
ok("picks: returns an array", Array.isArray(picks));
ok("picks: rosterMeta attached", picks.rosterMeta && picks.rosterMeta.tradeCut === PICKS_MIN_CONVICTION);
ok("picks: rosterMeta carries the non-destructive grade-model version", picks.rosterMeta.gradeModelVersion === GRADE_MODEL_VERSION);
ok("model epoch: roster metadata stamps the same decision era",
  picks.rosterMeta.modelEpoch === grades.modelEpoch && picks.rosterMeta.entryTimingVersion === grades.entryTimingVersion);
ok("picks: KNIFE timing-gated (not shipped)", !picks.some((p) => p.symbol === "KNIFE") );
// Buyout-target veto (pending-buyouts.json): a signed deal on a name keeps it
// off the open-pick path on either side; a rumor or a mismatched listing never
// blocks.
{
  ok("buyout guard: fixture has a shipped pick to target", picks.length > 0);
  const tgt = picks[0]?.symbol;
  const spotT = chains[tgt]?.spot;
  const deal = (over) => ({ pendingBuyouts: { deals: [{ status: "pending", targetTicker: tgt, targetPrice: spotT, acquirer: "Acq Co", dealType: "cash", considerationPerShare: spotT * 1.02, ...over }] } });
  const bo = buildTopPicks(chains, [], null, null, null, null, 0.045, deal({}));
  ok("buyout guard: a confirmed target is dropped", tgt && !bo.some((p) => p.symbol === tgt) && bo.rosterMeta.buyoutGated.includes(tgt));
  ok("buyout guard: the drop is traced as pending-buyout", bo.rosterMeta.turnedAway.some((t) => t.sym === tgt && t.gate === "pending-buyout"));
  ok("buyout guard: other names are unchanged", picks.filter((p) => p.symbol !== tgt).every((p) => bo.some((q) => q.symbol === p.symbol)));
  const rum = buildTopPicks(chains, [], null, null, null, null, 0.045, deal({ status: "rumored" }));
  ok("buyout guard: a rumor never blocks, it is listed", rum.some((p) => p.symbol === tgt) && rum.rosterMeta.buyoutWatch.some((w) => w.symbol === tgt && w.status === "rumored" && !w.block));
  const far = buildTopPicks(chains, [], null, null, null, null, 0.045, deal({ targetPrice: spotT * 2 }));
  ok("buyout guard: a deal quoted far from our spot (other listing) does not block", far.some((p) => p.symbol === tgt));
  const none = buildTopPicks(chains, [], null, null, null, null, 0.045, {});
  ok("buyout guard: no payload means no watch rows", Array.isArray(none.rosterMeta.buyoutWatch) && none.rosterMeta.buyoutWatch.length === 0);
  ok("structural veto: collateral stress blocks calls only",
    structuralVeto({ forcedLiquidation: { vetoLong: true } }, "call") === "collateral-stress"
    && structuralVeto({ forcedLiquidation: { vetoLong: true } }, "put") === null);
  ok("structural veto: a confirmed buyout blocks both sides",
    structuralVeto({ pendingBuyout: { block: true } }, "put") === "pending-buyout"
    && structuralVeto({ pendingBuyout: { block: false } }, "call") === null);
  // The AI pre-screen mirrors the vetoes, so a vetoed name never takes a grader
  // slot and then gets dropped by buildTopPicks.
  const graderSyms = (opts) => aiGraderCandidates(scoreAllTickers(chains, [], null, null, null, null, opts), null, opts).map((c) => c.r.sym);
  const baseCands = graderSyms({});
  const vetoCands = graderSyms(deal({}));
  ok("ai pre-screen: a buyout-vetoed name no longer takes a grader slot", baseCands.includes(tgt) && !vetoCands.includes(tgt) && vetoCands.length === baseCands.length - 1);
  const collCands = aiGraderCandidates({ ...scoreAllTickers(chains, [], null, null, null, null, {}), scored: scoreAllTickers(chains, [], null, null, null, null, {}).scored.map((r) => r.sym === tgt ? { ...r, forcedLiquidation: { vetoLong: true } } : r) }, null, {}).map((c) => c.r.sym);
  ok("ai pre-screen: a collateral-vetoed call no longer takes a grader slot", picks[0]?.side !== "call" || !collCands.includes(tgt));
}

// Self-improving loop, step 4 (shadow by default): the value gate's veto and
// the loop's trade bar reach buildTopPicks; with no plan nothing changes.
{
  ok("loop: no plan, no loopTune block and no loop veto list", !picks.rosterMeta.loopTune && !("loopVetoed" in picks.rosterMeta));
  const pre = scoreAllTickers(chains, [], null, null, null, null, {});
  const first = picks[0];
  if (first) {
    const marked = { ...pre, scored: pre.scored.map((r) => (r.sym === first.symbol ? { ...r, loopTune: { version: 1, evBlock: true } } : r)) };
    const out = buildTopPicks(chains, [], null, null, null, null, 0.045, { preScored: marked });
    ok("loop value gate: a vetoed name is kept off the roster", !out.some((p) => p.symbol === first.symbol) && out.rosterMeta.loopVetoed.some((v) => v.sym === first.symbol && v.gate === "loop-ev"));
    ok("loop value gate: the drop is traced", out.rosterMeta.turnedAway.some((t) => t.sym === first.symbol && t.gate === "loop-ev"));
    ok("loop value gate: the rest of the roster is unchanged", picks.filter((p) => p.symbol !== first.symbol).every((p) => out.some((q) => q.symbol === p.symbol)));
    ok("loop value gate: the AI pre-screen skips it too", !aiGraderCandidates(marked, null, {}).some((c) => c.r.sym === first.symbol));
    // Only the loop's own veto drops a name in buildTopPicks; crowd facts
    // (whose squeeze block is an AI pre-screen switch, off by default) leave
    // the roster as it was on main.
    const crowded = { ...pre, scored: pre.scored.map((r) => (r.sym === first.symbol ? { ...r, crowd: { bf: 80, svz: 4 } } : r)) };
    const cr = buildTopPicks(chains, [], null, null, null, null, 0.045, { preScored: crowded });
    ok("loop: crowd facts alone never drop a roster name", picks.every((p) => cr.some((q) => q.symbol === p.symbol)) && !("loopVetoed" in cr.rosterMeta));
  }
  const totalOf = Object.fromEntries(pre.scored.map((r) => [r.sym, Math.abs(r.preRegimeTotal ?? r.total)]));
  const high = buildTopPicks(chains, [], null, null, null, null, 0.045, { loopBar: 6 });
  ok("loop bar: a raised bar ships only names past it", high.length <= picks.length && high.every((p) => totalOf[p.symbol] >= 6 || p.tactical));
  const plan = { version: 2, tuned: true, frozen: false, settings: { weights: {}, evGate: true, bar: null } };
  const withPlan = buildTopPicks(chains, [], null, null, null, null, 0.045, { loopPlan: plan, loopMoved: 0 });
  ok("loop: a live plan is stamped on the roster", withPlan.rosterMeta.loopTune?.version === 2 && withPlan.rosterMeta.loopTune.evGate === true);
}

ok("picks: each pick has contract + sizing", picks.length === 0 || picks.every((p) => p.contract && p.sizing && p.sizing.weight != null));
ok("picks: each pick has pillars + recommendation + thesis", picks.every((p) => p.pillars && p.recommendation && p.analysis));
ok("picks: exitPlan TP/cut present", picks.every((p) => p.exitPlan && p.exitPlan.takeProfit && p.exitPlan.cut));
// every pick exposes a concrete CONTRACT stop-loss price (and take-profit price)
// off the entry mid, plus the structured optionStop/optionTp summary
ok("picks: exitPlan cut carries an option (contract) stop price", picks.every((p) => p.exitPlan.cut.optionPrice != null && isFinite(p.exitPlan.cut.optionPrice) && p.exitPlan.cut.optionPrice > 0));
ok("picks: exitPlan TP carries an option (contract) target price", picks.every((p) => p.exitPlan.takeProfit.optionPrice != null && isFinite(p.exitPlan.takeProfit.optionPrice) && p.exitPlan.takeProfit.optionPrice > 0));
ok("picks: exitPlan optionStop summary present", picks.every((p) => p.exitPlan.optionStop && p.exitPlan.optionStop.price > 0 && p.exitPlan.optionStop.pct > 0));
// entry guidance: every pick has a buy-now / wait-for-price signal
ok("picks: every pick has an entry signal w/ headline", picks.every((p) => p.entry && typeof p.entry.now === "boolean" && p.entry.headline));
// A deterministic Go has already cleared extension, setup, momentum, event,
// structure/payoff, and regime prerequisites, so it translates to buy-now.
ok("picks: a clean-timing (go) pick reads buy-now", picks.filter((p) => p.entryTiming.state === "go").every((p) => p.entry.now === true && p.entry.signal === "buy-now"));
// THE ENTRY GATE (2026-07-10): actionable means "buy it right now" — every
// actionable pick carries a confirmed buy-now entry; wait-entry names demote.
ok("picks: every ACTIONABLE pick is a confirmed buy-now (entry gate)", picks.every((p) => p.group === "actionable" ? (p.entry.now === true && p.entry.signal === "buy-now") : true));
// a below-trend call (spot under the 20D SMA) should wait for a reclaim, not buy now
const belowTrend = mkTicker({
  spot: 100,
  technicals: { rsi: 52, rsi5d: 50, macd: { hist: 0.1, line: 0.2, signal: 0.1 }, volume: { rvol: 1.0, priceMove1dPct: -0.5 }, sr: { s20: 95, r20: 108 }, sma: { sma20: 106, sma50: 104, sma100: 100 }, chartPattern: null, volRegime: { rv30Pctile: 45 } },
  _bars: mkPathBars(100, [-0.003, -0.003, -0.003, -0.003, -0.003, -0.003, -0.003, -0.003]),
});
const bg = buildGradesIndex({ X: belowTrend }, [], null, null, null, null, {});
const es = computeEntrySmoke();
ok("entry: below-20D call waits for a reclaim trigger (not buy-now)", es && es.now === false && es.signal === "wait-reclaim" && es.trigger > 100);
function computeEntrySmoke(){
  // drive the engine directly via a single-name pick build
  const pk = buildTopPicks({ X: belowTrend }, [], null, null, null, null, 0.045, {});
  const p = pk.find((x) => x.symbol === "X");
  return p ? p.entry : null;
}

// --- 4b2. one execution model (no duplicate readiness checklist) --------------
// A healthy impulse/pullback with directional turn volume, tight invalidation
// and >=1.5:1 payoff is a GO directly from computeEntryTiming.
const steady = mkTicker({ spot: 100, technicals: {
  rsi: 60, rsi5d: 58, macd: { hist: 0.5, line: 1.1, signal: 0.6 },
  volume: { rvol: 1.0, priceMove1dPct: 0.4 },                       // NO volume confirmation
  sr: { s20: 93, r20: 108 }, sma: { sma20: 96.5, sma50: 92, sma100: 88 }, // +3.6% past 20D: outside pullback band, not extended
  chartPattern: null, volRegime: { rv30Pctile: 45 } } });
const steadyTiming = computeEntryTiming("call", steady, 100, {});
ok("entry-v2: healthy pullback + turn confirmation -> timing gate is go", steadyTiming.state === "go" && steadyTiming.score === 2);
const steadyEntry = computeEntrySignal("call", 100, steady, steadyTiming, { total: 6 });
ok("entry-v2: go translates directly to buy-now", steadyEntry.now === true && steadyEntry.signal === "buy-now" && steadyEntry.basis === "confirmed entry");
ok("entry-v2: component audit + structural plan ships", Array.isArray(steadyEntry.checks) && steadyEntry.checks.length >= 6 && steadyEntry.readiness?.payoffOk && steadyEntry.invalidation != null && steadyEntry.target != null && steadyEntry.rr >= 1.5);
// Extended past the 20D WITHOUT broad confirmation still waits for the pullback.
const stretched = mkTicker({ spot: 100, technicals: {
  rsi: 64, rsi5d: 60, macd: { hist: 0.4, line: 1.0, signal: 0.6 },
  volume: { rvol: 0.9, priceMove1dPct: 0.3 },
  sr: { s20: 90, r20: 110 }, sma: { sma20: 94.3, sma50: 96, sma100: 90 },  // +6% past 20D, 20D<50D (no stack)
  chartPattern: null, volRegime: { rv30Pctile: 45 } },
  _bars: mkSoftExtensionBars(100) });
const stretchedEntry = computeEntrySignal("call", 100, stretched, computeEntryTiming("call", stretched, 100, {}), { total: 5 });
ok("entry: extended w/o confirmation still waits for the pullback", stretchedEntry.now === false && stretchedEntry.signal === "wait-pullback");
// The wait trigger must be REACHABLE — a ~1.5×ATR dip floored at the 20D, never
// an unreachable mean-reversion target (the old raw-20D trigger).
ok("entry: the pullback trigger is reachable (nearby, < spot)", stretchedEntry.trigger >= 95 && stretchedEntry.trigger < 100);
// Extended 4-15% past the 20D is the SOFT band (2026-07-10 rework): the
// deterministic read still waits (keyless builds stay conservative) but the
// basis is "extended" — NOT the hard "top-guard" — so the AI final grader's
// entryVerdict may take it (momentum ride vs chase is the grader's call).
const breakout = mkTicker({ spot: 100, technicals: {
  rsi: 66, rsi5d: 62, macd: { hist: 0.6, line: 1.2, signal: 0.6 },
  volume: { rvol: 1.2, priceMove1dPct: 1.0 },                       // below the go-gate's 1.3 rvol bar
  sr: { s20: 90, r20: 112 }, sma: { sma20: 94.3, sma50: 92, sma100: 88 },
  chartPattern: null, volRegime: { rv30Pctile: 45 } },
  _bars: mkSoftExtensionBars(100) });
const breakoutTiming = computeEntryTiming("call", breakout, 100, {});
const breakoutEntry = computeEntrySignal("call", 100, breakout, breakoutTiming, { total: 8 });
ok("entry: extended breakout deterministically waits, SOFT basis (AI may take it)", breakoutTiming.state === "wait" && breakoutEntry.now === false && breakoutEntry.signal === "wait-pullback" && breakoutEntry.basis === "extended");
// A true exhaustion CONFLUENCE (extension + RSI + fast impulse + climax volume)
// is the HARD top-guard veto — one hot reading alone is not.
const parabolic = mkTicker({ spot: 100, technicals: {
  rsi: 66, rsi5d: 62, macd: { hist: 0.6, line: 1.2, signal: 0.6 },
  volume: { rvol: 1.2, priceMove1dPct: 1.0 },
  sr: { s20: 80, r20: 112 }, sma: { sma20: 85, sma50: 82, sma100: 78 },   // +17.6% past the 20D
  chartPattern: null, volRegime: { rv30Pctile: 45 } },
  _bars: mkExhaustionBars(100) });
const parabolicTiming = computeEntryTiming("call", parabolic, 100, {});
const parabolicEntry = computeEntrySignal("call", 100, parabolic, parabolicTiming, { total: 8 });
ok("entry-v2: exhaustion confluence is HARD top-guarded", parabolicTiming.hardVeto === "exhaustion" && parabolicEntry.now === false && parabolicEntry.signal === "wait-pullback" && parabolicEntry.basis === "top-guard");
ok("entry: even the parabolic trigger is reachable (ATR-scaled, not the far 20D)", parabolicEntry.trigger >= 90 && parabolicEntry.trigger < 100);
// RSI in the chase zone (72-80) is the SOFT band — even on a `go` timing state
// the deterministic read waits, but the basis is overridable.
const hotRsi = mkTicker({ spot: 100, technicals: {
  rsi: 74, rsi5d: 70, macd: { hist: 0.6, line: 1.2, signal: 0.6 },
  volume: { rvol: 1.5, priceMove1dPct: 0.8 },
  sr: { s20: 93, r20: 110 }, sma: { sma20: 99.5, sma50: 95, sma100: 90 },  // +0.5% vs 20D: NOT extended
  chartPattern: null, volRegime: { rv30Pctile: 45 } },
  _bars: mkSoftExtensionBars(100) });
const hotTiming = computeEntryTiming("call", hotRsi, 100, {});
const hotEntry = computeEntrySignal("call", 100, hotRsi, hotTiming, { total: 8 });
ok("entry-v2: a single hot/soft extension waits but is overridable", hotTiming.hardVeto == null && hotEntry.now === false && hotEntry.signal === "wait-pullback" && hotEntry.basis === "extended");
// RSI above 80 by itself is no longer a hard veto; exhaustion needs confluence.
const blowoff = mkTicker({ spot: 100, technicals: {
  rsi: 82, rsi5d: 78, macd: { hist: 0.6, line: 1.2, signal: 0.6 },
  volume: { rvol: 1.5, priceMove1dPct: 0.8 },
  sr: { s20: 93, r20: 110 }, sma: { sma20: 99.5, sma50: 95, sma100: 90 },
  chartPattern: null, volRegime: { rv30Pctile: 45 } },
  _bars: mkSoftExtensionBars(100) });
const blowoffTiming = computeEntryTiming("call", blowoff, 100, {});
const blowoffEntry = computeEntrySignal("call", 100, blowoff, blowoffTiming, { total: 8 });
ok("entry-v2: RSI 80+ alone is a soft wait, not a hard veto", blowoffTiming.hardVeto == null && blowoffEntry.now === false && blowoffEntry.signal === "wait-pullback" && blowoffEntry.basis === "extended");
// Hard vetoes survive the checklist: an avoid (knife) state and an imminent
// earnings print never read buy-now, whatever the factors say.
const knifeEntry = computeEntrySignal("call", 50, chains.KNIFE, computeEntryTiming("call", chains.KNIFE, 50, {}), { total: 8 });
ok("entry: an avoid (knife) state never reads buy-now", knifeEntry.now === false && knifeEntry.signal !== "buy-now");
const earnEntry = computeEntrySignal("call", 100, earnSoon, computeEntryTiming("call", earnSoon, 100, {}), { total: 8 });
ok("entry: imminent earnings never a buy-now (checklist can't override)", earnEntry.now === false && earnEntry.signal === "wait-event");
ok("picks: book risk in rosterMeta", picks.rosterMeta.book && picks.rosterMeta.book.account > 0);
ok("picks: deployed gross <= target", picks.rosterMeta.deployedGross <= 0.81);

// Per-name scenario and tactical reductions are post-normalization caps: unlike
// a relative tilt, their released allocation remains cash even in a tiny roster.
const sizingContract = { maxLoss: 2, mid: 2 };
const scenarioSized = [
  { total: 7, contract: sizingContract, scenarioOverlay: { sizeMultiplier: 0.5 } },
  { total: 7, contract: sizingContract, scenarioOverlay: { sizeMultiplier: 1 } },
];
applyPickSizing(scenarioSized, 1);
ok("sizing: a 50% scenario cap survives normalization",
  Math.abs(scenarioSized[0].sizing.weight / scenarioSized[1].sizing.weight - 0.5) < 1e-9);
ok("sizing: scenario-capped allocation stays cash",
  scenarioSized.reduce((sum, p) => sum + p.sizing.weight, 0) < 0.32);

const tacticalSized = [
  { total: -4, contract: sizingContract, tactical: true },
  { total: -4, contract: sizingContract, tactical: false },
];
applyPickSizing(tacticalSized, 1);
ok("sizing: tactical reduction survives normalization",
  Math.abs(tacticalSized[0].sizing.weight / tacticalSized[1].sizing.weight - PICKS_TACTICAL_SIZE_MULT) < 1e-9);
ok("sizing: tactical cap leaves unused gross in cash",
  tacticalSized.reduce((sum, p) => sum + p.sizing.weight, 0) < 0.32);

// sector cap: 4 software names, only <=3 should ship
const manySoftware = {};
for (let i = 0; i < 6; i++) manySoftware["SW" + i] = mkTicker({ spot: 100 + i, sector: "Software" });
const swPicks = buildTopPicks(manySoftware, [], null, null, null, null, 0.045, {});
const swShipped = swPicks.filter((p) => (p.sector === "Software")).length;
ok("picks: sector cap <= 3 (Tech factor cap may make it fewer)", swShipped <= 3);

// re-entry suppression
const withOpen = buildTopPicks(chains, [], null, null, null, null, 0.045, { openPositions: [{ symbol: "BULLA", side: "call" }] });
ok("picks: re-entry suppressed (BULLA has open position)", !withOpen.some((p) => p.symbol === "BULLA"));

// --- 4c. factor-trend gate (the real-loss lesson: don't pile long calls into a -----
// correlated factor that's rolling over while the broad tape barely moves) --------
// Direct unit: a Tech/AI factor mostly below its 20D SMA with a falling median 5d
// return is flagged weak; an above-20D, rising one is not; too few members can't judge.
const facRow = (sym, sma20, trend) => ({ sym, data: { spot: 100, technicals: { sma: { sma20 } }, _bars: mkBars(100, 40, trend) } });
const weakTech = ["NVDA", "AVGO", "AMD", "AMAT"].map((s) => facRow(s, 106, -0.01));   // below 20D, ~-5% 5d
const fhWeak = computeFactorTrendHealth(weakTech);
ok("factor-trend: broadly-below-20D, falling Tech/AI factor flagged weak", fhWeak["Tech/AI growth"]?.weak === true && fhWeak["Tech/AI growth"].members === 4);
const healthyTech = ["NVDA", "AVGO", "AMD", "AMAT"].map((s) => facRow(s, 94, 0.008));   // above 20D, rising
ok("factor-trend: above-20D, rising Tech/AI factor NOT weak", computeFactorTrendHealth(healthyTech)["Tech/AI growth"]?.weak === false);
ok("factor-trend: < min members -> not weak (insufficient breadth)", computeFactorTrendHealth(["NVDA", "AVGO"].map((s) => facRow(s, 106, -0.01)))["Tech/AI growth"]?.weak === false);

// Roster: a universe of actionable bullish Tech/AI CALLS whose factor is rolling
// over should have its non-strong/non-go calls factor-trend-gated, while the SAME
// names in a healthy factor are not — and a non-factor (Pharma) call is never gated.
function mkWeakTechCall(sym) {
  return mkTicker({
    spot: 100, sector: SECTORS_FOR_SYM(sym),
    // strong fundamentals keep the grade an actionable CALL despite the soft trend
    fundamentals: { earningsGrowthYoy: 35, revenueGrowthYoy: 28, targetMeanPrice: 122, numberOfAnalystOpinions: 14, analystRevisions: { upgrades: 5, downgrades: 0 }, nextEarningsDate: inEtDays(60) },
    // soft, below-20D trend (a -4% 5d slide) — weak enough to roll the factor, not a knife
    technicals: { rsi: 48, rsi5d: 50, macd: { hist: -0.1, line: 0.1, signal: 0.2 }, volume: { rvol: 1.0, priceMove1dPct: -0.6 }, sr: { s20: 96, r20: 110, s50: 92, r50: 115 }, sma: { sma20: 103, sma50: 99, sma100: 95 }, chartPattern: null, volRegime: { rv30Pctile: 45 } },
    _bars: mkPathBars(100, [-0.008, -0.008, -0.008, -0.008, -0.008, -0.008]),
  });
}
// SECTORS isn't re-exported here; map our synthetic symbols to Tech/AI sectors by hand.
function SECTORS_FOR_SYM(sym) { return ({ NVDA: "Mega-cap tech", AVGO: "Semis", AMD: "Semis", AMAT: "Semis" })[sym] || "Software"; }
const weakUniverse = { NVDA: mkWeakTechCall("NVDA"), AVGO: mkWeakTechCall("AVGO"), AMD: mkWeakTechCall("AMD"), AMAT: mkWeakTechCall("AMAT"), MEHP: mkTicker({ spot: 40, sector: "Pharma" }) };
const weakPicks = buildTopPicks(weakUniverse, [], null, null, null, null, 0.045, {});
ok("factor-trend: rosterMeta ships the factor-health snapshot", weakPicks.rosterMeta.factorTrend && weakPicks.rosterMeta.factorTrend["Tech/AI growth"]?.weak === true);
ok("factor-trend: weak-factor calls are gated (some suppressed)", weakPicks.rosterMeta.factorTrendGated.length >= 1);
ok("factor-trend: no gated name also shipped", weakPicks.every((p) => !weakPicks.rosterMeta.factorTrendGated.includes(p.symbol)));
ok("factor-trend: any shipped Tech/AI call is strong-tier + go-timed (reprieve only)", weakPicks.filter((p) => p.side === "call" && FACTOR_TECH(p.symbol)).every((p) => Math.abs(p.total) >= PICKS_TIER_STRONG && p.entryTiming.state === "go"));
function FACTOR_TECH(sym) { return ["NVDA", "AVGO", "AMD", "AMAT"].includes(sym); }
// control: the identical names in a HEALTHY (rising, above-20D) factor are not gated
function mkHealthyTechCall(sym) {
  const t = mkWeakTechCall(sym);
  t.technicals.sma = { sma20: 97, sma50: 93, sma100: 90 };
  t.technicals.rsi = 58; t.technicals.macd = { hist: 0.4, line: 1.0, signal: 0.6 };
  t._bars = mkHealthyPullbackBars(100);
  return t;
}
const healthyUniverse = { NVDA: mkHealthyTechCall("NVDA"), AVGO: mkHealthyTechCall("AVGO"), AMD: mkHealthyTechCall("AMD"), AMAT: mkHealthyTechCall("AMAT") };
const healthyPicks = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, {});
ok("factor-trend: a healthy factor gates nothing", healthyPicks.rosterMeta.factorTrend["Tech/AI growth"]?.weak === false && healthyPicks.rosterMeta.factorTrendGated.length === 0);
ok("factor-trend: a healthy factor ships more calls than the weak one", healthyPicks.length >= weakPicks.filter((p) => FACTOR_TECH(p.symbol)).length);

// --- 4d. same-run factor limit (2026-11-06): one run opens at most
// PICKS_MAX_NEW_PER_FACTOR_RUN new trades from one factor, across sectors
// (Oct 28 15:33 ET opened WDC, TSM, MU and ORCL together; all four stopped).
{
  const crossTech = { NVDA: mkHealthyTechCall("NVDA"), AMD: mkHealthyTechCall("AMD"), ORCL: mkHealthyTechCall("ORCL"), CRM: mkHealthyTechCall("CRM"), WDC: mkHealthyTechCall("WDC"), DELL: mkHealthyTechCall("DELL") };
  const ct = buildTopPicks(crossTech, [], null, null, null, null, 0.045, {});
  const act = ct.filter((p) => p.group === "actionable");
  ok("factor run cap: at most 2 new tech/AI trades in one run", act.filter((p) => FACTOR_TECH(p.symbol)).length <= PICKS_MAX_NEW_PER_FACTOR_RUN && PICKS_MAX_NEW_PER_FACTOR_RUN === 2);
  ok("factor run cap: the held-back names trace as factor-run-cap", ct.rosterMeta.factorRunCapped.every((s) => ct.rosterMeta.turnedAway.some((t) => t.sym === s && t.gate === "factor-run-cap")));
  ok("factor run cap: the limit and rule version ship in rosterMeta", ct.rosterMeta.factorRunLimit === 2 && ct.rosterMeta.capsVersion === PICKS_CAPS_VERSION);
  if (act.length >= 2) ok("factor run cap: it bites when 3+ tech names could open", ct.rosterMeta.factorRunCapped.length >= 1 || act.length <= 2);
  const pr = prioritizeAiSlots(Object.keys(crossTech).map((sym) => scoreAllTickers(crossTech, [], null, null, null, null, {}).scored.find((r) => r.sym === sym)).filter(Boolean).map((r) => ({ r, side: "call" })), { rfr: 0.045 });
  ok("factor run cap: AI slots count the same limit", pr.ready <= 2 && pr.ordered.slice(pr.ready).every((c) => c.precheck));
  // Watch ideas keep the wider factor cap; the caps module agrees.
  ok("factor run cap: actionable limit 2, watch cap 5", factorCapFor(true) === 2 && factorCapFor(false) === 5);
  ok("factor run cap: exposureCapBlock names the rule",
    exposureCapBlock({ sector: "Software", factor: "Tech/AI growth", actionable: true }, { sector: { Semis: 2 }, factor: { "Tech/AI growth": 2 } }) === "factor-run-cap"
      && exposureCapBlock({ sector: "Software", factor: "Tech/AI growth", actionable: false }, { sector: { Semis: 2 }, factor: { "Tech/AI growth": 2 } }) === null
      && exposureCapBlock({ sector: "Semis", factor: "Tech/AI growth", actionable: true }, { sector: { Semis: 3 }, factor: { "Tech/AI growth": 1 } }) === "sector-cap"
      && exposureCapBlock({ sector: "ETF", factor: null, actionable: true }, { sector: { ETF: 9 }, factor: {} }) === null);
}

// --- 4e. market mode (2026-11-07): the Owner's switch holds back NEW trades
// by side (lib/top-picks-mode.mjs). Auto changes nothing.
{
  const universe = { NVDA: mkHealthyTechCall("NVDA"), AMD: mkHealthyTechCall("AMD"), MEHP: mkTicker({ spot: 40, sector: "Pharma" }), MEHQ: mkTicker({ spot: 55, sector: "Retail" }) };
  const keyOf = (rows) => rows.filter((p) => p.group === "actionable").map((p) => p.symbol + ":" + p.side).sort().join(",");
  const base = buildTopPicks(universe, [], null, null, null, null, 0.045, {});
  const autoRun = buildTopPicks(universe, [], null, null, null, null, 0.045, { marketMode: marketModeForRun({ mode: "auto" }) });
  const noPuts = buildTopPicks(universe, [], null, null, null, null, 0.045, { marketMode: marketModeForRun({ mode: "no-puts" }) });
  const noCalls = buildTopPicks(universe, [], null, null, null, null, 0.045, { marketMode: marketModeForRun({ mode: "no-calls" }) });
  const pause = buildTopPicks(universe, [], null, null, null, null, 0.045, { marketMode: marketModeForRun({ mode: "pause" }) });
  const baseCalls = base.filter((p) => p.group === "actionable" && p.side === "call").map((p) => p.symbol);
  ok("market mode: the fixture opens at least one call under the plain rules", baseCalls.length >= 1);
  ok("market mode: Auto gives the same open picks as no mode", keyOf(autoRun) === keyOf(base) && autoRun.rosterMeta.marketModeHeld.length === 0);
  ok("market mode: the mode ships in rosterMeta", autoRun.rosterMeta.marketMode?.mode === "auto" && noCalls.rosterMeta.marketMode?.mode === "no-calls" && noCalls.rosterMeta.marketMode?.label === "No new calls");
  ok("market mode: no mode leaves rosterMeta.marketMode unset", base.rosterMeta.marketMode === undefined);
  ok("market mode: No new puts leaves calls alone", keyOf(noPuts).split(",").filter((k) => k.endsWith(":call")).join(",") === keyOf(base).split(",").filter((k) => k.endsWith(":call")).join(","));
  ok("market mode: No new puts opens no put", noPuts.every((p) => !(p.group === "actionable" && p.side === "put")));
  ok("market mode: No new calls opens no call", noCalls.every((p) => !(p.group === "actionable" && p.side === "call")));
  ok("market mode: every call that would have opened is held back", baseCalls.every((s) => noCalls.rosterMeta.marketModeHeld.includes(s)));
  ok("market mode: held names trace as market-mode", noCalls.rosterMeta.marketModeHeld.every((s) => noCalls.rosterMeta.turnedAway.some((t) => t.sym === s && t.gate === "market-mode")));
  ok("market mode: held names stay on the page as watch ideas with the reason", noCalls.rosterMeta.marketModeHeld.every((s) => {
    const p = noCalls.find((x) => x.symbol === s && x.side === "call");
    return p && p.group === "watch" && p.entry?.now === false && p.entry?.signal === "wait-mode" && /No new calls/.test(p.entry?.headline || "");
  }));
  ok("market mode: Pause opens nothing", pause.filter((p) => p.group === "actionable").length === 0 && baseCalls.every((s) => pause.rosterMeta.marketModeHeld.includes(s)));
  globalThis.__laneProbe = { universe };
  const scoredRows = scoreAllTickers(universe, [], null, null, null, null, {}).scored.map((r) => ({ r, side: r.total >= 0 ? "call" : "put" }));
  const slotsPaused = prioritizeAiSlots(scoredRows, { rfr: 0.045, marketMode: "pause" });
  const slotsNoCalls = prioritizeAiSlots(scoredRows, { rfr: 0.045, marketMode: "no-calls" });
  ok("market mode: Pause leaves no AI slot ready (the grader can skip new calls)", slotsPaused.ready === 0 && slotsPaused.ordered.every((c) => c.precheck === "market-mode"));
  ok("market mode: held-back calls never take an AI slot ahead of a ready name", slotsNoCalls.ordered.filter((c) => c.side === "call").every((c) => c.precheck === "market-mode"));
  ok("market mode: the precheck names the rule", openPickPrecheck(scoredRows[0].r, "put", false, { marketMode: "no-puts" }) === "market-mode" && openPickPrecheck(scoredRows[0].r, "put", true, { marketMode: "no-puts" }) === "tactical");
  // Shared rules (lib/top-picks-mode.mjs).
  ok("market mode: blocks() by side", marketModeBlocks("no-puts", "put") && !marketModeBlocks("no-puts", "call") && marketModeBlocks("no-calls", "call") && !marketModeBlocks("no-calls", "put")
    && marketModeBlocks("pause", "call") && marketModeBlocks("pause", "put") && !marketModeBlocks("auto", "put") && !marketModeBlocks(null, "call") && !marketModeBlocks("bogus", "put"));
  ok("market mode: a missing or bad file reads as Auto", readTopPicksModeDoc(null).mode === "auto" && readTopPicksModeDoc("{not json").mode === "auto" && readTopPicksModeDoc(JSON.stringify({ mode: "sell-everything" })).mode === "auto");
  const saved = applyTopPicksModeRequest(null, { mode: "no-puts" }, { at: "2026-11-07T12:00:00.000Z", by: "Owner" });
  ok("market mode: a save records the mode, time, who and history", saved.doc?.mode === "no-puts" && saved.doc.updatedAt === "2026-11-07T12:00:00.000Z" && saved.doc.by === "Owner" && saved.doc.history.length === 1);
  ok("market mode: a bad mode is refused", applyTopPicksModeRequest(saved.doc, { mode: "yolo" }).error === "bad mode" && applyTopPicksModeRequest(saved.doc, null).error === "bad mode");
  ok("market mode: saving the same mode again changes nothing", applyTopPicksModeRequest(saved.doc, { mode: "no-puts" }).unchanged === true);
  let hist = saved.doc;
  for (let i = 0; i < 30; i++) hist = applyTopPicksModeRequest(hist, { mode: i % 2 ? "auto" : "pause" }, { at: new Date(Date.UTC(2026, 10, 7, 13, i)).toISOString() }).doc;
  ok("market mode: history keeps the last 20 changes", hist.history.length === 20 && readTopPicksModeDoc(JSON.stringify(hist)).history.length === 20);
  ok("market mode: the engine view of a stored record", marketModeForRun(readTopPicksModeDoc(JSON.stringify(saved.doc))).label === "No new puts" && marketModeForRun(null).mode === "auto");
}

// --- 4f. owner controls (2026-11-19, lib/owner-controls.mjs): Stop new trades
// and the Avoid list hold new trades back like a market mode; Watch moves a
// ready name to the front of the AI slots; nothing in force changes nothing.
{
  const universe = { NVDA: mkHealthyTechCall("NVDA"), AMD: mkHealthyTechCall("AMD"), MEHP: mkTicker({ spot: 40, sector: "Pharma" }), MEHQ: mkTicker({ spot: 55, sector: "Retail" }) };
  const keyOf = (rows) => rows.filter((p) => p.group === "actionable").map((p) => p.symbol + ":" + p.side).sort().join(",");
  const at = "2026-11-18T15:00:00.000Z", nowMs = Date.parse(at) + 60000;
  const ctlOf = (...acts) => { let d = null; for (const b of acts) d = applyOwnerControlsRequest(d, b, { at, by: "Owner" }).doc; return activeControls(d, nowMs); };
  const base = buildTopPicks(universe, [], null, null, null, null, 0.045, {});
  const none = buildTopPicks(universe, [], null, null, null, null, 0.045, { ownerControls: ctlOf() });
  const stopped = buildTopPicks(universe, [], null, null, null, null, 0.045, { ownerControls: ctlOf({ act: "stop", confirm: true }) });
  const baseAct = base.filter((p) => p.group === "actionable");
  ok("owner controls: the fixture opens at least one pick under the plain rules", baseAct.length >= 1);
  ok("owner controls: none in force gives the same open picks", keyOf(none) === keyOf(base) && none.rosterMeta.ownerControlHeld.length === 0 && none.rosterMeta.ownerControls?.stop === false);
  ok("owner controls: Stop opens nothing and keeps the names as watch ideas", stopped.filter((p) => p.group === "actionable").length === 0
    && baseAct.every((p) => stopped.rosterMeta.ownerControlHeld.includes(p.symbol))
    && stopped.rosterMeta.ownerControlHeld.every((s) => { const p = stopped.find((x) => x.symbol === s); return p && p.group === "watch" && p.entry?.signal === "wait-owner" && /stopped by the owner/.test(p.entry?.headline || ""); }));
  ok("owner controls: held names trace as owner-control", stopped.rosterMeta.ownerControlHeld.every((s) => stopped.rosterMeta.turnedAway.some((t) => t.sym === s && t.gate === "owner-control")));
  const first = baseAct[0].symbol;
  const avoided = buildTopPicks(universe, [], null, null, null, null, 0.045, { ownerControls: ctlOf({ act: "avoid", sym: first }) });
  ok("owner controls: Avoid holds back only that stock", !avoided.some((p) => p.group === "actionable" && p.symbol === first) && avoided.rosterMeta.ownerControlHeld.join() === first
    && keyOf(avoided) === keyOf(base.filter((p) => p.symbol !== first)) && /avoid list/.test(avoided.find((p) => p.symbol === first)?.entry?.headline || ""));
  const scoredRows = scoreAllTickers(universe, [], null, null, null, null, {}).scored.map((r) => ({ r, side: r.total >= 0 ? "call" : "put" }));
  const stopSlots = prioritizeAiSlots(scoredRows, { rfr: 0.045, ownerControls: ctlOf({ act: "stop", confirm: true }) });
  ok("owner controls: Stop leaves no AI slot ready", stopSlots.ready === 0 && stopSlots.ordered.every((c) => c.precheck === "owner-control"));
  const plain = prioritizeAiSlots(scoredRows, { rfr: 0.045 });
  const readySyms = plain.ordered.slice(0, plain.ready).map((c) => c.r.sym);
  if (readySyms.length >= 2) {
    const last = readySyms.at(-1);
    const watched = prioritizeAiSlots(scoredRows, { rfr: 0.045, ownerControls: ctlOf({ act: "watch", sym: last }) });
    ok("owner controls: Watch puts a ready name first for the AI slots and lowers no bar", watched.ordered[0].r.sym === last && watched.ready === plain.ready
      && watched.ordered.slice(1, watched.ready).map((c) => c.r.sym).join() === readySyms.filter((s) => s !== last).join());
  }
  ok("owner controls: the precheck names the rule", openPickPrecheck(scoredRows[0].r, scoredRows[0].side, false, { ownerControls: ctlOf({ act: "avoid", sym: scoredRows[0].r.sym }) }) === "owner-control");
}

// --- 5. regime tilt -------------------------------------------------------
const riskOff = { indexes: { spy: { pctChange1d: -1.5 }, qqq: { pctChange1d: -1.7 } }, vix: { value: 26, trend: "rising" }, dxy: { pctChange1d: 0.8 }, tenY: { bpsChange1d: 12 } };
riskOff.macroRegime = computeMacroRegime(riskOff, null, [], { value: 18 });
ok("regime: 3 risk-off axes -> risk-off/severe", ["risk-off", "severe-risk-off"].includes(riskOff.macroRegime.state));
// Weighted composite: two LIGHTWEIGHT axes (monthly CPI ×0.5 + put/call positioning
// ×0.75) no longer trip risk-off on count alone — under the flat vote these two
// counted 2 full axes and locked the tape; weighted they sum to 1.25 effective.
const lightOff = { inflation: { yoy: 4.4, yoy3mAgo: 3.0, trend: "rising" }, putCall: { oiRatio: 9.9, volRatio: null, totalVol: 0, oiSum: 1000 } };
const lightRegime = computeMacroRegime(lightOff, null, [], null);
ok("regime: lightweight axes without core data are insufficient", lightRegime.state === "insufficient-data");
ok("regime: axis weights ship in thresholds (fed outweighs inflation)",
  lightRegime.thresholds.axisWeights.fed > lightRegime.thresholds.axisWeights.inflation);
// Screenshot-shaped audit fixture for the Market Analysis tiles. These values sit
// near several boundaries, so they catch accidental threshold/direction drift in
// the same cards whose "What moves it" drawer documents the rules.
const screenshotFedwatch = { meetings: {
  "2026-09-16": {
    "2026-07-20": { hike: 0.10, cut: 0.10 },
    "2026-07-28": { hike: 0.17, cut: 0.03 },
  },
} };
const screenshotTape = computeMacroRegime({
  indexes: {
    spy: { pctChange1d: 0.10, pctChange5d: -0.59, aboveSma20: false },
    qqq: { pctChange1d: -1.49, pctChange5d: -1.20, aboveSma20: false },
  },
  vix: { value: 19.3, pctChange1d: 1.0, trend: "rising" },
  dxy: { pctChange1d: 0.09, pctChange5d: 0.1, trend: "flat" },
  tenY: { bpsChange1d: -4.4, bpsChange5d: -2, trend: "flat" },
  crude: { pctChange1d: 0.2, pctChange5d: 0.4 },
  gold: { pctChange1d: 0.1, pctChange5d: 0.2 },
  crossAsset: { score: 1, label: "Global tape risk-on — global equities +1.83%" },
  inflation: { yoy: 3.5, yoy3mAgo: 3.4, trend: "flat" },
  unemployment: { rate: 4.2, sahm: 0.1, trend: "flat" },
  twoY: { bpsChange1d: -7.4, bpsChange5d: -3, trend: "flat" },
  move: { value: 77, pctChange1d: 0 },
  breadth: { pctAbove200: 54, pctAbove50: 55, nhnl: 0 },
  putCall: { oiRatio: 1.05, volRatio: 1.0, totalVol: 0, oiSum: 1000 },
  credit: { oas: 2.79, oasChg5d: 0.10, hygLqdChg5d: 0 },
  rotation: { spread: -4.00 },
}, screenshotFedwatch, [], { score: 40, rating: "fear", previous: { close: 41 } }, [
  { title: "New tariffs announced", date: new Date().toISOString() },
]);
ok("regime screenshot: mixed SPY/QQQ stays neutral above the −0.8% average trigger", screenshotTape.axes.indexes.score === 0);
ok("regime screenshot: VIX 19.3 rising votes −1", screenshotTape.axes.vix.score === -1);
ok("regime screenshot: small DXY and long-yield moves stay neutral", screenshotTape.axes.dxy.score === 0 && screenshotTape.axes.yields.score === 0);
ok("regime screenshot: +14pt FedWatch drift votes −2", screenshotTape.axes.fed.score === -2);
ok("regime screenshot: calm commodities and CPI/jobs stay neutral", screenshotTape.axes.commodity.score === 0 && screenshotTape.axes.inflation.score === 0);
ok("regime screenshot: Fear & Greed 40 and −7.4bp 2Y stay neutral", screenshotTape.axes.sentiment.score === 0 && screenshotTape.axes.twoY.score === 0);
ok("regime screenshot: MOVE 77 votes +1", screenshotTape.axes.bondVol.score === 1);
ok("regime screenshot: breadth 54% and put/call 1.05 stay neutral", screenshotTape.axes.breadth.score === 0 && screenshotTape.axes.putCall.score === 0);
ok("regime screenshot: tight-but-widening HY OAS stays neutral", screenshotTape.axes.credit.score === 0);
ok("regime screenshot: −4pp defensive rotation with neutral indexes votes −2", screenshotTape.axes.rotation.score === -2);
ok("regime: detectMarketRegime maps to risk-off", detectMarketRegime({}, riskOff) === "risk-off");
const picksOff = buildTopPicks(chains, [], null, null, riskOff, null, 0.045, {});
const putShareOff = picksOff.length ? picksOff.filter((p) => p.side === "put").length / picksOff.length : 0;
const putShareNeutral = picks.length ? picks.filter((p) => p.side === "put").length / picks.length : 0;
ok("regime: risk-off tilts the book more bearish (put share up or equal)", putShareOff >= putShareNeutral);
ok("regime: risk-off de-grosses", picksOff.length === 0 || picksOff.rosterMeta.deployedGross <= picks.rosterMeta.deployedGross + 1e-9);
const riskOnOverlayInput = {
  asOf: "2026-08-07T20:00:00.000Z",
  macroRegime: {
    state: "risk-on", stress: 4, grossMult: 1,
    axes: {
      breadth: { score: 1, label: "Breadth supportive" },
      credit: { score: 1, label: "HY spreads tight" },
      vix: { score: -1, label: "VIX warning" },
    },
  },
  scenarioEngine: {
    builtAtIso: "2026-08-07T20:00:00.000Z",
    transition: {
      probabilities: { riskOffShiftPct: 15, riskOnContinuationPct: 70, riskOnExhaustionPct: 15 },
      fragility: { warningCount: 0, leadingCount: 4 },
    },
    decision: { grossMultiplier: 1 },
    scenarios: [{ key: "continuation", name: "Risk-on continuation" }],
    sensitivities: [
      { symbol: "ALIGN", scenarios: { continuation: { mid: 3 } } },
      { symbol: "AGAINST", scenarios: { continuation: { mid: -3 } } },
    ],
  },
};
const alignedCallOverlay = computeRegimeOverlay(riskOnOverlayInput, "ALIGN", "call", 5);
const againstPutOverlay = computeRegimeOverlay(riskOnOverlayInput, "ALIGN", "put", -5);
ok("regime overlay: market score/bias are continuous and side-aware",
  alignedCallOverlay.riskScore > 50 && alignedCallOverlay.bias > 0
    && Math.abs(alignedCallOverlay.adjustedTotal) > 5
    && Math.abs(againstPutOverlay.adjustedTotal) < 5);
ok("regime overlay: primary-scenario alignment and selected tape inputs ship as structured audit",
  alignedCallOverlay.alignment === "with-primary"
    && againstPutOverlay.alignment === "against-primary"
    && alignedCallOverlay.primaryScenario?.impactMidPct === 3
    && alignedCallOverlay.tapeSignals.length === 3);
const againstPrimaryCallOverlay = computeRegimeOverlay(riskOnOverlayInput, "AGAINST", "call", 5);
const strongAgainstPrimaryCallOverlay = computeRegimeOverlay(riskOnOverlayInput, "AGAINST", "call", 7);
ok("regime overlay: high-gross continuation is recognized deterministically",
  isDominantHighGrossContinuation(riskOnOverlayInput));
ok("regime overlay: dominant continuation cannot boost an against-primary name",
  againstPrimaryCallOverlay.alignment === "against-primary"
    && againstPrimaryCallOverlay.adjustedTotal === 4.5
    && strongAgainstPrimaryCallOverlay.adjustedTotal === 6.5);
ok("regime gate: against-primary requires Strong pre-overlay conviction",
  !regimePrimaryGateClears({ preRegimeTotal: 5, total: 5, regimeOverlay: againstPrimaryCallOverlay }, riskOnOverlayInput)
    && regimePrimaryGateClears({ preRegimeTotal: 7, total: 6.5, regimeOverlay: strongAgainstPrimaryCallOverlay }, riskOnOverlayInput));
const nearAligned = { sym: "ALIGNED", total: 5, regimeOverlay: { alignment: "with-primary" } };
const nearNeutral = { sym: "NEUTRAL", total: 5.1, regimeOverlay: { alignment: "neutral" } };
const materiallyStrongerNeutral = { ...nearNeutral, total: 5.3 };
ok("regime rank: dominant continuation favors alignment beyond an exact tie",
  compareRegimeCandidates(nearAligned, nearNeutral, riskOnOverlayInput) < 0);
ok("regime rank: bounded alignment nudge cannot override material conviction",
  compareRegimeCandidates(nearAligned, materiallyStrongerNeutral, riskOnOverlayInput) > 0);
ok("regime rank: alignment preference never jumps the Strong tier",
  compareRegimeCandidates(
    { ...nearAligned, total: 6.9 },
    { ...nearNeutral, total: 7 },
    riskOnOverlayInput,
  ) > 0);
const lowGrossContinuationInput = {
  ...riskOnOverlayInput,
  scenarioEngine: { ...riskOnOverlayInput.scenarioEngine, decision: { grossMultiplier: 0.75 } },
};
ok("regime gate/rank: primary preference is conditional on a high gross cap",
  !isDominantHighGrossContinuation(lowGrossContinuationInput)
    && regimePrimaryGateClears({ preRegimeTotal: 5, total: 5, regimeOverlay: againstPrimaryCallOverlay }, lowGrossContinuationInput)
    && compareRegimeCandidates(nearAligned, nearNeutral, lowGrossContinuationInput) > 0);
const belowBarOverlay = computeRegimeOverlay(riskOnOverlayInput, "ALIGN", "call", 3.9);
const subStrongOverlay = computeRegimeOverlay(riskOnOverlayInput, "ALIGN", "call", 6.5);
ok("regime overlay: support cannot recruit below the trade bar or promote into Strong",
  belowBarOverlay.adjustedTotal === 3.9 && subStrongOverlay.adjustedTotal < 7);
const adverseNoFlip = computeRegimeOverlay(riskOnOverlayInput, "ALIGN", "put", -0.2);
ok("regime overlay: adverse pressure can neutralize but never flip the formed side",
  adverseNoFlip.adjustedTotal <= 0 && adverseNoFlip.adjustedTotal >= -0.2);
const missingForwardOverlay = computeRegimeOverlay({ macroRegime: { state: "risk-on", stress: 4, grossMult: 1 } }, "ALIGN", "call", 5);
ok("regime overlay: missing forward probabilities cannot manufacture a positive boost",
  missingForwardOverlay.bias === 0 && missingForwardOverlay.adjustedTotal === 5);
const regimeGrade = buildGradesIndex({ ALIGN: mkTicker() }, [], null, null, riskOnOverlayInput, null, {}).ALIGN;
ok("regime overlay: every grade carries pre/post totals and the canonical audit object",
  regimeGrade.regimeOverlay?.alignment === "with-primary"
    && regimeGrade.preRegimeTotal != null
    && regimeGrade.regimeOverlay.adjustedTotal === regimeGrade.total);
// A tactical put is a DEFENSIVE trade — its thin single-name thesis must NOT
// collapse it to a contract-less "no recommendation"; it always carries a structure.
ok("regime: tactical puts carry a real contract (never 'none'), in the watch group",
  picksOff.filter((p) => p.tactical).every((p) => p.contract && p.strategy.type !== "none" && p.group === "watch" && p.classification === "moderate"));
// persistence
const persisted = applyMacroRegimePersistence(computeMacroRegime({ indexes: { spy: { pctChange1d: 1 }, qqq: { pctChange1d: 1 } }, vix: { value: 13, trend: "flat" }, dxy: { pctChange1d: -0.7 } }, null, []), { state: "severe-risk-off" });
ok("regime: persistence holds a recovering state one build", persisted.persisted === true);

// The approved +25% target applies to longs/debits, credit remains +50%.
for (const structure of ["long", "debit_vertical"]) {
  for (const pnl of [20, 24.99]) ok(`exit: ${structure} +${pnl}% stays open under TP25`, resolvePickOutcome({ structure, modeledOptPnlPct: pnl }) === null);
  ok(`exit: ${structure} +25% closes at TP25`, resolvePickOutcome({ structure, modeledOptPnlPct: 25 })?.status === "hit-tp-prem");
}
ok("exit: frozen policy remains auditable", resolvePickOutcome({ modeledOptPnlPct: 22, exitPolicy: { takeProfitPct: 20, stopPct: 50 } })?.status === "hit-tp-prem");

// --- 6. resolvePickOutcome ------------------------------------------------

const summerExpiry = Date.UTC(2026, 6, 17) / 1000;
const winterExpiry = Date.UTC(2026, 0, 16) / 1000;
ok("expiry clock: summer close is 20:00Z", expiryCloseEpochSec(summerExpiry) === Date.UTC(2026, 6, 17, 20) / 1000);
ok("expiry clock: winter close is 21:00Z", expiryCloseEpochSec(winterExpiry) === Date.UTC(2026, 0, 16, 21) / 1000);
ok("expiry clock: summer contract remains open before New York close", resolvePickOutcome({ modeledOptPnlPct: 5, expSec: summerExpiry, entrySec: Date.UTC(2026, 6, 16) / 1000, nowSec: Date.UTC(2026, 6, 17, 19, 59) / 1000 }) === null);
ok("expiry clock: summer contract expires at New York close", resolvePickOutcome({ modeledOptPnlPct: 5, expSec: summerExpiry, entrySec: Date.UTC(2026, 6, 16) / 1000, nowSec: Date.UTC(2026, 6, 17, 20) / 1000 })?.status === "expired");
ok("expiry clock: winter contract remains open through 20:59Z", resolvePickOutcome({ modeledOptPnlPct: 5, expSec: winterExpiry, entrySec: Date.UTC(2026, 0, 15) / 1000, nowSec: Date.UTC(2026, 0, 16, 20, 59) / 1000 }) === null);
ok("expiry clock: winter contract expires at 21:00Z", resolvePickOutcome({ modeledOptPnlPct: 5, expSec: winterExpiry, entrySec: Date.UTC(2026, 0, 15) / 1000, nowSec: Date.UTC(2026, 0, 16, 21) / 1000 })?.status === "expired");
ok("expiry clock: Black-Scholes T uses the same summer close", yearsToExpiry(summerExpiry, Date.UTC(2026, 6, 17, 19) / 1000) > 0 && yearsToExpiry(summerExpiry, Date.UTC(2026, 6, 17, 20) / 1000) < 0.00001);
const expiryGexFixture = { [summerExpiry]: { c: [{ s: 100, oi: 1000, iv: 0.3 }], p: [] } };
ok("expiry clock: GEX includes the contract before summer close", computeGexSummary(expiryGexFixture, 100, { now: Date.UTC(2026, 6, 17, 19, 59) }) != null);
ok("expiry clock: GEX drops the contract at summer close", computeGexSummary(expiryGexFixture, 100, { now: Date.UTC(2026, 6, 17, 20) }) == null);

const fridayEvent = "2026-08-07";
const fridayExpiry = Date.UTC(2026, 7, 7) / 1000;
const followingExpiry = Date.UTC(2026, 7, 14) / 1000;
const earningsMoveFixture = {
  spot: 100,
  chains: {
    [fridayExpiry]: { c: [{ s: 100, b: 1, a: 1 }], p: [{ s: 100, b: 1, a: 1 }] },
    [followingExpiry]: { c: [{ s: 100, b: 5, a: 5 }], p: [{ s: 100, b: 5, a: 5 }] },
  },
};
ok("earnings move: Friday AM print may use same-day expiry", computeImpliedMoveForDate(earningsMoveFixture, fridayEvent, "AM")?.expiry === fridayExpiry);
ok("earnings move: BMO alias may use same-day expiry", computeImpliedMoveForDate(earningsMoveFixture, fridayEvent, "BMO")?.expiry === fridayExpiry);
ok("earnings move: Friday PM print uses following expiry", computeImpliedMoveForDate(earningsMoveFixture, fridayEvent, "PM")?.expiry === followingExpiry);
ok("earnings move: unknown Friday session conservatively uses following expiry", computeImpliedMoveForDate(earningsMoveFixture, fridayEvent, "TBD")?.expiry === followingExpiry);
// AM prints anchor to the real 09:30 ET open in both seasons, so the 10:00 ET
// bake is always after the print and never re-stamps the pre-print straddle.
ok("earnings anchor: summer AM print = 09:30 EDT (13:30Z)", earningsAnchorMs("2026-10-23", "AM") === Date.parse("2026-10-23T13:30:00Z"));
ok("earnings anchor: winter AM print = 09:30 EST (14:30Z)", earningsAnchorMs("2026-11-06", "AM") === Date.parse("2026-11-06T14:30:00Z"));
ok("earnings anchor: summer 10:00 ET bake is after an AM print", earningsAnchorMs("2026-10-23", "AM") < Date.parse("2026-10-23T14:00:00Z"));
ok("earnings anchor: prior-day 16:10 ET bake is before an AM print", earningsAnchorMs("2026-10-23", "AM") > Date.parse("2026-10-22T20:10:00Z"));
ok("earnings anchor: PM print unchanged", earningsAnchorMs("2026-10-23", "PM") === Date.parse("2026-10-23T21:00:00Z"));
const amFixEntry = { events: [
  { date: "2026-10-23", session: "AM", epsActual: 4.1, ivPre: 0.2848, ivPost: 0.2841, impliedMovePct: 0.0169 },
  { date: "2026-07-17", session: "AM", epsActual: 3.9, ivPre: 0.36, ivPost: 0.27, impliedMovePct: 0.052 },
  { date: "2026-01-23", session: "AM", epsActual: 3.6, ivPre: 0.25, ivPost: 0.25, impliedMovePct: 0.02 },
  { date: "2026-10-22", session: "PM", epsActual: 1.1, ivPre: 0.30, ivPost: 0.30, impliedMovePct: 0.03 },
] };
ok("AM stamp repair: drops one post-open summer stamp", repairSummerAmStamps(amFixEntry, "2026-11-07") === 1);
ok("AM stamp repair: the post-open stamp is cleared for a crush estimate", amFixEntry.events[0].ivPre === undefined && amFixEntry.events[0].impliedMovePct === undefined && amFixEntry.events[0].ivPost === 0.2841);
ok("AM stamp repair: a real pre-print stamp, a winter print and a PM print are kept", amFixEntry.events[1].impliedMovePct === 0.052 && amFixEntry.events[2].impliedMovePct === 0.02 && amFixEntry.events[3].impliedMovePct === 0.03);
ok("AM stamp repair: runs once", repairSummerAmStamps(amFixEntry, "2026-11-07") === 0);

const filingFixture = {
  filings: { recent: {
    form: ["13F-HR/A", "13F-HR", "13F-HR", "13F-HR"],
    filingDate: ["2026-07-20", "2026-05-14", "2026-02-13", "2025-11-14"],
    reportDate: ["2026-03-31", "2026-03-31", "2025-12-31", "2025-09-30"],
    accessionNumber: ["amended", "original", "prior", "older"],
    primaryDocument: ["a.xml", "o.xml", "p.xml", "old.xml"],
  } },
};
const exactQuarter = findLatestTwo13Fs(filingFixture, "2026-03-31");
ok("13F: newest amendment wins within the exact target period", exactQuarter[0]?.accessionNumber === "amended");
ok("13F: target period pairs with its exact predecessor", exactQuarter[1]?.reportDate === "2025-12-31");
ok("13F: a lagging firm cannot leak a different quarter under the global label", findLatestTwo13Fs(filingFixture, "2026-06-30").length === 0);
ok("13F: failed prior fetch cannot fabricate all-current holdings as buys", !canDiff13FFirmSnapshot({ latest: {}, latestFetchOk: true, latestHoldings: [{}], prior: {}, priorFetchOk: false }));
ok("13F: genuine first-time filer may diff against an empty predecessor", canDiff13FFirmSnapshot({ latest: {}, latestFetchOk: true, latestHoldings: [{}], prior: null, priorFetchOk: true }));

const retainedForm4 = { accessionNumber: "old-accession", symbol: "TEST", ownerName: "A", transactionDate: "2026-07-15", code: "P", shares: 10, price: 5, value: 50 };
const expiredForm4 = { ...retainedForm4, accessionNumber: "expired", transactionDate: "2026-01-01" };
ok("Form 4: transient zero-fresh outage retains in-window cached rows", mergeForm4TransactionRows([retainedForm4], [], "2026-06-01").length === 1);
ok("Form 4: retention still drops rows outside the lookback", mergeForm4TransactionRows([retainedForm4, expiredForm4], [], "2026-06-01").length === 1);
// Current exit policy: flat +25% TP / -50% stop, scale-out opt-in (off by default).
ok("exit: -55% option -> hit-stop loss", resolvePickOutcome({ modeledOptPnlPct: -55, entrySec: nowSec - dayMs / 1000, nowSec })?.outcome === "loss");
ok("exit: -35% option -> stays open (stop now -50%)", resolvePickOutcome({ modeledOptPnlPct: -35, entrySec: nowSec - dayMs / 1000, nowSec }) === null);
ok("exit: +25% option -> hard take-profit win (scale-out off by default)", resolvePickOutcome({ modeledOptPnlPct: 25, entrySec: nowSec - dayMs / 1000, nowSec })?.status === "hit-tp-prem");
ok("exit: +5% still open -> null", resolvePickOutcome({ modeledOptPnlPct: 5, entrySec: nowSec - 2 * 86400, nowSec }) === null);
// No time stop: a slightly-red position two weeks in stays open — the trade is
// held for as long as the thesis is intact and the contract hasn't expired.
ok("exit: 14d held, underwater, thesis intact -> stays open (time stop retired)", resolvePickOutcome({ modeledOptPnlPct: -5, entrySec: nowSec - 15 * 86400, nowSec }) === null);
// No pre-earnings exit: an imminent print alone never closes a trade.
ok("exit: earnings tomorrow, thesis intact -> stays open (pre-earnings exit retired)", resolvePickOutcome({ modeledOptPnlPct: -5, earningsAheadDays: 1, entrySec: nowSec - 2 * 86400, nowSec }) === null);
// Thesis invalidation IS an exit: a broken thesis closes at the current mark.
{
  const r = resolvePickOutcome({ modeledOptPnlPct: -5, thesisBroken: true, entrySec: nowSec - 2 * 86400, nowSec });
  ok("exit: thesis broken -> thesis-broken loss", !!r && r.status === "thesis-broken" && r.outcome === "loss");
}
ok("exit: thesis broken while green -> thesis-broken win", resolvePickOutcome({ modeledOptPnlPct: 8, thesisBroken: true, entrySec: nowSec - 2 * 86400, nowSec }).outcome === "win");
// Scale-out + runner trail: banked half at +22, peak +40 -> trail floor 15;
// a fade to +10 closes as trail-stop and the blend (0.5*22 + 0.5*10 = +16) wins.
{
  const r = resolvePickOutcome({ modeledOptPnlPct: 10, scaledOutPnlPct: 22, peakPnlPct: 40, entrySec: nowSec - 2 * 86400, nowSec });
  ok("exit: armed runner fades to the trail -> trail-stop win", !!r && r.status === "trail-stop" && r.outcome === "win");
}
// With the flat TP live (scale-out off by default), an armed runner at/above the
// +25% gate resolves as a hard TP; between the trail floor and the gate it stays open.
ok("exit: armed runner between trail floor and TP -> stays open", resolvePickOutcome({ modeledOptPnlPct: 18, scaledOutPnlPct: 22, peakPnlPct: 40, entrySec: nowSec - 2 * 86400, nowSec }) === null);
ok("exit: armed runner at +30 -> flat TP closes it (scale-out off)", resolvePickOutcome({ modeledOptPnlPct: 30, scaledOutPnlPct: 22, peakPnlPct: 40, entrySec: nowSec - 2 * 86400, nowSec })?.status === "hit-tp-prem");
// An armed trade can't round-trip to a net loss: peak 22, gap to -2 -> the
// breakeven floor closes it, blend 0.5*22 + 0.5*(-2) = +10 -> win.
{
  const r = resolvePickOutcome({ modeledOptPnlPct: -2, scaledOutPnlPct: 22, peakPnlPct: 22, entrySec: nowSec - 2 * 86400, nowSec });
  ok("exit: armed trade gapping red still banks the half -> win", !!r && r.status === "trail-stop" && r.outcome === "win");
}
// The exit ladder's stock stop is enforced: a call whose spot closed through
// the cut level resolves even though the premium never printed -30% at a mark.
{
  const r = resolvePickOutcome({ modeledOptPnlPct: -12, isCall: true, cur: 88, stopUnder: 90, entrySec: nowSec - 2 * 86400, nowSec });
  ok("exit: stock stop breach -> hit-stop-under loss", !!r && r.status === "hit-stop-under" && r.outcome === "loss");
}
ok("exit: spot above the stock stop -> untouched", resolvePickOutcome({ modeledOptPnlPct: -12, isCall: true, cur: 95, stopUnder: 90, entrySec: nowSec - 2 * 86400, nowSec }) === null);

// --- 7. history / churn / roster builders (no runtime errors + shapes) -----
const gh = diffGradesHistory({ latest: {}, changes: [] }, grades, new Date().toISOString());
ok("history: diffGradesHistory returns latest+changes", gh.latest && Array.isArray(gh.changes));
const changes = buildPicksChanges({}, grades, new Date().toISOString(), null);
ok("churn: buildPicksChanges returns events array", Array.isArray(changes));
const roster = buildPicksRoster(picks, [], {}, grades, new Date().toISOString(), false);
ok("roster: buildPicksRoster shape", roster.roster && Array.isArray(roster.roster) && Array.isArray(roster.exited));
// Roster (Top 10 — Picks in & out) tracks ONLY actionable picks — watch/ideas
// are not enrolled, matching the scorecard. A mixed set yields actionable-only.
{
  const mixed = [
    { symbol: "ACTA", side: "put", total: -9, group: "actionable", recommendation: { tier: "Strong put" }, pillars: {} },
    { symbol: "WCHB", side: "call", total: 5, group: "watch", recommendation: { tier: "Call" }, pillars: {} },
  ];
  const r = buildPicksRoster(mixed, [], {}, grades, new Date().toISOString(), false);
  ok("roster: tracks only actionable picks (watch excluded)",
    r.roster.length === 1 && r.roster[0].symbol === "ACTA" && !r.roster.some((x) => x.symbol === "WCHB"));
  // A name demoted actionable→watch leaves the roster (prior actionable filtered too).
  const r2 = buildPicksRoster(mixed.filter((p) => p.group === "actionable"), mixed, {}, grades, new Date().toISOString(), false);
  ok("roster: prior watch picks are not counted as exited", !r2.exited.some((x) => x.symbol === "WCHB"));
}
const gd = appendGradesDaily({ days: [] }, grades, new Date().toISOString());
ok("daily: appendGradesDaily upserts a day", gd.days.length === 1 && gd.days[0].totals.BULLA != null);
{
  const today = new Date().toISOString();
  const sh = { v: 1, keys: ["r21"], rows: { BULLA: [1.5] } };
  const withShadow = appendGradesDaily({ days: [] }, grades, today, sh);
  ok("daily: the shadow block rides the day's row", withShadow.days[0].shadow?.rows?.BULLA?.[0] === 1.5);
  const regen = appendGradesDaily(withShadow, grades, today);
  ok("daily: a later upsert without shadow keeps the day's shadow", regen.days[0].shadow?.rows?.BULLA?.[0] === 1.5 && regen.days[0].totals.BULLA != null);
  const old = Array.from({ length: 180 }, (_, i) => ({ date: `2025-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}`, totals: { BULLA: 1 }, shadow: sh }));
  const verdicts = { "shadow:r21": [{ on: "2026-05-14", verdict: "fail" }] };
  const trimmed = appendGradesDaily({ days: old, verdicts }, grades, today, sh);
  ok("daily: only the newest 160 rows keep shadow, totals stay on every row",
    trimmed.days.filter((d) => d.shadow).length === 160 && trimmed.days.every((d) => d.totals) && !trimmed.days[0].shadow);
  ok("daily: the verdicts already given stay in the file (lib/pass-rule.mjs)", JSON.stringify(trimmed.verdicts) === JSON.stringify(verdicts) && !("verdicts" in withShadow));
}

const rh = appendRegimeHistory({ days: [] }, riskOff.macroRegime, "put", new Date().toISOString());
ok("regime-history: appendRegimeHistory upserts a day", rh.days.length === 1 && rh.days[0].state);
ok("regime-history: public rows omit Top-Picks lean", !("lean" in rh.days[0]) && !("picks" in rh.days[0]));
applyPickFirstSeen(picks, [], new Date().toISOString());
ok("tenure: applyPickFirstSeen stamps firstSeen", picks.length === 0 || picks.every((p) => p.firstSeen));
const emptyCurrentRoster = [];
emptyCurrentRoster.rosterMeta = { tradeCut: 6, macroRegime: { state: "risk-off" } };
const emptyCurrentPayload = buildTopPicksPayload(emptyCurrentRoster, "2026-08-08T20:00:00.000Z");
ok("picks payload: zero current candidates publish an honestly empty roster",
  emptyCurrentPayload.picks.length === 0
    && emptyCurrentPayload.minConviction === 6
    && emptyCurrentPayload.rosterMeta === emptyCurrentRoster.rosterMeta
    && !("stale" in emptyCurrentPayload)
    && !("stalePicksFromIso" in emptyCurrentPayload));
ok("edge: computeEdgeScale handles empty/negative", computeEedge());
function computeEedge() { return computeEdgeScale(null) === 1 && computeEdgeScale([{ outcome: "loss", optionPnlPct: -40 }, { outcome: "loss", optionPnlPct: -40 }]) < 1; }
// Edge-governed selection bar: no/insufficient/positive history keeps the base
// bar; a materially negative realized edge (the live ~33%-win-rate state) stands
// the bar up so the roster ships only higher-conviction names.
const mkClosed = (n, pnl, exitDate = new Date(Date.now() - 86400000).toISOString()) => Array.from({ length: n }, () => ({ outcome: pnl >= 0 ? "win" : "loss", optionPnlPct: pnl, exitDate }));
ok("edge gate: null / too-few-decided keep base bar",
  edgeGatedConviction(null).bar === PICKS_MIN_CONVICTION && edgeGatedConviction(mkClosed(5, -30)).bar === PICKS_MIN_CONVICTION);
ok("edge gate: positive edge keeps base bar", edgeGatedConviction(mkClosed(20, 12)).bar === PICKS_MIN_CONVICTION);
ok("edge gate: realistic 33% WR (edge≈−13%) raises the bar",
  edgeGatedConviction([...mkClosed(8, 20), ...mkClosed(16, -30)]).bar > PICKS_MIN_CONVICTION);
ok("edge gate: deeply negative edge stands down to Strong", edgeGatedConviction(mkClosed(20, -20)).bar === PICKS_TIER_STRONG);
ok("edge gate: forced 'dropped' closes don't move the bar",
  edgeGatedConviction([...mkClosed(20, 12), ...mkClosed(30, -40).map((c) => ({ ...c, status: "dropped" }))]).bar === PICKS_MIN_CONVICTION);
{
  // 10-day look-back: old losses can't hold the bar up, recent ones still do.
  const now = "2026-10-27T19:30:00.000Z";
  const daysAgo = (d) => new Date(Date.parse(now) - d * 86400000).toISOString();
  ok("edge gate: losses older than 10 days no longer raise the bar",
    edgeGatedConviction(mkClosed(20, -20, daysAgo(11)), now).bar === PICKS_MIN_CONVICTION
      && edgeGatedConviction(mkClosed(20, -20, daysAgo(11)), now).n === 0);
  ok("edge gate: a losing last 10 days still raises the bar to Strong",
    edgeGatedConviction([...mkClosed(20, -20, daysAgo(3)), ...mkClosed(40, 30, daysAgo(25))], now).bar === PICKS_TIER_STRONG);
  ok("edge gate: a winning last 10 days ignores an older losing streak",
    edgeGatedConviction([...mkClosed(14, 15, daysAgo(2)), ...mkClosed(40, -40, daysAgo(20))], now).bar === PICKS_MIN_CONVICTION);
  ok("edge gate: undated closes are left out and the window is reported",
    edgeGatedConviction(mkClosed(20, -20).map(({ exitDate, ...c }) => c), now).n === 0
      && edgeGatedConviction(mkClosed(20, -20, daysAgo(1)), now).windowDays === 10);
}
const debitR = { outcome: "loss", optionPnlPct: -50, contract: { structure: "long", mid: 2, maxLoss: 2 } };
const creditR = { outcome: "loss", optionPnlPct: -50, contract: { structure: "credit_vertical", mid: 1, netCredit: 1, maxLoss: 4 } };
ok("edge: credit P&L is scored vs maxLoss, not vs the credit",
  Math.abs(realizedOptionEdge([debitR, creditR]) - ((-50 + -12.5) / 2)) < 1e-6);
// The gate flows through buildTopPicks via opts.priorClosed and is surfaced in meta.
const gatedPicks = buildTopPicks(chains, [], null, null, null, null, 0.045, { priorClosed: mkClosed(20, -20) });
ok("edge gate: buildTopPicks raises rosterMeta.tradeCut on a losing book",
  gatedPicks.rosterMeta.tradeCut === PICKS_TIER_STRONG && gatedPicks.rosterMeta.edgeGate && gatedPicks.rosterMeta.edgeGate.bar === PICKS_TIER_STRONG);

// --- 12. strategy selection + thesis enrichment + verticals ----------------
ok("strategy: every pick carries a strategy {type}", picks.length === 0 || picks.every((p) => p.strategy && ["long", "debit", "credit", "none"].includes(p.strategy.type)));
ok("strategy: a recommended pick has a known contract structure", picks.every((p) => p.strategy.type === "none" ? p.contract == null : ["long", "debit_vertical", "credit_vertical"].includes(p.contract.structure)));
ok("strategy: every shipped debit vertical pays >= 1x its risk", picks.every((p) => p.contract?.structure !== "debit_vertical" || (p.contract.rewardRisk >= 1 && p.contract.maxProfit >= p.contract.maxLoss)));
ok("strategy: rosterMeta.structurePolicy names the structure rule in force",
  picks.rosterMeta?.structurePolicy?.singlesDefault === SD && picks.rosterMeta.structurePolicy.version === PICKS_STRUCTURE_POLICY_VERSION
    && Array.isArray(picks.rosterMeta.costCapped));
ok("strategy: no shipped single costs more than the per-contract cap",
  !SD || !(PICKS_SINGLE_MAX_COST > 0) || picks.every((p) => p.contract?.structure !== "long" || (singleContractCost(p.contract) ?? 0) <= PICKS_SINGLE_MAX_COST));
ok("thesis: thesisCard has marketRead/conviction/hasSolidThesis", picks.every((p) => p.thesisCard && p.thesisCard.marketRead && typeof p.thesisCard.hasSolidThesis === "boolean" && !!p.thesisCard.conviction));
ok("thesis: marketRead.support is a known verdict", picks.every((p) => ["supports", "against", "neutral"].includes(p.thesisCard.marketRead.support)));
ok("thesis: thesisCard.strategy mirrors the pick strategy", picks.every((p) => p.thesisCard.strategy && p.thesisCard.strategy.type === p.strategy.type));
ok("thesis: works + invalidators present", picks.every((p) => Array.isArray(p.thesisCard.works) && Array.isArray(p.thesisCard.invalidators) && p.thesisCard.invalidators.length > 0));
// thesis v2 — quality score, the 6-section split, the edge, the matrix classification
ok("thesis: thesisQuality {score,tier,checklist} present", picks.every((p) => { const q = p.thesisCard.thesisQuality; return q && typeof q.score === "number" && ["strong", "moderate", "weak"].includes(q.tier) && Array.isArray(q.checklist) && q.checklist.length === 5; }));
ok("thesis: edge {hasEdge,text} present", picks.every((p) => p.thesisCard.edge && typeof p.thesisCard.edge.hasEdge === "boolean" && !!p.thesisCard.edge.text));
ok("thesis: companyDrivers + confirmation arrays present", picks.every((p) => Array.isArray(p.thesisCard.companyDrivers) && Array.isArray(p.thesisCard.confirmation)));
ok("thesis: classification + group surfaced on the pick", picks.every((p) => ["actionable", "waitEntry", "moderate", "highGradeWeakThesis", "idea"].includes(p.classification) && ["actionable", "watch"].includes(p.group)));
ok("thesis: hasSolidThesis === (tier strong)", picks.every((p) => p.thesisCard.hasSolidThesis === (p.thesisCard.thesisQuality.tier === "strong")));
// the grade × thesis MATRIX invariants must hold for every shipped pick
ok("matrix: actionable ⇔ strong grade + strong thesis + a contract", picks.every((p) => p.group === "actionable" ? (Math.abs(p.total) >= PICKS_TIER_STRONG && p.thesisCard.thesisQuality.tier === "strong" && !!p.contract && p.strategy.type !== "none") : true));
ok("matrix: a weak thesis ⇒ no strategy, no contract, watch group", picks.every((p) => p.thesisCard.thesisQuality.tier === "weak" ? (p.strategy.type === "none" && p.contract == null && p.group === "watch") : true));
ok("roster: rosterMeta.groups counts the two tiers", picks.rosterMeta && picks.rosterMeta.groups && (picks.rosterMeta.groups.actionable + picks.rosterMeta.groups.watch) === picks.length);

// --- 12b. thesis-quality rubric / strategy gate / matrix (unit) -------------
const mkR = (total, p) => ({ sym: "Z", total, data: { ivRank: p.iv || null, ivSurface: p.surface || null, technicals: p.rv30 != null ? { volRegime: { rv30: p.rv30 } } : undefined }, pillars: p.pillars, drivers: p.drivers });
const mrSup = { support: "supports", group: "broad", drivers: [] };
const mrNeu = { support: "neutral", group: "broad", drivers: [] };
// multi-pillar + supportive macro -> strong
const rMulti = mkR(8, { pillars: { fundamentals: { signals: [{ key: "epsGrowth", score: 2 }] }, technicals: { signals: [{ key: "macd", score: 1 }] }, mechanicals: { signals: [{ key: "unusualFlow", score: 1 }] }, narrative: { signals: [] } }, drivers: [{ key: "epsGrowth", label: "EPS growth", score: 2 }, { key: "macd", label: "MACD", score: 1 }, { key: "unusualFlow", label: "Unusual flow", score: 1 }] });
const worksMulti = [{ key: "epsGrowth", pillarKey: "fundamentals" }, { key: "macd", pillarKey: "technicals" }, { key: "unusualFlow", pillarKey: "mechanicals" }];
ok("rubric: multi-pillar + supportive macro → strong", assessThesisQuality(rMulti, "call", mrSup, worksMulti).tier === "strong");
// single-pillar (technicals only) -> weak
const rThin = mkR(5, { pillars: { technicals: { signals: [{ key: "macd", score: 5 }] }, fundamentals: { signals: [] }, mechanicals: { signals: [] }, narrative: { signals: [] } }, drivers: [{ key: "macd", label: "MACD", score: 5 }] });
const qThin = assessThesisQuality(rThin, "call", mrNeu, [{ key: "macd", pillarKey: "technicals" }]);
ok("rubric: single-pillar read → weak", qThin.tier === "weak");
ok("rubric: macro headwind on a multi-factor name stays ≥ moderate (not weak)", assessThesisQuality(rMulti, "call", { support: "against", group: "broad", drivers: [] }, worksMulti).tier !== "weak");
// strategy gate
ok("strategy gate: weak thesis → none", selectStrategy(rThin, "call", { thesisTier: "weak" }).type === "none");
const gateVeryRich = selectStrategy(mkR(6, { iv: { z: 2.4, pctile: 93, iv: 0.6 }, rv30: 0.4 }), "call", { thesisTier: "moderate" });
const gateRich = selectStrategy(mkR(8, { iv: { z: 1.6, pctile: 85, iv: 0.6 }, rv30: 0.4 }), "call", { thesisTier: "strong" });
const gateHighBelowRv = selectStrategy(mkR(8, { iv: { z: 2.4, pctile: 93, iv: 0.35 }, rv30: 0.45 }), "call", { thesisTier: "strong" });
const gateOldBand = selectStrategy(mkR(6, { iv: { z: 1.6, pctile: 66 } }), "call", { thesisTier: "moderate" });
const gateNoRv = selectStrategy(mkR(6, { iv: { pctile: 93, iv: 0.6 } }), "call", { thesisTier: "moderate" });
ok("strategy gate: Very rich IV (93rd, above realized) → credit", gateVeryRich.type === "credit" && gateVeryRich.ivTier === "highly-elevated" && gateVeryRich.ivBand === "very-rich");
ok(SD ? "strategy gate: Rich IV (85th, above realized) → single by default, never credit" : "strategy gate: Rich IV (85th, above realized) → debit, never credit or naked",
  gateRich.type === (SD ? "long" : "debit") && gateRich.ivTier === "elevated");
ok("strategy gate: a high percentile with IV below realized vol is Normal → strong setup may go naked", gateHighBelowRv.type === "long" && gateHighBelowRv.ivTier === "reasonable");
ok("strategy gate: the old 60th-percentile / 1.5σ credit band no longer sells premium", gateOldBand.type !== "credit");
ok("strategy gate: missing realized vol lets the percentile decide alone", gateNoRv.type === "credit");
ok("strategy gate: low IV + strong grade + strong thesis → naked", selectStrategy(mkR(8, { iv: { z: 0, pctile: 30 } }), "call", { thesisTier: "strong" }).type === "long");
ok(SD ? "strategy gate: low IV + moderate thesis → single by default" : "strategy gate: low IV + only moderate thesis → debit (naked needs strong)",
  selectStrategy(mkR(8, { iv: { z: 0, pctile: 30 } }), "call", { thesisTier: "moderate" }).type === (SD ? "long" : "debit"));
const richCallSkew = selectStrategy(mkR(8, { iv: { z: 0, pctile: 30 }, surface: { skew25: -0.08, skewZ: -2 } }), "call", { thesisTier: "strong" });
const richPutSkew = selectStrategy(mkR(-8, { iv: { z: 0, pctile: 30 }, surface: { skew25: 0.08, skewZ: 2 } }), "put", { thesisTier: "strong" });
const supportiveCallSkew = selectStrategy(mkR(8, { iv: { z: 0, pctile: 30 }, surface: { skew25: 0.08, skewZ: 2 } }), "call", { thesisTier: "strong" });
const rawRichCallSkew = selectStrategy(mkR(8, { iv: { z: 0, pctile: 30 }, surface: { skew25: -0.06, skewZ: null } }), "call", { thesisTier: "strong" });
const rawRichPutSkew = selectStrategy(mkR(-8, { iv: { z: 0, pctile: 30 }, surface: { skew25: 0.06, skewZ: null } }), "put", { thesisTier: "strong" });
ok("strategy gate: adverse 25-delta skew demotes an otherwise-naked long to debit on both sides",
  richCallSkew.type === "debit" && richCallSkew.adverseSkew === true
    && richPutSkew.type === "debit" && richPutSkew.adverseSkew === true);
ok("strategy gate: skew never changes direction and supportive/thin skew does not block a naked long",
  supportiveCallSkew.type === "long" && supportiveCallSkew.adverseSkew === false);
ok("strategy gate: raw adverse skew routes naked to debit before z-history matures",
  rawRichCallSkew.type === "debit" && rawRichCallSkew.skewBasis === "raw-fallback"
    && rawRichPutSkew.type === "debit" && rawRichPutSkew.skewBasis === "raw-fallback");
// classification matrix
ok("classify: strong grade + strong thesis → actionable", classifyPick(8, "strong", false).group === "actionable" && classifyPick(8, "strong", false).classification === "actionable");
ok("classify: strong grade + weak thesis → high-grade-weak-thesis / watch", classifyPick(8, "weak", false).classification === "highGradeWeakThesis" && classifyPick(8, "weak", false).group === "watch");
ok("classify: moderate grade + strong thesis → moderate / watch", classifyPick(5, "strong", false).classification === "moderate" && classifyPick(5, "strong", false).group === "watch");
ok("classify: moderate grade + weak thesis → idea / watch", classifyPick(5, "weak", false).classification === "idea" && classifyPick(5, "weak", false).group === "watch");
// actionable gates (the 2026-07-10 rework): direction confluence + a required AI
// grade when the grader is live. Omitted gates (legacy callers) keep old behavior.
{
  const single = classifyPick(8, "strong", false, { pillarsAligned: 1, aiGraded: true, aiActive: true });
  ok("classify: single-pillar strong demotes to watch (confluence gate)", single.group === "watch" && single.demotion === "confluence");
  const ungraded = classifyPick(8, "strong", false, { pillarsAligned: 3, aiGraded: false, aiActive: true });
  ok("classify: AI live but name ungraded → watch (ai-ungraded)", ungraded.group === "watch" && ungraded.demotion === "ai-ungraded");
  const keyless = classifyPick(8, "strong", false, { pillarsAligned: 3, aiGraded: false, aiActive: false });
  ok("classify: keyless build keeps the deterministic actionable", keyless.group === "actionable" && keyless.demotion === null);
  const graded = classifyPick(8, "strong", false, { pillarsAligned: 2, aiGraded: true, aiActive: true });
  ok("classify: AI-graded multi-pillar strong stays actionable", graded.group === "actionable");
  // The entry gate (2026-07-10): an unconfirmed entry demotes a strong+strong
  // name to the "wait for entry" watch tier; a confirmed one stays actionable;
  // legacy callers that omit the field keep the old behavior.
  const waitE = classifyPick(8, "strong", false, { pillarsAligned: 3, aiGraded: true, aiActive: true, entryConfirmed: false });
  ok("classify: entry unconfirmed → waitEntry / watch (entry-wait demotion)", waitE.group === "watch" && waitE.classification === "waitEntry" && waitE.demotion === "entry-wait");
  const buyE = classifyPick(8, "strong", false, { pillarsAligned: 3, aiGraded: true, aiActive: true, entryConfirmed: true });
  ok("classify: entry confirmed → actionable", buyE.group === "actionable" && buyE.demotion === null);
}

// --- 12b2. entry gate through the full roster build --------------------------
// A strong-graded name stretched into the SOFT band (+6.4% past the 20D) with
// NO AI verdict (keyless/offline) keeps the conservative deterministic wait —
// never actionable — and lands in watch (instrumented in entryDemoted when it
// was strong+strong).
{
  const extended = mkTicker({ spot: 100, technicals: {
    rsi: 62, rsi5d: 60, macd: { hist: 0.5, line: 1.1, signal: 0.6 },
    volume: { rvol: 1.5, priceMove1dPct: 1.0 },
    sr: { s20: 92, r20: 110 }, sma: { sma20: 94, sma50: 90, sma100: 86 },  // +6.4% past the 20D (SOFT band)
    chartPattern: { pattern: "Bull Flag", stage: "confirmed" }, volRegime: { rv30Pctile: 45 } },
    _bars: mkSoftExtensionBars(100) });
  const out = buildTopPicks({ EXTD: extended }, [], null, null, null, null, 0.045, {});
  const p = out.find((x) => x.symbol === "EXTD");
  ok("entry gate: soft-extended + no AI verdict reads wait (basis 'extended'), never buy-now", !p || (p.entry.now === false && p.entry.basis === "extended"));
  ok("entry gate: an extended name w/o a verdict never ships actionable", !p || p.group !== "actionable");
  ok("entry gate: a demoted strong+strong pick is instrumented in entryDemoted", !p || p.classification !== "waitEntry" || out.rosterMeta.entryDemoted.includes("EXTD"));
}

// --- 12b3. AI final entry call (deterministic readiness remains binding) --------
// The AI final grader returns entryVerdict (buy-now/wait) alongside the grade;
// a wait can hold back a price-ready name, while buy-now can promote only a
// non-negative setup with complete confirmation and structure/payoff readiness.
// Hard risk vetoes bind regardless, and a missing verdict falls back to the
// deterministic read.
{
  const promotableSoftTiming = {
    score: 0, structure: { clear: true }, hardWait: null, hardVeto: null,
    readiness: {
      independentFamilies: 2, directionConfirmed: true, structureOk: true,
      payoffOk: true, crowdedProof: true, countertrendProof: true,
    },
  };
  ok("ai-entry: a nonnegative ordinary soft Wait is adjudicable only after every invariant clears",
    entryPromotionBlocked({ basis: "extended", signal: "wait-pullback" }, promotableSoftTiming) === false);
  ok("ai-entry: negative score or one missing invariant blocks the same soft Wait",
    entryPromotionBlocked({ basis: "extended", signal: "wait-pullback" }, { ...promotableSoftTiming, score: -1 }) === true
      && entryPromotionBlocked({ basis: "extended", signal: "wait-pullback" }, {
        ...promotableSoftTiming,
        readiness: { ...promotableSoftTiming.readiness, countertrendProof: false },
      }) === true);
  const mkAi = (verdict) => ({ summary: "x", setup: "x", catalyst: "x", outlook: "x", macroSupport: "neutral", invalidation: ["a"], grade: "strong", score: 90, entryVerdict: verdict, entryReason: "the catalyst is live" });
  // A soft deterministic WAIT (buy-dip): payoff is ready, but independent
  // confirmation and direction are incomplete. AI may explain it, not promote it.
  const dipName = mkTicker({ spot: 100,
    fundamentals: { earningsGrowthYoy: 35, revenueGrowthYoy: 28, targetMeanPrice: 122, numberOfAnalystOpinions: 14, analystRevisions: { upgrades: 5, downgrades: 0 }, nextEarningsDate: inEtDays(60) },
    technicals: { rsi: 49, rsi5d: 50, macd: { hist: 0.3, line: 0.5, signal: 0.2 }, volume: { rvol: 0.9, priceMove1dPct: 0.2 }, sr: { s20: 96, r20: 108 }, sma: { sma20: 99, sma50: 103, sma100: 95 }, chartPattern: null, volRegime: { rv30Pctile: 45 } },
    _bars: mkPayoffReadyWaitBars(100) });
  const detE = computeEntrySignal("call", 100, dipName, computeEntryTiming("call", dipName, 100, {}), { total: 6 });
  ok("ai-entry: fixture is payoff-ready but confirmation-incomplete",
    detE.now === false
    && detE.readiness?.payoffOk === true
    && (detE.readiness?.independentFamilies < 2 || detE.readiness?.directionConfirmed !== true));
  const up = buildTopPicks({ DIPN: dipName }, [], null, null, null, null, 0.045, { aiThesisMap: { "DIPN:call": mkAi("buy-now") } });
  const pUp = up.find((x) => x.symbol === "DIPN");
  ok("ai-entry: AI cannot promote incomplete deterministic readiness",
    !!pUp && pUp.entry.now === false && pUp.group !== "actionable" && !up.rosterMeta.aiEntryPromoted.includes("DIPN"));
  ok("ai-entry: a blocked buy-now verdict remains audit context without overriding",
    !!pUp && (!pUp.entry.ai || (pUp.entry.ai.verdict === "buy-now" && pUp.entry.ai.overrode === false)));

  const negativeWait = mkTicker({ spot: 100, _bars: mkPathBars(
    100,
    [-0.005, -0.005, 0.02, 0.04, -0.02, -0.02, -0.005],
    [1.25, 1.47, 1.42, 0.85, 1.32, 0.79, 1.25],
  ) });
  const negativeTiming = computeEntryTiming("call", negativeWait, 100, {});
  ok("ai-entry: negative-score fixture still has a usable structure/payoff plan",
    negativeTiming.score < 0 && !negativeTiming.hardWait
    && negativeTiming.structure.clear === true && negativeTiming.readiness.payoffOk === true);
  const negativeOut = buildTopPicks({ NEGW: negativeWait }, [], null, null, null, null, 0.045, { aiThesisMap: { "NEGW:call": mkAi("buy-now") } });
  const negativePick = negativeOut.find((x) => x.symbol === "NEGW");
  ok("ai-entry: AI cannot promote a negative deterministic execution score",
    !!negativePick && negativePick.entry.now === false && negativePick.group !== "actionable"
    && !negativeOut.rosterMeta.aiEntryPromoted.includes("NEGW"));
  // AI WAIT holds back a price-ready name — never actionable, no price trigger.
  const lead = healthyPicks[0];
  if (lead) {
    const key = lead.symbol + ":" + lead.side;
    const held = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, { aiThesisMap: { [key]: mkAi("wait") } });
    const pH = held.find((x) => x.symbol === lead.symbol && x.side === lead.side);
    ok("ai-entry: AI wait holds back a price-ready name (watch, wait-ai, instrumented)", !pH || (pH.group !== "actionable" && pH.entry.now === false && pH.entry.signal === "wait-ai" && held.rosterMeta.aiEntryHeldBack.includes(lead.symbol)));
  }
  // A SOFT extension is still not promotable when full confirmation is missing.
  const extg = mkTicker({ spot: 100, technicals: {
    rsi: 62, rsi5d: 60, macd: { hist: 0.5, line: 1.1, signal: 0.6 },
    volume: { rvol: 1.5, priceMove1dPct: 1.0 },
    sr: { s20: 92, r20: 110 }, sma: { sma20: 94, sma50: 90, sma100: 86 },  // +6.4%: SOFT band
    chartPattern: { pattern: "Bull Flag", stage: "confirmed" }, volRegime: { rv30Pctile: 45 } },
    _bars: mkPayoffReadyWaitBars(100, true) });
  const tg = buildTopPicks({ EXTG: extg }, [], null, null, null, null, 0.045, { aiThesisMap: { "EXTG:call": mkAi("buy-now") } });
  const pTg = tg.find((x) => x.symbol === "EXTG");
  ok("ai-entry: AI cannot promote a SOFT-extended name without full confirmation",
    !!pTg && pTg.entry.now === false && pTg.group !== "actionable" && !tg.rosterMeta.aiEntryPromoted.includes("EXTG"));
  // Unclear invalidation or sub-1.5:1 payoff remains deterministic too.
  const thinPayoff = mkTicker({ spot: 100, _bars: mkSoftExtensionBars(100) });
  const thinTiming = computeEntryTiming("call", thinPayoff, 100, {});
  ok("ai-entry: thin-payoff fixture actually fails a structure/payoff prerequisite", thinTiming.structure?.clear !== true || thinTiming.readiness?.payoffOk !== true);
  const thinOut = buildTopPicks({ THIN: thinPayoff }, [], null, null, null, null, 0.045, { aiThesisMap: { "THIN:call": mkAi("buy-now") } });
  const thinPick = thinOut.find((x) => x.symbol === "THIN");
  ok("ai-entry: AI cannot override unclear structure or sub-1.5:1 payoff", !thinPick || (thinPick.entry.now === false && !thinOut.rosterMeta.aiEntryPromoted.includes("THIN")));
  // Confirmed exhaustion binds regardless: an AI buy-now cannot bless a
  // multi-extreme parabola with rollover or volume-climax evidence.
  const para = mkTicker({ spot: 100, technicals: {
    rsi: 62, rsi5d: 60, macd: { hist: 0.5, line: 1.1, signal: 0.6 },
    volume: { rvol: 1.5, priceMove1dPct: 1.0 },
    sr: { s20: 80, r20: 110 }, sma: { sma20: 85, sma50: 80, sma100: 76 },  // display metadata; bars supply exhaustion confluence
    chartPattern: { pattern: "Bull Flag", stage: "confirmed" }, volRegime: { rv30Pctile: 45 } },
    _bars: mkExhaustionBars(100) });
  const tgh = buildTopPicks({ PARA: para }, [], null, null, null, null, 0.045, { aiThesisMap: { "PARA:call": mkAi("buy-now") } });
  const pTgh = tgh.find((x) => x.symbol === "PARA");
  ok("ai-entry: the HARD top-guard binds — an AI buy-now can't bless a parabola", !pTgh || (pTgh.entry.now === false && pTgh.group !== "actionable" && !tgh.rosterMeta.aiEntryPromoted.includes("PARA")));
  // No verdict (legacy cached thesis) → the deterministic read stands.
  const legacy = { summary: "x", setup: "x", catalyst: "x", outlook: "x", macroSupport: "neutral", invalidation: ["a"], grade: "strong", score: 90 };
  const lg = buildTopPicks({ DIPN: dipName }, [], null, null, null, null, 0.045, { aiThesisMap: { "DIPN:call": legacy } });
  const pLg = lg.find((x) => x.symbol === "DIPN");
  ok("ai-entry: no verdict → deterministic read stands (no fabricated buy)", !pLg || (pLg.entry.now === false && !pLg.entry.ai));
}

// --- 12b4. the final-pass prompt carries the FULL evidence table --------------
// Keyless runs never reach buildThesisUserMessage, so exercise it directly: the
// prompt must ship every pillar's scored signals (FOR/AGAINST the trade), the
// technical structure/levels, the earnings track record + implied move, the
// trajectory, capital events, and the deterministic entry read + entry-call ask.
{
  const d = mkTicker({ spot: 100 });
  d.earningsHx = {
    events: [{ date: "2026-04-30", surprisePct: 6.2, movePct: 4.1 }],
    next: { date: "2026-08-05", session: "PM", daysUntil: 26, impliedMovePct: 0.075 }, // stored as a fraction
  };
  d.capitalRaise = { kind: "buyback", title: "Board authorizes $5B buyback" };
  const r = {
    sym: "MSGX", total: 8, side: "call", recommendation: { tier: "Strong Call" },
    pillars: {
      technicals: { score: 3, signals: [{ key: "macd", label: "MACD", score: 1, value: "hist 0.4", available: true }] },
      mechanicals: { score: 1, signals: [{ key: "unusualFlow", label: "Unusual options flow", score: 1, value: "2.4x calls", available: true }] },
      fundamentals: { score: 3, signals: [{ key: "epsGrowth", label: "EPS growth", score: 2, value: "+15%", available: true }], trajectory: { dir: "improving", score: 1, confidence: "medium", reason: "growth accelerating vs trailing rate" } },
      narrative: { score: -1, signals: [{ key: "newsCatalyst", label: "News catalyst", score: -3, value: "bearish", available: true }] },
    },
    drivers: [], timing: computeEntryTiming("call", d, 100, {}),
    streakRow: { current: { color: "green", sameDays: 3, cumulativePct: 4.2 } },
    data: d,
  };
  d.oiTrackerRow = { callWall: { strike: 110, oi: 18400, expSec: exp30 }, putWall: { strike: 90, oi: 9100, expSec: exp30 }, cpRatio: 1.42, callOiTotal: 60000, putOiTotal: 42000, score: 3, flagged: false, scannedAt: "2026-07-16T12:00:00Z" };
  const msg = buildThesisUserMessage(r, "call", null, {
    macroCalendar: [{ label: "CPI", date: "2026-07-22", daysOut: 6 }, { label: "FOMC decision", date: "2026-07-29", daysOut: 13 }],
    ivRow: { symbol: "MSGX", chg1dPct: 2.1, chg5dPct: 11.4, chg20dPct: 18.9, risingStreak: 4, tier: "trending", elevated: true },
  });
  ok("prompt: every pillar's signals ride with FOR/AGAINST votes",
    /PILLAR — Technicals/.test(msg) && /PILLAR — Options flow/.test(msg) && /PILLAR — Fundamentals/.test(msg) && /PILLAR — Narrative/.test(msg) &&
    /MACD \(hist 0\.4\) FOR/.test(msg) && /News catalyst \(bearish\) AGAINST!/.test(msg));
  ok("prompt: technical structure + streak cited, no chart pattern",
    /TECHNICAL STRUCTURE:/.test(msg) && /20D SMA \$99\.00/.test(msg) && !/Bull Flag/.test(msg) && !/chart pattern/i.test(msg) && /3-day green streak/.test(msg));
  ok("prompt: earnings track record + straddle-implied move ride",
    /EARNINGS TRACK RECORD: 2026-04-30: EPS surprise \+6\.2%, stock \+4\.1% next session/.test(msg) && /NEXT EARNINGS: 2026-08-05 \(PM\), 26d out — the straddle already implies a ±7\.5% move/.test(msg));
  ok("prompt: trajectory + capital event + deterministic entry + entry-call ask ride",
    /FUNDAMENTALS TRAJECTORY: improving/.test(msg) && /CAPITAL EVENT \(headline-flagged\): buyback/.test(msg) && /ENTRY TIMING \(deterministic/.test(msg) && /FINAL GRADE \+ ENTRY CALL:/.test(msg));
  ok("prompt: macro calendar inside the trade horizon rides",
    /MACRO CALENDAR/.test(msg) && /CPI 2026-07-22 \(6d\)/.test(msg) && /FOMC decision 2026-07-29 \(13d\)/.test(msg));
  ok("prompt: OI walls + gamma score ride",
    /OI POSITIONING \(next 2 weeklies \+ next monthly, as of 2026-07-16\)/.test(msg) && /call wall \$110 \(18,400 OI\)/.test(msg) && /put wall \$90 \(9,100 OI\)/.test(msg) && /total OI 1\.42 C\/P/.test(msg) && /gamma-squeeze score 3\/5/.test(msg));
  ok("prompt: IV momentum rides",
    /IV MOMENTUM: 1d \+2\.1%, 5d \+11\.4%, 20d \+18\.9%/.test(msg) && /4 straight rising sessions/.test(msg) && /"trending" trend tier/.test(msg));
  // Omission behavior: no extras / no OI row → the new lines are absent (old
  // 3-arg call shape still works for legacy callers).
  d.oiTrackerRow = null;
  const msgBare = buildThesisUserMessage(r, "call", null);
  ok("prompt: calendar/OI/IV-momentum lines omitted without data",
    !/MACRO CALENDAR/.test(msgBare) && !/OI POSITIONING/.test(msgBare) && !/IV MOMENTUM/.test(msgBare));
  // Pre-earnings drift line: gated on the print being inside ~25d (the block
  // above set daysUntil 26, so it must be absent there).
  ok("prompt: drift line absent when the print is beyond the window", !/PRE-EARNINGS DRIFT/.test(msg));
  d.earningsHx = {
    events: [
      { date: "2025-10-29", pre10Pct: -0.03, pre15Pct: -0.04 },
      { date: "2026-01-28", pre10Pct: 0.02, pre15Pct: 0.031 },
      { date: "2026-04-30", surprisePct: 6.2, movePct: 4.1, pre10Pct: 0.012, pre15Pct: 0.025 },
    ],
    next: { date: "2026-08-05", session: "PM", daysUntil: 12, impliedMovePct: 0.075, pre10Pct: 0.01, pre15Pct: 0.019 },
  };
  const msgDrift = buildThesisUserMessage(r, "call", null);
  ok("prompt: pre-earnings drift rides when the print is inside the window",
    /PRE-EARNINGS DRIFT \(the hold window overlaps the run-up into the 2026-08-05 print\)/.test(msgDrift) &&
    /ran higher into 2 and lower into 1 of its last 3 prints \(avg \+0\.5%/.test(msgDrift) &&
    /current run-up into this print: \+1\.9% so far/.test(msgDrift));
}

// --- 12b5. buildMacroCalendarAhead — the thesis prompt's forward look-ahead ----
{
  const meetings = [{ date: "2026-07-29" }, { date: "2026-09-17" }]; // 2nd beyond horizon
  const reports = [
    { date: "2026-07-22", subtype: "cpi-mom", title: "CPI (MoM)" },
    { date: "2026-07-22", subtype: "cpi-yoy", title: "CPI (YoY)" },              // same family+day → deduped
    { date: "2026-07-24", subtype: "ppi-mom", title: "PPI (MoM)" },
    { date: "2026-07-15", subtype: "nfp", title: "Nonfarm payrolls" },           // past → dropped
    { date: "2026-07-21", subtype: "retail-sales", title: "Retail sales" },      // not a major → dropped
    { date: "2026-07-23", subtype: "cpi-mom", title: "CPI (MoM)", actual: "0.3%" }, // printed → dropped
  ];
  const cal = buildMacroCalendarAhead(meetings, reports, "2026-07-16");
  ok("macro-cal: majors + FOMC inside horizon, deduped, printed/past/minor dropped",
    cal.length === 3 &&
    cal[0].label === "CPI" && cal[0].date === "2026-07-22" && cal[0].daysOut === 6 &&
    cal[1].label === "PPI" && cal[1].daysOut === 8 &&
    cal[2].label === "FOMC decision" && cal[2].daysOut === 13);
  ok("macro-cal: bad todayIso → empty (no throw)", Array.isArray(buildMacroCalendarAhead(meetings, reports, "not-a-date")) && buildMacroCalendarAhead(meetings, reports, "not-a-date").length === 0);
}

// Vertical builder — needs a BS-priced chain (the linear mkChain mids give a flat
// ~4% credit fraction that never clears the 1/3-width floor; fine for debit).
function bsNcdf(x) { return (1 + bsErf(x / Math.SQRT2)) / 2; }
function bsErf(x) { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }
function bsPx(type, S, K, T, iv, r) { const d1 = (Math.log(S / K) + (r + iv * iv / 2) * T) / (iv * Math.sqrt(T)); const d2 = d1 - iv * Math.sqrt(T); return type === "call" ? S * bsNcdf(d1) - K * Math.exp(-r * T) * bsNcdf(d2) : K * Math.exp(-r * T) * bsNcdf(-d2) - S * bsNcdf(-d1); }
function mkBsChain(spot, iv = 0.6) {
  const T = (exp30 - nowSec) / (365 * 86400);
  const c = [], p = [];
  for (let k = 0.6; k <= 1.4; k += 0.025) { const K = Math.round(spot * k); for (const [arr, type] of [[c, "call"], [p, "put"]]) { const mid = Math.max(0.05, bsPx(type, spot, K, T, iv, 0.045)); arr.push({ s: K, b: +(mid * 0.98).toFixed(2), a: +(mid * 1.02).toFixed(2), l: +mid.toFixed(2), iv, oi: 800, v: 200 }); } }
  return { [String(exp30)]: { c, p } };
}
// Use 40% IV to keep both the call and put debit fixtures clear of the 1:1 payoff floor.
const bsData = { spot: 100, chains: mkBsChain(100, 0.4), fundamentals: {} };
const dbt = pickVerticalForPick("call", bsData, 0.045, { type: "debit" });
ok("vertical: debit spread builds", !!dbt && dbt.structure === "debit_vertical");
ok("vertical: debit has 2 legs (+1 long / -1 short)", dbt && Array.isArray(dbt.legs) && dbt.legs.length === 2 && dbt.legs.some((l) => l.qty === 1) && dbt.legs.some((l) => l.qty === -1));
ok("vertical: debit economics consistent (maxLoss+maxProfit≈width)", dbt && dbt.maxLoss > 0 && dbt.maxProfit > 0 && Math.abs((dbt.maxLoss + dbt.maxProfit) - dbt.width) < 0.06 && dbt.mid > 0);
ok("vertical: debit long strike < short (bull call)", dbt && dbt.longStrike < dbt.shortStrike);
ok("vertical: debit net delta positive (bullish)", dbt && dbt.delta > 0);
ok("vertical: debit reward:risk >= 1x (debit never exceeds half the width)", dbt && dbt.rewardRisk >= 1 && dbt.maxProfit >= dbt.maxLoss);
const crd = pickVerticalForPick("call", bsData, 0.045, { type: "credit" });
ok("vertical: credit spread builds as bull-put (puts)", !!crd && crd.structure === "credit_vertical" && crd.optionType === "put");
ok("vertical: credit maxProfit≈credit, maxLoss+maxProfit≈width", crd && Math.abs(crd.maxProfit - crd.mid) < 0.06 && Math.abs((crd.maxLoss + crd.maxProfit) - crd.width) < 0.06);
ok("vertical: credit short strike > long (bull put)", crd && crd.shortStrike > crd.longStrike);
ok("vertical: credit fraction near the 1/3 target (>=floor)", crd && crd.creditFrac >= 0.22);
ok("vertical: credit net delta positive (bullish)", crd && crd.delta > 0);
const crdBear = pickVerticalForPick("put", bsData, 0.045, { type: "credit" });
ok("vertical: bearish credit builds as bear-call (calls)", !!crdBear && crdBear.optionType === "call" && crdBear.delta < 0);

// Structure restrictions survive contract selection, including missing wings.
for (const side of ["call", "put"]) {
  const row = (iv, surface = null) => mkR(side === "call" ? 8 : -8, { iv, surface });
  const unknown = selectStrategy(row(null), side, { thesisTier: "strong" });
  const stale = selectStrategy(row({ z: 0, pctile: 30, asOf: "2026-10-20" }), side, { thesisTier: "strong", ivAsOfDate: "2026-10-22" });
  ok(`strategy safety ${side}: missing or stale IV stays unknown and selects debit`,
    unknown.type === "debit" && unknown.ivTier === "unknown" && stale.type === "debit" && stale.ivTier === "unknown");
  ok(`strategy safety ${side}: a reasonable IV percentile permits long; a z-score alone does not`,
    selectStrategy(row({ pctile: 30 }), side, { thesisTier: "strong" }).type === "long"
      && selectStrategy(row({ z: 0 }), side, { thesisTier: "strong" }).type === "debit");
  const long = pickContractForPick(side, bsData, 0.045, { requireClean: true });
  const oneLegData = { ...bsData, chains: Object.fromEntries(Object.entries(bsData.chains).map(([exp, chain]) => [exp, {
    c: side === "call" ? chain.c.filter((c) => c.s === long?.strike) : [],
    p: side === "put" ? chain.p.filter((p) => p.s === long?.strike) : [],
  }])) };
  ok(`strategy safety ${side}: fixture has a clean single long but no debit spread`,
    !!pickContractForPick(side, oneLegData, 0.045, { requireClean: true }) && !pickVerticalForPick(side, oneLegData, 0.045, { type: "debit" }));
  const restrictions = [
    unknown,
    stale,
    selectStrategy(row({ z: 0, pctile: 30 }), side, { thesisTier: "strong", earningsInWindow: true }),
    selectStrategy(row({ z: 0, pctile: 30 }), side, { thesisTier: "strong", eventRisk: { active: true } }),
    selectStrategy(row({ z: 0, pctile: 30 }), side, { thesisTier: "moderate" }),
    selectStrategy(row({ z: 0, pctile: 30 }, { skewZ: side === "call" ? -2 : 2 }), side, { thesisTier: "strong" }),
    selectStrategy(row({ z: 2, pctile: 95 }), side, { thesisTier: "strong" }),
    selectStrategy(row({ z: 2, pctile: 85 }), side, { thesisTier: "strong" }),
  ];
  // Singles by default: a macro event (3), a moderate thesis (4) and Rich IV
  // (7) no longer force a spread; the rest still do.
  const mustSpread = SD ? restrictions.filter((_, i) => ![3, 4, 7].includes(i)) : restrictions;
  ok(`strategy safety ${side}: IV, ${SD ? "earnings" : "events"}, skew${SD ? "" : " and thesis"} restrictions never fall back to long`,
    mustSpread.every((s) => ["debit", "credit"].includes(s.type) && buildPickContract(side, oneLegData, 0.045, s) === null));
  if (SD) ok(`singles default ${side}: a macro event, a moderate thesis and Rich IV each pick a single`,
    [3, 4, 7].every((i) => restrictions[i].type === "long" && buildPickContract(side, oneLegData, 0.045, restrictions[i])?.contract.structure === "long"));
  const earnings = restrictions[2];
  ok(`strategy safety ${side}: eligible earnings debit still builds when both legs exist`,
    buildPickContract(side, bsData, 0.045, earnings)?.contract.structure === "debit_vertical");
  const plainLong = selectStrategy(row({ z: 0, pctile: 30 }), side, { thesisTier: "strong" });
  ok(`strategy safety ${side}: permitted single long still builds`,
    buildPickContract(side, oneLegData, 0.045, plainLong)?.contract.structure === "long");
  ok(`strategy safety ${side}: no recommendation or missing strategy cannot build a trade`,
    buildPickContract(side, bsData, 0.045, { type: "none" }) === null && buildPickContract(side, bsData, 0.045, null) === null);
  const thinOiData = { ...bsData, chains: Object.fromEntries(Object.entries(bsData.chains).map(([exp, chain]) => [exp, {
    c: chain.c.map((c) => ({ ...c, oi: 75 })), p: chain.p.map((p) => ({ ...p, oi: 75 })),
  }])) };
  const longFallback = buildPickContract(side, thinOiData, 0.045, plainLong);
  ok(`strategy safety ${side}: unavailable long may still fall back to a permitted debit`,
    longFallback?.contract.structure === "debit_vertical" && longFallback.strategy.fallback && longFallback.strategy.requested === "long");
  const sameSideData = { ...bsData, chains: Object.fromEntries(Object.entries(bsData.chains).map(([exp, chain]) => [exp, {
    c: side === "call" ? chain.c : [], p: side === "put" ? chain.p : [],
  }])) };
  const creditFallback = buildPickContract(side, sameSideData, 0.045, restrictions[6]);
  ok(`strategy safety ${side}: unavailable credit may still fall back to a permitted debit`,
    creditFallback?.contract.structure === "debit_vertical" && creditFallback.strategy.fallback && creditFallback.strategy.requested === "credit");
}

// --- Singles by default (2026-11-07): the rule and the $5,000 cap ----------
{
  const strongRow = (side, iv, extra = {}) => mkR(side === "call" ? 8 : -8, { iv, ...extra });
  const veryRichIv = { iv: { z: 2.4, pctile: 93, iv: 0.6 }, rv30: 0.4 };
  ok("singles default: singleContractCost is mid x 100, else ask, else null",
    singleContractCost({ mid: 12.345 }) === 1235 && singleContractCost({ mid: null, ask: 3 }) === 300
      && singleContractCost({}) === null && singleContractCost(null) === null && singleContractCost({ mid: 0 }) === null);
  const plain = selectStrategy(strongRow("call", { z: 0, pctile: 30 }), "call", { thesisTier: "strong" });
  const pricey = { spot: 1500, chains: mkBsChain(1500, 0.4), fundamentals: {} };
  const topPricey = pickContractForPick("call", pricey, 0.045, { requireClean: true });
  ok("cost cap fixture: the top single on a $1,500 stock costs over $5,000", singleContractCost(topPricey) > 5000);
  if (SD) {
    for (const side of ["call", "put"]) {
      const macro = selectStrategy(strongRow(side, { z: 0, pctile: 30 }), side, { thesisTier: "strong", eventRisk: { active: true } });
      ok(`singles default ${side}: a macro event alone keeps the single and says so`, macro.type === "long" && /macro event/i.test(macro.reason));
      const vrClear = selectStrategy(mkR(side === "call" ? 8 : -8, veryRichIv), side, { thesisTier: "strong" });
      ok(`singles default ${side}: very rich IV with no event still sells a credit spread`, vrClear.type === "credit");
      const vrEvent = selectStrategy(mkR(side === "call" ? 8 : -8, veryRichIv), side, { thesisTier: "strong", eventRisk: { active: true } });
      ok(`singles default ${side}: very rich IV that an event keeps from a credit spread uses a debit spread`, vrEvent.type === "debit" && /credit spread is off/.test(vrEvent.reason));
      const vrEarn = selectStrategy(mkR(side === "call" ? 8 : -8, veryRichIv), side, { thesisTier: "strong", earningsInWindow: true });
      ok(`singles default ${side}: earnings inside the hold use a debit spread and say so`, vrEarn.type === "debit" && /earnings fall inside the planned hold/i.test(vrEarn.reason));
      const weakTactical = selectStrategy(strongRow(side, { z: 0, pctile: 30 }), side, { thesisTier: "weak", tactical: true });
      ok(`singles default ${side}: a tactical put/call with a thin thesis gets a single (still defined risk)`, weakTactical.type === "long");
      ok(`singles default ${side}: a weak thesis still recommends nothing`, selectStrategy(strongRow(side, { z: 0, pctile: 30 }), side, { thesisTier: "weak" }).type === "none");
    }
    const capped = buildPickContract("call", pricey, 0.045, plain);
    ok("cost cap: a single over $5,000 becomes a debit spread, with the cost on the strategy",
      capped?.contract.structure === "debit_vertical" && capped.strategy.type === "debit" && capped.strategy.requested === "long"
        && capped.strategy.costCap?.cap === PICKS_SINGLE_MAX_COST && capped.strategy.costCap.cost > PICKS_SINGLE_MAX_COST
        && /over the \$5,000 cap/.test(capped.strategy.reason) && !capped.strategy.fallback);
    ok("cost cap: the spread that replaces a capped single costs no more than the cap, and its cost is recorded",
      capped && singleContractCost(capped.contract) <= PICKS_SINGLE_MAX_COST
        && capped.strategy.costCap.spreadCost === singleContractCost(capped.contract) && !capped.strategy.costCap.overCap);
    const cappedEcon = buildPickContract("call", pricey, 0.045, plain, { evaluateEconomics: true });
    ok("cost cap: the economics search never ships a single over the cap",
      !cappedEcon || cappedEcon.contract.structure !== "long" || singleContractCost(cappedEcon.contract) <= PICKS_SINGLE_MAX_COST);
    const underCap = buildPickContract("call", bsData, 0.045, plain);
    ok("cost cap: a single under the cap stays a single", underCap?.contract.structure === "long" && !underCap.strategy.costCap
      && singleContractCost(underCap.contract) <= PICKS_SINGLE_MAX_COST);
    const debitAsked = selectStrategy(strongRow("call", { z: 0, pctile: 30 }), "call", { thesisTier: "strong", earningsInWindow: true });
    const pricyDebits = rankVerticalPickContracts("call", pricey, 0.045, { type: "debit", minDte: PICKS_MIN_DTE, expand: true });
    ok("cost cap fixture: the $1,500 stock has spreads over and under the cap",
      pricyDebits.some(c => singleContractCost(c) > PICKS_SINGLE_MAX_COST) && pricyDebits.some(c => singleContractCost(c) <= PICKS_SINGLE_MAX_COST));
    const pricyEarn = buildPickContract("call", pricey, 0.045, debitAsked, { evaluateEconomics: true });
    ok("cost cap: an earnings debit spread on a $1,500 stock uses a width under the cap",
      pricyEarn?.contract.structure === "debit_vertical" && singleContractCost(pricyEarn.contract) <= PICKS_SINGLE_MAX_COST && !pricyEarn.strategy.costCap);
    const giant = { spot: 9000, chains: mkBsChain(9000, 0.4), fundamentals: {} };
    const giantDebits = rankVerticalPickContracts("call", giant, 0.045, { type: "debit", minDte: PICKS_MIN_DTE, expand: true });
    ok("cost cap fixture: no spread on a $9,000 stock is under the cap",
      giantDebits.length > 0 && giantDebits.every(c => singleContractCost(c) > PICKS_SINGLE_MAX_COST));
    const giantEarn = buildPickContract("call", giant, 0.045, debitAsked);
    ok("cost cap: when no spread is under the cap, the usual spread stands and says it is over the cap",
      giantEarn?.contract.structure === "debit_vertical" && giantEarn.strategy.costCap?.overCap === true
        && giantEarn.strategy.costCap.spreadCost === singleContractCost(giantEarn.contract)
        && /No debit spread here costs under the \$5,000 cap/.test(giantEarn.strategy.reason));
  } else {
    ok("engine mix: a macro event forces a debit spread",
      selectStrategy(strongRow("call", { z: 0, pctile: 30 }), "call", { thesisTier: "strong", eventRisk: { active: true } }).type === "debit");
    ok("engine mix: no per-contract cap, the $1,500 stock still gets a single",
      buildPickContract("call", pricey, 0.045, plain)?.contract.structure === "long");
    const legacyEarn = selectStrategy(strongRow("call", { z: 0, pctile: 30 }), "call", { thesisTier: "strong", earningsInWindow: true });
    const legacyDebit = buildPickContract("call", pricey, 0.045, legacyEarn);
    ok("engine mix: debit spreads are not cost-capped",
      legacyDebit?.contract.structure === "debit_vertical" && !legacyDebit.strategy.costCap
        && singleContractCost(legacyDebit.contract) === singleContractCost(pickVerticalForPick("call", pricey, 0.045, { type: "debit" })));
  }
}

// Structure-aware exit resolution (credit spreads decay → different gates).
ok("exit: credit +55% -> win (hard TP at 50%, no scale-out on credit)", resolvePickOutcome({ modeledOptPnlPct: 55, structure: "credit_vertical", entrySec: nowSec - 2 * 86400, nowSec }).status === "hit-tp-prem");
ok("exit: credit +25% -> still open (below 50% TP)", resolvePickOutcome({ modeledOptPnlPct: 25, structure: "credit_vertical", entrySec: nowSec - 2 * 86400, nowSec }) === null);
ok("exit: credit -60% -> loss (stop tightened to -50% of the credit)", resolvePickOutcome({ modeledOptPnlPct: -60, structure: "credit_vertical", entrySec: nowSec - 2 * 86400, nowSec }).outcome === "loss");
ok("exit: credit -40% -> still open (above the -50% stop)", resolvePickOutcome({ modeledOptPnlPct: -40, structure: "credit_vertical", entrySec: nowSec - 2 * 86400, nowSec }) === null);
ok("exit: credit ignores a stray scale-out field", resolvePickOutcome({ modeledOptPnlPct: 55, scaledOutPnlPct: 22, structure: "credit_vertical", entrySec: nowSec - 2 * 86400, nowSec }).status === "hit-tp-prem");

// --- 12d. AI thesis layer (macro read feeds the gate + narrative ships) -----
// The everything-aware AI thesis, when supplied via opts.aiThesisMap, becomes the
// authority on the macro read (so it FEEDS the quality gate) and ships its
// summary/reasoning/invalidation on the card. Unmapped picks + keyless builds keep
// the deterministic read. (Network-free: we inject a fake map, never call Gemini.)
{
  const lead = healthyPicks[0];
  ok("ai-thesis: a baseline pick exists to test against", !!lead);
  if (lead) {
    const fakeAi = {
      summary: "Bullish on " + lead.symbol + " — momentum and fundamentals align.",
      reasoning: "Earnings momentum plus a supportive macro tape make the upside the path of least resistance into the window.",
      drivers: ["earnings momentum", "supportive tape"],
      macroSupport: "supports",
      macroRead: "The macro backdrop is a tailwind for this kind of name.",
      macroDrivers: ["risk-on tape"],
      invalidation: ["price breaks below the 50D SMA", "guidance is cut on the next print", "the macro tape flips risk-off"],
      confidence: "high",
    };
    const map = { [lead.symbol + ":" + lead.side]: fakeAi };
    const withAi = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, { aiThesisMap: map });
    const p = withAi.find((x) => x.symbol === lead.symbol && x.side === lead.side);
    ok("ai-thesis: matching pick carries thesisCard.ai with the summary", !!(p && p.thesisCard.ai && p.thesisCard.ai.summary === fakeAi.summary));
    ok("ai-thesis: the marketRead is sourced from the AI read", !!(p && p.thesisCard.marketRead.source === "ai"));
    ok("ai-thesis: AI macroSupport feeds the marketRead support verdict", !!(p && p.thesisCard.marketRead.support === "supports"));
    ok("ai-thesis: AI invalidation replaces the deterministic triggers", !!(p && p.thesisCard.invalidators.some((iv) => iv.key === "thesis")));
    const other = withAi.find((x) => x.symbol !== lead.symbol);
    ok("ai-thesis: unmapped picks keep the deterministic read", other ? (other.thesisCard.marketRead.source === "deterministic" && !other.thesisCard.ai) : true);
  }
}
// generateAiTheses degrades gracefully: an empty universe returns an empty
// map+cache without ever touching the network.
{
  const gen = await generateAiTheses({ scored: [], regimeBand: "neutral" }, null, {}, {});
  ok("ai-thesis: generateAiTheses returns {map,cache} shape", gen && typeof gen.map === "object" && typeof gen.cache === "object");
  ok("ai-thesis: empty universe → no AI thesis generated", Object.keys(gen.map).length === 0 && Object.keys(gen.cache).length === 0);
}

// The full-quality final grade/entry call reuses exact retry inputs briefly and
// may reuse a swing-thesis verdict for five hours while its material decision
// guard is stable. Prompt/schema/model identity and risk-state changes still
// invalidate immediately.
{
  const thesisData = mkTicker({ spot: 200 });
  thesisData.news = {
    sentiment: "bullish",
    headlines: [{ title: "Apple raises outlook", publisher: "Reuters", publishedAt: "2026-07-31T13:00:00Z" }],
  };
  const r = {
    sym: "AAPL",
    total: 8,
    side: "call",
    drivers: [{ key: "trend", score: 1 }],
    timing: { state: "go" },
    data: thesisData,
  };
  const cal = [
    { label: "CPI", date: "2026-08-05", daysOut: 5 },
    { label: "FOMC", date: "2026-08-08", daysOut: 8 },
  ];
  const ivRow = { chg1dPct: 2, chg5dPct: 6, risingStreak: 3, tier: "rising" };
  const kind = macroKindOf(r.sym, r.data);
  const sig = thesisCacheSig(r, "call", kind, null, cal, ivRow);
  const decisionGuardSig = thesisDecisionGuardSig(r, "call", kind, null, cal);
  ok("ai-thesis cache: full instruction identity participates in the key",
    sig.includes(thesisInstructionSignature().slice(0, 24)));
  ok("ai-thesis cache: exact research query changes with a new headline",
    thesisResearchInputSignature(r, "call") !== thesisResearchInputSignature({
      ...r,
      data: { ...r.data, news: { ...r.data.news, headlines: [{ ...r.data.news.headlines[0], title: "Apple lowers outlook" }] } },
    }, "call"));
  ok("ai-thesis cache: a current price change invalidates the final decision input",
    sig !== thesisCacheSig({ ...r, data: { ...r.data, spot: 202 } }, "call", kind, null, cal, ivRow));
  ok("ai-thesis cache: a secondary macro-event change invalidates the key",
    sig !== thesisCacheSig(r, "call", kind, null, [cal[0], { ...cal[1], date: "2026-08-09" }], ivRow));
  ok("ai-thesis cache: an IV-momentum change invalidates the key",
    sig !== thesisCacheSig(r, "call", kind, null, cal, { ...ivRow, chg1dPct: -3 }));
  const cachedAt = Date.parse("2026-07-31T14:00:00.000Z");
  const cachedThesis = {
    sig,
    decisionGuardSig,
    generatedAtIso: new Date(cachedAt).toISOString(),
    ai: { grade: "strong", entryVerdict: "buy-now" },
  };
  ok("ai-thesis cache: an exact duplicate inside 20 minutes can reuse",
    canReuseThesisCache(cachedThesis, sig, cachedAt + 19 * 60000, 20 * 60000));
  ok("ai-thesis cache: the next scheduled build cannot reuse a 20-minute-old decision",
    !canReuseThesisCache(cachedThesis, sig, cachedAt + 20 * 60000 + 1, 20 * 60000, null));
  ok("ai-thesis cache: prompt noise can reuse inside the five-hour swing window",
    canReuseThesisCache(cachedThesis, `${sig}-spot-noise`, cachedAt + 4 * 3600000, 20 * 60000, decisionGuardSig, 5 * 3600000));
  ok("ai-thesis cache: the five-hour swing window still forces a later refresh",
    !canReuseThesisCache(cachedThesis, `${sig}-spot-noise`, cachedAt + 5 * 3600000 + 1, 20 * 60000, decisionGuardSig, 5 * 3600000));
  ok("ai-thesis cache: a material decision-guard change invalidates immediately",
    !canReuseThesisCache(cachedThesis, `${sig}-material`, cachedAt + 60 * 60000, 20 * 60000, `${decisionGuardSig}-changed`, 5 * 3600000));
  ok("ai-thesis cache: legacy rows without generation provenance cold-start",
    !canReuseThesisCache({ sig, ai: cachedThesis.ai }, sig, cachedAt + 1000, 20 * 60000));
}

// --- 12d-cap. Only the BEST PICKS_MAX_AI_THESES gate survivors get a thesis ----
// Many names can clear the data gate; only the top-N by deterministic conviction
// are sent to the AI grader (the rest ship deterministic-only). Verified through
// the cache-reuse path: prime a valid cached thesis for EVERY survivor, then
// assert only the top-N are reused into the map — the cap dropped the lower-
// conviction tail. AI_THESIS=0 forces keyless so a sig mismatch can never call out.
{
  const savedKeyless = process.env.AI_THESIS;
  process.env.AI_THESIS = "0";
  const N = PICKS_MAX_AI_THESES;
  const survivors = N + 4;                 // more gate-passers than the cap
  const scored = [], cache = {};
  for (let i = 0; i < survivors; i++) {
    const sym = "CAP" + i;
    const r = { sym, total: 4 + i, side: "call", drivers: [], timing: { state: "go" }, data: { spot: 100, fundamentals: {} } };
    scored.push(r);
    const sig = thesisCacheSig(r, "call", macroKindOf(sym, r.data), null);
    cache[sym + ":call"] = {
      sig,
      generatedAtIso: new Date().toISOString(),
      ai: { summary: "x", setup: "x", catalyst: "x", outlook: "x", macroSupport: "neutral", invalidation: ["a"], grade: "moderate", score: 50 },
    };
  }
  const cg = await generateAiTheses({ scored, regimeBand: "neutral" }, null, {}, cache);
  ok("ai-cap: exactly PICKS_MAX_AI_THESES survivors are graded", Object.keys(cg.map).length === N);
  ok("ai-cap: the lowest-conviction survivors are dropped from the AI review",
    scored.slice(0, survivors - N).every((r) => !((r.sym + ":call") in cg.map)));
  ok("ai-cap: the highest-conviction survivors are kept",
    scored.slice(survivors - N).every((r) => (r.sym + ":call") in cg.map));
  if (savedKeyless === undefined) delete process.env.AI_THESIS; else process.env.AI_THESIS = savedKeyless;
}

// --- 12d-final. AI is the FINAL GRADER (grade sets classification + veto) -----
// Once a name clears the deterministic data gate, the AI grade decides whether
// to ACT: 'reject' vetoes; the AI tier drives the execution matrix. The roster
// ORDER stays deterministic (owner directive) — the AI score is confidence only.
{
  const keyFor = (p) => p.symbol + ":" + p.side;
  // 1) reject → vetoed out of the roster (even though it cleared the data gate).
  {
    const tgt = healthyPicks[0];
    const map = { [keyFor(tgt)]: { summary: "x", setup: "x", catalyst: "x", outlook: "x", macroSupport: "neutral", invalidation: ["a"], grade: "reject", score: 5 } };
    const out = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, { aiThesisMap: map });
    ok("ai-grade: a 'reject' grade vetoes the name out of the roster", !out.find((x) => keyFor(x) === keyFor(tgt)));
    ok("ai-grade: the veto is recorded in rosterMeta.aiVetoed", out.rosterMeta.aiVetoed.includes(tgt.symbol));
  }
  // 2) AI tier drives the matrix: a 'weak' grade → no strategy / watch group.
  {
    const tgt = healthyPicks[0];
    const map = { [keyFor(tgt)]: { summary: "x", setup: "x", catalyst: "x", outlook: "x", macroSupport: "neutral", invalidation: ["a"], grade: "weak", score: 30, gradeReason: "single-pillar, supports already priced in" } };
    const out = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, { aiThesisMap: map });
    const p = out.find((x) => keyFor(x) === keyFor(tgt));
    ok("ai-grade: a 'weak' AI grade lands the pick in the watch group", !p || p.group !== "actionable");
    ok("ai-grade: a 'weak' AI grade recommends no strategy (no contract)", !p || !p.contract);
    ok("ai-grade: finalGrade reflects the AI tier + source", !p || (p.finalGrade && p.finalGrade.tier === "weak" && p.finalGrade.source === "ai" && p.finalGrade.score === 30));
  }
  // 3) The roster order is DETERMINISTIC — a 99 AI score on the lowest-conviction
  // name must NOT lift it over higher deterministic conviction (the AI is the
  // should-we-act check, never the ranker).
  {
    const last = healthyPicks[healthyPicks.length - 1];
    const map = {};
    for (const p of healthyPicks) map[keyFor(p)] = { summary: "x", setup: "x", catalyst: "x", outlook: "x", macroSupport: "supports", invalidation: ["a"], grade: "strong", score: keyFor(p) === keyFor(last) ? 99 : 60 };
    const out = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, { aiThesisMap: map });
    const convOf = (p) => p.conviction ?? Math.abs(p.total ?? 0);
    ok("ai-grade: a high AI score does NOT re-rank the roster (order stays deterministic)",
      out.length > 1 ? keyFor(out[0]) !== keyFor(last) : true);
    ok("ai-grade: roster is ordered by deterministic conviction",
      out.every((p, i) => i === 0 || convOf(out[i - 1]) >= convOf(p)));
  }
  // 4) applyAiThesisGrade overlays the tier/score; absent a grade it's a no-op.
  {
    const det = { tier: "strong", score: 6, pillarsAligned: 3, checklist: [] };
    const overlaid = applyAiThesisGrade(det, { grade: "moderate", score: 55, gradeReason: "ok" });
    ok("ai-grade: applyAiThesisGrade overrides tier + carries score/reason", overlaid.tier === "moderate" && overlaid.aiGraded === true && overlaid.aiScore === 55 && overlaid.aiGradeReason === "ok");
    const passthru = applyAiThesisGrade(det, { grade: "reject" });
    ok("ai-grade: a non-{strong,moderate,weak} grade leaves the deterministic tier (reject handled upstream)", passthru.tier === "strong" && passthru.aiGraded === false);
    const none = applyAiThesisGrade(det, null);
    ok("ai-grade: no AI thesis → deterministic tier stands", none.tier === "strong" && none.aiGraded === false);
  }
}

// --- 12e. macro-sensitivity per kind (every name reads ITS OWN drivers) ------
// The deterministic market read must be directionally correct for each macro
// kind, not just consumer names — space reads risk-appetite + cost of capital,
// bonds read yields, long-vol is inverse to risk, energy reads crude, financials
// read the curve, gold reads real yields + the dollar.
{
  const reg = (state, ax) => ({ state, axes: Object.fromEntries(Object.entries(ax).map(([k, v]) => [k, { score: v.s, label: v.l }])) });
  const easing = { s: 1, l: "Long yields -10 bps — easing" }, rising = { s: -1, l: "Long yields +14 bps — rising" };
  const dovish = { s: 1, l: "Fed dovish" }, hawkish = { s: -1, l: "Fed hawkish +12pt" };
  const ixUp = { s: 1, l: "Indexes +1.2% — firm" }, ixDn = { s: -2, l: "Indexes -2.1% — broad sell-off" };
  const hotCPI = { s: -1, l: "CPI 3.8% re-accelerating" }, coolCPI = { s: 1, l: "CPI 2.1% near target" };
  const oilUp = { s: -2, l: "Crude +6.2% — supply/geopolitical shock" }, vixSpike = { s: -2, l: "VIX 31 — acute stress" };
  const weakUSD = { s: 1, l: "DXY -0.5% — dollar easing" };
  const supp = (sym, side, regime) => buildMarketRead(sym, {}, side, regime).support;

  ok("kind: macroKindOf maps space → spaceGrowth", macroKindOf("RKLB", {}) === "spaceGrowth");
  ok("kind: macroKindOf maps the ETFs/staples (TLT→bondProxy, SMH→semiconductors, UVXY→volLong, KWEB→china, WMT→consumerStaples)",
    macroKindOf("TLT", {}) === "bondProxy" && macroKindOf("SMH", {}) === "semiconductors" && macroKindOf("UVXY", {}) === "volLong" && macroKindOf("KWEB", {}) === "china" && macroKindOf("WMT", {}) === "consumerStaples");
  // the big buckets are split by genuine macro driver — no name shares a wrong one
  ok("kind: tech splits megacap/semis/software/aiInfra/enterprise",
    macroKindOf("AAPL", {}) === "megacapTech" && macroKindOf("AVGO", {}) === "semiconductors" && macroKindOf("CRM", {}) === "softwareGrowth" && macroKindOf("VRT", {}) === "aiInfra" && macroKindOf("DELL", {}) === "enterpriseTech");
  ok("kind: financials split banks/brokers/payments/assetManagers",
    macroKindOf("JPM", {}) === "banks" && macroKindOf("SCHW", {}) === "brokers" && macroKindOf("V", {}) === "payments" && macroKindOf("BX", {}) === "assetManagers");
  ok("kind: consumer splits goods/restaurants/media/services",
    macroKindOf("NKE", {}) === "consumerDiscretionaryGoods" && macroKindOf("MCD", {}) === "restaurants" && macroKindOf("DIS", {}) === "mediaEntertainment" && macroKindOf("ABNB", {}) === "consumerServices");
  ok("kind: healthcare splits pharma/insurers/devices",
    macroKindOf("LLY", {}) === "pharma" && macroKindOf("UNH", {}) === "healthInsurers" && macroKindOf("BSX", {}) === "medicalDevices");
  // software (pure duration) reacts to a yield move; cyclical semis (AVGO) barely
  ok("sensitivity: software is more yield-sensitive than semis",
    Math.abs(buildMarketRead("CRM", {}, "call", reg("neutral", { yields: rising })).dir) >= Math.abs(buildMarketRead("AVGO", {}, "call", reg("neutral", { yields: rising })).dir));
  ok("sensitivity: semis read the dollar (a strong dollar is a headwind for a call)",
    buildMarketRead("AVGO", {}, "call", reg("neutral", { dxy: { s: -1, l: "DXY +0.8% — dollar bid" } })).support === "against");
  ok("sensitivity: space call SUPPORTED by risk-on + dovish + easing", supp("RKLB", "call", reg("risk-on", { indexes: ixUp, fed: dovish, yields: easing })) === "supports");
  ok("sensitivity: space call AGAINST in risk-off + hawkish", supp("RKLB", "call", reg("risk-off", { indexes: ixDn, fed: hawkish, yields: rising })) === "against");
  ok("sensitivity: long-bond (TLT) call SUPPORTED by falling yields", supp("TLT", "call", reg("neutral", { yields: easing, fed: dovish })) === "supports");
  ok("sensitivity: long-bond (TLT) call AGAINST when yields rise", supp("TLT", "call", reg("neutral", { yields: rising, fed: hawkish })) === "against");
  ok("sensitivity: long-vol (UVXY) is INVERSE — call SUPPORTED by risk-off + VIX spike", supp("UVXY", "call", reg("risk-off", { vix: vixSpike, indexes: ixDn })) === "supports");
  ok("sensitivity: long-vol (UVXY) call AGAINST in a calm risk-on tape", supp("UVXY", "call", reg("risk-on", { indexes: ixUp })) === "against");
  ok("sensitivity: discretionary (NKE) call AGAINST hot inflation + rising yields", supp("NKE", "call", reg("neutral", { inflation: hotCPI, yields: rising, fed: hawkish })) === "against");
  ok("sensitivity: discretionary (NKE) call SUPPORTED by cooling inflation + easing", supp("NKE", "call", reg("neutral", { inflation: coolCPI, yields: easing, fed: dovish })) === "supports");
  ok("sensitivity: discretionary (NKE) PUT SUPPORTED by hot inflation + rising yields", supp("NKE", "put", reg("neutral", { inflation: hotCPI, yields: rising, fed: hawkish })) === "supports");
  ok("sensitivity: energy (XOM) call SUPPORTED by an oil spike", supp("XOM", "call", reg("neutral", { commodity: oilUp })) === "supports");
  ok("sensitivity: financials (JPM) call SUPPORTED by rising yields (NIM)", supp("JPM", "call", reg("neutral", { yields: rising, indexes: ixUp })) === "supports");
  ok("sensitivity: gold (GLD) call SUPPORTED by easing yields + a weak dollar", supp("GLD", "call", reg("neutral", { yields: easing, dxy: weakUSD, fed: dovish })) === "supports");
  ok("sensitivity: the AI macroSupport overrides the deterministic read", buildMarketRead("NKE", {}, "call", reg("neutral", { inflation: hotCPI }), { macroSupport: "supports", macroDrivers: ["X"] }).support === "supports" && buildMarketRead("NKE", {}, "call", reg("neutral", {}), { macroSupport: "supports" }).source === "ai");
}

// --- 13. strategy routing through the full engine (IV z-score → structure) ---
// mkTicker grades strongly bullish; the IV z-score then drives the structure.
function mkStratTicker(iv, z, pctile, over) { const t = mkTicker({ spot: 120, sector: "Software", ...(over || {}) }); t.chains = mkBsChain(120, iv); t.ivRank = { pctile, n: 120, z, asOf: inEtDays(0) }; return t; }
const routeRich = buildTopPicks({ RICHIV: mkStratTicker(0.95, 2.6, 94) }, [], null, null, null, null, 0.045, {}).find((p) => p.symbol === "RICHIV");
const routeElevated = buildTopPicks({ ELEVIV: mkStratTicker(0.55, 1.6, 85) }, [], null, null, null, null, 0.045, {}).find((p) => p.symbol === "ELEVIV");
const routeOldBand = buildTopPicks({ OLDIV: mkStratTicker(0.55, 1.6, 65) }, [], null, null, null, null, 0.045, {}).find((p) => p.symbol === "OLDIV");
// Debit needs a non-elevated IV that ISN'T a naked candidate — force it by putting
// an earnings print in the window (blocks both naked and credit -> defined-risk debit).
const routeDebit = buildTopPicks({ DBTIV: mkStratTicker(0.45, 0.4, 45, { fundamentals: { nextEarningsDate: inEtDays(10) } }) }, [], null, null, null, null, 0.045, {}).find((p) => p.symbol === "DBTIV");
const routeNaked = buildTopPicks({ LOWIV: mkStratTicker(0.30, 0.0, 25) }, [], null, null, null, null, 0.045, {}).find((p) => p.symbol === "LOWIV");
ok("route: Very rich IV (94th pctile) → credit vertical (sells premium)", routeRich && routeRich.strategy.type === "credit" && routeRich.contract.structure === "credit_vertical" && routeRich.contract.optionType === "put");
ok(SD ? "route: Rich IV (85th pctile) → the rule asks for a single, never a credit spread (this fixture's single fails the option-price check, so it falls back to a debit)"
  : "route: Rich IV (85th pctile) → debit vertical, not credit",
  routeElevated && routeElevated.strategy.type !== "credit" && (SD
    ? (routeElevated.strategy.type === "long" || routeElevated.strategy.requested === "long")
    : routeElevated.strategy.type === "debit" && routeElevated.contract.structure === "debit_vertical"));
ok("route: the 65th percentile (old credit band) no longer sells premium", routeOldBand && routeOldBand.strategy.type !== "credit");
ok("route: low IV + imminent earnings → debit vertical (defined-risk, no naked/credit)", routeDebit && routeDebit.strategy.type === "debit" && routeDebit.contract.structure === "debit_vertical");
ok("route: strong + reasonable IV + strong thesis → naked long", routeNaked && Math.abs(routeNaked.total) >= PICKS_TIER_STRONG && routeNaked.strategy.type === "long" && routeNaked.contract.structure === "long");
ok("route: low IV never sells a credit spread", routeNaked && routeNaked.strategy.type !== "credit");
// Singles by default lets a moderate grade buy a single, so the strong-tier
// rule applies only to the earlier engine mix.
if (!SD) ok("route: a naked-long pick is always strong-tier", [routeRich, routeElevated, routeDebit, routeNaked].filter(Boolean).filter((p) => p.strategy.type === "long").every((p) => Math.abs(p.total) >= PICKS_TIER_STRONG));
// A credit spread must be sized by its capital at risk (maxLoss = width − credit),
// NOT the small credit it collects (which would suggest far too many contracts).
if (routeRich && routeRich.strategy.type === "credit" && routeRich.sizing) {
  const ACCT = 25000; // PICKS_DISPLAY_ACCOUNT default (tests don't override the env)
  const byLoss = Math.floor((routeRich.sizing.weight * ACCT) / (routeRich.contract.maxLoss * 100));
  const byCredit = Math.floor((routeRich.sizing.weight * ACCT) / (routeRich.contract.mid * 100));
  ok("sizing: credit spread sized by maxLoss, not the credit", routeRich.sizing.suggestedContracts === byLoss && (byLoss === 0 || byLoss <= byCredit));
}

// --- 14. structure-aware mark-to-market (P/L sign: + always = making money) ---
const mkLegSnap = (v) => ({ ...v, legs: v.legs.map((l) => ({ qty: l.qty, type: l.type, strike: l.strike, iv: l.iv, expiry: l.expiry })) });
const dEntry = { side: "call", contract: { structure: "debit_vertical", expiry: exp30, mid: dbt.mid, netDebit: dbt.netDebit, ...mkLegSnap(dbt) } };
ok("mark: debit ~flat at entry spot", Math.abs(markOptionToMarket(dEntry, { spot: 100 })) < 8);
ok("mark: debit profits as price rises (bull call)", markOptionToMarket(dEntry, { spot: 112 }) > 5);
ok("mark: debit loses as price falls", markOptionToMarket(dEntry, { spot: 90 }) < 0);
const cEntry = { side: "call", contract: { structure: "credit_vertical", expiry: exp30, mid: crd.mid, netCredit: crd.netCredit, shortStrike: crd.shortStrike, ...mkLegSnap(crd) } };
ok("mark: credit ~flat at entry spot", Math.abs(markOptionToMarket(cEntry, { spot: 100 })) < 14);
ok("mark: credit profits as it decays (price up, away from short put)", markOptionToMarket(cEntry, { spot: 115 }) > 5);
ok("mark: credit loses when short strike is breached", markOptionToMarket(cEntry, { spot: crd.shortStrike - 1 }) < 0);
ok("mark: legacy single-long still marks (+ when ITM move)", (() => { const e = { side: "call", contract: { strike: 100, expiry: exp30, mid: 5, iv: 0.4 } }; return markOptionToMarket(e, { spot: 110 }) > markOptionToMarket(e, { spot: 100 }); })());

// --- 15. earnings-history backfill helpers (guidance from transcripts + IV-crush move) ---
ok("guid: raises only → raised", transcriptGuidanceDirection([{ metric: "Revenue", value: "$1B", change: "raised" }, { metric: "EPS", value: "$2", change: "maintained" }]) === "raised");
ok("guid: cut only → lowered", transcriptGuidanceDirection([{ metric: "FY EPS", value: "$2", change: "lowered" }]) === "lowered");
ok("guid: withdrawn counts as a cut", transcriptGuidanceDirection([{ metric: "FY rev", value: "n/a", change: "withdrawn" }]) === "lowered");
ok("guid: raised AND cut → inline (mixed)", transcriptGuidanceDirection([{ metric: "Rev", value: "$1B", change: "raised" }, { metric: "EPS", value: "$2", change: "lowered" }]) === "inline");
ok("guid: maintained only → inline", transcriptGuidanceDirection([{ metric: "FY", value: "$4", change: "maintained" }]) === "inline");
ok("guid: first-time (new) guidance alone → null", transcriptGuidanceDirection([{ metric: "FY26", value: "$5", change: "new" }]) === null);
ok("guid: empty / missing rows → null", transcriptGuidanceDirection([]) === null && transcriptGuidanceDirection(null) === null);
// IV crush: 0.55 → 0.40 is a ~10.8% 1σ event move, ~8.6% in straddle terms
// (×sqrt(2/π) ≈ 0.8, 2026-11-17).
const crushEst = impliedMoveFromIvCrush(0.55, 0.40);
ok("crush: 55→40 vol reconstructs a ~8.6% straddle-scale move", crushEst > 0.083 && crushEst < 0.089);
ok("crush: straddle ratio is about 0.8", Math.abs(STRADDLE_SIGMA_RATIO - 0.798) < 0.001);
{
  const fromIv = { impliedMoveEstPct: 0.1082, ivPre: 0.55, ivPost: 0.40 };
  ok("crush rescale: re-reads an old 1σ estimate from the stored IVs", rescaleImpliedMoveEstimate(fromIv) && Math.abs(fromIv.impliedMoveEstPct - 0.0864) < 0.0005 && fromIv.impliedMoveEstV === IMPLIED_MOVE_EST_VERSION);
  ok("crush rescale: runs once", rescaleImpliedMoveEstimate(fromIv) === false);
  const noIv = { impliedMoveEstPct: 0.10 };
  ok("crush rescale: scales a stored estimate with no IVs", rescaleImpliedMoveEstimate(noIv) && Math.abs(noIv.impliedMoveEstPct - 0.0798) < 0.0001);
  const live = { impliedMovePct: 0.07, impliedMoveEstPct: 0.10 };
  ok("crush rescale: leaves a print with a live straddle stamp alone", rescaleImpliedMoveEstimate(live) === false && live.impliedMoveEstPct === 0.10);
}
ok("crush: no crush (post ≥ pre) → null", impliedMoveFromIvCrush(0.40, 0.40) === null && impliedMoveFromIvCrush(0.40, 0.55) === null);
ok("crush: missing sides → null", impliedMoveFromIvCrush(null, 0.4) === null && impliedMoveFromIvCrush(0.5, null) === null);
ok("crush: implausibly tiny diff → null", impliedMoveFromIvCrush(0.30001, 0.3) === null);

// --- 16. daily DCA dial (VOO/QQQ sizing — buildDcaPlan) ---
// Steady uptrend → the baseline 1×, never a skip.
const dcaUp = Array.from({ length: 300 }, (_, i) => 100 * Math.pow(1.0008, i));
const dcaPlanUp = buildDcaPlan(
  { VOO: { closes: dcaUp, spot: dcaUp[dcaUp.length - 1] * 1.001, asOf: "2026-07-16" }, QQQ: { closes: dcaUp, spot: dcaUp[dcaUp.length - 1] * 1.001, asOf: "2026-07-16" } },
  null, "2026-07-16T14:00:00.000Z",
);
ok("dca: uptrend → 1× baseline on both indexes", dcaPlanUp.indexes.length === 2 && dcaPlanUp.indexes.every((x) => x.multiplier === 1 && x.amountUsd === DCA_BASE_USD));
ok("dca: today's history row written with both calls", dcaPlanUp.history.length === 1 && dcaPlanUp.history[0].calls.VOO && dcaPlanUp.history[0].calls.QQQ);
// Bear-market pricing — ramp then a −20% slide plus a red day → the 4× tier.
const dcaCrash = [];
for (let i = 0; i < 260; i++) dcaCrash.push(100 * Math.pow(1.001, i));
const dcaPeak = dcaCrash[dcaCrash.length - 1];
for (let i = 1; i <= 40; i++) dcaCrash.push(dcaPeak * (1 - 0.005 * i));
const dcaCrashSpot = dcaCrash[dcaCrash.length - 1] * 0.98;
const dcaPlanDown = buildDcaPlan(
  { VOO: { closes: dcaCrash, spot: dcaCrashSpot, asOf: "2026-07-16" }, QQQ: { closes: dcaCrash, spot: dcaCrashSpot, asOf: "2026-07-16" } },
  dcaPlanUp, "2026-07-16T15:00:00.000Z",
);
ok("dca: bear-market slide → the 4× deep-discount tier", dcaPlanDown.indexes.every((x) => x.multiplier === 4 && x.tier.key === "max"));
ok("dca: same-ET-day history row upserted, not appended", dcaPlanDown.history.length === 1);
// Structural gate on the 4× tier: a fast −22% slide off a recent blow-off top
// that never breaks the (much lower) 200-day average can score 12 points, but
// it is NOT bear-market pricing — it must ship the 3× correction tier, and
// the "long-term trend broken" note must not render.
const dcaSpike = [];
for (let i = 0; i < 260; i++) dcaSpike.push(100);            // long flat base keeps the 200D low
for (let i = 1; i <= 20; i++) dcaSpike.push(100 + 3 * i);     // blow-off rally to 160
for (let i = 1; i <= 20; i++) dcaSpike.push(160 - 1.6 * i);   // fast slide to 128
const dcaSpikeSpot = dcaSpike[dcaSpike.length - 1] * 0.975;   // red day, dd ≈ 22%
const dcaPlanSpike = buildDcaPlan(
  { VOO: { closes: dcaSpike, spot: dcaSpikeSpot, asOf: "2026-07-16" }, QQQ: { closes: dcaSpike, spot: dcaSpikeSpot, asOf: "2026-07-16" } },
  null, "2026-07-16T15:00:00.000Z",
);
ok("dca: deep slide still above the 200D → capped at the 3× tier (max-tier gate)",
  dcaPlanSpike.indexes.every((x) => x.sma.d200 > 0 && x.multiplier === 3 && x.tier.key === "heavy"));
ok("dca: overlapping 20D/50D/RSI/z reads of one close are capped",
  dcaPlanDown.indexes.every((x) => x.overlap && x.overlap.shortCapped <= 4
    && (x.overlap.shortRaw <= 4 || x.points < x.reads.reduce((a, s) => a + s.pts, 0))));
ok("dca: every read ships label + pts on the card", dcaPlanDown.indexes[0].reads.length === 5 && dcaPlanDown.indexes[0].reads.every((r) => r.label && Number.isFinite(r.pts)));
// A missing symbol carries its prior entry forward stale; today's history row
// keeps the earlier build's fresh call (merge, not replace).
const dcaPlanMiss = buildDcaPlan(
  { QQQ: { closes: dcaUp, spot: dcaUp[dcaUp.length - 1], asOf: "2026-07-16" } },
  dcaPlanDown, "2026-07-16T16:00:00.000Z",
);
const dcaVooStale = dcaPlanMiss.indexes.find((x) => x.symbol === "VOO");
ok("dca: missing bars → prior entry carried stale-marked", dcaVooStale && dcaVooStale.stale === true && dcaVooStale.multiplier === 4);
const dcaLastRow = dcaPlanMiss.history[dcaPlanMiss.history.length - 1];
ok("dca: history merge keeps the earlier fresh call for the missed symbol", dcaLastRow.calls.QQQ && dcaLastRow.calls.QQQ.m === 1 && dcaLastRow.calls.VOO && dcaLastRow.calls.VOO.m === 4);
// No inputs at all → everything carried stale, history untouched.
const dcaPlanNone = buildDcaPlan({}, dcaPlanDown, "2026-07-16T17:00:00.000Z");
ok("dca: no inputs → all entries stale, history unchanged", dcaPlanNone.indexes.every((x) => x.stale) && JSON.stringify(dcaPlanNone.history) === JSON.stringify(dcaPlanDown.history));

ok("asPctPoints: a known −0.04 fraction becomes −4", asPctPoints(-0.04) === -4);
ok("asPctPoints: a value already in points is left alone", asPctPoints(-4) === -4 && asPctPoints(12.5) === 12.5);
ok("asPctPoints: |x| > 2 is never multiplied again", asPctPoints(3) === 3 && asPctPoints(-25) === -25);
ok("asPctPoints: explicit fraction hint always ×100", asPctPoints(0.04, "fraction") === 4);
ok("asPctPoints: explicit points hint never ×100", asPctPoints(0.8, "points") === 0.8);
ok("asPctPoints: a missing value is null, never 0",
  [null, undefined, ""].every((v) => ["auto", "points", "fraction"].every((h) => asPctPoints(v, h) === null)) && asPctPoints(0, "points") === 0);
{
  // Rows as Yahoo sends them (GOOG and BABA, read 2026-05-29: fmt "94.30%" and "-24.55%").
  const beat = yahooEpsRow({ quarter: new Date("2026-03-31T00:00:00Z"), period: "-1q", epsActual: 5.11, epsEstimate: 2.62989, surprisePercent: 0.943 });
  const miss = yahooEpsRow({ quarter: "2025-09-30T00:00:00.000Z", epsActual: 4.36, epsEstimate: 5.78, surprisePercent: -0.2455 });
  ok("Yahoo EPS row: the surprise comes as a fraction and is kept in points", beat.surprisePct === 94.3 && miss.surprisePct === -24.55 && beat.date === "2026-03-31");
  ok("Yahoo EPS row: the stated surprise agrees with actual against estimate",
    [beat, miss].every((r) => Math.abs((r.epsActual / r.epsEstimate - 1) * 100 - r.surprisePct) < 0.1));
  ok("Yahoo EPS row: a quarter with no surprise stays unknown",
    yahooEpsRow({ epsActual: 1, epsEstimate: null }).surprisePct === null && yahooEpsRow(null).epsActual === null);
}
{
  const fix = (ev) => { const e = { ...ev }; return [repairEpsSurprise(e), e.surprisePct]; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  ok("EPS surprise repair: a false 0 is rebuilt from actual and estimate", same(fix({ epsActual: 1.2, epsEstimate: 1, surprisePct: 0 }), [true, 20]));
  ok("EPS surprise repair: a missing one is filled the same way, on a loss too", same(fix({ epsActual: -0.5, epsEstimate: -0.4, surprisePct: null }), [true, -25]));
  ok("EPS surprise repair: a 0 with no estimate is blanked", same(fix({ epsActual: 1.2, epsEstimate: null, surprisePct: 0 }), [true, null]));
  ok("EPS surprise repair: a real 0, a rounding gap and a stated surprise are left alone",
    same(fix({ epsActual: 1, epsEstimate: 1, surprisePct: 0 }), [false, 0]) && same(fix({ epsActual: 1.005, epsEstimate: 1, surprisePct: 0 }), [false, 0])
    && same(fix({ epsActual: 1.2, epsEstimate: 1, surprisePct: 18 }), [false, 18]) && same(fix({ epsActual: 0, epsEstimate: 0, surprisePct: 0 }), [false, 0]));
  ok("earnings verdict: a report with no stated surprise reads actual against estimate",
    earningsEpsVerdict({ epsActual: 1.2, epsEstimate: 1, surprisePct: null }) === "beat" && earningsEpsVerdict({ surprisePct: null }) === null);
}
ok("earnings verdict: a 0.8 point surprise stays in line, not an 80% beat",
  earningsEpsVerdict({ surprisePct: 0.8 }) === "inline");
ok("earnings verdict: a −4 point miss is a miss",
  earningsEpsVerdict({ surprisePct: -4 }) === "miss");
ok("earnings verdict: a stored −0.04 fraction is not auto-scaled at the surprise reader",
  earningsEpsVerdict({ surprisePct: -0.04 }) === "inline");

const qualityPass = stockQualityGate(mkTicker({
  fundamentals: {
    profitMargin: 12, freeCashFlow: 1e9, totalCash: 5e9, totalDebt: 1e9, debtToEquity: 40,
    revenueGrowthYoy: 8, netMarginHistory: [{ value: 10 }, { value: 11 }],
  },
}));
ok("stock quality: complete books pass", qualityPass.pass === true && qualityPass.coverage.complete === true);
ok("stock quality: complete books ship coverage on every check",
  qualityPass.checks.every((c) => c.covered === true) && qualityPass.coverage.missing.length === 0);
const qualityOr = stockQualityGate(mkTicker({
  fundamentals: {
    profitMargin: -2, freeCashFlow: 1e9, totalCash: 5e9, totalDebt: 1e9, debtToEquity: 40,
    revenueGrowthYoy: 8, netMarginHistory: [{ value: 10 }, { value: 11 }],
  },
}));
ok("stock quality: margin AND FCF must both be non-negative when both exist", qualityOr.pass === false
  && qualityOr.checks.some((c) => c.key === "profit" && c.ok === false));
const qualityDebtMissing = stockQualityGate(mkTicker({
  fundamentals: {
    profitMargin: 12, freeCashFlow: 1e9, revenueGrowthYoy: 8,
    netMarginHistory: [{ value: 10 }, { value: 11 }],
  },
}));
ok("stock quality: missing debt/cash/D/E fails closed", qualityDebtMissing.pass === false
  && qualityDebtMissing.checks.some((c) => c.key === "debt" && c.ok === false && c.covered === false)
  && qualityDebtMissing.coverage.missing.includes("debt"));
const qualityNegEquity = stockQualityGate(mkTicker({
  fundamentals: {
    profitMargin: 12, freeCashFlow: 1e9, totalCash: 5e9, totalDebt: 1e9, debtToEquity: -50,
    revenueGrowthYoy: 8, netMarginHistory: [{ value: 10 }, { value: 11 }],
  },
}));
ok("stock quality: negative equity fails", qualityNegEquity.pass === false
  && qualityNegEquity.checks.some((c) => c.key === "debt" && c.ok === false));
const qualityNoRev = stockQualityGate(mkTicker({
  fundamentals: {
    profitMargin: 12, freeCashFlow: 1e9, totalCash: 5e9, totalDebt: 1e9, debtToEquity: 40,
    revenueGrowthYoy: null, netMarginHistory: [{ value: 10 }, { value: 11 }],
  },
}));
ok("stock quality: missing revenue history fails closed", qualityNoRev.pass === false
  && qualityNoRev.checks.some((c) => c.key === "revenue" && c.ok === false && c.covered === false)
  && qualityNoRev.coverage.complete === false && qualityNoRev.coverage.missing.includes("revenue"));

const liveStreakBars = [
  { t: "2026-01-02", c: 100, v: 1e6 },
  { t: "2026-01-03", c: 101, v: 1e6 },
  { t: "2026-01-04", c: 102, v: 1e6 },
  { t: "2026-01-05", c: 90, v: 5e6 },
];
ok("streaks: drop the live candle unless the session is closed",
  confirmedDailyBars(liveStreakBars, "REGULAR", new Date("2026-01-05T16:00:00Z")).length === 3
  && confirmedDailyBars(liveStreakBars, "CLOSED").length === 4);
const liveStreak = computeStreakForTicker("TEST", confirmedDailyBars(liveStreakBars, "REGULAR", new Date("2026-01-05T16:00:00Z")));
const closedStreak = computeStreakForTicker("TEST", confirmedDailyBars(liveStreakBars, "CLOSED"));
ok("streaks: unfinished red candle does not snap a green run",
  liveStreak && liveStreak.current && liveStreak.current.color === "green"
  && closedStreak && closedStreak.current && closedStreak.current.color === "red");
ok("capex YoY: mixed cohort uses only names in both years",
  capexCohortYoy([
    { fyLatest: { val: 10 }, fyPrior: { val: 8 } },
    { fyLatest: { val: 100 } },
  ]).yoyPct === 25);

// --- 2026-10-10 grade signal revision (bullish-leaning by design) ----------
const sigOf = (g, pillar, key) => g?.pillars?.[pillar]?.signals?.find((x) => x.key === key) || null;
const gradeOne = (data, opts = {}, unusual = null) => buildGradesIndex({ ONE: data }, [], null, unusual, null, null, opts).ONE;

// --- 2027-01-06 Stocktwits left the grade (PICKS_STOCKTWITS_VOTE=1 scores it again)
{
  const posts = (bullishPct, bearishPct) => ({ msgCount24h: 20, bullishPct, bearishPct, sources: { stocktwits: {} } });
  const read = (social) => { const g = gradeOne(mkTicker({ social })); return { total: g.total, row: sigOf(g, "narrative", "social") }; };
  const [none, bulls, bears] = [read(null), read(posts(70, 10)), read(posts(10, 70))];
  const point = PICKS_STOCKTWITS_VOTE ? 1 : 0;
  ok(`stocktwits: a bullish or bearish crowd ${point ? "moves" : "does not move"} the grade`,
    bulls.row.score === point && bears.row.score === (point ? -1 : 0)
    && (point ? bulls.total > none.total && bears.total < none.total : bulls.total === none.total && bears.total === none.total),
    JSON.stringify([none, bulls, bears]));
  ok("stocktwits: the reading still shows on the grade card", bulls.row.available === true && bulls.row.value === "+60%" && /not scored/.test(bulls.row.note) === !point);
  {
    // Settings are read when build.mjs loads, so the other side runs in a child process.
    const code = `const B = await import(${JSON.stringify(new URL("./build.mjs", import.meta.url).href)});
      const g = B.buildGradesIndex({ ONE: ${JSON.stringify(mkTicker({ social: posts(70, 10) }))} }, [], null, null, null, null, {}).ONE;
      console.log("RESULT " + JSON.stringify([g.pillars.narrative.signals.find((x) => x.key === "social").score, B.GRADE_MODEL_VERSION, B.thesisDriverKeys(["social"], g).length]));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, PICKS_MACRO_CONTEXT: "1", FLOW_SIGNED: "1", PICKS_STOCKTWITS_VOTE: point ? "0" : "1" }, encoding: "utf8" });
    const got = (child.stdout.match(/^RESULT (.*)$/m) || [])[1];
    const allTrades = !/^(0|off|false|no)$/i.test(process.env.FLOW_ALL_TRADES || "");
    ok("stocktwits: the switch turns the point, the record tag and the driver list together",
      got === JSON.stringify(point ? [0, allTrades ? "2027-01-all-trades" : "2027-01-no-stocktwits", 0] : [1, allTrades ? "2027-01-all-trades-stocktwits" : "2026-12-eps-surprise", 1]), got || child.stderr.slice(-400));
  }
}
{
  const baseData = mkTicker({ fundamentals: { earningsGrowthYoy: 35, revenueGrowthYoy: 22, targetMeanPrice: 115, growthEstimateCurY: 5 } });
  baseData.news = { sentiment: "neutral", builtAt: new Date().toISOString(), headlines: [{ title: "ONE reaffirms full-year guidance", publishedAt: new Date().toISOString() }] };
  baseData.aiSignals.guidance = { direction: "inline", evidence: "ONE reaffirms full-year guidance" };
  const base = gradeOne(baseData);
  ok("signals v2: EPS growth >=30% scores +2", sigOf(base, "fundamentals", "epsGrowth")?.score === 2);
  ok("signals v2: revenue growth >=20% scores +2", sigOf(base, "fundamentals", "revGrowth")?.score === 2);
  ok("signals v2: a +15% analyst target no longer earns a point", sigOf(base, "fundamentals", "analystTarget")?.score === 0);
  ok("signals v2: net margin and trajectory are not scored rows",
    !sigOf(base, "fundamentals", "netMargin") && !sigOf(base, "fundamentals", "trajectory"));
  ok("signals v2: trajectory is still returned for display/downstream", !!base.pillars.fundamentals.trajectory?.dir);
  const inlineG = sigOf(base, "fundamentals", "guidance");
  ok("signals v2: in-line guidance scores +1 (was +2)", inlineG?.score === 1);
  const fyLow = mkTicker({ fundamentals: { growthEstimateCurY: 5 } }); fyLow.aiSignals = { guidance: null, majorContract: null };
  ok("signals v2: estimate fallback 0–10% growth scores 0", sigOf(gradeOne(fyLow), "fundamentals", "guidance")?.score === 0);
  const fyHi = mkTicker({ fundamentals: { growthEstimateCurY: 14 } }); fyHi.aiSignals = { guidance: null, majorContract: null };
  ok("signals v2: estimate fallback >=10% growth scores +1", sigOf(gradeOne(fyHi), "fundamentals", "guidance")?.score === 1);
  const target20 = gradeOne(mkTicker({ fundamentals: { targetMeanPrice: 125 } }));
  ok("signals v2: a +25% analyst target scores +1", sigOf(target20, "fundamentals", "analystTarget")?.score === 1);
  const tiny = gradeOne(mkTicker({ fundamentals: { earningsHistory: [{ date: inEtDays(-20), epsActual: 0.03, epsEstimate: 0.02, surprisePct: 50 }] } }));
  ok("signals v2: surprise on a <$0.10 EPS estimate is not scored", sigOf(tiny, "fundamentals", "earningsSurprise")?.score === 0);
  const real = gradeOne(mkTicker({ fundamentals: { earningsHistory: [{ date: inEtDays(-20), epsActual: 1.4, epsEstimate: 1.0, surprisePct: 40 }] } }));
  ok("signals v2: surprise on a normal EPS base still scores", sigOf(real, "fundamentals", "earningsSurprise")?.score === 2);
  const fromYahoo = (surprisePercent, epsActual) => sigOf(gradeOne(mkTicker({ fundamentals: { earningsHistory: [yahooEpsRow({ quarter: inEtDays(-40), epsActual, epsEstimate: 1, surprisePercent })] } })), "fundamentals", "earningsSurprise");
  ok("signals v2: Yahoo's own rows vote (+2 over 25%, +1 over 10%, 0 inside, -1 and -2 below)",
    [[0.4, 1.4, 2], [0.12, 1.12, 1], [0.05, 1.05, 0], [-0.15, 0.85, -1], [-0.3, 0.7, -2]].every(([p, a, want]) => fromYahoo(p, a)?.score === want) && fromYahoo(0.4, 1.4)?.value === "+40%");
  ok("signals v2: a report with no surprise does not vote or read +0%", fromYahoo(null, 1.4)?.score === 0 && fromYahoo(null, 1.4)?.value == null);
}
// --- 2026-10-20 sector growth norms (lib/sector-growth.mjs) ------------------
{
  const AS_OF_ISO = "2026-10-20T15:00:00Z";
  const gradeAs = (sym, data) => buildGradesIndex({ [sym]: data }, [], null, null, null, null, { builtAtIso: AS_OF_ISO })[sym];
  const qRows = (vals) => vals.map((value, i) => ({ date: ["2025-06-30", "2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"][i + 6 - vals.length], value }));
  const cost = gradeAs("COST", mkTicker({ sector: "Consumer Defensive", fundamentals: { revenueGrowthYoy: 7.5, earningsGrowthYoy: 11 } }));
  const costRev = sigOf(cost, "fundamentals", "revGrowth");
  ok("sector growth: COST 7.5% revenue scores +1 on the retail norm (the old bar gave 0)",
    costRev?.score === 1 && costRev.growthProfile === "retail" && costRev.value === "7.5% · above norm", JSON.stringify(costRev));
  ok("sector growth: COST row note names the retail norm", /^Retail norm 2–7%/.test(costRev?.note || ""), costRev?.note);
  const crwd = gradeAs("CRWD", mkTicker({ fundamentals: { revenueGrowthYoy: 22, earningsGrowthYoy: null } }));
  ok("sector growth: CRWD 22% revenue scores +1 on the software norm (the old bar gave +2)", sigOf(crwd, "fundamentals", "revGrowth")?.score === 1);
  const crwdEps = sigOf(crwd, "fundamentals", "epsGrowth");
  ok("sector growth: missing EPS growth is no data, not 0%", crwdEps?.available === false && crwdEps.value === null && crwdEps.score === 0, JSON.stringify(crwdEps));
  const intu = gradeAs("INTU", mkTicker({ fundamentals: { revenueGrowthYoy: 10.4, earningsGrowthYoy: 10.7 } }));
  ok("sector growth: INTU 10.4% revenue / 10.7% EPS are both below the software norm (-1/-1)",
    sigOf(intu, "fundamentals", "revGrowth")?.score === -1 && sigOf(intu, "fundamentals", "epsGrowth")?.score === -1);
  const recovering = gradeAs("CRM", mkTicker({ fundamentals: {
    revenueGrowthYoy: -10, earningsGrowthYoy: 20,
    revenueHistory: qRows([100, 100, 100, 100, 60, 90]), lastQuarter: { date: "2026-09-30" },
  } }));
  const recRev = sigOf(recovering, "fundamentals", "revGrowth");
  ok("sector growth: -40% -> -10% revenue is not scored as shrinking", recRev?.score === 0 && recRev.growthVerdict === "recovering", JSON.stringify(recRev));
  const oneOff = gradeAs("MRVL", mkTicker({ fundamentals: { revenueGrowthYoy: 27.6, earningsGrowthYoy: -80.4 } }));
  ok("sector growth: a one-quarter EPS drop on healthy revenue is not scored",
    sigOf(oneOff, "fundamentals", "epsGrowth")?.score === 0 && /one quarter/.test(sigOf(oneOff, "fundamentals", "epsGrowth")?.value || ""));
  const fundSum = (g) => g.pillars.fundamentals.signals.reduce((a, x) => a + (Number(x.contribution) || 0), 0);
  ok("sector growth: the pillar score is still the clamped sum of its rows",
    [cost, crwd, intu, recovering, oneOff].every((g) => g.pillars.fundamentals.score === Math.max(-5, Math.min(5, fundSum(g)))));
  ok("sector growth: names without a profile keep the legacy bars",
    sigOf(gradeOne(mkTicker({ fundamentals: { revenueGrowthYoy: 8 } })), "fundamentals", "revGrowth")?.score === 1
    && sigOf(gradeOne(mkTicker({ fundamentals: { revenueGrowthYoy: 8 } })), "fundamentals", "revGrowth")?.growthProfile === undefined);
  // The macro read (on by default since 2026-11-08) moves the version on top of the price-pillar fix.
  // Signed option flow (2026-11-16, FLOW_SIGNED=0 turns it off) moves it again.
  {
    const macroOn = process.env.PICKS_MACRO_CONTEXT !== "0", flowOn = process.env.FLOW_SIGNED !== "0", stockOn = PICKS_STOCKTWITS_VOTE;
    const want = !flowOn ? (macroOn ? "2026-11-macro-context" : "2026-11-price-pillar")
      : `${PICKS_FLOW_ALL_TRADES ? `2027-01-all-trades${stockOn ? "-stocktwits" : ""}` : stockOn ? "2026-12-eps-surprise" : "2027-01-no-stocktwits"}${macroOn ? "" : "-no-macro"}`;
    ok(`grade version is ${want}`, GRADE_MODEL_VERSION === want);
  }
}
{
  const nowMs = Date.now();
  const withNews = (status, ageDays, title = "Acme wins $2B defense contract") => ({
    aiSignals: { majorContract: { status, evidence: title } },
    news: { headlines: [{ title, publishedAt: new Date(nowMs - ageDays * 86400000).toISOString() }] },
  });
  ok("major contract: a deal headline inside 30 days keeps the flag", freshMajorContractStatus(withNews("won", 5), nowMs) === "won");
  ok("major contract: a deal headline older than 30 days expires the flag", freshMajorContractStatus(withNews("won", 40), nowMs) === null);
  ok("major contract: a fresh but unrelated headline does not keep it", freshMajorContractStatus(withNews("lost", 2, "Acme shares slip on market weakness"), nowMs) === null);
  ok("major contract: no headlines means not scored", freshMajorContractStatus({ aiSignals: { majorContract: { status: "won" } } }, nowMs) === null);
  const stale = mkTicker(); Object.assign(stale, withNews("won", 45)); stale.news.sentiment = "bullish";
  ok("major contract: an expired flag scores 0 on the grade", sigOf(gradeOne(stale), "fundamentals", "majorContract")?.score === 0);
  const fresh = mkTicker(); Object.assign(fresh, withNews("won", 3)); fresh.news.sentiment = "bullish";
  ok("major contract: a fresh flag still scores +2", sigOf(gradeOne(fresh), "fundamentals", "majorContract")?.score === 2);
}
{
  const ob = gradeOne(mkTicker({ technicals: { rsi: 80, rsi5d: 84, macd: { hist: -0.2, line: 1, signal: 1.2 } } }));
  ok("signals v2: overbought-and-turning RSI scores -1 (was -3)", sigOf(ob, "technicals", "rsiReading")?.score === -1);
  const os = gradeOne(mkTicker({ technicals: { rsi: 20, rsi5d: 16, macd: { hist: 0.2, line: -1, signal: -1.2 } } }));
  ok("signals v2: oversold-and-turning RSI scores +2 (was +3)", sigOf(os, "technicals", "rsiReading")?.score === 2);
}
{
  // The older flow rule (FLOW_SIGNED=0), kept in lib/flow-direction.mjs.
  const flowContracts = (calls, puts) => [
    ...Array.from({ length: calls }, () => ({ side: "call", tape: "ask" })),
    ...Array.from({ length: puts }, () => ({ side: "put", tape: "ask" })),
  ];
  ok("signals v2: a 0.6 flow ratio is no longer bearish", legacyFlowVote(flowContracts(2, 4)).vote === 0);
  ok("signals v2: a <=0.5 flow ratio is bearish", legacyFlowVote(flowContracts(1, 5)).vote === -1);
  ok("signals v2: bullish flow bar unchanged at 1.5", legacyFlowVote(flowContracts(5, 1)).vote === 1);
  const oiOpts = (c, p) => ({ oiTracker: { scannedAt: new Date().toISOString(), tickers: [{ symbol: "ONE", callOiTotal: c, putOiTotal: p }] } });
  ok("signals v2: OI C/P 0.6 is no longer bearish", sigOf(gradeOne(mkTicker(), oiOpts(60, 100)), "mechanicals", "oiSkew")?.score === 0);
  ok("signals v2: OI C/P below 0.5 is bearish", sigOf(gradeOne(mkTicker(), oiOpts(40, 100)), "mechanicals", "oiSkew")?.score === -1);
  ok("signals v2: OI C/P bullish bar unchanged above 1.5", sigOf(gradeOne(mkTicker(), oiOpts(200, 100)), "mechanicals", "oiSkew")?.score === 1);
  const siT = (pf, now, prev, bars) => mkTicker({ fundamentals: { shortInterest: { settlementDate: inEtDays(-5), percentFloat: pf, sharesShort: now, priorSharesShort: prev } }, ...(bars ? { _bars: bars } : {}) });
  const upBars = mkBars(100, 40, 0.004), downBars = mkBars(100, 40, -0.004);
  ok("five-session return helper reads bars", fiveSessionReturnPct({ _bars: upBars }) > 0 && fiveSessionReturnPct({ _bars: downBars }) < 0);
  ok("signals v2: high SI alone is not bullish", sigOf(gradeOne(siT(22, 100, 100, upBars)), "mechanicals", "shortInterest")?.score === 0);
  ok("signals v2: high SI + covering + price up scores +1", sigOf(gradeOne(siT(22, 80, 100, upBars)), "mechanicals", "shortInterest")?.score === 1);
  ok("signals v2: covering while price falls is not a squeeze", sigOf(gradeOne(siT(22, 80, 100, downBars)), "mechanicals", "shortInterest")?.score === 0);
  ok("signals v2: covering on low SI is not a squeeze", sigOf(gradeOne(siT(6, 80, 100, upBars)), "mechanicals", "shortInterest")?.score === 0);
  ok("signals v2: rising short interest stays -1", sigOf(gradeOne(siT(22, 120, 100, upBars)), "mechanicals", "shortInterest")?.score === -1);
}
{
  ok("AI reserve: bulk calls stop at cap minus reserve", aiReserveBlocks(3_750_000, 4_000_000, 300_000, false) === true);
  ok("AI reserve: priority calls may use the reserve", aiReserveBlocks(3_750_000, 4_000_000, 300_000, true) === false);
  ok("AI reserve: under the line nobody is blocked", aiReserveBlocks(3_000_000, 4_000_000, 300_000, false) === false);
  ok("AI reserve: 0 disables the reserve", aiReserveBlocks(3_999_999, 4_000_000, 0, false) === false);
  const covered = ensureTickerCoverage([], TICKERS.slice(0, 40));
  ok("narratives: watchlist filler is neutral, not bullish",
    covered.length > 0 && covered.every((n) => n.autogenerated && n.sentiment === "neutral"));
}

{
  // Leveraged-ETF log: a data gap on a covered name keeps the entry open, but
  // an underlying or group that left coverage closes instead of staying open.
  ok("lev universe: a tracked single and a group with members are covered",
    levEtfEntryInUniverse({ under: "NVDA" }) && levEtfEntryInUniverse({ group: "semis" }) && levEtfEntryInUniverse({ group: "nasdaq" }));
  ok("lev universe: a name outside TICKERS or the single registry is not covered",
    !levEtfEntryInUniverse({ under: "APP" }) && !levEtfEntryInUniverse({ under: "ZZZZ" }));
  ok("lev universe: a group with no proxy and under two tracked members (industrials: BA alone) is not covered",
    !levEtfEntryInUniverse({ group: "industrials" }) && !levEtfEntryInUniverse({ group: "no-such-group" }));
  const prior = {
    open: [
      { etf: "NVDL", kind: "single", under: "NVDA", group: null, direction: "bull", entryPx: 50, lastPx: 50 },
      { etf: "APPX", kind: "single", under: "APP", group: null, direction: "bull", entryPx: 20, lastPx: 21 },
      { etf: "DUSL", kind: "sector", under: "Industrials", group: "industrials", direction: "bull", entryPx: 40, lastPx: 39 },
    ],
    closed: [],
  };
  const payload = { ideas: [], watch: [], stillPassing: [], coverage: { singles: [], groups: [] } };
  const { log } = reconcileLevEtfLog(payload, prior, { NVDL: { price: 52 }, APPX: { price: 22 } }, "2026-10-19T15:00:00.000Z");
  ok("lev log: a covered name with no grade this build stays open", log.open.map((e) => e.etf).join() === "NVDL");
  const closedBy = Object.fromEntries(log.closed.map((e) => [e.etf, e]));
  ok("lev log: a removed underlying and an empty group close as left-universe",
    closedBy.APPX?.exitReason === "left-universe" && closedBy.DUSL?.exitReason === "left-universe");
  ok("lev log: the close takes the live quote, or the last mark when none", closedBy.APPX?.exitPx === 22 && closedBy.DUSL?.exitPx === 39 && closedBy.DUSL?.exitStale === true);
}

{
  // Losing-streak bar: an engaged edge gate lifts the open-pick score to 8;
  // otherwise open picks keep the normal Strong bar.
  ok("edge gate: open-pick bar stays Strong on a healthy or thin record",
    edgeGatedConviction(null).strongBar === PICKS_TIER_STRONG && edgeGatedConviction(mkClosed(20, 12)).strongBar === PICKS_TIER_STRONG);
  ok("edge gate: a losing record lifts the open-pick bar to 8",
    edgeGatedConviction(mkClosed(20, -20)).strongBar === 8 && edgeGatedConviction([...mkClosed(8, 20), ...mkClosed(16, -30)]).strongBar === 8);
  ok("classify: a 7 under the raised bar is watch-listed as edge-bar",
    classifyPick(7, "strong", false, { strongBar: 8 }).group === "watch" && classifyPick(7, "strong", false, { strongBar: 8 }).demotion === "edge-bar");
  ok("classify: an 8 clears the raised bar", classifyPick(8, "strong", false, { strongBar: 8 }).group === "actionable");
  // An active sector story puts these names above 8, so the raised bar has something to let through.
  const story = [{ name: "AI buildout", status: "active", strength: 80, lifecycleStage: "expansion", longs: Object.keys(healthyUniverse), shorts: [] }];
  const losing = buildTopPicks(healthyUniverse, story, null, null, null, null, 0.045, { priorClosed: mkClosed(20, -20) });
  const strongMaxTotal = Math.max(...losing.map((p) => Math.abs(p.total)));
  ok("edge gate: rosterMeta reports the open-pick bar", healthyPicks.rosterMeta.actionableBar === PICKS_TIER_STRONG && losing.rosterMeta.actionableBar === 8);
  ok("edge gate: under the raised bar every open pick scores 8+",
    losing.filter((p) => p.group === "actionable").every((p) => Math.abs(p.total) >= 8) && strongMaxTotal >= 8);

  // AI-slot priority: names that can still become open picks are graded first.
  const { scored } = scoreAllTickers(healthyUniverse, [], null, null, null, null, {});
  const ready = scored.filter((r) => !openPickPrecheck(r, "call", false, { rfr: 0.045 }));
  ok("ai slots: the healthy fixture clears the deterministic precheck", ready.length >= 2);
  const low = { sym: "LOWX", total: 5, side: "call", drivers: [], timing: { state: "go" }, data: { spot: 50, fundamentals: {} } };
  ok("ai slots: precheck names the blocking rule",
    openPickPrecheck(low, "call", false, {}) === "below-bar"
      && openPickPrecheck(low, "call", true, {}) === "tactical"
      && openPickPrecheck({ sym: "X", total: 9 }, "call", false, {}) === "no-data"
      && openPickPrecheck(ready[0], "call", false, { strongBar: Math.abs(ready[0].total) + 1, rfr: 0.045 }) === "below-bar");
  const cands = [{ r: low, side: "call", tactical: false }, ...ready.map((r) => ({ r, side: "call", tactical: false }))];
  const pr = prioritizeAiSlots(cands, { rfr: 0.045 });
  ok("ai slots: ready names move ahead of a higher-ranked name that can't open",
    pr.ready >= 1 && pr.ordered[0].r.sym !== "LOWX" && pr.ordered.findIndex((c) => c.r.sym === "LOWX") >= pr.ready);
  ok("ai slots: nothing is added or lost", pr.ordered.length === cands.length && pr.ordered.find((c) => c.r.sym === "LOWX").precheck === "below-bar");

  // Nothing can open → no new grader calls. A fake key proves the skip happens
  // before any client is built (a call here would try the network).
  {
    const savedKey = process.env.GEMINI_API_KEY, savedAi = process.env.AI_THESIS;
    process.env.GEMINI_API_KEY = "smoke-test-key"; delete process.env.AI_THESIS;
    const blocked = [0, 1, 2].map((i) => ({ sym: "WAIT" + i, total: 9 + i, side: "call", drivers: [], timing: { state: "wait", hardWait: "event" }, data: { spot: 100, fundamentals: {} } }));
    const none = await generateAiTheses({ scored: blocked, regimeBand: "neutral" }, null, {}, {});
    ok("ai skip: no candidate can open → grader skipped, no grades written",
      none.skipped && none.skipped.reason === "none-ready" && none.skipped.candidates === 3 && Object.keys(none.map).length === 0);
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
    if (savedAi === undefined) delete process.env.AI_THESIS; else process.env.AI_THESIS = savedAi;
    process.env.AI_THESIS = "0";
    const some = await generateAiTheses(scoreAllTickers(healthyUniverse, [], null, null, null, null, {}), null, { rfr: 0.045 }, {});
    if (savedAi === undefined) delete process.env.AI_THESIS; else process.env.AI_THESIS = savedAi;
    ok("ai skip: the grader still runs when a name can open", some.skipped === null);
    const skippedRoster = buildTopPicks(healthyUniverse, [], null, null, null, null, 0.045, { aiThesisMap: {}, aiGraderSkipped: true });
    ok("ai skip: a skipped grader can't let an ungraded name open",
      skippedRoster.rosterMeta.aiGraderSkipped === true
        && skippedRoster.filter((p) => p.group === "actionable").length === 0);
  }
  const semis = ready.filter((r) => SECTORS[r.sym] === SECTORS[ready[0].sym]);
  if (semis.length > 3) ok("ai slots: the sector cap counts names ahead in the queue", prioritizeAiSlots(semis.map((r) => ({ r, side: "call" })), { rfr: 0.045 }).ready === 3);
  ok("gate trace: every open pick is traced as picked",
    healthyPicks.filter((p) => p.group === "actionable").every((p) => healthyPicks.rosterMeta.turnedAway.some((t) => t.sym === p.symbol && t.gate === "picked")));
  ok("gate trace: the raised bar traces as losing-streak-bar when it bites",
    losing.rosterMeta.edgeBarDemoted.every((s) => losing.rosterMeta.turnedAway.some((t) => t.sym === s && t.gate === "losing-streak-bar")));

  // Gate log: one row per day/name/side/rule; "picked" splits into opened vs book-full.
  const at = "2026-10-19T15:00:00.000Z";
  const ta = [
    { sym: "AAA", side: "call", total: 8, gate: "picked", spot: 100 },
    { sym: "BBB", side: "put", total: -8, gate: "picked", spot: 50 },
    { sym: "CCC", side: "call", total: 7, gate: "timing-checks", spot: 20 },
    { sym: "DDD", side: "call", total: 6, gate: "below-strong", spot: null },
  ];
  const log1 = appendGateLog([], ta, new Set(["AAA:call"]), at);
  ok("gate log: picked splits into opened / book-full and rows need a price",
    log1.length === 3 && log1.find((x) => x.sym === "AAA").gate === "opened" && log1.find((x) => x.sym === "BBB").gate === "book-full" && log1.every((x) => x.date === "2026-10-19"));
  ok("gate log: a second run the same day adds no duplicates", appendGateLog(log1, ta, new Set(["AAA:call"]), "2026-10-19T19:30:00.000Z").length === 3);
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 9, 19 + i)).toISOString().slice(0, 10));
  const bars = { t: days, c: days.map((_, i) => 100 + i) };
  const mvCall = gateRowMoves({ date: "2026-10-19", side: "call", spot: 100 }, bars);
  const mvPut = gateRowMoves({ date: "2026-10-19", side: "put", spot: 100 }, bars);
  ok("gate log: moves are measured N bars on, in the trade's direction",
    mvCall.d5 === 5 && mvCall.d10 === 10 && mvCall.d20 === 20 && mvPut.d5 === -5);
  const nextDay = appendGateLog(log1, ta, new Set(["AAA:call"]), "2026-10-20T15:00:00.000Z");
  const afterGap = appendGateLog(log1, ta, new Set(), new Date(Date.UTC(2026, 9, 19 + GATE_LOG_REPEAT_DAYS + 1, 15)).toISOString());
  ok("gate log: a name the same rule keeps blocking is not re-logged for a week",
    nextDay.length === 3 + 1 && nextDay.filter((x) => x.sym === "CCC").length === 1 && afterGap.filter((x) => x.sym === "CCC").length === 2);
  ok("gate log: a new opened trade is always logged", nextDay.filter((x) => x.gate === "opened").length === 2);
  ok("gate log: today's unfinished bar never counts",
    gateRowMoves({ date: "2026-10-19", side: "call", spot: 100 }, bars, days[5]).d5 === null
      && gateRowMoves({ date: "2026-10-19", side: "call", spot: 100 }, bars, days[6]).d5 === 5);
  ok("gate log: an open window stays null", gateRowMoves({ date: days[15], side: "call", spot: 115 }, bars).d20 === null);
  const fakeChains = { AAA: { priceSeries: { t: days, c: days.map((_, i) => 100 + i) } }, CCC: { priceSeries: { t: days, c: days.map(() => 20) } } };
  fakeChains.AAA.priceSeries.o = fakeChains.AAA.priceSeries.h = fakeChains.AAA.priceSeries.l = fakeChains.AAA.priceSeries.c;
  const later = new Date(Date.UTC(2026, 10, 18)).toISOString();
  const folded = foldGateLog(log1, {}, fakeChains, later);
  ok("gate log: matured rows fold into totals, unmatured rows stay",
    folded.totals.opened?.n === 1 && folded.totals.opened.d20.n === 1 && folded.log.some((x) => x.sym === "BBB") && !folded.log.some((x) => x.sym === "AAA"));
  const aged = foldGateLog(folded.log, folded.totals, fakeChains, new Date(Date.UTC(2026, 9, 19) + (GATE_LOG_KEEP_DAYS + 2) * dayMs).toISOString());
  ok("gate log: rows past the keep window fold even without a move", aged.log.length === 0 && aged.totals["book-full"]?.n === 1);
  const stats = computeGateStats(folded.log, fakeChains, folded.totals);
  const opened = stats.find((g) => g.gate === "opened");
  ok("gate stats: totals and pending rows combine per rule",
    opened && opened.d20.avgPct === 20 && opened.d20.rightPct === 100 && stats.some((g) => g.gate === "book-full" && g.n === 1));
}

// "Why no picks today" names the real stop when the AI review was skipped
// because no name could open (2026-11-07 QC: Nov 6 15:30 showed "No AI review
// slot" for names that were waiting on CPI).
{
  const { aiUngradedGate } = await import("./build.mjs");
  const { noPicksFactory } = await import("../lib/no-picks.mjs");
  const labels = noPicksFactory().GATE_LABEL;
  const r = { sym: "AXP", timing: { deferKind: "event", hardWait: "event" } };
  ok("ai gate: grader ran -> no AI review slot", aiUngradedGate(r, "call", false, null) === "no-ai-slot");
  ok("ai gate: grader skipped, macro wait -> event-wait", aiUngradedGate(r, "call", true, { "AXP:call": "timing" }) === "event-wait");
  ok("ai gate: grader skipped, earnings wait -> earnings-wait", aiUngradedGate({ sym: "X", timing: { deferKind: "earnings" } }, "put", true, { "X:put": "timing" }) === "earnings-wait");
  ok("ai gate: grader skipped, other check -> that check", aiUngradedGate({ sym: "X" }, "put", true, { "X:put": "option-economics" }) === "option-economics");
  ok("ai gate: grader skipped, unknown -> ai-skipped", aiUngradedGate({ sym: "X" }, "put", true, {}) === "ai-skipped");
  ok("ai gate: grader skipped, 7.5 under the raised bar -> losing-streak-bar", aiUngradedGate({ sym: "X", total: 7.5 }, "call", true, { "X:call": "below-bar" }) === "losing-streak-bar");
  ok("ai gate: grader skipped, 6.5 under the bar -> below-strong", aiUngradedGate({ sym: "X", total: -6.5 }, "put", true, { "X:put": "below-bar" }) === "below-strong");
  const { timingWaitGate } = await import("./build.mjs");
  ok("timing gate: plain wait -> timing-checks", timingWaitGate({ timing: { state: "wait" } }) === "timing-checks");
  ok("timing gate: macro defer -> event-wait", timingWaitGate(r) === "event-wait");
  ok("ai gate: every new gate has a label", ["event-wait", "earnings-wait", "ai-skipped"].every((g) => !!labels[g]));
}

// Market-side lanes (2026-11-20): bar 5 with the market, 8 against; the
// macro-conflict block only against the market; the grader runs on lane names.
{
  const { marketSideOfState, marketLaneFor, marketLaneBar, marketLaneCandidateBar, PICKS_MARKET_SIDE, PICKS_MARKET_SIDE_VERSION } = await import("./build.mjs");
  const { noPicksFactory } = await import("../lib/no-picks.mjs");
  const stock = { sym: "NVDA", data: {} };
  ok("market side: on by default with a version", PICKS_MARKET_SIDE === true && PICKS_MARKET_SIDE_VERSION === "2026-11-20-market-side");
  ok("market side: puts in risk-off and severe, calls in risk-on, none when neutral",
    marketSideOfState("severe-risk-off") === "put" && marketSideOfState("risk-off") === "put" && marketSideOfState("severe") === "put"
      && marketSideOfState("risk-on") === "call" && marketSideOfState("neutral") === null && marketSideOfState(null) === null);
  ok("market lane: with / against / none",
    marketLaneFor(stock, "put", "severe-risk-off") === "with" && marketLaneFor(stock, "call", "severe-risk-off") === "against"
      && marketLaneFor(stock, "call", "risk-on") === "with" && marketLaneFor(stock, "put", "neutral") === null
      && marketLaneFor(stock, "put", "severe-risk-off", false) === null);
  ok("market lane: gold, bond and volatility funds have no lane",
    marketLaneFor({ sym: "GLD", data: {} }, "put", "risk-off") === null && marketLaneFor({ sym: "TLT", data: {} }, "call", "risk-on") === null);
  ok("market lane bar: 5 with (even under a raised 8), 8 against, base otherwise",
    marketLaneBar("with", 7) === 5 && marketLaneBar("with", 8) === 5 && marketLaneBar("against", 7) === 8 && marketLaneBar("against", 9) === 9 && marketLaneBar(null, 7) === 7);
  ok("market lane candidate bar: lowers a raised trade bar only with the market",
    marketLaneCandidateBar("with", 6) === 5 && marketLaneCandidateBar("with", 4) === 4 && marketLaneCandidateBar("against", 6) === 6);
  const g = { pillarsAligned: 2, aiGraded: true, aiActive: true, entryConfirmed: true, strongBar: 7 };
  ok("classify: a 5 with the market and a moderate thesis opens",
    classifyPick(-5, "moderate", false, { ...g, marketLane: "with" }).group === "actionable"
      && classifyPick(-5, "moderate", false, g).group === "watch");
  ok("classify: the lane opens under a raised losing-streak bar",
    classifyPick(-5.5, "strong", false, { ...g, strongBar: 8, marketLane: "with" }).group === "actionable");
  ok("classify: lane names still need a thesis, confluence, the AI grade and a buy-now entry",
    classifyPick(-6, "weak", false, { ...g, marketLane: "with" }).group === "watch"
      && classifyPick(-6, "strong", false, { ...g, pillarsAligned: 1, marketLane: "with" }).demotion === "confluence"
      && classifyPick(-6, "strong", false, { ...g, aiGraded: false, marketLane: "with" }).demotion === "ai-ungraded"
      && classifyPick(-6, "strong", false, { ...g, entryConfirmed: false, marketLane: "with" }).demotion === "entry-wait"
      && classifyPick(-4.9, "strong", false, { ...g, marketLane: "with" }).group === "watch");
  ok("classify: against the market a 7.5 waits (market-against), an 8 opens",
    classifyPick(7.5, "strong", false, { ...g, marketLane: "against" }).demotion === "market-against"
      && classifyPick(8, "strong", false, { ...g, marketLane: "against" }).group === "actionable");
  {
    // End to end: the same 5.5 call opens in a risk-on tape and waits in a
    // neutral one; in severe risk-off a call needs 8 (market-against).
    const { universe } = globalThis.__laneProbe;
    const pre = (st) => {
      const sc = scoreAllTickers(universe, [], null, null, { macroRegime: { state: st } }, null, {});
      return { ...sc, scored: sc.scored.map((r) => r.sym === "NVDA" ? { ...r, total: 5.5, preRegimeTotal: 5.5 } : r.sym === "AMD" ? { ...r, total: 7.5, preRegimeTotal: 7.5 } : r) };
    };
    const run = (st) => buildTopPicks(universe, [], null, null, { macroRegime: { state: st } }, null, 0.045, { preScored: pre(st) });
    const on = run("risk-on"), flat = run("neutral");
    const pick = (rows, sym) => rows.find((p) => p.symbol === sym && p.side === "call");
    ok("lanes e2e: a 5.5 call opens with a risk-on market and is stamped",
      pick(on, "NVDA")?.group === "actionable" && pick(on, "NVDA")?.marketLane === "with" && pick(on, "NVDA")?.actionableBar === 5
        && on.rosterMeta.marketSide?.side === "call" && on.rosterMeta.marketLaneOpened.some((x) => x.sym === "NVDA"));
    ok("lanes e2e: the same 5.5 call waits in a neutral market (bar 7, no lane)",
      pick(flat, "NVDA")?.group !== "actionable" && pick(flat, "NVDA")?.marketLane === undefined && flat.rosterMeta.marketSide === null
        && flat.rosterMeta.turnedAway.some((t) => t.sym === "NVDA" && t.gate === "below-strong"));
  }
  const fights = { sym: "NVDA", data: {}, macroFit: { points: 0.8 } };
  ok("macro-conflict: blocks a put against the market or with no market side, not with it",
    structuralVeto(fights, "put", "severe-risk-off") === null
      && structuralVeto(fights, "put", "risk-on") === "macro-conflict"
      && structuralVeto(fights, "put", "neutral") === "macro-conflict"
      && structuralVeto(fights, "put") === "macro-conflict");
  ok("gate labels: market-against has a label and a next step",
    !!noPicksFactory().GATE_LABEL["market-against"] && !!noPicksFactory().GATE_NEXT["market-against"]);
  {
    // The research copy (sharedResearch) keeps the earlier rules: with
    // marketLanes false it reads no lane, and its grader still skips a run
    // where nothing can open, so it never pays for a second round of grades.
    const { laneStateOf } = await import("./build.mjs");
    const bd = { macroRegime: { state: "severe-risk-off" } };
    ok("lanes research copy: laneStateOf drops the lane only when asked",
      laneStateOf(bd, {}) === "severe-risk-off" && laneStateOf(bd, { marketLanes: false }) === null && laneStateOf(null, {}) === null);
    const { universe } = globalThis.__laneProbe;
    const pre = scoreAllTickers(universe, [], null, null, { macroRegime: { state: "risk-on" } }, null, {});
    const pre55 = { ...pre, scored: pre.scored.map((r) => r.sym === "NVDA" ? { ...r, total: 5.5, preRegimeTotal: 5.5 } : r) };
    const research = buildTopPicks(universe, [], null, null, { macroRegime: { state: "risk-on" } }, null, 0.045, { preScored: pre55, marketLanes: false });
    const rp = research.find((p) => p.symbol === "NVDA" && p.side === "call");
    ok("lanes research copy: the 5.5 call keeps the old bar (no lane, no stamp)",
      rp?.group !== "actionable" && rp?.marketLane === undefined && research.rosterMeta.marketSide === null);
    const savedKey = process.env.GEMINI_API_KEY, savedAi = process.env.AI_THESIS;
    const waitPuts = [0, 1, 2].map((i) => ({ sym: "WAITP" + i, total: -(9 + i), side: "put", drivers: [], timing: { state: "wait", hardWait: "event" }, data: { spot: 100, fundamentals: {} } }));
    // A fake key: a research pass that tried to grade would reach the network.
    process.env.GEMINI_API_KEY = "smoke-test-key"; delete process.env.AI_THESIS;
    const rs = await generateAiTheses({ scored: waitPuts, regimeBand: "neutral" }, bd, { marketLanes: false }, {});
    process.env.AI_THESIS = "0";
    const live = await generateAiTheses({ scored: waitPuts, regimeBand: "neutral" }, bd, {}, {});
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
    if (savedAi === undefined) delete process.env.AI_THESIS; else process.env.AI_THESIS = savedAi;
    ok("lanes research copy: its grader skips when nothing can open, no grades written",
      rs.skipped?.reason === "none-ready" && Object.keys(rs.map).length === 0);
    ok("lanes decision pass: a market-side name still forces the grader",
      live.skipped === null);
  }
}

console.log(`\n${pass}/${pass + fail} checks passed.`);
process.exit(fail ? 1 : 0);
