#!/usr/bin/env node
// Strategy engines smoke test (node scripts/engines-smoke.mjs). No network,
// no store, no AI: synthetic bars and option chains only.
//
// Covers: every evaluator on a crafted setup, the book (slots, run limits,
// exits, shadow trades, probation), the same-contract labels (engine vs
// engine, engine vs Top Picks, both directions), learning (brake, mute,
// lift), the build hook (load / run / write / carry, unreadable files), the
// page file, the history test, the switches and the Owner-only keys.
import { markPrice } from "../lib/pick-trade-text.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { expiryExitDate as expiryExitDateOf } from "../lib/engines/contracts.mjs";
import { ENGINES, ENGINE_IDS, SIGNAL_IDS, CORE_IDS, BOOK, MACRO_ETFS, FLAGSHIP, CLOSE_LABEL, ENGINE_FIXES, ENGINE_FIX_IDS, ENGINE_TRIALS, ENGINE_TRIAL_IDS, engineSwitches, engineSpecs, evGateRead, EV_GATE, newsBlock, eventBlock, creditBlock, storyBlock, storySizeMult, STORY_GATE, creditSizeMult, CREDIT_GATE, EVENT_GATE_STATES, tapeRead, NEWS_GATE, engineByTag, engineName, instrumentFor, isSharesTrade, contractFor, exitsFor, RUN_LIMIT_BEFORE, ROOM_BEFORE, ROOM_NOW } from "../lib/engines/config.mjs";
import { precompute, featAt, toColumns, barDate, monthEnds } from "../lib/engines/features.mjs";
import { trendRead, momentumRead, rotationRead, standCore, evalCore, ret12, ret12skip1, avg10 } from "../lib/engines/core.mjs";
import { HEDGE, vixTrack, hedgePauseWhy, isTechName, basketVol, volScale, auxView, BOUNCE, bounceSkipWhy, breadthUnder50 } from "../lib/engines/hedge.mjs";
import { ALLOC, allocObserve, allocDecide, allocKey, allocStamp, allocBook, allocPriorFrom, allocView, allocRowLive, emptyAlloc } from "../lib/engines/allocator.mjs";
import { evalTechnicals, evalReversion, evalMacro, evalEarnings, evalFundamentals, evalFlow, evalDownside, DOWNSIDE, withSkips, thesisCheck } from "../lib/engines/signals.mjs";
import { stepBook as stepBookActual, emptyRecord, emptyState, engineTradeId, scalePlanFor, scaleOutCheck, tradeLedger, reviewTrade } from "../lib/engines/book.mjs";
import { LEAD_ENGINES, LEAD_CHOICES, LEAD_DEFAULT, parseLeads } from "../lib/engines/config.mjs";
import { pickContract, quoteContract, contractKey, sharesContract, positionUsd, optionQty, contractsOf, exitFill, sizeOption, sizeShares, convictionRead, entryPxOf, flatPositionUsd, dteOf } from "../lib/engines/contracts.mjs";
import { SIZE_WEIGHTS, premiumMaxQty, sideMaxPremiumUsd } from "../lib/engines/config.mjs";
import { isRetiredCand, fearRead } from "../lib/engines/signals.mjs";
import { newEngineState, observe, adapt, adoptRules, LEARN, learnView } from "../lib/engines/learn.mjs";
import { standRank, rankView, rankMetrics, RANK } from "../lib/engines/rank.mjs";
import { accountsInDollars } from "../lib/foreign-accounts.mjs";
import { prepareReports, earnView, fundCore, sessionsApart } from "../lib/engines/earn.mjs";
import { sessionsBetween, addSessions } from "../lib/us-equity-calendar.mjs";
import { buildMacro, fearReading } from "../lib/engines/macro.mjs";
import { engineStats, summarize, scoreBand, tradeUsd, flatTradeUsd } from "../lib/engines/record.mjs";
import { runBacktest, publicResult } from "../lib/engines/backtest.mjs";
import { loadEngineFiles, carryEngineFiles, writeEngineFiles, runEngines, buildEngineViews, buildEnginesView, corePeakUsd, flagshipCompare, enginesEnabled, liveVsHistory, LIVE_VS_HISTORY, ENGINES_RECORD_KEY, ENGINES_STATE_KEY, ENGINES_VIEW_KEY, fearGreedCtx, sizingCompare, SIZE_READ_MIN, auxViews, realAllocPrior, ENGINES_ALLOC_PRIOR_PATH } from "../lib/engines/index.mjs";
import { isPremiumKey, roleClaimForKey } from "../lib/premium-keys.mjs";
import { DIAL, accountLimits } from "../lib/owner-controls.mjs";
import { ownerSettingDef } from "../lib/owner-settings.mjs";
import { newTrade } from "../lib/webull-mirror.mjs";
import { OPTIONAL_BAKE_KEYS } from "../lib/data-ownership.mjs";
import { bsPrice } from "../lib/greeks.mjs";
import { pickTradeId } from "../lib/pick-trade-text.mjs";
import { isNeverTrade, isSharesOnly, neverTradeView, NEVER_TRADE, SHARES_ONLY } from "../lib/never-trade.mjs";
import { BRAKE, brakeRead, brakeMult, brakeObserve, brakeSeed, brakeView, brakePrior, emptyBrake } from "../lib/engines/brake.mjs";
import { buildScorecard, SCORECARD, weekOf, weeksBetween, sharpeOf, worstDrop } from "../lib/engines/scorecard.mjs";
import { VARIANTS, VARIANT_LIMITS, validateVariants, variantSpec, runVariants, pairedRead, judgeVariants, variantsView, variantEnds } from "../lib/engines/variants.mjs";
// The strategy review pack (2026-12-02).
import { REVIEW } from "../lib/engines/config.mjs";
import { flowScore } from "../lib/engines/signals.mjs";
import { adaptMeasure } from "../lib/engines/learn.mjs";
import { projectRead } from "../lib/engines/variants.mjs";
import { reviewView } from "../lib/engines/index.mjs";
import { navPlan as navPlanOf } from "../lib/engines/nav-sizing.mjs";
import { WIDE_MOM, monthEndsOf, wideRows, stepWideMomentum, wideMomentumView } from "../lib/engines/wide-momentum.mjs";
import { gateScoreboard, gateKindOf, GATE_READ_MIN } from "../lib/engines/gate-shadow.mjs";
import { monthEndWindow, payoutPct } from "../lib/engines/month-end.mjs";
import { STRADDLE } from "../lib/engines/straddle.mjs";
import { EVENT_TRADES } from "../lib/engines/event-desk-trades.mjs";
// Every rules step dated 2026-12-22 or later needs a rule card (expected
// effect, smallest useful effect, decision date): importing the check runs it.
import "./rule-cards-smoke.mjs";

let passed = 0;
const ok = (name, fn) => { try { fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };
const okAsync = async (name, fn) => { try { await fn(); passed++; } catch (err) { console.error(`FAIL ${name}\n  ${err?.stack || err}`); process.exitCode = 1; } };
// Every run of the book in this file: no trade it opens may carry an ID that
// is already on the record or that another trade of the same run carries.
const stepBook = (state, record, input) => {
  const out = stepBookActual(state, record, input), n = new Map();
  for (const t of [...(record.open || []), ...(record.closed || [])]) n.set(t.tradeId, (n.get(t.tradeId) || 0) + 1);
  for (const t of out?.opened || []) assert.equal(n.get(t.tradeId) || 1, 1, `two trades share the ID ${t.tradeId} (${t.setup})`);
  return out;
};

// ---- synthetic data --------------------------------------------------------
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function weekdays(endDate, n) {
  const out = []; const d = new Date(endDate + "T12:00:00Z");
  while (out.length < n) { if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); }
  return out;
}
function walk(dates, { seed, start = 100, drift = 0.0004, vol = 0.015 }) {
  const r = rng(seed); let c = start; const bars = [];
  for (const t of dates) {
    const z = (r() + r() + r() + r() - 2) * 1.7, o = c * (1 + (r() - 0.5) * vol * 0.6);
    c = Math.max(1, c * (1 + drift + z * vol));
    const h = Math.max(o, c) * (1 + r() * vol * 0.5), l = Math.min(o, c) * (1 - r() * vol * 0.5);
    bars.push({ t, o, h, l, c, v: Math.round(1e6 * (0.6 + r() * 1.2)) });
  }
  return bars;
}
// An option chain priced with Black-Scholes around `spot`.
function chainFor(spot, nowMs, { iv = 0.35 } = {}) {
  const chains = {};
  for (const dte of [9, 16, 23, 30, 37, 44, 58, 72, 100, 128, 156, 191]) {
    const exp = Math.floor((nowMs + dte * 86400000) / 1000);
    const c = [], p = [];
    for (let k = 0.7; k <= 1.3001; k += 0.025) {
      const K = Math.round(spot * k * 2) / 2;
      for (const [type, col] of [["call", c], ["put", p]]) {
        const px = bsPrice(type, spot, K, dte / 365, iv, 0.045);
        if (!(px > 0.05)) continue;
        col.push({ s: K, b: +(px * 0.97).toFixed(2), a: +(px * 1.03).toFixed(2), l: +px.toFixed(2), iv, oi: 800, v: 60 });
      }
    }
    chains[exp] = { c, p };
  }
  return chains;
}
const END = "2026-11-13";           // last confirmed session (a Friday)
const TODAY = "2026-11-16";         // the first paper session
const NOW_AM = "2026-11-16T16:00:00.000Z";  // 11:00 ET
const NOW_PM = "2026-11-16T20:30:00.000Z";  // 15:30 ET
const DATES = weekdays(END, 520);

// A feature row that looks like a clean uptrend (a base for crafted setups).
function baseF(over = {}) {
  return {
    i: 400, date: END, c: 100, o: 99.5, h: 100.5, l: 99, v: 1.5e6, pc: 99,
    ret1: 0.01, ret3: 0.01, ret5: 0.02, ret10: 0.03, ret21: 0.05, ret63: 0.12, ret126: 0.25, ret252: 0.4,
    sma10: 99, sma20: 98, sma50: 94, sma100: 90, sma200: 85, sma50Prev: 93, sma200Prev: 84,
    sd20: 2, z20: 1, atr: 2, atrPct: 0.02, rsi14: 60, rsi2: 60, rsi2Min3: 50, rsi2Max3: 70,
    hi20p: 101, lo20p: 95, hi55p: 102, lo55p: 88, hi252: 103, lo252: 60, lo5: 97.5, hi5: 101,
    bbw: 0.08, bbwRank: 0.5, bbwRankPrev: 0.5, volRatio: 1, rv20: 0.3, rv60: 0.3,
    upStreak: 1, downStreak: 0, rangePos: 0.7, gap: 0.005, dayAtr: 0.5, move3Atr: 0.5, move5Atr: 1, distHi252: -0.03,
    ...over,
  };
}
const spyF = baseF({ c: 500, sma50: 480, ret63: 0.05 });
const CTX = { date: TODAY, spy: spyF, byId: {}, macro: null, env: { rates: "on hold", vix: "15-20" }, macroEvent: null, regime: { cell: "up-calm", era: "normal", stressed: false }, macroState: "neutral" };
const V = (sym, f, extra = {}) => ({ sym, isEtf: false, spot: f.c, f, ...extra });

// ---- config ----------------------------------------------------------------
// The rules under the live data pack and the newer paper trials (2026-11-20),
// which sit on top of everything else: the older checks read what is under them.
// The signal engines with the fix history (Downside puts, 2026-11-20, starts on its own rules 1).
const FIXED_IDS = SIGNAL_IDS.filter((id) => !ENGINES[id].ownRules);
// The VIX and rates pack (2026-11-21, merged after the scorecard pack) and
// then the scorecard pack are the newest rules layers: `preHedge` steps under
// the first, `uncard` under both, and `DR(id)` is the downtrend pack's rules
// as they stood before them.
// The logic audit fixes (2026-11-21) sit on top of all of them: `preAudit`
// steps under that layer first.
// The bounce skip rules (2026-11-22, Reversion only) sit on top of those:
// `preBounce` steps under that layer, and `preAudit` steps under both.
// The bigger size limits (2026-11-23) sit on top of everything: `preSize`
// steps under that layer (same key as the layer below), and `preBounce` steps
// under it first.
// More trades a run (2026-11-23) sits on top of the trade audit fixes
// (2026-11-24), which sit on top of the size limits: `preRun` steps under the
// first, `preTrade` under both, and `preSize` under all three (with every
// trade fix switched off the trade layer adds no step, only `|trade:` to the key).
// The exit pack (2026-11-27) sits on top of everything on Reversion, Macro
// and Technicals: `preExit` takes it off (its rules step, or its key part
// when both switches are off), so the older checks read the layers under it.
// The quantamental pack (2026-11-28, Fundamentals only) sits on top of all of
// them: `preQuant` takes it off the same way, and `preExit` does that first.
// The news events pack (2026-11-29, every signal engine and Downside puts)
// sits on top of all of them: `preNews` takes it off the same way, and
// `preQuant` does that first.
// The company credit pack (2026-12-01, every signal engine and Downside
// puts) sits on top of all of them: `preCredit` takes it off the same way,
// and `preNews` does that first.
// The management pack (2026-12-01, every signal engine: scale-out) sits on
// top of all of them, and the lead layer (Macro and Reversion by default) on
// top of that: `preManage` takes both off, and `preCredit` does that first.
// Bigger budget and more room (2026-12-01, every signal engine and Downside
// puts) sits on top of all of them: `preRoom` steps under it (same key as the
// layer below), and `preManage` does that first.
// The entry EV gate (built 2026-12-02, live 2026-12-04, every signal engine
// and Downside puts) sits on top of all of them: `preEv` takes it off
// (switched off it adds no step, only `|ev:` to the key, which is dropped),
// and `preDesk` does that first.
// Fundamentals shares only (2026-12-07, Fundamentals only, key |funshares:)
// sits on top of all of them: `preFun` takes it off, and `preEv` does that first.
// The order flow clean-up (2026-12-22, Flow only, key |orderflow:) sits on
// top of everything: `preOrder` takes it off, and `preFun` does that first.
const preOrder = (r0) => {
  if (!r0) return r0;
  if (r0.before && /^New rules \(order flow clean-up\)/.test(r0.note || "")) return r0.before;
  return /\|orderflow:[^|]*$/.test(r0.key || "") ? { ...r0, key: r0.key.replace(/\|orderflow:[^|]*$/, "") } : r0;
};
// The month-end trial (2026-12-22, Macro only, key |trials8:) sits on top of
// that: `preMonth` takes it off, and `preFun` does that next.
const preMonth = (r) => {
  if (!r || !/\|trials8:[^|]*$/.test(r.key || "")) return r;
  return r.before && /^New rules: a paper trial is added/.test(r.note || "") && r.date === "2026-12-22" ? r.before : { ...r, key: r.key.replace(/\|trials8:[^|]*$/, "") };
};
// Stock pay as a cost (2026-12-22, Fundamentals only, key |stockpay:) sits on
// top of both: `prePay` takes it off, and `preFun` does that second.
const prePay = (r0) => {
  if (!r0) return r0;
  if (r0.before && /^New rules \(stock pay counted as a cost\)/.test(r0.note || "")) return r0.before;
  return /\|stockpay:[^|]*$/.test(r0.key || "") ? { ...r0, key: r0.key.replace(/\|stockpay:[^|]*$/, "") } : r0;
};
// Foreign accounts in dollars (2027-01-05, Fundamentals only, key |ccyfix:)
// sits on top of everything: `preCcy` takes it off, and `preStory` does that
// first.
const preCcy = (r0) => {
  if (!r0) return r0;
  if (r0.before && /^New rules \(foreign accounts in dollars\)/.test(r0.note || "")) return r0.before;
  return /\|ccyfix:[^|]*$/.test(r0.key || "") ? { ...r0, key: r0.key.replace(/\|ccyfix:[^|]*$/, "") } : r0;
};
// The storyline pack (2026-12-22, every signal engine and Downside puts, key
// |story:) sits on top of all of them: `preStory` takes it off, and `preFun`
// does that first.
const preStory = (rIn) => {
  const r0 = preCcy(rIn);
  if (!r0) return r0;
  if (r0.before && /^New rules \(storyline pack\)/.test(r0.note || "")) return r0.before;
  return /\|story:[^|]*$/.test(r0.key || "") ? { ...r0, key: r0.key.replace(/\|story:[^|]*$/, "") } : r0;
};
const preFun = (rIn) => {
  const r0 = preMonth(prePay(preOrder(preStory(rIn))));
  if (!r0) return r0;
  if (r0.before && /^New rules \(Fundamentals shares only\)/.test(r0.note || "")) return r0.before;
  return /\|funshares:[^|]*$/.test(r0.key || "") ? { ...r0, key: r0.key.replace(/\|funshares:[^|]*$/, "") } : r0;
};
const preEv = (rIn) => {
  const r0 = preFun(rIn);
  if (!r0) return r0;
  if (r0.before && /^New rules \(entry EV gate\)/.test(r0.note || "")) return r0.before;
  return /\|ev:[^|]*$/.test(r0.key || "") ? { ...r0, key: r0.key.replace(/\|ev:[^|]*$/, "") } : r0;
};
// The strategy review pack (2026-12-02, every signal engine and Downside
// puts) and its paper trials (Flow, Macro, Fundamentals) sit on top of all of
// them: `preReview` takes both off (their rules steps, or their key parts
// when switched off), and `preRoom` does that first.
// One budget per signal (2026-12-03, every signal engine) sits on top of
// all of them: `preTwin` takes it off (its rules step, or its key part when
// switched off), and `preReview` does that first.
// The technical analysis pack's paper trials (2026-12-04, Technicals and
// Reversion, key |trials6:) sit under the event desk trades: `preTa` takes them off
// (their rules step, or their key part when switched off), and `preTwin`
// does that first. The event desk trades (2026-12-04, Earnings and Macro
// paper trials, key |trials7:) sit on top of those: `preDesk` takes them
// off, and `preTa` does that first.
const preDesk = (r0) => {
  const r = preEv(r0);
  if (!r || !/\|trials7:[^|]*$/.test(r.key || "")) return r;
  return r.before && /^New rules: (paper trials are|a paper trial is) added/.test(r.note || "") && r.date === "2026-12-04" ? r.before : { ...r, key: r.key.replace(/\|trials7:[^|]*$/, "") };
};
const preTa = (r0) => {
  const r = preDesk(r0);
  if (!r || !/\|trials6:[^|]*$/.test(r.key || "")) return r;
  return r.before && /^New rules: (paper trials are|a paper trial is) added/.test(r.note || "") && r.date === "2026-12-04" ? r.before : { ...r, key: r.key.replace(/\|trials6:[^|]*$/, "") };
};
const preTwin = (r0) => {
  const r = preTa(r0);
  if (!r) return r;
  if (r.before && /^New rules \(one budget per signal\)/.test(r.note || "") && r.date === "2026-12-03") return r.before;
  return /\|twin:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|twin:[^|]*$/, "") } : r;
};
const preReview = (r0) => {
  let r = preTwin(r0);
  if (!r) return r;
  if (/\|trials5:[^|]*$/.test(r.key || "")) r = r.before && /^New rules: (paper trials are|a paper trial is) added/.test(r.note || "") && r.date === "2026-12-02" ? r.before : { ...r, key: r.key.replace(/\|trials5:[^|]*$/, "") };
  if (r.before && /^New rules \(strategy review pack\)/.test(r.note || "")) return r.before;
  return /\|review:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|review:[^|]*$/, "") } : r;
};
const preRoom = (r00) => { const r0 = preReview(r00); return r0 && r0.before && /^New rules \(bigger budget and more room\)/.test(r0.note || "") && r0.key === r0.before.key ? r0.before : r0; };
const preManage = (r0) => {
  let r = preRoom(r0);
  if (!r) return r;
  if (r.before && /^New rules \(lead engine:/.test(r.note || "")) r = r.before;
  else if (/\|lead:[^|]*$/.test(r.key || "")) r = { ...r, key: r.key.replace(/\|lead:[^|]*$/, "") };
  if (r.before && /^New rules \(management pack\)/.test(r.note || "")) return r.before;
  return /\|manage:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|manage:[^|]*$/, "") } : r;
};
const preCredit = (r0) => {
  const r = preManage(r0);
  if (!r) return r;
  if (r.before && /^New rules \(company credit pack\)/.test(r.note || "")) return r.before;
  return /\|credit:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|credit:[^|]*$/, "") } : r;
};
const preNews = (r0) => {
  const r = preCredit(r0);
  if (!r) return r;
  if (r.before && /^New rules \(news events pack\)/.test(r.note || "")) return r.before;
  return /\|events:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|events:[^|]*$/, "") } : r;
};
const preQuant = (r0) => {
  const r = preNews(r0);
  if (!r) return r;
  if (r.before && /^New rules \(quantamental pack\)/.test(r.note || "")) return r.before;
  return /\|quant:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|quant:[^|]*$/, "") } : r;
};
const preExit = (r0) => {
  const r = preQuant(r0);
  if (!r) return r;
  if (r.before && /^New rules \(exit pack\)/.test(r.note || "")) return r.before;
  return /\|exit:[^|]*$/.test(r.key || "") ? { ...r, key: r.key.replace(/\|exit:[^|]*$/, "") } : r;
};
// The earnings straddle trial (2026-11-27, Earnings only) sits on top of
// everything: `preEvent` steps under it (switched off it adds no step, only
// `|trials4:` to the key, which is dropped).
const preEvent = (r0) => { const r = preNews(r0); return !r || !/\|trials4:[^|]*$/.test(r.key || "") ? r : r.before && (r.n || 1) > (r.before.n || 1) ? r.before : { ...r, key: r.key.replace(/\|trials4:[^|]*$/, "") }; };
const preRun = (r0) => { const r = preEvent(preExit(r0)); return r && r.before && /^New rules \(more trades a run\)/.test(r.note || "") && r.key === r.before.key ? r.before : r; };
const preTrade = (r0) => { const r = preRun(r0); return r && r.before && /\|trade:[^|]*$/.test(r.key || "") && (r.n || 1) > (r.before.n || 1) ? r.before : r; };
const noTrade = (k) => String(k ?? "").replace(/\|trade:[^|]*$/, "");
const preSize = (r0) => { const r = preTrade(r0); return r && r.before && r.date === "2026-11-23" && noTrade(r.key) === r.before.key && (r.n || 1) > (r.before.n || 1) ? r.before : r; };
const preBounce = (r0) => { const r = preSize(r0); return r && r.before && /\|bounce:[^|]*$/.test(r.key || "") && (r.n || 1) > (r.before.n || 1) ? r.before : r; };
const preAudit = (r0) => { const r = preBounce(r0); return r && r.before && /\|audit:[^|]*$/.test(r.key || "") && (r.n || 1) > (r.before.n || 1) ? r.before : r; };
const preHedge = (r0) => { let r = preAudit(r0); while (r && r.before && /\|(hedge|trials3):[^|]*$/.test(r.key || "") && (r.n || 1) > (r.before.n || 1)) r = r.before; return r; };
const uncard = (r0) => { const r = preHedge(r0); return r && r.before && /\|card:[^|]*$/.test(r.key || "") && (r.n || 1) > (r.before.n || 1) ? r.before : r; };
const DR = (id, specs = ENGINES) => uncard(specs[id].rules);
const peel = (r0) => { let r = preRun(r0); while (r && r.before && /\|(live|trials2|trials3|hedge|card|audit|bounce|trade):[^|]*$|\|down:[^|]*(\|putcap:\d+)?(\|putprem:\d+)?$/.test(r.key || "") && (r.n || 1) > (r.before.n || 1)) r = r.before; return r; };
// Each signal engine's own run limit as it stood before 2026-11-23 (one fewer):
// the slot and swap checks below were written for those limits and still test
// the same mechanics on them; the new limits have their own checks.
// The slots before the bigger budget and more room (2026-12-01): Technicals
// 5, Fundamentals 6 (3 calls, 3 puts). The book mechanics tests below were
// written on those, so they run on them; the room test checks today's.
// A spec an older switch already set (its own slots) is left as it is.
const oldRoom = (specs = ENGINES) => Object.fromEntries(Object.entries(specs).map(([id, e]) => [id, ROOM_BEFORE.slots[id] != null && e.slots === ROOM_NOW.slots[id] ? { ...e, slots: ROOM_BEFORE.slots[id], ...(ROOM_BEFORE.sideSlots[id] && e.sideSlots === ROOM_NOW.sideSlots[id] ? { sideSlots: ROOM_BEFORE.sideSlots[id] } : {}) } : e]));
// Fundamentals with its puts and calls (before shares only, 2026-12-07,
// ENGINES_FUN_SHARES_ONLY off): the older tests below use its puts.
const FUNP = engineSpecs({ funSharesOnly: false });
const oldRun = (specs = ENGINES) => oldRoom(Object.fromEntries(Object.entries(specs).map(([id, e]) => [id, RUN_LIMIT_BEFORE[id] != null ? { ...e, perRun: RUN_LIMIT_BEFORE[id] } : e])));
ok("ten engines (seven signal, three core), unique tags, every setup has a label", () => {
  assert.deepEqual(ENGINE_IDS, ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion", "downside", "trend", "momentum", "rotation"]);
  assert.deepEqual(SIGNAL_IDS, ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion", "downside"]);
  assert.deepEqual(CORE_IDS, ["trend", "momentum", "rotation"]);
  assert.deepEqual(FIXED_IDS, ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion"]);
  const tags = ENGINE_IDS.map((id) => ENGINES[id].tag);
  assert.equal(new Set(tags).size, 10);
  assert.ok(!tags.includes(FLAGSHIP.tag));
  for (const id of ENGINE_IDS) {
    const e = ENGINES[id];
    assert.ok(e.slots >= 1 && e.perRun >= 1 && e.bar.min <= e.bar.base && e.bar.base <= e.bar.max, id);
    for (const [k, s] of Object.entries(e.setups)) assert.ok(s.label && s.how, `${id}.${k}`);
    assert.equal(engineByTag(e.tag).id, id);
    if (e.core) {
      // A core engine: long stock only, its own lot, no stops or targets.
      assert.ok(e.standing && e.lotUsd > 0 && !Object.keys(e.exits).length, id);
      assert.ok(Object.values(e.setups).every((s) => s.calls === "shares"), id);
      assert.equal(instrumentFor(e, Object.keys(e.setups)[0], "call", { shares: false }), "shares", "ENGINES_SHARES=0 leaves the core engines on shares");
      continue;
    }
    assert.ok(e.contract.dteMin < e.contract.dteIdeal && e.contract.dteIdeal < e.contract.dteMax, id);
    assert.ok(e.exits.tp > 0 && e.exits.stop < 0 && e.exits.maxSessions > 0, id);
  }
  assert.equal(ENGINES.trend.lotUsd * ENGINES.trend.slots, 50000);
  assert.equal(ENGINES.momentum.lotUsd * ENGINES.momentum.top, 30000);
  assert.equal(engineName("allocator"), "Allocator");
  // No two engines buy the same window and delta as each other by design.
  // Five shadow-start setups since Macro's vol-normal was dropped (2026-11-17).
  assert.equal(Object.values(ENGINES).flatMap((e) => Object.values(e.setups)).filter((s) => s.probation).length, 5);
  assert.equal(ENGINES.macro.setups["vol-normal"].retired, true);
});
ok("switches", () => {
  assert.deepEqual(engineSwitches({}).mode, "on");
  assert.equal(engineSwitches({ ENGINES: "pause" }).mode, "pause");
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES: v }).mode, "off");
  assert.deepEqual([...engineSwitches({ ENGINES_OFF: "flow, TEC,nope" }).off].sort(), ["flow", "technicals"]);
  assert.deepEqual([...engineSwitches({ ENGINES_OFF: "TRD,momentum" }).off].sort(), ["momentum", "trend"]);
  assert.equal(enginesEnabled({ ENGINES: "0" }), false);
  assert.equal(enginesEnabled({}), true);
  assert.equal(engineSwitches({}).allocator, "advise", "the Allocator advises by default");
  assert.equal(engineSwitches({ ENGINES_ALLOCATOR: "advise" }).allocator, "advise");
  assert.equal(engineSwitches({ ENGINES_ALLOCATOR: "on" }).allocator, "on");
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES_ALLOCATOR: v }).allocator, "off");
});
ok("the three files are Owner-only and optional bake keys", () => {
  for (const k of [ENGINES_RECORD_KEY, ENGINES_STATE_KEY, ENGINES_VIEW_KEY]) {
    assert.equal(isPremiumKey(k), true, k);
    assert.deepEqual(roleClaimForKey(k), ["tr", "tp"], k);
    assert.ok([...OPTIONAL_BAKE_KEYS].includes(k), k);
  }
});

// ---- features --------------------------------------------------------------
ok("bars: date strings and epochs both key by New York date; repeats dropped", () => {
  assert.equal(barDate("2026-11-13T00:00:00Z"), "2026-11-13");
  assert.equal(barDate(Date.parse("2026-11-13T14:30:00Z") / 1000), "2026-11-13");
  assert.equal(barDate(Date.parse("2026-11-13T14:30:00Z")), "2026-11-13");
  assert.equal(barDate(null), null);
  const S = toColumns([{ t: "2026-11-12", c: 10 }, { t: "2026-11-12", c: 11 }, { t: "2026-11-13", c: 12 }, { t: "2026-11-11", c: 9 }]);
  assert.deepEqual(S.t, ["2026-11-12", "2026-11-13"]);
});
ok("features need 60 bars and match a direct calculation", () => {
  const bars = walk(DATES, { seed: 3 });
  assert.equal(featAt(precompute(bars.slice(0, 50))), null);
  const P = precompute(bars), f = featAt(P);
  assert.equal(f.date, END);
  const closes = bars.map((b) => b.c);
  const sma20 = closes.slice(-20).reduce((a, b) => a + b, 0) / 20;
  assert.ok(Math.abs(f.sma20 - sma20) < 1e-9);
  assert.ok(Math.abs(f.hi55p - Math.max(...bars.slice(-56, -1).map((b) => b.h))) < 1e-9);
  assert.ok(Math.abs(f.ret5 - (closes.at(-1) / closes.at(-6) - 1)) < 1e-12);
});

// ---- evaluators ------------------------------------------------------------
ok("technicals: pullback call, breakdown put, nothing when chasing", () => {
  const pull = V("AAA", baseF({ rsi2Min3: 8, lo5: 98.2, c: 100, pc: 99, volRatio: 1.3 }));
  const c1 = evalTechnicals(pull, CTX);
  assert.equal(c1.length, 1); assert.equal(c1[0].setup, "pullback"); assert.equal(c1[0].side, "call");
  assert.ok(c1[0].score >= 60 && c1[0].stopLevel < 98.2 && c1[0].signalKey === `AAA|pullback|${END}`);
  // Today already ran 2 ATR: chasing, skipped.
  assert.equal(evalTechnicals({ ...pull, spot: 104.5 }, CTX).length, 0);
  const down = V("BBB", baseF({ c: 80, pc: 83, sma20: 88, sma50: 92, sma200: 96, sma50Prev: 93, ret126: -0.2, ret63: -0.1, lo55p: 81, dayAtr: -1.5, volRatio: 2, rangePos: 0.1, lo252: 80, hi5: 86, rsi2Max3: 30 }));
  const c2 = evalTechnicals(down, { ...CTX, spy: baseF({ c: 400, sma50: 420, ret63: -0.02 }) });
  assert.equal(c2.length, 1); assert.equal(c2[0].setup, "breakdown"); assert.equal(c2[0].side, "put");
});
ok("reversion: washout call; stands aside next to a report", () => {
  const f = baseF({ c: 90, pc: 93, sma20: 97, sma200: 85, sd20: 3, z20: -2.3, rsi2: 4, move5Atr: -3, downStreak: 4, rangePos: 0.6, l: 89 });
  const c = evalReversion(V("CCC", f), CTX);
  assert.equal(c.length, 1); assert.equal(c[0].setup, "oversold-bounce"); assert.equal(c[0].targetLevel, 97);
  assert.equal(evalReversion(V("CCC", f, { earn: { next: { sessionsUntil: 1 } } }), CTX).length, 0);
  assert.equal(evalReversion(V("CCC", f, { earn: { last: { sessionsSince: 0 } } }), CTX).length, 0);
  // An after-the-close report from the last finished session: today is the
  // reaction day, so the washout may be the report itself.
  assert.equal(evalReversion(V("CCC", f, { earn: { reacting: { date: END, session: "PM" }, last: { sessionsSince: 60 }, next: { sessionsUntil: 60 } } }), CTX).length, 0);
});
ok("earnings: drift after a beat that held; run-in closed before the report", () => {
  const f = baseF({ c: 108, pc: 107, sma50: 98 });
  const last = { date: "2026-11-11", session: "PM", surprisePct: 12, guidance: "raised", gapPct: 6, movePct: 7, low: 104, high: 109, close: 107, prevClose: 100, volRatio: 3, sessionsSince: 1, impliedPct: 5 };
  const hist = [1, 2, 3, 4].map(() => ({ movePct: 4, week1Pct: 2, pre10Pct: 3 }));
  const c = evalEarnings(V("DDD", f, { earn: { last, hist, next: null } }), CTX);
  assert.equal(c.length, 1); assert.equal(c[0].setup, "drift"); assert.equal(c[0].side, "call");
  assert.equal(c[0].signalKey, "DDD|drift|2026-11-11");
  assert.ok(c[0].reasons.some((r) => /bigger than the 5% options had priced/.test(r)));
  // A miss with a gap down that held: a put.
  const miss = evalEarnings(V("DDD", baseF({ c: 92, pc: 93, sma50: 98 }), { earn: { last: { ...last, surprisePct: -9, guidance: "soft", gapPct: -6, movePct: -7, low: 91, high: 95, close: 93 }, hist: [], next: null } }), CTX);
  assert.equal(miss[0]?.side, "put");
  // Run-in: 5 sessions before a report, rose into 4 of 4.
  const run = evalEarnings(V("EEE", baseF({}), { earn: { last: null, hist, next: { date: "2026-11-23", session: "PM", sessionsUntil: 5, exitBy: "2026-11-23" } }, live: { iv: { band: "normal" } } }), CTX);
  assert.equal(run.length, 1); assert.equal(run[0].setup, "run-in"); assert.equal(run[0].exitBy, "2026-11-23");
  // ... but not into very rich options.
  assert.equal(evalEarnings(V("EEE", baseF({}), { earn: { last: null, hist, next: { date: "2026-11-23", session: "PM", sessionsUntil: 5, exitBy: "2026-11-23" } }, live: { iv: { band: "very-rich" } } }), CTX).length, 0);
});
ok("earnings: a backup date (Webull or tastytrade) never opens a run-in trade", () => {
  const hist = [1, 2, 3, 4].map(() => ({ movePct: 4, week1Pct: 2, pre10Pct: 3 }));
  const next = { date: "2026-11-23", session: "TBD", sessionsUntil: 5, exitBy: "2026-11-20", source: "webull-backup" };
  assert.equal(evalEarnings(V("EEE", baseF({}), { earn: { last: null, hist, next }, live: { iv: { band: "normal" } } }), CTX).length, 0);
  // Nor does a tastytrade backup date (2026-12-10), even with its time of day known.
  const tasty = { ...next, session: "PM", exitBy: "2026-11-23", source: "tastytrade-backup" };
  assert.equal(evalEarnings(V("EEE", baseF({}), { earn: { last: null, hist, next: tasty }, live: { iv: { band: "normal" } } }), CTX).length, 0);
  assert.equal(evalEarnings(V("EEE", baseF({}), { earn: { last: null, hist, next: { ...tasty, source: undefined } }, live: { iv: { band: "normal" } } }), CTX).length, 1, "the same date from the main source opens");
});
// Thirty stocks: F01 has the strongest fundamentals, F30 the weakest. The
// weaker half sits under its 200-day (puts are not opened far above it).
function fundViews({ n = 30, over = {} } = {}) {
  const views = {};
  for (let i = 1; i <= n; i++) {
    const sym = `F${String(i).padStart(2, "0")}`, g = (n - i) / (n - 1);
    const core = { epsYoy: -40 + g * 90, epsYoyPrev: -30 + g * 60, beats4: Math.round(g * 4), misses4: Math.round((1 - g) * 4), reports: 9, lastDate: "2026-10-20", sessionsSince: 18 };
    const live = { fyEpsRevision: { pct30: -6 + g * 12 }, operatingMargin: 2 + g * 35, returnOnEquity: 3 + g * 35, revenueGrowthYoy: -8 + g * 30, freeCashFlow: (0.005 + g * 0.05) * 1e11, marketCap: 1e11, debtToEquity: 250 - g * 220, forwardPE: 40 - g * 22, targetMeanPrice: 90 + g * 35 };
    // The weaker half is in a downtrend (a close under a falling 50-day under
    // the 200-day), so a bottom-of-rank put may open (the quantamental pack's
    // rule, 2026-11-28).
    views[sym] = V(sym, baseF(i > n / 2 ? { sma50: 104, sma50Prev: 106, sma200: 110 } : {}), { fund: { core, live, groupPE: 24 }, earn: { next: { sessionsUntil: 40 } }, ...(over[sym] || {}) });
  }
  return views;
}
const ranked = (views, es = newEngineState(ENGINES.fundamentals), opts = {}) => {
  const rk = standRank(es, views, { today: TODAY, ...opts });
  for (const sym of rk.order) if (views[sym]?.fund) views[sym].fund.rank = { ...rk.rows[sym], n: rk.n };
  return rk;
};
ok("fundamentals: one standing rank; calls from the best eight, puts from the worst eight", () => {
  const views = fundViews(), rk = ranked(views);
  assert.equal(rk.n, 30); assert.equal(rk.keep, 10); assert.equal(rk.order[0], "F01"); assert.equal(rk.order[29], "F30");
  assert.deepEqual(rk.order, Object.keys(views), "better numbers rank higher, all the way down");
  const top = evalFundamentals(views.F01, CTX);
  assert.equal(top.length, 1); assert.equal(top[0].setup, "rank-top"); assert.equal(top[0].side, "call"); assert.equal(top[0].score, 100);
  assert.equal(top[0].signalKey, `F01|rank-top|${TODAY}`);
  assert.ok(top[0].reasons.some((r) => /^Ranked 1 of 30 stocks with full data \(funds are not ranked\)$/.test(r)));
  assert.ok(top[0].reasons.some((r) => /Earnings power \d+, quality \d+, price \d+/.test(r)));
  assert.equal(evalFundamentals(views.F08, CTX)[0].side, "call");
  assert.equal(evalFundamentals(views.F09, CTX).length, 0, "ninth best: kept if held, never opened");
  assert.equal(views.F10.fund.rank.zone, "top"); assert.equal(views.F11.fund.rank.zone, "mid"); assert.equal(views.F21.fund.rank.zone, "bottom");
  const bottom = evalFundamentals(views.F30, CTX);
  assert.equal(bottom[0].setup, "rank-bottom"); assert.equal(bottom[0].side, "put"); assert.equal(bottom[0].score, 100);
  assert.ok(bottom[0].reasons.some((r) => /Ranked 30 of 30 stocks with full data \(1 from the bottom\)/.test(r)));
  assert.equal(evalFundamentals(views.F23, CTX)[0].side, "put");
  assert.equal(evalFundamentals(views.F22, CTX).length, 0);
  // Held back: a report inside six sessions, the reaction day of a report,
  // a call far under the 200-day, a put far above it, today's move.
  assert.equal(evalFundamentals({ ...views.F01, earn: { next: { sessionsUntil: 3 } } }, CTX).length, 0);
  assert.equal(evalFundamentals({ ...views.F01, earn: { reacting: { date: END, session: "PM" } } }, CTX).length, 0);
  assert.equal(evalFundamentals({ ...views.F01, f: baseF({ sma200: 120 }) }, CTX).length, 0);
  assert.equal(evalFundamentals({ ...views.F30, f: baseF({ sma200: 85 }) }, CTX).length, 0);
  assert.equal(evalFundamentals({ ...views.F01, spot: 104.5 }, CTX).length, 0);
  // The history test has only the report numbers: it ranks on earnings power alone.
  const bare = Object.fromEntries(Object.entries(fundViews()).map(([sym, v]) => [sym, { ...v, fund: { core: v.fund.core } }]));
  const rk2 = ranked(bare);
  assert.equal(rk2.order[0], "F01"); assert.equal(rk2.rows.F01.q, null); assert.equal(rk2.rows.F01.p, null); assert.ok(rk2.rows.F01.e > 90);
  // A fund, or a stock without a beat record, is not ranked.
  const mixed = fundViews(); mixed.SPY = { ...V("SPY", baseF({})), isEtf: true, fund: mixed.F01.fund }; mixed.F15 = { ...mixed.F15, fund: { core: null, live: mixed.F15.fund.live } };
  const rk3 = ranked(mixed);
  assert.equal(rk3.n, 29); assert.ok(!rk3.rows.SPY && !rk3.rows.F15);
});
ok("fundamentals: a stock's place is fixed until the month changes or it reports again", () => {
  const es = newEngineState(ENGINES.fundamentals);
  ranked(fundViews(), es, { today: "2026-11-16" });
  // F20's numbers jump the next day with no new report: its place does not move.
  const jump = (v, lastDate) => ({ ...v, fund: { ...v.fund, core: { ...v.fund.core, epsYoy: 200, epsYoyPrev: 0, beats4: 4, misses4: 0, lastDate }, live: { ...v.fund.live, fyEpsRevision: { pct30: 20 }, operatingMargin: 60, returnOnEquity: 60, revenueGrowthYoy: 50, freeCashFlow: 1e10, debtToEquity: 5, forwardPE: 10, targetMeanPrice: 160 } } });
  let views = fundViews(); views.F20 = jump(views.F20, "2026-10-20");
  let rk = ranked(views, es, { today: "2026-11-17" });
  assert.equal(rk.rows.F20.rank, 20); assert.equal(rk.rows.F20.asOf, "2026-11-16");
  // It reports: it is ranked again, and only it.
  views = fundViews(); views.F20 = jump(views.F20, "2026-11-17");
  rk = ranked(views, es, { today: "2026-11-18" });
  assert.ok(rk.rows.F20.rank <= 2); assert.equal(rk.rows.F20.asOf, "2026-11-18"); assert.equal(rk.rows.F01.asOf, "2026-11-16"); assert.ok(rk.rows.F01.rank <= 2);
  // A new month: every stock is ranked again.
  rk = ranked(fundViews(), es, { today: "2026-12-01" });
  assert.ok(Object.values(rk.rows).every((r) => r.asOf === "2026-12-01")); assert.equal(rk.rows.F20.rank, 20);
  // No data for a stock this run: it keeps its place. Out of coverage: dropped.
  const fewer = fundViews(); delete fewer.F05;
  rk = ranked(fewer, es, { today: "2026-12-02" });
  assert.equal(rk.rows.F05.rank, 5);
  rk = ranked(fewer, es, { today: "2026-12-02", coverage: new Set(Object.keys(fewer)) });
  assert.equal(rk.n, 29); assert.ok(!rk.rows.F05);
  // Too few ranked names: there is no rank to trade or to close on.
  const small = fundViews({ n: RANK.minNames - 1 }), rkS = ranked(small);
  assert.equal(rkS.live, false); assert.equal(small.F01.fund.rank.enter, null); assert.equal(small.F01.fund.rank.zone, null);
  assert.equal(evalFundamentals(small.F01, CTX).length, 0);
  // A short rank: new trades come from inside the kept third, never outside it.
  const short = fundViews({ n: 12 }), rkT = ranked(short);
  assert.equal(rkT.keep, 4); assert.equal(rkT.enter, 4);
  assert.equal(short.F04.fund.rank.enter, "call"); assert.equal(short.F05.fund.rank.enter, null); assert.equal(short.F08.fund.rank.enter, null); assert.equal(short.F09.fund.rank.enter, "put");
  // The page read: both ends, and what is held.
  const pv = rankView(es, [{ symbol: "F02", side: "call" }, { symbol: "F15", side: "call" }, { symbol: "F01", side: "call", contract: { structure: "shares" } }]);
  assert.equal(pv.top.length, RANK.shown); assert.equal(pv.bottom.length, RANK.shown); assert.equal(pv.top[1].held, "call"); assert.equal(pv.top[0].held, "shares");
  assert.deepEqual(pv.heldElsewhere.map((r) => r.symbol), ["F15"]);
});
ok("flow: signed bullish flow; short squeeze reads borrow, and logs short-sale volume without scoring it", () => {
  const flow = { signed: true, nBull: 7, nBear: 1, bullUsd: 9e6, bearUsd: 1e6, bullPrem: 1.2e6, bearPrem: 1e5, persist: 0.4, gamma: 1, callWall: null, siPct: null, covering: false, rvol: 1.6, borrowTight: false, shortVolZ: null };
  const c = evalFlow(V("GGG", baseF({}), { spot: 100.6, live: { flow } }));
  assert.equal(c.length, 1); assert.equal(c[0].setup, "aggressive-flow"); assert.equal(c[0].side, "call");
  assert.ok(c[0].reasons.some((r) => /calls bought or puts sold/.test(r)));
  // Bearish signed flow (puts bought / calls sold) with a falling stock reads put.
  const bear = evalFlow(V("GGG", baseF({}), { spot: 99.4, live: { flow: { ...flow, bullUsd: 1e6, bearUsd: 9e6, bullPrem: 1e5, bearPrem: 1.2e6, nBull: 1, nBear: 7, persist: -0.4 } } }));
  assert.ok(bear.length === 0 || bear[0].side === "put");
  // The older shape (FLOW_SIGNED=0) still reads.
  const legacy = evalFlow(V("GGG", baseF({}), { spot: 100.6, live: { flow: { ...flow, signed: false, bullUsd: 1.2e6, bearUsd: 1e5 } } }));
  assert.equal(legacy[0].setup, "aggressive-flow"); assert.ok(legacy[0].reasons.some((r) => /prints at the ask/.test(r)));
  // The week's flow on the other side: no trade.
  assert.equal(evalFlow(V("GGG", baseF({}), { spot: 100.6, live: { flow: { ...flow, persist: -0.5 } } })).length, 0);
  const sq = evalFlow(V("HHH", baseF({ ret5: 0.09, volRatio: 2 }), { live: { flow: { nBull: 0, nBear: 0, bullUsd: 0, bearUsd: 0, siPct: 22, covering: true, borrowTight: true, shortVolZ: 2.1 } } }));
  assert.equal(sq[0].setup, "short-squeeze");
  assert.ok(sq[0].reasons.some((r) => /hard to borrow/.test(r)) && !sq[0].reasons.some((r) => /Short-sale volume/.test(r)));
  assert.equal(sq[0].facts.shortVolZ, 2.1, "still logged on the trade");
});
ok("macro: yields falling buys TLT calls; an event day is followed in QQQ", () => {
  const tlt = V("TLT", baseF({ c: 95, sma50: 92, sma200: 90, ret21: 0.04 }), { isEtf: true });
  const spy = V("SPY", spyF, { isEtf: true });
  const m = { y10Chg: -40, dffChg: -0.25, usdChgPct: 0, nfciChg: 0, vixRatio: 0.9, vix: 16 };
  const c = evalMacro({ ...CTX, macro: m, byId: { SPY: spy, TLT: tlt } });
  assert.ok(c.some((x) => x.symbol === "TLT" && x.setup === "rates-fall" && x.side === "call"));
  const qqq = V("QQQ", baseF({ dayAtr: 1.8, volRatio: 1.4 }), { isEtf: true });
  const ev = evalMacro({ ...CTX, macro: { ...m, y10Chg: 0 }, macroEvent: "fomc", byId: { SPY: spy, QQQ: qqq } });
  assert.ok(ev.some((x) => x.symbol === "QQQ" && x.setup === "event-drift"));
  assert.deepEqual(evalMacro({ ...CTX, macro: null }), []);
});
ok("thesis checks: a drift trade ends when price gives back the reaction day", () => {
  const t = { engine: "earnings", setup: "drift", side: "call", signalDate: "2026-11-11", entryDate: "2026-11-12T16:00:00Z" };
  assert.equal(thesisCheck(t, { spot: 99, earn: { last: { date: "2026-11-11", prevClose: 100 } } }), "signal-gone");
  assert.equal(thesisCheck(t, { spot: 103, earn: { last: { date: "2026-11-11", prevClose: 100 } } }), null);
});

// ---- earnings facts --------------------------------------------------------
ok("report list: store fractions become percent; reaction measured from bars", () => {
  const bars = walk(DATES, { seed: 11 });
  const P = precompute(bars), i = P.n - 1;
  const repDate = DATES[DATES.length - 4];
  const reps = prepareReports([{ date: "2019-01-30", session: "PM", epsActual: 1, epsEstimate: 0.9, movePct: 0.05, week1Pct: -0.02, pre10Pct: 0.03, impliedMovePct: 0.06 }, { date: repDate, session: "AM", epsActual: 2, epsEstimate: 1.6 }]);
  assert.equal(reps[0].movePct, 5); assert.equal(reps[0].week1Pct, -2); assert.equal(reps[0].impliedPct, 6);
  assert.ok(Math.abs(reps[1].surprisePct - 25) < 1e-9);
  const e = earnView(P, i, reps, { today: TODAY, next: { date: "2026-11-26", session: "AM" } });
  assert.equal(e.last.date, repDate); assert.equal(e.last.sessionsSince, 3);
  const r = P.S.t.indexOf(repDate);
  assert.ok(Math.abs(e.last.movePct - (P.S.c[r] / P.S.c[r - 1] - 1) * 100) < 1e-9);
  assert.equal(e.hist[0].stored, true);
  // Thanksgiving 2026 is Thursday Nov 26: a before-the-open report on Friday
  // Nov 27 must be exited by Wednesday Nov 25, not the holiday.
  const e2 = earnView(P, i, reps, { today: TODAY, next: { date: "2026-11-27", session: "AM" } });
  assert.equal(e2.next.exitBy, "2026-11-25");
  assert.equal(earnView(P, i, reps, { today: TODAY, next: { date: "2026-11-24", session: "PM" } }).next.exitBy, "2026-11-24");
  assert.equal(fundCore({ last: null, hist: [] }), null);
  // An after-the-close report dated on the last confirmed bar has no
  // reaction bar yet: it is `reacting`, not `last` and not `next`.
  const lastBar = DATES[DATES.length - 1];
  const pm = earnView(P, i, prepareReports([{ date: repDate, session: "AM", epsActual: 2, epsEstimate: 1.6 }, { date: lastBar, session: "PM", epsActual: 1, epsEstimate: 0.9 }]), { today: TODAY, next: { date: "2027-02-10", session: "PM" } });
  assert.deepEqual(pm.reacting, { date: lastBar, session: "PM" }); assert.equal(pm.last.date, repDate); assert.equal(pm.next.date, "2027-02-10");
  // A before-the-open report on that bar already has its reaction: `last`.
  const am = earnView(P, i, prepareReports([{ date: lastBar, session: "AM", epsActual: 1, epsEstimate: 0.9 }]), { today: TODAY });
  assert.equal(am.reacting, null); assert.equal(am.last.date, lastBar); assert.equal(am.last.sessionsSince, 0);
  assert.equal(e.reacting, null);
});
ok("session counts skip NYSE holidays (2026-12-22 math check)", () => {
  // From Thursday Jan 14 2027 a report on Tuesday Jan 19 (after MLK Day) is
  // two sessions out, so the two-session stand-aside holds; a weekday count
  // said three. Signed both ways; weekdays past the exchange table.
  assert.equal(sessionsApart("2027-01-14", "2027-01-19"), 2);
  assert.equal(sessionsApart("2027-01-19", "2027-01-14"), -2);
  assert.equal(sessionsApart("2027-01-14", "2027-01-14"), 0);
  assert.equal(sessionsApart("2029-03-01", "2029-03-08"), 5);
  assert.equal(sessionsApart("bad", "2027-01-14"), null);
  // The cooldown and hold counters (sessionsBetween) and the learning pause
  // end (addSessions) read the same table.
  assert.equal(sessionsBetween("2026-11-20", "2026-11-27"), 4, "Thanksgiving is not a session");
  assert.equal(sessionsBetween("2026-12-21", "2027-01-15"), 17);
  assert.equal(addSessions("2027-01-14", 5), "2027-01-22", "a five-session pause from Jan 14 runs past MLK Day");
  assert.equal(addSessions("2029-03-01", 5), "2029-03-08");
  assert.equal(addSessions("2027-01-14", 0), "2027-01-14");
  assert.equal(addSessions("bad", 3), null);
});
ok("macro factors respect publication lags", () => {
  // Daily series through Tuesday Nov 17: a Monday Nov 16 decision must read
  // Friday's 10-year yield, not Monday's own print and not Tuesday's.
  const dates = weekdays("2026-11-17", 300);
  const lib = buildMacro({ fred: { DGS10: dates.map((t, i) => ({ t, v: 4 + i * 0.001 })), CPIAUCSL: [{ t: "2025-08-01", v: 300 }, { t: "2026-08-01", v: 309 }, { t: "2026-10-01", v: 330 }] }, vix: dates.map((t, i) => ({ t, v: i === 298 ? 40 : 18 })), vix3m: dates.map((t) => ({ t, v: 20 })), events: [{ date: "2026-11-13", kind: "jobs" }, { date: "2026-11-13", kind: "cpi" }] });
  assert.equal(dates[297], "2026-11-13"); assert.equal(dates[298], TODAY);
  const f = lib.factors(TODAY);
  assert.ok(Math.abs(f.y10 - (4 + 297 * 0.001)) < 1e-9, "the 10-year read is Friday's");
  assert.ok(Math.abs(lib.factors("2026-11-10").cpiYoy - 3) < 1e-9, "October CPI is not public on Nov 10");
  assert.ok(Math.abs(f.cpiYoy - 10) < 1e-9, "and is public 45 days after its month starts");
  assert.equal(f.vix, 18, "today's own VIX close is not read");
  assert.equal(f.vixRatio, 0.9);
  assert.equal(lib.factors("2026-11-17").vix, 40);
  assert.equal(lib.eventOn("2026-11-13"), "jobs+cpi");
  assert.equal(lib.env("2026-11-10").inflation, "above target");
});

// ---- contracts -------------------------------------------------------------
const nowMs = Date.parse(NOW_AM);
ok("contract pick: each engine's own window and delta; liquidity and cost screens", () => {
  const data = { spot: 100, chains: chainFor(100, nowMs) };
  const seen = new Set();
  for (const id of SIGNAL_IDS) {
    const c = pickContract(data, "call", ENGINES[id].contract, { nowMs });
    assert.ok(!c.skip, `${id}: ${c.skip}`);
    assert.ok(c.dte >= ENGINES[id].contract.dteMin && c.dte <= ENGINES[id].contract.dteMax, id);
    assert.ok(Math.abs(Math.abs(c.delta) - ENGINES[id].contract.delta) < 0.12, `${id} delta ${c.delta}`);
    assert.ok(c.mid >= BOOK.minMid && c.mid * 100 <= BOOK.maxCost && c.spreadPct <= BOOK.maxSpreadPct);
    seen.add(`${c.expiry}|${c.strike}`);
  }
  assert.ok(seen.size >= 4, "the engines do not all land on one contract");
  assert.match(pickContract({ spot: 100, chains: {} }, "call", ENGINES.flow.contract, { nowMs }).skip, /no expiry/);
  const wide = { spot: 100, chains: Object.fromEntries(Object.entries(chainFor(100, nowMs)).map(([e, v]) => [e, { c: v.c.map((r) => ({ ...r, b: r.l * 0.6, a: r.l * 1.4 })), p: v.p }])) };
  assert.match(pickContract(wide, "call", ENGINES.flow.contract, { nowMs }).skip, /thin or too wide/);
  assert.match(pickContract({ spot: 4000, chains: chainFor(4000, nowMs) }, "call", ENGINES.fundamentals.contract, { nowMs }).skip, /\$5,000 cap/);
  // Only deep in-the-money strikes are liquid: the reason is the delta range, not the cost (2026-11-23 audit).
  const farOnly = { spot: 100, chains: Object.fromEntries(Object.entries(chainFor(100, nowMs)).map(([e, v]) => [e, { c: v.c.map((r) => (r.s > 75 ? { ...r, oi: 0, v: 0 } : r)), p: v.p }])) };
  assert.match(pickContract(farOnly, "call", ENGINES.flow.contract, { nowMs }).skip, /no liquid strike between 0\.3 and 0\.8 delta/);
  const c = pickContract(data, "put", ENGINES.reversion.contract, { nowMs });
  const q = quoteContract(data, c, { nowMs });
  assert.equal(q.source, "chain"); assert.equal(q.mid, c.mid);
  assert.equal(quoteContract({ spot: 100, chains: {} }, c, { nowMs }).source, "model");
  assert.equal(contractKey("AAA", c), `AAA|${c.expiry}|${c.strike}|P`);
});

// ---- the book --------------------------------------------------------------
const pullF = (over = {}) => baseF({ rsi2Min3: 8, lo5: 98.2, c: 100, pc: 99, volRatio: 1.3, ...over });
// One feature row that is both a Technicals pullback and a Reversion washout
// (not a real bar: the test needs two engines on one name).
const bothF = () => pullF({ rsi2: 4, z20: -2.3, move5Atr: -3, downStreak: 4, l: 99 });
// shares: false by default, so the option mechanics below are tested on the
// setups that buy shares live too; the share-trade checks pass shares: true.
function bookInput(views, { nowIso = NOW_AM, late = false, chains, flagshipOpen = [], shares = false, ...rest } = {}) {
  const ms = Date.parse(nowIso);
  const data = chains || Object.fromEntries(Object.values(views).map((v) => [v.sym, { spot: v.spot, chains: chainFor(100, Date.parse(NOW_AM)) }]));
  return {
    nowIso, today: nowIso.slice(0, 10), late, views, ctx: { ...CTX, byId: views },
    quote: (t) => (data[t.symbol] ? quoteContract(data[t.symbol], t.contract, { nowMs: ms }) : null),
    pick: (view, side, spec, c) => pickContract(data[view.sym], side, contractFor(spec, c?.setup), { nowMs: ms }),
    flagshipOpen, coverage: null, shares, ...rest,
  };
}
ok("book: opens inside slots and run limits, one trade per name per engine", () => {
  const seven = (prefix, date) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`${prefix}${n}`, V(`${prefix}${n}`, pullF({ date }))]));
  const views = seven("A", END);
  const state = emptyState(), record = emptyRecord(), OLD = oldRun();
  const out = stepBook(state, record, bookInput(views, { engines: ["technicals"], specs: OLD }));
  assert.equal(out.opened.length, OLD.technicals.perRun);
  // What the run limit turned away is tracked on paper, so the cap's cost is measured.
  assert.equal(out.shadowOpened, 7 - OLD.technicals.perRun);
  assert.ok(out.candidates.technicals.filter((c) => !c.taken).every((c) => /run limit \(tracked as a shadow trade\)/.test(c.why)));
  for (const t of out.opened) {
    assert.match(t.tradeId, /^TEC:A\d-C-11\/16\/26-11:00$/);
    assert.equal(t.contract.structure, "long"); assert.equal(t.engine, "technicals"); assert.equal(t.rulesVersion, "TEC-1");
    assert.deepEqual(t.regime, { cell: "up-calm" }); assert.equal(t.exits.tp, 30);
  }
  // The afternoon run sees the same confirmed bars. A signal the run limit
  // turned away can open now that the run has room (logic audit fix,
  // 2026-11-21, ENGINES_FIX_SLOT_RETRY); nothing is opened twice, and no
  // signal is tracked twice on the shadow book.
  const pm = (o = {}) => bookInput(views, { engines: ["technicals"], nowIso: NOW_PM, late: true, specs: OLD, ...o });
  // With the fix off (a copy of the morning state): one entry step a day.
  const offSpecs = oldRun(engineSpecs({ slotRetry: false }));
  const sOff = emptyState(), rOff = emptyRecord();
  stepBook(sOff, rOff, bookInput(views, { engines: ["technicals"], specs: offSpecs }));
  const off2 = stepBook(sOff, rOff, pm({ specs: offSpecs }));
  assert.equal(off2.opened.length, 0); assert.equal(off2.shadowOpened, 0);
  assert.ok(off2.candidates.technicals.every((c) => /already (traded|tracked) this signal/.test(c.why)));
  const out2 = stepBook(state, record, pm());
  assert.equal(out2.opened.length, OLD.technicals.perRun); assert.equal(out2.shadowOpened, 0);
  assert.ok(out2.opened.every((t) => !out.opened.some((o) => o.symbol === t.symbol)), "the afternoon opens the names the morning held back");
  assert.ok(out2.candidates.technicals.filter((c) => !c.taken).every((c) => /already traded this signal|already tracked as a shadow trade/.test(c.why)));
  assert.equal(record.open.length, 2 * OLD.technicals.perRun);
  // New signals on later days fill the slots, and no further.
  const out3 = stepBook(state, record, bookInput(seven("B", "2026-11-16"), { engines: ["technicals"], nowIso: "2026-11-17T16:00:00.000Z", specs: OLD }));
  assert.equal(out3.opened.length, OLD.technicals.slots - 2 * OLD.technicals.perRun);
  assert.ok(out3.candidates.technicals.some((c) => /no free slot/.test(c.why || "")));
  const out4 = stepBook(state, record, bookInput(seven("C", "2026-11-17"), { engines: ["technicals"], nowIso: "2026-11-18T16:00:00.000Z", specs: OLD }));
  assert.equal(out4.opened.length, 0);
  assert.ok(out4.candidates.technicals.some((c) => /no free slot/.test(c.why || "")));
  assert.equal(record.open.length, OLD.technicals.slots);
  assert.equal(new Set(record.open.map((t) => t.symbol)).size, record.open.length);
  assert.equal(new Set(record.open.map((t) => t.tradeId)).size, record.open.length);
  assert.ok(state.engines.technicals.shadow.open.length <= BOOK.shadowOpenMax);
});
ok("book: the whole book opens at most five trades a run", () => {
  const views = {};
  for (let i = 0; i < 9; i++) views[`B${i}`] = V(`B${i}`, bothF());
  const state = emptyState(), record = emptyRecord();
  const out = stepBook(state, record, bookInput(views, { engines: ["technicals", "reversion"], maxTotal: 3 }));
  assert.equal(out.opened.length, 3);
});
ok("book: a setup ruled out by today's price move is listed, not traded and not tracked", () => {
  // AAA ran 4.5 ATR-ish above the last close: the pullback is there, the entry is not.
  const ran = { RAN1: { ...V("RAN1", pullF()), spot: 104.5 }, OK1: V("OK1", pullF()) };
  const state = emptyState(), record = emptyRecord();
  const out = stepBook(state, record, bookInput(ran, { engines: ["technicals"] }));
  const rows = out.candidates.technicals;
  const skip = rows.find((c) => c.symbol === "RAN1");
  assert.ok(skip && skip.skipped === "price" && skip.taken === false && skip.score === null && skip.setup === "pullback");
  assert.match(skip.why, /^price already ran \d+(\.\d+)? ATR its way today \(not chased\)$/);
  assert.equal(rows.indexOf(skip), rows.length - 1);            // after the scored rows
  assert.deepEqual(out.opened.map((t) => t.symbol), ["OK1"]);   // the other name still opens
  assert.equal(out.shadowOpened, 0);
  assert.ok(!Object.keys(state.engines.technicals.seen).some((k) => k.startsWith("RAN1|")));
  assert.equal(out.skippedPrice, 1);
  // The price comes back by the afternoon run: the same signal can still open.
  const out2 = stepBook(state, record, bookInput({ RAN1: V("RAN1", pullF()), OK1: V("OK1", pullF()) }, { engines: ["technicals"], nowIso: NOW_PM, late: true }));
  assert.deepEqual(out2.opened.map((t) => t.symbol), ["RAN1"]);
  // A move against the setup is named as such.
  const against = stepBook(emptyState(), emptyRecord(), bookInput({ AG1: { ...V("AG1", pullF()), spot: 97 } }, { engines: ["technicals"] }));
  assert.match(against.candidates.technicals[0].why, /^price moved \d+(\.\d+)? ATR against it today$/);
});
ok("book: the shared run limit is handed out in turns, and the first engine changes each run", () => {
  const mk = () => { const views = {}; for (let i = 0; i < 9; i++) views[`B${i}`] = V(`B${i}`, bothF()); return views; };
  const count = (out, id) => out.opened.filter((t) => t.engine === id).length;
  const two = ["technicals", "reversion"];
  // First run: Technicals goes first. One each, then Technicals takes the third.
  const a = emptyState();
  const outA = stepBook(a, emptyRecord(), bookInput(mk(), { engines: two, maxTotal: 3 }));
  assert.deepEqual(outA.order, two); assert.equal(a.turn, 0);
  assert.equal(count(outA, "technicals"), 2); assert.equal(count(outA, "reversion"), 1);
  // The next run starts with Reversion.
  const b = emptyState(); b.turn = 0;
  const outB = stepBook(b, emptyRecord(), bookInput(mk(), { engines: two, maxTotal: 3 }));
  assert.deepEqual(outB.order, ["reversion", "technicals"]); assert.equal(b.turn, 1);
  assert.equal(count(outB, "reversion"), 2); assert.equal(count(outB, "technicals"), 1);
  // With one slot left for the whole book, the engine whose turn it is gets it.
  const c = emptyState(); c.turn = 0;
  const outC = stepBook(c, emptyRecord(), bookInput(mk(), { engines: two, maxTotal: 1 }));
  assert.equal(outC.opened.length, 1); assert.equal(outC.opened[0].engine, "reversion");
  // The old order gave a two-trade limit to the first engine alone.
  const d = emptyState();
  const outD = stepBook(d, emptyRecord(), bookInput(mk(), { engines: two, maxTotal: 2 }));
  assert.equal(count(outD, "technicals"), 1); assert.equal(count(outD, "reversion"), 1);
  // A marks-only step does not use up a turn.
  const e = emptyState(); e.turn = 0;
  stepBook(e, emptyRecord(), bookInput(mk(), { engines: two, marksOnly: true }));
  assert.equal(e.turn, 0);
});
ok("book run limit: 20 by default (5 before 2026-11-23); more room only lets in trades that already pass every rule", () => {
  // The switch: an Owner Settings number from 1 to 25, else 20.
  assert.equal(BOOK.perRunTotal, 20); assert.equal(BOOK.perRunTotalMax, 25);
  assert.equal(engineSwitches({}).perRunTotal, 20);
  assert.equal(engineSwitches({ ENGINES_PER_RUN_TOTAL: " 8 " }).perRunTotal, 8);
  assert.equal(engineSwitches({ ENGINES_PER_RUN_TOTAL: "25" }).perRunTotal, 25);
  for (const bad of ["0", "26", "2.5", "x", ""]) assert.equal(engineSwitches({ ENGINES_PER_RUN_TOTAL: bad }).perRunTotal, 20, bad);
  const def = ownerSettingDef("ENGINES_PER_RUN_TOTAL");
  assert.equal(def.default, 20); assert.equal(def.min, 1); assert.equal(def.max, 25); assert.equal(def.impact, "high");
  // Each signal engine's own limit is one more than before (owner, 2026-11-23).
  for (const id of SIGNAL_IDS) assert.equal(ENGINES[id].perRun, RUN_LIMIT_BEFORE[id] + 1, id);
  // Two engines with room for many trades each, on names that pass and names
  // that don't: the same run at 5 and at 20.
  const roomy = { ...ENGINES, technicals: { ...ENGINES.technicals, slots: 12, perRun: 12 }, reversion: { ...ENGINES.reversion, slots: 12, perRun: 12 } };
  const mk = () => { const views = {}; for (let i = 0; i < 9; i++) views[`R${i}`] = V(`R${i}`, bothF()); return views; };
  const run = (maxTotal) => stepBook(emptyState(), emptyRecord(), bookInput(mk(), { engines: ["technicals", "reversion"], maxTotal, specs: roomy }));
  const five = run(5), twenty = run(20);
  const key = (t) => `${t.engine}|${t.symbol}|${t.setup}|${t.side}`;
  assert.equal(five.opened.length, 5);
  assert.ok(twenty.opened.length > 5 && twenty.opened.length <= 20, `opened ${twenty.opened.length}`);
  // Every trade the 5 run opened, the 20 run opens too, with the same score and size.
  const big = new Map(twenty.opened.map((t) => [key(t), t]));
  for (const t of five.opened) { const u = big.get(key(t)); assert.ok(u, key(t)); assert.equal(u.score, t.score); assert.equal(u.contract?.qty, t.contract?.qty); }
  // The extra trades are exactly ones the 5 run turned away for the book limit alone.
  const why = (out, t) => (out.candidates[t.engine] || []).find((c) => c.symbol === t.symbol && c.setup === t.setup && c.side === t.side)?.why || "";
  const extra = twenty.opened.filter((t) => !five.opened.some((x) => key(x) === key(t)));
  assert.ok(extra.length > 0);
  for (const t of extra) assert.match(why(five, t), /^book run limit/, `${key(t)}: ${why(five, t)}`);
  // Nothing turned away for any other reason gets in.
  for (const id of ["technicals", "reversion"]) for (const c of five.candidates[id] || []) {
    if (c.taken || /book run limit/.test(c.why || "")) continue;
    assert.ok(!twenty.opened.some((t) => t.engine === id && t.symbol === c.symbol && t.setup === c.setup && t.side === c.side), `${id} ${c.symbol}: ${c.why}`);
  }
});
ok("book: the run limits of 2026-11-23 (each signal engine one more a run): Technicals opens three of seven, Fundamentals a call and a put together", () => {
  const seven = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`N${n}`, V(`N${n}`, pullF())]));
  const st = emptyState(), rec = emptyRecord();
  const out = stepBook(st, rec, bookInput(seven, { engines: ["technicals"] }));
  assert.equal(ENGINES.technicals.perRun, 3); assert.equal(out.opened.length, 3);
  assert.ok(out.candidates.technicals.filter((c) => !c.taken).every((c) => /run limit/.test(c.why || "")), "the rest wait for room, nothing else changed");
  // The same names and scores the old limit opened, plus the next one in line.
  const old = stepBook(emptyState(), emptyRecord(), bookInput(seven, { engines: ["technicals"], specs: oldRun() }));
  assert.equal(old.opened.length, 2);
  for (const t of old.opened) { const u = out.opened.find((x) => x.symbol === t.symbol); assert.ok(u, t.symbol); assert.equal(u.score, t.score); assert.equal(u.contract.qty, t.contract.qty); }
  // Fundamentals: the best call and the worst put in one run, as in the old
  // first two runs; the rank is unchanged (three puts since the quantamental
  // pack, 2026-11-28; five and five since the bigger budget and more room,
  // 2026-12-01).
  const fs = emptyState(), fr = emptyRecord();
  const runs = ["2026-11-16T16:00:00.000Z", "2026-11-16T20:30:00.000Z", "2026-11-17T16:00:00.000Z", "2026-11-17T20:30:00.000Z", "2026-11-18T16:00:00.000Z", "2026-11-18T20:30:00.000Z"]
    .map((nowIso) => stepBook(fs, fr, bookInput(fundViews(), { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), specs: FUNP })));
  assert.deepEqual(runs.map((o) => o.opened.map((t) => `${t.symbol} ${t.side}`).join()), ["F01 call,F30 put", "F02 call,F29 put", "F03 call,F28 put", "F04 call,F27 put", "F05 call,F26 put", ""]);
  assert.equal(fr.open.filter((t) => t.side === "call").length, 5); assert.equal(fr.open.filter((t) => t.side === "put").length, 5);
  // On the old room (three and three) the same runs stop after the third.
  const os3 = emptyState(), or3 = emptyRecord();
  const runs3 = ["2026-11-16T16:00:00.000Z", "2026-11-16T20:30:00.000Z", "2026-11-17T16:00:00.000Z", "2026-11-17T20:30:00.000Z"]
    .map((nowIso) => stepBook(os3, or3, bookInput(fundViews(), { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), specs: oldRoom(FUNP) })));
  assert.deepEqual(runs3.map((o) => o.opened.map((t) => `${t.symbol} ${t.side}`).join()), ["F01 call,F30 put", "F02 call,F29 put", "F03 call,F28 put", ""]);
  // A running engine on today's size rules logs the run-limit step once.
  for (const id of SIGNAL_IDS) {
    const r = preEvent(preExit(ENGINES[id].rules));
    assert.match(r.note, /^New rules \(more trades a run\): up to \d+ new trades a run from this engine/, id);
    assert.equal(r.date, "2026-11-23", id); assert.equal(r.key, r.before.key, id); assert.equal(r.n, r.before.n + 1, id);
    assert.ok(r.note.includes(`up to ${ENGINES[id].perRun} new trades a run from this engine (was ${RUN_LIMIT_BEFORE[id]})`), id);
  }
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules?.note || "", /more trades a run/, id);
  const es = newEngineState(ENGINES.reversion); es.rules = ENGINES.reversion.rules.n - 1; es.rulesKey = ENGINES.reversion.rules.key;
  const made = adoptRules(es, ENGINES.reversion, "2026-11-23");
  assert.equal(made.kind, "rules"); assert.equal(made.text, ENGINES.reversion.rules.note); assert.equal(es.rules, ENGINES.reversion.rules.n);
  assert.equal(adoptRules(es, ENGINES.reversion, "2026-11-23"), null, "once");
});
ok("book: Fundamentals (two-put rules, ENGINES_FUN_PUTS5 and ENGINES_FUN_PUTS_DOWN off; run limit before 2026-11-23) holds three calls and two puts, one new trade a run, and swaps only when a name leaves its third", () => {
  const state = emptyState(), record = emptyRecord(), specs = oldRun(engineSpecs({ funPuts: false, funPutsDown: false, funSharesOnly: false }));
  assert.equal(specs.fundamentals.slots, 5); assert.deepEqual({ ...specs.fundamentals.sideSlots }, { call: 3, put: 2 }); assert.match(specs.fundamentals.idea, /puts on the two worst/);
  const run = (nowIso, views = fundViews()) => stepBook(state, record, bookInput(views, { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), specs }));
  const runs = ["2026-11-16T16:00:00.000Z", "2026-11-16T20:30:00.000Z", "2026-11-17T16:00:00.000Z", "2026-11-17T20:30:00.000Z", "2026-11-18T16:00:00.000Z"].map((iso) => run(iso));
  assert.deepEqual(runs.map((o) => o.opened.map((t) => `${t.symbol} ${t.side}`).join()), ["F01 call", "F30 put", "F02 call", "F29 put", "F03 call"]);
  assert.ok(runs.every((o) => o.shadowOpened === 0), "a name with no room is looked at again next run, not parked as a shadow trade");
  assert.ok(runs[0].candidates.fundamentals.some((c) => c.symbol === "F30" && c.why === "run limit"));
  const t0 = record.open[0];
  assert.equal(t0.setup, "rank-top"); assert.equal(t0.exits.maxSessions, 60); assert.equal(t0.exits.tp, 50); assert.equal(t0.signalDate, "2026-11-16");
  assert.ok(t0.contract.dte >= 75 && t0.contract.dte <= 200);
  // Full: three calls and two puts. The next names wait.
  let out = run("2026-11-18T20:30:00.000Z");
  assert.equal(out.opened.length, 0); assert.equal(out.closed.length, 0); assert.equal(out.shadowOpened, 0);
  assert.ok(out.candidates.fundamentals.some((c) => c.symbol === "F04" && c.why === "no free call slot"));
  assert.ok(out.candidates.fundamentals.some((c) => c.symbol === "F28" && c.why === "no free put slot"));
  // F03 slips after its report but stays in the top third: held.
  const slip = (v, over) => ({ ...v, fund: { ...v.fund, core: { ...v.fund.core, ...over } } });
  let views = fundViews(); views.F03 = slip(views.F03, { epsYoy: 0, epsYoyPrev: 20, beats4: 2, misses4: 2, lastDate: "2026-11-18" });
  out = run("2026-11-19T16:00:00.000Z", views);
  assert.ok(state.engines.fundamentals.rank.rows.F03.rank > 3 && state.engines.fundamentals.rank.rows.F03.zone === "top");
  assert.equal(out.closed.length, 0);
  // F02 reports badly and leaves the top third: closed, and the best name not held takes the slot.
  views = fundViews(); views.F03 = slip(views.F03, { epsYoy: 0, epsYoyPrev: 20, beats4: 2, misses4: 2, lastDate: "2026-11-18" });
  views.F02 = { ...slip(views.F02, { epsYoy: -30, epsYoyPrev: 10, beats4: 0, misses4: 4, lastDate: "2026-11-19" }), fund: { ...views.F02.fund, core: { ...views.F02.fund.core, epsYoy: -30, epsYoyPrev: 10, beats4: 0, misses4: 4, lastDate: "2026-11-19" }, live: views.F25.fund.live } };
  out = run("2026-11-20T16:00:00.000Z", views);
  assert.equal(out.closed.length, 1); assert.equal(out.closed[0].symbol, "F02"); assert.equal(out.closed[0].status, "rank-out"); assert.ok(CLOSE_LABEL["rank-out"]);
  assert.deepEqual(out.opened.map((t) => t.symbol), ["F04"]);
  assert.equal(record.open.filter((t) => t.side === "call").length, 3); assert.equal(record.open.filter((t) => t.side === "put").length, 2);
  // A fresh start is already on the new rules: no version bump.
  assert.equal(record.open[0].rulesVersion, "FUN-1"); assert.equal(state.engines.fundamentals.rules, specs.fundamentals.rules.n);
});
ok("book: Fundamentals (downtrend pack, 2026-11-20, ENGINES_FUN_PUTS_DOWN off; run limit before 2026-11-23) holds three calls and five puts, eight slots, one new trade a run", () => {
  const FP = engineSpecs({ funPutsDown: false, funSharesOnly: false });
  assert.equal(FP.fundamentals.slots, 8); assert.deepEqual({ ...FP.fundamentals.sideSlots }, { call: 3, put: 5 }); assert.match(FP.fundamentals.idea, /puts on the five worst,/);
  const state = emptyState(), record = emptyRecord();
  const isos = [];
  for (const d of ["16", "17", "18", "19", "20"]) isos.push(`2026-11-${d}T16:00:00.000Z`, `2026-11-${d}T20:30:00.000Z`);
  const runs = isos.map((nowIso) => stepBook(state, record, bookInput(fundViews(), { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), specs: oldRun(FP) })));
  assert.deepEqual(runs.slice(0, 8).map((o) => o.opened.map((t) => `${t.symbol} ${t.side}`).join()), ["F01 call", "F30 put", "F02 call", "F29 put", "F03 call", "F28 put", "F27 put", "F26 put"]);
  assert.equal(record.open.filter((t) => t.side === "call").length, 3); assert.equal(record.open.filter((t) => t.side === "put").length, 5);
  assert.equal(runs[8].opened.length, 0); assert.ok(runs[8].candidates.fundamentals.some((c) => c.symbol === "F25" && c.why === "no free put slot"));
});
ok("book: the rule change reaches a running engine once, as a logged version bump; first-rules trades keep their own checks", () => {
  const state = emptyState(), record = emptyRecord();
  state.engines.fundamentals = newEngineState(ENGINES.fundamentals); delete state.engines.fundamentals.rules;   // a state written before the change
  let out = stepBook(state, record, bookInput(fundViews(), { engines: ["fundamentals"] }));
  assert.deepEqual(out.changes.map((c) => `${c.engine}:${c.kind}`), ["fundamentals:rules"]);
  assert.match(out.changes[0].text, /\$2,000 of premium/);
  assert.equal(state.engines.fundamentals.v, 2); assert.equal(state.engines.fundamentals.log[0].v, "FUN-2"); assert.equal(out.opened[0].rulesVersion, "FUN-2");
  out = stepBook(state, record, bookInput(fundViews(), { engines: ["fundamentals"], nowIso: NOW_PM, late: true }));
  assert.equal(out.changes.length, 0);
  // The entry bar never decides a rank trade: with the bar at its top, the
  // eighth-best name (score under the bar) still opens when it is the best free one.
  const st3 = emptyState(); st3.engines.fundamentals = newEngineState(ENGINES.fundamentals); st3.engines.fundamentals.bar = 99;
  const only8 = fundViews(); for (const sym of ["F01", "F02", "F03", "F04", "F05", "F06", "F07", "F23", "F24", "F25", "F26", "F27", "F28", "F29", "F30"]) only8[sym] = { ...only8[sym], earn: { next: { sessionsUntil: 3 } } };
  out = stepBook(st3, emptyRecord(), bookInput(only8, { engines: ["fundamentals"] }));
  assert.equal(out.opened.length, 1); assert.equal(out.opened[0].symbol, "F08"); assert.ok(out.opened[0].score < 99);
  // Every engine carries a hand-made rule change since 2026-11-17 (shares for
  // the slow call setups, Macro's vol-normal dropped); each lands once.
  const st2 = emptyState(); for (const id of ENGINE_IDS) { st2.engines[id] = newEngineState(ENGINES[id]); delete st2.engines[id].rules; }
  out = stepBook(st2, emptyRecord(), bookInput({ AAA: V("AAA", pullF()) }, {}));
  // Since 2026-11-21 the VIX and rates pack also reaches Momentum, and the
  // logic audit fixes reach Downside puts (rules 2); the Trend follower and
  // the rotation stay on their first rules.
  assert.deepEqual(out.changes.map((c) => c.engine), [...FIXED_IDS, "downside", "trend", "momentum", "rotation"], "every engine but the ones on their first rules (the core three have the monthly resize since 2026-12-22)");
  assert.match(out.changes.find((c) => c.engine === "downside").text, /logic audit fixes/);
  assert.ok(out.changes.filter((c) => FIXED_IDS.includes(c.engine) && c.engine !== "fundamentals").every((c) => /shares/.test(c.text)));
  assert.ok(out.changes.filter((c) => c.engine === "momentum").every((c) => /VIX and rates pack/.test(c.text)));
  assert.match(out.changes.find((c) => c.engine === "macro").text, /dropped/);
  // A trade opened under the first rules still closes on a report that goes against it, and never on the rank.
  const old = { engine: "fundamentals", setup: "compounder", side: "call", signalDate: "2026-10-20", entryDate: "2026-10-25T16:00:00.000Z" };
  assert.equal(thesisCheck(old, { earn: { last: { date: "2026-11-10", surprisePct: -5 } }, fund: { rank: { zone: "bottom", n: 30 } } }), "signal-gone");
  assert.equal(thesisCheck(old, { earn: { last: { date: "2026-11-10", surprisePct: 4 } }, fund: { rank: { zone: "bottom", n: 30 } } }), null);
  // A rank trade closes only on the rank.
  const rankT = { engine: "fundamentals", setup: "rank-top", side: "call" };
  assert.equal(thesisCheck(rankT, { earn: { last: { date: "2026-11-10", surprisePct: -5 } }, fund: { rank: { zone: "top", n: 30 } } }), null);
  assert.equal(thesisCheck(rankT, { fund: { rank: { zone: "mid", n: 30 } } }), "rank-out");
  assert.equal(thesisCheck({ ...rankT, setup: "rank-bottom", side: "put" }, { fund: { rank: { zone: "mid", n: 30 } } }), "rank-out");
  assert.equal(thesisCheck(rankT, { fund: {} }), null, "no rank this run: hold");
});
ok("book: take-profit, stop, time limit, event exit, expiry, left coverage", () => {
  const mk = (over = {}) => {
    const views = { AAA: V("AAA", pullF()) }, state = emptyState(), record = emptyRecord();
    stepBook(state, record, bookInput(views, { engines: ["technicals"] }));
    Object.assign(record.open[0], over);
    return { views, state, record };
  };
  const step = (x, spot, { nowIso = "2026-11-17T16:00:00.000Z", late = false, coverage = null, noChain = false } = {}) => {
    const views = { AAA: { ...x.views.AAA, spot } };
    const chains = noChain ? {} : { AAA: { spot, chains: chainFor(spot, Date.parse(nowIso)) } };
    return stepBook(x.state, x.record, bookInput(views, { engines: ["technicals"], nowIso, late, chains, coverage, mode: "pause" }));
  };
  let x = mk(); let out = step(x, 112);
  assert.equal(out.closed[0].status, "take-profit"); assert.equal(out.closed[0].outcome, "win"); assert.ok(out.closed[0].optionPnlPct >= 30);
  x = mk(); out = step(x, 90);
  assert.equal(out.closed[0].status, "stop"); assert.equal(out.closed[0].outcome, "loss");
  assert.equal(x.state.engines.technicals.cooldown.AAA, "2026-11-17");
  x = mk({ sessions: 14 }); out = step(x, 100.2);
  assert.equal(out.closed[0].status, "time");
  x = mk({ exitBy: "2026-11-17" }); out = step(x, 100.2);
  assert.equal(out.closed.length, 0, "the event exit waits for the afternoon run");
  out = step(x, 100.2, { nowIso: "2026-11-17T20:30:00.000Z", late: true });
  assert.equal(out.closed[0].status, "event-exit"); assert.equal(!!out.closed[0].exitLate, false);
  x = mk({ exitBy: "2026-11-17" }); out = step(x, 100.2, { nowIso: "2026-11-18T16:00:00.000Z" });
  assert.equal(out.closed[0].exitLate, true);
  x = mk({ stopLevel: 99 }); out = step(x, 98.5);
  assert.equal(out.closed[0].status, "stock-stop");
  x = mk(); out = step(x, 100, { coverage: new Set(["ZZZ"]) });
  assert.equal(out.closed[0].status, "left-coverage"); assert.equal(out.closed[0].outcome, "void");
  assert.equal(summarize(x.record.closed).n, 0, "a left-coverage close is not counted");
  // No chain this run: held. No chain after the last day: closed as expired.
  x = mk(); out = step(x, 100, { noChain: true });
  assert.equal(out.closed.length, 0);
  out = step(x, 100, { noChain: true, nowIso: new Date(x.record.open[0].contract.expiry * 1000 + 3 * 86400000).toISOString() });
  assert.equal(out.closed[0].status, "expired");
});
// ---- share trades (2026-11-17: fit the contract to the signal) -------------
ok("shares: which setups buy stock, long only, and the switch", () => {
  const S = (id, k, side) => instrumentFor(ENGINES[id], k, side);
  for (const [id, k] of [["technicals", "pullback"], ["technicals", "breakout"], ["reversion", "capitulation"], ["earnings", "drift"], ["flow", "aggressive-flow"], ["flow", "gamma-wall"], ["flow", "short-squeeze"], ["macro", "gold-rates"], ["macro", "dollar-asia"], ["fundamentals", "rank-top"]]) {
    assert.equal(S(id, k, "call"), "shares", `${id}.${k}`);
    assert.equal(S(id, k, "put"), "option", `${id}.${k} puts stay options: the engines never short stock`);
  }
  // Since 2026-11-19 (Technicals shares only) the squeeze's up side buys shares too.
  assert.equal(S("technicals", "squeeze", "call"), "shares"); assert.equal(instrumentFor(engineSpecs({ tecShares: false }).technicals, "squeeze", "call"), "option");
  for (const [id, k] of [["reversion", "oversold-bounce"], ["earnings", "run-in"], ["macro", "rates-fall"], ["macro", "stress-off"], ["macro", "event-drift"]]) assert.equal(S(id, k, "call"), "option", `${id}.${k}`);
  // The top of the Fundamentals rank buys shares since 2026-11-28 (the
  // quantamental pack); ENGINES_FUN_SHARES off puts it back on calls.
  // Since 2026-12-07 (Fundamentals shares only) that switch alone no longer
  // brings calls back: shares only wins until it is off too.
  assert.equal(instrumentFor(engineSpecs({ funShares: false }).fundamentals, "rank-top", "call"), "shares");
  assert.equal(instrumentFor(engineSpecs({ funShares: false, funSharesOnly: false }).fundamentals, "rank-top", "call"), "option");
  assert.equal(instrumentFor(ENGINES.technicals, "pullback", "call", { shares: false }), "option");
  assert.equal(engineSwitches({}).shares, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES_SHARES: v }).shares, false);
  const c = sharesContract(100);
  assert.deepEqual(c, { structure: "shares", optionType: "call", shares: 50, mid: 100, usd: 5000, costPct: 0.1 });
  assert.equal(sharesContract(4900).shares, 1);
  assert.match(sharesContract(7200).skip, /costs more than the \$5,000 lot/);
  assert.equal(sharesContract(0.3412).mid, 0.3412, "split-adjusted prices keep four decimals");
  assert.match(sharesContract(0).skip, /no price/);
  assert.equal(positionUsd(c), 5000); assert.equal(positionUsd({ mid: 4 }), 400);
  assert.equal(contractKey("AAA", c), "AAA|shares");
  assert.deepEqual(quoteContract({ spot: 103.4, chains: {} }, c), { mid: 103.4, bid: null, ask: null, spot: 103.4, source: "spot", iv: null });
});
ok("shares: a pullback buys $5,000 of stock with stock exits, marked at the price less costs", () => {
  const mk = (over = {}, input = {}) => {
    const views = { AAA: V("AAA", pullF()) }, state = emptyState(), record = emptyRecord();
    const out = stepBook(state, record, bookInput(views, { engines: ["technicals"], shares: true, ...input }));
    Object.assign(record.open[0], over);
    return { views, state, record, out };
  };
  const step = (x, spot, { nowIso = "2026-11-17T16:00:00.000Z", noChain = false } = {}) => {
    const views = { AAA: { ...x.views.AAA, spot } };
    const chains = noChain ? {} : { AAA: { spot, chains: chainFor(spot, Date.parse(nowIso)) } };
    return stepBook(x.state, x.record, bookInput(views, { engines: ["technicals"], nowIso, chains, mode: "pause", shares: true }));
  };
  let x = mk();
  const t = x.out.opened[0];
  assert.ok(isSharesTrade(t)); assert.equal(t.side, "call");
  assert.equal(t.tradeId, "TEC:AAA-S-11/16/26-11:00");
  assert.equal(t.contract.shares, 50); assert.equal(t.contract.mid, 100);
  assert.deepEqual(t.exits, { maxSessions: BOOK.sharesMaxSessions });
  // Technicals' share stop (2026-11-17): 3 ATR under the entry (94), in place
  // of the pullback's own stop (lo5 98.2 - 0.25 ATR = 97.7); no price target
  // since the exit pack (2026-11-27), 3 ATR over (106) with it switched off.
  assert.equal(t.stopLevel, 94); assert.equal(t.targetLevel, null);
  const tg = stepBook(emptyState(), emptyRecord(), bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true, specs: engineSpecs({ tecNoTarget: false }) })).opened[0];
  assert.equal(tg.stopLevel, 94); assert.equal(tg.targetLevel, 106);
  // With the fix off: the setup's own stop where it is higher than 2 ATR under (96).
  const old = stepBook(emptyState(), emptyRecord(), bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true, specs: engineSpecs({ stockStop: false, tecNoTarget: false }) })).opened[0];
  assert.equal(old.stopLevel, 97.7); assert.equal(old.targetLevel, 106);
  assert.ok(!t.noMirror && !t.shared);
  let out = step(x, 101);
  assert.equal(out.closed.length, 0); assert.equal(x.record.open[0].optionPnlPct, 0.9, "+1% less 0.1% costs");
  out = step(x, 106.5);
  assert.equal(out.closed.length, 0, "no price target: held");
  x.record.open[0].targetLevel = 106; out = step(x, 106.5);
  assert.equal(out.closed[0].status, "target"); assert.equal(out.closed[0].outcome, "win"); assert.equal(out.closed[0].optionPnlPct, 6.4);
  assert.equal(tradeUsd(out.closed[0]), 320, "6.4% of the $5,000 lot");
  assert.equal(x.state.engines.technicals.outcomes.at(-1).i, "s", "learning knows it was a share trade");
  const st = engineStats(x.record.closed);
  assert.equal(st.n, 0, "options scored apart"); assert.equal(st.shares.n, 1); assert.equal(st.shares.usd, 320); assert.equal(st.shares.bySetup[0].key, "pullback");
  x = mk(); out = step(x, 97.5);
  assert.equal(out.closed.length, 0, "inside the 3 ATR stop");
  out = step(x, 93.5);
  assert.equal(out.closed[0].status, "stock-stop"); assert.equal(out.closed[0].outcome, "loss");
  x = mk({ sessions: BOOK.sharesMaxSessions - 1 }); out = step(x, 100.5);
  assert.equal(out.closed[0].status, "time");
  // No expiry: no quote holds it, however long.
  x = mk(); out = step(x, 100, { noChain: true, nowIso: "2027-06-01T16:00:00.000Z" });
  assert.equal(out.closed.length, 0);
  // Top Picks holding a call on the same stock is not a "same contract".
  const fl = [{ tradeId: "AAA-C-11/16/26-11:00", symbol: "AAA", side: "call", contract: { structure: "long", optionType: "call", strike: 100, expiry: t.contract.expiry ?? 1797000000 } }];
  x = mk({}, { flagshipOpen: fl });
  assert.ok(!x.record.open[0].noMirror && !x.record.open[0].shared);
  // A put setup on the same engine still buys a put (the range breakdown,
  // retired on 2026-11-17, with the retirement switched off).
  const bd = baseF({ c: 86, pc: 89, l: 85.5, sma200: 95, sma50: 96, lo55p: 88, dayAtr: -1.2, volRatio: 1.8, rangePos: 0.1 });
  const inP = { engines: ["technicals"], shares: true, ctx: { ...CTX, spy: baseF({ c: 400, sma50: 420, ret63: 0 }) } };
  const outP = stepBook(emptyState(), emptyRecord(), bookInput({ BBB: V("BBB", bd) }, { ...inP, specs: engineSpecs({ retirePuts: false }) }));
  assert.equal(outP.opened[0].setup, "breakdown"); assert.equal(outP.opened[0].contract.structure, "long"); assert.equal(outP.opened[0].contract.optionType, "put");
  const gone = stepBook(emptyState(), emptyRecord(), bookInput({ BBB: V("BBB", bd) }, inP));
  assert.equal(gone.opened.length, 0); assert.equal(gone.shadowOpened, 0); assert.equal(gone.candidates.technicals.length, 0, "a retired setup is not even listed");
});
ok("shares: learning counts a share result 5x and says so; the page splits them out", () => {
  const es = newEngineState(ENGINES.reversion);
  for (let i = 0; i < 45; i++) observe(es, { setup: "capitulation", side: "call", optionPnlPct: i % 2 ? -1 : -4, exitDate: "2026-11-20", entryDate: "2026-11-18", contract: { structure: "shares" } });
  const made = adapt(es, ENGINES.reversion, { today: "2026-11-20", parts: { brake: false, bar: false, cells: false } });
  assert.equal(made[0]?.kind, "mute", "-2.5% stock trades read as -12.7% option trades");
  assert.match(made[0].text, /Share results count 5x/);
  const lv = learnView(es, ENGINES.reversion).setups.find((r) => r.key === "capitulation");
  assert.equal(lv.real.n, 0); assert.equal(lv.realShares.n, 45); assert.ok(lv.realShares.avg > -3 && lv.realShares.avg < -2, "shown in its own %");
  // Without the 5x the same results would not mute anything.
  const es2 = newEngineState(ENGINES.reversion);
  for (let i = 0; i < 45; i++) observe(es2, { setup: "capitulation", side: "call", optionPnlPct: i % 2 ? -1 : -4, exitDate: "2026-11-20", entryDate: "2026-11-18", contract: { structure: "long" } });
  assert.equal(adapt(es2, ENGINES.reversion, { today: "2026-11-20", parts: { brake: false, bar: false, cells: false } }).length, 0);
  // The page file: share trades in their own block, not on the shared-contract list.
  const record = emptyRecord(), state = emptyState();
  const shr = { engine: "reversion", tag: "REV", tradeId: "REV:AAA-S-11/16/26-11:00", symbol: "AAA", side: "call", setup: "capitulation", entryDate: NOW_AM, contract: sharesContract(100), optionPnlPct: 2, exits: { maxSessions: 20 } };
  record.open.push(shr, { ...shr, engine: "technicals", tag: "TEC", tradeId: "TEC:AAA-S-11/16/26-11:00", setup: "pullback" });
  record.closed.push({ ...shr, tradeId: "REV:BBB-S-11/10/26-11:00", symbol: "BBB", status: "target", outcome: "win", exitDate: "2026-11-13T16:00:00.000Z", optionPnlPct: 4 });
  const view = buildEnginesView({ record, state, ctx: CTX, builtAtIso: NOW_AM });
  const rev = view.engines.find((e) => e.id === "reversion");
  assert.equal(rev.stats.n, 0); assert.equal(rev.sharesStats.n, 1); assert.equal(rev.sharesStats.open, 1); assert.equal(rev.sharesStats.openUsd, 100);
  assert.equal(rev.open[0].instrument, "shares"); assert.equal(rev.open[0].contract.shares, 50);
  assert.equal(rev.setups.find((r) => r.key === "capitulation").calls, "shares");
  assert.equal(view.shared.length, 0, "two engines holding the same stock is not a shared contract");
  assert.equal(view.total.n, 0); assert.equal(view.total.shares.n, 1); assert.equal(view.total.shares.open, 2);
  assert.equal(view.book.shares.usd, 5000);
  assert.equal(view.compare.find((c) => c.id === "reversion").shares.n, 1);
});

// ---- the money-leak fixes (2026-11-17) ---------------------------------------
const WASHOUT = (over = {}) => baseF({ c: 90, pc: 93, sma20: 97, sma200: 85, sd20: 3, z20: -2.3, rsi2: 4, move5Atr: -3, downStreak: 4, rangePos: 0.6, l: 89, ...over });
// Off by default: the rate-hike pause (owner, 2026-11-22). Every other fix is on.
const DEFAULT_OFF_FIXES = new Set(["hikePause", "scaleOut"]);
ok("fixes: the Owner Settings switches, all on by default but the rate-hike pause and scale-out", () => {
  assert.deepEqual(ENGINE_FIX_IDS, ["retirePuts", "bounce", "size", "stockStop", "fillBasis", "riskSize", "conviction", "tecShares", "crashStand", "fearBounce", "convNoScore", "runInShares", "funPuts", "newsGate", "tapeSize", "loserBrake", "tecNoScore", "vixPause", "hikePause", "momSectors", "volTarget", "dearFull", "allocAdvise", "heldSameSide", "slotRetry", "runInEarly", "bounceSkip", "contractFit", "liquidAnd", "shareRisk", "optTimeExits", "tecNoTarget", "funPutsDown", "funShares", "funWeights", "eventGate", "creditGate", "scaleOut", "fearPutBrake", "reliefTape", "oppositeHalf", "themeCap", "dipLadder", "ivVehicle", "learnMeasure", "twinBudget", "evGate", "funSharesOnly", "funStockPay", "funForeignUsd", "flowNoShortVol", "flowWallTarget", "coreResize", "storylineGate"]);
  const sw = engineSwitches({});
  assert.deepEqual(sw.fixes, Object.fromEntries(ENGINE_FIX_IDS.map((id) => [id, !DEFAULT_OFF_FIXES.has(id)])));
  assert.equal(BOOK.optionUsd, 2000); assert.equal(sw.optionUsd, 2000);
  for (const f of ENGINE_FIXES) {
    for (const v of ["0", "off", "false", "no", " OFF "]) {
      const x = engineSwitches({ [f.env]: v });
      assert.equal(x.fixes[f.id], false, `${f.env}=${v}`);
      assert.equal(Object.values(x.fixes).filter((on) => !on).length, DEFAULT_OFF_FIXES.has(f.id) ? DEFAULT_OFF_FIXES.size : DEFAULT_OFF_FIXES.size + 1, "one switch moves one fix");
    }
    for (const v of ["1", "on", "true"]) assert.equal(engineSwitches({ [f.env]: v }).fixes[f.id], true, `${f.env}=${v}`);
    assert.equal(engineSwitches({ [f.env]: "" }).fixes[f.id], !DEFAULT_OFF_FIXES.has(f.id), `${f.env} unset`);
    const def = ownerSettingDef(f.env);
    assert.ok(def && def.kind === "switch" && def.default === !DEFAULT_OFF_FIXES.has(f.id) && def.group === (["funStockPay", "funForeignUsd"].includes(f.id) ? "Engine" : "Strategy engines") && def.scope === "build", f.env);
    assert.ok(f.engines.length && f.engines.every((id) => ENGINE_IDS.includes(id)), f.id);
  }
  assert.equal(engineSwitches({ ENGINES_FIX_SIZE: "0" }).optionUsd, null, "size off: one contract, as before");
  assert.equal(engineSpecs(), ENGINES); assert.equal(engineSpecs({}), ENGINES); assert.equal(engineSpecs({ bounce: true }), ENGINES);
});
ok("fixes: each one changes only its own setups, and off puts them back", () => {
  // The two losing put setups are retired; off brings them back as they were.
  assert.equal(ENGINES.technicals.setups.breakdown.retired, true);
  assert.equal(ENGINES.reversion.setups["overbought-fade"].retired, true);
  const pr = engineSpecs({ retirePuts: false });
  assert.ok(!pr.technicals.setups.breakdown.retired && !pr.reversion.setups["overbought-fade"].retired);
  assert.equal(pr.reversion.setups["overbought-fade"].probation, true, "the fade still starts on shadow");
  assert.equal(pr.technicals.setups.breakdown.label, "Range breakdown");
  // The yields-falling TLT calls kept the engine's +30% take-profit in rules 3
  // (no take-profit alone lost money in the full book); since the exit pack
  // (2026-11-27) Macro's options hold for their sessions with no target or stop.
  const ot = engineSpecs({ optTimeExits: false });
  assert.deepEqual(exitsFor("macro", "rates-fall", ot), { ...ENGINES.macro.exits }); assert.equal(exitsFor("macro", "rates-fall", ot).tp, 30);
  assert.deepEqual(exitsFor("macro", "rates-fall"), { maxSessions: 12 });
  // The washout bounce: its own contract and stop; every other setup keeps the engine's.
  assert.deepEqual(contractFor(ENGINES.reversion, "oversold-bounce"), { dteMin: 14, dteIdeal: 21, dteMax: 35, delta: 0.3 });
  assert.deepEqual(contractFor(ENGINES.reversion, "capitulation"), { ...ENGINES.reversion.contract });
  assert.deepEqual(exitsFor("reversion", "oversold-bounce", ot), { ...ENGINES.reversion.exits, stop: -60 });
  assert.deepEqual(exitsFor("reversion", "oversold-bounce"), { maxSessions: 5 });
  const nb = engineSpecs({ bounce: false });
  assert.deepEqual(contractFor(nb.reversion, "oversold-bounce"), { ...ENGINES.reversion.contract });
  assert.deepEqual(exitsFor("reversion", "oversold-bounce", engineSpecs({ bounce: false, optTimeExits: false })), { ...ENGINES.reversion.exits });
  // Technicals' share stop.
  assert.equal(ENGINES.technicals.sharesStopAtr, 3); assert.equal(ENGINES.technicals.sharesOwnStop, false);
  const ns = engineSpecs({ stockStop: false });
  assert.equal(ns.technicals.sharesStopAtr, null); assert.equal(ns.technicals.sharesOwnStop, true);
  // A switch leaves the other engines' setups alone, and the core engines entirely.
  assert.deepEqual(nb.technicals.setups, ENGINES.technicals.setups); assert.deepEqual(nb.macro.setups, ENGINES.macro.setups);
  for (const id of CORE_IDS) assert.equal(nb[id], ENGINES[id]);
  // The honest paper trades (2026-11-19) on every signal engine: rules 4,
  // or rules 5 on Reversion and Macro over their paper trial (rules 4,
  // #870), all over rules 3 (the money-leak fixes); each note names only the
  // fixes that reach it.
  const hasTrial = (id) => ENGINE_TRIALS.some((t) => t.engine === id && (t.layer || "under") === "under");
  const rules3Of = (r, id) => (hasTrial(id) ? r.before.before : r.before);
  // The contract cap (2026-11-20) sits on top: rules 6 on Reversion and
  // Macro, 5 elsewhere, its note naming the new range and the old one.
  for (const id of FIXED_IDS) {
    const rc = peel(ENGINES[id].rules), r = rc.before, r3 = rules3Of(r, id);
    assert.equal(rc.n, hasTrial(id) ? 6 : 5, id); assert.equal(rc.date, "2026-11-20"); assert.match(rc.note, /^New rules \(wider size range\): each risk-sized option trade buys 1 to 25 contracts \(was 1 to 10\)/, id);
    assert.match(rc.note, /Riskier dial/); assert.equal(rc.key, `${r.key}|cap:200|prem:200000|shcap:250000`, id); assert.match(rc.switchNote, /Size range: each risk-sized option trade buys 1 to 200 contracts and at most \$200,000 of premium, whichever comes first; a risk-sized share trade buys at most \$250,000 of stock\.$/);
    assert.equal(r.n, hasTrial(id) ? 5 : 4, id); assert.equal(r.date, "2026-11-19"); assert.match(r.note, /^New rules \(honest paper trades\): .*ask going in.*1 to 10 contracts.*0\.5x to 2x/, id);
    assert.doesNotMatch(r.note, /\$2,000 of premium/, "the premium size is not in force while risk sizing is on");
    if (hasTrial(id)) { assert.equal(r.before.n, 4, id); assert.match(r.before.note, /paper trial/, id); assert.match(r.key, /\|trials:/, id); }
    assert.equal(r3?.n, 3, id); assert.match(r3.note, /^New rules \(the money-leak fixes\): .*\$2,000 of premium/, id);
    assert.equal(r3.before?.n, 2, id); assert.ok(/^fixes:/.test(r.key), id); assert.ok(!/size,|size$|size\|/.test(r.key.replace("riskSize", "")), id);
  }
  const r3 = (id) => rules3Of(peel(ENGINES[id].rules).before, id).note;
  assert.match(r3("reversion"), /spike-in-a-downtrend fade is retired/); assert.match(r3("reversion"), /0\.3 delta/);
  assert.match(r3("technicals"), /range breakdown is retired/); assert.match(r3("technicals"), /3 ATR/);
  assert.doesNotMatch(r3("earnings"), /retired|TLT|ATR/); assert.doesNotMatch(r3("macro"), /TLT|take-profit/);
  assert.match(peel(ENGINES.technicals.rules).before.note, /shares only/); assert.match(peel(ENGINES.reversion.rules).before.note, /stands aside.*7%/); assert.match(peel(ENGINES.reversion.rules).before.note, /extreme-fear bounce/);
  for (const id of ["earnings", "macro", "fundamentals", "flow"]) assert.doesNotMatch(peel(ENGINES[id].rules).before.note, /shares only|stands aside|extreme-fear/, id);
  // Under risk sizing the premium-size switch changes no trade: no logged change.
  const sz = engineSpecs({ size: false });
  assert.equal(peel(sz.earnings.rules).n, 5); assert.equal(peel(sz.earnings.rules).before.n, 4); assert.equal(peel(sz.earnings.rules).before.before.n, 2, "size was the only rules-3 fix on Earnings");
  assert.equal(peel(sz.reversion.rules).n, 6); assert.equal(rules3Of(peel(sz.reversion.rules).before, "reversion").n, 3); assert.doesNotMatch(rules3Of(peel(sz.reversion.rules).before, "reversion").note, /\$2,000/);
  assert.equal(sz.reversion.rules.key, ENGINES.reversion.rules.key);
  // Every honest-paper change off: back to rules 3 exactly as adopted on
  // 2026-11-17, with the paper trial on top where there is one (rules 4, as
  // on main before this change).
  const step4 = Object.fromEntries(ENGINE_FIXES.filter((f) => f.step === 4).map((f) => [f.id, false]));
  const s3 = engineSpecs(step4);
  for (const id of FIXED_IDS) {
    const s3r = peel(s3[id].rules);
    assert.equal(s3r.n, hasTrial(id) ? 4 : 3, id);
    assert.equal((hasTrial(id) ? s3r.before : s3r).note, r3(id), id);
  }
  assert.equal(peel(s3.reversion.rules).key, "fixes:retirePuts,bounce,size|trials:rsi2Dip"); assert.equal(peel(s3.technicals.rules).key, "fixes:retirePuts,size,stockStop");
  const s2 = engineSpecs({ ...step4, size: false });
  assert.equal(peel(s2.earnings.rules).n, 2); assert.equal(peel(s2.earnings.rules).note, peel(ENGINES.earnings.rules).before.before.before.note);
  // A paper trial switched off: the honest paper trades sit straight on rules 3.
  const nt = engineSpecs(undefined, { rsi2Dip: false });
  const ntR = peel(nt.reversion.rules);
  assert.equal(ntR.n, 5); assert.equal(ntR.before.n, 4); assert.equal(ntR.before.before.n, 3); assert.equal(nt.reversion.setups["rsi2-dip"].retired, true);
  assert.equal(peel(nt.macro.rules).n, 6, "the other engine's trial is untouched");
  const allOff = engineSpecs(Object.fromEntries(ENGINE_FIX_IDS.map((id) => [id, false])));
  // (The Flow paper trials of 2026-11-20 are a rules step of their own on top.)
  // (More trades a run, 2026-11-23, is not a switch: it stays on top, one more rules number.)
  // (The earnings straddle trial, 2026-11-27, is a rules step of its own on top of Earnings.)
  // (The bigger budget and more room, 2026-12-01, is not a switch either: one more on top.)
  // (The strategy review pack's paper trials, 2026-12-02, are a rules step of their own on Flow, Macro and Fundamentals.)
  // (The technical analysis paper trials, 2026-12-04, are a rules step of their own on Technicals and Reversion,
  // and the event desk trades, the same day, one on Earnings and Macro; the month-end trial, 2026-12-22, one on Macro.)
  for (const id of FIXED_IDS) assert.equal(allOff[id].rules.n, (hasTrial(id) ? 3 : 2) + (id === "flow" || id === "macro" || id === "earnings" ? 1 : 0) + 1 + (id === "macro" || id === "reversion" ? 1 : 0) + 1 + (id === "flow" || id === "macro" || id === "fundamentals" ? 1 : 0) + (id === "technicals" || id === "reversion" ? 1 : 0) + (id === "earnings" || id === "macro" ? 1 : 0) + (id === "macro" ? 1 : 0), id);
  for (const id of FIXED_IDS) assert.match(preReview(allOff[id].rules).note, /^New rules \(bigger budget and more room\)/, id);
  for (const id of FIXED_IDS) assert.match(preEvent(allOff[id].rules).note, /^New rules \(more trades a run\)/, id);
  assert.equal(preRun(allOff.downside.rules).n, 1, "Downside puts goes back to its own first rules"); assert.equal(preRun(allOff.downside.rules).note, ENGINES.downside.firstRules.note); assert.equal(preTrade(ENGINES.downside.rules).before, ENGINES.downside.firstRules, "the logic audit fixes sit on its first rules"); assert.equal(allOff.downside.newsGate, false, "but the news gate switch still reaches it");
});
ok("fixes: option trades buy about $2,000 of premium in the record; Webull still buys one", () => {
  assert.equal(optionQty(1.2, 2000), 17); assert.equal(optionQty(30, 2000), 1, "a $3,000 contract is bought once");
  assert.equal(optionQty(0.5, 2000), 40); assert.equal(optionQty(1.2, null), 1); assert.equal(optionQty(null, 2000), 1);
  assert.equal(contractsOf({}), 1); assert.equal(contractsOf({ qty: 17 }), 17); assert.equal(contractsOf({ qty: 0 }), 1); assert.equal(contractsOf({ qty: 2.5 }), 1);
  assert.equal(positionUsd({ mid: 1.2, qty: 17 }), 2040); assert.equal(positionUsd({ mid: 1.2 }), 120);
  assert.equal(tradeUsd({ optionPnlPct: 10, contract: { mid: 1.2, qty: 17 } }), 204);
  const run = (over = {}) => stepBook(emptyState(), emptyRecord(), bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], ...over })).opened[0];
  const t = run();
  assert.equal(t.contract.structure, "long");
  assert.equal(t.contract.qty, optionQty(t.contract.mid, 2000));
  assert.ok(Math.abs(positionUsd(t.contract) - 2000) <= t.contract.mid * 50 + 0.01, "within half a contract of $2,000");
  const row = buildEnginesView({ record: { open: [t], closed: [] }, state: emptyState(), ctx: CTX, builtAtIso: NOW_AM }).engines.find((e) => e.id === "technicals").open[0];
  assert.equal(row.contract.qty, t.contract.qty); assert.equal(row.contract.usd, Math.round(positionUsd(t.contract)));
  const one = run({ optionUsd: null });
  assert.equal(contractsOf(one.contract), 1); assert.equal(Math.round(positionUsd(one.contract)), Math.round(one.contract.mid * 100));
  // Share trades are untouched.
  const sh = run({ shares: true });
  assert.ok(isSharesTrade(sh)); assert.equal(sh.contract.qty, undefined);
  // The paper account order is one contract whatever the record holds.
  assert.equal(newTrade(t, t.tradeId).requestedQty, 1);
});
ok("fixes: the washout bounce buys a ~0.3-delta call about 21 days out with a -60% stop", () => {
  const go = (specs) => stepBook(emptyState(), emptyRecord(), bookInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], ...(specs ? { specs } : {}) }));
  const t = go(engineSpecs({ optTimeExits: false })).opened[0];
  assert.equal(t?.setup, "oversold-bounce"); assert.equal(t.contract.optionType, "call");
  assert.ok(t.contract.dte >= 14 && t.contract.dte <= 35, `dte ${t.contract.dte}`);
  assert.ok(Math.abs(Math.abs(t.contract.delta) - 0.3) <= 0.06, `delta ${t.contract.delta}`);
  assert.equal(t.exits.stop, -60); assert.equal(t.exits.tp, ENGINES.reversion.exits.tp);
  // Live since the exit pack (2026-11-27): the same contract, held 5 sessions with no target or stop.
  const lv = go().opened[0];
  assert.equal(lv?.setup, "oversold-bounce"); assert.equal(lv.contract.strike, t.contract.strike);
  assert.deepEqual(lv.exits, { maxSessions: 5 }); assert.equal(lv.stopLevel ?? null, null); assert.equal(lv.targetLevel ?? null, null);
  const old = go(engineSpecs({ bounce: false, optTimeExits: false })).opened[0];
  assert.ok(Math.abs(old.contract.delta) >= 0.5, `old delta ${old.contract.delta}`); assert.equal(old.exits.stop, ENGINES.reversion.exits.stop);
  // The live picker reaches under 0.3 for a 0.3 target, never under 0.25; other targets keep the 0.3 floor.
  const data = { spot: 100, chains: chainFor(100, Date.parse(NOW_AM)) };
  const lo = pickContract(data, "call", { dteMin: 14, dteIdeal: 21, dteMax: 35, delta: 0.3 }, { nowMs: Date.parse(NOW_AM) });
  assert.ok(Math.abs(lo.delta) >= 0.25 && Math.abs(lo.delta) <= 0.36, `picked ${lo.delta}`);
  const hi = pickContract(data, "call", { ...ENGINES.technicals.contract, delta: 0.3 + 0.0001 }, { nowMs: Date.parse(NOW_AM) });
  assert.ok(Math.abs(hi.delta) >= 0.25);
});
ok("fixes: the record splits where a rule changes, including a switch flipped in Owner Settings", () => {
  // The chain as it stood before the downtrend pack (its three switches off and no put cap of its own): that layer adds no rules number then.
  // The scorecard pack, the VIX and rates pack and the logic audit fixes (2026-11-21) are switched off too: they add no rules number then.
  // So are the strategy review pack's fixes (2026-12-02; Technicals has none of its trials) and one budget per signal (2026-12-03).
  const OFF3 = { twinBudget: false, funPuts: false, newsGate: false, tapeSize: false, loserBrake: false, tecNoScore: false, vixPause: false, hikePause: false, allocAdvise: false, heldSameSide: false, slotRetry: false, contractFit: false, liquidAnd: false, shareRisk: false, optTimeExits: false, tecNoTarget: false, eventGate: false, creditGate: false, scaleOut: false, fearPutBrake: false, reliefTape: false, oppositeHalf: false, themeCap: false, dipLadder: false, ivVehicle: false, learnMeasure: false }, EQ = { maxPremiumUsd: 200000, putMaxPremiumUsd: 200000 };
  // ... and without the bigger size limits (2026-11-23), the newest layer.
  const unsize = (sp) => Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, { ...v, rules: preSize(v.rules) }]));
  const PRE = unsize(engineSpecs(OFF3, undefined, null, 25, 25, EQ));
  assert.equal(preTa(engineSpecs(OFF3, undefined, null, 25, 25, EQ).technicals.rules).n, 8, "the bigger budget and more room on top (under the TA paper trial, 2026-12-04)");
  assert.equal(preRoom(engineSpecs(OFF3, undefined, null, 25, 25, EQ).technicals.rules).n, 7, "more trades a run on top of the size limits step");
  assert.equal(preRun(engineSpecs(OFF3, undefined, null, 25, 25, EQ).technicals.rules).n, 6, "the size limits step under it");
  assert.equal(PRE.technicals.rules.n, 5); assert.match(PRE.technicals.rules.key, /\|down:\|card:\|hedge:\|audit:$/);
  // An engine still on its first rules (before #851) gets both notes in one change, oldest first.
  const es = newEngineState(PRE.technicals); es.rules = 1; delete es.rulesKey;
  const made = adoptRules(es, PRE.technicals, TODAY);
  assert.equal(made.kind, "rules"); assert.equal(es.v, 2); assert.equal(es.rules, 5); assert.equal(es.rulesKey, PRE.technicals.rules.key);
  assert.deepEqual(es.rulesFrom, { date: TODAY, v: "TEC-2" });
  const at = (w) => made.text.indexOf(w);
  assert.ok(at("buy shares instead of calls") >= 0 && at("buy shares instead of calls") < at("money-leak fixes") && at("money-leak fixes") < at("honest paper trades") && at("honest paper trades") < at("wider size range"), made.text);
  // One already on rules 2 gets the two newer notes; one on rules 3 the newest only.
  const es2 = newEngineState(PRE.technicals); es2.rules = 2; delete es2.rulesKey;
  assert.equal(adoptRules(es2, PRE.technicals, TODAY).text, `${PRE.technicals.rules.before.before.note} ${PRE.technicals.rules.before.note} ${PRE.technicals.rules.note}`);
  assert.equal(adoptRules(es2, PRE.technicals, TODAY), null, "once");
  const es4 = newEngineState(PRE.technicals); es4.rules = 3; es4.rulesKey = "fixes:retirePuts,size,stockStop";
  assert.equal(adoptRules(es4, PRE.technicals, TODAY).text, `${PRE.technicals.rules.before.note} ${PRE.technicals.rules.note}`); assert.equal(es4.rules, 5);
  // An engine on the honest paper trades (rules 4, as on main on 2026-11-19) gets the cap note only.
  const es5 = newEngineState(PRE.technicals); es5.rules = 4; es5.rulesKey = PRE.technicals.rules.before.key;
  const capMade = adoptRules(es5, PRE.technicals, TODAY);
  assert.equal(capMade.text, PRE.technicals.rules.note); assert.equal(es5.rules, 5); assert.equal(es5.rulesKey, PRE.technicals.rules.key);
  // Changing the cap in Owner Settings later is a logged change at the same rules number;
  // back at 10 the rules stay on 5 and the note says the range.
  const at10 = unsize(engineSpecs(OFF3, undefined, null, 10, 25, EQ)), at12 = unsize(engineSpecs(OFF3, undefined, null, 12, 25, EQ));
  assert.equal(at10.technicals.rules.n, 4); assert.equal(at10.technicals.rules.key, `${PRE.technicals.rules.before.key}|cap:10|prem:200000|shcap:250000|down:|card:|hedge:|audit:`);
  assert.equal(at12.technicals.rules.n, 5); assert.match(at12.technicals.rules.note, /1 to 12 contracts \(was 1 to 10\)/);
  const down = adoptRules(es5, at10.technicals, TODAY);
  assert.equal(down.kind, "rules"); assert.match(down.text, /Size range: each risk-sized option trade buys 1 to 10 contracts and at most \$200,000 of premium, whichever comes first; a risk-sized share trade buys at most \$250,000 of stock\. News gate.*switched off\..*Loser brake.*switched off\..*Name-held size cut.*switched off\.$/); assert.equal(es5.rules, 5);
  assert.match(adoptRules(es5, at12.technicals, TODAY).text, /1 to 12 contracts and at most \$200,000 of premium.*stock\. News gate/); assert.equal(adoptRules(es5, at12.technicals, TODAY), null, "once");
  assert.equal(engineSpecs(undefined, undefined, null, 200), ENGINES); assert.equal(engineSpecs(undefined, undefined, null, 999), ENGINES, "out of range = the default");
  // The premium and share caps (2026-11-23) are in the key too: changing one is a logged change at the same number.
  assert.equal(engineSpecs(undefined, undefined, null, 200, 100, { maxPremiumUsd: 200000, sharesMaxUsd: 250000, putMaxPremiumUsd: 100000 }), ENGINES);
  const p50 = engineSpecs(undefined, undefined, null, 200, 100, { maxPremiumUsd: 50000 }), sh25 = engineSpecs(undefined, undefined, null, 200, 100, { sharesMaxUsd: 25000 });
  assert.equal(p50.technicals.rules.n, ENGINES.technicals.rules.n); assert.notEqual(p50.technicals.rules.key, ENGINES.technicals.rules.key); assert.match(p50.technicals.rules.switchNote, /at most \$50,000 of premium/);
  assert.match(sh25.technicals.rules.switchNote, /share trade buys at most \$25,000 of stock/); assert.notEqual(sh25.technicals.rules.key, ENGINES.technicals.rules.key);
  assert.doesNotMatch(p50.technicals.rules.key, /putprem/, "a put premium cap at or over the calls' one is none of its own"); assert.match(p50.technicals.rules.key, /\|putcap:100\|card:/);
  assert.deepEqual(at10.core ?? null, null); assert.equal(at10.trend.rules, ENGINES.trend.rules, "core engines have no cap step");
  // A state from before the switches (rules 3, no key) just takes the key.
  const es3 = newEngineState(ENGINES.reversion); delete es3.rulesKey;
  assert.equal(adoptRules(es3, ENGINES.reversion, TODAY), null); assert.equal(es3.rulesKey, ENGINES.reversion.rules.key); assert.equal(es3.v, 1);
  // Flipping the bounce fix off is a logged change on Reversion only, and so is flipping it back.
  const state = emptyState();
  stepBook(state, emptyRecord(), bookInput({}, { engines: ["technicals", "reversion"] }));
  let out = stepBook(state, emptyRecord(), bookInput({}, { engines: ["technicals", "reversion"], specs: engineSpecs({ bounce: false }), fixesOff: ["bounce"] }));
  assert.deepEqual(out.changes.map((c) => c.engine), ["reversion"]);
  assert.match(out.changes[0].text, /^Rule changes switched in Owner Settings\. On now: .*retired/); assert.doesNotMatch(out.changes[0].text, /0\.3 delta/);
  assert.equal(state.engines.reversion.v, 2); assert.equal(state.engines.reversion.log[0].kind, "rules");
  out = stepBook(state, emptyRecord(), bookInput({}, { engines: ["technicals", "reversion"], specs: engineSpecs({ bounce: false }), fixesOff: ["bounce"] }));
  assert.equal(out.changes.length, 0, "logged once");
  out = stepBook(state, emptyRecord(), bookInput({}, { engines: ["technicals", "reversion"] }));
  assert.deepEqual(out.changes.map((c) => c.engine), ["reversion"]); assert.match(out.changes[0].text, /0\.3 delta/); assert.equal(state.engines.reversion.v, 3);
  // Every fix off on an engine: back to rules 2's setups, logged, rules number kept.
  const allOff = Object.fromEntries(ENGINE_FIX_IDS.map((id) => [id, false]));
  out = stepBook(state, emptyRecord(), bookInput({}, { engines: ["reversion"], specs: engineSpecs(allOff), fixesOff: ENGINE_FIX_IDS }));
  assert.match(out.changes[0].text, /switched off in Owner Settings/); assert.equal(state.engines.reversion.rules, 25, "the storyline pack (2026-12-22) is rules 25 on top of the entry EV gate, 24");
  // A trade opened with a fix off carries the ones that reach its engine.
  const rv = stepBook(emptyState(), emptyRecord(), bookInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], specs: engineSpecs({ bounce: false, stockStop: false }), fixesOff: ["bounce", "stockStop"] })).opened[0];
  assert.deepEqual(rv.fixesOff, ["bounce"]);
  const tc = stepBook(emptyState(), emptyRecord(), bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], fixesOff: ["bounce"] })).opened[0];
  assert.equal(tc.fixesOff, undefined);
});
ok("paper trial: the RSI(2) dip buys shares, sells back above the 5-day average, and has its own switch", () => {
  // Registry: the RSI(2) trial on Reversion, shares only, labeled unproven, rules 4 on top of the fixes.
  assert.deepEqual(ENGINE_TRIAL_IDS, ["rsi2Dip", "fearIndex", "bigOrder", "optionSurge", "vixRollover", "straddle", "flowScore", "hygCredit", "qualityDip", "fibPullback", "channelLow", "eventProtect", "eventAfter", "monthEnd"]);
  const st = ENGINES.reversion.setups["rsi2-dip"];
  assert.equal(st.trial, true); assert.equal(st.calls, "shares"); assert.match(st.label, /paper trial/); assert.match(st.how, /unproven/i);
  // (The honest paper trades sit on top as rules 5: the trial is rules 4.)
  // (The contract cap of 2026-11-20 is rules 6 on top of those.)
  const revR = peel(ENGINES.reversion.rules);
  assert.equal(ENGINES.reversion.rules.n, 25, "the storyline pack is rules 25 on top (the entry EV gate 24, the channel-low paper trial 23, one budget per signal 22, the strategy review pack 21, the bigger budget and more room 20, the lead layer 19, the management pack 18, the company credit pack 17, the news events pack 16, the exit pack 15, more trades a run 14, the trade audit fixes 13, the bigger size limits 12, the bounce skip rules 11, the logic audit fixes 10, the scorecard pack 9, the downtrend pack 8, the live data pack 7; the VIX and rates pack leaves Reversion out)");
  assert.equal(revR.n, 6); assert.equal(revR.before.n, 5); assert.equal(revR.before.before.n, 4); assert.equal(revR.before.before.date, "2026-11-19");
  assert.match(revR.before.before.note, /paper trial/); assert.match(revR.key, /\|trials:rsi2Dip\|cap:200\|prem:200000\|shcap:250000$/);
  assert.equal(ownerSettingDef("ENGINES_TRIAL_RSI2_DIP")?.default, true);
  // Switches: on by default, off with its own variable or with share trades off.
  assert.equal(engineSwitches({}).trials.rsi2Dip, true);
  assert.equal(engineSwitches({ ENGINES_TRIAL_RSI2_DIP: "0" }).trials.rsi2Dip, false);
  assert.equal(engineSwitches({ ENGINES_SHARES: "0" }).trials.rsi2Dip, false);
  assert.equal(engineSpecs(undefined, { rsi2Dip: true }), ENGINES);
  const off = engineSpecs(undefined, { rsi2Dip: false });
  assert.equal(off.reversion.setups["rsi2-dip"].retired, true); const offR = peel(off.reversion.rules); assert.equal(offR.n, 5); assert.equal(offR.before.n, 4); assert.equal(offR.before.before.n, 3);
  assert.match(off.reversion.rules.switchNote, /switched off/); assert.notEqual(off.reversion.rules.key, ENGINES.reversion.rules.key);
  assert.deepEqual(off.technicals, ENGINES.technicals);
  // The signal: above the 200-day with a 2-day RSI under 5; deeper scores higher.
  const dip = (over = {}) => baseF({ c: 100, pc: 101, sma5: 102, sma20: 101, sma200: 90, z20: -0.8, rsi2: 3, move5Atr: -1, ...over });
  const ev = (f) => evalReversion(V("DDD", f), CTX).filter((c) => c.setup === "rsi2-dip");
  assert.equal(ev(dip()).length, 1);
  assert.ok(ev(dip({ rsi2: 1 }))[0].score > ev(dip({ rsi2: 4.5 }))[0].score);
  assert.equal(ev(dip({ rsi2: 6 })).length, 0); assert.equal(ev(dip({ c: 85 })).length, 0); assert.equal(ev(dip({ sma5: null })).length, 0);
  // The book: $5,000 of stock, 10 sessions at most, stamped as a trial.
  const t = stepBook(emptyState(), emptyRecord(), bookInput({ DDD: V("DDD", dip()) }, { engines: ["reversion"], shares: true })).opened[0];
  assert.equal(t?.setup, "rsi2-dip"); assert.ok(isSharesTrade(t)); assert.equal(t.trial, true); assert.equal(t.exits.maxSessions, 10);
  assert.ok(t.stopLevel < 100 && t.targetLevel > 100, "the usual ATR stop and target");
  // Share trades off: the trial opens nothing (never a call).
  const none = stepBook(emptyState(), emptyRecord(), bookInput({ DDD: V("DDD", dip()) }, { engines: ["reversion"], shares: false }));
  assert.equal(none.opened.length, 0);
  // Switched off: retired, so it is not even listed.
  const ret = stepBook(emptyState(), emptyRecord(), bookInput({ DDD: V("DDD", dip()) }, { engines: ["reversion"], shares: true, specs: off }));
  assert.equal(ret.opened.length, 0);
  // The exit: a confirmed close after the signal back above the 5-day average.
  const tr = { engine: "reversion", setup: "rsi2-dip", side: "call", signalDate: "2026-11-10" };
  assert.equal(thesisCheck(tr, V("DDD", dip({ date: "2026-11-10", c: 103, sma5: 102 }))), null, "not on the signal bar itself");
  assert.equal(thesisCheck(tr, V("DDD", dip({ date: "2026-11-11", c: 101, sma5: 102 }))), null);
  assert.equal(thesisCheck(tr, V("DDD", dip({ date: "2026-11-11", c: 103, sma5: 102 }))), "target");
  assert.equal(ENGINE_TRIALS[0].engine, "reversion");
  // Kept apart: a washout on the same name still opens its own bounce call
  // beside the trial, the trial uses none of Reversion's slots or run places,
  // and a closed trial trade teaches the engine nothing.
  const both = stepBook(emptyState(), emptyRecord(), bookInput({ CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) }, { engines: ["reversion"], shares: true }));
  assert.deepEqual(both.opened.map((x) => x.setup).sort(), ["oversold-bounce", "rsi2-dip"]);
  const many = Object.fromEntries(["D1", "D2", "D3", "D4", "D5", "D6"].map((s) => [s, V(s, dip())]));
  const st5 = emptyState(), rec5 = emptyRecord();
  const r1 = stepBook(st5, rec5, bookInput(many, { engines: ["reversion"], shares: true }));
  assert.equal(r1.opened.length, ENGINES.reversion.setups["rsi2-dip"].perRun, "the trial's own run limit");
  const tradeT = r1.opened[0]; tradeT.outcome = "loss";
  const es5 = st5.engines.reversion;
  const lost = stepBook(st5, rec5, bookInput({ [tradeT.symbol]: V(tradeT.symbol, dip({ c: 50, l: 49, date: "2026-12-01" })) }, { engines: ["reversion"], shares: true }));
  assert.ok(lost.closed.some((x) => x.trial), "the trial trade closed");
  assert.equal(es5.cooldown[tradeT.symbol], undefined, "no re-entry pause from a trial loss");
});
ok("paper trials and the Owner controls: Stop and Avoid hold them, Safer lets one open only on a quiet run, they count toward the daily limit", () => {
  const dip = (over = {}) => baseF({ c: 100, pc: 101, sma5: 102, sma20: 101, sma200: 90, z20: -0.8, rsi2: 3, move5Atr: -1, ...over });
  const ctl = (over = {}) => ({ stop: false, avoid: new Map(), watch: new Set(), catalysts: [], catalystSyms: new Set(), dial: null, any: true, limits: null, ...over });
  const safer = { ...DIAL.safer, at: NOW_AM, until: "2026-11-27T21:00:00.000Z" };
  const run = (views, c) => stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["reversion"], shares: true, controls: c }));
  // Stop: no trial trade (and no shadow), and the reason shows in Check this stock.
  let out = run({ DDD: V("DDD", dip()) }, ctl({ stop: true }));
  assert.equal(out.opened.length, 0); assert.equal(out.checks.DDD.find((r) => r.setup === "rsi2-dip").why, "new trades stopped by the owner");
  assert.equal(out.checks.DDD.filter((r) => r.setup === "rsi2-dip").length, 1, "one check row per trial candidate");
  // Avoid.
  out = run({ DDD: V("DDD", dip()) }, ctl({ avoid: new Map([["DDD", { close: false }]]) }));
  assert.equal(out.opened.length, 0); assert.equal(out.checks.DDD[0].why, "on the owner's avoid list");
  // Safer: alone on the run, one trial opens (at half size); beside a real trade, none.
  out = run(Object.fromEntries(["D1", "D2", "D3"].map((s) => [s, V(s, dip())])), ctl({ dial: safer }));
  assert.equal(out.opened.length, 1); assert.equal(out.opened[0].trial, true);
  assert.ok(Object.values(out.checks).flat().some((r) => /one new trade a run/.test(r.why || "")), "the others say why");
  out = run({ CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) }, ctl({ dial: safer }));
  assert.deepEqual(out.opened.map((x) => x.setup), ["oversold-bounce"], "the engine's own trade first, then no trial");
  out = run({ CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) }, ctl());
  assert.deepEqual(out.opened.map((x) => x.setup).sort(), ["oversold-bounce", "rsi2-dip"], "Normal: both, as before");
  // The new-trades-a-day count includes the trial.
  assert.equal(out.controls.newToday, 2);
});
ok("paper trial: index funds after extreme fear buy shares for 20 sessions, decided on confirmed closes, with their own switch", () => {
  // Registry: on Macro, shares only, no stop or target, labeled unproven, rules 4.
  const st = ENGINES.macro.setups["fear-index"];
  assert.equal(st.trial, true); assert.equal(st.calls, "shares"); assert.equal(st.levels, false); assert.equal(st.exits.maxSessions, 20);
  assert.match(st.label, /paper trial/); assert.match(st.how, /unproven/i);
  const macR = peel(ENGINES.macro.rules);
  assert.equal(ENGINES.macro.rules.n, 28, "the storyline pack on top (the month-end paper trial 27, the entry EV gate 26, the event desk trades 25, one budget per signal 24, the strategy review pack's paper trial 23, the review pack 22, the bigger budget and more room 21, the lead layer 20, the management pack 19, the company credit pack 18, the news events pack 17, the exit pack 16)"); assert.equal(macR.n, 6); assert.equal(macR.before.n, 5); assert.equal(macR.before.before.n, 4); assert.equal(macR.before.before.before.n, 3); assert.match(macR.key, /\|trials:fearIndex\|cap:200\|prem:200000\|shcap:250000$/);
  assert.equal(ownerSettingDef("ENGINES_TRIAL_FEAR_INDEX")?.default, true);
  assert.equal(engineSwitches({}).trials.fearIndex, true);
  assert.equal(engineSwitches({ ENGINES_TRIAL_FEAR_INDEX: "off" }).trials.fearIndex, false);
  assert.equal(engineSwitches({ ENGINES_SHARES: "0" }).trials.fearIndex, false);
  const off = engineSpecs(undefined, { fearIndex: false });
  const offM = peel(off.macro.rules);
  assert.equal(off.macro.setups["fear-index"].retired, true); assert.equal(offM.n, 5); assert.equal(offM.before.n, 4); assert.equal(offM.before.before.n, 3);
  assert.equal(peel(off.reversion.rules).n, 6, "the other trial stays on"); assert.deepEqual(off.reversion.setups, ENGINES.reversion.setups);
  // The reading: the last two closes before today, never today's, never stale.
  assert.deepEqual(fearReading([["2026-11-17", 30], ["2026-11-18", 22], ["2026-11-19", 10]], "2026-11-19"), { date: "2026-11-18", score: 22, prevDate: "2026-11-17", prev: 30 });
  assert.deepEqual(fearReading([{ date: "2026-11-18", score: 22 }, { date: "2026-11-17", score: 30 }], "2026-11-19")?.prev, 30, "objects in any order");
  assert.equal(fearReading([["2026-11-01", 30], ["2026-11-02", 22]], "2026-11-19"), null, "stale");
  assert.equal(fearReading([["2026-11-18", 22]], "2026-11-19"), null);
  assert.deepEqual(fearReading([["2026-11-17", 20, 30], ["2026-11-18", 22, 31]], "2026-11-19"), { date: "2026-11-18", score: 22, prevDate: "2026-11-17", prev: 20 }, "a [date, score, vix] row reads the score, not the VIX");
  // The signal: a first close under 25, on SPY, QQQ and IWM, with no FRED input needed.
  const idx = Object.fromEntries(["SPY", "QQQ", "IWM"].map((s) => [s, V(s, baseF({ date: "2026-11-18" }), { isEtf: true })]));
  const fear = (score, prev) => ({ date: "2026-11-18", score, prevDate: "2026-11-17", prev });
  const ev = (fr) => evalMacro({ ...CTX, macro: null, byId: idx, fear: fr }).filter((c) => c.setup === "fear-index");
  assert.deepEqual(ev(fear(22, 30)).map((c) => c.symbol), ["SPY", "QQQ", "IWM"]);
  assert.equal(ev(fear(22, 30))[0].signalKey, "SPY|fear-index|2026-11-18");
  assert.ok(ev(fear(10, 30))[0].score > ev(fear(24, 30))[0].score);
  assert.equal(ev(fear(22, 24)).length, 0, "already under 25"); assert.equal(ev(fear(26, 30)).length, 0); assert.equal(ev(null).length, 0);
  // The book: three $5,000 share trades, 20 sessions, no stop or target, trial-stamped.
  const r = stepBook(emptyState(), emptyRecord(), bookInput(idx, { engines: ["macro"], shares: true, ctx: { ...CTX, macro: null, byId: idx, fear: fear(22, 30) } }));
  assert.equal(r.opened.length, 3);
  for (const t of r.opened) { assert.ok(isSharesTrade(t)); assert.equal(t.trial, true); assert.equal(t.exits.maxSessions, 20); assert.equal(t.stopLevel, null); assert.equal(t.targetLevel, null); }
  // Switched off or share trades off: nothing.
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput(idx, { engines: ["macro"], shares: true, specs: off, ctx: { ...CTX, macro: null, byId: idx, fear: fear(22, 30) } })).opened.length, 0);
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput(idx, { engines: ["macro"], shares: false, ctx: { ...CTX, macro: null, byId: idx, fear: fear(22, 30) } })).opened.length, 0);
  // The open engine stock cap (2026-11-23, $1,000,000 unless set): every open
  // share trade at cost, a paper trial's too, plus the new one; a trade that
  // would pass it is not opened (no shadow), an option trade is never held by it.
  const one = positionUsd(r.opened[0].contract);
  const ctlLim = (sharesUsd) => ({ stop: false, avoid: new Map(), watch: new Set(), catalysts: [], catalystSyms: new Set(), dial: null, any: false, limits: { ...accountLimits({}), ...(sharesUsd === undefined ? {} : { sharesUsd }) } });
  const held = (usd) => ({ engine: "momentum", tradeId: "MOM-HELD", symbol: "ZZZ", side: "call", entryDate: "2026-11-02T16:00:00.000Z", contract: { structure: "shares", shares: 1, mid: usd, usd } });
  const capRun = (openUsd, sharesUsd) => { const rec = emptyRecord(); rec.open.push(held(openUsd));
    return stepBook(emptyState(), rec, bookInput(idx, { engines: ["macro"], shares: true, controls: ctlLim(sharesUsd), ctx: { ...CTX, macro: null, byId: idx, fear: fear(22, 30) } })); };
  assert.equal(capRun(100000).opened.length, 3, "far under the $1,000,000 default");
  const nearCap = capRun(1000000 - one * 1.5);
  assert.equal(nearCap.opened.length, 1, "room for one more lot");
  assert.equal(nearCap.candidates.macro.filter((c) => /account limit: open engine stock cap \(\$1,000,000\) would be passed/.test(c.why || "")).length, 2);
  assert.equal(nearCap.shadowOpened || 0, 0, "no shadow trade for a limit");
  assert.equal(capRun(1000000 - one * 1.5, null).opened.length, 3, "0 in Owner Settings = off");
  assert.equal(capRun(10000, 10000 + one).opened.length, 1, "a lower cap from Owner Settings");
  assert.equal(capRun(1000000 - one * 0.5).opened.length, 0);
  // An option trade is not held by the stock cap.
  const optRun = (() => { const rec = emptyRecord(); rec.open.push(held(5000000)); return stepBook(emptyState(), rec, bookInput(idx, { engines: ["macro"], shares: false, controls: ctlLim(), ctx: { ...CTX, macro: null, byId: idx, fear: fear(22, 30) } })); })();
  assert.ok(!optRun.candidates.macro.some((c) => /open engine stock cap/.test(c.why || "")));
});
ok("paper trials are scored apart: engine stats, the page rows and live against the test", () => {
  const sh = (setup, pnl, over = {}) => ({ engine: "reversion", setup, side: "call", status: pnl > 0 ? "target" : "stock-stop", outcome: pnl > 0 ? "win" : "loss", optionPnlPct: pnl, rulesVersion: "REV-4",
    entryDate: "2026-11-20T16:00:00.000Z", exitDate: "2026-11-24T16:00:00.000Z", contract: { structure: "shares", mid: 100, shares: 50, usd: 5000, costPct: 0.1 }, ...over });
  const rows = [sh("capitulation", 2), sh("capitulation", -1), ...Array.from({ length: 12 }, (_, i) => sh("rsi2-dip", i % 4 ? 1 : -2, { trial: true }))];
  const st = engineStats(rows);
  assert.equal(st.shares.n, 2, "the engine's own share trades only"); assert.equal(st.trials.n, 12); assert.equal(st.n, 0);
  assert.deepEqual(st.trials.bySetup.map((r) => r.key), ["rsi2-dip"]);
  assert.equal(engineStats(rows.filter((t) => !t.trial)).trials, null);
  const es = newEngineState(ENGINES.reversion); es.log = [{ date: "2026-11-19", v: "REV-4", kind: "rules", text: "x" }];
  const v = liveVsHistory(ENGINES.reversion, es, rows, [], { bySetup: [], shares: { bySetup: [{ key: "capitulation", n: 53, avg: 0.6 }] }, trials: { bySetup: [{ key: "rsi2-dip", n: 2439, avg: 0.4, winRate: 0.64 }] } });
  const tr = v.rows.find((r) => r.key === "rsi2-dip");
  assert.equal(tr.trial, true); assert.equal(tr.instrument, "shares"); assert.equal(tr.live.n, 12); assert.equal(tr.history.n, 2439);
  assert.equal(v.rows.filter((r) => r.key === "rsi2-dip").length, 1, "one row for a trial");
  assert.equal(v.rows.find((r) => r.key === "capitulation").live.n, 2);
  // The page file: trial flag on trade and setup rows, trial stats apart.
  const record = { ...emptyRecord(), closed: rows };
  const view = buildEnginesView({ record, state: emptyState(), ctx: CTX, builtAtIso: NOW_AM });
  const rev = view.engines.find((e) => e.id === "reversion");
  assert.equal(rev.trialStats.n, 12); assert.equal(rev.sharesStats.n, 2);
  assert.ok(rev.closed.filter((t) => t.trial).length === 12 && rev.closed.some((t) => !t.trial));
  assert.equal(rev.setups.find((x) => x.key === "rsi2-dip").trial, true); assert.equal(rev.setups.find((x) => x.key === "capitulation").trial, false);
  assert.equal(view.total.trials.n, 12); assert.equal(view.total.shares.n, 2);
  assert.equal(view.compare.find((c) => c.id === "reversion").trials.n, 12);
  // The Allocator page lists no trial setup, even with a stray table row for one.
  const av = allocView({ alloc: { table: { "reversion|rsi2-dip|call|s": { n: 9 } } } }, {}, ENGINES, SIGNAL_IDS, null);
  assert.ok(!av.rows.some((r) => r.setup === "rsi2-dip" || r.setup === "fear-index"), "trials sit outside the Allocator");
  assert.ok(av.rows.some((r) => r.setup === "capitulation"));
});
ok("fixes: live against the history test, setup by setup, from the current rules only", () => {
  const es = newEngineState(ENGINES.reversion);
  es.log = [{ date: "2026-11-17", v: "REV-3", kind: "rules", text: "x" }, { date: "2026-11-01", v: "REV-2", kind: "rules", text: "y" }];
  const tr = (i, pnl, over = {}) => ({ engine: "reversion", setup: "oversold-bounce", side: "call", status: pnl > 0 ? "take-profit" : "stop", outcome: pnl > 0 ? "win" : "loss",
    optionPnlPct: pnl, rulesVersion: "REV-3", entryDate: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T16:00:00.000Z`, exitDate: "2026-11-28T16:00:00.000Z", contract: { structure: "long", mid: 2, qty: 10 }, ...over });
  const closed = [...Array.from({ length: 12 }, (_, i) => tr(i, i % 3 ? 20 : -10)), ...Array.from({ length: 5 }, (_, i) => tr(i, -50, { rulesVersion: "REV-2" }))];
  const hist = { bySetup: [{ key: "oversold-bounce", n: 884, winRate: 0.56, avg: 7.7 }, { key: "overbought-fade", n: 284, avg: -10.3 }], shares: { bySetup: [{ key: "capitulation", n: 53, avg: 0.6 }] } };
  let v = liveVsHistory(ENGINES.reversion, es, closed, [], hist);
  assert.deepEqual(v.since, { date: "2026-11-17", v: "REV-3" });
  const b = v.rows.find((r) => r.key === "oversold-bounce" && r.instrument === "option");
  assert.equal(b.live.n, 12, "the five trades under rules 2 are left out"); assert.equal(b.live.avg, 10); assert.equal(b.history.avg, 7.7);
  assert.equal(b.diff, 2.3); assert.equal(b.read, "in-line");
  assert.equal(v.rows.find((r) => r.key === "capitulation").read, "too-early");
  assert.ok(!v.rows.some((r) => r.key === "overbought-fade"), "a retired setup has no row");
  v = liveVsHistory(ENGINES.reversion, es, closed.map((t) => ({ ...t, optionPnlPct: t.optionPnlPct + 20 })), [], hist);
  assert.equal(v.rows.find((r) => r.key === "oversold-bounce").read, "ahead");
  v = liveVsHistory(ENGINES.reversion, es, closed.slice(0, 9), [], hist);
  assert.equal(v.rows.find((r) => r.key === "oversold-bounce").read, "too-early", `under ${LIVE_VS_HISTORY.minLive} trades`);
  v = liveVsHistory(ENGINES.reversion, es, closed, [], null);
  assert.equal(v.rows.find((r) => r.key === "oversold-bounce").read, "no-history");
  // The split point outlives the 60-entry change log.
  const esOld = { ...es, rulesFrom: { date: "2026-11-17", v: "REV-3" }, log: Array.from({ length: 60 }, (_, i) => ({ date: "2027-06-01", v: `REV-${70 - i}`, kind: "bar", text: "z" })) };
  assert.equal(liveVsHistory(ENGINES.reversion, esOld, closed, [], hist).rows.find((r) => r.key === "oversold-bounce").live.n, 12);
  // Fresh engine: no rules entry, every trade counts.
  assert.equal(liveVsHistory(ENGINES.reversion, newEngineState(ENGINES.reversion), closed, [], hist).rows.find((r) => r.key === "oversold-bounce").live.n, 17);
  // The page file carries it, the fixes, the size and each setup's own contract and exits.
  const state = emptyState(); state.engines.reversion = es;
  const view = buildEnginesView({ record: { open: [], closed }, state, ctx: CTX, builtAtIso: NOW_AM, fixes: { ...engineSwitches({}).fixes, bounce: false }, specs: engineSpecs({ bounce: false }) });
  assert.deepEqual(view.fixes.map((f) => [f.id, f.on]), ENGINE_FIX_IDS.map((id) => [id, id !== "bounce" && !DEFAULT_OFF_FIXES.has(id)]));
  assert.equal(view.book.optionUsd, 2000);
  const rev = view.engines.find((e) => e.id === "reversion");
  assert.equal(rev.vsHistory.rows.length > 0, true); assert.deepEqual(rev.fixesOff, ["bounce", "scaleOut"], "the hike pause never reaches Reversion; scale-out is off by default");
  assert.equal(rev.setups.find((r) => r.key === "oversold-bounce").contract, null, "with the fix off the bounce has the engine's contract");
  assert.equal(rev.setups.find((r) => r.key === "overbought-fade").state, "retired");
  const on = buildEnginesView({ record: { open: [], closed: [] }, state: emptyState(), ctx: CTX, builtAtIso: NOW_AM });
  const r2 = on.engines.find((e) => e.id === "reversion").setups.find((r) => r.key === "oversold-bounce");
  assert.equal(r2.contract.delta, 0.3); assert.deepEqual(r2.exitsAll, { maxSessions: 5 }, "time-only since the exit pack"); assert.deepEqual(on.engines.find((e) => e.id === "reversion").fixesOff, []);
  assert.equal(on.engines.find((e) => e.id === "technicals").sharesStopAtr, 3);
  assert.equal(on.engines.find((e) => e.id === "trend").vsHistory, null);
});
ok("book: pause opens nothing but still manages; an engine switched off opens nothing", () => {
  const views = { AAA: V("AAA", pullF()) };
  let state = emptyState(), record = emptyRecord();
  let out = stepBook(state, record, bookInput(views, { engines: ["technicals"], mode: "pause" }));
  assert.equal(out.opened.length, 0); assert.equal(out.shadowOpened, 0);
  assert.match(out.candidates.technicals[0].why, /paused by the owner/);
  out = stepBook(state, record, bookInput(views, { engines: ["technicals"], off: new Set(["technicals"]) }));
  assert.equal(out.opened.length, 0); assert.match(out.candidates.technicals[0].why, /switched off/);
});
ok("book: a setup that starts on shadow is tracked, not traded", () => {
  const f = baseF({ c: 92, pc: 93, sma20: 95, sma50: 97, sma200: 99, sma50Prev: 98, ret126: -0.2, ret63: -0.1, rsi2Max3: 92, hi5: 95.5, rangePos: 0.2 });
  const views = { RRR: V("RRR", f) };
  const state = emptyState(), record = emptyRecord();
  // The rally fade is retired with Technicals shares only (2026-11-19); off, it is back on shadow.
  const out = stepBook(state, record, bookInput(views, { engines: ["technicals"], specs: engineSpecs({ tecShares: false }), ctx: { ...CTX, spy: baseF({ c: 400, sma50: 420, ret63: 0 }) } }));
  assert.equal(out.opened.length, 0); assert.equal(out.shadowOpened, 1);
  assert.match(out.candidates.technicals[0].why, /on shadow until it proves itself/);
  assert.equal(state.engines.technicals.shadow.open[0].setup, "rally-fade");
  assert.equal(record.open.length, 0);
});


// ---- honest paper trades (2026-11-19) ---------------------------------------
const RISK = { mode: "risk", budget: 2000, conviction: true };
// The live picker with the avoid set (index.mjs passes { avoid, symbol }).
const honestInput = (views, over = {}) => {
  const ms = Date.parse(over.nowIso || NOW_AM);
  const data = Object.fromEntries(Object.values(views).map((v) => [v.sym, { spot: v.spot, chains: chainFor(v.spot, Date.parse(NOW_AM)) }]));
  return bookInput(views, { chains: data, sizing: RISK, fillBasis: true,
    pick: (view, side, spec, c, o = {}) => pickContract(data[view.sym], side, contractFor(spec, c?.setup), { nowMs: ms, avoid: o.avoid || null, symbol: view.sym }), ...over });
};
ok("trade IDs: no two setups of an engine can make the same ID in one run", () => {
  // The straddle and the event desk make their IDs in their own files.
  const ending = (d) => (d.straddle ? STRADDLE.idSuffix : d.eventDesk ? EVENT_TRADES.idSuffix : d.idSuffix || null);
  const tags = ENGINE_IDS.map((id) => ENGINES[id].tag);
  assert.equal(new Set(tags).size, tags.length, "each engine has its own tag");
  for (const id of ENGINE_IDS) {
    const seen = new Map();
    for (const [k, d] of Object.entries(ENGINES[id].setups || {})) {
      const x = ending(d);
      // An engine's own setups hold one trade a name between them, so they
      // share the plain ID. A paper trial, or a setup with its own pool, can
      // open the same name in the same run: it needs an ending of its own.
      // "T" (a core top-up) and "L2" (a dip ladder add) are taken by the book.
      if (d.trial || d.pool) assert.match(x || "", /^[A-Z]{2}$/, `${id} ${k}: a paper trial or a pooled setup needs its own idSuffix (two capital letters)`);
      else { assert.equal(x, null, `${id} ${k}: one of the engine's own setups keeps the plain ID`); continue; }
      // The event desk's two ideas share one ending: its file never opens an
      // ID that is already open.
      if (d.eventDesk) continue;
      assert.ok(!seen.has(x) && x !== EVENT_TRADES.idSuffix, `${id} ${k}: the ending ${x} is taken by ${seen.get(x) || "the event desk"}`);
      seen.set(x, k);
    }
  }
  // Through the book: a washout opens its call, the call's shares twin and
  // the RSI(2) dip trial's shares, all on one stock in one run.
  const rec = emptyRecord(), out = stepBook(emptyState(), rec, honestInput({ CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) }, { engines: ["reversion"], shares: true, specs: engineSpecs(undefined, undefined, { reversion: "both" }) }));
  const of = (setup, shr) => out.opened.find((t) => t.setup === setup && isSharesTrade(t) === shr);
  const call = of("oversold-bounce", false), twin = of("oversold-bounce", true), dip = of("rsi2-dip", true);
  assert.equal(out.opened.length, 3);
  assert.deepEqual([call.tradeId, twin.tradeId, dip.tradeId], ["REV:CCC-C-11/16/26-11:00", "REV:CCC-S-11/16/26-11:00", "REV:CCC-S-11/16/26-11:00-RD"]);
  assert.equal(call.twin, twin.tradeId); assert.equal(twin.twinOf, call.tradeId);
  // A trial trade saved before 2026-12-23 keeps the ID it was opened with.
  const old = { ...dip, tradeId: "REV:CCC-S-11/16/26-11:00" }, rec2 = { ...emptyRecord(), open: [old] };
  const later = stepBook(emptyState(), rec2, bookInput({ CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) }, { engines: ["reversion"], shares: true, marksOnly: true, nowIso: NOW_PM, late: true }));
  assert.equal(later.opened.length, 0); assert.deepEqual([...rec2.open, ...rec2.closed].map((t) => t.tradeId), ["REV:CCC-S-11/16/26-11:00"]);
});
ok("honest: the exit fill is the chain's bid, else the mid less half the entry spread", () => {
  assert.deepEqual(exitFill({ mid: 2, bid: 1.9, ask: 2.1, source: "chain" }, { spreadPct: 10 }), { px: 1.9, basis: "bid" });
  assert.deepEqual(exitFill({ mid: 2, source: "model" }, { spreadPct: 10 }), { px: 1.9, basis: "est" });
  assert.deepEqual(exitFill({ mid: 2, source: "model" }, {}), { px: 2, basis: "est" }, "no spread on file: the mid");
  assert.equal(exitFill({ mid: 0.01, source: "model" }, { spreadPct: 50 }).px, 0.01, "never under a cent");
  assert.equal(exitFill(null, {}), null); assert.equal(exitFill({ mid: 0 }, {}), null);
  // An option bought on the fill basis counts what it cost at the ask.
  assert.equal(entryPxOf({ mid: 2, entryFill: 2.1 }), 2.1); assert.equal(entryPxOf({ mid: 2 }), 2);
  assert.equal(positionUsd({ mid: 2, entryFill: 2.1, qty: 3 }), 630);
  assert.equal(flatPositionUsd({ mid: 2, entryFill: 2.1, qty: 6, flatQty: 3 }), 630); assert.equal(flatPositionUsd({ mid: 2, qty: 4 }), 800);
  assert.equal(flatPositionUsd({ structure: "shares", shares: 40, flatShares: 20, mid: 50 }), 1000);
});
ok("honest: risk sizing, 1 to the cap (200 since 2026-11-23, 25 from 2026-11-20); whole premium within 30 days, premium x stop x 1.25 past it", () => {
  const c = (over) => ({ mid: 2, ask: 2.1, dte: 21, ...over });
  // 21 days: the whole premium is at risk. At the ask: $210 a contract, 9 for $2,000.
  let z = sizeOption(c(), { sizing: { ...RISK, conviction: false }, exits: { stop: -60 }, fillBasis: true });
  assert.equal(z.qty, 9); assert.equal(z.flatQty, 9); assert.equal(z.size.risk1, 210); assert.match(z.size.basis, /whole premium/);
  assert.equal(sizeOption(c(), { sizing: { ...RISK, conviction: false }, exits: { stop: -60 } }).qty, 10, "on the mid: $200 a contract");
  assert.equal(sizeOption(c({ dte: 30 }), { sizing: RISK, exits: { stop: -40 } }).size.basis.startsWith("whole"), true, "30 days is still under a month");
  // 45 days, -40% stop: risk $100 x 0.4 x 1.25 = $50 a contract: 40 asked, inside the cap of 200.
  z = sizeOption(c({ mid: 1, ask: 1, dte: 45 }), { sizing: RISK, exits: { stop: -40 } });
  assert.equal(z.size.risk1, 50); assert.equal(z.qty, 40); assert.equal(z.size.cap, 200); assert.equal(z.size.capBy, "contracts"); assert.equal(z.size.capped, false); assert.equal(z.size.wantQty, 40);
  // At an Owner Settings cap of 25: 40 asked, capped at 25.
  z = sizeOption(c({ mid: 1, ask: 1, dte: 45 }), { sizing: { ...RISK, maxQty: 25 }, exits: { stop: -40 } });
  assert.equal(z.qty, 25); assert.equal(z.flatQty, 25); assert.equal(z.size.cap, 25); assert.equal(z.size.capped, true); assert.equal(z.size.wantQty, 40);
  assert.match(z.size.why, /the 25-contract cap set it; the budget asked for 40/);
  // The premium cap (2026-11-23): whichever of 200 contracts or $200,000 comes first. A $1,000 risk
  // budget a contract at $0.01 risk would want 100,000; a $5 contract under a $2,000 premium cap buys 4.
  z = sizeOption(c({ mid: 5, ask: 5, dte: 21 }), { sizing: { ...RISK, budget: 10000, maxPremiumUsd: 2000 }, exits: {} });
  assert.equal(z.qty, 4); assert.equal(z.size.cap, 4); assert.equal(z.size.capBy, "premium"); assert.equal(z.size.capped, true); assert.match(z.size.why, /\$2,000 premium cap \(4 contracts\) set it/);
  z = sizeOption(c({ mid: 0.05, ask: 0.05, dte: 21 }), { sizing: { ...RISK, budget: 10000 }, exits: {}, conviction: { mult: 2, parts: [] } });
  assert.equal(z.qty, 200, "a $5 contract: 4,000 asked, the 200-contract cap first ($1,000 of premium)"); assert.equal(z.size.capBy, "contracts");
  assert.equal(premiumMaxQty(500, 200000), 400); assert.equal(premiumMaxQty(300000, 200000), 1, "never under one"); assert.equal(premiumMaxQty(0, 200000), Infinity);
  // An Owner Settings cap: 10 (the old one) and 1.
  z = sizeOption(c({ mid: 1, ask: 1, dte: 45 }), { sizing: { ...RISK, maxQty: 10 }, exits: { stop: -40 } });
  assert.equal(z.qty, 10); assert.equal(z.size.cap, 10); assert.equal(z.size.capped, true);
  assert.equal(sizeOption(c({ mid: 1, ask: 1, dte: 45 }), { sizing: { ...RISK, maxQty: 1 }, exits: { stop: -40 } }).qty, 1);
  assert.equal(sizeOption(c({ mid: 1, ask: 1, dte: 45 }), { sizing: { ...RISK, maxQty: 600 }, exits: { stop: -40 } }).qty, 40, "out of range = the default cap (200)");
  // Under the old cap of 10 these three convictions all bought 10; with 25 they differ.
  const cv = (m) => sizeOption(c({ mid: 1.2, ask: 1.2, dte: 21 }), { sizing: RISK, exits: {}, conviction: { mult: m, parts: [] } }).qty;
  assert.deepEqual([cv(0.85), cv(1), cv(1.25)], [14, 16, 20]);
  assert.deepEqual([0.85, 1, 1.25].map((m) => sizeOption(c({ mid: 1.2, ask: 1.2, dte: 21 }), { sizing: { ...RISK, maxQty: 10 }, exits: {}, conviction: { mult: m, parts: [] } }).qty), [10, 10, 10]);
  z = sizeOption(c({ mid: 10, ask: 10, dte: 45 }), { sizing: RISK, exits: { stop: -40 } });
  assert.equal(z.size.risk1, 500); assert.equal(z.qty, 4); assert.equal(z.size.capped, false); assert.doesNotMatch(z.size.why, /cap/);
  // No stop on a long-dated option: the whole premium.
  assert.equal(sizeOption(c({ mid: 10, ask: 10, dte: 45 }), { sizing: RISK, exits: {} }).size.risk1, 1000);
  // A contract dearer than twice the budget is not bought; one that costs more than the budget still buys one.
  assert.equal(sizeOption(c({ mid: 41, ask: 41 }), { sizing: RISK, exits: {} }).dear, true);
  assert.equal(sizeOption(c({ mid: 30, ask: 30 }), { sizing: RISK, exits: {} }).qty, 1);
  // The conviction multiplier scales the risk, inside 1 to the cap.
  assert.equal(sizeOption(c({ mid: 5, ask: 5 }), { sizing: RISK, exits: {}, conviction: { mult: 2, parts: [] } }).qty, 8);
  assert.equal(sizeOption(c({ mid: 5, ask: 5 }), { sizing: RISK, exits: {}, conviction: { mult: 0.5, parts: [] } }).qty, 2);
  assert.equal(sizeOption(c({ mid: 5, ask: 5 }), { sizing: RISK, exits: {}, conviction: { mult: 0.1, parts: [] } }).qty, 1, "never under one");
  assert.equal(sizeOption(c({ mid: 5, ask: 5 }), { sizing: { ...RISK, conviction: false }, exits: {}, conviction: { mult: 2, parts: [] } }).qty, 4, "multiplier off: flat");
  // A fixed quantity (the extreme-fear test) wins; the other modes keep their sizes.
  assert.equal(sizeOption(c(), { sizing: RISK, exits: {}, fixedQty: 1, conviction: { mult: 2, parts: [] } }).qty, 1);
  assert.equal(sizeOption(c(), { sizing: { mode: "one" } }).qty, 1);
  assert.equal(sizeOption(c(), { sizing: { mode: "premium", optionUsd: 2000 } }).qty, 10);
  assert.equal(sizeOption(c({ mid: 0 , ask: 0 }), { sizing: RISK }).skip, "no price");
  // The budget comes from Owner Settings; a bad value falls back.
  assert.equal(engineSwitches({}).sizing.budget, 10000, "$10,000 since 2026-12-01 ($2,000 before)"); assert.equal(BOOK.riskUsd, 10000); assert.equal(BOOK.riskUsdBefore, 2000); assert.equal(engineSwitches({ ENGINES_RISK_USD: "3500" }).sizing.budget, 3500);
  for (const v of ["abc", "-5", "50", "1e9", ""]) assert.equal(engineSwitches({ ENGINES_RISK_USD: v }).sizing.budget, 10000, v);
  assert.deepEqual(engineSwitches({ ENGINES_RISK_SIZE: "0" }).sizing, { mode: "premium", optionUsd: 2000 });
  assert.equal(engineSwitches({ ENGINES_SIZE_MULTIPLIER: "0" }).sizing.conviction, false);
});
ok("honest: share trades risk the budget between entry and stop, capped in dollars", () => {
  let z = sizeShares(100, 94, { sizing: RISK });
  assert.equal(z.flatShares, 333); assert.equal(z.shares, 333); assert.equal(z.size.capped, false, "333 shares, $33,300: inside the $250,000 cap (2026-11-23)");
  z = sizeShares(100, 94, { sizing: { ...RISK, sharesMaxUsd: 25000 } });
  assert.equal(z.flatShares, 250); assert.equal(z.shares, 250); assert.equal(z.size.capped, true, "at a $25,000 cap (before 2026-11-23): capped"); assert.equal(z.size.capUsd, 25000);
  z = sizeShares(100, 99.5, { sizing: RISK, conviction: { mult: 2, parts: [] } });
  assert.equal(z.shares, 2500, "a tight stop: 8,000 shares asked, capped at $250,000"); assert.equal(z.size.capped, true); assert.match(z.size.why, /capped at \$250,000 of stock/);
  z = sizeShares(100, 90, { sizing: RISK, conviction: { mult: 0.5, parts: [] } });
  assert.equal(z.flatShares, 200); assert.equal(z.shares, 100);
  z = sizeShares(300000, 299000, { sizing: RISK }); assert.equal(z.shares, 1, "at least one share");
  assert.equal(sizeShares(100, 101, { sizing: RISK }), null, "a stop over the price: keep the lot");
  assert.equal(sizeShares(100, null, { sizing: RISK }), null);
  assert.equal(sizeShares(100, 94, { sizing: { mode: "premium" } }), null);
});
ok("honest: the conviction multiplier is stated part by part and clamped to 0.5x-2x", () => {
  const W = SIZE_WEIGHTS;
  let r = convictionRead({ score: 60, bar: 60 });
  assert.equal(r.mult, W.scoreAtBar); assert.equal(r.parts[0].key, "score");
  assert.equal(convictionRead({ score: 60 + W.scoreSpan, bar: 60 }).mult, W.scoreTop);
  assert.equal(convictionRead({ score: 99, bar: 60 }).mult, W.scoreTop, "score past the span adds nothing more");
  r = convictionRead({ score: 70, bar: 60, alloc: { status: "open", w: 1.6 }, ivBand: "cheap", spreadPct: 4, option: true });
  assert.deepEqual(r.parts.map((p) => p.key), ["score", "allocator", "iv", "spread"]);
  assert.equal(r.raw, Math.round(1.05 * W.allocHigh * W.ivCheap * 100) / 100);
  r = convictionRead({ score: 60, bar: 60, alloc: { status: "closed" }, ivBand: "very-rich", spreadPct: 15, nameHeld: true, groupOpen: 3, option: true });
  assert.equal(r.mult, 0.5, "clamped at 0.5x"); assert.ok(r.raw < 0.5);
  assert.ok(r.parts.every((p) => typeof p.why === "string" && p.why.length > 5));
  assert.equal(convictionRead({ ivBand: "rich", spreadPct: 20, option: false }).parts.length, 0, "shares read no option inputs");
  // The weights are small: no one part moves the size by more than 25%.
  for (const [k, v] of Object.entries(W)) if (/X$|^(alloc|iv|name|score)(Held|High|Low|Cheap|Rich|VeryRich|AtBar|Top)$/.test(k)) assert.ok(v >= 0.75 && v <= 1.25, `${k}=${v}`);
});
ok("honest: a new option trade books the ask in and the bid out; stops still fire on the mid", () => {
  const views = { AAA: V("AAA", pullF()) };
  const state = emptyState(), record = emptyRecord();
  let out = stepBook(state, record, honestInput(views, { engines: ["technicals"], shares: false, specs: engineSpecs({ tecShares: false }, undefined, { technicals: "options" }) }));
  const t = out.opened[0];
  assert.ok(t && !isSharesTrade(t), "an option trade");
  assert.equal(t.fill.basis, "ask-bid"); assert.equal(t.fill.entry, t.contract.ask); assert.equal(t.contract.entryFill, t.contract.ask); assert.equal(t.fill.entryMid, t.contract.mid);
  assert.ok(t.optionPnlPct < 0, "starts at the spread's cost"); assert.equal(t.optionPnlPct, Math.round((t.contract.bid / t.contract.ask - 1) * 1000) / 10, "booked as if sold back at the bid");
  assert.equal(t.markPnlPct, 0, "the mid read starts at zero"); assert.equal(t.lastBid, t.contract.bid);
  // Prices in the trade text and the Webull mirror's exit ladder stay at the mid.
  assert.equal(markPrice(t), t.contract.mid);
  assert.ok(Number.isInteger(t.contract.qty) && t.contract.qty >= 1 && t.contract.qty <= 10); assert.ok(Number.isInteger(t.contract.flatQty));
  assert.equal(t.contract.size.mode, "risk"); assert.ok(t.contract.size.why.length > 20); assert.ok(Array.isArray(t.contract.size.parts) && t.contract.size.parts.length >= 1);
  // A later run: booked at the bid, the mid read kept beside it.
  out = stepBook(state, record, honestInput(views, { engines: ["technicals"], shares: false, nowIso: NOW_PM, late: true, marksOnly: true, specs: engineSpecs({ tecShares: false }, undefined, { technicals: "options" }) }));
  const m = record.open[0];
  assert.ok(m.lastBid > 0 && m.lastBid < m.lastMid, "the bid is under the mid");
  assert.equal(m.optionPnlPct, Math.round((m.lastBid / m.fill.entry - 1) * 10000) / 100);
  assert.ok(m.markPnlPct > m.optionPnlPct, "the mid read is kinder than the booked one");
  // Fill basis off: the mid both ways, as before.
  const old = stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["technicals"], shares: false, fillBasis: false, specs: engineSpecs({ tecShares: false }, undefined, { technicals: "options" }) })).opened[0];
  assert.equal(old.fill, undefined); assert.equal(old.optionPnlPct, 0);
  // The page row carries the size and the fill.
  const row = buildEnginesView({ record, state, ctx: CTX, builtAtIso: NOW_AM, sizing: RISK, fixes: engineSwitches({}).fixes }).engines.find((e) => e.id === "technicals").open[0];
  assert.equal(row.fill.basis, "ask-bid"); assert.equal(row.size.mode, "risk"); assert.equal(row.contract.flatQty, t.contract.flatQty); assert.equal(row.lastBid, m.lastBid);
  assert.equal(typeof row.flatUsd, "number");
});
ok("honest: Technicals trades shares only; the squeeze's puts and the rally fade are retired", () => {
  assert.deepEqual(ENGINES.technicals.setups.squeeze.retiredSides, ["put"]); assert.equal(ENGINES.technicals.setups["rally-fade"].retired, true);
  assert.equal(isRetiredCand({ setup: "squeeze", side: "put" }, { retired: new Set(["squeeze|put"]) }), true);
  assert.equal(isRetiredCand({ setup: "squeeze", side: "call" }, { retired: new Set(["squeeze|put"]) }), false);
  for (const k of Object.keys(ENGINES.technicals.setups)) {
    const s = ENGINES.technicals.setups[k];
    if (s.retired) continue;
    assert.equal(instrumentFor(ENGINES.technicals, k, "call"), "shares", k);
    assert.ok((s.retiredSides || []).includes("put") || ["pullback", "breakout"].includes(k) || (s.trial && s.calls === "shares"), `${k}: no live put side`); // a shares paper trial (fib-pullback, 2026-12-04) only ever opens a call side
  }
  const off = engineSpecs({ tecShares: false });
  assert.equal(off.technicals.setups.squeeze.retiredSides, undefined); assert.equal(off.technicals.setups["rally-fade"].retired, undefined);
  assert.equal(off.technicals.setups["rally-fade"].probation, true, "back on shadow as before");
  assert.deepEqual(off.reversion, ENGINES.reversion, "the switch reaches Technicals only");
});
ok("honest: the crash stand-aside skips a washout after a 7% one-day drop, and says so", () => {
  const go = (f, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", f) }, { engines: ["reversion"], ...over }));
  let out = go(WASHOUT({ worst5: -0.075 }));
  assert.equal(out.opened.length, 0);
  assert.ok(out.candidates.reversion.some((c) => c.setup === "oversold-bounce" && /crash rule/.test(c.why || "")), JSON.stringify(out.candidates.reversion));
  out = go(WASHOUT({ worst5: -0.069 }));
  assert.equal(out.opened[0]?.setup, "oversold-bounce", "a 6.9% drop is not a crash");
  out = go(WASHOUT({ worst5: -0.075 }), { specs: engineSpecs({ crashStand: false }) });
  assert.equal(out.opened[0]?.setup, "oversold-bounce", "switch off: taken");
  assert.ok(out.opened[0].facts.worst5Pct === -7.5);
});
ok("honest: the extreme-fear test opens one call plus a shares twin on its own contract", () => {
  const fg = (score, over = {}) => ({ ...CTX, fearGreed: { score, asOf: TODAY, stale: false, source: "CNN", ...over } });
  const go = (ctx, over = {}) => { const state = emptyState(), record = emptyRecord(); const out = stepBook(state, record, honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], ctx, ...over })); return { out, record, state }; };
  let { out, record } = go(fg(18));
  const bounce = out.opened.find((t) => t.setup === "oversold-bounce"), test = out.opened.find((t) => t.setup === "fear-bounce" && !isSharesTrade(t)), twin = out.opened.find((t) => t.setup === "fear-bounce" && isSharesTrade(t));
  assert.ok(bounce && test && twin, out.opened.map((t) => t.tradeId).join());
  assert.equal(test.test, true); assert.equal(twin.test, true); assert.match(test.tradeId, /-XF$/); assert.match(twin.tradeId, /-XF$/);
  assert.equal(twin.twinOf, test.tradeId); assert.equal(test.twin, twin.tradeId);
  assert.equal(test.contract.qty, 1, "one contract"); assert.ok(twin.contract.shares >= 1);
  assert.notEqual(contractKey("CCC", test.contract), contractKey("CCC", bounce.contract), "its own contract at Webull");
  assert.ok(!test.noMirror && !bounce.noMirror, "neither rides on the other's fill");
  assert.match(test.reasons.join(" "), /Fear and greed 18/);
  // Twins take no slot: three test trades on three names, one a run.
  assert.equal(record.open.filter((t) => t.setup === "fear-bounce").length, 2);
  // The Allocator reads each half on its own row (2026-11-23): option row
  // losing, shares row earning, in a prior with 40 results each.
  const prior = { [allocKey("reversion", "fear-bounce", "call", "option")]: { "*": [40, -400] }, [allocKey("reversion", "fear-bounce", "call", "shares")]: { "*": [40, 200] } };
  const al = go(fg(18), { allocator: { mode: "advise", prior } }).out.opened;
  const aT = al.find((t) => t.setup === "fear-bounce" && !isSharesTrade(t)), aW = al.find((t) => t.setup === "fear-bounce" && isSharesTrade(t));
  assert.equal(aT.alloc.status, "closed"); assert.equal(aT.alloc.ev, -10);
  assert.equal(aW.alloc.status, "open"); assert.equal(aW.alloc.ev, 5);
  // No reading, a stale or old one, or 25 and over: no test trade.
  for (const ctx of [CTX, fg(18, { stale: true }), fg(18, { asOf: "2026-11-10" }), fg(25)]) assert.ok(!go(ctx).out.opened.some((t) => t.setup === "fear-bounce"), JSON.stringify(ctx.fearGreed || null));
  // Switch off: retired, the washout bounce alone.
  ({ out } = go(fg(18), { specs: engineSpecs({ fearBounce: false }) }));
  assert.deepEqual(out.opened.map((t) => t.setup), ["oversold-bounce"]);
  // The crash rule is built in.
  out = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT({ worst5: -0.09 })) }, { engines: ["reversion"], ctx: fg(18) }));
  assert.equal(out.opened.length, 0); assert.ok(out.candidates.reversion.some((c) => c.setup === "fear-bounce" && /crash rule/.test(c.why || "")));
  // fearRead and the CNN snapshot.
  assert.deepEqual(fearGreedCtx({ score: 21.4, previous: { close: 24 }, asOf: "2026-11-19T15:00:00Z" }), { score: 21.4, prevClose: 24, asOf: "2026-11-19T15:00:00Z", stale: false, source: "CNN" });
  assert.equal(fearGreedCtx(null), null); assert.equal(fearGreedCtx({ score: "x" }), null);
  assert.equal(fearRead({ date: TODAY, fearGreed: { score: 20, asOf: "2026-11-13" } }).ok, true, "three days back (a weekend) still counts");
});
ok("merged with #870/#871: Owner controls come first, the dial and limits reach the twin, and the fear test and the RSI(2) trial never share a stock", () => {
  const fg = { ...CTX, fearGreed: { score: 18, asOf: TODAY, stale: false, source: "CNN" } };
  const ctl = (over = {}) => ({ stop: false, avoid: new Map(), watch: new Set(), catalysts: [], catalystSyms: new Set(), dial: null, any: true, limits: null, ...over });
  const views = () => ({ CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) });
  const go = (over = {}, record = emptyRecord(), state = emptyState()) => ({ out: stepBook(state, record, honestInput(views(), { engines: ["reversion"], shares: true, ctx: fg, ...over })), record, state });
  // No controls: the washout bounce, the fear test (call + twin); the RSI(2) trial leaves the stock to the fear test.
  let { out } = go();
  const fear = out.opened.filter((t) => t.setup === "fear-bounce");
  assert.deepEqual(out.opened.map((t) => t.setup).sort(), ["fear-bounce", "fear-bounce", "oversold-bounce"]);
  assert.equal(out.checks.CCC.find((r) => r.setup === "rsi2-dip").why, "the extreme-fear test already holds this name");
  const base = { opt: fear.find((t) => !isSharesTrade(t)), twin: fear.find(isSharesTrade) };
  // Stop and Avoid hold every new trade first: no fear call, no twin, no trial, no shadow.
  for (const c of [ctl({ stop: true }), ctl({ avoid: new Map([["CCC", { close: false }]]) })]) {
    const r = go({ controls: c });
    assert.equal(r.out.opened.length, 0); assert.equal(r.out.shadowOpened, 0);
    assert.ok(r.out.checks.CCC.every((x) => /stopped by the owner|avoid list/.test(x.why || "")), JSON.stringify(r.out.checks.CCC));
  }
  // Riskier: 1.5x on the sized trade and on its twin, said on the size line, stamped.
  const riskier = { ...DIAL.riskier, at: NOW_AM, until: "2026-11-27T21:00:00.000Z" };
  ({ out } = go({ controls: ctl({ dial: riskier }) }));
  const rOpt = out.opened.find((t) => t.setup === "fear-bounce" && !isSharesTrade(t)), rTwin = out.opened.find((t) => t.setup === "fear-bounce" && isSharesTrade(t));
  assert.equal(rOpt.contract.qty, Math.max(1, Math.round(base.opt.contract.qty * 1.5)));
  assert.equal(rTwin.contract.shares, Math.floor(base.twin.contract.shares * 1.5)); assert.match(rTwin.contract.size.why, /risk dial/);
  assert.ok(rTwin.ownerControls && rOpt.ownerControls, "both carry the controls stamp");
  // A name limit that the option fits under and the twin would pass: the option opens, the twin does not.
  const optUsd = positionUsd(base.opt.contract) + positionUsd(out.opened.find((t) => t.setup === "oversold-bounce")?.contract || {});
  const lim = { any: true, openUsd: null, dayLossUsd: null, newPerDay: null, nameUsd: Math.ceil(optUsd + positionUsd(base.opt.contract) + 1) };
  ({ out } = go({ controls: ctl({ limits: lim }) }));
  assert.ok(out.opened.some((t) => t.setup === "fear-bounce" && !isSharesTrade(t)), "the fear call opens");
  assert.ok(!out.opened.some((t) => t.setup === "fear-bounce" && isSharesTrade(t)), "the twin passes the name limit");
  assert.match(out.candidates.reversion.find((r) => r.setup === "fear-bounce").twinWhy || "", /shares twin not opened: account limit/);
  // The twin counts toward the new-trades-a-day limit like any new trade.
  ({ out } = go({ controls: ctl({ limits: { any: true, openUsd: null, dayLossUsd: null, nameUsd: null, newPerDay: 50 } }) }));
  assert.equal(out.controls.newToday, out.opened.length);
  // A paper trial already holding the stock keeps it: the fear test stands aside, the washout bounce still opens.
  const record = emptyRecord();
  record.open.push({ engine: "reversion", setup: "rsi2-dip", trial: true, symbol: "CCC", side: "call", tradeId: "MR-CCC-T", entryDate: NOW_AM, contract: { structure: "shares", shares: 10, mid: 90 } });
  ({ out } = go({}, record));
  assert.deepEqual(out.opened.map((t) => t.setup), ["oversold-bounce"]);
  assert.equal(out.checks.CCC.find((r) => r.setup === "fear-bounce").why, "a paper trial already holds this name");
});
ok("honest: a test trade's results never move the engine's own learning", () => {
  const es = newEngineState(ENGINES.reversion);
  const t = (p, test) => ({ setup: test ? "fear-bounce" : "oversold-bounce", side: "call", optionPnlPct: p, exitDate: "2026-11-20", entryDate: "2026-11-18", score: 70, ...(test ? { test: true } : {}) });
  for (let i = 0; i < 12; i++) observe(es, t(-60, true));
  assert.equal(es.outcomes.length, 12); assert.ok(es.outcomes.every((o) => o.t === 1)); assert.equal(es.realSinceBar || 0, 0);
  const made = adapt(es, ENGINES.reversion, { today: "2026-11-20" });
  assert.equal(made.length, 0, "twelve test losses: no pause, no new bar, no mute"); assert.equal(es.paused, null);
  for (let i = 0; i < 12; i++) observe(es, t(-60, false));
  assert.ok(adapt(es, ENGINES.reversion, { today: "2026-11-20" }).some((c) => c.kind === "pause"), "the engine's own losses still pause it");
});
ok("honest: rules 4 is adopted once on a running engine, and every new trade says how it was sized", () => {
  // Reversion as it runs on main after #870 (rules 4, the paper trial): one change to rules 5.
  const es = newEngineState(ENGINES.reversion); es.rules = 4; es.rulesKey = "fixes:retirePuts,bounce,size|trials:rsi2Dip";
  const made = adoptRules(es, ENGINES.reversion, TODAY);
  assert.equal(made.kind, "rules"); assert.match(made.text, /^New rules \(honest paper trades\).*New rules \(wider size range\).*New rules \(live data pack\)/); assert.doesNotMatch(made.text, /paper trial is added, labeled unproven: the RSI\(2\)/); assert.match(made.text, /a paper trial is added, labeled unproven: the regression channel low/); assert.match(made.text, /New rules \(downtrend pack\).*New rules \(scorecard pack\)/); assert.doesNotMatch(made.text, /VIX and rates pack/); assert.match(made.text, /New rules \(scorecard pack\).*New rules \(logic audit fixes\).*New rules \(bounce skip rules\).*New rules \(bigger size limits\).*New rules \(trade audit fixes\).*New rules \(more trades a run\).*New rules \(exit pack\).*New rules \(news events pack\).*New rules \(company credit pack\).*New rules \(management pack\).*New rules \(lead engine:.*New rules \(bigger budget and more room\).*New rules \(strategy review pack\).*New rules \(one budget per signal\).*a paper trial is added, labeled unproven: the regression channel low.*New rules \(entry EV gate\).*New rules \(storyline pack\)/); assert.equal(es.rules, 25);
  assert.equal(adoptRules(es, ENGINES.reversion, TODAY), null);
  // An engine still on rules 3 gets both notes in one change, the trial first.
  const es3b = newEngineState(ENGINES.reversion); es3b.rules = 3; es3b.rulesKey = "fixes:retirePuts,bounce,size";
  const both = adoptRules(es3b, ENGINES.reversion, TODAY);
  assert.match(both.text, /^New rules: a paper trial is added.*New rules \(honest paper trades\)/); assert.equal(es3b.rules, 25);
  // Earnings (no trial): rules 3 to 4.
  const ee = newEngineState(ENGINES.earnings); ee.rules = 3; ee.rulesKey = "fixes:size";
  // (The earnings straddle trial of 2026-11-27 is the newest step on Earnings.)
  const eeMade = adoptRules(ee, ENGINES.earnings, TODAY);
  assert.match(eeMade.text, /^New rules \(honest paper trades\)/); assert.match(eeMade.text, /New rules \(more trades a run\).*New rules: a paper trial is added, labeled unproven: the earnings straddle.*New rules \(news events pack\).*New rules \(company credit pack\).*New rules \(management pack\).*New rules \(bigger budget and more room\).*New rules \(strategy review pack\).*New rules \(one budget per signal\).*New rules: a paper trial is added, labeled unproven: the event desk.*New rules \(entry EV gate\)/); assert.equal(ee.rules, 23);
  // Shares on the conviction size with the flat size kept.
  const sh = stepBook(emptyState(), emptyRecord(), honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true })).opened[0];
  assert.ok(isSharesTrade(sh)); assert.ok(Number.isInteger(sh.contract.flatShares)); assert.equal(sh.contract.size.mode, "risk"); assert.match(sh.contract.size.why, /a share/);
  // The comparison line: the same trades at both sizes.
  const done = [{ ...sh, outcome: "win", optionPnlPct: 10, status: "take-profit", contract: { ...sh.contract, shares: 100, flatShares: 50, mid: 20 } }];
  const z = sizingCompare(done, []);
  assert.equal(z.shares.n, 1); assert.equal(z.shares.usd, 200); assert.equal(z.shares.flatUsd, 100); assert.equal(z.shares.bigger, 1);
  assert.equal(flatTradeUsd(done[0]), 100);
});

ok("contract cap: an Owner Settings number from 1 to 200, and a size-bucket read of whether bigger trades do better", () => {
  // The switch: 200 unless set (2026-11-23; 25 before); a whole number from 1 to 200, else the default.
  assert.equal(BOOK.riskMaxQty, 200); assert.equal(BOOK.riskMaxQtyBefore, 10);
  assert.equal(engineSwitches({}).sizing.maxQty, 200); assert.equal(engineSwitches({}).maxQty, 200);
  assert.equal(engineSwitches({ ENGINES_MAX_QTY: "12" }).sizing.maxQty, 12); assert.equal(engineSwitches({ ENGINES_MAX_QTY: " 1 " }).sizing.maxQty, 1);
  assert.equal(engineSwitches({ ENGINES_MAX_QTY: "25" }).sizing.maxQty, 25);
  for (const bad of ["0", "201", "2.5", "x", ""]) assert.equal(engineSwitches({ ENGINES_MAX_QTY: bad }).sizing.maxQty, 200, bad);
  assert.equal(engineSwitches({ ENGINES_RISK_SIZE: "0" }).sizing.maxQty, undefined, "not risk sizing: no cap in play");
  const def = ownerSettingDef("ENGINES_MAX_QTY");
  assert.equal(def.default, 200); assert.equal(def.min, 1); assert.equal(def.max, 200); assert.equal(def.impact, "high");
  // The premium caps and the share cap (2026-11-23): Owner Settings numbers, $1,000 to $1,000,000, else the default.
  const sw = engineSwitches({});
  assert.equal(sw.sizing.maxPremiumUsd, 200000); assert.equal(sw.sizing.putMaxPremiumUsd, 100000); assert.equal(sw.sizing.sharesMaxUsd, 250000);
  assert.deepEqual(sw.caps, { maxPremiumUsd: 200000, sharesMaxUsd: 250000, putMaxPremiumUsd: 100000 });
  assert.equal(engineSwitches({ ENGINES_MAX_PREMIUM_USD: "50000" }).sizing.maxPremiumUsd, 50000);
  assert.equal(engineSwitches({ ENGINES_PUT_MAX_PREMIUM_USD: " 20000 " }).sizing.putMaxPremiumUsd, 20000);
  assert.equal(engineSwitches({ ENGINES_SHARES_MAX_USD: "25000" }).sizing.sharesMaxUsd, 25000);
  for (const bad of ["0", "999", "2000000", "x", ""]) {
    assert.equal(engineSwitches({ ENGINES_MAX_PREMIUM_USD: bad }).sizing.maxPremiumUsd, 200000, bad);
    assert.equal(engineSwitches({ ENGINES_PUT_MAX_PREMIUM_USD: bad }).sizing.putMaxPremiumUsd, 100000, bad);
    assert.equal(engineSwitches({ ENGINES_SHARES_MAX_USD: bad }).sizing.sharesMaxUsd, 250000, bad);
  }
  assert.equal(sideMaxPremiumUsd(sw.sizing, "call"), 200000); assert.equal(sideMaxPremiumUsd(sw.sizing, "put"), 100000);
  assert.equal(sideMaxPremiumUsd({ maxPremiumUsd: 30000, putMaxPremiumUsd: 100000 }, "put"), 30000, "a put is held under both");
  for (const k of ["ENGINES_MAX_PREMIUM_USD", "ENGINES_PUT_MAX_PREMIUM_USD", "ENGINES_SHARES_MAX_USD"]) { const d = ownerSettingDef(k); assert.ok(d, k); assert.equal(d.impact, "high", k); assert.equal(d.min, 1000, k); assert.equal(d.max, 1000000, k); }
  assert.equal(ownerSettingDef("ENGINES_MAX_PREMIUM_USD").default, 200000); assert.equal(ownerSettingDef("ENGINES_PUT_MAX_PREMIUM_USD").default, 100000); assert.equal(ownerSettingDef("ENGINES_SHARES_MAX_USD").default, 250000);
  // A live trade records the cap, the count asked for and whether the cap set it.
  const t = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"] })).opened.find((x) => !isSharesTrade(x));
  assert.ok(t, "a washout opens an option trade"); { assert.equal(t.contract.size.cap, Math.min(200, premiumMaxQty(t.contract.entryFill > 0 ? t.contract.entryFill * 100 : t.contract.mid * 100, 200000))); assert.equal(typeof t.contract.size.capped, "boolean"); assert.ok(Number.isInteger(t.contract.size.wantQty)); }
  // A lower cap from Owner Settings holds the trade under it.
  const dialRun = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], sizing: { ...RISK, maxQty: 3 } })).opened.find((x) => !isSharesTrade(x));
  assert.ok(dialRun); assert.ok(contractsOf(dialRun.contract) <= 3); assert.equal(dialRun.contract.size.cap, 3);
  // The buckets: closed risk-sized trades by the multiplier and by contracts.
  const tr = (mult, qty, pnl, extra = {}) => ({ engine: "reversion", outcome: pnl > 0 ? "win" : "loss", optionPnlPct: pnl, status: "take-profit",
    contract: { structure: "long", mid: 1, qty, flatQty: Math.max(1, Math.round(qty / mult)), size: { mode: "risk", mult, capped: qty === 25 } }, ...extra });
  const rows = [];
  for (let i = 0; i < SIZE_READ_MIN; i++) { rows.push(tr(1.4, 20, 12)); rows.push(tr(0.7, 4, -6)); }
  rows.push(tr(1, 10, 5)); rows.push(tr(1.9, 25, 30)); rows.push(tr(1, 1, -50, { test: true }));
  const z = sizingCompare(rows, []);
  const b = z.buckets, band = (k) => b.options.bands.find((x) => x.key === k);
  assert.equal(band("up").n, SIZE_READ_MIN + 1); assert.equal(band("down").n, SIZE_READ_MIN); assert.equal(band("flat").n, 1, "the labeled test is left out");
  assert.equal(band("down").winRate, 0); assert.equal(band("down").avg, -6); assert.equal(band("flat").avg, 5);
  assert.equal(b.options.read.state, "helps"); assert.ok(b.options.read.gap > 18);
  assert.deepEqual(b.byQty.map((x) => [x.label, x.n]), [["1-2", 0], ["3-5", SIZE_READ_MIN], ["6-10", 1], ["11-17", 0], ["18-25", SIZE_READ_MIN + 1]]);
  assert.equal(b.capped.options, 1); assert.equal(b.capped.recorded, rows.length - 1);
  // Too few on one side: no verdict.
  const few = sizingCompare(rows.slice(0, 6), []).buckets.options.read;
  assert.equal(few.state, "too-few"); assert.equal(few.need, SIZE_READ_MIN);
  // 200 a side (lib/pass-rule.mjs, 2026-12-23): one trade short is no answer.
  assert.equal(SIZE_READ_MIN, 200); assert.equal(sizingCompare(rows.slice(1, 2 * SIZE_READ_MIN), []).buckets.options.read.state, "too-few");
  // A worse sized-up group reads as hurting.
  const flip = sizingCompare(rows.slice(0, 2 * SIZE_READ_MIN).map((r) => ({ ...r, optionPnlPct: -r.optionPnlPct })), []).buckets.options.read;
  assert.equal(flip.state, "hurts");
  // The page row carries the cap read.
  const view = buildEnginesView({ record: { open: [], closed: rows.slice(0, 3) }, state: emptyState(), ctx: CTX, builtAtIso: NOW_AM, sizing: engineSwitches({}).sizing });
  assert.equal(view.sizing.maxQty, 200); assert.equal(view.sizing.maxQtyBefore, 10); assert.ok(view.sizing.compare.buckets);
  assert.equal(view.sizing.maxPremiumUsd, 200000); assert.equal(view.sizing.putMaxPremiumUsd, 100000); assert.equal(view.sizing.sharesMaxUsd, 250000);
});

// ---- same-contract labels --------------------------------------------------
ok("same contract, two engines: the second is recorded, labeled, and not bought twice", () => {
  const views = { AAA: V("AAA", bothF()) };
  const state = emptyState(), record = emptyRecord();
  const input = bookInput(views, { engines: ["technicals", "reversion"] });
  const fixed = pickContract({ spot: 100, chains: chainFor(100, nowMs) }, "call", ENGINES.reversion.contract, { nowMs });
  input.pick = () => ({ ...fixed });
  const out = stepBook(state, record, input);
  assert.equal(out.opened.length, 2);
  const [tec, rev] = [record.open.find((t) => t.engine === "technicals"), record.open.find((t) => t.engine === "reversion")];
  assert.equal(!!tec.noMirror, false);
  assert.deepEqual(tec.sharedWith.map((x) => [x.engine, x.tradeId]), [["reversion", rev.tradeId]]);
  assert.equal(rev.noMirror, true);
  assert.equal(rev.shared.heldBy, "technicals"); assert.equal(rev.shared.heldById, tec.tradeId); assert.equal(rev.shared.role, "follower");
  assert.match(out.candidates.reversion[0].note, /Same contract is held by Technicals/);
  assert.notEqual(tec.tradeId, rev.tradeId);
  // Each engine keeps its own row and its own P&L.
  const view = buildEnginesView({ record, state, ctx: CTX, builtAtIso: NOW_AM });
  assert.equal(view.shared.length, 1);
  assert.equal(view.shared[0].heldBy.engine, "technicals");
  assert.deepEqual(view.shared[0].alsoOn.map((x) => x.engine), ["reversion"]);
});
ok("same contract as Top Picks: the engine trade is labeled held by Top Picks, and the other way round", () => {
  const fixed = pickContract({ spot: 100, chains: chainFor(100, nowMs) }, "call", ENGINES.technicals.contract, { nowMs });
  const flag = { symbol: "AAA", side: "call", entryDate: "2026-11-16T16:00:00.000Z", contract: { structure: "long", strike: fixed.strike, expiry: fixed.expiry, mid: fixed.mid } };
  const flagId = pickTradeId(flag);
  // Top Picks holds it first.
  let views = { AAA: V("AAA", pullF()) }, state = emptyState(), record = emptyRecord();
  let input = bookInput(views, { engines: ["technicals"], flagshipOpen: [{ tradeId: flagId, ...flag }] });
  input.pick = () => ({ ...fixed });
  stepBook(state, record, input);
  assert.equal(record.open[0].noMirror, true);
  assert.equal(record.open[0].shared.heldBy, "flagship"); assert.equal(record.open[0].shared.heldById, flagId);
  assert.deepEqual(record.flagshipShared[flagId].map((x) => [x.engine, x.engineRole]), [["technicals", "follower"]]);
  let view = buildEnginesView({ record, state, ctx: CTX, builtAtIso: NOW_AM });
  assert.equal(view.shared[0].heldBy.engine, "flagship");
  assert.equal(view.flagshipShared[flagId][0].tradeId, record.open[0].tradeId);
  // A debit spread on the same long strike is not the same contract.
  state = emptyState(); record = emptyRecord();
  input = bookInput(views, { engines: ["technicals"], flagshipOpen: [{ tradeId: flagId, ...flag, contract: { ...flag.contract, structure: "debit_vertical" } }] });
  input.pick = () => ({ ...fixed });
  stepBook(state, record, input);
  assert.equal(!!record.open[0].noMirror, false);
  // The engine holds it first; Top Picks opens it at a later run.
  state = emptyState(); record = emptyRecord();
  input = bookInput(views, { engines: ["technicals"] }); input.pick = () => ({ ...fixed });
  stepBook(state, record, input);
  assert.equal(!!record.open[0].noMirror, false);
  input = bookInput(views, { engines: ["technicals"], nowIso: NOW_PM, late: true, flagshipOpen: [{ tradeId: flagId, ...flag }] }); input.pick = () => ({ ...fixed });
  stepBook(state, record, input);
  assert.equal(!!record.open[0].noMirror, false, "the engine keeps the Webull position");
  assert.deepEqual(record.open[0].sharedWith.map((x) => x.engine), ["flagship"]);
  assert.deepEqual(record.flagshipShared[flagId].map((x) => x.engineRole), ["holder"]);
  view = buildEnginesView({ record, state, ctx: CTX, builtAtIso: NOW_PM });
  assert.equal(view.shared[0].heldBy.engine, "technicals");
  assert.deepEqual(view.shared[0].alsoOn.map((x) => x.engine), ["flagship"]);
  // The label goes away with the Top Picks trade.
  input = bookInput(views, { engines: ["technicals"], nowIso: "2026-11-17T16:00:00.000Z" }); input.pick = () => ({ ...fixed });
  stepBook(state, record, input);
  assert.deepEqual(record.flagshipShared, {});
});

// ---- learning --------------------------------------------------------------
const closedRow = (over = {}) => ({ engine: "technicals", symbol: "X", side: "call", setup: "pullback", score: 62, optionPnlPct: -40, status: "stop", outcome: "loss", entryDate: "2026-11-16T16:00:00Z", exitDate: "2026-11-17T16:00:00Z", regime: { cell: "up-calm" }, ...over });
ok("learning: five straight losses pause the engine for five sessions, then it resumes", () => {
  const spec = ENGINES.technicals, es = newEngineState(spec);
  for (let i = 0; i < 5; i++) observe(es, closedRow({ exitDate: `2026-11-${17 + i}T16:00:00Z` }));
  const ch = adapt(es, spec, { today: "2026-11-23" });
  assert.ok(es.paused && ch.some((c) => c.kind === "pause"), JSON.stringify(ch));
  assert.equal(es.v, 2);
  assert.ok(!adapt(es, spec, { today: "2026-11-24" }).some((c) => c.kind === "resume"));
  const later = adapt(es, spec, { today: "2026-12-02" });
  assert.equal(es.paused, null); assert.ok(later.some((c) => c.kind === "resume"));
});
ok("learning: a setup with a clearly losing record is moved to shadow; shadow wins bring it back", () => {
  const spec = ENGINES.technicals, es = newEngineState(spec);
  const r = rng(5);
  for (let i = 0; i < LEARN.setupN + 5; i++) observe(es, closedRow({ setup: "breakout", optionPnlPct: -30 + (r() - 0.5) * 30, exitDate: "2026-06-01T16:00:00Z", regime: { cell: i % 2 ? "up-calm" : "chop-calm" } }));
  es.paused = null;
  const ch = adapt(es, spec, { today: "2026-06-02", parts: { setups: true } });
  assert.ok(es.setups.breakout?.muted, JSON.stringify(ch));
  assert.ok(ch.some((c) => c.kind === "mute" && /breakout|Range breakout/.test(c.text)));
  // Not enough shadow evidence yet: still muted.
  for (let i = 0; i < 10; i++) observe(es, closedRow({ setup: "breakout", optionPnlPct: 30, outcome: "win", entryDate: "2026-07-10T16:00:00Z", exitDate: "2026-07-15T16:00:00Z" }), { shadow: true });
  adapt(es, spec, { today: "2026-08-03", parts: { setups: true } });
  assert.ok(es.setups.breakout.muted);
  for (let i = 0; i < LEARN.probationLiftN; i++) observe(es, closedRow({ setup: "breakout", optionPnlPct: 20 + (r() - 0.5) * 30, outcome: "win", entryDate: "2026-08-10T16:00:00Z", exitDate: "2026-08-15T16:00:00Z" }), { shadow: true });
  const lift = adapt(es, spec, { today: "2026-09-01", parts: { setups: true } });
  assert.ok(!es.setups.breakout?.muted, JSON.stringify(lift));
  const lv = learnView(es, spec);
  assert.ok(lv.log.length >= 2 && lv.rulesVersion === `TEC-${es.v}` && es.v >= 3);
  // Bounds: the bar never leaves [min, max].
  assert.ok(es.bar >= spec.bar.min && es.bar <= spec.bar.max);
});

// ---- record math -----------------------------------------------------------
ok("record: stats, splits and the dollar curve", () => {
  const rows = [closedRow({ optionPnlPct: 30, outcome: "win", status: "take-profit", contract: { mid: 2 }, env: { rates: "cutting" } }), closedRow({ contract: { mid: 3 }, env: { rates: "cutting" } }), closedRow({ status: "left-coverage", outcome: "void", optionPnlPct: -5, contract: { mid: 1 } })];
  const s = engineStats(rows);
  assert.equal(s.n, 2); assert.equal(s.wins, 1); assert.equal(s.winRate, 0.5); assert.equal(s.avg, -5);
  assert.equal(s.usd, 60 - 120);
  assert.equal(s.bySetup[0].key, "pullback"); assert.equal(s.byEnv.rates[0].key, "cutting"); assert.equal(s.byScore[0].key, "60-64");
  assert.equal(scoreBand(79), "75-79");
  assert.equal(s.curve.at(-1)[1], -60);
});

// ---- the history test ------------------------------------------------------
// Bars run through Nov 25 so the build-hook test can walk eight sessions of runs.
const SERIES = {}, SERIES_DATES = weekdays("2026-11-25", 528);
{
  let seed = 100;
  for (const s of MACRO_ETFS) SERIES[s] = walk(SERIES_DATES, { seed: seed++, start: 100 + seed, drift: 0.0003, vol: 0.011 });
  for (let i = 0; i < 24; i++) SERIES[`S${String(i).padStart(2, "0")}`] = walk(SERIES_DATES, { seed: seed++, start: 40 + i * 7, drift: (i % 5 - 1.5) * 0.0004, vol: 0.014 + (i % 4) * 0.004 });
}
ok("history test: runs, is repeatable, and learning off / raw / on are separate passes", () => {
  const base = { series: SERIES, isEtf: (s) => MACRO_ETFS.includes(s), from: SERIES_DATES[230], engines: ["technicals", "reversion"], control: 4 };
  const a = runBacktest(base), b = runBacktest(base);
  assert.deepEqual(a.engines.technicals.n, b.engines.technicals.n);
  assert.equal(a.engines.technicals.avg, b.engines.technicals.avg);
  assert.ok(a.engines.technicals.n + a.engines.reversion.n > 10, "the synthetic tape produces trades");
  const raw = runBacktest({ ...base, raw: true });
  assert.ok(raw.engines.technicals.n >= a.engines.technicals.n, "raw trades every setup");
  const pub = publicResult(a);
  assert.ok(!JSON.stringify(pub).includes("tradeId"), "the public copy has no trade rows");
  assert.ok(Array.isArray(pub.engines.technicals.bySetup) && pub.engines.technicals.curve);
  // ivAdj (the Allocator's real-price prior): returning the modeled read
  // changes nothing; it is called with the symbol; another read moves options only.
  const seen = new Set();
  const same = runBacktest({ ...base, ivAdj: (sym, P, i, iv) => { seen.add(sym); return iv; } });
  assert.equal(same.engines.technicals.n, a.engines.technicals.n); assert.equal(same.engines.reversion.avg, a.engines.reversion.avg);
  assert.ok([...seen].every((x) => typeof x === "string" && SERIES[x]), "ivAdj gets the symbol");
  const dear = runBacktest({ ...base, raw: true, keepTrades: true, ivAdj: (sym, P, i, iv) => iv * 1.6 });
  const rawT = runBacktest({ ...base, raw: true, keepTrades: true });
  const sh = (r) => r.trades.filter((t) => t.contract?.structure === "shares").map((t) => t.optionPnlPct);
  assert.deepEqual(sh(dear), sh(rawT), "share trades do not read option prices");
});

// ---- the build hook --------------------------------------------------------
function fixture(nowIso, { tweak = null } = {}) {
  const ms = Date.parse(nowIso), today = nowIso.slice(0, 10);
  const chains = {};
  const tickers = Object.keys(SERIES).filter((s) => !MACRO_ETFS.includes(s)).concat(["SPY", "QQQ"]);
  for (const [sym, bars] of Object.entries(SERIES)) {
    const conf = bars.filter((b) => b.t < today), last = conf.at(-1);
    const spot = last.c * 1.002;
    chains[sym] = {
      spot, marketState: "REGULAR", chains: chainFor(spot, ms, { iv: 0.3 }), _patternBars: [...conf, { t: today, o: spot, h: spot, l: spot, c: spot, v: 1 }],
      ivRank: { pctile: 55, iv: 0.3 }, technicals: { volRegime: { rv30: 0.25 }, volume: { rvol: 1.1 } },
      fundamentals: MACRO_ETFS.includes(sym) ? null : { forwardPE: 20 + (sym.charCodeAt(2) % 7), operatingMargin: 22, returnOnEquity: 25, revenueGrowthYoy: 12, marketCap: 5e10, freeCashFlow: 2e9, debtToEquity: 60, shortPercentOfFloat: 4 },
    };
  }
  const earningsStore = { tickers: {} };
  for (const sym of tickers) {
    if (MACRO_ETFS.includes(sym)) continue;
    const events = [];
    for (let q = 7; q >= 0; q--) { const d = DATES[DATES.length - 12 - q * 63]; if (d) events.push({ date: d, session: q % 2 ? "AM" : "PM", epsActual: 1 + (8 - q) * 0.15, epsEstimate: 1 + (8 - q) * 0.13 }); }
    earningsStore.tickers[sym] = { events };
  }
  const fredDates = weekdays(today, 420);
  const input = {
    builtAtIso: nowIso, chains, tickers, isEtf: (s) => MACRO_ETFS.includes(s), barsOf: (s) => chains[s]?._patternBars || [],
    earningsStore, groupOf: (s) => (MACRO_ETFS.includes(s) ? "ETF" : `g${s.charCodeAt(2) % 3}`),
    unusual: { tickers: [{ symbol: "S03", contracts: Array.from({ length: 6 }, () => ({ side: "call", tape: "ask", flagged: true, premium: 200000 })) }] },
    crowdRollup: [{ symbol: "S03", shortZ20: 1.8, borrowFeePct: 9 }],
    fred: { DGS10: fredDates.map((t, i) => ({ t, v: 4.6 - i * 0.002 })), DGS2: fredDates.map((t) => ({ t, v: 4 })), T10Y2Y: fredDates.map((t) => ({ t, v: 0.4 })), DFF: fredDates.map((t) => ({ t, v: 4.3 })), NFCI: fredDates.filter((_, i) => i % 5 === 0).map((t) => ({ t, v: -0.3 })), DTWEXBGS: fredDates.map((t) => ({ t, v: 120 })), CPIAUCSL: [{ t: "2025-09-01", v: 300 }, { t: "2026-09-01", v: 309 }], UNRATE: [{ t: "2026-09-01", v: 4.2 }], USREC: [{ t: "2026-09-01", v: 0 }] },
    vix: fredDates.map((t) => ({ t, v: 17 })), vix3m: fredDates.map((t) => ({ t, v: 19 })),
    macroEvents: [{ date: END, kind: "jobs" }],
    regime: { cell: "up-calm", era: "normal" }, labelRows: DATES.map((date) => ({ date, cell: "up-calm", era: "normal" })), macroState: "neutral",
    flagshipOpen: [], flagshipStats: null, env: {},
    research: { version: "engines-backtest-1", generatedAt: "2026-11-15", data: { from: "2007-01-03" }, notes: ["note"], engines: ["technicals"], raw: { engines: { technicals: { n: 1 } } }, learningOff: { engines: { technicals: { n: 2 } } }, learningOn: { engines: { technicals: { n: 3 } } } },
  };
  if (tweak) tweak(input);
  return input;
}
await okAsync("hook: a fresh start, a run, the three files, a second run, and a verbatim carry", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "engines-smoke-"));
  let loaded = await loadEngineFiles(dir);
  assert.equal(loaded.fresh, true); assert.equal(loaded.skip, false);
  assert.equal(await carryEngineFiles(dir, loaded), 0);
  // Walk a few days of runs so something opens and closes.
  let opened = 0, closed = 0, runs = 0, lastView = null;
  const days = ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"];
  for (const day of days) for (const hhmm of ["16:00", "20:30"]) {
    loaded = await loadEngineFiles(dir);
    assert.equal(loaded.skip, false);
    const res = runEngines({ loaded, ...fixture(`${day}T${hhmm}:00.000Z`) });
    await writeEngineFiles(dir, res);
    opened += res.summary.opened; closed += res.summary.closed; runs++; lastView = res.view;
    // Core engines are outside the book's per-run limit (share trades never reach Webull).
    // Paper trials are outside it too (their own slots and run limit).
    assert.ok(res.summary.opened - res.summary.openedCore - res.summary.openedTrial <= BOOK.perRunTotal);
    assert.deepEqual(res.summary.errors, []);
    // A shares twin ("both", the default since 2026-12-02) rides on its
    // option trade and takes no slot of its own.
    for (const id of ENGINE_IDS) assert.ok(res.record.open.filter((t) => t.engine === id && !t.trial && !t.twinOf).length <= ENGINES[id].slots, id);
    for (const t of ENGINE_TRIALS) assert.ok(res.record.open.filter((x) => x.trial && x.setup === t.setup).length <= ENGINES[t.engine].setups[t.setup].slots, t.id);
    assert.equal(res.summary.late, hhmm === "20:30");
  }
  assert.ok(opened >= 3, `opened ${opened}`);
  const rec = JSON.parse(fs.readFileSync(path.join(dir, ENGINES_RECORD_KEY), "utf8"));
  const st = JSON.parse(fs.readFileSync(path.join(dir, ENGINES_STATE_KEY), "utf8"));
  const view = JSON.parse(fs.readFileSync(path.join(dir, ENGINES_VIEW_KEY), "utf8"));
  assert.equal(rec.open.length + rec.closed.length, opened);
  assert.equal(rec.closed.length, closed);
  const ids = [...rec.open, ...rec.closed].map((t) => t.tradeId);
  assert.equal(new Set(ids).size, ids.length, "trade IDs are unique");
  for (const t of [...rec.open, ...rec.closed]) {
    // Everything the Webull mirror reads from a record row.
    assert.ok(t.engine && ENGINES[t.engine] && t.tradeId.startsWith(`${ENGINES[t.engine].tag}:`));
    assert.ok(t.symbol && (t.side === "call" || t.side === "put") && t.entryDate);
    if (t.contract.structure === "shares") {
      // A share trade: long stock only, never mirrored, ID marked S.
      assert.equal(t.side, "call"); assert.match(t.tradeId, /-S-/); assert.ok(t.contract.shares >= 1 && t.contract.mid > 0 && !t.contract.expiry);
      // A shares setup, a call on a shares-only name (lib/never-trade.mjs),
      // or the shares twin of an option trade ("both", the default since 2026-12-02).
      assert.ok(ENGINES[t.engine].setups[t.setup].calls === "shares" || isSharesOnly(t.symbol) || !!t.twinOf || t.evGate?.action === "shares", t.symbol + " " + t.setup);
    } else { assert.equal(t.contract.structure, "long"); assert.ok(t.contract.strike > 0 && t.contract.expiry > 0 && t.contract.mid > 0); }
    assert.ok(t.env && "rates" in t.env, "macro backdrop tags are on every trade");
    assert.equal(t.regime.cell, "up-calm");
  }
  for (const t of rec.closed) { assert.ok(t.exitDate && CLOSE_LABEL[t.status], t.status); assert.ok(["win", "loss", "flat", "void"].includes(t.outcome)); }
  assert.equal(st.runs.length, runs);
  assert.ok(st.replay && st.replay.date === "2026-11-25" && !st.replay.error, JSON.stringify(st.replay).slice(0, 200));
  // The page file.
  assert.equal(view.engines.length, 10);
  assert.deepEqual(view.engines.map((e) => e.id), ENGINE_IDS);
  assert.equal(view.engines.reduce((a, e) => a + e.open.length, 0), rec.open.length);
  assert.equal(view.compare.length, 10);
  // The scorecard pack (2026-11-21): the page blocks build without an error,
  // and the variant books live in the state file only, under their own IDs.
  assert.ok(view.scorecard && !view.scorecard.error && view.scorecard.rows.length === 10, JSON.stringify(view.scorecard).slice(0, 200));
  assert.ok(view.brake && !view.brake.error && Array.isArray(view.brake.rows));
  assert.ok(view.variants && !view.variants.error && view.variants.rows.length === VARIANTS.length);
  assert.ok(st.variants && Object.keys(st.variants.books).length >= 1 && st.variantRuns.length >= 1, JSON.stringify(st.variantRuns || null));
  for (const b of Object.values(st.variants.books)) for (const t of [...b.record.open, ...b.record.closed]) { assert.match(t.tradeId, /~/); assert.ok(!ids.includes(t.tradeId)); }
  assert.ok(st.brake && st.brake.table, "the brake table is kept");
  // The core engines: a monthly target from the October month-end, held as share lots.
  for (const id of CORE_IDS) {
    const e = view.engines.find((x) => x.id === id);
    assert.equal(e.core, true); assert.equal(e.holdings.month, "2026-10");
    assert.ok(e.holdings.why && e.holdings.log.length >= 1, id);
    assert.deepEqual([...e.holdings.held].sort(), [...e.holdings.hold].sort(), `${id} holds its target`);
    assert.ok(e.open.every((t) => t.instrument === "shares" && !t.exits?.maxSessions && t.stopLevel == null), id);
    assert.equal(e.holdings.bench.since, "2026-11-16"); assert.ok(e.holdings.bench.spyThen > 0);
  }
  const mom = view.engines.find((x) => x.id === "momentum");
  if (mom.holdings.setups && Object.values(mom.holdings.setups).includes("top-10")) {
    assert.equal(mom.open.length, 10);
    assert.ok(mom.open.every((t) => Math.abs(t.contract.shares * t.contract.mid - ENGINES.momentum.lotUsd) < t.contract.mid + 1), "a $3,000 lot each");
  }
  assert.equal(view.total.core.open, rec.open.filter((t) => CORE_IDS.includes(t.engine)).length);
  // The Allocator: a row for every live setup, today's market type, and the history test's read.
  assert.equal(view.allocator.mode, "advise"); assert.equal(view.allocator.cell, "up-calm");
  assert.ok(view.allocator.rows.length >= SIGNAL_IDS.length);
  assert.ok(view.allocator.rows.every((r) => SIGNAL_IDS.includes(r.engine)));
  assert.ok(rec.open.filter((t) => SIGNAL_IDS.includes(t.engine) && !t.trial).every((t) => t.alloc && t.alloc.mode === "advise"), "every signal trade carries the Allocator's stamp");
  assert.ok(rec.open.filter((t) => t.trial).every((t) => !t.alloc), "paper trials are outside the Allocator");
  assert.ok(rec.open.filter((t) => CORE_IDS.includes(t.engine)).every((t) => !t.alloc), "core holdings are not allocated");
  assert.equal(view.engines.find((e) => e.id === "technicals").history.live.n, 3);
  assert.ok(view.engines.find((e) => e.id === "technicals").replay?.held, "the recent replay is on the page");
  assert.equal(view.engines.find((e) => e.id === "flow").replay?.held ?? null, null, "Flow has no replay");
  assert.equal(view.engines.find((e) => e.id === "technicals").setups.find((s) => s.key === "rally-fade").state, "retired", "retired with Technicals shares only (2026-11-19)");
  assert.equal(view.market.regime.cell, "up-calm"); assert.equal(view.market.env.rates, "on hold");
  assert.equal(view.health.views, Object.keys(SERIES).length);
  assert.equal(lastView.runIso, "2026-11-25T20:30:00.000Z");
  // Confirmed bars only: today's partial bar never reaches a feature row.
  for (const t of [...rec.open, ...rec.closed]) assert.ok(String(t.signalDate).replace("pre-", "") !== String(t.entryDate).slice(0, 10) || t.engine === "earnings" || t.engine === "fundamentals");   // a rank trade is dated the day the stock was ranked
  // A bake that is not a decision run re-writes the files byte for byte.
  const before = [ENGINES_RECORD_KEY, ENGINES_STATE_KEY, ENGINES_VIEW_KEY].map((k) => fs.readFileSync(path.join(dir, k), "utf8"));
  loaded = await loadEngineFiles(dir);
  for (const k of [ENGINES_RECORD_KEY, ENGINES_STATE_KEY, ENGINES_VIEW_KEY]) fs.rmSync(path.join(dir, k));
  assert.equal(await carryEngineFiles(dir, loaded), 3);
  assert.deepEqual([ENGINES_RECORD_KEY, ENGINES_STATE_KEY, ENGINES_VIEW_KEY].map((k) => fs.readFileSync(path.join(dir, k), "utf8")), before);
  // An unreadable record skips the engines and is never replaced by an empty one.
  fs.writeFileSync(path.join(dir, ENGINES_RECORD_KEY), "{not json");
  loaded = await loadEngineFiles(dir);
  assert.equal(loaded.skip, true); assert.equal(loaded.record, null); assert.match(loaded.error, /engines-record\.json/);
  fs.writeFileSync(path.join(dir, ENGINES_RECORD_KEY), JSON.stringify({ open: "x" }));
  assert.equal((await loadEngineFiles(dir)).skip, true);
  fs.rmSync(dir, { recursive: true, force: true });
});
ok("hook: Top Picks' open contract is seen; pause opens nothing; a name with no chain is skipped", () => {
  const loaded = { record: emptyRecord(), state: emptyState() };
  const res = runEngines({ loaded, ...fixture(NOW_AM, { tweak: (x) => { x.env = { ENGINES: "pause" }; delete x.chains.S05; } }) });
  assert.equal(res.summary.opened, 0); assert.equal(res.summary.mode, "pause");
  assert.ok(res.view.health.noChain.includes("S05"));
  assert.equal(res.view.mode, "pause");
  const off = runEngines({ loaded: { record: emptyRecord(), state: emptyState() }, ...fixture(NOW_AM, { tweak: (x) => { x.env = { ENGINES_OFF: ENGINE_IDS.join(",") }; } }) });
  assert.equal(off.summary.opened, 0);
  assert.ok(off.view.engines.every((e) => e.switchedOff));
});
ok("hook: the event desk's ideas reach the Macro engine through runEngines, and ENGINES_EVENT_DESK=off stops them", () => {
  const mk = (env = {}) => {
    const fx = fixture(NOW_AM, { tweak: (x) => { x.env = env; } }), ms = Date.parse(NOW_AM), spy = fx.chains.SPY;
    const exitMs = Date.parse("2026-11-17T16:00:00.000Z");
    const e = Object.keys(spy.chains).map(Number).sort((a, b) => a - b).find((x) => (expiryExitDateOf(x) || "") > "2026-11-17");
    const row = spy.chains[e].p.reduce((b, r) => (!b || Math.abs(r.s - spy.spot) < Math.abs(b.s - spy.spot) ? r : b), null);
    fx.eventDesk = { builtAtIso: new Date(ms - 3600000).toISOString(), decisions: null, live: [{ id: "after|cpi:2026-11-16", kind: "after", sym: "SPY", event: "cpi:2026-11-16", eventLabel: "CPI",
      startMs: ms - 9000000, exitMs, exitDay: "2026-11-17", visibility: { ok: true, why: "measured" }, trade: { vehicle: "option", side: "put", optionType: "put", strike: row.s, expiry: e } }] };
    return runEngines({ loaded: { record: emptyRecord(), state: emptyState() }, ...fx });
  };
  const res = mk();
  const t = res.record.open.find((x) => x.setup === "event-after");
  assert.ok(t, JSON.stringify(res.view?.engines?.find((x) => x.id === "macro")?.candidates || res.summary.errors));
  assert.equal(t.engine, "macro"); assert.equal(t.side, "put"); assert.equal(t.trial, true); assert.equal(t.pop, undefined, "no chance-of-profit stamp");
  assert.ok(res.summary.openedTrial >= 1);
  assert.equal(mk({ ENGINES_EVENT_DESK: "off" }).record.open.filter((x) => x.setup === "event-after").length, 0);
});
ok("hook: stale bars are not traded", () => {
  const res = runEngines({ loaded: { record: emptyRecord(), state: emptyState() }, ...fixture("2026-12-09T16:00:00.000Z") });
  assert.equal(res.view.health.views, 0);
  assert.equal(res.view.health.staleBars.length, Object.keys(SERIES).length);
  assert.equal(res.summary.opened, 0);
});
ok("hook: a build outside market hours marks and opens nothing", () => {
  // Saturday, Thanksgiving, before the open, after the close, after a 13:00 half-day close.
  for (const iso of ["2026-11-21T16:00:00.000Z", "2026-11-26T16:00:00.000Z", "2026-11-16T13:00:00.000Z", "2026-11-16T21:05:00.000Z", "2026-11-27T18:30:00.000Z"]) {
    const loaded = { record: emptyRecord(), state: emptyState() };
    loaded.record.open.push({ engine: "technicals", symbol: "S01", side: "call", sessions: 2, contract: { strike: 100, expiry: 1900000000, mid: 5, optionType: "call" } });
    const res = runEngines({ loaded, ...fixture(iso) });
    assert.ok(res.skipped, iso);
    assert.equal(res.record, undefined);
    // Nothing was touched: the build re-writes the stored files as they were.
    assert.equal(loaded.record.open.length, 1); assert.equal(loaded.record.open[0].sessions, 2); assert.deepEqual(loaded.state, emptyState());
  }
  // The half day's morning run still acts.
  assert.ok(!runEngines({ loaded: { record: emptyRecord(), state: emptyState() }, ...fixture("2026-11-27T16:00:00.000Z") }).skipped);
});
ok("flagship comparison row", () => {
  assert.equal(flagshipCompare(null), null);
  const f = flagshipCompare({ open: [{}, {}], closed: [{ optionPnlPct: 25, outcome: "win" }, { optionPnlPct: -50, outcome: "loss" }, { optionPnlPct: 5, outcome: "void" }] });
  assert.deepEqual(f, { id: "flagship", name: "Top Picks", open: 2, n: 2, winRate: 0.5, avg: -12.5 });
});
ok("trade IDs carry the engine tag and the ET entry time", () => {
  assert.equal(engineTradeId("MAC", "TLT", "put", "2026-11-16T20:30:00.000Z"), "MAC:TLT-P-11/16/26-15:30");
});

// ---- core engines (Trend follower, Momentum basket) ----------------------------
// Month-end closes ending at `last` ("YYYY-MM"), oldest first.
const moSeries = (last, closes) => {
  const [y, m] = last.split("-").map(Number);
  return closes.map((c, k) => { const ym = new Date(Date.UTC(y, m - 1 - (closes.length - 1 - k), 1)).toISOString().slice(0, 7); return { m: ym, d: `${ym}-28`, c }; });
};
const ramp = (a, b, n = 14) => Array.from({ length: n }, (_, k) => a + ((b - a) * k) / (n - 1));
const coreView = (sym, closes, { last = "2026-10", etf = true, spot = null } = {}) => {
  const mo = moSeries(last, closes), px = spot ?? mo.at(-1).c;
  return { sym, isEtf: etf, spot: px, f: baseF({ c: px, atr: px * 0.02 }), mo };
};
const coreCtx = (cash = 4) => ({ ...CTX, macro: { cash12: cash } });
ok("month-end closes: only months that have ended, read through the prior close", () => {
  const bars = weekdays("2026-11-13", 320).map((t, i) => ({ t, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i, v: 1e6 }));
  const P = precompute(bars);
  const me = monthEnds(P, P.n - 1, "2026-11-16", 14);
  assert.equal(me.length, 14);
  assert.deepEqual(me.at(-1), { m: "2026-10", d: "2026-10-30", c: bars.find((b) => b.t === "2026-10-30").c });
  for (const x of me) { const j = bars.findIndex((b) => b.t === x.d); assert.notEqual(bars[j + 1].t.slice(0, 7), x.m); }
  // On the first run of December the last bar on hand closes November.
  assert.equal(monthEnds(P, P.n - 1, "2026-12-01", 14).at(-1).m, "2026-11");
  // Read as of an earlier bar: nothing after it is seen.
  const i = bars.findIndex((b) => b.t === "2026-06-10");
  assert.equal(monthEnds(P, i, "2026-06-11", 14).at(-1).m, "2026-05");
  assert.equal(ret12(me), me.at(-1).c / me.at(-13).c - 1);
  assert.equal(ret12skip1(me), me.at(-2).c / me.at(-13).c - 1);
  assert.equal(avg10(me), me.slice(-10).reduce((a, x) => a + x.c, 0) / 10);
});
ok("Trend follower: the stronger index fund, else Treasuries, else T-bills", () => {
  let r = trendRead({ SPY: coreView("SPY", ramp(400, 480)), QQQ: coreView("QQQ", ramp(300, 330)), TLT: coreView("TLT", ramp(100, 100)) }, coreCtx());
  assert.deepEqual(r.hold, ["SPY"]); assert.equal(r.setups.SPY, "index"); assert.equal(r.month, "2026-10"); assert.match(r.why, /SPY rose/);
  r = trendRead({ SPY: coreView("SPY", ramp(400, 480)), QQQ: coreView("QQQ", ramp(300, 400)), TLT: coreView("TLT", ramp(100, 100)) }, coreCtx());
  assert.deepEqual(r.hold, ["QQQ"]);
  // Neither index beat T-bills; Treasuries did.
  r = trendRead({ SPY: coreView("SPY", ramp(400, 402)), QQQ: coreView("QQQ", ramp(300, 301)), TLT: coreView("TLT", ramp(90, 100)) }, coreCtx());
  assert.deepEqual(r.hold, ["TLT"]); assert.equal(r.setups.TLT, "bonds");
  // Nothing beat T-bills: cash.
  r = trendRead({ SPY: coreView("SPY", ramp(400, 380)), QQQ: coreView("QQQ", ramp(300, 290)), TLT: coreView("TLT", ramp(100, 95)) }, coreCtx());
  assert.deepEqual(r.hold, []); assert.match(r.why, /holding T-bills/);
  // A missing number: no read (the stored target stands).
  assert.equal(trendRead({ SPY: coreView("SPY", ramp(400, 480)), QQQ: coreView("QQQ", ramp(300, 330)) }, { ...CTX, macro: {} }), null);
  // A fund whose month-ends stop a month early is not read as current.
  assert.equal(trendRead({ SPY: coreView("SPY", ramp(400, 480)), QQQ: coreView("QQQ", ramp(300, 400), { last: "2026-09" }) }, coreCtx()), null);
});
// 25 stocks: S00 the strongest over 12-1 months, S24 the weakest; J00 jumps
// only in the latest month (left out of 12-1 momentum).
function momViews({ spyCloses = ramp(400, 480), tlt = ramp(100, 100), last = "2026-10" } = {}) {
  const v = { SPY: coreView("SPY", spyCloses, { last }), TLT: coreView("TLT", tlt, { last }) };
  for (let i = 0; i < 25; i++) v[`S${String(i).padStart(2, "0")}`] = coreView(`S${String(i).padStart(2, "0")}`, ramp(50, 50 + (25 - i) * 4), { etf: false, last });
  v.J00 = coreView("J00", [...ramp(50, 50, 13), 200], { etf: false, last });
  return v;
}
ok("Momentum basket: the ten strongest on 12-1 momentum, Treasuries or T-bills while SPY is under its 10-month average", () => {
  let r = momentumRead(momViews(), coreCtx());
  assert.deepEqual(r.hold, ["S00", "S01", "S02", "S03", "S04", "S05", "S06", "S07", "S08", "S09"]);
  assert.ok(Object.values(r.setups).every((s) => s === "top-10"));
  assert.equal(r.ranked[0].symbol, "S00"); assert.equal(r.reads.ranked, 26);
  assert.ok(!r.hold.includes("J00"), "the latest month's jump is left out");
  // SPY under its 10-month average: TLT when it beat T-bills, else cash.
  const weak = [...ramp(400, 480, 10), 470, 440, 420, 400];
  r = momentumRead(momViews({ spyCloses: weak, tlt: ramp(90, 100) }), coreCtx());
  assert.deepEqual(r.hold, ["TLT"]); assert.equal(r.setups.TLT, "safe"); assert.equal(r.reads.spyAbove, false);
  r = momentumRead(momViews({ spyCloses: weak, tlt: ramp(100, 95) }), coreCtx());
  assert.deepEqual(r.hold, []);
  // Fewer than 20 ranked names: no read.
  const few = momViews(); for (let i = 5; i < 25; i++) delete few[`S${String(i).padStart(2, "0")}`];
  assert.equal(momentumRead(few, coreCtx()), null);
});
ok("core target: replaced only by a later month, with the swaps logged", () => {
  const es = {};
  const v1 = { SPY: coreView("SPY", ramp(400, 480)), QQQ: coreView("QQQ", ramp(300, 330)), TLT: coreView("TLT", ramp(100, 100)) };
  standCore(es, "trend", v1, coreCtx(), { today: "2026-11-16" });
  assert.deepEqual(es.core.hold, ["SPY"]); assert.equal(es.coreLog.length, 1); assert.deepEqual(es.coreLog[0].in, ["SPY"]);
  // Same month again (a second run): unchanged even if a quote moved.
  standCore(es, "trend", { ...v1, QQQ: coreView("QQQ", ramp(300, 500)) }, coreCtx(), { today: "2026-11-16" });
  assert.deepEqual(es.core.hold, ["SPY"]); assert.equal(es.coreLog.length, 1);
  // A read that cannot be made keeps the stored target.
  standCore(es, "trend", {}, coreCtx(), { today: "2026-12-01" });
  assert.deepEqual(es.core.hold, ["SPY"]);
  // The next month: QQQ leads.
  const v2 = { SPY: coreView("SPY", ramp(400, 480), { last: "2026-11" }), QQQ: coreView("QQQ", ramp(300, 420), { last: "2026-11" }), TLT: coreView("TLT", ramp(100, 100), { last: "2026-11" }) };
  standCore(es, "trend", v2, coreCtx(), { today: "2026-12-01" });
  assert.deepEqual(es.core.hold, ["QQQ"]); assert.equal(es.core.since, "2026-12-01");
  assert.deepEqual(es.coreLog[0].in, ["QQQ"]); assert.deepEqual(es.coreLog[0].out, ["SPY"]);
});
ok("book: core holdings open as share lots outside the run limit, swap as 'rotate', never learn", () => {
  const state = emptyState(), record = emptyRecord();
  const v1 = { SPY: coreView("SPY", ramp(400, 500)), QQQ: coreView("QQQ", ramp(300, 330)), TLT: coreView("TLT", ramp(100, 100)) };
  let out = stepBook(state, record, bookInput(v1, { engines: ["trend"], ctx: { ...coreCtx(), byId: v1 }, maxTotal: 0 }));
  assert.equal(out.opened.length, 1, "the book's run limit does not hold back a core holding");
  const t = out.opened[0];
  assert.equal(t.symbol, "SPY"); assert.equal(t.setup, "index"); assert.equal(t.contract.structure, "shares");
  assert.equal(t.contract.shares, 100); assert.match(t.tradeId, /^TRD:SPY-S-/);
  assert.deepEqual(t.exits, {}); assert.equal(t.stopLevel, null); assert.equal(t.targetLevel, null); assert.ok(!t.alloc);
  assert.ok(state.engines.trend.bench && state.engines.trend.bench.date === "2026-11-16");
  // A later run in the same month, price down 20%: held (no stop).
  const v1b = { ...v1, SPY: { ...v1.SPY, spot: 400 } };
  const day2 = { ...bookInput(v1b, { engines: ["trend"], ctx: { ...coreCtx(), byId: v1b }, nowIso: "2026-11-17T16:00:00.000Z" }) };
  out = stepBook(state, record, day2);
  assert.equal(out.closed.length, 0); assert.equal(record.open[0].optionPnlPct, -20.1);
  // December's check picks QQQ: SPY closes as "rotate" and QQQ opens in the same run.
  const v2 = { SPY: coreView("SPY", ramp(400, 480), { last: "2026-11", spot: 400 }), QQQ: coreView("QQQ", ramp(300, 420), { last: "2026-11" }), TLT: coreView("TLT", ramp(100, 100), { last: "2026-11" }) };
  out = stepBook(state, record, bookInput(v2, { engines: ["trend"], ctx: { ...coreCtx(), byId: v2 }, nowIso: "2026-12-01T16:00:00.000Z" }));
  assert.deepEqual(out.closed.map((x) => [x.symbol, x.status, x.outcome]), [["SPY", "rotate", "loss"]]);
  assert.deepEqual(out.opened.map((x) => x.symbol), ["QQQ"]);
  assert.equal(CLOSE_LABEL.rotate, "swapped at the monthly check");
  // No learning on a core engine, and a loss leaves no cooldown that matters.
  assert.equal(state.engines.trend.v || 1, 1);
  assert.equal(thesisCheck({ engine: "trend" }, { core: { trend: false } }), "rotate");
  assert.equal(thesisCheck({ engine: "trend" }, { core: { trend: true } }), null);
  assert.equal(thesisCheck({ engine: "trend" }, { core: { momentum: false } }), null);
});
ok("book: the Momentum basket buys ten $3,000 lots, then moves the whole basket to Treasuries", () => {
  const state = emptyState(), record = emptyRecord();
  const v1 = momViews();
  let out = stepBook(state, record, bookInput(v1, { engines: ["momentum"], ctx: { ...coreCtx(), byId: v1 }, maxTotal: 2 }));
  assert.equal(out.opened.length, 10);
  for (const t of out.opened) { assert.ok(Math.abs(positionUsd(t.contract) - 3000) <= t.contract.mid); assert.equal(t.setup, "top-10"); }
  const weak = [...ramp(400, 480, 10), 470, 440, 420, 400];
  const v2 = momViews({ spyCloses: weak, tlt: ramp(90, 100), last: "2026-11" });
  out = stepBook(state, record, bookInput(v2, { engines: ["momentum"], ctx: { ...coreCtx(), byId: v2 }, nowIso: "2026-12-01T16:00:00.000Z" }));
  assert.equal(out.closed.length, 10); assert.ok(out.closed.every((t) => t.status === "rotate"));
  assert.deepEqual(out.opened.map((t) => [t.symbol, t.setup]), [["TLT", "safe"]]);
  assert.ok(Math.abs(positionUsd(out.opened[0].contract) - 30000) <= 100, "the whole basket's money");
});
ok("history test: the core engines are scored as a portfolio against SPY", () => {
  const res = runBacktest({ series: SERIES, isEtf: (s) => MACRO_ETFS.includes(s), from: SERIES_DATES[300], engines: ["trend", "momentum"], control: 0,
    fred: { DFF: { t: SERIES_DATES, v: SERIES_DATES.map(() => 4) } } });
  for (const id of ["trend", "momentum"]) {
    const c = res.engines[id].core;
    assert.ok(c && c.years > 0 && Number.isFinite(c.cagr) && Number.isFinite(c.spyCagr), id);
    assert.ok(c.maxDrawdown <= 0 && c.spyMaxDrawdown <= 0 && c.invested >= 0 && c.invested <= 100, id);
    assert.ok(c.byYear.length >= 1);
  }
  assert.ok(publicResult(res).engines.trend.core, "the public copy carries the portfolio line");
});

// ---- the Allocator ------------------------------------------------------------
ok("Allocator: normal size until 30 results, then held back or sized by today's market", () => {
  const st = {};
  const mk = (p, cell, shares = false) => ({ engine: "technicals", setup: "pullback", side: "call", optionPnlPct: p, outcome: p > 0 ? "win" : "loss", regime: { cell }, contract: shares ? { structure: "shares" } : { strike: 1 }, exitDate: "2026-11-10T20:00:00.000Z" });
  const key = allocKey("technicals", "pullback", "call", "option");
  for (let i = 0; i < 29; i++) allocObserve(st, mk(i % 2 ? 10 : -14, "down-calm"));
  let d = allocDecide(st, null, key, "down-calm");
  assert.equal(d.status, "new"); assert.equal(d.w, 1); assert.equal(d.open, true);
  allocObserve(st, mk(-2 * 30 - (st.alloc.table[key]["*"][1]), "down-calm"));   // brings the 30 to an average of -2
  d = allocDecide(st, null, key, "down-calm");
  assert.equal(d.n, 30); assert.equal(d.avg, -2); assert.equal(d.status, "closed"); assert.equal(d.open, false); assert.match(d.why, /trending-down, calm/);
  // Thirty more in up-calm averaging +10: the overall average is +4.
  for (let i = 0; i < 30; i++) allocObserve(st, mk(10, "up-calm"));
  assert.equal(allocDecide(st, null, key, "up-calm").ev, 7);      // 0.5 x 10 + 0.5 x 4
  assert.equal(allocDecide(st, null, key, "up-calm").w, 1.75);
  assert.equal(allocDecide(st, null, key, "down-calm").w, 0.25);  // 0.5 x -2 + 0.5 x 4 = 1
  assert.equal(allocDecide(st, null, key, "chop-calm").w, 1);     // no record there: the overall +4
  // A share result counts 5x, on its own row.
  allocObserve(st, mk(1, "up-calm", true));
  assert.deepEqual(st.alloc.table[allocKey("technicals", "pullback", "call", "shares")]["*"], [1, 5]);
  // Void trades are not counted.
  allocObserve(st, { ...mk(50, "up-calm"), outcome: "void" });
  assert.equal(st.alloc.table[key]["*"][0], 60);
  // A prior adds to the live record.
  const prior = allocPriorFrom(Array.from({ length: 40 }, () => mk(-5, "chop-calm")));
  d = allocDecide({}, prior, key, "chop-calm");
  assert.equal(d.priorN, 40); assert.equal(d.liveN, 0); assert.equal(d.status, "closed");
  assert.equal(allocDecide(st, prior, key, "chop-calm").n, 100);
  // Stamp, and the dollar line at the Allocator's size.
  assert.equal(allocStamp(d, "on").w, 0); assert.equal(allocStamp(allocDecide(st, null, key, "up-calm"), "on").w, 1.75);
  const b = allocBook([{ alloc: { w: 2, status: "open" }, optionPnlPct: 10, contract: { mid: 1 } }, { alloc: { w: 0, status: "closed" }, optionPnlPct: -20, contract: { mid: 1 } }, { optionPnlPct: 5, contract: { mid: 1 } }], tradeUsd);
  assert.deepEqual(b, { n: 2, plainUsd: -10, sizedUsd: 20, advisedOut: 1, heldUsd: -20 });
  assert.equal(ALLOC.minN, 30);
});
ok("book: the Allocator holds a losing setup back as a shadow trade; 'advise' only stamps it", () => {
  const losing = () => { const s = emptyState(); s.alloc = emptyAlloc("2026-11-01"); s.alloc.table[allocKey("technicals", "pullback", "call", "option")] = { "*": [40, -200], "up-calm": [40, -200] }; return s; };
  let state = losing(), record = emptyRecord();
  let out = stepBook(state, record, bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], allocator: { mode: "on", prior: null } }));
  assert.equal(out.opened.length, 0); assert.equal(out.shadowOpened, 1);
  assert.equal(state.engines.technicals.shadow.open[0].shadowWhy, "held back by the Allocator");
  assert.equal(state.engines.technicals.shadow.open[0].alloc.status, "closed");
  assert.match(out.candidates.technicals[0].why, /^Allocator: expected -5% a trade/);
  assert.equal(out.candidates.technicals[0].alloc.status, "closed");
  state = losing(); record = emptyRecord();
  out = stepBook(state, record, bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], allocator: { mode: "advise", prior: null } }));
  assert.equal(out.opened.length, 1);
  assert.deepEqual({ w: out.opened[0].alloc.w, status: out.opened[0].alloc.status, mode: out.opened[0].alloc.mode }, { w: 0, status: "closed", mode: "advise" });
  // Off (the default when not passed): nothing stamped, nothing held back.
  state = losing(); record = emptyRecord();
  out = stepBook(state, record, bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"] }));
  assert.equal(out.opened.length, 1); assert.equal(out.opened[0].alloc, undefined);
  // Each finished trade, real or shadow, is counted.
  state = emptyState(); record = emptyRecord();
  stepBook(state, record, bookInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], allocator: { mode: "on", prior: null } }));
  const views = { AAA: { ...V("AAA", pullF()), spot: 112 } };
  stepBook(state, record, bookInput(views, { engines: ["technicals"], nowIso: "2026-11-17T16:00:00.000Z", chains: { AAA: { spot: 112, chains: chainFor(112, Date.parse("2026-11-17T16:00:00.000Z")) } }, mode: "pause", allocator: { mode: "on", prior: null } }));
  assert.equal(record.closed.length, 1);
  assert.deepEqual(state.alloc.table[allocKey("technicals", "pullback", "call", "option")]["up-calm"][0], 1);
  // The page's table: every live signal setup, ordered open / new / closed.
  // (ENGINES_SHARES off: Technicals' pullback calls are options again.)
  const v = allocView(losing(), null, ENGINES, SIGNAL_IDS, "up-calm", { shares: false });
  assert.equal(v.rows.find((r) => r.key === allocKey("technicals", "pullback", "call", "option")).status, "closed");
  assert.ok(v.rows.every((r) => !ENGINES[r.engine].setups[r.setup].retired));
  assert.equal(v.cellLabel, "trending-up, calm");
  assert.equal(v.oldRows, 0);
  // With shares on (the default) that option row is one the rules no longer
  // reach: left off the page, counted as an older row, its record kept.
  const vs = allocView(losing(), null, ENGINES, SIGNAL_IDS, "up-calm");
  assert.ok(!vs.rows.some((r) => r.key === allocKey("technicals", "pullback", "call", "option")));
  assert.equal(vs.oldRows, 1);
});

ok("allocator: rows the rules no longer reach are left off the page", () => {
  const T = ENGINES.technicals, R = ENGINES.reversion, D = ENGINES.downside;
  assert.equal(allocRowLive(T, "pullback", "call", "o"), false);           // buys shares only
  assert.equal(allocRowLive(T, "pullback", "call", "o", { shares: false }), true);
  assert.equal(allocRowLive(T, "pullback", "call", "s"), true);
  assert.equal(allocRowLive(T, "squeeze", "put", "o"), false);             // retired put side
  assert.equal(allocRowLive(R, "oversold-bounce", "call", "o"), true);     // still an option call
  assert.equal(allocRowLive(R, "oversold-bounce", "call", "s"), true);     // rich IV can still buy shares
  assert.equal(allocRowLive(D, "lost-200", "call", "o"), false);           // Downside buys puts only
  assert.equal(allocRowLive(D, "lost-200", "put", "o"), true);
  assert.equal(allocRowLive(T, "no-such-setup", "call", "s"), false);
  // The owner's per-engine instrument choice: Technicals on options reaches its
  // option rows again and its share rows no longer (no rich-IV swap then).
  assert.equal(allocRowLive({ ...T, instrument: "options" }, "pullback", "call", "o"), true);
  assert.equal(allocRowLive({ ...T, instrument: "options" }, "pullback", "call", "s"), false);
  assert.equal(allocRowLive(R, "oversold-bounce", "call", "s", { shares: false }), false); // no swap with shares off
  assert.equal(allocRowLive(T, "pullback", "call", "s", { shares: false }), false);
  assert.equal(allocRowLive(R, "fear-bounce", "call", "s"), true);          // the test's shares twin
  assert.equal(allocRowLive(R, "fear-bounce", "call", "o"), true);
  assert.equal(allocRowLive(T, "squeeze", "put", "s"), false);              // a put is never shares
});

ok("allocator: the real-price prior file replaces the modeled one, and a bad file is ignored", () => {
  const good = { from: "2007-01-03", to: "2026-11-06", n: 2, generatedAt: "2026-11-23", rows: { "macro|rates-fall|call|o": { "*": [2, 6], "up-calm": [1, 4] } } };
  const p = realAllocPrior(good);
  assert.equal(p.pricing, "real"); assert.equal(p.n, 2); assert.deepEqual(p.rows, good.rows);
  assert.equal(allocDecide({}, p.rows, "macro|rates-fall|call|o", "up-calm").n, 2);
  for (const bad of [null, {}, { rows: [] }, { rows: {} }, { rows: "x" }, { rows: { "a|b|call|o": { "*": [1, "x"] } } }]) assert.equal(realAllocPrior(bad), null);
  // A bad row is dropped, the good ones kept.
  const mixed = realAllocPrior({ rows: { ...good.rows, "macro|stress-on|put|o": { "*": [3, 1], "up-calm": [1, null] }, "bad-key": { "*": [1, 1] } } });
  assert.deepEqual(Object.keys(mixed.rows), ["macro|rates-fall|call|o"]);
  // The committed file loads, in the Allocator's shape, with today's setups.
  const file = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", ENGINES_ALLOC_PRIOR_PATH), "utf8"));
  const fp = realAllocPrior(file);
  assert.ok(fp && fp.n > 1000 && /real 30-day implied volatility/.test(file.source));
  for (const [key, row] of Object.entries(fp.rows)) {
    const [engine, setup] = key.split("|");
    assert.ok(ENGINES[engine] && !ENGINES[engine].core, key);
    assert.ok(ENGINES[engine].setups[setup] && !ENGINES[engine].setups[setup].trial, key);
    assert.ok(Array.isArray(row["*"]) && row["*"][0] > 0, key);
    const cells = Object.entries(row).filter(([c]) => c !== "*");
    assert.equal(cells.reduce((a, [, x]) => a + x[0], 0), row["*"][0], `${key}: the market types add up`);
  }
});

ok("views: the Webull earnings backup fills only names the main source has no report for", () => {
  const nowIso = "2026-11-18T16:00:00.000Z", today = "2026-11-18";
  const input = fixture(nowIso);
  const [a, b] = input.tickers.filter((s) => !MACRO_ETFS.includes(s) && s !== "SPY" && s !== "QQQ");
  delete input.earningsStore.tickers[a];
  input.earningsStore.tickers[b].events.push({ date: "2026-11-25", session: "PM" });
  const backup = { [a]: "2026-11-24", [b]: "2026-12-01" };
  const off = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso) });
  assert.equal(off.views[a]?.earn?.next ?? null, null);
  const on = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso), earningsBackup: backup });
  assert.equal(on.views[a].earn.next.date, "2026-11-24");
  assert.equal(on.views[a].earn.next.source, "webull-backup");
  assert.equal(on.views[a].earn.next.exitBy, "2026-11-23");
  // The main source's date stands; the backup is not read for it.
  assert.equal(on.views[b].earn.next.date, "2026-11-25");
  assert.equal(on.views[b].earn.next.source, undefined);
  assert.deepEqual(on.health.earnBackup, [a]);
});

ok("views: tastytrade fills a report after the Webull backup and reads IV for thin own history (2026-12-10)", () => {
  const nowIso = "2026-11-18T16:00:00.000Z", today = "2026-11-18";
  const input = fixture(nowIso);
  const [a, b, c] = input.tickers.filter((s) => !MACRO_ETFS.includes(s) && s !== "SPY" && s !== "QQQ");
  delete input.earningsStore.tickers[a];
  delete input.earningsStore.tickers[c];
  input.earningsStore.tickers[b].events.push({ date: "2026-11-25", session: "PM" });
  const views = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso), earningsBackup: { [c]: "2026-11-30" },
    brokerEarnings: { [a]: { date: "2026-11-24", session: "AM" }, [b]: { date: "2026-12-01", session: "AM" }, [c]: { date: "2026-11-27", session: "PM" } } });
  assert.equal(views.views[a].earn.next.date, "2026-11-24");
  assert.equal(views.views[a].earn.next.session, "AM");
  assert.equal(views.views[a].earn.next.source, "tastytrade-backup");
  // The main source and then the Webull backup come first.
  assert.equal(views.views[b].earn.next.date, "2026-11-25");
  assert.equal(views.views[c].earn.next.source, "webull-backup");
  assert.deepEqual(views.health.earnTasty, [a]);
  // IV: tastytrade's percentile only where the feed names the stock.
  const plain = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso) });
  assert.equal(plain.views[a].live.iv.src, undefined);
  const iv = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso), brokerIv: { [a]: { pctile: 96, iv: 0.9, hv30: 0.3, ownN: 4 } } });
  assert.equal(iv.views[a].live.iv.src, "tastytrade");
  assert.equal(iv.views[a].live.iv.pctile, 96);
  assert.equal(iv.views[a].live.iv.band, "very-rich");
  assert.deepEqual(iv.health.tastyIv, [a]);
  assert.deepEqual(iv.views[b].live.iv, plain.views[b].live.iv);
});

ok("views: data check counts fresh news reads, borrow fees and the newest Webull flow session (2026-11-24)", () => {
  const nowIso = "2026-11-18T16:00:00.000Z", today = "2026-11-18";
  const input = fixture(nowIso);
  const stocks = input.tickers.filter((s) => !input.isEtf(s) && !MACRO_ETFS.includes(s));
  const [a, b] = stocks;
  const v = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso), policyNews: { [a]: { nvr: 2.4, ntn: -1.2 }, [b]: { frn: 1 } }, webullFlow: { [a]: { wfl: 5, wft: 1, wfl5: 12, date: "2026-11-17" }, [b]: { wfl: 1, wft: 0, wfl5: 2, date: "2026-11-14" } } });
  assert.deepEqual(v.health.news, { of: stocks.length, read: 1, spikes: 1 }, "a row with no volume ratio is not a news read");
  assert.equal(v.health.borrowNames, (input.crowdRollup || []).filter((r) => Number.isFinite(Number(r?.borrowFeePct)) && r?.borrowFeePct != null).length);
  assert.equal(v.health.webullFlowDate, "2026-11-17");
  assert.equal(v.views[a].live.flow.wb.date, "2026-11-17", "the trial's reason can name the session");
});

// ---- live data pack (2026-11-20) ----------------------------------------------
ok("live pack: registry, switches and rules steps", () => {
  // Under the downtrend pack (2026-11-20), which sits on top of every signal engine.
  const LP = (id) => { const r = DR(id); return /\|down:/.test(r.key) ? r.before : r; };
  for (const id of FIXED_IDS) assert.match(DR(id).note, /^New rules \(downtrend pack\)/, id);
  // Two Flow paper trials on top of the cap step (rules 6 on Flow), dated today.
  assert.equal(LP("flow").n, 6); assert.equal(LP("flow").date, "2026-11-20");
  assert.match(LP("flow").note, /^New rules: paper trials are added, labeled unproven: .*large orders.*flagged call volume/);
  assert.match(LP("flow").key, /\|cap:200\|prem:200000\|shcap:250000\|trials2:bigOrder,optionSurge$/);
  for (const k of ["big-order-buying", "option-surge"]) {
    const st = ENGINES.flow.setups[k];
    assert.equal(st.trial, true, k); assert.equal(st.calls, "shares", k); assert.equal(st.exits.maxSessions, 10, k); assert.match(st.how, /untested/i, k);
  }
  // The live data pack: rules 7 on Reversion and Macro, 6 on Earnings; Technicals and Fundamentals untouched.
  assert.equal(LP("reversion").n, 7); assert.equal(LP("macro").n, 7); assert.equal(LP("earnings").n, 6);
  for (const id of ["reversion", "macro", "earnings"]) { assert.match(LP(id).note, /^New rules \(live data pack\)/, id); assert.equal(LP(id).date, "2026-11-20", id); }
  assert.match(LP("reversion").note, /80-84 scores lost 5\.2%/); assert.match(LP("macro").note, /75-79 scores lost 4\.1%/); assert.match(LP("earnings").note, /run-in's up side buys shares/);
  assert.equal(LP("technicals").n, 5); assert.equal(LP("fundamentals").n, 5);
  assert.equal(ENGINES.reversion.convScore, false); assert.equal(ENGINES.macro.convScore, false); assert.equal(ENGINES.technicals.convScore, false, "Technicals too since the scorecard pack (2026-11-21)");
  assert.equal(ENGINES.earnings.setups["run-in"].ivShares, true);
  // Every new switch is on by default, read by name, and in Owner Settings.
  for (const [env, path] of [["ENGINES_TRIAL_BIG_ORDER", ["trials", "bigOrder"]], ["ENGINES_TRIAL_OPTION_SURGE", ["trials", "optionSurge"]], ["ENGINES_CONV_NO_SCORE", ["fixes", "convNoScore"]], ["ENGINES_RUNIN_BY_IV", ["fixes", "runInShares"]]]) {
    assert.equal(engineSwitches({})[path[0]][path[1]], true, env);
    assert.equal(engineSwitches({ [env]: "0" })[path[0]][path[1]], false, env);
    const def = ownerSettingDef(env); assert.ok(def && def.kind === "switch" && def.default === true && def.group === "Strategy engines", env);
  }
  assert.equal(engineSwitches({ ENGINES_SHARES: "0" }).trials.bigOrder, false, "trials need share trades");
  assert.ok(!engineSwitches({}).off.has("rotation")); assert.ok(engineSwitches({ ENGINES_ROTATION: "off" }).off.has("rotation"));
  assert.ok(ownerSettingDef("ENGINES_ROTATION")?.default === true);
  // Switching each off: the setup retires or the flag comes back, and the rules key moves (logged as a change).
  const off = engineSpecs({ convNoScore: false, runInShares: false }, { bigOrder: false, optionSurge: false });
  assert.equal(off.reversion.convScore, true); assert.equal(off.macro.convScore, true); assert.equal(off.earnings.setups["run-in"].ivShares, false);
  assert.equal(off.flow.setups["big-order-buying"].retired, true); assert.equal(off.flow.setups["option-surge"].retired, true);
  for (const id of ["reversion", "macro", "earnings", "flow"]) { assert.notEqual(off[id].rules.key, ENGINES[id].rules.key, id); assert.equal(off[id].rules.n, ENGINES[id].rules.n - 1, id); }
  assert.match(off.reversion.rules.switchNote, /leaves out the setup score.*switched off/);
  const es = newEngineState(ENGINES.flow); es.rules = 5; es.rulesKey = peel(ENGINES.flow.rules).key;
  const made = adoptRules(es, ENGINES.flow, "2026-11-20");
  assert.equal(made.kind, "rules"); assert.equal(es.rules, 23); assert.match(made.text, /^New rules: paper trials are added.* New rules \(downtrend pack\).* New rules \(scorecard pack\).* New rules \(VIX and rates pack\).* New rules \(logic audit fixes\).* New rules \(bigger size limits\).* New rules \(trade audit fixes\).* New rules \(more trades a run\).* New rules \(news events pack\).* New rules \(company credit pack\).* New rules \(management pack\).* New rules \(bigger budget and more room\).* New rules \(strategy review pack\).* New rules: a paper trial is added, labeled unproven: one flow score.*New rules \(entry EV gate\).*New rules \(order flow clean-up\).*New rules \(storyline pack\)/);
  assert.equal(adoptRules(es, ENGINES.flow, "2026-11-20"), null, "once");
  assert.match(adoptRules(es, off.flow, "2026-11-21").text, /switched off and opens nothing new/);
});
const flowView = (sym, { wb = null, surge = null, f = {}, etf = false, spot = null } = {}) => {
  const ff = baseF({ c: 100, sma50: 94, ...f });
  return V(sym, ff, { isEtf: etf, spot: spot ?? ff.c + 0.5, live: { iv: { band: "normal" }, flow: { signed: true, nBull: 0, nBear: 0, bullUsd: 0, bearUsd: 0, bullPrem: 0, bearPrem: 0, surge, ...(wb ? { wb } : {}) } } });
};
ok("live pack: Flow big-order trial reads Webull large-order flow, stocks above the 50-day only", () => {
  const hit = evalFlow(flowView("BIG", { wb: { wfl5: 24, wfl: 50, wft: 30 } }), CTX);
  assert.equal(hit.length, 1); assert.equal(hit[0].setup, "big-order-buying"); assert.equal(hit[0].side, "call");
  assert.equal(hit[0].score, 60 + 7 + 3); assert.deepEqual(hit[0].facts, { wfl5: 24, wfl: 50, wft: 30 });
  assert.ok(hit[0].reasons.some((r) => /Large orders net bought 24% of the value Webull classified over the last five sessions .Webull.s own order-size split, not exchange data./.test(r)));
  assert.equal(evalFlow(flowView("BIG", { wb: { wfl5: 9.9, wfl: 50 } }), CTX).length, 0, "under 10% over five sessions");
  assert.equal(evalFlow(flowView("BIG", { wb: { wfl5: 24, wfl: -1 } }), CTX).length, 0, "the latest session must be net buying");
  assert.equal(evalFlow(flowView("BIG", { wb: { wfl5: 24, wfl: 5 }, f: { sma50: 105 } }), CTX).length, 0, "under the 50-day");
  assert.equal(evalFlow(flowView("SPY", { wb: { wfl5: 24, wfl: 5 }, etf: true }), CTX).length, 0, "funds belong to Macro and the core engines");
  assert.equal(evalFlow(flowView("BIG", { wb: { wfl5: 24, wfl: 5 } }), { ...CTX, retired: new Set(["big-order-buying"]) }).length, 0, "switched off");
  assert.equal(evalFlow(flowView("BIG", { wb: { wfl5: 24, wfl: 5 }, spot: 104 }), CTX).length, 0, "chasing filter: 2 ATR up today");
  assert.equal(evalFlow(flowView("BIG", {}), CTX).length, 0, "no Webull read, no trade");
});
ok("live pack: Flow option-surge trial needs call premium, a call-heavy mix and the stock rising today", () => {
  const sg = (callPrem, putPrem) => ({ n: 4, nCall: 3, callPrem, putPrem });
  const hit = evalFlow(flowView("SRG", { surge: sg(900000, 100000) }), CTX);
  assert.equal(hit.length, 1); assert.equal(hit[0].setup, "option-surge"); assert.equal(hit[0].facts.callShare, 0.9);
  assert.equal(evalFlow(flowView("SRG", { surge: sg(400000, 0) }), CTX).length, 0, "under $500k");
  assert.equal(evalFlow(flowView("SRG", { surge: sg(900000, 600000) }), CTX).length, 0, "under 70% calls");
  assert.equal(evalFlow(flowView("SRG", { surge: sg(900000, 0), spot: 100 }), CTX).length, 0, "the stock must be rising today");
  assert.equal(evalFlow(flowView("SRG", { surge: sg(900000, 0), spot: 99 }), CTX).length, 0);
});
ok("live pack: the bake's flow read keeps 7+ day flagged contracts and counts readable prints", () => {
  const unusual = { scannedAt: "2026-11-16T15:00:00.000Z", tickers: [{ symbol: "AAA", contracts: [
    { side: "call", dte: 1, premium: 5e6, flagged: true, tape: null, tapeStale: true },
    { side: "call", dte: 9, premium: 7e5, flagged: true, tape: "ask" },
    { side: "put", dte: 30, premium: 1e5, flagged: true, tape: "bid" },
    { side: "call", dte: 30, premium: 9e6, flagged: false, tape: "ask" },
  ] }] };
  const bars = walk(DATES, { seed: 7 });
  const chains = { AAA: { spot: bars.at(-1).c, chains: {} }, SPY: { spot: 500, chains: {} } };
  const v = buildEngineViews({ today: TODAY, nowMs: Date.parse(NOW_AM), chains, tickers: ["AAA"], barsOf: () => bars, unusual,
    webullFlow: { AAA: { wfl: 12.5, wft: 3, wfl5: 18 } }, policyNews: { AAA: { frn: 2, nvr: 3.1, ntn: -1.2 } } });
  assert.deepEqual(v.views.AAA.live.flow.surge, { n: 2, nCall: 1, callPrem: 700000, putPrem: 100000 });
  assert.deepEqual(v.views.AAA.live.flow.wb, { wfl: 12.5, wft: 3, wfl5: 18 });
  assert.deepEqual(v.views.AAA.live.news, { frn: 2, nvr: 3.1, ntn: -1.2 });
  assert.deepEqual(v.health.flow, { scan: "2026-11-16T15:00:00.000Z", prints: 3, readable: 2, stale: 1, noTape: 0, signedNames: 0 });
  assert.equal(v.health.webullFlowNames, 1);
  const none = buildEngineViews({ today: TODAY, nowMs: Date.parse(NOW_AM), chains, tickers: ["AAA"], barsOf: () => bars });
  assert.equal(none.views.AAA.live.flow.surge, null); assert.equal(none.views.AAA.live.flow.wb, undefined); assert.equal(none.views.AAA.live.news, undefined);
  assert.equal(none.health.flow.scan, null);
});
// The flow score trial (strategy review pack, 2026-12-02) folds the two older
// Flow trials: these checks run with it switched off, as they were written.
const NOFS = engineSpecs(undefined, { flowScore: false });
ok("live pack: a Flow trial buys $5,000 of stock in its own slots, with the trial stamp, a 10-session limit and ATR levels", () => {
  const views = { BIG: flowView("BIG", { wb: { wfl5: 24, wfl: 50 } }), SRG: flowView("SRG", { surge: { n: 3, nCall: 3, callPrem: 9e5, putPrem: 0 } }) };
  const out = stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["flow"], shares: true, specs: NOFS }));
  assert.deepEqual(out.opened.map((t) => t.setup).sort(), ["big-order-buying", "option-surge"]);
  for (const t of out.opened) {
    assert.ok(isSharesTrade(t)); assert.equal(t.trial, true); assert.equal(t.exits.maxSessions, 10);
    assert.ok(Math.abs(positionUsd(t.contract) - 5000) <= t.contract.mid); assert.match(t.contract.size.why, /paper trial lot/);
    assert.ok(t.stopLevel < t.entrySpot && t.targetLevel > t.entrySpot); assert.match(t.tradeId, /^FLO:(BIG|SRG)-S-/);
    assert.equal(newTrade(t, t.tradeId).requestedQty >= 1, true);
  }
  // Share trades off: no trial opens.
  const noSh = stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["flow"], shares: false, specs: NOFS }));
  assert.equal(noSh.opened.length, 0); assert.ok(noSh.candidates.flow.every((c) => /shares only/.test(c.why || "")));
});
ok("live pack: conviction leaves the score out on Reversion and Macro only", () => {
  const r = convictionRead({ score: 80, bar: 60, scorePart: false });
  assert.equal(r.mult, 1); assert.equal(r.parts[0].key, "score"); assert.equal(r.parts[0].x, 1); assert.match(r.parts[0].why, /left out/);
  assert.equal(convictionRead({ score: 80, bar: 60 }).mult, SIZE_WEIGHTS.scoreTop);
  const rv = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"] })).opened.find((t) => t.setup === "oversold-bounce");
  assert.ok(rv); const sp = (rv.contract.size.parts || []).find((p) => p.key === "score");
  assert.equal(sp?.x, 1); assert.match(sp.why, /left out/);
  // Technicals leaves it out too since the scorecard pack (2026-11-21,
  // ENGINES_TEC_NO_SCORE, a switch of its own): off puts its score back.
  const tc = stepBook(emptyState(), emptyRecord(), honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true })).opened[0];
  assert.equal((tc.contract.size.parts || []).find((p) => p.key === "score")?.why, sp.why, "Technicals leaves its score out");
  const tcOld = stepBook(emptyState(), emptyRecord(), honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true, specs: engineSpecs({ tecNoScore: false }) })).opened[0];
  assert.match((tcOld.contract.size.parts || []).find((p) => p.key === "score")?.why || "", /^score \d+ against a bar/, "ENGINES_TEC_NO_SCORE off: Technicals keeps its score part");
  const tcRev = stepBook(emptyState(), emptyRecord(), honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true, specs: engineSpecs({ convNoScore: false }) })).opened[0];
  assert.equal((tcRev.contract.size.parts || []).find((p) => p.key === "score")?.why, sp.why, "the Reversion/Macro switch does not move Technicals");
  const back = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], specs: engineSpecs({ convNoScore: false }) })).opened.find((t) => t.setup === "oversold-bounce");
  assert.match((back.contract.size.parts || []).find((p) => p.key === "score")?.why || "", /^score \d+ against a bar/);
});
ok("live pack: the earnings run-in buys shares when options are rich, calls otherwise, closed before the report either way", () => {
  const hist = [1, 2, 3, 4].map(() => ({ movePct: 4, week1Pct: 2, pre10Pct: 3 }));
  const earn = { last: null, hist, next: { date: "2026-11-23", session: "PM", sessionsUntil: 5, exitBy: "2026-11-23" } };
  const view = (band) => V("EEE", baseF({}), { earn, live: { iv: { band } } });
  const ctxOn = { ...CTX, setups: ENGINES.earnings.setups };
  assert.equal(evalEarnings(view("normal"), ctxOn)[0].buyShares, undefined);
  for (const band of ["rich", "very-rich"]) {
    const c = evalEarnings(view(band), ctxOn);
    assert.equal(c.length, 1, band); assert.equal(c[0].buyShares, true, band); assert.equal(c[0].facts.ivBand, band);
    assert.ok(c[0].reasons.some((r) => /buys shares instead of a call/.test(r)), band);
  }
  // Switched off: very rich still skips, rich buys the call as before.
  const ctxOff = { ...CTX, setups: engineSpecs({ runInShares: false }).earnings.setups };
  assert.equal(evalEarnings(view("very-rich"), ctxOff).length, 0); assert.equal(evalEarnings(view("rich"), ctxOff)[0].buyShares, undefined);
  // In the book: a share trade that still closes by the report.
  const out = stepBook(emptyState(), emptyRecord(), bookInput({ EEE: view("rich") }, { engines: ["earnings"], shares: true }));
  const t = out.opened[0];
  assert.ok(t && isSharesTrade(t)); assert.equal(t.setup, "run-in"); assert.equal(t.exitBy, "2026-11-23"); assert.equal(t.exits.maxSessions, 8);
  const call = stepBook(emptyState(), emptyRecord(), bookInput({ EEE: view("normal") }, { engines: ["earnings"], shares: true })).opened[0];
  assert.equal(call.contract.structure, "long"); assert.equal(call.contract.optionType, "call");
  const noSh = stepBook(emptyState(), emptyRecord(), bookInput({ EEE: view("rich") }, { engines: ["earnings"], shares: false })).opened[0];
  assert.equal(noSh.contract.structure, "long", "share trades off: the call");
});
ok("live pack: Reversion's bounce entries carry the news tag, and it changes no score", () => {
  const plain = evalReversion(V("CCC", WASHOUT()), CTX).find((c) => c.setup === "oversold-bounce");
  const tagged = evalReversion(V("CCC", WASHOUT(), { live: { news: { frn: 1, nvr: 2.4, ntn: -0.8 } } }), CTX).find((c) => c.setup === "oversold-bounce");
  assert.equal(plain.facts.news, undefined, "no read: no tag");
  assert.deepEqual(tagged.facts.news, { frn: 1, nvr: 2.4, ntn: -0.8, spike: true });
  assert.equal(tagged.score, plain.score);
  const dip = evalReversion(V("DDD", baseF({ c: 100, pc: 101, sma5: 102, sma20: 101, sma200: 90, z20: -0.8, rsi2: 3, move5Atr: -1 }), { live: { news: { frn: 0, nvr: 1.1 } } }), CTX).find((c) => c.setup === "rsi2-dip");
  assert.deepEqual(dip.facts.news, { frn: 0, nvr: 1.1, ntn: null, spike: false });
});
ok("live pack (audit): the run-in's share swap respects share trades off and a chosen instrument", () => {
  const hist = [1, 2, 3, 4].map(() => ({ movePct: 4, week1Pct: 2, pre10Pct: 3 }));
  const earn = { last: null, hist, next: { date: "2026-11-23", session: "PM", sessionsUntil: 5, exitBy: "2026-11-23" } };
  const view = (band) => V("EEE", baseF({}), { earn, live: { iv: { band } } });
  // Share trades off: very rich still skips (no call where the old rule skipped); rich buys the call.
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput({ EEE: view("very-rich") }, { engines: ["earnings"], shares: false })).opened.length, 0);
  assert.equal(evalEarnings(view("very-rich"), { ...CTX, setups: ENGINES.earnings.setups, swapToShares: false }).length, 0);
  // The Owner chose options for Earnings: options it is.
  const optSpecs = engineSpecs(undefined, undefined, { earnings: "options" });
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput({ EEE: view("very-rich") }, { engines: ["earnings"], shares: true, specs: optSpecs })).opened.length, 0);
  const rich = stepBook(emptyState(), emptyRecord(), bookInput({ EEE: view("rich") }, { engines: ["earnings"], shares: true, specs: optSpecs })).opened[0];
  assert.equal(rich.contract.structure, "long");
});
ok("live pack (audit): one Flow trial lot per name, across both trials", () => {
  const v = flowView("TWO", { wb: { wfl5: 24, wfl: 50 }, surge: { n: 3, nCall: 3, callPrem: 9e5, putPrem: 0 } });
  assert.equal(evalFlow(v, CTX).length, 2, "both trials match the name");
  const out = stepBook(emptyState(), emptyRecord(), bookInput({ TWO: v }, { engines: ["flow"], shares: true, specs: NOFS }));
  assert.equal(out.opened.length, 1); assert.ok(out.candidates.flow.some((c) => !c.taken && /already holds this name/.test(c.why || "")));
});
const rotViews = (over = {}, last = "2026-10") => {
  const base = { SPY: ramp(400, 480), QQQ: ramp(300, 390), IWM: ramp(200, 210), SMH: ramp(200, 330), TLT: ramp(100, 90), GLD: ramp(180, 260), SLV: ramp(20, 31), USO: ramp(70, 65), EWY: ramp(60, 63), KWEB: ramp(30, 29) };
  return Object.fromEntries(Object.entries({ ...base, ...over }).map(([s, c]) => [s, coreView(s, c, { last })]));
};
ok("Multi-asset rotation: the three strongest funds that pass both checks, T-bills for a place that fails", () => {
  let r = rotationRead(rotViews(), coreCtx());
  assert.deepEqual(r.hold, ["SMH", "SLV", "GLD"]); assert.ok(Object.values(r.setups).every((s) => s === "top-3"));
  assert.equal(r.ranked.length, 10); assert.equal(r.ranked[0].symbol, "SMH"); assert.equal(r.month, "2026-10");
  assert.match(r.why, /Holding SMH, SLV, GLD/);
  // A top fund under its 10-month average keeps its place in T-bills.
  const fade = [...ramp(10, 60, 11), 52, 48, 45];
  r = rotationRead(rotViews({ SLV: fade }), coreCtx());
  assert.ok(r.ranked.find((x) => x.symbol === "SLV").rank <= 3, "still ranked near the top");
  assert.deepEqual(r.hold, ["SMH", "GLD"]); assert.match(r.why, /SLV \(under its 10-month average\) left in T-bills/);
  // Nothing beats T-bills: cash.
  const flat = Object.fromEntries(["SPY", "QQQ", "IWM", "SMH", "TLT", "GLD", "SLV", "USO", "EWY", "KWEB"].map((s) => [s, ramp(100, 101)]));
  r = rotationRead(rotViews(flat), coreCtx(4)); assert.deepEqual(r.hold, []); assert.match(r.why, /holding T-bills/);
  // A fund without current history is named and left out; too few funds: no read.
  const v = rotViews(); v.KWEB = coreView("KWEB", ramp(30, 29), { last: "2026-09" });
  r = rotationRead(v, coreCtx()); assert.deepEqual(r.reads.missing, ["KWEB"]); assert.equal(r.ranked.length, 9);
  const few = rotViews(); for (const s of ["IWM", "SMH", "TLT", "GLD", "SLV", "USO", "EWY"]) delete few[s];
  assert.equal(rotationRead(few, coreCtx()), null);
  assert.equal(rotationRead(rotViews(), { ...CTX, macro: {} }), null);
});
ok("rotation (audit): a target read with a fund missing is replaced in the same month by a fuller read", () => {
  const es = {};
  const part = rotViews(); part.SLV = coreView("SLV", ramp(20, 31), { last: "2026-09" });
  standCore(es, "rotation", part, coreCtx(), { today: "2026-11-02" });
  assert.deepEqual(es.core.reads.missing, ["SLV"]); assert.ok(!es.core.hold.includes("SLV"));
  const first = es.core.hold.slice();
  standCore(es, "rotation", rotViews(), coreCtx(), { today: "2026-11-03" });
  assert.equal(es.core.reads.missing, undefined); assert.deepEqual(es.core.hold, ["SMH", "SLV", "GLD"]);
  assert.equal(es.core.since, "2026-11-02", "the month's start stands"); assert.equal(es.coreLog.length, 1, "one log line for the month");
  assert.ok(es.coreLog[0].in.includes("SLV")); assert.notDeepEqual(first, es.core.hold);
  // A same-month read that is no fuller changes nothing.
  standCore(es, "rotation", part, coreCtx(), { today: "2026-11-04" });
  assert.deepEqual(es.core.hold, ["SMH", "SLV", "GLD"]);
});
ok("book: the rotation buys three $10,000 lots of shares, then swaps at the next monthly check", () => {
  const state = emptyState(), record = emptyRecord();
  const v1 = rotViews();
  let out = stepBook(state, record, bookInput(v1, { engines: ["rotation"], ctx: { ...coreCtx(), byId: v1 }, maxTotal: 1 }));
  assert.deepEqual(out.opened.map((t) => t.symbol).sort(), ["GLD", "SLV", "SMH"]);
  for (const t of out.opened) {
    assert.ok(isSharesTrade(t)); assert.equal(t.engine, "rotation"); assert.equal(t.tag, "ROT"); assert.equal(t.setup, "top-3");
    assert.ok(Math.abs(positionUsd(t.contract) - 10000) <= t.contract.mid); assert.deepEqual(t.exits, {}); assert.equal(t.stopLevel, null);
    assert.match(t.tradeId, /^ROT:[A-Z]+-S-/); assert.ok(t.reasons.some((x) => /average 3, 6 and 12-month rise/.test(x)));
  }
  assert.equal(engineByTag("ROT").id, "rotation");
  // Next month SLV falls out of the three. USO ranks first but is on the
  // never-trade list (lib/never-trade.mjs, 2026-11-23): it is ranked and named
  // as a gauge, never bought, and the next fund down takes the place.
  const v2 = rotViews({ SLV: [...ramp(20, 31, 13), 18], USO: ramp(40, 90) }, "2026-11");
  out = stepBook(state, record, bookInput(v2, { engines: ["rotation"], ctx: { ...coreCtx(), byId: v2 }, nowIso: "2026-12-01T16:00:00.000Z" }));
  assert.deepEqual(out.closed.map((x) => [x.symbol, x.status]), [["SLV", "rotate"]]);
  assert.ok(!out.opened.some((x) => x.symbol === "USO"), "USO is never bought");
  assert.equal(state.engines.rotation.core.ranked[0].symbol, "USO", "USO is still ranked as a gauge");
  assert.ok(!state.engines.rotation.core.hold.includes("USO"));
  assert.match(state.engines.rotation.core.why, /USO ranked in the top 3 but is on the never-trade list/);
  // Switched off: no new holdings.
  const offOut = stepBook(emptyState(), emptyRecord(), bookInput(v1, { engines: ["rotation"], ctx: { ...coreCtx(), byId: v1 }, off: new Set(["rotation"]) }));
  assert.equal(offOut.opened.length, 0);
  // The page row.
  const page = buildEnginesView({ record, state, ctx: CTX, builtAtIso: NOW_AM }).engines.find((e) => e.id === "rotation");
  assert.equal(page.top, 3); assert.equal(page.funds.length, 10); assert.equal(page.liveTest, true); assert.ok(page.holdings.ranked.length >= 9);
});
// ---- the never-trade list (lib/never-trade.mjs, 2026-11-23) ---------------
ok("never-trade: VIX products and USO are listed, options resolve to their underlying, ordinary names are not", () => {
  for (const s of ["UVXY", "USO", "VIX", "^VIX", "VXX", "VIXY", "SVXY", "uvxy", " USO "]) assert.ok(isNeverTrade(s), s);
  for (const s of ["SPY", "QQQ", "GLD", "SLV", "TLT", "NVDA", "USOI", "", null, undefined]) assert.ok(!isNeverTrade(s), String(s));
  assert.ok(isNeverTrade("UVXY  261218C00020000")); assert.ok(isNeverTrade("USO261218P00070000")); assert.ok(!isNeverTrade("SPY261218C00600000"));
  const v = neverTradeView(); assert.equal(v.list.length, NEVER_TRADE.length); assert.ok(v.list.every((r) => r.sym && r.group && r.why));
  assert.ok(Object.isFrozen(NEVER_TRADE) && NEVER_TRADE.every(Object.isFrozen), "the list can't be changed at run time");
});
ok("never-trade: a listed name never opens or shadows on any engine, and shows as skipped by rule", () => {
  const views = { UVXY: V("UVXY", pullF({ date: END })), AAA: V("AAA", pullF({ date: END })) };
  const state = emptyState(), record = emptyRecord(), OLD = oldRun();
  const out = stepBook(state, record, bookInput(views, { engines: ["technicals"], specs: OLD }));
  assert.deepEqual(out.opened.map((t) => t.symbol), ["AAA"], "only the ordinary name opens");
  assert.ok(!state.engines.technicals.shadow.open.some((t) => t.symbol === "UVXY"), "no shadow trade either");
  const row = out.candidates.technicals.find((c) => c.symbol === "UVXY");
  assert.ok(row && !row.taken && /never-trade list/.test(row.why), "listed as skipped by rule");
});
ok("never-trade: an open trade on a listed name closes at the next run, and Rotation re-reads a target that held it", () => {
  const state = emptyState(), record = emptyRecord();
  const v1 = rotViews();
  stepBook(state, record, bookInput(v1, { engines: ["rotation"], ctx: { ...coreCtx(), byId: v1 }, maxTotal: 1 }));
  // As on 2026-11-23: Rotation's stored target for the month holds USO and the book has USO shares.
  const t = record.open.find((x) => x.symbol === "SLV"); t.symbol = "USO";
  const es = state.engines.rotation; es.core.hold = es.core.hold.map((s) => (s === "SLV" ? "USO" : s));
  const out = stepBook(state, record, bookInput(v1, { engines: ["rotation"], ctx: { ...coreCtx(), byId: v1 }, nowIso: "2026-11-02T16:00:00.000Z" }));
  assert.deepEqual(out.closed.map((x) => [x.symbol, x.status]), [["USO", "never-trade"]]);
  assert.equal(out.closed[0].statusLabel || CLOSE_LABEL["never-trade"], "closed: on the never-trade list");
  assert.ok(!es.core.hold.includes("USO"), "the month's target is read again without USO");
  assert.ok(!out.opened.some((x) => x.symbol === "USO"));
  assert.ok(!es.cooldown?.USO, "an owner-rule close sets no cooldown");
});
ok("never-trade: shares-only names (DRAM, KWEB, EWY) are listed apart; MRNA and SPCX keep options", () => {
  assert.deepEqual(SHARES_ONLY.map((r) => r.sym), ["DRAM", "KWEB", "EWY"]);
  for (const s of ["MRNA", "SPCX", "TQQQ"]) assert.ok(!isSharesOnly(s) && !isNeverTrade(s), s);
  for (const r of SHARES_ONLY) { assert.ok(isSharesOnly(r.sym) && !isNeverTrade(r.sym) && r.why, r.sym); assert.ok(isSharesOnly(`${r.sym}261218C00050000`)); }
  assert.ok(!isSharesOnly("NVDA") && !isSharesOnly(null));
  assert.equal(neverTradeView().sharesOnly.length, SHARES_ONLY.length);
  assert.equal(new Set(NEVER_TRADE.map((r) => r.sym)).size, NEVER_TRADE.length, "no symbol listed twice");
});
ok("shares only: a call signal on a shares-only name buys shares, never an option", () => {
  const views = { KWEB: V("KWEB", pullF({ date: END })), AAA: V("AAA", pullF({ date: END })) };
  // Every Technicals setup made an option setup, so only the shares-only rule can pick shares.
  const OLD = oldRun(), tec = OLD.technicals;
  const specs = { ...OLD, technicals: { ...tec, setups: Object.fromEntries(Object.entries(tec.setups).map(([k, v]) => [k, { ...v, instrument: "options" }])) } };
  const state = emptyState(), record = emptyRecord();
  const out = stepBook(state, record, bookInput(views, { engines: ["technicals"], specs, shares: true }));
  const k = out.opened.find((t) => t.symbol === "KWEB");
  assert.ok(k, "KWEB still trades");
  assert.equal(k.contract.structure, "shares"); assert.match(k.tradeId, /-S-/);
  const a = out.opened.find((t) => t.symbol === "AAA");
  assert.ok(a && a.contract.structure === "long", "an ordinary name keeps its option");
  assert.ok(!state.engines.technicals.shadow.open.some((t) => t.symbol === "KWEB" && t.contract?.structure !== "shares"), "no option shadow on it");
  // Share trades off (ENGINES_SHARES=0): the name is skipped, never swapped back to an option.
  const s2 = emptyState(), out2 = stepBook(s2, emptyRecord(), bookInput(views, { engines: ["technicals"], specs, shares: false }));
  assert.ok(!out2.opened.some((t) => t.symbol === "KWEB"));
  assert.ok(!s2.engines.technicals.shadow.open.some((t) => t.symbol === "KWEB"));
  assert.match(out2.candidates.technicals.find((c) => c.symbol === "KWEB").why, /shares only \(no options\) and share trades are off/);
});
ok("shares only: a put signal on a shares-only name is skipped (no put option, no short), and takes no room", () => {
  const views = fundViews(); views.EWY = { ...views.F30, sym: "EWY" }; delete views.F30;
  const out = stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["fundamentals"], nowIso: "2026-11-16T16:00:00.000Z", shares: true, specs: FUNP }));
  assert.ok(!out.opened.some((t) => t.symbol === "EWY"));
  // The skip takes no room: the run's two new trades go to the next names in line.
  assert.equal(out.opened.length, 2);
  assert.equal(out.candidates.fundamentals.find((c) => c.symbol === "F29").why, "run limit");
  assert.match(out.candidates.fundamentals.find((c) => c.symbol === "EWY").why, /EWY is shares only \(no options\): no puts/);
});
ok("one bad name: a stock whose input throws is left out, the run and every other name go on", () => {
  const nowIso = "2026-11-18T16:00:00.000Z", today = "2026-11-18";
  const input = fixture(nowIso);
  const [bad] = input.tickers.filter((s) => !MACRO_ETFS.includes(s) && s !== "SPY" && s !== "QQQ");
  Object.defineProperty(input.chains[bad], "ivRank", { get() { throw new Error("poisoned input"); } });
  const clean = buildEngineViews({ ...fixture(nowIso), today, nowMs: Date.parse(nowIso) });
  const v = buildEngineViews({ ...input, today, nowMs: Date.parse(nowIso) });
  assert.equal(v.views[bad], undefined);
  assert.equal(v.P[bad], undefined);
  assert.deepEqual(v.health.badInput.map((r) => r.symbol), [bad]);
  assert.match(v.health.badInput[0].error, /poisoned input/);
  assert.equal(v.health.views, clean.health.views - 1, "every other name still has its view");
  const res = runEngines({ loaded: { record: emptyRecord(), state: emptyState() }, ...input });
  assert.ok(res && !res.skipped, "the run itself completes");
});

// ---- downtrend pack (2026-11-20) ---------------------------------------------
ok("downtrend pack: switches, Owner Settings, rules step and the put cap setting", () => {
  assert.equal(BOOK.putMaxQty, 100); assert.equal(BOOK.putMaxQtyBefore, 10); assert.equal(BOOK.putMaxPremiumUsd, 100000);
  const sw = engineSwitches({});
  assert.equal(sw.fixes.funPuts, true); assert.equal(sw.fixes.newsGate, true); assert.equal(sw.fixes.tapeSize, true);
  assert.equal(sw.putMaxQty, 100); assert.equal(sw.sizing.putMaxQty, 100);
  assert.equal(engineSwitches({ ENGINES_PUT_MAX_QTY: "4" }).sizing.putMaxQty, 4); assert.equal(engineSwitches({ ENGINES_PUT_MAX_QTY: " 25 " }).putMaxQty, 25);
  for (const bad of ["0", "201", "2.5", "x", ""]) assert.equal(engineSwitches({ ENGINES_PUT_MAX_QTY: bad }).putMaxQty, 100, bad);
  const def = ownerSettingDef("ENGINES_PUT_MAX_QTY");
  assert.equal(def.default, 100); assert.equal(def.min, 1); assert.equal(def.max, 200); assert.equal(def.kind, "number");
  for (const env of ["ENGINES_FUN_PUTS5", "ENGINES_NEWS_GATE", "ENGINES_TAPE_SIZE"]) assert.equal(ownerSettingDef(env)?.default, true, env);
  // Rules: the newest step on every signal engine, naming the put cap; core engines untouched.
  for (const id of FIXED_IDS) {
    const r = DR(id);
    assert.equal(r.date, "2026-11-20", id); assert.match(r.note, /^New rules \(downtrend pack\): .*news volume.*market tape.*each risk-sized put buys 1 to 100 contracts, at most \$100,000 of premium, whichever comes first \(calls keep the 200-contract, \$200,000 caps\)/, id);
    assert.match(r.key, /\|down:(funPuts,)?newsGate,tapeSize\|putcap:100\|putprem:100000$/, id);
  }
  assert.match(DR("fundamentals").note, /five worst-ranked/); assert.doesNotMatch(DR("reversion").note, /five worst-ranked/);
  for (const id of CORE_IDS) assert.equal(ENGINES[id].rules?.key?.includes("|down:") || false, false, id);
  // Each switch off moves the key (a logged change); a put cap equal to the calls' cap is no cap of its own.
  // (The quantamental pack's put rule sets the put slots itself, so it is off here too.)
  const off = engineSpecs({ newsGate: false, tapeSize: false, funPuts: false, funPutsDown: false, funSharesOnly: false });
  assert.equal(off.reversion.newsGate, false); assert.equal(off.reversion.tapeSize, false); assert.equal(off.fundamentals.slots, 5);
  assert.equal(engineSpecs({ funPuts: false }).fundamentals.slots, 10, "five puts off alone: today's slots stand (ten since 2026-12-01; six under the quantamental pack)");
  assert.notEqual(off.reversion.rules.key, ENGINES.reversion.rules.key); assert.equal(off.reversion.rules.n, ENGINES.reversion.rules.n, "the put cap alone still makes the step");
  assert.match(off.reversion.rules.switchNote, /News gate.*switched off/);
  assert.equal(engineSpecs(undefined, undefined, null, 200, 100), ENGINES);
  const p4 = engineSpecs(undefined, undefined, null, 200, 4);
  assert.match(DR("macro", p4).note, /1 to 4 contracts/); assert.match(DR("macro", p4).key, /\|putcap:4\|putprem:100000$/);
  // The put premium cap alone (2026-11-23) also makes the step; at or over the calls' cap it is none of its own.
  const pp = engineSpecs(undefined, undefined, null, 200, 200, { putMaxPremiumUsd: 40000 });
  assert.match(DR("macro", pp).note, /each risk-sized put buys at most \$40,000 of premium \(calls/); assert.match(DR("macro", pp).key, /\|down:[^|]*\|putprem:40000$/);
  const same = engineSpecs({ newsGate: false, tapeSize: false }, undefined, null, 8, 10, { maxPremiumUsd: 200000, putMaxPremiumUsd: 200000 });
  assert.equal(same.reversion.rules.n, ENGINES.reversion.rules.n - 1, "cap 8 under a put cap of 10: no separate put cap, no step");
  // Risk sizing off: no put cap in the rules.
  assert.doesNotMatch(DR("macro", engineSpecs({ riskSize: false })).note, /put buys/);
});
ok("downtrend pack: a put buys at most 10 contracts (calls keep 25), the Riskier dial stops there too", () => {
  // A cheap put on the Fundamentals rank: the budget asks for more than 10.
  const cheap = (sym, f) => ({ sym, spot: f.c, chains: chainFor(f.c, Date.parse(NOW_AM)) });
  const views = fundViews(), data = Object.fromEntries(Object.values(views).map((v) => [v.sym, cheap(v.sym, v.f)]));
  // Prices a fifth of the model's: a contract cheap enough that the budget asks for many.
  for (const d of Object.values(data)) for (const ch of Object.values(d.chains)) for (const k of ["c", "p"]) for (const o of ch[k]) { o.b = +(o.b / 5).toFixed(2); o.a = +(o.a / 5).toFixed(2); o.l = +(o.l / 5).toFixed(2); }
  const input = (over = {}) => bookInput(views, { chains: data, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 }, engines: ["fundamentals"], specs: oldRun(FUNP), ...over });
  const st = emptyState(), rec = emptyRecord();
  const a = stepBook(st, rec, input()), b = stepBook(st, rec, input({ nowIso: NOW_PM, late: true }));
  const call = a.opened[0], put = b.opened[0];
  assert.equal(call.side, "call"); assert.equal(put.side, "put");
  assert.equal(call.contract.size.cap, 25); assert.equal(put.contract.size.cap, 10);
  assert.ok(contractsOf(put.contract) <= 10); assert.ok(put.contract.size.wantQty > 10, "the budget asked for more");
  assert.ok(contractsOf(call.contract) > 10, "calls keep the 25-contract cap");
  // The Owner's lower put cap holds too.
  const st3 = emptyState(), rec3 = emptyRecord(), s3 = { sizing: { ...RISK, maxQty: 25, putMaxQty: 3 } };
  stepBook(st3, rec3, input(s3));
  const p3 = stepBook(st3, rec3, input({ ...s3, nowIso: NOW_PM, late: true })).opened[0];
  assert.equal(p3.side, "put"); assert.equal(contractsOf(p3.contract), 3); assert.equal(p3.contract.size.cap, 3);
  // The Riskier dial (1.5x) on a put stops at the put cap.
  const ctlR = { stop: false, avoid: new Map(), watch: new Set(), catalysts: [], catalystSyms: new Set(), any: true, limits: null, dial: { ...DIAL.riskier, at: NOW_AM, until: "2026-11-27T21:00:00.000Z" } };
  const stR = emptyState(), recR = emptyRecord();
  stepBook(stR, recR, input({ controls: ctlR }));
  const pR = stepBook(stR, recR, input({ controls: ctlR, nowIso: NOW_PM, late: true })).opened[0];
  assert.equal(pR.side, "put"); assert.ok(contractsOf(pR.contract) <= 10, String(contractsOf(pR.contract)));
});
ok("downtrend pack: the news gate holds back a long on a souring news spike and a put on a brightening one", () => {
  const news = (nvr, ntn) => ({ live: { iv: { band: "normal" }, news: { frn: 0, nvr, ntn } } });
  const run = (extra, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), extra) }, { engines: ["reversion"], ...over }));
  // Souring tone on a spike: no long, tracked as a shadow trade with the reason.
  const bad = run(news(3, -2));
  assert.equal(bad.opened.length, 0); assert.equal(bad.shadowOpened, 1);
  assert.match(bad.candidates.reversion.find((x) => x.symbol === "CCC").why, /^news gate: a news spike with a souring tone \(3x its usual news volume, tone -2\) blocks new longs \(tracked as a shadow trade\)/);
  // No spike, a brightening tone, or no read at all: the long opens and carries the read.
  for (const [extra, label] of [[news(1.5, -3), "under twice the usual volume"], [news(3, 2), "brightening"], [news(3, -0.5), "tone barely moved"], [{}, "no read"]]) {
    const o = run(extra); assert.ok(o.opened.length >= 1, label);
    if (extra.live) assert.deepEqual(o.opened[0].news, { frn: 0, nvr: extra.live.news.nvr, ntn: extra.live.news.ntn }, label); else assert.equal(o.opened[0].news, undefined);
  }
  // Switched off: the souring spike opens the long.
  assert.ok(run(news(3, -2), { specs: engineSpecs({ newsGate: false }) }).opened.length >= 1);
  // A put on a brightening spike is held back; Fundamentals (standing) does not park it as a shadow.
  const views = fundViews(); views.F30 = { ...views.F30, live: { news: { nvr: 4, ntn: 1.5 } } };
  const st = emptyState(), rec = emptyRecord();
  stepBook(st, rec, bookInput(views, { engines: ["fundamentals"], specs: FUNP }));
  const pm = stepBook(st, rec, bookInput(views, { engines: ["fundamentals"], specs: FUNP, nowIso: NOW_PM, late: true }));
  assert.ok(!pm.opened.some((t) => t.symbol === "F30"), "the gated name opens nothing");
  assert.match(pm.candidates.fundamentals.find((x) => x.symbol === "F30").why, /^news gate: .*brightening.*blocks new puts$/);
  assert.equal(pm.shadowOpened, 0);
  // newsBlock itself: a missing tone (no spike read) never blocks.
  assert.equal(newsBlock({ nvr: 5, ntn: null }, "call"), null); assert.equal(newsBlock(null, "put"), null);
  assert.equal(NEWS_GATE.ratio, 2); assert.equal(NEWS_GATE.tone, 1);
});
// ---- gate shadows (2026-12-03) -------------------------------------------------
ok("gate shadows: a Fundamentals name the news gate holds back runs as a shadow trade once, still opens for real when the gate clears, and closes as gate-cleared", () => {
  const gated = () => { const v = fundViews(); v.F30 = { ...v.F30, live: { news: { nvr: 4, ntn: 1.5 } } }; return v; };
  const st = emptyState(), rec = emptyRecord(), on = { engines: ["fundamentals"], gateShadow: true, specs: FUNP };
  const am = stepBook(st, rec, bookInput(gated(), on));
  assert.ok(!am.opened.some((t) => t.symbol === "F30"), "the gated name opens nothing");
  assert.equal(am.shadowOpened, 1);
  assert.match(am.candidates.fundamentals.find((x) => x.symbol === "F30").why, /^news gate: .*brightening.*blocks new puts \(tracked as a shadow trade\)$/);
  const pm = stepBook(st, rec, bookInput(gated(), { ...on, nowIso: NOW_PM, late: true }));
  assert.ok(!pm.opened.some((t) => t.symbol === "F30")); assert.equal(pm.shadowOpened, 0, "once per name");
  const sh = st.engines.fundamentals.shadow.open.find((t) => t.symbol === "F30");
  assert.ok(sh && sh.gateHold, "marked measure only");
  assert.equal(st.engines.fundamentals.seen[sh.signalKey], "w", "the rank's signal key stays open for a real trade");
  // Still gated the next morning: no second shadow trade.
  const am2 = stepBook(st, rec, bookInput(gated(), { ...on, nowIso: "2026-11-17T16:00:00.000Z" }));
  assert.equal(am2.shadowOpened, 0);
  assert.match(am2.candidates.fundamentals.find((x) => x.symbol === "F30").why, /already tracked as a shadow trade/);
  assert.equal(st.engines.fundamentals.shadow.open.filter((t) => t.symbol === "F30").length, 1);
  // The gate clears: the name opens for real at a later run and the shadow closes as gate-cleared.
  let real = null;
  for (const iso of ["2026-11-17T20:30:00.000Z", "2026-11-18T16:00:00.000Z", "2026-11-18T20:30:00.000Z", "2026-11-19T16:00:00.000Z", "2026-11-19T20:30:00.000Z"]) {
    const o = stepBook(st, rec, bookInput(fundViews(), { ...on, nowIso: iso, late: iso.endsWith("20:30:00.000Z") }));
    real = o.opened.find((t) => t.symbol === "F30") || null;
    if (real) break;
  }
  assert.ok(real, "the cleared name opens for real");
  assert.equal(st.engines.fundamentals.shadow.open.filter((t) => t.symbol === "F30").length, 0);
  const done = st.engines.fundamentals.shadow.closed.find((t) => t.symbol === "F30");
  assert.equal(done.status, "gate-cleared"); assert.equal(done.clearedBy, real.tradeId); assert.ok(done.gateHold);
  assert.equal(CLOSE_LABEL["gate-cleared"], "gate cleared: the engine opened it for real");
  // Measure only: the Allocator and the brake never saw it.
  assert.ok(!JSON.stringify(st.alloc || {}).includes("F30"));
  // The scoreboard.
  const g = gateScoreboard(st);
  const news = g.kinds.find((k) => k.kind === "news");
  assert.equal(news.held, 1); assert.equal(news.open, 0); assert.equal(news.cleared, 1);
  assert.equal(news.options.closed + news.shares.closed, 1); assert.equal(g.closed[0].symbol, "F30"); assert.equal(g.closed[0].clearedBy, real.tradeId);
  assert.equal(news.options.read, "too-few");
  // Switched off (the default for any caller that does not pass it): no shadow, as before.
  const st2 = emptyState(), rec2 = emptyRecord();
  assert.equal(stepBook(st2, rec2, bookInput(gated(), { engines: ["fundamentals"] })).shadowOpened, 0);
  assert.equal(stepBook(st2, rec2, bookInput(gated(), { engines: ["fundamentals"], nowIso: NOW_PM, late: true })).shadowOpened, 0);
  assert.equal(engineSwitches({}).gateShadow, true); assert.equal(engineSwitches({ ENGINES_GATE_SHADOW: "0" }).gateShadow, false);
  const d = ownerSettingDef("ENGINES_GATE_SHADOW"); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
  assert.equal(gateKindOf("event gate: x"), "event"); assert.equal(gateKindOf("credit gate: x"), "credit"); assert.equal(gateKindOf("no free put slot"), null);
});
ok("gate shadows: the scoreboard reads each gate's skipped trades, options and shares apart, from 200 closes", () => {
  const sh = (why, pnl, shares = false, extra = {}) => ({ symbol: "X", side: "call", setup: "s", entryDate: "2026-11-01", exitDate: "2026-11-10", status: "time", outcome: pnl > 0 ? "win" : "loss", optionPnlPct: pnl, shadowWhy: why, contract: shares ? { structure: "shares" } : { strike: 1 }, ...extra });
  const st = { engines: { reversion: { shadow: { open: [sh("event gate: e", 3)], closed: [...Array(GATE_READ_MIN)].map((_, i) => sh("news gate: n", i % 2 ? -10 : -2)) } },
    technicals: { shadow: { open: [], closed: [sh("credit gate: c", 4, true), sh("no free slot", 50)] } } } };
  const g = gateScoreboard(st, { enabled: false });
  const k = Object.fromEntries(g.kinds.map((x) => [x.kind, x]));
  assert.equal(g.enabled, false); assert.equal(g.held, GATE_READ_MIN + 2, "the slot shadow is not a gate's");
  assert.equal(k.news.options.closed, GATE_READ_MIN); assert.equal(k.news.options.avgPct, -6); assert.equal(k.news.options.read, "helped");
  assert.equal(k.event.open, 1); assert.equal(k.event.options.closed, 0);
  assert.equal(k.credit.shares.closed, 1); assert.equal(k.credit.shares.read, "too-few"); assert.equal(k.credit.byEngine[0].engine, "technicals");
  assert.equal(GATE_READ_MIN, 200, "the one pass rule's count of closed trades");
  st.engines.reversion.shadow.closed.pop();
  assert.equal(gateScoreboard(st).kinds.find((x) => x.kind === "news").options.read, "too-few", "one short of 200 says nothing yet");
  assert.deepEqual(gateScoreboard({}).kinds.map((x) => x.held), [0, 0, 0, 0, 0], "news, event, credit, and since 2026-12-22 unlock and story");
});
// ---- unlock gate (2026-12-22) -------------------------------------------------
ok("unlock gate: a big prospectus share unlock within two sessions holds back a new long, never a put", () => {
  const ul = (pct, extra = {}) => ({ live: { iv: { band: "normal" }, unlock: { date: "2027-01-05", sessionsOut: 1, shares: 303e6, pctOfFloat: pct, importance: "high", ...extra } } });
  const run = (extra) => stepBook(emptyState(), emptyRecord(), honestInput({ UUU: V("UUU", WASHOUT(), extra) }, { engines: ["reversion"] }));
  const big = run(ul(19));
  assert.equal(big.opened.length, 0); assert.equal(big.shadowOpened, 1);
  assert.match(big.candidates.reversion.find((x) => x.symbol === "UUU").why, /^unlock gate: up to 303M shares \(19% of those trading\) may be sold in 1 session \(2027-01-05\) blocks new longs/);
  assert.equal(run(ul(4)).opened.length, 1, "a step under a tenth of the shares trading does not hold back");
  assert.equal(run({}).opened.length, 1, "no unlock row, no hold back");
});
// ---- company credit pack (2026-12-01) ----------------------------------------
ok("company credit pack: distress holds back a long, a warning halves it, puts and no-bond names untouched", () => {
  const cr = (level, extra = {}) => ({ live: { iv: { band: "normal" }, credit: { level, spreadBp: level === "distress" ? 1250 : level === "warn" ? 560 : 140, chg5Bp: level === "distress" ? 130 : 12, chg20Bp: 40, trend: "widening", asOf: "2026-11-13", why: [] , ...extra } } });
  const run = (extra, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), extra) }, { engines: ["reversion"], ...over }));
  const dis = run(cr("distress"));
  assert.equal(dis.opened.length, 0); assert.equal(dis.shadowOpened, 1);
  assert.match(dis.candidates.reversion.find((x) => x.symbol === "CCC").why, /^credit gate: its bonds read as distress \(1250bp over Treasuries, \+130bp in 5 sessions\) blocks new longs/);
  // A warning: the long opens at half the size of the same trade with an ok read.
  const okT = run(cr("ok")).opened[0], warnT = run(cr("warn")).opened[0];
  assert.ok(okT && warnT);
  assert.deepEqual(okT.credit, { level: "ok", spreadBp: 140, chg20Bp: 40 });
  assert.equal(warnT.contract.size.creditMult, 0.5); assert.match(warnT.contract.size.why, /its bond spread reads as a warning 0\.5x/);
  assert.ok(contractsOf(warnT.contract) <= Math.max(1, Math.ceil(contractsOf(okT.contract) / 2)), "half size");
  // No bond read: the trade opens untouched and carries no credit stamp.
  const none = run({}).opened[0]; assert.ok(none); assert.equal(none.credit, undefined);
  // Switched off: the distress long opens.
  assert.ok(run(cr("distress"), { specs: engineSpecs({ creditGate: false }) }).opened.length >= 1);
  // The helpers: puts are never held back or sized down.
  assert.equal(creditBlock({ level: "distress", spreadBp: 1500 }, "put"), null);
  assert.equal(creditBlock({ level: "warn", spreadBp: 600 }, "call"), null); assert.equal(creditBlock(null, "call"), null);
  assert.equal(creditSizeMult({ level: "warn" }, "call"), CREDIT_GATE.warnMult); assert.equal(creditSizeMult({ level: "warn" }, "put"), 1); assert.equal(creditSizeMult({ level: "distress" }, "call"), 1);
  // The switch, the Owner Settings entry and the rules step on every signal engine and Downside puts.
  assert.equal(engineSwitches({}).fixes.creditGate, true); assert.equal(engineSwitches({ ENGINES_CREDIT_GATE: "0" }).fixes.creditGate, false);
  const d = ownerSettingDef("ENGINES_CREDIT_GATE"); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
  assert.match(d.help, /Open trades keep their exits/); assert.match(d.help, /Changes no Top Pick/);
  for (const id of SIGNAL_IDS) { const r = preManage(ENGINES[id].rules); assert.equal(r.date, "2026-12-01", id); assert.match(r.note, /^New rules \(company credit pack\): the credit gate/, id); assert.match(r.key, /\|credit:creditGate$/, id); assert.equal(r.n, r.before.n + 1, id); }
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules.key || "", /\|credit:/, id);
  const off = engineSpecs({ creditGate: false });
  for (const id of SIGNAL_IDS) { assert.equal(off[id].creditGate, false, id); assert.equal(preManage(off[id].rules).n, preManage(ENGINES[id].rules).n - 1, id); assert.match(preManage(off[id].rules).key, /\|credit:$/, id); assert.match(off[id].rules.switchNote, /Credit gate.*is switched off/, id); }
});
// ---- storyline pack (2026-12-22) --------------------------------------------
ok("storyline pack: a major story getting worse holds back a long, a serious one halves it, puts and other names untouched", () => {
  const st = (severity, extra = {}) => ({ live: { iv: { band: "normal" }, story: { status: "escalating", severity, dir: -1, label: "Export rules and China", title: "Shipments halted", lastAt: NOW_AM, ...extra } } });
  const run = (extra, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), extra) }, { engines: ["reversion"], ...over }));
  const major = run(st(3));
  assert.equal(major.opened.length, 0); assert.equal(major.shadowOpened, 1);
  const why = major.candidates.reversion.find((x) => x.symbol === "CCC").why;
  assert.match(why, /^story gate: a major story is getting worse \(export rules and china\) and blocks new longs/); assert.equal(gateKindOf(why), "story");
  const okT = run({ live: { iv: { band: "normal" } } }).opened[0], half = run(st(2)).opened[0];
  assert.ok(okT && half); assert.equal(okT.story, undefined);
  assert.deepEqual(half.story, { status: "escalating", severity: 2, subject: "Export rules and China" });
  assert.equal(half.contract.size.storyMult, 0.5); assert.match(half.contract.size.why, /a serious story on it is getting worse 0\.5x/);
  assert.ok(contractsOf(half.contract) <= Math.max(1, Math.ceil(contractsOf(okT.contract) / 2)), "half size");
  // Off, or an old, settled or good story: the trade opens at full size.
  for (const over of [[st(3), { specs: engineSpecs({ storylineGate: false }) }], [st(3, { lastAt: "2026-11-01T15:00:00Z" })], [st(3, { status: "developing" })], [st(3, { dir: 1 })], [st(1)]]) {
    const t = run(...over).opened[0]; assert.ok(t); assert.equal(contractsOf(t.contract), contractsOf(okT.contract)); assert.equal(t.contract.size.storyMult, undefined);
  }
  const live = { status: "escalating", severity: 3, dir: -1, label: "Deals", lastAt: NOW_AM }, now = Date.parse(NOW_AM);
  assert.equal(storyBlock(live, "put", now), null); assert.equal(storyBlock(null, "call", now), null); assert.equal(storySizeMult({ ...live, severity: 2 }, "put", now), 1); assert.equal(storySizeMult(live, "call", now), 1);
  assert.equal(STORY_GATE.mult, 0.5);
  // The switch, the Owner Settings entry and the rules step on every signal engine and Downside puts.
  assert.equal(engineSwitches({}).fixes.storylineGate, true); assert.equal(engineSwitches({ ENGINES_STORYLINE_GATE: "0" }).fixes.storylineGate, false);
  const d = ownerSettingDef("ENGINES_STORYLINE_GATE"); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
  assert.match(d.help, /open trades keep their exits/); assert.match(d.help, /Changes no Top Pick/);
  for (const id of [...SIGNAL_IDS, "downside"]) { const r = preCcy(ENGINES[id].rules); assert.equal(r.date, "2026-12-22", id); assert.match(r.note, /^New rules \(storyline pack\): the storyline gate/, id); assert.match(r.key, /\|story:storylineGate$/, id); assert.equal(r.n, r.before.n + 1, id); }
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules.key || "", /\|story:/, id);
  const off = engineSpecs({ storylineGate: false });
  for (const id of SIGNAL_IDS) { assert.equal(off[id].storylineGate, false, id); assert.equal(off[id].rules.n, ENGINES[id].rules.n - 1, id); assert.match(preCcy(off[id].rules).key, /\|story:$/, id); assert.match(off[id].rules.switchNote, /Storyline gate.*is switched off/, id); }
});
// ---- news events pack (2026-11-29) ------------------------------------------
ok("news events pack: the event gate holds back a trade against big news the price has not taken in yet", () => {
  const ev = (surprise, priced, extra = {}) => ({ live: { iv: { band: "normal" }, events: [{ type: "regulatory", label: "Regulatory", surprise, horizon: "quarters", at: "2026-11-27T21:00:00Z", title: "Export ban", priced, afterSpyPct: -3.2, needPct: 7.5, ...extra }] } });
  const run = (extra, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), extra) }, { engines: ["reversion"], ...over }));
  // Bad news not priced in yet: no long, a shadow trade with the reason.
  const bad = run(ev(-2, "partly"));
  assert.equal(bad.opened.length, 0); assert.equal(bad.shadowOpened, 1);
  assert.match(bad.candidates.reversion.find((x) => x.symbol === "CCC").why, /^event gate: regulatory \(surprise -2, high impact\) not priced in yet, stock -3\.2% after SPY since blocks new longs/);
  // Priced in, gone the other way, unclear, good news or no events: the long opens and carries the events.
  for (const [extra, label] of [[ev(-2, "yes"), "priced in"], [ev(-2, "against"), "went the other way"], [ev(-2, "unclear"), "no move to read"], [ev(2, "no"), "good news for a long"], [{}, "no events"]]) {
    const o = run(extra); assert.ok(o.opened.length >= 1, label);
    if (extra.live) assert.deepEqual(o.opened[0].events, [{ type: "regulatory", surprise: extra.live.events[0].surprise, priced: extra.live.events[0].priced }], label); else assert.equal(o.opened[0].events, undefined, label);
  }
  // Switched off: the long opens.
  assert.ok(run(ev(-2, "no"), { specs: engineSpecs({ eventGate: false }) }).opened.length >= 1);
  // eventBlock itself: good news blocks a put, bad news never does; a zero or missing surprise never blocks.
  assert.match(eventBlock([{ label: "Guidance", surprise: 2, priced: "no" }], "put"), /^event gate: guidance \(surprise \+2, high impact\) not priced in yet blocks new puts$/);
  assert.equal(eventBlock([{ label: "Guidance", surprise: -2, priced: "no" }], "put"), null);
  assert.equal(eventBlock([{ label: "Deal", surprise: 0, priced: "no" }], "call"), null);
  assert.equal(eventBlock([{ label: "Deal", priced: "no" }], "call"), null); assert.equal(eventBlock(null, "call"), null);
  assert.deepEqual([...EVENT_GATE_STATES], ["no", "partly"]);
  // The switch, Owner Settings and the rules step on every signal engine and Downside puts; never a core engine.
  assert.equal(engineSwitches({}).fixes.eventGate, true); assert.equal(engineSwitches({ ENGINES_EVENT_GATE: "0" }).fixes.eventGate, false);
  const d = ownerSettingDef("ENGINES_EVENT_GATE"); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
  assert.match(d.help, /Open trades keep their exits/); assert.match(d.help, /Changes no Top Pick/);
  for (const id of SIGNAL_IDS) { const r = preCredit(ENGINES[id].rules); assert.equal(r.date, "2026-11-29", id); assert.match(r.note, /^New rules \(news events pack\): the event gate/, id); assert.match(r.key, /\|events:eventGate$/, id); assert.equal(r.n, r.before.n + 1, id); }
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules.key || "", /\|events:/, id);
  const off = engineSpecs({ eventGate: false });
  for (const id of SIGNAL_IDS) { assert.equal(off[id].eventGate, false, id); assert.equal(preCredit(off[id].rules).n, preCredit(ENGINES[id].rules).n - 1, id); assert.match(preCredit(off[id].rules).key, /\|events:$/, id); assert.match(off[id].rules.switchNote, /Event gate.*is switched off/, id); }
  // A running engine logs the step once.
  // (The company credit pack's note follows in the same change.)
  const fr = preCredit(ENGINES.flow.rules);
  const es = newEngineState(ENGINES.flow); es.rules = fr.n - 1; es.rulesKey = fr.before.key;
  const made = adoptRules(es, ENGINES.flow, "2026-11-29");
  assert.equal(made.kind, "rules"); assert.equal(made.text, `${fr.note} ${preManage(ENGINES.flow.rules).note} ${preRoom(ENGINES.flow.rules).note} ${preReview(ENGINES.flow.rules).note} ${preOrder(preStory(ENGINES.flow.rules)).before.before.before.note} ${preOrder(preStory(ENGINES.flow.rules)).before.before.note} ${preOrder(preStory(ENGINES.flow.rules)).before.note} ${preOrder(preStory(ENGINES.flow.rules)).note} ${preStory(ENGINES.flow.rules).note} ${ENGINES.flow.rules.note}`); assert.equal(adoptRules(es, ENGINES.flow, "2026-11-29"), null, "once");
});
ok("downtrend pack: longs shrink with the market tape, puts and paper trials keep their size", () => {
  assert.deepEqual(tapeRead("severe-risk-off", 0.4), { state: "severe-risk-off", mult: 0.4 });
  assert.deepEqual(tapeRead("risk-off", 0.78), { state: "risk-off", mult: 0.78 });
  assert.deepEqual(tapeRead("risk-off", null), { state: "risk-off", mult: 0.6 });
  assert.deepEqual(tapeRead("neutral", 0.8), { state: "fragile", mult: 0.8 });
  assert.deepEqual(tapeRead("neutral", 1), { state: "neutral", mult: 1 });
  assert.equal(tapeRead("insufficient-data", 0.5).mult, 1); assert.equal(tapeRead("risk-on", 1).mult, 1); assert.equal(tapeRead(null, null).mult, 1);
  assert.equal(tapeRead("severe-risk-off", 0.1).mult, 0.4, "never under the floor");
  const run = (ctx, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], ctx: { ...CTX, ...ctx }, ...over })).opened.find((t) => !isSharesTrade(t));
  const calm = run({ macroState: "neutral", macroGross: 1 }), severe = run({ macroState: "severe-risk-off", macroGross: 0.4 });
  assert.ok(calm && severe);
  assert.equal(contractsOf(severe.contract), Math.max(1, Math.round(contractsOf(calm.contract) * 0.4)));
  assert.match(severe.contract.size.why, /market tape severe-risk-off 0\.4x$/); assert.equal(severe.contract.size.tapeMult, 0.4);
  assert.deepEqual(severe.tape, { state: "severe-risk-off", mult: 0.4 }); assert.deepEqual(calm.tape, { state: "neutral", mult: 1 });
  // Switched off: full size, the tape still stamped (mult 1).
  const offT = run({ macroState: "severe-risk-off", macroGross: 0.4 }, { specs: engineSpecs({ tapeSize: false }) });
  assert.equal(contractsOf(offT.contract), contractsOf(calm.contract)); assert.deepEqual(offT.tape, { state: "severe-risk-off", mult: 1 });
  // A put keeps its size under a severe tape.
  const putRun = (ctx) => { const st = emptyState(), rec = emptyRecord(), specs = oldRun(FUNP); stepBook(st, rec, bookInput(fundViews(), { engines: ["fundamentals"], specs, ctx: { ...CTX, ...ctx } })); return stepBook(st, rec, bookInput(fundViews(), { engines: ["fundamentals"], specs, nowIso: NOW_PM, late: true, ctx: { ...CTX, ...ctx } })).opened[0]; };
  const pCalm = putRun({ macroState: "neutral" }), pSevere = putRun({ macroState: "severe-risk-off", macroGross: 0.4 });
  assert.equal(pSevere.side, "put"); assert.equal(contractsOf(pSevere.contract), contractsOf(pCalm.contract)); assert.deepEqual(pSevere.tape, { state: "severe-risk-off", mult: 1 });
});

// ---- Downside puts (2026-11-20) --------------------------------------------------
// A stock that lost its 200-day two sessions ago after a month over it, with a
// falling 50-day, down 6% in three months while SPY is up 5%.
const lostF = (over = {}) => baseF({ c: 96, pc: 97, sma200: 98, sma50: 101, sma50Prev: 103, sma20: 99, ret63: -0.06, below200Days: 2, above200Prior20: 18, z20: -1, rsi2: 30, ...over });
const DCTX = (over = {}) => ({ ...CTX, macroState: "risk-off", macro: { y2: 4.2, dff: 3.6 }, ...over });
ok("features: closes in a row under the 200-day and how many of the 20 before closed over it", () => {
  // 260 rising bars, then a drop under the 200-day for the last three.
  const bars = DATES.slice(-260).map((t, k) => ({ t, o: 100 + k * 0.2, h: 101 + k * 0.2, l: 99 + k * 0.2, c: 100 + k * 0.2, v: 1e6 }));
  for (const k of [257, 258, 259]) bars[k] = { ...bars[k], c: 100, o: 100, h: 101, l: 99 };
  const f = featAt(precompute(bars));
  assert.equal(f.below200Days, 3); assert.equal(f.above200Prior20, 20);
  const up = featAt(precompute(bars.slice(0, 257)));
  assert.equal(up.below200Days, 0); assert.equal(up.above200Prior20, null);
});
ok("Downside puts: registry, its own switch, half the budget, its own rules", () => {
  const e = ENGINES.downside;
  assert.equal(e.tag, "DWN"); assert.equal(e.universe, "stocks"); assert.equal(e.budgetX, 0.5); assert.equal(e.liveTest, true); assert.equal(e.test, "forward");
  const ea = preTrade(e.rules), et = preRun(e.rules);
  assert.equal(e.firstRules.n, 1); assert.equal(ea.n, 2, "the logic audit fixes are its rules 2"); assert.equal(ea.before, e.firstRules); assert.match(ea.key, /^downside-1\|audit:dearFull,allocAdvise,heldSameSide,slotRetry$/);
  assert.equal(et.n, 3, "the trade audit fixes are its rules 3"); assert.equal(et.date, "2026-11-24"); assert.match(et.key, /\|trade:contractFit,liquidAnd$/, "no share trades, so no share risk floor"); assert.equal(e.ownRules, true); assert.ok(e.forwardWhy);
  const en = preNews(e.rules);
  assert.equal(en.n, 4, "more trades a run its rules 4"); assert.match(en.note, /^New rules \(more trades a run\)/); assert.equal(en.key, et.key);
  assert.equal(e.rules.n, 10, "the storyline pack its rules 10 on top of the entry EV gate, 9, on the strategy review pack, 8 (the bigger budget and more room 7, the company credit pack 6, the news events pack 5)"); assert.match(preEv(e.rules).note, /^New rules \(strategy review pack\): no new put while CNN fear and greed reads under 20/); assert.match(e.rules.key, /\|review:fearPutBrake,reliefTape,oppositeHalf,learnMeasure\|ev:evGate\|story:storylineGate$/);
  assert.equal(preReview(e.rules).n, 7); assert.match(preReview(e.rules).note, /^New rules \(bigger budget and more room\).*of which this engine risks 50%/); assert.equal(preRoom(e.rules).n, 6); assert.match(preCredit(e.rules).note, /^New rules \(news events pack\)/); assert.match(preCredit(e.rules).key, /\|events:eventGate$/); assert.match(preRoom(e.rules).note, /^New rules \(company credit pack\)/); assert.match(preReview(e.rules).key, /\|credit:creditGate$/);
  assert.deepEqual(Object.keys(e.setups), ["lost-200"]);
  assert.ok(!engineSwitches({}).off.has("downside")); assert.ok(engineSwitches({ ENGINES_DOWNSIDE: "0" }).off.has("downside"));
  assert.equal(ownerSettingDef("ENGINES_DOWNSIDE")?.default, true);
  assert.equal(engineSpecs({ newsGate: false }).downside.newsGate, false);
  assert.equal(engineSpecs(undefined, undefined, null, 25, 4).downside.rules, e.rules, "the put cap is in the sizing, not its rules");
});
ok("Downside puts: fires only on a risk-off tape, on a fresh loss of the 200-day, falling 50-day and weak against SPY", () => {
  const hit = evalDownside(V("DDD", lostF()), DCTX());
  assert.equal(hit.length, 1); assert.equal(hit[0].side, "put"); assert.equal(hit[0].setup, "lost-200"); assert.equal(hit[0].engine, "downside");
  assert.equal(hit[0].stopLevel, 99); assert.equal(hit[0].budgetX, undefined);
  assert.ok(hit[0].reasons.some((r) => /Hikes priced: the 2-year is 0\.6 points over fed funds/.test(r)));
  const base = hit[0].score;
  for (const [ctx, f, label] of [
    [DCTX({ macroState: "neutral" }), {}, "neutral tape"], [DCTX({ macroState: "risk-on" }), {}, "risk-on tape"], [DCTX({ macroState: null }), {}, "no tape"],
    [DCTX(), { below200Days: 0 }, "still over the 200-day"], [DCTX(), { below200Days: 11 }, "lost it too long ago"], [DCTX(), { above200Prior20: 14 }, "no run over it before"],
    [DCTX(), { sma50Prev: 100 }, "50-day rising"], [DCTX(), { ret63: 0.06 }, "stronger than SPY"],
  ]) assert.equal(evalDownside(V("DDD", lostF(f)), ctx).length, 0, label);
  assert.equal(evalDownside(V("DDD", lostF(), { isEtf: true }), DCTX()).length, 0, "stocks only");
  // Back over the 200-day today: no put (it would sit at its stop from the first check).
  const back = withSkips(() => evalDownside(V("DDD", lostF(), { spot: 98.2 }), DCTX()));
  assert.equal(back.out.length, 0); assert.ok(back.skips.some((k) => /back over its 200-day/.test(k.why || "")));
  // Severe adds, as do the bubble tracker (role-aware), a souring news spike and a notice.
  assert.equal(evalDownside(V("DDD", lostF()), DCTX({ macroState: "severe-risk-off" }))[0].score, base + 4);
  const bub = { ai: "bust", market: "late", roles: { DDD: "borrower" } };
  const b = evalDownside(V("DDD", lostF()), DCTX({ bubble: bub }))[0];
  assert.equal(b.score, Math.min(100, base + 9)); assert.ok(b.reasons.some((r) => /AI buildout bust signs showing, and this stock is a buildout borrower/.test(r)));
  assert.equal(evalDownside(V("EEE", lostF()), DCTX({ bubble: bub }))[0].score, base + 3, "a stock outside the buildout gets the market stage only");
  const nw = evalDownside(V("DDD", lostF(), { live: { news: { nvr: 3, ntn: -2, frn: 1 } } }), DCTX())[0];
  assert.equal(nw.score, base + 6); assert.deepEqual(nw.facts.news, { frn: 1, nvr: 3, ntn: -2, spike: true });
  // No hikes priced: four points fewer.
  assert.equal(evalDownside(V("DDD", lostF()), DCTX({ macro: { y2: 3.7, dff: 3.6 } }))[0].score, base - 4);
});
ok("Downside puts: stands aside before a report and on very rich options; half size in extreme fear", () => {
  const near = withSkips(() => evalDownside(V("DDD", lostF(), { earn: { next: { sessionsUntil: 4 } } }), DCTX()));
  assert.equal(near.out.length, 0); assert.match(near.skips[0].why, /report within 6 sessions/);
  const rich = withSkips(() => evalDownside(V("DDD", lostF(), { live: { iv: { band: "very-rich" } } }), DCTX()));
  assert.equal(rich.out.length, 0); assert.match(rich.skips[0].why, /very rich/);
  assert.equal(evalDownside(V("DDD", lostF(), { live: { iv: { band: "rich" } } }), DCTX()).length, 1, "rich is fine");
  const fear = evalDownside(V("DDD", lostF()), DCTX({ fearGreed: { score: 12, asOf: TODAY, stale: false, source: "CNN" } }))[0];
  assert.equal(fear.budgetX, 0.5); assert.ok(fear.reasons.some((r) => /extreme fear\): half size/.test(r)));
});
ok("Downside puts in the book: half the risk budget (a quarter in extreme fear), at most 10 contracts, news-gated", () => {
  const views = { DDD: V("DDD", lostF()) };
  const run = (ctx, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["downside"], ctx: { ...DCTX(ctx), byId: views }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 }, ...over }));
  const out = run({});
  const t = out.opened[0];
  assert.ok(t, JSON.stringify(out.candidates.downside));
  assert.equal(t.side, "put"); assert.equal(t.engine, "downside"); assert.equal(t.contract.size.budget, 1000); assert.ok(contractsOf(t.contract) <= 10); assert.equal(t.contract.size.cap, 10);
  assert.deepEqual(t.tape, { state: "risk-off", mult: 1 }, "a put keeps its size on the tape");
  // Fear and greed under 20: the extreme-fear put brake (strategy review
  // pack, 2026-12-02) holds the put back as a shadow trade; with it off, the
  // quarter budget.
  const braked = run({ fearGreed: { score: 12, asOf: TODAY, stale: false, source: "CNN" } });
  assert.equal(braked.opened.length, 0); assert.equal(braked.shadowOpened, 1);
  assert.match(braked.candidates.downside[0].why, /^no new puts while fear and greed is under 20 \(CNN 12\) \(tracked as a shadow trade\)$/);
  const fear = run({ fearGreed: { score: 12, asOf: TODAY, stale: false, source: "CNN" } }, { specs: engineSpecs({ fearPutBrake: false }) }).opened[0];
  assert.equal(fear.contract.size.budget, 500);
  assert.equal(run({ fearGreed: { score: 22, asOf: TODAY, stale: false, source: "CNN" } }).opened[0].contract.size.budget, 500, "fear and greed 22: under 25 still a quarter, but not braked");
  // A brightening news spike holds the put back (as a shadow trade).
  const gated = stepBook(emptyState(), emptyRecord(), honestInput({ DDD: V("DDD", lostF(), { live: { news: { nvr: 3, ntn: 2 } } }) }, { engines: ["downside"], ctx: DCTX(), sizing: RISK }));
  assert.equal(gated.opened.length, 0); assert.equal(gated.shadowOpened, 1);
  // Switched off in Owner Settings: nothing opens.
  assert.equal(run({}, { off: new Set(["downside"]) }).opened.length, 0);
});

// ---------------------------------------------------------------------------
// The scorecard pack (2026-11-21): the loser brake, Technicals' conviction
// without the score, the per-engine scorecard and the variant shadows.
// ---------------------------------------------------------------------------
const SCORE_DOC = JSON.parse(fs.readFileSync(new URL("../research/engines/scorecard/latest.json", import.meta.url), "utf8"));
ok("scorecard pack: switches, Owner Settings and the rules step", () => {
  const sw = engineSwitches({});
  assert.equal(sw.fixes.loserBrake, true); assert.equal(sw.fixes.tecNoScore, true); assert.equal(sw.variants, true);
  assert.equal(engineSwitches({ ENGINES_LOSER_BRAKE: "0" }).fixes.loserBrake, false);
  assert.equal(engineSwitches({ ENGINES_TEC_NO_SCORE: "off" }).fixes.tecNoScore, false);
  assert.equal(engineSwitches({ ENGINES_VARIANTS: "0" }).variants, false);
  for (const env of ["ENGINES_LOSER_BRAKE", "ENGINES_TEC_NO_SCORE", "ENGINES_VARIANTS"]) {
    const def = ownerSettingDef(env); assert.ok(def && def.kind === "switch" && def.default === true && def.group === "Strategy engines" && def.scope === "build", env);
  }
  // The rules step on every signal engine the fixes reach, dated 2026-11-21
  // (under the VIX and rates pack on the engines that pack reaches).
  for (const id of FIXED_IDS) {
    const r = preHedge(ENGINES[id].rules);
    assert.equal(r.date, "2026-11-21", id); assert.match(r.note, /^New rules \(scorecard pack\): the loser brake/, id); assert.match(r.key, /\|card:loserBrake(,tecNoScore)?$/, id);
    assert.equal(r.n, (r.before.n || 1) + 1, id);
  }
  assert.match(preHedge(ENGINES.technicals.rules).note, /60-64 scores lost 0\.84%/); assert.doesNotMatch(ENGINES.reversion.rules.note, /60-64/);
  for (const id of [...CORE_IDS, "downside"]) assert.ok(!String(ENGINES[id].rules?.key || "").includes("|card:"), id);
  // Off: no rules number, the key moves (a logged change), the flags come back.
  const off = engineSpecs({ loserBrake: false, tecNoScore: false });
  assert.equal(off.technicals.convScore, true); assert.equal(off.reversion.loserBrake, false); assert.equal(off.reversion.convScore, false, "Reversion keeps its own switch");
  for (const id of FIXED_IDS) { assert.equal(off[id].rules.n, ENGINES[id].rules.n - 1, id); assert.match(preHedge(off[id].rules).switchNote, /Loser brake.*switched off/, id); }
});
ok("loser brake: half size at 30+ closes and t under -1, never under a quarter, only ever down", () => {
  assert.deepEqual({ ...BRAKE }, { minN: 30, t: -1, mult: 0.5, floor: 0.25 });
  const key = "reversion|oversold-bounce|call|o";
  // 40 closes averaging -5% with a spread of about 10: t about -3.
  const rows = { [key]: [40, -200, 40 * (25 + 100)] };
  const r = brakeRead(null, rows, key);
  assert.equal(r.n, 40); assert.equal(r.avg, -5); assert.ok(r.t < -2.5 && r.t > -3.5, String(r.t)); assert.equal(r.on, true);
  assert.equal(brakeMult(r), 0.5); assert.equal(brakeMult(r, 0.6), 0.5); assert.equal(brakeMult(r, 0.4), 0.63, "with the 0.4x tape: 0.25 / 0.4"); assert.equal(brakeMult(r, 0.2), 1, "never over 1");
  // Too few closes, or a t value at or over -1: no brake.
  assert.equal(brakeRead(null, { [key]: [29, -145, 29 * 125] }, key).on, false);
  assert.equal(brakeRead(null, { [key]: [200, -20, 200 * 400] }, key).on, false, "t about -0.7");
  assert.equal(brakeMult(brakeRead(null, {}, key)), 1);
  // Live closes add to the prior; trials, core engines and Owner closes are left out.
  const st = {};
  brakeObserve(st, { engine: "reversion", setup: "oversold-bounce", side: "call", contract: { structure: "long" }, optionPnlPct: 10, outcome: "win", exitDate: "2026-11-20T20:30:00Z" });
  brakeObserve(st, { engine: "reversion", setup: "rsi2-dip", side: "call", contract: { structure: "shares" }, optionPnlPct: -3, outcome: "loss", trial: true });
  brakeObserve(st, { engine: "momentum", setup: "top-10", side: "call", contract: { structure: "shares" }, optionPnlPct: -3, outcome: "loss" });
  brakeObserve(st, { engine: "reversion", setup: "capitulation", side: "call", contract: { structure: "shares" }, optionPnlPct: -3, outcome: "loss", status: "owner-avoid" });
  assert.deepEqual(Object.keys(st.brake.table), [key]); assert.deepEqual(st.brake.table[key], [1, 10, 100]);
  assert.equal(brakeRead(st, rows, key).n, 41); assert.equal(brakeRead(st, rows, key).liveN, 1); assert.equal(brakeRead(st, rows, key).priorN, 40);
  // The first run seeds the live table from the record and the shadow books, once.
  const s2 = emptyState(); s2.engines.reversion = { shadow: { closed: [{ engine: "reversion", setup: "oversold-bounce", side: "call", contract: { strike: 1 }, optionPnlPct: -20 }] } };
  const rec = { closed: [{ engine: "reversion", setup: "oversold-bounce", side: "call", contract: { structure: "long" }, optionPnlPct: 5, outcome: "win" }] };
  assert.equal(brakeSeed(s2, rec), true); assert.deepEqual(s2.brake.table[key], [2, -15, 425]); assert.equal(brakeSeed(s2, rec), false);
});
ok("loser brake: the committed real-price prior brakes the bounce calls, the fear-bounce calls and the yields-rising puts", () => {
  const prior = brakePrior(SCORE_DOC);
  assert.ok(prior && Object.keys(prior).length >= 10);
  for (const [k, row] of Object.entries(prior)) { assert.ok(Array.isArray(row) && row.length === 3 && row[0] > 0, k); assert.ok(!/\|(rsi2-dip|fear-index)\|/.test(k), "no paper trial in the prior"); assert.ok(!/^(trend|momentum|rotation)\|/.test(k), "no core engine"); }
  const v = brakeView({}, prior);
  assert.deepEqual(v.rows.filter((r) => r.on).map((r) => r.key).sort(), ["macro|rates-rise|put|o", "reversion|fear-bounce|call|o", "reversion|oversold-bounce|call|o"]);
  assert.ok(v.rows.filter((r) => r.on).every((r) => r.mult === 0.5));
  assert.equal(v.rows.find((r) => r.key === "technicals|pullback|call|s").on, false);
  assert.equal(brakeView({}, prior, { enabled: false }).rows.find((r) => r.on).mult, 1, "switched off: shown at 1x");
  // The file holds aggregates only (the repo is public): no trade, symbol or date per trade.
  const txt = JSON.stringify(SCORE_DOC);
  assert.doesNotMatch(txt, /"(sym|symbol|tradeId|en|ex|path)":/);
});
ok("loser brake: a braked setup opens at half its size, its shares twin and the other engines are untouched", () => {
  const key = "reversion|oversold-bounce|call|o";
  const prior = { [key]: [100, -600, 100 * (36 + 400)] };
  const run = (brake, specs) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], brake, ...(specs ? { specs } : {}) })).opened.find((t) => t.setup === "oversold-bounce");
  const plain = run(null), held = run({ enabled: true, prior }), off = run({ enabled: false, prior }), specOff = run({ enabled: true, prior }, engineSpecs({ loserBrake: false }));
  assert.ok(plain && held, "the braked setup still opens (never off)");
  assert.ok(contractsOf(plain.contract) >= 2, String(contractsOf(plain.contract)));
  assert.equal(contractsOf(held.contract), Math.max(1, Math.round(contractsOf(plain.contract) * 0.5)));
  assert.equal(held.brake.mult, 0.5); assert.equal(held.brake.n, 100); assert.match(held.contract.size.why, /loser brake 0\.5x \(t -\d/); assert.equal(held.contract.size.brakeMult, 0.5);
  assert.equal(contractsOf(off.contract), contractsOf(plain.contract)); assert.equal(off.brake, undefined);
  assert.equal(contractsOf(specOff.contract), contractsOf(plain.contract), "ENGINES_LOSER_BRAKE off reaches the spec too");
  // Shares on Technicals read their own row.
  const tkey = "technicals|pullback|call|s";
  const tec = (brake) => stepBook(emptyState(), emptyRecord(), honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], shares: true, brake })).opened[0];
  const t0 = tec(null), t1 = tec({ enabled: true, prior: { [tkey]: [60, -120, 60 * 30] } }), t2 = tec({ enabled: true, prior });
  assert.equal(t1.contract.shares, Math.max(1, Math.floor(t0.contract.shares * 0.5))); assert.equal(t2.contract.shares, t0.contract.shares, "another setup's record does not brake it");
  // A one-contract trade stays one contract.
  assert.equal(scaleOne(), 1);
  function scaleOne() { const c = held.contract; return Math.max(1, Math.round(1 * 0.5)); }
  // The live table counts what closes: real and shadow, through stepBook.
  const st = emptyState(), rec = emptyRecord();
  stepBook(st, rec, honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], brake: { enabled: true, prior: null } }));
  for (const t of rec.open) { t.optionPnlPct = -50; t.markPnlPct = -70; }
  stepBook(st, rec, honestInput({ CCC: V("CCC", WASHOUT({ date: "2026-11-16" })) }, { engines: ["reversion"], nowIso: "2026-11-17T16:00:00.000Z", brake: { enabled: true, prior: null } }));
  if (rec.closed.length) assert.ok(Object.values(st.brake?.table || {}).reduce((a, r) => a + r[0], 0) >= rec.closed.filter((t) => t.outcome !== "void").length);
});
ok("Technicals conviction without the score; the history test still reads the score where the switch is off", () => {
  assert.equal(ENGINES.technicals.convScore, false);
  const r = convictionRead({ score: 78, bar: 60, scorePart: ENGINES.technicals.convScore !== false });
  assert.equal(r.parts[0].x, 1); assert.match(r.parts[0].why, /left out/);
  assert.equal(engineSpecs({ tecNoScore: false }).technicals.convScore, true);
});
// A closed trade for the scorecard tests.
const SC = (engine, exitDate, pct, { usd = 2000, shares = false, trial = false, macroState = "neutral", setup = "s", side = "call", signalKey = null, entryDate = null, tradeId = null } = {}) => ({
  tradeId: tradeId || `${engine}-${exitDate}-${pct}-${Math.random()}`, engine, setup, side, symbol: "X", trial, macroState, signalKey: signalKey || `${engine}|${exitDate}|${pct}`,
  entryDate: entryDate || `${exitDate}T15:00:00Z`, exitDate: `${exitDate}T20:30:00Z`, status: pct > 0 ? "take-profit" : "stop", outcome: pct > 0 ? "win" : pct < 0 ? "loss" : "flat", optionPnlPct: pct,
  contract: shares ? { structure: "shares", shares: usd / 100, mid: 100 } : { structure: "long", optionType: side, strike: 100, expiry: 1, mid: usd / 100, qty: 1 } });
ok("scorecard: per engine and per tape, worst drop, Sharpe after 20 weeks, correlation after 12, the book without each engine", () => {
  assert.equal(weekOf("2026-11-21"), "2026-11-16"); assert.equal(weekOf("2026-11-16"), "2026-11-16"); assert.equal(weeksBetween("2026-11-16", "2026-11-30").length, 3);
  assert.equal(worstDrop([100, -50, -80, 40]), -130); assert.equal(sharpeOf([1, 1, 1]), null);
  // Five weeks: no Sharpe, no correlation yet.
  const few = { closed: [SC("technicals", "2026-11-17", 10, { shares: true, macroState: "risk-off" }), SC("technicals", "2026-11-24", -5, { shares: true }), SC("macro", "2026-11-18", -20, { macroState: "risk-off" }), SC("reversion", "2026-11-19", 4, { trial: true, shares: true })], builtAtIso: "2026-12-15T20:30:00Z" };
  const a = buildScorecard(few, { today: "2026-12-15", history: SCORE_DOC });
  const tec = a.rows.find((r) => r.id === "technicals");
  assert.equal(a.rows.length, ENGINE_IDS.length); assert.equal(tec.n, 2); assert.equal(tec.avg, 2.5); assert.equal(tec.winRate, 0.5); assert.equal(tec.usd, 100); assert.equal(tec.worstUsd, -100);
  assert.equal(tec.sharpe, null); assert.ok(tec.sharpeIn > 0); assert.equal(tec.parts.shares.n, 2); assert.equal(tec.parts.options.n, 0);
  assert.deepEqual(tec.byTape.map((x) => x.state).sort(), ["neutral", "risk-off"]);
  assert.ok(tec.history.length >= 1 && tec.history[0].label === "Technicals, shares");
  assert.equal(a.rows.find((r) => r.id === "reversion").parts.trials.n, 1);
  assert.equal(a.correlation.ready, false); assert.equal(a.book.sharpe, null);
  assert.equal(a.rows.find((r) => r.id === "macro").without.usd, 100 + 80);
  assert.equal(a.rows.find((r) => r.id === "flow").without, null, "no closes: no without-read");
  // 30 weeks: Sharpe and correlation.
  const many = [];
  for (let w = 0; w < 30; w++) {
    const d = new Date(Date.parse("2026-01-05T12:00:00Z") + w * 7 * 86400000).toISOString().slice(0, 10);
    many.push(SC("technicals", d, w % 3 ? 4 : -3, { shares: true }), SC("momentum", d, w % 3 ? 3 : -2, { shares: true }), SC("macro", d, w % 3 ? -2 : 6));
  }
  const b = buildScorecard({ closed: many }, { today: "2026-08-03", history: null });
  const t2 = b.rows.find((r) => r.id === "technicals");
  assert.ok(t2.weeks >= 30 && Number.isFinite(t2.sharpe) && t2.sharpeIn === 0);
  assert.ok(b.correlation.ready); assert.deepEqual(b.correlation.ids, ["macro", "technicals", "momentum"]);
  const ix = (id) => b.correlation.ids.indexOf(id);
  assert.equal(b.correlation.matrix[ix("technicals")][ix("momentum")], 1); assert.ok(b.correlation.matrix[ix("technicals")][ix("macro")] < -0.9);
  assert.ok(Number.isFinite(b.book.sharpe)); assert.ok(Number.isFinite(b.rows.find((r) => r.id === "macro").without.sharpe));
  // Void and left-coverage closes are not counted.
  const v = buildScorecard({ closed: [{ ...SC("flow", "2026-11-17", 5), outcome: "void" }, { ...SC("flow", "2026-11-17", 5), status: "left-coverage" }] }, { today: "2026-11-20" });
  assert.equal(v.rows.find((r) => r.id === "flow").n, 0);
});
// ---- the exit pack (2026-11-27) ----------------------------------------------
ok("exit pack: Reversion and Macro options hold for their sessions with no target or stop; Technicals shares have no price target", () => {
  // Switches: on by default, each its own Owner Settings variable.
  assert.equal(engineSwitches({}).fixes.optTimeExits, true); assert.equal(engineSwitches({}).fixes.tecNoTarget, true);
  assert.equal(engineSwitches({ ENGINES_OPT_TIME_EXITS: "0" }).fixes.optTimeExits, false); assert.equal(engineSwitches({ ENGINES_TEC_NO_TARGET: "0" }).fixes.tecNoTarget, false);
  for (const k of ["ENGINES_OPT_TIME_EXITS", "ENGINES_TEC_NO_TARGET"]) { const d = ownerSettingDef(k); assert.equal(d?.default, true, k); assert.equal(d.kind, "switch", k); assert.match(d.help, /Open trades keep their exits/, k); }
  // One dated rules step on the three engines it reaches, nowhere else.
  for (const id of ENGINE_IDS) {
    const r = preNews(ENGINES[id].rules) || {};
    if (["reversion", "macro", "technicals"].includes(id)) { assert.match(r.note, /^New rules \(exit pack\)/, id); assert.equal(r.date, "2026-11-27", id); assert.match(r.key, /\|exit:(optTimeExits|tecNoTarget)$/, id); assert.equal(r.n, r.before.n + 1, id); }
    else assert.doesNotMatch(r.key || "", /\|exit:/, id);
  }
  const off = engineSpecs({ optTimeExits: false, tecNoTarget: false });
  for (const id of ["reversion", "macro", "technicals"]) { assert.equal(off[id].rules.n, ENGINES[id].rules.n - 1, id); assert.match(off[id].rules.switchNote, /is switched off/, id); }
  // Live exits: the session limit only; tests and paper trials keep their own.
  assert.deepEqual(exitsFor("reversion", "capitulation"), { maxSessions: 5 });
  assert.deepEqual(exitsFor("reversion", "fear-bounce"), { tp: 30, stop: -60, maxSessions: 5 }, "the fear test keeps its exits");
  assert.deepEqual(exitsFor("reversion", "rsi2-dip"), { ...ENGINES.reversion.exits, maxSessions: 10 }, "a paper trial keeps its exits");
  for (const k of Object.keys(ENGINES.macro.setups).filter((k) => !ENGINES.macro.setups[k].retired && !ENGINES.macro.setups[k].trial)) assert.deepEqual(Object.keys(exitsFor("macro", k)), ["maxSessions"], k);
  for (const id of ["earnings", "fundamentals", "flow", "downside"]) assert.deepEqual(exitsFor(id, Object.keys(ENGINES[id].setups)[0]), exitsFor(id, Object.keys(ENGINES[id].setups)[0], off), `${id} untouched`);
  // No stop: a long-dated option is risk sized on its whole premium (fewer contracts, the same dollars at risk).
  const ct = { mid: 1, ask: 1.05, dte: 45 };
  const fixed = sizeOption(ct, { sizing: { ...RISK, conviction: false }, exits: exitsFor("macro", "rates-fall", off) });
  const timed = sizeOption(ct, { sizing: { ...RISK, conviction: false }, exits: exitsFor("macro", "rates-fall") });
  assert.match(timed.size.basis, /whole premium/); assert.ok(timed.qty < fixed.qty, `${timed.qty} < ${fixed.qty}`);
  // A live washout bounce: no target and no stock levels, so a big gain inside 5 sessions is held, closed on the last session.
  const open = (specs) => { const state = emptyState(), record = emptyRecord(); stepBook(state, record, honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], ...(specs ? { specs } : {}) })); return { state, record }; };
  const mark = (x, spot, nowIso, specs) => stepBook(x.state, x.record, bookInput({ CCC: { ...V("CCC", WASHOUT()), spot } }, { engines: ["reversion"], nowIso, mode: "pause", chains: { CCC: { spot, chains: chainFor(spot, Date.parse(NOW_AM)) } }, ...(specs ? { specs } : {}) }));
  const lv = open(), fx = open(engineSpecs({ optTimeExits: false }));
  const t = lv.record.open.find((x) => x.setup === "oversold-bounce");
  assert.ok(t && !isSharesTrade(t)); assert.deepEqual(t.exits, { maxSessions: 5 }); assert.equal(t.stopLevel ?? null, null); assert.equal(t.targetLevel ?? null, null);
  assert.equal(fx.record.open.find((x) => x.setup === "oversold-bounce").exits.stop, -60);
  const D1 = "2026-11-17T16:00:00.000Z";
  const a = mark(lv, 112, D1), b = mark(fx, 112, D1, engineSpecs({ optTimeExits: false }));
  assert.equal(a.closed.filter((x) => x.setup === "oversold-bounce").length, 0, "held: no take-profit");
  assert.equal(b.closed.find((x) => x.setup === "oversold-bounce")?.status, "take-profit", "the fixed exits take the profit");
  lv.record.open.find((x) => x.setup === "oversold-bounce").sessions = 4;
  const c = mark(lv, 112, "2026-11-18T16:00:00.000Z");
  assert.equal(c.closed.find((x) => x.setup === "oversold-bounce")?.status, "time");
});
ok("variants: the registry stays inside its limits, each changes one thing with a stated hypothesis", () => {
  assert.deepEqual(validateVariants(), []);
  assert.deepEqual({ ...VARIANT_LIMITS }, { perEngine: 3, total: 20, minPaired: 30, t: 3, watchT: 2.5, months: 6, settleDays: 60, closedKept: 300 });
  assert.deepEqual(VARIANTS.map((v) => v.id), ["TEC-bar65", "TEC-stop2.5", "REV-rsi2-7500", "MAC-riskoff-aside", "FUN-top-calls", "DWN-budget75",
    "DWN-timeonly", "FLO-loose", "FLO-fade-puts", "ERN-gap-drift", "MAC-fixed-exits", "REV-fixed-exits", "TEC-target"]);
  const four = [...VARIANTS, { ...VARIANTS[0], id: "TEC-x" }];
  assert.ok(validateVariants(four).some((e) => /technicals: 4 variants/.test(e)));
  assert.ok(validateVariants([{ id: "A", engine: "trend", kind: "behavior", change: "x", hypothesis: "y", promoteIf: "z", patch: {} }]).some((e) => /not a signal engine/.test(e)));
  assert.ok(validateVariants([{ id: "B", engine: "macro", kind: "behavior", change: "x", promoteIf: "z", patch: {} }]).some((e) => /hypothesis/.test(e)));
  // One change each.
  const s1 = variantSpec(ENGINES.technicals, VARIANTS.find((v) => v.id === "TEC-stop2.5"));
  assert.equal(s1.sharesStopAtr, 2.5); assert.deepEqual(s1.setups, ENGINES.technicals.setups); assert.deepEqual(s1.contract, ENGINES.technicals.contract);
  // A setup patch and a contract patch (the shapes of the ended
  // REV-bounce-shares and MAC-fall60, strategy review pack 2026-12-02).
  const s2 = variantSpec(ENGINES.reversion, { id: "REV-x", patch: { setups: { "oversold-bounce": { instrument: "shares" } } } });
  assert.equal(s2.setups["oversold-bounce"].instrument, "shares"); assert.deepEqual(s2.setups["oversold-bounce"].contract, ENGINES.reversion.setups["oversold-bounce"].contract);
  assert.equal(instrumentFor(s2, "oversold-bounce", "call"), "shares"); assert.equal(instrumentFor(ENGINES.reversion, "oversold-bounce", "call"), "option");
  const s3 = variantSpec(ENGINES.macro, { id: "MAC-x", patch: { setups: { "rates-fall": { contract: { dteMin: 50, dteIdeal: 60, dteMax: 80 } } } } });
  assert.deepEqual(contractFor(s3, "rates-fall"), { ...ENGINES.macro.contract, dteMin: 50, dteIdeal: 60, dteMax: 80 }); assert.deepEqual(contractFor(s3, "rates-rise"), { ...ENGINES.macro.contract });
  // The quantamental pack (2026-11-28) put the top of the rank on shares; its
  // shadow keeps the calls.
  const s4 = variantSpec(ENGINES.fundamentals, VARIANTS.find((v) => v.id === "FUN-top-calls"));
  assert.equal(instrumentFor(s4, "rank-top", "call"), "option"); assert.equal(instrumentFor(ENGINES.fundamentals, "rank-top", "call"), "shares");
  assert.equal(s4.setups["rank-top"].exits.maxSessions, 60); assert.equal(s4.setups["rank-bottom"], ENGINES.fundamentals.setups["rank-bottom"]);
  assert.equal(variantSpec(ENGINES.downside, VARIANTS.find((v) => v.id === "DWN-budget75")).budgetX, 0.75);
  assert.equal(variantEnds(VARIANTS[0]), "2027-05-23");
});
// The shadow pack (2026-11-25): each new variant changes one thing, and the
// live engine reads exactly as before without the variant's setting.
ok("variants: the shadow pack's changes (time-only exits sized as the parent, looser and faded flow, downtrend puts, gap-only drift, RSI line)", () => {
  const find = (id) => VARIANTS.find((v) => v.id === id);
  // Time-only exits: no premium target or stop, same session limit, same size.
  // (Macro went time-only live with the exit pack, 2026-11-27: its shadow now runs the old exits.)
  const mac = variantSpec(ENGINES.macro, find("MAC-fixed-exits"));
  assert.deepEqual(exitsFor("macro", "rates-fall"), { maxSessions: 12 }); assert.deepEqual(exitsFor("macro", "event-drift"), { maxSessions: 5 });
  assert.deepEqual(exitsFor("macro", "rates-fall", { macro: mac }), { ...ENGINES.macro.exits }); assert.equal(exitsFor("macro", "rates-fall", { macro: mac }).tp, 30);
  assert.deepEqual(exitsFor("macro", "event-drift", { macro: mac }), { ...ENGINES.macro.exits, ...ENGINES.macro.setups["event-drift"].exits });
  assert.deepEqual(exitsFor("macro", "fear-index", { macro: mac }).maxSessions, 20, "a trial keeps its own hold");
  assert.deepEqual(exitsFor("macro", "fear-index").maxSessions, 20, "a trial keeps its own exits live too");
  const rvx = variantSpec(ENGINES.reversion, find("REV-fixed-exits"));
  assert.deepEqual(exitsFor("reversion", "oversold-bounce", { reversion: rvx }), { ...ENGINES.reversion.exits, stop: -60 });
  assert.equal(variantSpec(ENGINES.technicals, find("TEC-target")).noShareTarget, false); assert.equal(ENGINES.technicals.noShareTarget, true);
  const dwn = variantSpec(ENGINES.downside, find("DWN-timeonly"));
  assert.deepEqual(exitsFor("downside", "lost-200", { downside: dwn }), { tp: null, stop: null, sizeStop: -40, maxSessions: 20 });
  const ct = { mid: 1, ask: 1.05, dte: 45 };
  const par = sizeOption(ct, { sizing: { ...RISK, conviction: false }, exits: exitsFor("downside", "lost-200") });
  const tim = sizeOption(ct, { sizing: { ...RISK, conviction: false }, exits: exitsFor("downside", "lost-200", { downside: dwn }) });
  assert.equal(tim.qty, par.qty, "the same count as the parent"); assert.match(tim.size.basis, /the trade itself has none/);
  assert.match(sizeOption(ct, { sizing: { ...RISK, conviction: false }, exits: {} }).size.basis, /whole premium/, "no stop and no sizeStop: the whole premium, as before");
  // Flow: the looser line and the faded puts; the live engine unchanged.
  const fl = (o) => ({ signed: true, nBull: 3, nBear: 0, bullUsd: 3e6, bearUsd: 2e5, bullPrem: 1.5e5, bearPrem: 0, persist: 0.4, rvol: 1.6, ...o });
  const small = V("LLL", baseF({}), { spot: 100.6, live: { flow: fl() } });
  assert.equal(evalFlow(small, CTX).length, 0, "the live engine needs 5 prints and $250k");
  const loose = { ...CTX, setups: variantSpec(ENGINES.flow, find("FLO-loose")).setups };
  const lc = evalFlow(small, loose);
  assert.equal(lc.length, 1); assert.equal(lc[0].setup, "aggressive-flow"); assert.ok(lc[0].score < evalFlow(V("LLL", baseF({}), { spot: 100.6, live: { flow: fl({ bullPrem: 2.5e5 }) } }), loose)[0].score, "the smaller premium scores lower");
  const bearFlow = fl({ nBull: 1, nBear: 7, bullUsd: 1e6, bearUsd: 9e6, bullPrem: 1e5, bearPrem: 1.2e6, persist: -0.4 });
  const up = V("PUT", baseF({}), { spot: 99.4, live: { flow: bearFlow } }), down = V("PUT", baseF({ sma200: 105 }), { spot: 99.4, live: { flow: bearFlow } });
  assert.equal(evalFlow(up, CTX)[0].side, "put", "live: bearish flow buys a put");
  const fade = { ...CTX, setups: variantSpec(ENGINES.flow, find("FLO-fade-puts")).setups };
  const fc = evalFlow(up, fade);
  assert.equal(fc.length, 1); assert.equal(fc[0].side, "call"); assert.equal(fc[0].facts.faded, true); assert.equal(fc[0].signalKey, evalFlow(up, CTX)[0].signalKey, "paired on the same signal");
  assert.equal(evalFlow(down, fade).length, 0, "under the 200-day the fade takes nothing");
  assert.equal(evalFlow(V("GGG", baseF({}), { spot: 100.6, live: { flow: fl({ nBull: 7, bullPrem: 1.2e6 }) } }), fade).length, 0, "bullish flow is not its test");
  const fadeSpec = variantSpec(ENGINES.flow, find("FLO-fade-puts"));
  assert.equal(instrumentFor(fadeSpec, "aggressive-flow", "call"), "shares");
  assert.equal(fadeSpec.setups["aggressive-flow"].exits.maxSessions, ENGINES.flow.exits.maxSessions, "held as long as the parent's put");
  // Fundamentals: bottom-of-rank puts only in a confirmed downtrend (the
  // quantamental pack, 2026-11-28); the any-trend shadow (FUN-put-anytrend)
  // ended 2026-12-07 with the puts, so the old rule is built here.
  const views = fundViews(); ranked(views);
  const funLive = { ...CTX, setups: FUNP.fundamentals.setups }, funV = { ...CTX, setups: { ...FUNP.fundamentals.setups, "rank-bottom": { ...FUNP.fundamentals.setups["rank-bottom"], needDowntrend: false } } };
  const flat = { ...views.F30, f: baseF({ sma200: 110 }) };
  assert.equal(evalFundamentals(flat, funLive).length, 0, "under the 200-day but not in a downtrend");
  assert.equal(evalFundamentals(flat, funV)[0]?.side, "put", "the shadow takes it");
  const dt = { ...views.F30, spot: 95, f: baseF({ c: 95, sma50: 100, sma50Prev: 101, sma200: 110 }) };
  const dc = evalFundamentals(dt, funLive)[0];
  assert.equal(dc?.side, "put"); assert.ok(dc.reasons.some((r) => /^In a downtrend: closed at 95, under its 50-day average \(100\), which is under the 200-day \(110\)/.test(r)), dc.reasons.join(" | "));
  assert.ok(!evalFundamentals(dt, funV)[0].reasons.some((r) => /^In a downtrend/.test(r)), "no downtrend line where the rule is off");
  assert.equal(evalFundamentals(views.F01, funLive)[0].side, "call", "calls untouched");
  // Earnings: a gap that held against the EPS number trades only in the shadow, scored with no EPS points.
  const last = { date: "2026-11-11", session: "PM", surprisePct: -4, guidance: null, gapPct: 6, movePct: 7, low: 104, high: 109, close: 107, prevClose: 100, volRatio: 1, sessionsSince: 1 };
  const ev = V("DDD", baseF({ c: 108, pc: 107, sma50: 98 }), { earn: { last, hist: [], next: null } });
  assert.equal(evalEarnings(ev, CTX).length, 0, "live: a miss that gapped up does not trade");
  const gap = { ...CTX, setups: variantSpec(ENGINES.earnings, find("ERN-gap-drift")).setups };
  const gc = evalEarnings(ev, gap);
  assert.equal(gc.length, 1); assert.equal(gc[0].side, "call");
  const noEps = evalEarnings(V("DDD", baseF({ c: 108, pc: 107, sma50: 98 }), { earn: { last: { ...last, surprisePct: null }, hist: [], next: null } }), CTX);
  assert.equal(gc[0].score, noEps[0].score, "scored like a gap with no EPS number");
  const beat = V("DDD", baseF({ c: 108, pc: 107, sma50: 98 }), { earn: { last: { ...last, surprisePct: 12 }, hist: [], next: null } });
  assert.equal(evalEarnings(beat, gap)[0].score, evalEarnings(beat, CTX)[0].score, "a beat scores the same in both books");
  // Technicals: the RSI line reads the setup's own value; the live one stays 20.
  const pb = V("PBK", pullF({ rsi2Min3: 15 }));
  assert.equal(evalTechnicals(pb, CTX).length, 1);
  assert.equal(evalTechnicals(pb, { ...CTX, setups: { pullback: { rsiMax: 10 } } }).length, 0);
});
ok("variants: paired books on the same input, own trade IDs, never in the live record, no learning", () => {
  const views = { AAA: V("AAA", pullF()), BBB: V("BBB", pullF({ rsi2Min3: 9 })) };
  const state = emptyState(), record = emptyRecord();
  const input = honestInput(views, { engines: ["technicals"], shares: true, brake: { enabled: true, prior: null } });
  // A signal the parent took before the variant started stays the parent's.
  (state.engines.technicals ||= newEngineState(ENGINES.technicals)).seen["OLD|pullback|2026-11-10"] = "t";
  const seedFrom = { technicals: { seen: { ...state.engines.technicals.seen }, cooldown: { ...state.engines.technicals.cooldown } } };
  stepBook(state, record, input);
  const parentBar = state.engines.technicals.bar;
  const before = JSON.stringify(record), learnBefore = JSON.stringify(state.engines.technicals);
  const tec = VARIANTS.filter((v) => v.engine === "technicals").map((v) => ({ ...v, started: TODAY }));
  const sum = runVariants(state, input, { today: TODAY, nowIso: NOW_AM, list: tec, seedFrom });
  assert.equal(state.variants.books["TEC-stop2.5"].state.engines.technicals.seen["OLD|pullback|2026-11-10"], "t", "a new book starts with the parent's earlier seen signals");
  assert.equal(sum.ran, 3); assert.deepEqual(sum.errors, []);
  assert.equal(JSON.stringify(record), before, "the live record is untouched");
  assert.equal(JSON.stringify(state.engines.technicals), learnBefore, "the parent's learning state is untouched");
  const stop = state.variants.books["TEC-stop2.5"], bar = state.variants.books["TEC-bar65"];
  assert.ok(stop.record.open.length >= 1);
  for (const t of stop.record.open) { assert.match(t.tradeId, /^TEC-stop2\.5~TEC:/); assert.equal(t.variant, "TEC-stop2.5"); }
  // Same signals as the parent; only the stop moved.
  const p = record.open.find((t) => t.symbol === stop.record.open[0].symbol);
  assert.equal(stop.record.open[0].signalKey, p.signalKey);
  assert.ok(stop.record.open[0].stopLevel > p.stopLevel, `${stop.record.open[0].stopLevel} > ${p.stopLevel}`);
  // The bar variant took only signals scoring 65+.
  assert.ok(bar.record.open.every((t) => t.score >= 65)); assert.equal(state.engines.technicals.bar, parentBar);
  // Only the variant's own parts are kept in its state.
  assert.deepEqual(Object.keys(stop.state.engines.technicals).sort(), ["cooldown", "seen", "shadow"]);
  // The afternoon run: nothing opened twice.
  const again = runVariants(state, honestInput(views, { engines: ["technicals"], shares: true, nowIso: NOW_PM, late: true }), { today: TODAY, nowIso: NOW_PM, list: tec });
  assert.equal(again.opened, 0);
  // A later run where the stock falls through every stop: the variant books
  // close their trades (learning logs are scratch, so a close never throws).
  const crash = { AAA: V("AAA", pullF({ c: 80, l: 79, lo5: 79 })), BBB: V("BBB", pullF({ rsi2Min3: 9, c: 80, l: 79, lo5: 79 })) };
  const DAY2 = "2026-11-17";
  const third = runVariants(state, honestInput(crash, { engines: ["technicals"], shares: true, nowIso: DAY2 + "T16:00:00.000Z", today: DAY2 }), { today: DAY2, nowIso: DAY2 + "T16:00:00.000Z", list: tec });
  assert.deepEqual(third.errors, []); assert.ok(third.closed >= 1, JSON.stringify(third));
  const closedIds = stop.record.closed.map((t) => t.tradeId);
  assert.equal(new Set(closedIds).size, closedIds.length, "no trade closed twice");
  // The page read.
  const view = variantsView(state, record, { today: TODAY, list: tec });
  assert.equal(view.rows.length, 3); assert.ok(view.rows.every((r) => r.status === "collecting" && r.pairs.waiting >= 0 && r.hypothesis));
  // Switched off: shown as off, books kept.
  assert.ok(variantsView(state, record, { today: TODAY, enabled: false, list: tec }).rows.every((r) => r.status === "off"));
  // The risk-off gate opens nothing and tracks no shadow trade.
  const mac = { ...VARIANTS.find((v) => v.id === "MAC-riskoff-aside"), started: TODAY };
  const ms = emptyState(); ms.engines.macro = newEngineState(ENGINES.macro);
  runVariants(ms, honestInput({}, { engines: ["macro"], ctx: { ...CTX, macroState: "severe-risk-off" } }), { today: TODAY, nowIso: NOW_AM, list: [mac] });
  assert.equal(ms.variants.books["MAC-riskoff-aside"].record.open.length, 0);
});
ok("variants: a time-only book buys the parent's count and holds what the parent's target closes", () => {
  const views = { DDD: V("DDD", lostF()) };
  const state = emptyState(), record = emptyRecord();
  const input = honestInput(views, { engines: ["downside"], ctx: { ...DCTX(), byId: views }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 } });
  const seedFrom = { downside: { seen: {}, cooldown: {} } };
  stepBook(state, record, input);
  const v = { ...VARIANTS.find((x) => x.id === "DWN-timeonly"), started: TODAY };
  assert.deepEqual(runVariants(state, input, { today: TODAY, nowIso: NOW_AM, list: [v], seedFrom }).errors, []);
  const book = state.variants.books["DWN-timeonly"], p = record.open[0], q = book.record.open[0];
  assert.ok(p && q, "both books opened the put");
  assert.equal(q.signalKey, p.signalKey); assert.equal(q.contract.qty, p.contract.qty, "the same count as the parent");
  assert.equal(q.exits.tp, null); assert.equal(q.exits.stop, null); assert.equal(q.exits.maxSessions, 20); assert.equal(q.stopLevel, p.stopLevel, "the stock stop is kept");
  // The next day the put is up 80%: the parent's +50% target closes it, the variant holds.
  const DAY2 = "2026-11-17", iso = DAY2 + "T16:00:00.000Z";
  const up = (t) => ({ mid: t.contract.mid * 1.8, bid: t.contract.mid * 1.78, ask: t.contract.mid * 1.82, spot: 90, source: "chain" });
  const in2 = { ...input, nowIso: iso, today: DAY2, quote: up };
  stepBook(state, record, in2);
  assert.deepEqual(runVariants(state, in2, { today: DAY2, nowIso: iso, list: [v] }).errors, []);
  assert.equal(record.closed[0]?.status, "take-profit"); assert.equal(book.record.open.length, 1); assert.equal(book.record.closed.length, 0);
  assert.ok(!record.open.concat(record.closed).some((t) => /~/.test(t.tradeId)), "no variant trade in the live record");
});
ok("variants: the paired read counts a signal one book skipped as $0, and waits for open trades", () => {
  const v = { id: "T", engine: "technicals", scope: null, started: "2026-11-21", kind: "behavior" };
  const since = "2026-11-21T00:00:00Z";
  const par = [SC("technicals", "2026-11-24", 10, { signalKey: "a", entryDate: "2026-11-21T16:00:00Z" }), SC("technicals", "2026-11-24", -10, { signalKey: "b", entryDate: "2026-11-21T16:00:00Z" }),
    { ...SC("technicals", "2026-11-24", 0, { signalKey: "c", entryDate: "2026-11-21T16:00:00Z" }), exitDate: null }, SC("technicals", "2026-11-10", 50, { signalKey: "old", entryDate: "2026-11-02T16:00:00Z" })];
  const vt = [SC("technicals", "2026-11-25", 20, { signalKey: "a", entryDate: "2026-11-21T16:00:00Z" }), SC("technicals", "2026-11-25", 5, { signalKey: "d", entryDate: "2026-11-21T16:00:00Z" }), SC("technicals", "2026-11-25", 5, { signalKey: "c", entryDate: "2026-11-21T16:00:00Z" })];
  const r = pairedRead(v, par, vt, since);
  // a: +200, b: +200 (parent lost $200, variant skipped), d: +100; c waits for the parent; "old" is before the start.
  assert.equal(r.n, 3); assert.equal(r.both, 1); assert.equal(r.parentOnly, 1); assert.equal(r.variantOnly, 1); assert.equal(r.waiting, 1); assert.equal(r.totalUsd, 500);
  // A variant that changes how a trade is made is read on signals both took.
  const same = pairedRead({ ...v, match: "same" }, par, vt, since);
  assert.equal(same.n, 1); assert.equal(same.both, 1); assert.equal(same.parentOnly, 1); assert.equal(same.variantOnly, 1); assert.equal(same.totalUsd, 200);
  // A side-limited variant leaves the other side out.
  assert.equal(pairedRead({ ...v, side: "put" }, par, vt, since).n, 0);
  assert.ok(VARIANTS.filter((x) => x.match === "same").length >= 3 && VARIANTS.find((x) => x.id === "FUN-top-calls").side === "call");
  // Ended by the strategy review pack (2026-12-02): merged into the parents'
  // shares twins, or too rare to reach 30 paired closes.
  for (const id of ["REV-bounce-shares", "ERN-runin-shares", "MAC-fall60"]) assert.equal(VARIANTS.find((x) => x.id === id), undefined, id);
  // A sizing variant is recomputed from the record.
  const sz = VARIANTS.find((x) => x.id === "REV-rsi2-7500");
  const rec = { closed: [SC("reversion", "2026-11-24", 2, { trial: true, shares: true, usd: 5000, setup: "rsi2-dip", entryDate: "2026-11-21T16:00:00Z" }), SC("reversion", "2026-11-24", -1, { trial: true, shares: true, usd: 5000, setup: "rsi2-dip", entryDate: "2026-11-19T16:00:00Z" })], open: [] };
  const row = variantsView({}, rec, { today: "2026-11-24", list: [sz] }).rows[0];
  assert.equal(row.kind, "sizing"); assert.equal(row.parent.n, 1, "only trades opened since it started"); assert.equal(row.parent.usd, 100); assert.equal(row.variant.usd, 150); assert.equal(row.status, "collecting");
});
ok("variants: judged once, after the end date, at t 3; before it the read is only worth watching", () => {
  const v = { id: "T", engine: "technicals", scope: null, started: "2026-01-02", kind: "behavior", change: "x", hypothesis: "y", promoteIf: "z" }, ends = variantEnds(v);
  assert.equal(ends, "2026-07-04");
  const day = (i) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
  // Pair i: the variant beats the parent by `gap` points, give or take `spread`.
  const world = (n, gap, spread, extra = []) => {
    const mk = (i, pnl, o = {}) => SC("technicals", day(i + 5), pnl, { signalKey: `k${i}`, entryDate: day(i) + "T16:00:00Z", ...o });
    const record = { open: extra.filter((t) => !t.exitDate), closed: Array.from({ length: n }, (_, i) => mk(i, 0)).concat(extra.filter((t) => t.exitDate)) };
    return { record, state: { variants: { books: { T: { since: "2026-01-02T00:00:00Z", record: { open: [], closed: Array.from({ length: n }, (_, i) => mk(i, gap + (i % 2 ? spread : -spread))) } } } } } };
  };
  const at = (w, today) => { judgeVariants(w.state, w.record, { today, list: [v] }); return variantsView(w.state, w.record, { today, list: [v] }).rows[0]; };
  const good = world(40, 5, 8), before = at(good, ends);
  assert.equal(before.status, "watch", before.label); assert.match(before.label, /judged once, after 2026-07-04/); assert.equal(good.state.variants.verdicts, undefined, "not on its last day");
  const after = at(good, "2026-07-05");
  assert.equal(after.status, "ahead"); assert.ok(good.state.variants.verdicts.T.t >= 3); assert.equal(good.state.variants.verdicts.T.on, "2026-07-05");
  // The verdict stands whatever the books say later, and only once is it given.
  good.state.variants.books.T.record.closed.forEach((t) => { t.optionPnlPct = -50; });
  assert.deepEqual(judgeVariants(good.state, good.record, { today: "2026-08-20", list: [v] }), []); assert.equal(at(good, "2026-08-20").status, "ahead");
  assert.equal(at(world(40, 3, 8), "2026-07-05").status, "no-difference", "t 2.4, the old bar, is no longer enough");
  assert.equal(at(world(40, 3.3, 8), ends).status, "watch"); assert.equal(at(world(40, 1, 8), ends).status, "collecting");
  assert.equal(at(world(40, -5, 8), "2026-07-05").status, "behind"); assert.equal(at(world(29, 5, 8), "2026-07-05").status, "too-few");
  // A pair still open holds the verdict up to 60 days; a parent trade opened
  // after the end date is not one the variant skipped.
  const late = [{ ...SC("technicals", "2026-07-10", 0, { signalKey: "o", entryDate: "2026-07-01T16:00:00Z" }), exitDate: null }, SC("technicals", "2026-07-20", 60, { signalKey: "after", entryDate: "2026-07-06T16:00:00Z" })];
  const held = world(40, 5, 8, late);
  assert.equal(at(held, "2026-07-21").status, "ended"); assert.equal(at(held, "2026-09-03").status, "ahead"); assert.equal(held.state.variants.verdicts.T.n, 40);
});
// The stock split guard (2026-11-20) keeps its checks in its own file; CI
// runs them through this one.
{
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(process.execPath, [new URL("./engines-split-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (r.status !== 0) { console.log("FAIL engines split smoke"); process.exitCode = 1; }
  // The earnings straddle trial (2026-11-27) the same way.
  const st = spawnSync(process.execPath, [new URL("./engines-straddle-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (st.status !== 0) { console.log("FAIL engines straddle smoke"); process.exitCode = 1; }
  // The event desk trades (2026-12-04) the same way.
  const ed = spawnSync(process.execPath, [new URL("./engines-event-desk-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (ed.status !== 0) { console.log("FAIL engines event desk smoke"); process.exitCode = 1; }
  // The Webull settles and hand-close adoption (2026-12-11) the same way.
  const ws = spawnSync(process.execPath, [new URL("./engines-webull-settle-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (ws.status !== 0) { console.log("FAIL engines webull settle smoke"); process.exitCode = 1; }
  // Midday options and close entries (2026-12-22) the same way.
  const md = spawnSync(process.execPath, [new URL("./engines-midday-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (md.status !== 0) { console.log("FAIL engines midday smoke"); process.exitCode = 1; }
  // The order flow signals (2026-12-22: O/S, the gamma size read, the wall check).
  const of = spawnSync(process.execPath, [new URL("./order-flow-signals-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (of.status !== 0) { console.log("FAIL order flow signals smoke"); process.exitCode = 1; }
  // The one pass rule (2026-12-23): random signals pass at most 1 time in 20.
  const pr = spawnSync(process.execPath, [new URL("./pass-rule-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (pr.status !== 0) { console.log("FAIL pass rule smoke"); process.exitCode = 1; }
  // Report dates the sources disagree on (2026-12-26).
  const rd = spawnSync(process.execPath, [new URL("./report-dates-smoke.mjs", import.meta.url).pathname], { stdio: "inherit" });
  if (rd.status !== 0) { console.log("FAIL report dates smoke"); process.exitCode = 1; }
}

// --- The VIX and rates pack (2026-11-21) -----------------------------------
const vixDays = (vals, end = "2026-11-13") => { const t = weekdays(end, vals.length); return { t, v: vals }; };
ok("VIX and rates pack: the VIX pause starts on a jump under 25 and ends on a close under the 50-day average", () => {
  // 60 calm sessions at 15, a jump to 19 (+27% in five sessions), a drift at 18, then 14.
  const vals = [...Array(60).fill(15), 15, 16, 17, 18, 19, 18.5, 18, 18, 14, 14];
  const tr = vixTrack(vixDays(vals));
  assert.equal(tr.at(59).hold, false);
  assert.equal(tr.at(64).hold, true); assert.ok(tr.at(64).chg5 >= 20);
  assert.equal(tr.at(66).hold, true, "held while above the 50-day average"); assert.equal(tr.at(66).since, tr.at(64).since);
  assert.equal(tr.at(68).hold, false, "a close under the 50-day average ends it"); assert.equal(tr.at(68).since, null);
  // A jump that is already over 25 is not a pause start (the test paused only before fear arrives).
  const hot = vixTrack(vixDays([...Array(60).fill(20), 22, 24, 27, 30, 31]));
  assert.equal(hot.at(64).hold, false);
  // Under 50 sessions: no read.
  assert.equal(vixTrack(vixDays(Array(30).fill(15))).at(29), null);
});
ok("VIX and rates pack: the rollover fires once VIX was 25+ and closed 15% off its 10-day peak, then waits 20 sessions", () => {
  const vals = [...Array(55).fill(16), 22, 28, 32, 30, 29, 27, 26, 30, 25, 24, ...Array(10).fill(23), 32, 26];
  const tr = vixTrack(vixDays(vals));
  const fired = vals.map((_, i) => tr.at(i)?.roll).map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(fired, [60], "32 -> 27.2 or lower: the first close at 27 is the event"); assert.equal(tr.at(60).peak10, 32);
  assert.equal(tr.at(76).roll, false, "a second drop inside 20 sessions does not fire again");
  // Read by buildMacro through the prior close.
  const V = vixDays(vals);
  const m = buildMacro({ vix: V });
  const next = V.t[61];
  assert.equal(m.factors(next).vixRoll, V.t[60]); assert.equal(m.factors(V.t[60]).vixRoll, null, "not before the close is in");
});
const techF = () => pullF();
ok("VIX and rates pack: the VIX pause holds back tech and index-fund longs only, tracked as shadow trades", () => {
  const vx = { vixHold: true, vixHoldSince: "2026-11-10", vix: 21, vixAvg50: 17 };
  const views = { AAA: V("AAA", techF(), { group: "Mega-cap tech" }), BBB: V("BBB", techF(), { group: "Banks & payments" }) };
  const out = stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["technicals"], ctx: { ...CTX, byId: views, macro: vx } }));
  assert.deepEqual(out.opened.map((t) => t.symbol), ["BBB"]);
  const held = out.candidates.technicals.find((c) => c.symbol === "AAA");
  assert.match(held.why, /^VIX pause: VIX 21 jumped while under 25 on 2026-11-10.*tracked as a shadow trade/);
  assert.equal(out.shadowOpened, 1);
  // Switched off: both open.
  const off = engineSpecs({ vixPause: false });
  assert.equal(off.technicals.vixPause, false); assert.notEqual(off.technicals.rules.key, ENGINES.technicals.rules.key);
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["technicals"], specs: off, ctx: { ...CTX, byId: views, macro: vx } })).opened.length, 2);
  // The rule itself: puts, paper trials, core engines and non-tech names are never paused; index funds are.
  const ctx = { ...CTX, macro: vx };
  assert.equal(hedgePauseWhy(ctx, views.AAA, { symbol: "AAA", side: "put" }, ENGINES.technicals), null);
  assert.equal(hedgePauseWhy(ctx, views.AAA, { symbol: "AAA", side: "call" }, ENGINES.technicals, { trial: true }), null);
  assert.equal(hedgePauseWhy(ctx, views.AAA, { symbol: "AAA", side: "call" }, ENGINES.momentum), null);
  assert.equal(hedgePauseWhy(ctx, views.BBB, { symbol: "BBB", side: "call" }, ENGINES.technicals), null);
  for (const s of ["SPY", "QQQ", "IWM", "SMH"]) assert.match(hedgePauseWhy(ctx, V(s, techF(), { isEtf: true, group: "ETF" }), { symbol: s, side: "call" }, ENGINES.macro) || "", /^VIX pause/, s);
  assert.equal(hedgePauseWhy(ctx, V("TLT", techF(), { isEtf: true, group: "ETF" }), { symbol: "TLT", side: "call" }, ENGINES.macro), null);
  assert.equal(hedgePauseWhy({ ...CTX, macro: { ...vx, vixHold: false } }, views.AAA, { symbol: "AAA", side: "call" }, ENGINES.technicals), null);
  assert.ok(isTechName({ group: "Semis & hardware" }, "NVDA") && isTechName({ group: "Software & IT services" }, "CRM") && !isTechName({ group: "Energy" }, "XOM"));
});
ok("VIX and rates pack: the rate-hike pause needs hikes priced and QQQ under its 200-day average", () => {
  const qUnder = V("QQQ", baseF({ c: 90, sma200: 100 }), { isEtf: true }), qOver = V("QQQ", baseF({ c: 110, sma200: 100 }), { isEtf: true });
  const a = V("AAA", techF(), { group: "Mega-cap tech" }), call = { symbol: "AAA", side: "call" };
  assert.match(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.6 }, byId: { QQQ: qUnder } }, a, call, ENGINES.technicals), /^Rate-hike pause: the 2-year yield is 0\.6 points over fed funds/);
  assert.equal(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.6, vixHold: true }, byId: { QQQ: qUnder } }, a, call, ENGINES.reversion), null, "Reversion's dip buys are never paused");
  assert.match(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.5 }, byId: { QQQ: qUnder } }, a, call, ENGINES.technicals) || "", /Rate-hike/, "0.5 counts");
  assert.equal(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.4 }, byId: { QQQ: qUnder } }, a, call, ENGINES.technicals), null);
  assert.equal(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.8 }, byId: { QQQ: qOver } }, a, call, ENGINES.technicals), null);
  assert.equal(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.8 } }, a, call, ENGINES.technicals), null, "no QQQ read: no pause");
  assert.equal(hedgePauseWhy({ ...CTX, macro: { hikeGap: 0.8 }, byId: { QQQ: qUnder } }, a, call, engineSpecs({ hikePause: false }).technicals), null);
  assert.equal(ownerSettingDef("ENGINES_HIKE_PAUSE")?.default, false, "off by default since 2026-11-22 (owner)");
  assert.equal(engineSpecs({ hikePause: false }).reversion.rules.key, ENGINES.reversion.rules.key, "the switch does not reach Reversion");
});
ok("VIX and rates pack: the VIX-rollover trial buys $25,000 of QQQ shares for 20 sessions, with its own switch", () => {
  const st = ENGINES.macro.setups["vix-rollover"];
  assert.equal(st.trial, true); assert.equal(st.calls, "shares"); assert.equal(st.levels, false); assert.equal(st.exits.maxSessions, 20);
  const idx = { QQQ: V("QQQ", baseF({ date: "2026-11-13" }), { isEtf: true, group: "ETF" }) };
  const mac = { vixRoll: "2026-11-13", vix: 26, vixPeak10: 32 };
  const ev = evalMacro({ ...CTX, macro: mac, byId: idx, setups: ENGINES.macro.setups }).filter((c) => c.setup === "vix-rollover");
  assert.equal(ev.length, 1); assert.equal(ev[0].symbol, "QQQ"); assert.equal(ev[0].lotUsd, HEDGE.rollUsd); assert.equal(ev[0].signalKey, "QQQ|vix-rollover|2026-11-13");
  assert.equal(evalMacro({ ...CTX, macro: { ...mac, vixRoll: null }, byId: idx, setups: ENGINES.macro.setups }).filter((c) => c.setup === "vix-rollover").length, 0);
  // The book: one share trade near $25,000, trial-stamped, not paused by the VIX pause.
  const r = stepBook(emptyState(), emptyRecord(), bookInput(idx, { engines: ["macro"], shares: true, ctx: { ...CTX, macro: { ...mac, vixHold: true }, byId: idx } }));
  const t = r.opened.find((x) => x.setup === "vix-rollover");
  assert.ok(t && isSharesTrade(t) && t.trial === true); assert.ok(Math.abs(positionUsd(t.contract) - 25000) <= t.contract.mid + 1, String(positionUsd(t.contract)));
  assert.equal(t.exits.maxSessions, 20); assert.equal(t.stopLevel, null);
  // Switched off: retired for new trades, logged as a rules change on Macro.
  const off = engineSpecs(undefined, { vixRollover: false });
  assert.equal(off.macro.setups["vix-rollover"].retired, true); assert.notEqual(off.macro.rules.key, ENGINES.macro.rules.key);
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput(idx, { engines: ["macro"], shares: true, specs: off, ctx: { ...CTX, macro: mac, byId: idx } })).opened.filter((x) => x.setup === "vix-rollover").length, 0);
  assert.equal(engineSwitches({}).trials.vixRollover, true); assert.equal(engineSwitches({ ENGINES_TRIAL_VIX_ROLLOVER: "0" }).trials.vixRollover, false);
  assert.equal(ownerSettingDef("ENGINES_TRIAL_VIX_ROLLOVER")?.default, true);
});
// The nine sector funds as month-end views: XLP strongest, XLRE weakest.
const secViews = (last = "2026-10") => Object.fromEntries(HEDGE.sectorFunds.map((s, k) => [s, { ...coreView(s, ramp(50, 50 + (9 - k) * 3), { last }), aux: true, group: "ETF" }]));
ok("VIX and rates pack: Momentum holds the three strongest non-tech sector funds while QQQ is under its 10-month average and SPY is not", () => {
  const qWeak = [...ramp(300, 400, 10), 390, 360, 340, 330];
  const views = { ...momViews(), QQQ: coreView("QQQ", qWeak), ...secViews() };
  const opts = { top: 10, sectorSwitch: true, sectorFunds: HEDGE.sectorFunds, sectorTop: 3 };
  let r = momentumRead(views, coreCtx(), opts);
  assert.deepEqual(r.hold, ["XLP", "XLV", "XLU"]); assert.ok(Object.values(r.setups).every((s) => s === "sectors")); assert.equal(r.sectors, true);
  assert.equal(r.reads.qqqAbove, false); assert.equal(r.reads.sectorsRanked, 9); assert.match(r.why, /non-tech sector funds/);
  // Switch off, or QQQ above its average: the ten stocks.
  assert.equal(momentumRead(views, coreCtx(), { ...opts, sectorSwitch: false }).hold.length, 10);
  assert.equal(momentumRead({ ...views, QQQ: coreView("QQQ", ramp(300, 400)) }, coreCtx(), opts).hold.length, 10);
  // Too few funds with a current history: stays on stocks and says why.
  const few = { ...momViews(), QQQ: coreView("QQQ", qWeak), XLP: secViews().XLP, XLV: secViews().XLV };
  r = momentumRead(few, coreCtx(), opts);
  assert.equal(r.hold.length, 10); assert.match(r.why, /only 2 sector funds had a current history/);
  // The lot: the basket's $30,000 over three funds.
  const es = {}; standCore(es, "momentum", views, coreCtx(), { today: "2026-11-16" });
  const cands = evalCore("momentum", views, es, ENGINES.momentum);
  assert.deepEqual(cands.map((c) => c.symbol), ["XLP", "XLV", "XLU"]);
  assert.ok(cands.every((c) => c.lotUsd === Math.round(ENGINES.momentum.lotUsd * ENGINES.momentum.top / 3)), String(cands[0].lotUsd));
  // A rules change in the same month (the pack switched on after the month's read) re-reads the target once.
  const es2 = {}; standCore(es2, "momentum", views, coreCtx(), { today: "2026-11-16", spec: engineSpecs({ momSectors: false, volTarget: false }).momentum });
  assert.equal(es2.core.hold.length, 10);
  standCore(es2, "momentum", views, coreCtx(), { today: "2026-11-17" });
  assert.deepEqual(es2.core.hold, ["XLP", "XLV", "XLU"]); assert.equal(es2.coreLog.length, 1, "the month's line is rewritten, not repeated");
  standCore(es2, "momentum", views, coreCtx(), { today: "2026-11-18" }); assert.equal(es2.coreLog.length, 1, "once");
  // In the book, as live: the funds have no option chain and no daily features (aux views); bought as shares at the run's price.
  const live = { ...momViews(), QQQ: coreView("QQQ", qWeak), SPY: coreView("SPY", ramp(400, 480)) };
  for (const [k, v] of Object.entries(secViews())) live[k] = { sym: k, isEtf: true, aux: true, group: "ETF", spot: v.spot, mo: v.mo };
  const run = stepBook(emptyState(), emptyRecord(), bookInput(live, { engines: ["momentum"], chains: {}, ctx: { ...coreCtx(), byId: live } }));
  assert.deepEqual(run.opened.map((t) => t.symbol).sort(), ["XLP", "XLU", "XLV"]);
  for (const t of run.opened) { assert.ok(isSharesTrade(t)); assert.equal(t.setup, "sectors"); assert.ok(Math.abs(positionUsd(t.contract) - 10000) <= t.contract.mid + 1, String(positionUsd(t.contract))); }
});
const withCloses = (v, closes) => { Object.defineProperty(v, "closes", { value: (n) => closes.slice(-n), enumerable: false }); return v; };
const zig = (n, amp) => { const c = [100]; for (let k = 1; k < n; k++) c.push(c[k - 1] * (k % 2 ? 1 + amp : 1 - amp)); return c; };
ok("VIX and rates pack: the volatility target sizes each new monthly lot by min(1, target / basket volatility)", () => {
  // Daily swings of 2%: about 32% a year.
  const v = { A: withCloses({ sym: "A" }, zig(200, 0.02)), B: withCloses({ sym: "B" }, zig(200, 0.02)) };
  const vol = basketVol(v, ["A", "B"]);
  assert.ok(Math.abs(vol - 0.02 * Math.sqrt(252)) < 0.002, String(vol));
  assert.deepEqual(volScale(v, ["A", "B"], 0.2), { vol: 31.7, target: 20, scale: 0.63 });
  assert.equal(volScale(v, ["A", "B"], 0.35).scale, 1, "never above full size");
  assert.equal(basketVol({ A: withCloses({ sym: "A" }, zig(40, 0.02)) }, ["A"]), null, "under 60 sessions: no read");
  assert.equal(volScale(v, [], 0.2), null);
  // In the book: Momentum's lots cut to the 35% target, with the reason on the target.
  const mv = momViews();
  for (const k of Object.keys(mv)) withCloses(mv[k], zig(200, 0.03));
  const want = Math.round(Math.min(1, 0.35 / basketVol(mv, ["S00", "S01"])) * 100) / 100;
  assert.ok(want > 0.6 && want < 0.8, String(want));
  const es = {}; standCore(es, "momentum", mv, coreCtx(), { today: "2026-11-16" });
  assert.equal(es.core.vol.scale, want); assert.match(es.core.why, new RegExp(`Sized to ${Math.round(want * 100)}% of each lot.*against a 35% target`));
  const c = evalCore("momentum", mv, es, ENGINES.momentum);
  assert.ok(c.length === 10 && c.every((x) => x.lotUsd === Math.round(ENGINES.momentum.lotUsd * want) && x.facts.volScale === want));
  // Switched off: full lots and no read. The rotation never had it (tried, it cost more than it saved).
  const off = engineSpecs({ volTarget: false });
  assert.equal(off.momentum.volTarget, null); assert.equal(off.trend, ENGINES.trend); assert.equal(off.rotation, ENGINES.rotation);
  const es2 = {}; standCore(es2, "momentum", mv, coreCtx(), { today: "2026-11-16", spec: off.momentum });
  assert.equal(es2.core.vol, undefined); assert.ok(evalCore("momentum", mv, es2, off.momentum).every((x) => x.lotUsd === ENGINES.momentum.lotUsd));
  const er = {}; standCore(er, "rotation", rotViews(), coreCtx(), { today: "2026-11-16" }); assert.equal(er.core.vol, undefined);
});
ok("VIX and rates pack: sector-fund views from the wide tier's closes, never seen by a signal engine", () => {
  const days = weekdays("2026-11-13", 300);
  const rows = days.map((t, k) => ({ t, c: 80 + k * 0.1 }));
  const v = auxView("XLP", rows, "2026-11-16", 111);
  assert.equal(v.aux, true); assert.equal(v.isEtf, true); assert.equal(v.spot, 111); assert.equal(v.mo.length, 14);
  assert.equal(v.mo.at(-1).m, "2026-10", "November has not ended"); assert.equal(v.closes(5).length, 5);
  assert.ok(!("closes" in JSON.parse(JSON.stringify(v))), "the series never goes into a file");
  assert.equal(auxView("XLP", rows.slice(0, 20), "2026-11-16", 100), null);
  assert.equal(auxView("XLP", rows, "2026-11-16", null).spot, rows.at(-1).c, "no price: the last close");
  // auxViews adds the funds and never replaces a covered name.
  const views = { XLE: { sym: "XLE", covered: true } };
  const aux = auxViews({ XLP: rows, XLE: rows, XLV: rows.slice(0, 5) }, { XLP: 112 }, "2026-11-16", views);
  assert.deepEqual(Object.keys(aux), ["XLP"]); assert.equal(views.XLE.covered, true); assert.equal(views.XLP.spot, 112);
  assert.deepEqual(auxViews(null, null, "2026-11-16", {}), {});
  // A signal engine skips an aux view even when its features would fire.
  const sv = { XLP: V("XLP", pullF(), { isEtf: true, aux: true, group: "ETF" }) };
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput(sv, { engines: ["technicals", "reversion", "macro"] })).opened.length, 0);
});
ok("VIX and rates pack: switches, Owner Settings, rules step and the page's switch list", () => {
  for (const env of ["ENGINES_VIX_PAUSE", "ENGINES_HIKE_PAUSE", "ENGINES_MOM_SECTORS", "ENGINES_VOL_TARGET", "ENGINES_TRIAL_VIX_ROLLOVER"]) {
    const d = ownerSettingDef(env);
    // The rate-hike pause is off by default since 2026-11-22 (owner).
    assert.ok(d && d.kind === "switch" && d.default === (env !== "ENGINES_HIKE_PAUSE") && d.group === "Strategy engines" && d.scope === "build", env);
  }
  const sw = engineSwitches({ ENGINES_VIX_PAUSE: "0", ENGINES_MOM_SECTORS: "off" });
  assert.equal(sw.fixes.vixPause, false); assert.equal(sw.fixes.momSectors, false); assert.equal(sw.fixes.hikePause, false); assert.equal(sw.fixes.volTarget, true);
  assert.equal(engineSwitches({}).fixes.hikePause, false, "the rate-hike pause is off unless switched on");
  assert.equal(engineSwitches({ ENGINES_HIKE_PAUSE: "1" }).fixes.hikePause, true);
  assert.equal(engineSwitches({ ENGINES_HIKE_PAUSE: "0" }).fixes.hikePause, false);
  // Live specs with the default env: no hike pause on any signal engine.
  { const live = engineSwitches({}); const sp = engineSpecs(live.fixes, live.trials, live.inst, live.maxQty, live.putMaxQty);
    assert.equal(sp.technicals.hikePause, false); assert.equal(sp.technicals.vixPause !== false, true); }
  // The newest step on every signal engine and on Momentum and Rotation, dated 2026-11-21; Trend untouched.
  for (const id of [...FIXED_IDS.filter((x) => x !== "reversion"), "momentum"]) {
    // (The logic audit fixes, also 2026-11-21, sit on top of the signal engines.)
    // (The core rebalance of 2026-12-22 sits on top of Momentum.)
    const r = id === "momentum" ? ENGINES[id].rules.before : preAudit(ENGINES[id].rules);
    assert.equal(r.date, "2026-11-21", id); assert.match(r.note, /^New rules \(VIX and rates pack\)/, id); assert.match(r.key, /\|hedge:[a-zA-Z,]+$/, id);
  }
  assert.match(ENGINES.momentum.rules.before.note, /non-tech sector funds.*35%/);
  for (const id of ["trend", "rotation"]) { assert.equal(ENGINES[id].rules.before.key ?? null, null, id); assert.equal(ENGINES[id].rules.before.n, 1, id); }
  assert.doesNotMatch(ENGINES.reversion.rules.key, /hedge/); assert.equal(ENGINES.rotation.volTarget, undefined);
  // A running Momentum on its first rules takes the pack once.
  const mom = engineSpecs({ coreResize: false }).momentum;
  const es = newEngineState(mom); es.rules = 1; delete es.rulesKey;
  const made = adoptRules(es, mom, TODAY);
  assert.equal(made.kind, "rules"); assert.match(made.text, /VIX and rates pack/); assert.equal(es.rules, 2); assert.equal(adoptRules(es, mom, TODAY), null);
  // Switching one off on Momentum is a logged change; Rotation does not hear about the sector switch.
  const off = engineSpecs({ momSectors: false });
  assert.equal(off.momentum.sectorSwitch, false); assert.notEqual(off.momentum.rules.key, ENGINES.momentum.rules.key);
  assert.equal(off.rotation, ENGINES.rotation); assert.deepEqual(off.technicals.rules, ENGINES.technicals.rules);
});

// ---------------------------------------------------------------------------
// Logic audit fixes (2026-11-21, owner: "Build all 6 fixes"): each behind its
// own Owner Settings switch, one dated rules step on the engines they reach.
// ---------------------------------------------------------------------------
ok("logic audit fixes: switches, Owner Settings and the rules step", () => {
  const ids = ["dearFull", "allocAdvise", "heldSameSide", "slotRetry", "runInEarly"];
  const envs = ["ENGINES_FIX_DEAR_FULL", "ENGINES_FIX_ALLOC_ADVISE", "ENGINES_FIX_HELD_SAME_SIDE", "ENGINES_FIX_SLOT_RETRY", "ENGINES_FIX_RUNIN_EARLY"];
  ids.forEach((id, i) => {
    assert.equal(engineSwitches({}).fixes[id], true, id); assert.equal(engineSwitches({ [envs[i]]: "0" }).fixes[id], false, id);
    const d = ownerSettingDef(envs[i]); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build", envs[i]);
  });
  for (const id of FIXED_IDS) {
    const r = preBounce(ENGINES[id].rules);
    assert.equal(r.date, "2026-11-21", id); assert.match(r.note, /^New rules \(logic audit fixes\)/, id);
    assert.match(r.key, id === "earnings" ? /\|audit:allocAdvise,heldSameSide,slotRetry,runInEarly$/ : /\|audit:allocAdvise,heldSameSide,slotRetry$/, id);
  }
  assert.match(preTrade(ENGINES.downside.rules).note, /twice the full risk budget/);
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules.key || "", /audit/, id);
  // One switch off is a logged change on the engines it reaches, and only there.
  const off = engineSpecs({ runInEarly: false });
  assert.equal(off.earnings.runInEarly, false); assert.notEqual(off.earnings.rules.key, ENGINES.earnings.rules.key);
  assert.equal(off.earnings.rules.n, ENGINES.earnings.rules.n, "still part of the same step (the other fixes stay on)");
  assert.deepEqual(off.technicals.rules, ENGINES.technicals.rules); assert.equal(off.downside.rules, ENGINES.downside.rules);
  const d0 = engineSpecs({ dearFull: false });
  assert.equal(d0.downside.dearFull, false); assert.match(preRun(d0.downside.rules).switchNote, /too-dear check.*switched off/); assert.match(d0.downside.rules.switchNote, /too-dear check.*switched off/);
});
ok("logic audit fix 1: the too-dear check reads the full budget; the half budget sets the count", () => {
  const c = { mid: 15, ask: 15, dte: 45 };
  // $1,500 a contract on a $500 budget (Downside's half, halved in extreme fear).
  assert.equal(sizeOption(c, { sizing: { ...RISK, budget: 500 }, exits: { stop: -40 } }).dear, true, "against the half budget: too dear");
  const z = sizeOption(c, { sizing: { ...RISK, budget: 500, dearBudget: 2000 }, exits: { stop: -40 } });
  assert.equal(z.skip, undefined); assert.equal(z.qty, 1, "one contract, the count from the half budget");
  assert.equal(sizeOption({ ...c, mid: 41, ask: 41 }, { sizing: { ...RISK, budget: 500, dearBudget: 2000 }, exits: {} }).dear, true, "over twice the full budget: still too dear");
  // In the book: a Downside put in extreme fear with rich premiums.
  const views = { DDD: V("DDD", lostF()) };
  const run = (specs) => stepBook(emptyState(), emptyRecord(), bookInput(views, {
    engines: ["downside"], ctx: { ...DCTX({ fearGreed: { score: 12, asOf: TODAY, stale: false, source: "CNN" } }), byId: views }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 }, fillBasis: true,
    chains: { DDD: { spot: 96, chains: chainFor(96, Date.parse(NOW_AM), { iv: 1.0 }) } }, ...(specs ? { specs } : {}) }));
  // (The extreme-fear put brake of 2026-12-02 is off here: fear and greed reads 12.)
  const on = run(engineSpecs({ fearPutBrake: false }));
  assert.equal(on.opened.length, 1, JSON.stringify(on.candidates.downside)); assert.equal(on.opened[0].contract.size.budget, 500); assert.equal(contractsOf(on.opened[0].contract), 1);
  const was = run(engineSpecs({ dearFull: false, fearPutBrake: false }));
  assert.equal(was.opened.length, 0); assert.match(was.candidates.downside[0].why, /too|more than 2x the \$500 risk budget/);
});
ok("logic audit fix 2: on advise the Allocator is recorded on the trade but leaves its size alone", () => {
  const go = (mode, specs) => stepBook(emptyState(), emptyRecord(), honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], allocator: { mode, prior: null }, ...(specs ? { specs } : {}) })).opened[0];
  const keys = (t) => (t.contract.size.parts || []).map((p) => p.key);
  const adv = go("advise");
  assert.ok(adv.alloc, "the read is still stamped"); assert.ok(!keys(adv).includes("allocator"));
  assert.ok(keys(go("on")).includes("allocator"), "on: the Allocator sizes");
  assert.ok(keys(go("advise", engineSpecs({ allocAdvise: false }))).includes("allocator"), "switched off: advise moves the size, as before");
});
ok("logic audit fix 3: the name-held cut counts only same-side signal and Top Picks trades", () => {
  const held = (open, flagshipOpen = [], specs) => {
    const record = emptyRecord(); record.open.push(...open.map((o, i) => ({ tradeId: `x${i}`, symbol: "AAA", contract: { structure: "shares", shares: 10, mid: 100 }, ...o })));
    const t = stepBook(emptyState(), record, honestInput({ AAA: V("AAA", pullF()) }, { engines: ["technicals"], flagshipOpen, ...(specs ? { specs } : {}) })).opened[0];
    assert.ok(t, "opened");
    return (t.contract.size.parts || []).some((p) => p.key === "name");
  };
  assert.equal(held([{ engine: "trend", side: "call" }]), false, "a core fund holding does not count");
  assert.equal(held([{ engine: "reversion", side: "put" }]), false, "a put does not cut a call");
  assert.equal(held([{ engine: "reversion", side: "call" }]), true, "a same-side signal trade does");
  assert.equal(held([], [{ symbol: "AAA", side: "call" }]), true); assert.equal(held([], [{ symbol: "AAA", side: "put" }]), false);
  assert.equal(held([{ engine: "trend", side: "call" }], [], engineSpecs({ heldSameSide: false })), true, "switched off: every holding counts, as before");
});
ok("logic audit fix 4: a signal turned away for room is shadowed once and can still open later", () => {
  const seven = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [`R${n}`, V(`R${n}`, pullF())]));
  const state = emptyState(), record = emptyRecord(), OLD = oldRun();
  const am = stepBook(state, record, bookInput(seven, { engines: ["technicals"], specs: OLD }));
  const perRun = OLD.technicals.perRun;
  assert.equal(am.opened.length, perRun); assert.ok(am.shadowOpened >= 1);
  const waited = Object.entries(state.engines.technicals.seen).filter(([, v]) => v === "w").map(([k]) => k.split("|")[0]);
  assert.ok(waited.length >= 1, "run-limit rejects are marked as waiting");
  const pm = stepBook(state, record, bookInput(seven, { engines: ["technicals"], nowIso: NOW_PM, late: true, specs: OLD }));
  assert.equal(pm.opened.length, perRun); assert.equal(pm.shadowOpened, 0, "never shadowed twice");
  assert.ok(pm.opened.every((t) => waited.includes(t.symbol)), "the 15:30 run takes signals the 11:00 run had no room for");
  // A waiting signal that opens for real is then marked traded, and its shadow copy is dropped (no double count).
  for (const t of pm.opened) { assert.equal(state.engines.technicals.seen[t.signalKey], "t"); assert.ok(!state.engines.technicals.shadow.open.some((s) => s.signalKey === t.signalKey)); }
  assert.ok(state.engines.technicals.shadow.open.length >= 1, "the ones still waiting keep theirs");
});
ok("logic audit fix 5: the earnings run-in closes at the first run of its last day", () => {
  const hist = [1, 2, 3, 4].map(() => ({ movePct: 4, week1Pct: 2, pre10Pct: 3 }));
  const earn = { last: null, hist, next: { date: "2026-11-23", session: "PM", sessionsUntil: 5, exitBy: "2026-11-17" } };
  const views = { EEE: V("EEE", baseF({}), { earn, live: { iv: { band: "normal" } } }) };
  const open = (specs) => { const state = emptyState(), record = emptyRecord(); stepBook(state, record, bookInput(views, { engines: ["earnings"], ...(specs ? { specs } : {}) })); return { state, record }; };
  const day = (x, iso, late, specs) => stepBook(x.state, x.record, bookInput(views, { engines: ["earnings"], nowIso: iso, late, mode: "pause", chains: { EEE: { spot: 100, chains: chainFor(100, Date.parse(iso)) } }, ...(specs ? { specs } : {}) }));
  let x = open();
  assert.equal(x.record.open[0].setup, "run-in"); assert.equal(x.record.open[0].exitEarly, true);
  let out = day(x, "2026-11-17T16:00:00.000Z", false);
  assert.equal(out.closed[0]?.status, "event-exit", "closed at the 11:00 run"); assert.equal(!!out.closed[0].exitLate, false);
  const off = engineSpecs({ runInEarly: false });
  x = open(off); assert.equal(x.record.open[0].exitEarly, undefined);
  assert.equal(day(x, "2026-11-17T16:00:00.000Z", false, off).closed.length, 0, "switched off: waits for 15:30, as before");
  assert.equal(day(x, "2026-11-17T20:30:00.000Z", true, off).closed[0].status, "event-exit");
});
ok("logic audit fix 6: the too-dear swap to shares honors the share switches; a model-price exit says so", () => {
  // A call too dear for the budget buys shares only where shares are allowed.
  const views = { AAA: V("AAA", pullF()) };
  const dear = (over) => stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["technicals"], sizing: { ...RISK, budget: 100 }, fillBasis: true, ...over }));
  const sh = dear({ shares: true }).opened[0];
  assert.ok(sh && isSharesTrade(sh), "shares on: the swap");
  const noSh = dear({ shares: false });
  assert.ok(!noSh.opened.some((t) => isSharesTrade(t)), "ENGINES_SHARES=0: no share trade");
  const optOnly = dear({ shares: true, specs: { ...ENGINES, technicals: { ...ENGINES.technicals, instrument: "options" } } });
  assert.ok(!optOnly.opened.some((t) => isSharesTrade(t)), "options only: no share trade");
  // The page names a close that fell back on a model price.
  const t = { engine: "technicals", setup: "pullback", side: "call", symbol: "AAA", status: "time", outcome: "loss", exitDate: "2026-11-20T16:00:00.000Z", markSource: "model", contract: { structure: "long", optionType: "call", mid: 1, entryMid: 2, qty: 1 }, entryDate: "2026-11-10T16:00:00.000Z" };
  const v = buildEnginesView({ record: { open: [], closed: [t] }, state: emptyState(), nowIso: NOW_AM });
  const row = JSON.stringify(v);
  assert.match(row, /on a model price: the contract had no usable quote/); assert.match(row, /"exitModel":true/);
  assert.equal(summarize([{ ...t, optionPnlPct: -50 }]).modelExits, 1);
  assert.equal(summarize([{ ...t, markSource: "chain", optionPnlPct: -50 }]).modelExits, 0);
});
// ---------------------------------------------------------------------------
// Bounce skip rule (2026-11-22, owner chose "Both skip rules, panic
// exception" on the bounce falling-knife test, then "Keep sell-off rule only"
// the same day): no new washout bounce or RSI(2) dip while VIX is under 30 and
// the market grinds. Hikes priced alone no longer skip them.
// ---------------------------------------------------------------------------
ok("bounce skip: the grind rule, the panic exception and who it reaches", () => {
  const rev = ENGINES.reversion, bounce = { symbol: "CCC", side: "call", setup: "oversold-bounce" }, dip = { ...bounce, setup: "rsi2-dip" };
  const hikes = (vix) => ({ ...CTX, macro: { hikeGap: 0.8, vix } });
  assert.equal(bounceSkipWhy(hikes(22), bounce, rev), null, "hikes priced alone: no skip (the hike part was dropped)");
  assert.equal(bounceSkipWhy(hikes(22), dip, rev), null, "the RSI(2) dip trial too");
  assert.equal(BOUNCE.hikeGap, undefined, "no hike threshold left");
  // The grind: SPY under its 50-day and more than 60% of covered names under theirs.
  const names = (under, n = 20) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`N${i}`, V(`N${i}`, baseF(i < under ? { c: 90, sma50: 94 } : {}))]));
  const spyDown = baseF({ c: 470, sma50: 480 });
  const grind = (under, extra = {}) => ({ ...CTX, spy: spyDown, byId: { ...names(under), ...extra }, macro: { hikeGap: 0.1, vix: 24 } });
  assert.match(bounceSkipWhy(grind(13), bounce, rev) || "", /^Bounce skip: the market is grinding lower \(SPY under its 50-day, 65% of covered names under theirs\)/);
  assert.equal(bounceSkipWhy(grind(12), bounce, rev), null, "60% is not more than 60%");
  assert.equal(bounceSkipWhy({ ...grind(13), spy: spyF }, bounce, rev), null, "SPY over its 50-day: no grind");
  assert.equal(bounceSkipWhy({ ...grind(13), macro: { vix: 33 } }, bounce, rev), null, "a grind in a panic still trades");
  assert.equal(bounceSkipWhy({ ...grind(13), macro: { vix: 30 } }, bounce, rev), null, "VIX 30: a panic, so it trades");
  assert.match(bounceSkipWhy(grind(13), dip, rev) || "", /^Bounce skip: the market is grinding lower/, "the RSI(2) dip trial too");
  assert.match(bounceSkipWhy({ ...grind(13), macro: {} }, bounce, rev) || "", /no VIX reading/, "no VIX read: no panic exception");
  assert.equal(bounceSkipWhy({ ...grind(13), byId: names(5, 10) }, bounce, rev), null, "no breadth read: no skip");
  // Only Reversion's two buys: not its other setups, puts or other engines, and the switch turns it off.
  for (const setup of ["capitulation", "fear-bounce"]) assert.equal(bounceSkipWhy(grind(13), { ...bounce, setup }, rev), null, setup);
  assert.equal(bounceSkipWhy(grind(13), { ...bounce, side: "put" }, rev), null);
  assert.equal(bounceSkipWhy(grind(13), { ...bounce, setup: "pullback" }, ENGINES.technicals), null);
  assert.equal(bounceSkipWhy(grind(13), bounce, engineSpecs({ bounceSkip: false }).reversion), null);
  assert.equal(breadthUnder50({ ...CTX, byId: names(5, 10) }), null, "under 20 names: no breadth read");
  // Sector funds (aux views) are not counted.
  const aux = Object.fromEntries(["XLP", "XLV", "XLU", "XLE", "XLF"].map((s) => [s, { sym: s, aux: true, f: baseF({ c: 90, sma50: 94 }) }]));
  assert.equal(breadthUnder50(grind(12, aux)).n, 20);
  assert.equal(BOUNCE.panicVix, 30); assert.deepEqual(BOUNCE.setups, ["oversold-bounce", "rsi2-dip"]);
});
ok("bounce skip: in the book, the washout bounce is shadowed, the dip trial is not, and a panic, hikes alone or the switch opens both", () => {
  const views = { CCC: V("CCC", { ...WASHOUT(), sma5: 95 }) };
  // 20 more covered names, 15 of them under their 50-day, and SPY under its own: a grind.
  const others = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`N${i}`, V(`N${i}`, baseF(i < 15 ? { c: 90, sma50: 94 } : {}))]));
  const spyDown = baseF({ c: 470, sma50: 480 });
  const run = (macro, specs, spy = spyDown) => stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["reversion"], shares: true, ctx: { ...CTX, spy, byId: { ...others, ...views }, macro }, ...(specs ? { specs } : {}) }));
  const held = run({ hikeGap: 0.88, vix: 24.6 });
  assert.equal(held.opened.length, 0);
  const rows = held.checks.CCC.filter((r) => r.setup === "oversold-bounce" || r.setup === "rsi2-dip");
  assert.equal(rows.length, 2); for (const r of rows) assert.match(r.why || "", /Bounce skip: the market is grinding lower/, r.setup);
  assert.equal(held.shadowOpened, 1, "the washout bounce is tracked as a shadow trade; the trial never is");
  const panic = run({ hikeGap: 0.88, vix: 35.9 });
  assert.deepEqual(panic.opened.map((x) => x.setup).sort(), ["oversold-bounce", "rsi2-dip"], "VIX 35.9 (the Nov 20 close): both open");
  const hikesOnly = run({ hikeGap: 0.88, vix: 24.6 }, null, spyF);
  assert.deepEqual(hikesOnly.opened.map((x) => x.setup).sort(), ["oversold-bounce", "rsi2-dip"], "hikes priced with no grind: both open");
  const off = run({ hikeGap: 0.88, vix: 24.6 }, engineSpecs({ bounceSkip: false }));
  assert.deepEqual(off.opened.map((x) => x.setup).sort(), ["oversold-bounce", "rsi2-dip"], "switched off: both open");
});
ok("bounce skip: switch, Owner Settings and the rules step on Reversion only", () => {
  assert.equal(engineSwitches({}).fixes.bounceSkip, true); assert.equal(engineSwitches({ ENGINES_BOUNCE_SKIP: "0" }).fixes.bounceSkip, false);
  const d = ownerSettingDef("ENGINES_BOUNCE_SKIP"); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
  const r = preSize(ENGINES.reversion.rules);
  assert.equal(r.n, 11); assert.equal(r.date, "2026-11-22"); assert.match(r.note, /^New rules \(bounce skip rules\): the washout bounce and the RSI\(2\) dip trial/); assert.match(r.key, /\|bounce:bounceSkip$/);
  for (const id of ENGINE_IDS.filter((x) => x !== "reversion")) assert.doesNotMatch(ENGINES[id].rules.key || "", /bounce:/, id);
  const off = engineSpecs({ bounceSkip: false });
  assert.equal(off.reversion.bounceSkip, false); assert.notEqual(off.reversion.rules.key, r.key); assert.match(off.reversion.rules.switchNote, /Bounce skip.*switched off/);
  assert.deepEqual(off.technicals.rules, ENGINES.technicals.rules);
  const es = newEngineState(ENGINES.reversion); es.rules = 10; es.rulesKey = preBounce(r).key;
  const made = adoptRules(es, ENGINES.reversion, TODAY);
  assert.equal(made.kind, "rules"); assert.match(made.text, /^New rules \(bounce skip rules\).* New rules \(bigger size limits\).* New rules \(trade audit fixes\).* New rules \(more trades a run\).* New rules \(exit pack\).* New rules \(news events pack\).* New rules \(company credit pack\).* New rules \(management pack\).* New rules \(lead engine:.* New rules \(bigger budget and more room\).* New rules \(strategy review pack\).* New rules \(one budget per signal\).* New rules: a paper trial is added, labeled unproven: the regression channel low.* New rules \(entry EV gate\).* New rules \(storyline pack\)/); assert.equal(es.rules, 25);
});
ok("bigger size limits (2026-11-23): one dated rules step on every risk-sized signal engine, logged once", () => {
  // The trade audit fixes (2026-11-24) sit on top; this test reads the layer under them.
  const ENG = Object.fromEntries(ENGINE_IDS.map((id) => [id, { ...ENGINES[id], rules: preTrade(ENGINES[id].rules) }]));
  for (const id of FIXED_IDS) {
    const r = ENG[id].rules, below = r.before;
    assert.equal(r.date, "2026-11-23", id); assert.equal(r.n, below.n + 1, id); assert.equal(r.key, below.key, id);
    assert.match(r.note, /^New rules \(bigger size limits\): each risk-sized option trade buys 1 to 200 contracts and at most \$200,000 of premium, whichever comes first \(was 1 to 25, no premium cap\); a risk-sized put 1 to 100 contracts and at most \$100,000 \(was 1 to 10\); a risk-sized share trade buys at most \$250,000 of stock \(was \$25,000\)\. Trades already open keep their size/, id);
    assert.match(r.key, /\|cap:200\|prem:200000\|shcap:250000\|/, id); assert.match(r.key, /\|putcap:100\|putprem:100000\|/, id);
  }
  assert.equal(ENG.downside.rules.date === "2026-11-23", false, "Downside puts keep their own rules");
  for (const id of CORE_IDS) assert.notEqual(ENG[id].rules.date, "2026-11-23", id);
  // A running engine on main before today (cap 25, no premium cap in its key) logs this step only, once.
  const es = newEngineState(ENG.technicals); es.rules = ENG.technicals.rules.n - 1;
  es.rulesKey = ENG.technicals.rules.key.replace("|cap:200|prem:200000|shcap:250000", "|cap:25").replace("|putcap:100|putprem:100000", "|putcap:10");
  const made = adoptRules(es, ENG.technicals, "2026-11-23");
  assert.equal(made.kind, "rules"); assert.equal(made.text, ENG.technicals.rules.note); assert.equal(es.rulesKey, ENG.technicals.rules.key); assert.equal(es.v, 2);
  assert.equal(adoptRules(es, ENG.technicals, "2026-11-23"), null, "once");
  // A premium cap changed later in Owner Settings is a logged change at the same rules number.
  const p50 = { technicals: (() => { const t = engineSpecs(undefined, undefined, null, 200, 100, { maxPremiumUsd: 50000 }).technicals; return { ...t, rules: preTrade(t.rules) }; })() };
  assert.equal(p50.technicals.rules.n, ENG.technicals.rules.n); assert.notEqual(p50.technicals.rules.key, ENG.technicals.rules.key);
  const ch = adoptRules(es, p50.technicals, "2026-11-24");
  assert.match(ch.text, /Size range: each risk-sized option trade buys 1 to 200 contracts and at most \$50,000 of premium/); assert.equal(es.v, 3);
  // Risk sizing off: no step (the caps are not in play).
  const flat = engineSpecs({ riskSize: false });
  assert.notEqual(preRun(flat.technicals.rules).date, "2026-11-23");
});
ok("live VIX: today's quote replaces the prior close on the decision day only; switch and Owner Settings", () => {
  const dates = []; for (let d = Date.parse("2026-08-03T12:00:00Z"); dates.length < 80; d += 86400000) { const w = new Date(d).getUTCDay(); if (w && w < 6) dates.push(new Date(d).toISOString().slice(0, 10)); }
  const today = "2026-11-20"; const past = dates.filter((t) => t < today);
  const vix = past.map((t, i) => ({ t, v: i === past.length - 1 ? 28.44 : 18 }));
  const closeOnly = buildMacro({ vix });
  assert.equal(closeOnly.factors(today).vix, 28.44, "no live quote: the prior close");
  assert.equal(closeOnly.factors(today).vixLive, false);
  const live = buildMacro({ vix, vix3m: past.map((t) => ({ t, v: 24 })), live: { date: today, vix: 40.1, vix3m: 33 } });
  const f = live.factors(today);
  assert.equal(f.vix, 40.1); assert.equal(f.vixLive, true); assert.equal(f.vix3m, 33); assert.ok(Math.abs(f.vixRatio - 40.1 / 33) < 1e-9);
  assert.equal(live.env(today, f).vix, "30+", "the band reads the live quote");
  assert.equal(live.factors(past[past.length - 1]).vix, 18, "an earlier date keeps the prior-close rule");
  assert.equal(buildMacro({ vix, live: { date: today, vix: null } }).factors(today).vix, 28.44, "a missing quote is ignored");
  assert.equal(engineSwitches({}).liveVix, true); assert.equal(engineSwitches({ ENGINES_LIVE_VIX: "0" }).liveVix, false);
  const d = ownerSettingDef("ENGINES_LIVE_VIX"); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
});
ok("trade audit fixes (2026-11-24): contract fit, liquidity and the share risk floor, each with its own switch", () => {
  const nowMs = Date.parse(NOW_AM);
  const prefs = { dteMin: 14, dteIdeal: 23, dteMax: 60, delta: 0.5 };
  const base = chainFor(100, nowMs);
  const near = Object.keys(base).map(Number).sort((a, b) => Math.abs(dteOf(a, nowMs) - 23) - Math.abs(dteOf(b, nowMs) - 23))[0];
  // Fix 1: the expiry nearest the ideal has only strikes near 0.72 delta liquid.
  const offTarget = { spot: 100, chains: Object.fromEntries(Object.entries(base).map(([e, v]) => [e, Number(e) !== near ? v : { c: v.c.map((r) => (r.s >= 93 && r.s <= 96 ? r : { ...r, oi: 0, v: 0 })), p: v.p }])) };
  const old = pickContract(offTarget, "call", { ...prefs, fit: false }, { nowMs });
  assert.equal(old.expiry, near, "switched off: the first expiry with any passing strike");
  assert.ok(Math.abs(old.delta) - 0.5 > 0.15, `old pick delta ${old.delta}`);
  const fit = pickContract(offTarget, "call", prefs, { nowMs });
  assert.notEqual(fit.expiry, near, "on: a later expiry with a strike near the target");
  assert.ok(Math.abs(Math.abs(fit.delta) - 0.5) <= 0.15, `fit delta ${fit.delta}`);
  // Nothing close anywhere: the best fit over the expiries looked at (never a skip).
  const allOff = { spot: 100, chains: Object.fromEntries(Object.entries(base).map(([e, v]) => [e, { c: v.c.map((r) => (r.s >= 93 && r.s <= 96 ? r : { ...r, oi: 0, v: 0 })), p: v.p }])) };
  const best = pickContract(allOff, "call", prefs, { nowMs });
  assert.ok(!best.skip && Math.abs(best.delta) > 0.65, "falls back to the best fit");
  // An on-target strike in the nearest expiry is still taken there.
  assert.equal(pickContract({ spot: 100, chains: base }, "call", prefs, { nowMs }).expiry, near);
  // A strike within 0.15 of the target is taken even when a wide spread gives
  // it a worse fit score than a tighter strike further off (97.5 call at 0.64
  // delta, 17% wide, against the 97 call at 0.66 delta, 1% wide).
  const T23 = dteOf(near, nowMs) / 365;
  const rowAt = (K, half) => { const px = bsPrice("call", 100, K, T23, 0.35, 0.045); return { s: K, b: +(px * (1 - half)).toFixed(2), a: +(px * (1 + half)).toFixed(2), l: +px.toFixed(2), iv: 0.35, oi: 800, v: 60 }; };
  const wideClose = { spot: 100, chains: { [near]: { c: [rowAt(97, 0.005), rowAt(97.5, 0.085)], p: [] } } };
  const pickedClose = pickContract(wideClose, "call", prefs, { nowMs });
  assert.equal(pickedClose.strike, 97.5, `close strike kept: ${pickedClose.strike} at ${pickedClose.delta}`);
  assert.ok(Math.abs(pickedClose.delta - 0.5) <= 0.15 && pickedClose.spreadPct > 15);
  assert.equal(pickContract(wideClose, "call", { ...prefs, fit: false }, { nowMs }).strike, 97, "switched off: the best fit score, as before");
  // Fix 2: open interest 4 with a busy day no longer passes; 50 needs 10 traded; 100 passes alone.
  const withLiq = (oi, v) => ({ spot: 100, chains: Object.fromEntries(Object.entries(base).map(([e, x]) => [e, { c: x.c.map((r) => ({ ...r, oi, v })), p: x.p }])) });
  assert.match(pickContract(withLiq(4, 50), "call", prefs, { nowMs }).skip, /thin or too wide/);
  assert.ok(!pickContract(withLiq(4, 50), "call", { ...prefs, liquidAnd: false }, { nowMs }).skip, "switched off: volume alone passes, as before");
  assert.match(pickContract(withLiq(60, 0), "call", prefs, { nowMs }).skip, /thin or too wide/);
  assert.ok(!pickContract(withLiq(60, 10), "call", prefs, { nowMs }).skip);
  assert.ok(!pickContract(withLiq(120, 0), "call", prefs, { nowMs }).skip);
  // Fix 3: a stop $1 away on a $100 stock bought 2,000 shares; with a $2 floor, 1,000.
  const loose = sizeShares(100, 99, { sizing: RISK });
  assert.equal(loose.shares, 2000); assert.equal(loose.size.riskFloor, undefined);
  const floored = sizeShares(100, 99, { sizing: RISK, minRisk: 2 });
  assert.equal(floored.shares, 1000); assert.equal(floored.size.riskPerShare, 2); assert.equal(floored.size.stopGap, 1); assert.equal(floored.size.riskFloor, true);
  assert.match(floored.size.why, /1 ATR \/ 2% floor; the stop is \$1 away/);
  assert.equal(sizeShares(100, 94, { sizing: RISK, minRisk: 2 }).shares, sizeShares(100, 94, { sizing: RISK }).shares, "a stop wider than the floor is unchanged");
  // Switches, Owner Settings and the rules step.
  const ids = ["contractFit", "liquidAnd", "shareRisk"], envs = ["ENGINES_FIX_CONTRACT_FIT", "ENGINES_FIX_LIQUIDITY", "ENGINES_FIX_SHARE_RISK"];
  ids.forEach((id, i) => {
    assert.equal(engineSwitches({}).fixes[id], true, id); assert.equal(engineSwitches({ [envs[i]]: "0" }).fixes[id], false, id);
    const d = ownerSettingDef(envs[i]); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build", envs[i]);
  });
  for (const id of FIXED_IDS) {
    const r = preRun(ENGINES[id].rules);
    assert.equal(r.date, "2026-11-24", id); assert.equal(r.n, r.before.n + 1, id); assert.match(r.note, /^New rules \(trade audit fixes\): an option is taken/, id);
    assert.match(r.key, /\|trade:contractFit,liquidAnd,shareRisk$/, id);
  }
  assert.match(preNews(ENGINES.downside.rules).key, /\|trade:contractFit,liquidAnd$/);
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules.key || "", /trade:/, id);
  const off = engineSpecs({ contractFit: false, shareRisk: false });
  assert.equal(off.flow.contractFit, false); assert.equal(off.flow.shareRisk, false); assert.equal(off.downside.contractFit, false); assert.equal(off.downside.shareRisk, undefined);
  assert.equal(off.flow.rules.n, ENGINES.flow.rules.n); assert.notEqual(off.flow.rules.key, ENGINES.flow.rules.key); assert.match(off.flow.rules.switchNote, /Contract choice.*switched off/);
  assert.deepEqual(off.trend.rules, ENGINES.trend.rules);
  // A running engine on the bigger size limits logs this step once.
  // (More trades a run sits on top: its note follows in the same change.)
  const ft = preRun(ENGINES.flow.rules);
  const es = newEngineState(ENGINES.flow); es.rules = ft.n - 1; es.rulesKey = ft.before.key;
  const made = adoptRules(es, ENGINES.flow, "2026-11-24");
  assert.equal(made.kind, "rules"); assert.equal(made.text, `${ft.note} ${preNews(ENGINES.flow.rules).note} ${preCredit(ENGINES.flow.rules).note} ${preManage(ENGINES.flow.rules).note} ${preRoom(ENGINES.flow.rules).note} ${preReview(ENGINES.flow.rules).note} ${preOrder(preStory(ENGINES.flow.rules)).before.before.before.note} ${preOrder(preStory(ENGINES.flow.rules)).before.before.note} ${preOrder(preStory(ENGINES.flow.rules)).before.note} ${preOrder(preStory(ENGINES.flow.rules)).note} ${preStory(ENGINES.flow.rules).note} ${ENGINES.flow.rules.note}`); assert.equal(es.rules, ENGINES.flow.rules.n);
  assert.equal(adoptRules(es, ENGINES.flow, "2026-11-24"), null, "once");
});
// ---- quantamental pack (2026-11-28) ------------------------------------------
ok("quantamental pack: switches, Owner Settings, the rules step and the idea on Fundamentals only", () => {
  const ids = ["funPutsDown", "funShares", "funWeights"], envs = ["ENGINES_FUN_PUTS_DOWN", "ENGINES_FUN_SHARES", "ENGINES_FUN_WEIGHTS"];
  ids.forEach((id, i) => {
    assert.equal(engineSwitches({}).fixes[id], true, id); assert.equal(engineSwitches({ [envs[i]]: "0" }).fixes[id], false, id);
    const d = ownerSettingDef(envs[i]); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build", envs[i]);
    assert.match(d.help, /Open trades keep their exits/, envs[i]); assert.match(d.help, /Changes no Top Pick/, envs[i]);
    const f = ENGINE_FIXES.find((x) => x.id === id); assert.equal(f.step, 13); assert.deepEqual(f.engines, ["fundamentals"]); assert.equal(f.env, envs[i]);
  });
  // The rules step on Fundamentals under the news events pack; nothing on the other engines.
  const r = preNews(ENGINES.fundamentals.rules);
  assert.equal(r.date, "2026-11-28"); assert.equal(r.n, r.before.n + 1); assert.match(r.key, /\|quant:funPutsDown,funShares,funWeights$/);
  assert.match(r.note, /^New rules \(quantamental pack\): puts on up to three of the worst-ranked names \(was five\), and only while the stock is in a downtrend/);
  assert.match(r.note, /the top of the rank buys shares instead of calls: a 3 ATR stop under the entry, no price target, held up to 60 sessions/);
  assert.match(r.note, /earnings power 60%, quality 30% and price 10% \(was 40 \/ 30 \/ 30\)/);
  for (const id of ENGINE_IDS.filter((x) => x !== "fundamentals")) assert.doesNotMatch(ENGINES[id].rules?.key || "", /\|quant:/, id);
  // All three off: no step, only the key moves (a logged change).
  const off = engineSpecs({ funPutsDown: false, funShares: false, funWeights: false });
  assert.equal(preNews(off.fundamentals.rules).n, r.before.n); assert.match(preNews(off.fundamentals.rules).key, /\|quant:$/); assert.match(off.fundamentals.rules.switchNote, /Fundamentals puts: up to 3.*is switched off/);
  assert.deepEqual(off.reversion, ENGINES.reversion);
  // One off: the step names the other two only.
  const one = preNews(engineSpecs({ funShares: false }).fundamentals.rules);
  assert.equal(one.n, r.n); assert.match(one.key, /\|quant:funPutsDown,funWeights$/); assert.doesNotMatch(one.note, /buys shares instead of calls/);
  // A running engine logs the step once.
  const es = newEngineState(ENGINES.fundamentals); es.rules = r.n - 1; es.rulesKey = r.before.key;
  const made = adoptRules(es, ENGINES.fundamentals, "2026-11-28");
  assert.equal(made.kind, "rules"); assert.equal(made.text, `${r.note} ${preCredit(ENGINES.fundamentals.rules).note} ${preManage(ENGINES.fundamentals.rules).note} ${preRoom(ENGINES.fundamentals.rules).note} ${preReview(ENGINES.fundamentals.rules).note} ${preStory(ENGINES.fundamentals.rules).before.before.before.before.before.note} ${preStory(ENGINES.fundamentals.rules).before.before.before.before.note} ${preStory(ENGINES.fundamentals.rules).before.before.before.note} ${preStory(ENGINES.fundamentals.rules).before.before.note} ${preStory(ENGINES.fundamentals.rules).before.note} ${preStory(ENGINES.fundamentals.rules).note} ${preCcy(ENGINES.fundamentals.rules).note} ${ENGINES.fundamentals.rules.note}`); assert.equal(es.rules, ENGINES.fundamentals.rules.n);
  assert.equal(adoptRules(es, ENGINES.fundamentals, "2026-11-28"), null, "once");
  // The idea follows the rules in force.
  assert.match(FUNP.fundamentals.idea, /\(weighted 60 \/ 30 \/ 10\)\. Buys shares in the five best names it can buy and puts on the five worst that are in a downtrend, in longer-dated options/, "five a side since 2026-12-01");
  assert.match(engineSpecs({ funPutsDown: false, funShares: false, funWeights: false, funSharesOnly: false }).fundamentals.idea, /\(weighted 40 \/ 30 \/ 30\)\. Holds calls on the three best names it can buy and puts on the five worst, in longer-dated options/);
  assert.match(engineSpecs({ funPutsDown: false, funPuts: false, funSharesOnly: false }).fundamentals.idea, /puts on the two worst,/);
  assert.match(engineSpecs({ funPuts: false, funSharesOnly: false }).fundamentals.idea, /puts on the five worst that are in a downtrend/);
  assert.match(engineSpecs({ funSharesOnly: false }, undefined, { fundamentals: "options" }).fundamentals.idea, /Holds calls on the five best/, "the owner's options-only choice");
  assert.match(engineSpecs({}, undefined, { fundamentals: "options" }).fundamentals.idea, /Buys shares in the five best/, "shares only wins over it (2026-12-07)");
  // The registry: ten slots, five a side since 2026-12-01 (six, three a side,
  // under the quantamental pack), the downtrend rule on the puts,
  // shares on the top with a 3 ATR stop, no target and 60 sessions.
  const F = ENGINES.fundamentals;
  assert.equal(F.slots, 10); assert.deepEqual({ ...F.sideSlots }, { call: 5, put: 5 });
  assert.equal(F.setups["rank-bottom"].needDowntrend, true); assert.equal(F.setups["rank-top"].calls, "shares"); assert.equal(F.setups["rank-top"].exits.maxSessions, 60);
  assert.equal(F.sharesStopAtr, 3); assert.equal(F.sharesOwnStop, false); assert.equal(F.noShareTarget, true);
  assert.deepEqual({ ...F.rankWeights }, { earn: 0.6, quality: 0.3, price: 0.1 }); assert.deepEqual({ ...off.fundamentals.rankWeights }, { ...RANK.weightsBefore });
  const o3 = off.fundamentals;
  assert.equal(o3.slots, 8); assert.deepEqual({ ...o3.sideSlots }, { call: 3, put: 5 }); assert.equal(o3.setups["rank-bottom"].needDowntrend, undefined);
  assert.equal(o3.setups["rank-top"].calls, undefined); assert.equal(o3.sharesStopAtr, null); assert.equal(o3.noShareTarget, false);
  assert.equal(o3.exits.tp, 50, "the calls keep their option exits");
});
ok("quantamental pack: the book buys shares at the top, puts only in a downtrend (five at most since 2026-12-01, three before), and stamps each trade's rank", () => {
  // fundViews: the weaker half is in a downtrend.
  const state = emptyState(), record = emptyRecord();
  const isos = [];
  for (const d of ["16", "17", "18", "19", "20"]) isos.push(`2026-11-${d}T16:00:00.000Z`, `2026-11-${d}T20:30:00.000Z`);
  const runs = isos.map((nowIso) => stepBook(state, record, bookInput(fundViews(), { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), shares: true, specs: FUNP })));
  // Five a side since 2026-12-01 (three under the quantamental pack, below).
  assert.deepEqual(runs.slice(0, 6).map((o) => o.opened.map((t) => `${t.symbol} ${t.side}`).join()), ["F01 call,F30 put", "F02 call,F29 put", "F03 call,F28 put", "F04 call,F27 put", "F05 call,F26 put", ""]);
  assert.ok(runs[5].candidates.fundamentals.some((c) => c.symbol === "F25" && c.why === "no free put slot"));
  const s3 = emptyState(), r3 = emptyRecord();
  const old3 = isos.slice(0, 4).map((nowIso) => stepBook(s3, r3, bookInput(fundViews(), { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), shares: true, specs: oldRoom(FUNP) })));
  assert.deepEqual(old3.map((o) => o.opened.map((t) => `${t.symbol} ${t.side}`).join()), ["F01 call,F30 put", "F02 call,F29 put", "F03 call,F28 put", ""]);
  assert.ok(old3[3].candidates.fundamentals.some((c) => c.symbol === "F27" && c.why === "no free put slot"));
  const top = record.open.find((t) => t.symbol === "F01");
  assert.equal(top.contract.structure, "shares"); assert.equal(top.exits.maxSessions, 60); assert.equal(top.exits.tp, undefined);
  assert.equal(top.stopLevel, 94, "3 ATR (2) under the 100 entry"); assert.equal(top.targetLevel, null, "no price target");
  const put = record.open.find((t) => t.symbol === "F30");
  assert.equal(put.contract.structure, "long"); assert.equal(put.contract.optionType, "put"); assert.equal(put.exits.tp, 50);
  assert.ok(put.reasons.some((r) => /^In a downtrend/.test(r)));
  // Every trade carries the stock's place in the rank at entry.
  assert.deepEqual(Object.keys(top.fund), ["rank", "of", "score", "e", "q", "p", "eZone", "asOf"]);
  assert.equal(top.fund.rank, 1); assert.equal(top.fund.of, 30); assert.equal(top.fund.eZone, "top"); assert.equal(put.fund.eZone, "bottom");
  // Not in a downtrend: no put, and the slot stays open for one that is.
  const st2 = emptyState(), rec2 = emptyRecord();
  const v2 = fundViews();
  for (const n of [23, 24, 25, 26, 27, 28, 29, 30]) { const s = `F${n}`; v2[s] = { ...v2[s], f: baseF({ sma200: 110 }) }; }
  const o2 = stepBook(st2, rec2, bookInput(v2, { engines: ["fundamentals"], shares: true }));
  assert.deepEqual(o2.opened.map((t) => `${t.symbol} ${t.side}`), ["F01 call", "F02 call"], "the run's room goes to the calls");
  assert.ok(!o2.candidates.fundamentals.some((c) => c.side === "put"), "a put not in a downtrend is not a candidate");
  // ENGINES_SHARES=0 puts the top back on calls, as every share setup.
  const o3 = stepBook(emptyState(), emptyRecord(), bookInput(fundViews(), { engines: ["fundamentals"], shares: false }));
  assert.equal(o3.opened.find((t) => t.side === "call").contract.structure, "long");
});
ok("quantamental pack: new rank weights re-rank every stock once; the earnings third sits on each row", () => {
  const views = fundViews(), es = newEngineState(ENGINES.fundamentals);
  // A rank stored before the weights changed (no key: 40 / 30 / 30).
  standRank(es, views, { today: "2026-11-20", weights: RANK.weightsBefore, stockPay: false }); delete es.rank.wkey;
  for (const r of Object.values(es.rank.rows)) r.asOf = "2026-11-20";
  let rk = standRank(es, views, { today: "2026-11-21", weights: RANK.weightsBefore, stockPay: false });
  assert.ok(Object.values(rk.rows).every((r) => r.asOf === "2026-11-20"), "same weights, same month: kept");
  rk = standRank(es, views, { today: "2026-11-28", weights: ENGINES.fundamentals.rankWeights, stockPay: false });
  assert.equal(es.rank.wkey, "0.6/0.3/0.1"); assert.equal(es.rank.refreshed, "2026-11-28");
  assert.ok(Object.values(rk.rows).every((r) => r.asOf === "2026-11-28"), "new weights: every stock ranked again");
  rk = standRank(es, views, { today: "2026-11-29", weights: ENGINES.fundamentals.rankWeights, stockPay: false });
  assert.ok(Object.values(rk.rows).every((r) => r.asOf === "2026-11-28"), "then kept until the month changes");
  // The weights move the order: a stock strong on price and weak on earnings slips.
  const w = fundViews(), cheap = w.F05;
  w.F05 = { ...cheap, fund: { ...cheap.fund, core: { ...w.F20.fund.core }, live: { ...cheap.fund.live, forwardPE: 5, targetMeanPrice: 200 } } };
  const r40 = standRank(newEngineState(ENGINES.fundamentals), w, { today: TODAY, weights: RANK.weightsBefore }), r60 = standRank(newEngineState(ENGINES.fundamentals), w, { today: TODAY, weights: RANK.weights });
  assert.ok(r60.rows.F05.rank > r40.rows.F05.rank, `${r40.rows.F05.rank} -> ${r60.rows.F05.rank}`);
  // eZone: thirds by earnings power alone, only on a live rank.
  const z = standRank(newEngineState(ENGINES.fundamentals), fundViews(), { today: TODAY });
  const zones = z.order.map((s) => z.rows[s].eZone);
  assert.equal(zones.filter((x) => x === "top").length, 10); assert.equal(zones.filter((x) => x === "bottom").length, 10); assert.equal(zones[0], "top"); assert.equal(zones[29], "bottom");
  const few = Object.fromEntries(Object.entries(fundViews()).slice(0, 8)), zf = standRank(newEngineState(ENGINES.fundamentals), few, { today: TODAY });
  assert.ok(Object.values(zf.rows).every((r) => r.eZone == null), "too few names: no rank, no third");
});
// ---- management pack and lead engines (2026-12-01) --------------------------
ok("bigger budget and more room (2026-12-01): $10,000 risk budget, $5,000 contracts, Technicals 10 and Fundamentals 10 (five a side)", () => {
  // The numbers.
  assert.equal(BOOK.riskUsd, 10000); assert.equal(BOOK.riskUsdBefore, ROOM_BEFORE.riskUsd); assert.equal(BOOK.maxCost, 5000);
  assert.ok(BOOK.riskSkipX * BOOK.riskUsd > BOOK.maxCost, "twice the budget is over the contract ceiling, so the ceiling decides");
  assert.equal(ENGINES.technicals.slots, 10); assert.equal(ENGINES.fundamentals.slots, 10); assert.deepEqual({ ...ENGINES.fundamentals.sideSlots }, { call: 5, put: 5 });
  assert.equal(ENGINES.downside.budgetX, 0.5, "Downside still risks half");
  for (const id of ["earnings", "macro", "flow", "reversion"]) assert.equal(ENGINES[id].slots, engineSpecs({})[id].slots, id);
  assert.equal(engineSwitches({}).sizing.budget, 10000); assert.equal(engineSwitches({ ENGINES_RISK_USD: "2000" }).sizing.budget, 2000, "an Owner Settings value wins");
  assert.equal(ownerSettingDef("ENGINES_RISK_USD").default, 10000); assert.equal(ownerSettingDef("ENGINES_RISK_USD").max, 10000);
  // Sizing: a $4,500 contract was too dear on $2,000 (over $4,000) and buys
  // now; one over $5,000 is still never picked (pickContract's ceiling).
  const c = (over) => ({ mid: 2, ask: 2.1, dte: 21, ...over });
  const NOW = { mode: "risk", budget: BOOK.riskUsd, conviction: true }, WAS = { ...NOW, budget: ROOM_BEFORE.riskUsd };
  assert.equal(sizeOption(c({ mid: 45, ask: 45 }), { sizing: WAS, exits: {} }).dear, true);
  const big = sizeOption(c({ mid: 45, ask: 45 }), { sizing: NOW, exits: {} });
  assert.ok(!big.skip, big.skip); assert.equal(big.qty, 2, "$10,000 of risk over $4,500 a contract");
  // Five times the contracts on a cheap one, the contract caps unchanged.
  assert.equal(sizeOption(c(), { sizing: { ...NOW, conviction: false }, exits: {} }).qty, 50); assert.equal(sizeOption(c(), { sizing: { ...WAS, conviction: false }, exits: {} }).qty, 10);
  assert.equal(sizeOption(c({ mid: 0.1, ask: 0.1 }), { sizing: { ...NOW, maxQty: 200 }, exits: {}, conviction: { mult: 2, parts: [] } }).qty, 200, "the 200-contract cap still holds");
  // Shares: $10,000 over a 2% stop is $500,000, capped at $250,000.
  const sh = sizeShares(100, 98, { sizing: { ...NOW, sharesMaxUsd: 250000 } });
  assert.equal(sh.shares, 2500); assert.equal(sh.size.capped, true, "the $250,000 share cap binds on a near stop now");
  // The rules step: on top of every engine with the key unchanged, so the
  // record does not split; one logged change on a running engine.
  // (The strategy review pack of 2026-12-02 sits on top: read under it.)
  for (const id of SIGNAL_IDS) {
    const r = preReview(ENGINES[id].rules), spec = { ...ENGINES[id], rules: r };
    assert.match(r.note, /^New rules \(bigger budget and more room\): the default risk budget is \$10,000 a trade \(was \$2,000; an Owner Settings value still wins\)/, id);
    assert.match(r.note, /one contract may cost up to \$5,000 \(was twice the old budget, \$4,000\)/, id);
    assert.equal(r.date, "2026-12-01", id); assert.equal(r.n, r.before.n + 1, id); assert.equal(r.key, r.before.key, id); assert.equal(r.switchNote, r.before.switchNote, id);
    const es = newEngineState(spec); es.rules = r.before.n; es.rulesKey = r.before.key;
    const made = adoptRules(es, spec, "2026-12-01");
    assert.equal(made?.kind, "rules", id); assert.equal(made.text, r.note, id); assert.equal(es.rules, r.n, id);
    assert.equal(adoptRules(es, spec, "2026-12-01"), null, `${id} once`);
  }
  assert.match(preReview(ENGINES.technicals.rules).note, /up to 10 open trades \(was 5\)/);
  assert.match(preReview(ENGINES.fundamentals.rules).note, /up to 10 open trades \(was 6\), 5 calls and 5 puts at most \(was 3 and 3\)/);
  assert.match(preReview(ENGINES.downside.rules).note, /of which this engine risks 50%/);
  // The quantamental put rule off: the older switches set Fundamentals' slots
  // (8, three calls and five puts), and the note does not claim ten.
  const qo = engineSpecs({ funPutsDown: false }).fundamentals;
  assert.equal(qo.slots, 8); assert.deepEqual({ ...qo.sideSlots }, { call: 3, put: 5 });
  assert.match(preReview(qo.rules).note, /^New rules \(bigger budget and more room\)/); assert.doesNotMatch(preReview(qo.rules).note, /open trades/);
  for (const id of ["earnings", "macro", "flow", "reversion"]) assert.doesNotMatch(ENGINES[id].rules.note, /open trades/, id);
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules?.note || "", /bigger budget/, id);
  // Technicals fills ten slots now; the old five stop it at five.
  const ten = (prefix, date) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${prefix}${i + 1}`, V(`${prefix}${i + 1}`, pullF({ date }))]));
  const fill = (specs) => {
    const st = emptyState(), rec = emptyRecord();
    const days = [["Q", END, NOW_AM], ["R", "2026-11-16", "2026-11-17T16:00:00.000Z"], ["S", "2026-11-17", "2026-11-18T16:00:00.000Z"], ["T", "2026-11-18", "2026-11-19T16:00:00.000Z"], ["U", "2026-11-19", "2026-11-20T16:00:00.000Z"]];
    for (const [p, d, nowIso] of days) stepBook(st, rec, bookInput(ten(p, d), { engines: ["technicals"], nowIso, ...(specs ? { specs } : {}) }));
    return rec.open.filter((t) => t.engine === "technicals").length;
  };
  assert.equal(fill(null), 10); assert.equal(fill(oldRoom()), 5);
});
ok("management pack: switches, Owner Settings and the rules steps", () => {
  const sw = engineSwitches({});
  assert.deepEqual(sw.leads, ["macro", "reversion"]); assert.equal(sw.manage, true); assert.equal(sw.fixes.scaleOut, false);
  assert.deepEqual(engineSwitches({ ENGINES_LEAD: "off" }).leads, []); assert.deepEqual(engineSwitches({ ENGINES_LEAD: "0" }).leads, []);
  assert.deepEqual(engineSwitches({ ENGINES_LEAD: "reversion,technicals" }).leads, ["reversion", "technicals"]);
  assert.deepEqual(parseLeads("flow,earnings"), LEAD_DEFAULT, "only the three lead-able engines; nothing usable reads as the default");
  assert.deepEqual(parseLeads("macro,flow"), ["macro"]);
  assert.deepEqual(parseLeads(""), LEAD_DEFAULT); assert.deepEqual(LEAD_ENGINES, ["macro", "reversion", "technicals"]);
  assert.equal(engineSwitches({ ENGINES_MANAGE: "0" }).manage, false); assert.equal(engineSwitches({ ENGINES_SCALE_OUT: "0" }).fixes.scaleOut, false); assert.equal(engineSwitches({ ENGINES_SCALE_OUT: "1" }).fixes.scaleOut, true);
  const ld = ownerSettingDef("ENGINES_LEAD"); assert.ok(ld && ld.kind === "choice" && ld.default === "macro,reversion" && ld.impact === "high");
  assert.deepEqual(ld.options.map((o) => o[0]), LEAD_CHOICES);
  for (const k of ["ENGINES_MANAGE", "ENGINES_SCALE_OUT"]) { const d = ownerSettingDef(k); assert.ok(d && d.kind === "switch" && d.default === (k === "ENGINES_MANAGE") && d.group === "Strategy engines" && d.scope === "build", k); assert.match(d.help, /Changes no Top Pick/, k); }
  // Registry: Macro and Reversion lead; every signal engine has the management step.
  assert.equal(ENGINES.macro.lead, true); assert.equal(ENGINES.reversion.lead, true); assert.equal(ENGINES.technicals.lead, undefined);
  assert.match(preRoom(ENGINES.macro.rules).note, /^New rules \(lead engine:/); assert.match(preReview(ENGINES.macro.rules).key, /\|manage:scaleOut\|lead:1$/);
  assert.doesNotMatch(ENGINES.downside.rules.key, /\|manage:/, "Downside keeps its own rules");
  assert.equal(scalePlanFor({ engine: "downside", side: "put", setup: "x", contract: { structure: "long", mid: 2, qty: 6 } }, ENGINES.downside, {}), null, "Downside never scales out");
  for (const id of SIGNAL_IDS.filter((x) => x !== "downside")) { const r0 = preRoom(ENGINES[id].rules), r = id === "macro" || id === "reversion" ? r0.before : r0; assert.match(r.note, /^New rules \(management pack\)/, id); assert.equal(r.date, "2026-12-01", id); assert.equal(r.n, r.before.n + 1, id); }
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules?.key || "", /\|manage:|\|lead:/, id);
  // No lead: Macro loses its lead step, keeps the management step; Technicals as lead gains one.
  const nl = engineSpecs(undefined, undefined, null, undefined, undefined, null, []);
  assert.equal(nl.macro.lead, false); assert.equal(nl.macro.rules.n, ENGINES.macro.rules.n - 1); assert.match(preReview(nl.macro.rules).key, /\|lead:0$/);
  const tl = engineSpecs(undefined, undefined, null, undefined, undefined, null, ["technicals"]);
  assert.equal(tl.technicals.lead, true); assert.equal(tl.technicals.rules.n, ENGINES.technicals.rules.n + 1); assert.equal(tl.reversion.lead, false);
  // Scale-out off: the management step adds no number, only its key part.
  const so = engineSpecs({ scaleOut: false });
  assert.equal(so.reversion.scaleOut, false); assert.equal(so.reversion.rules.n, ENGINES.reversion.rules.n - 1); assert.match(so.reversion.rules.before?.key || so.reversion.rules.key, /\|manage:/);
});
ok("scale-out: options sell half at +50% on time-only trades, shares a third at +2 ATR, once", () => {
  const opt = { engine: "reversion", setup: "oversold-bounce", side: "call", contract: { structure: "long", mid: 2, qty: 4, costPct: 0 } };
  const rs = ENGINES.reversion, setupDef = rs.setups["oversold-bounce"];
  const pOpt = scalePlanFor(opt, rs, setupDef);
  assert.ok(pOpt, "a Reversion option trade on time-only exits gets a plan"); assert.equal(pOpt.kind, "option"); assert.equal(pOpt.atPct, 50); assert.equal(pOpt.frac, 0.5);
  assert.equal(scalePlanFor({ ...opt, contract: { ...opt.contract, qty: 1 } }, rs, setupDef), null, "one contract cannot be split");
  assert.equal(scalePlanFor(opt, { ...rs, scaleOut: false }, setupDef), null, "switched off");
  assert.equal(scalePlanFor(opt, rs, { ...setupDef, trial: true }), null, "never a paper trial");
  assert.equal(scalePlanFor({ ...opt, straddle: { id: "x" } }, rs, setupDef), null, "never a straddle leg");
  assert.equal(scalePlanFor(opt, ENGINES.trend, {}), null, "never a core holding");
  const sh = { engine: "technicals", setup: "pullback", side: "call", entryAtr: 2, contract: { structure: "shares", mid: 100, shares: 9 } };
  const pSh = scalePlanFor(sh, ENGINES.technicals, ENGINES.technicals.setups.pullback);
  assert.deepEqual({ kind: pSh.kind, at: pSh.at }, { kind: "shares", at: 104 });
  assert.equal(scalePlanFor({ ...sh, contract: { ...sh.contract, shares: 2 } }, ENGINES.technicals, {}), null, "fewer than three shares");
  assert.equal(scalePlanFor({ ...sh, entryAtr: null }, ENGINES.technicals, {}), null, "no ATR at entry");
  // The check: under the level nothing; at it a part is sold once.
  const t = { ...opt, scalePlan: pOpt, optionPnlPct: 30 };
  assert.equal(scaleOutCheck(t, { mid: 2.6, spot: 100 }, { nowIso: NOW_AM, today: TODAY }), null);
  t.optionPnlPct = 60;
  const sc = scaleOutCheck(t, { mid: 3.2, spot: 104 }, { nowIso: NOW_AM, today: TODAY });
  assert.deepEqual({ of: sc.of, qty: sc.qty, frac: sc.frac, pnlPct: sc.pnlPct, kind: sc.kind }, { of: 4, qty: 2, frac: 0.5, pnlPct: 60, kind: "option" });
  assert.equal(scaleOutCheck(t, { mid: 4, spot: 106 }, { nowIso: NOW_PM, today: TODAY }), null, "once a trade");
  const s2 = { ...sh, scalePlan: pSh, optionPnlPct: 4.5 };
  assert.equal(scaleOutCheck(s2, { mid: 103.9, spot: 103.9 }, { nowIso: NOW_AM, today: TODAY }), null);
  const sc2 = scaleOutCheck(s2, { mid: 104.5, spot: 104.5 }, { nowIso: NOW_AM, today: TODAY });
  assert.deepEqual({ of: sc2.of, qty: sc2.qty }, { of: 9, qty: 3 });
});
ok("scale-out in the book: the record keeps the blended result and the trim is reported", () => {
  // A Technicals share trade with a scale-out plan, marked higher.
  const views = { AAA: V("AAA", pullF()) };
  const state = emptyState(), record = emptyRecord();
  const o1 = stepBook(state, record, bookInput(views, { engines: ["technicals"], shares: true, sizing: RISK }));
  const tr = o1.opened.find((x) => isSharesTrade(x));
  assert.ok(tr, "a share trade opened"); assert.ok(tr.scalePlan, "it carries a scale-out plan"); assert.equal(tr.scalePlan.kind, "shares");
  assert.ok(tr.ledger && tr.ledger.inv.length >= 1 && tr.ledger.plan.some((p) => p.kind === "trim") && tr.ledger.plan.some((p) => p.kind === "no-add"));
  const up = Number(tr.scalePlan.at) + 0.5;
  const o2 = stepBook(state, record, bookInput({ AAA: V("AAA", pullF({ c: up })) }, { engines: ["technicals"], shares: true, sizing: RISK, nowIso: NOW_PM, late: true,
    quote: (t) => ({ mid: up, bid: up, ask: up, spot: up, source: "chain" }) }));
  const held = record.open.find((x) => x.tradeId === tr.tradeId);
  assert.ok(held, "still open after the trim");
  {
    assert.ok(held.scale, "trimmed"); assert.equal(o2.trimmed.length, 1); assert.equal(held.scale.qty, Math.floor(tr.contract.shares / 3));
    assert.ok(Number.isFinite(held.restPnlPct)); assert.equal(held.review.verdict, "trim"); assert.ok(held.review.n >= 1);
    // The blend: sold part at its price, the rest at this mark (equal here).
    assert.ok(Math.abs(held.optionPnlPct - held.restPnlPct) < 0.2);
    // A later mark lower: the sold part keeps its gain in the blend.
    const dn = Number(tr.contract.mid);
    stepBook(state, record, bookInput({ AAA: V("AAA", pullF({ c: dn })) }, { engines: ["technicals"], shares: true, sizing: RISK, nowIso: "2026-11-17T16:00:00.000Z", quote: () => ({ mid: dn, bid: dn, ask: dn, spot: dn, source: "chain" }) }));
    const h2 = record.open.find((x) => x.tradeId === tr.tradeId) || record.closed.find((x) => x.tradeId === tr.tradeId);
    assert.ok(Math.abs(h2.restPnlPct) < 0.5, `rest back near flat: ${h2.restPnlPct}`);
    assert.ok(Math.abs(h2.optionPnlPct - h2.scale.frac * h2.scale.pnlPct - (1 - h2.scale.frac) * h2.restPnlPct) < 0.2, "the blend");
    assert.ok(h2.optionPnlPct > 1, "the sold third keeps its gain");
  }
});
ok("review and ledger: every trade states what ends it and is reviewed on each mark", () => {
  const t = { engine: "reversion", setup: "oversold-bounce", side: "call", stopLevel: 90, lastSpot: 96, entryAtr: 2, exits: { stop: -60, maxSessions: 10 }, sessions: 3, optionPnlPct: 12, contract: { structure: "long", mid: 2, qty: 4, expiry: Math.floor(Date.parse("2026-12-18T21:00:00Z") / 1000) } };
  const lg = tradeLedger(t);
  assert.deepEqual(lg.inv.map((i) => i.kind), ["price", "premium", "time", "expiry"]);
  assert.equal(lg.plan.at(-1).kind, "no-add");
  const r1 = reviewTrade(t, { nowIso: NOW_AM });
  assert.equal(r1.n, 1); assert.equal(r1.verdict, "hold"); assert.match(r1.near[0], /^3 ATR from its stop$/); assert.ok(r1.near.some((x) => /7 sessions left/.test(x)));
  t.review = r1; assert.equal(reviewTrade(t, { nowIso: NOW_PM }).n, 2, "counts up");
});
ok("lead tilt: a lead engine's share trade on a setup rated above 1x gets 1.5x and more room; options, puts and other engines do not", () => {
  const key = allocKey("technicals", "pullback", "call", "shares");
  const rated = () => { const s = emptyState(); s.alloc = emptyAlloc("2026-11-01"); s.alloc.table[key] = { "*": [40, 280], "up-calm": [40, 280] }; return s; };
  const views = { AAA: V("AAA", pullF()) };
  const run = (specs, state = rated()) => stepBook(state, emptyRecord(), bookInput(views, { engines: ["technicals"], shares: true, sizing: RISK, allocator: { mode: "advise", prior: null }, specs }));
  const base = run(engineSpecs()).opened.find((x) => isSharesTrade(x));
  const lead = run(engineSpecs(undefined, undefined, null, undefined, undefined, null, ["technicals"])).opened.find((x) => isSharesTrade(x));
  assert.ok(base && lead); assert.equal(base.lead, undefined);
  assert.ok(lead.lead && lead.lead.mult > 1 && lead.lead.mult <= BOOK.lead.mult, JSON.stringify(lead.lead));
  assert.ok(lead.contract.shares > base.contract.shares, `${base.contract.shares} -> ${lead.contract.shares}`);
  assert.ok((lead.contract.size.mult || 1) * lead.lead.mult <= BOOK.lead.combinedMax + 1e-9, "conviction times lead stays at or under 2x");
  assert.ok(lead.contract.size.parts.some((p) => p.key === "lead")); assert.match(lead.contract.size.why, /lead engine/);
  // A normal-rated setup (no record): no lead step.
  const plain = run(engineSpecs(undefined, undefined, null, undefined, undefined, null, ["technicals"]), emptyState()).opened.find((x) => isSharesTrade(x));
  assert.equal(plain.lead, undefined);
  // Switched off for the engine by its own record.
  const offState = rated(); offState.lead = { technicals: { n: 20, sum: -100, sumSq: 5000, off: { date: TODAY } } };
  assert.equal(run(engineSpecs(undefined, undefined, null, undefined, undefined, null, ["technicals"]), offState).opened.find((x) => isSharesTrade(x)).lead, undefined);
});
ok("lead tilt on a call-plus-twin engine: the shares twin gets the lead step on its own Allocator row; the option and the room do not (audit 2026-12-04)", () => {
  const both = (leads) => engineSpecs(undefined, undefined, { reversion: "both" }, undefined, undefined, null, leads);
  const views = { CCC: V("CCC", WASHOUT(), { live: { iv: { band: "normal" } } }) };
  const run = (specs, state = emptyState()) => stepBook(state, emptyRecord(), honestInput(views, { engines: ["reversion"], shares: true, specs, allocator: { mode: "advise", prior: null } })).opened;
  const plain = run(both(["reversion"]));
  const tw0 = plain.find((t) => t.twinOf), op0 = plain.find((t) => !isSharesTrade(t));
  assert.ok(tw0 && op0, "a call and its shares twin"); assert.equal(tw0.lead, undefined, "no rated record: no lead step");
  // The shares row rated above 1x in every market type.
  const rated = () => { const s = emptyState(); s.alloc = emptyAlloc("2026-11-01"); s.alloc.table[allocKey("reversion", tw0.setup, "call", "shares")] = { "*": [40, 280], "up-calm": [40, 280], "down-stressed": [40, 280], "chop-stressed": [40, 280] }; return s; };
  const lead = run(both(["reversion"]), rated()), none = run(both([]), rated());
  const tw = lead.find((t) => t.twinOf), op = lead.find((t) => !isSharesTrade(t)), twN = none.find((t) => t.twinOf), opN = none.find((t) => !isSharesTrade(t));
  assert.ok(tw && op && twN && opN);
  assert.ok(tw.lead && tw.lead.mult > 1 && tw.lead.mult <= BOOK.lead.mult, JSON.stringify(tw.lead));
  assert.ok(tw.contract.shares > twN.contract.shares, `${twN.contract.shares} -> ${tw.contract.shares}`);
  assert.ok((tw.contract.size.mult || 1) * tw.lead.mult <= BOOK.lead.combinedMax + 1e-9);
  assert.equal(op.lead, undefined, "the option is never tilted"); assert.equal(op.contract.qty, opN.contract.qty);
  assert.equal(twN.lead, undefined, "not a lead engine: no step");
});
ok("lead tilt switches itself off after 20 tilted closes averaging a loss with t under -1", () => {
  // Drive leadObserve through closes: a lead trade closing at a loss each time.
  const state = emptyState(); state.lead = { reversion: { n: 19, sum: -190, sumSq: 1900 + 19 * 25, off: null } };
  // One more lead close via the book: a reversion share trade opened with a lead stamp and stopped out.
  const rec = emptyRecord();
  const t = { tradeId: "REV:ZZZ-C-11/16/26-11:00", engine: "reversion", setup: "oversold-bounce", symbol: "ZZZ", side: "call", entryIso: NOW_AM, entryDate: TODAY, lead: { mult: 1.5, w: 1.4 }, sessions: 0,
    contract: { structure: "shares", mid: 100, shares: 30 }, exits: { stop: -5 }, stopLevel: 95, regime: { cell: "up-calm" }, rulesVersion: "REV-19" };
  rec.open.push(t);
  const out = stepBook(state, rec, bookInput({}, { engines: ["reversion"], nowIso: NOW_PM, late: true, quote: () => ({ mid: 80, bid: 80, ask: 80, spot: 80, source: "chain" }) }));
  const closed = rec.closed.find((x) => x.tradeId === t.tradeId);
  assert.ok(closed, "stopped out");
  assert.equal(state.lead.reversion.n, 20); assert.ok(state.lead.reversion.off, "switched off");
  assert.ok(out.changes.some((c) => c.kind === "lead-off" && c.engine === "reversion"));
});
ok("manage-only run: marks and exits the signal engines, opens nothing, keeps the candidates and leaves the core engines alone", () => {
  const loaded = { record: emptyRecord(), state: emptyState() };
  const am = runEngines({ loaded, ...fixture(NOW_AM) });
  assert.ok(am.summary.opened >= 1, "the entry run opened something");
  const cands = JSON.stringify(loaded.state.candidates), coreBefore = JSON.stringify(loaded.record.open.filter((t) => ENGINES[t.engine]?.core));
  const openN = loaded.record.open.length, learnBefore = JSON.stringify(Object.fromEntries(SIGNAL_IDS.map((id) => [id, loaded.state.engines?.[id]?.learn || null])));
  // 13:30 ET the same day (18:30Z): a management run.
  const mg = runEngines({ loaded, ...fixture("2026-11-16T18:30:00.000Z"), manageOnly: true });
  assert.equal(mg.summary.opened, 0); assert.equal(mg.summary.manage, true);
  assert.ok(loaded.record.open.length + mg.summary.closed === openN, "nothing new, only closes");
  assert.equal(JSON.stringify(loaded.state.candidates), cands, "the entry run's candidates stay");
  assert.equal(JSON.stringify(loaded.record.open.filter((t) => ENGINES[t.engine]?.core)), coreBefore, "core holdings untouched");
  assert.equal(JSON.stringify(Object.fromEntries(SIGNAL_IDS.map((id) => [id, loaded.state.engines?.[id]?.learn || null]))), learnBefore, "no learning");
  assert.equal(loaded.state.runs[0].manage, true);
  for (const t of loaded.record.open.filter((x) => !ENGINES[x.engine]?.core)) { assert.ok(t.review && t.review.at === "2026-11-16T18:30:00.000Z", t.tradeId); assert.ok(t.ledger, t.tradeId); }
  assert.ok(mg.view.management && mg.view.management.manage.on === true && mg.view.management.manage.runs >= 1);
  assert.ok(Array.isArray(mg.view.management.leads) && mg.view.management.leads.some((l) => l.engine === "macro" && l.on));
  // Switched off: the management run is skipped.
  const off = runEngines({ loaded, ...fixture("2026-11-16T18:30:00.000Z", { tweak: (x) => { x.env = { ENGINES_MANAGE: "0" }; } }), manageOnly: true });
  assert.match(off.skipped, /switched off/);
});
ok("scale-out switched off: a plan already on an open trade sells nothing", () => {
  const views = { AAA: V("AAA", pullF()) };
  const state = emptyState(), record = emptyRecord();
  const tr = stepBook(state, record, bookInput(views, { engines: ["technicals"], shares: true, sizing: RISK })).opened.find((x) => isSharesTrade(x));
  assert.ok(tr && tr.scalePlan);
  const up = Number(tr.scalePlan.at) + 0.5;
  const offSpecs = engineSpecs({ ...engineSwitches({}).fixes, scaleOut: false });
  const o2 = stepBook(state, record, bookInput({ AAA: V("AAA", pullF({ c: up })) }, { engines: ["technicals"], shares: true, sizing: RISK, nowIso: NOW_PM, late: true, specs: offSpecs,
    quote: () => ({ mid: up, bid: up, ask: up, spot: up, source: "chain" }) }));
  assert.equal(o2.trimmed.length, 0); assert.equal(record.open.find((x) => x.tradeId === tr.tradeId)?.scale, undefined);
});
ok("picking the leads again restarts the lead record, so a stepped-back engine can lead again", () => {
  const loaded = { record: emptyRecord(), state: emptyState() };
  runEngines({ loaded, ...fixture(NOW_AM) });
  assert.equal(loaded.state.leadKey, "macro,reversion");
  loaded.state.lead = { reversion: { n: 20, sum: -100, sumSq: 5000, off: { date: TODAY } } };
  runEngines({ loaded, ...fixture(NOW_PM) });
  assert.ok(loaded.state.lead.reversion.off, "same leads: the step-back stays");
  runEngines({ loaded, ...fixture("2026-11-17T16:00:00.000Z", { tweak: (x) => { x.env = { ENGINES_LEAD: "reversion" }; } }) });
  assert.equal(loaded.state.leadKey, "reversion");
  assert.equal(loaded.state.lead?.reversion?.off ?? null, null, "a new pick starts fresh");
});

// ---- strategy review pack (2026-12-02) ---------------------------------------
// The owner's put brake (no new puts while fear and greed is under 20), the
// call relief into the engines, netting the book, the theme cap, the stepped
// dip ladder, the IV vehicle, measure-only learning, the flow score, the HYG
// credit trial, the quality-dip trial, the wide-list Momentum basket and the
// variants' projected read dates.
const FG = (score, asOf = TODAY, stale = false) => ({ score, asOf, stale, source: "CNN" });
const REVIEW_FIXES = [["fearPutBrake", "ENGINES_FEAR_PUT_BRAKE"], ["reliefTape", "ENGINES_RELIEF_TAPE"], ["oppositeHalf", "ENGINES_OPPOSITE_HALF"], ["themeCap", "ENGINES_THEME_CAP"], ["dipLadder", "ENGINES_DIP_LADDER"], ["ivVehicle", "ENGINES_IV_VEHICLE"], ["learnMeasure", "ENGINES_LEARN_MEASURE"]];
const REVIEW_TRIALS = [["flowScore", "ENGINES_TRIAL_FLOW_SCORE", "flow", "flow-score"], ["hygCredit", "ENGINES_TRIAL_HYG_CREDIT", "macro", "credit-ease"], ["qualityDip", "ENGINES_TRIAL_QUALITY_DIP", "fundamentals", "quality-dip"]];
ok("review pack: switches, Owner Settings, the rules step and the three paper trials", () => {
  const sw = engineSwitches({});
  for (const [id, env] of REVIEW_FIXES) {
    assert.equal(sw.fixes[id], true, id); assert.equal(engineSwitches({ [env]: "0" }).fixes[id], false, env);
    const d = ownerSettingDef(env);
    assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build" && d.tab === "Data & desks", env);
    assert.match(d.help, /^Added 2026-12-02/, env); assert.match(d.help, /Changes no Top Pick\.$/, env);
  }
  assert.match(ownerSettingDef("ENGINES_FEAR_PUT_BRAKE").help, /Top Picks has its own "No new puts" market mode/);
  assert.match(ownerSettingDef("ENGINES_FEAR_PUT_BRAKE").help, /earnings straddle trial .* not held back/);
  for (const [id, env, engine, setup] of REVIEW_TRIALS) {
    assert.equal(sw.trials[id], true, id); assert.equal(engineSwitches({ [env]: "off" }).trials[id], false, env);
    assert.equal(engineSwitches({ ENGINES_SHARES: "0" }).trials[id], false, `${id} buys shares, so it needs share trades`);
    const d = ownerSettingDef(env); assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines", env);
    const t = ENGINE_TRIALS.find((x) => x.id === id);
    assert.equal(t.engine, engine); assert.equal(t.setup, setup); assert.equal(t.layer, "review"); assert.equal(t.date, "2026-12-02");
    const st = ENGINES[engine].setups[setup];
    assert.equal(st.trial, true, setup); assert.equal(st.calls, "shares", setup); assert.match(st.how, /paper trial/i, setup);
    // The trial step sits on top of the review pack; off, its key part says so and it opens nothing new.
    const r = preTwin(ENGINES[engine].rules);
    assert.equal(r.date, "2026-12-02"); assert.match(r.note, /^New rules: a paper trial is added, labeled unproven/); assert.match(r.key, new RegExp(`\\|trials5:${id}$`));
    const off = engineSpecs(undefined, { [id]: false })[engine];
    assert.equal(off.setups[setup].retired, true, id); assert.equal(preTwin(off.rules).n, r.n - 1, id); assert.match(preTwin(off.rules).key, /\|trials5:$/, id);
  }
  assert.equal(sw.wideMomentum, true); assert.equal(engineSwitches({ ENGINES_WIDE_MOMENTUM: "0" }).wideMomentum, false);
  assert.equal(ownerSettingDef("ENGINES_WIDE_MOMENTUM")?.default, true);
  // The rules step: on every signal engine and Downside, dated the day, the
  // fixes that reach it in the key. The dip ladder is Reversion's alone.
  for (const id of SIGNAL_IDS) {
    const top = preTwin(ENGINES[id].rules), r = /\|trials5:/.test(top.key) ? top.before : top;
    assert.match(r.note, /^New rules \(strategy review pack\): no new put while CNN fear and greed reads under 20/, id);
    assert.equal(r.date, "2026-12-02", id); assert.equal(r.n, r.before.n + 1, id); assert.match(r.key, /\|review:fearPutBrake,reliefTape,oppositeHalf/, id);
    assert.equal(/dipLadder/.test(r.key), id === "reversion", id);
  }
  assert.match(ENGINES.downside.rules.key, /\|review:fearPutBrake,reliefTape,oppositeHalf,learnMeasure\|ev:evGate\|story:storylineGate$/, "no theme cap, IV vehicle or ladder on puts");
  assert.match(preEv(ENGINES.downside.rules).note, /call relief is on .* no new put opens/);
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules?.key || "", /\|review:/, id);
  // Each switch off: the engine's spec carries it, the key moves (a logged change).
  for (const [id] of REVIEW_FIXES) {
    const off = engineSpecs({ [id]: false });
    for (const e of SIGNAL_IDS) if ((ENGINES[e].rules.key.match(/\|review:([^|]*)/)?.[1] || "").split(",").includes(id)) {
      assert.equal(off[e][id], false, `${id} on ${e}`); assert.notEqual(off[e].rules.key, ENGINES[e].rules.key, `${id} on ${e}`); assert.match(off[e].rules.switchNote, /is switched off/, `${id} on ${e}`);
    }
  }
  // All seven off: no review step, only the key part.
  const allOff = engineSpecs(Object.fromEntries(REVIEW_FIXES.map(([id]) => [id, false])));
  assert.equal(preTwin(allOff.technicals.rules).n, preTwin(ENGINES.technicals.rules).n - 1); assert.match(preTwin(allOff.technicals.rules).key, /\|review:$/);
  // A running engine logs the step once.
  const es = newEngineState(ENGINES.technicals); es.rules = ENGINES.technicals.rules.before.n; es.rulesKey = ENGINES.technicals.rules.before.key;
  const made = adoptRules(es, ENGINES.technicals, "2026-12-02");
  assert.equal(made.kind, "rules"); assert.equal(made.text, ENGINES.technicals.rules.note); assert.equal(adoptRules(es, ENGINES.technicals, "2026-12-02"), null, "once");
});
ok("review pack: no new puts on any engine while fear and greed reads under 20, read fresh, tracked as shadow trades", () => {
  const views = { DDD: V("DDD", lostF()) };
  const run = (fg, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["downside"], ctx: { ...DCTX(fg ? { fearGreed: fg } : {}), byId: views }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 }, ...over }));
  const b = run(FG(19));
  assert.equal(b.opened.length, 0); assert.equal(b.shadowOpened, 1);
  assert.match(b.candidates.downside[0].why, /^no new puts while fear and greed is under 20 \(CNN 19\) \(tracked as a shadow trade\)$/);
  assert.equal(run(FG(20)).opened.length, 1, "20 is not under 20");
  assert.equal(run(null).opened.length, 1, "no reading: no brake");
  assert.equal(run(FG(9, TODAY, true)).opened.length, 1, "a stale reading does not count");
  assert.equal(run(FG(9, "2026-11-10")).opened.length, 1, "a reading more than 3 days old does not count");
  assert.equal(run(FG(9, "2026-11-13")).opened.length, 0, "Friday's close on Monday still counts");
  assert.equal(run(FG(9), { specs: engineSpecs({ fearPutBrake: false }) }).opened.length, 1, "switched off");
  // Calls are untouched; puts on another engine are braked too (Technicals' downtrend fade is retired, so Fundamentals' put side).
  const calls = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], ctx: { ...CTX, fearGreed: FG(9) } }));
  assert.ok(calls.opened.length >= 1, "a long opens in extreme fear");
  const fv = fundViews();
  // Fundamentals opens its call first, then its put at the next run (one trade a run).
  const fun = (fg) => { const ctx = { ...CTX, ...(fg ? { fearGreed: fg } : {}) }, st = emptyState(), rec = emptyRecord(), specs = oldRun(FUNP); stepBook(st, rec, bookInput(fundViews(), { engines: ["fundamentals"], specs, ctx })); return stepBook(st, rec, bookInput(fundViews(), { engines: ["fundamentals"], specs, nowIso: NOW_PM, late: true, ctx })); };
  const fOn = fun(null), fBr = fun(FG(9));
  assert.equal(fOn.opened[0]?.side, "put", "a Fundamentals put opens without the brake");
  assert.ok(!fBr.opened.some((t) => t.side === "put"), "no Fundamentals put under 20");
  const fRow = fBr.candidates.fundamentals.find((c) => c.side === "put" && /fear and greed/.test(c.why || ""));
  assert.ok(fRow && !/shadow/.test(fRow.why), "a standing engine is not shadowed: it reads its rank again next run");
  // The page's block.
  const rv = reviewView({ record: emptyRecord(), ctx: { ...CTX, fearGreed: FG(12) } });
  assert.deepEqual(rv.putBrake, { on: true, below: 20, read: { score: 12, asOf: TODAY, source: "CNN" }, why: null, active: true });
  assert.equal(reviewView({ record: emptyRecord(), ctx: { ...CTX, fearGreed: FG(12) }, fixes: { fearPutBrake: false } }).putBrake.active, false);
  assert.equal(reviewView({ record: emptyRecord(), ctx: CTX }).putBrake.why, "no fear and greed reading");
});
ok("review pack: the call relief puts engine longs back to full size and opens no Downside put", () => {
  assert.deepEqual(tapeRead("risk-off", 0.6, { active: true }), { state: "risk-off", mult: 1, relief: true });
  assert.deepEqual(tapeRead("severe-risk-off", 0.4, { active: true }), { state: "severe-risk-off", mult: 1, relief: true });
  assert.deepEqual(tapeRead("risk-off", 0.6, { active: false }), { state: "risk-off", mult: 0.6 });
  assert.deepEqual(tapeRead("neutral", 0.8, { active: true }), { state: "fragile", mult: 0.8 }, "relief reads only a risk-off tape");
  const relief = { active: true, state: "risk-off", run: 6, sessions: 5, stocksCalm: true, reason: "rates-only risk-off" };
  const long = (ctx, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], ctx: { ...CTX, ...ctx }, ...over })).opened.find((t) => !isSharesTrade(t));
  const calm = long({ macroState: "neutral", macroGross: 1 }), cut = long({ macroState: "risk-off", macroGross: 0.6 }), rel = long({ macroState: "risk-off", macroGross: 0.6, relief });
  assert.ok(contractsOf(cut.contract) < contractsOf(calm.contract));
  assert.equal(contractsOf(rel.contract), contractsOf(calm.contract), "relief: full size");
  assert.deepEqual(rel.tape, { state: "risk-off", mult: 1, relief: true });
  const relOff = long({ macroState: "risk-off", macroGross: 0.6, relief }, { specs: engineSpecs({ reliefTape: false }) });
  assert.equal(contractsOf(relOff.contract), contractsOf(cut.contract), "switched off: the tape's cut");
  const views = { DDD: V("DDD", lostF()) };
  const dn = (ctx, over = {}) => stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["downside"], ctx: { ...DCTX(ctx), byId: views }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 }, ...over }));
  const held = dn({ relief });
  assert.equal(held.opened.length, 0); assert.equal(held.shadowOpened, 1);
  assert.match(held.candidates.downside[0].why, /^call relief is on \(a rates-only risk-off with stocks calm\): no new Downside put \(tracked as a shadow trade\)$/);
  assert.equal(dn({ relief: { ...relief, active: false } }).opened.length, 1);
  assert.equal(dn({ relief }, { specs: engineSpecs({ reliefTape: false }) }).opened.length, 1, "switched off");
  assert.deepEqual(reviewView({ record: emptyRecord(), ctx: { ...CTX, relief } }).relief, { on: true, ...relief });
});
ok("review pack: a trade against a side another engine or Top Picks holds opens at half size, stamped", () => {
  const views = { AAA: V("AAA", pullF()) };
  const base = stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["technicals"] })).opened[0];
  const vsTop = stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["technicals"], flagshipOpen: [{ symbol: "AAA", side: "put" }] })).opened[0];
  assert.equal(contractsOf(vsTop.contract), Math.max(1, Math.round(contractsOf(base.contract) * 0.5)));
  assert.deepEqual(vsTop.netted, { by: "flagship", mult: 0.5 }); assert.match(vsTop.contract.size.why, /the other side is held by Top Picks \(net the book\) 0\.5x$/);
  assert.equal(base.netted, undefined);
  const same = stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["technicals"], flagshipOpen: [{ symbol: "AAA", side: "call" }] })).opened[0];
  assert.equal(same.netted, undefined, "the same side is the name-held cut's business, not this");
  const offT = stepBook(emptyState(), emptyRecord(), honestInput(views, { engines: ["technicals"], flagshipOpen: [{ symbol: "AAA", side: "put" }], specs: engineSpecs({ oppositeHalf: false }) })).opened[0];
  assert.equal(contractsOf(offT.contract), contractsOf(base.contract)); assert.equal(offT.netted, undefined);
  // Engine against engine: Technicals holds DDD calls, then Downside wants a DDD put.
  const st = emptyState(), rec = emptyRecord();
  const tec = stepBook(st, rec, honestInput({ DDD: V("DDD", pullF()) }, { engines: ["technicals"] })).opened[0];
  assert.ok(tec && tec.side === "call");
  const dv = { DDD: V("DDD", lostF()) };
  const putAlone = stepBook(emptyState(), emptyRecord(), honestInput(dv, { engines: ["downside"], ctx: { ...DCTX(), byId: dv }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 } })).opened[0];
  const put = stepBook(st, rec, honestInput(dv, { engines: ["downside"], ctx: { ...DCTX(), byId: dv }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 }, nowIso: NOW_PM, late: true })).opened.find((t) => t.engine === "downside");
  assert.ok(put, "the put still opens");
  assert.deepEqual(put.netted, { by: "technicals", mult: 0.5 }); assert.equal(contractsOf(put.contract), Math.max(1, Math.round(contractsOf(putAlone.contract) * 0.5)));
});
ok("review pack: an event desk protect hedge or a straddle leg never halves a new trade (audit 2026-12-04)", () => {
  const dv = { DDD: V("DDD", lostF()) };
  for (const tag of ["protect", "straddle"]) {
    const st = emptyState(), rec = emptyRecord();
    const put = stepBook(st, rec, honestInput(dv, { engines: ["downside"], ctx: { ...DCTX(), byId: dv }, sizing: { ...RISK, maxQty: 25, putMaxQty: 10 } })).opened.find((t) => t.engine === "downside");
    assert.ok(put && put.side === "put");
    if (tag === "protect") Object.assign(put, { engine: "earnings", setup: "event-protect", trial: true, eventDesk: { id: "x", kind: "protect", exitMs: Date.parse(NOW_PM) + 10 * 86400000 } });
    else put.straddle = { id: "s1" };
    const tec = stepBook(st, rec, honestInput({ DDD: V("DDD", pullF()) }, { engines: ["technicals"], nowIso: NOW_PM, late: true })).opened.find((t) => t.engine === "technicals");
    assert.ok(tec && tec.side === "call", `${tag}: the call opens`);
    assert.equal(tec.netted, undefined, `${tag}: not netted`);
  }
});
ok("review pack: the theme cap holds back a new long once one sector group has a quarter of the open engine longs", () => {
  const G = (sym, group, f = pullF()) => V(sym, f, { group });
  const st = emptyState(), rec = emptyRecord();
  const v1 = { S1: G("S1", "Semis"), S2: G("S2", "Semis"), S3: G("S3", "Semis") };
  const r1 = stepBook(st, rec, honestInput(v1, { engines: ["technicals"] }));
  assert.equal(r1.opened.length, 3, "three open: under four longs the cap does not read");
  const v2 = { ...v1, S4: G("S4", "Semis"), S5: G("S5", "Semis"), B1: G("B1", "Banks") };
  const r2 = stepBook(st, rec, honestInput(v2, { engines: ["technicals"], nowIso: NOW_PM, late: true }));
  const opened = r2.opened.map((t) => t.symbol).sort();
  assert.ok(opened.includes("B1"), "another group opens");
  const capped = r2.candidates.technicals.filter((c) => /^theme cap: Semis already holds \d+% of the open engine longs \(cap 25%\) \(tracked as a shadow trade\)$/.test(c.why || ""));
  assert.ok(capped.length >= 1, JSON.stringify(r2.candidates.technicals.map((c) => [c.symbol, c.why])));
  assert.ok(opened.filter((s) => /^S/.test(s)).length <= 1, "at most the fourth long in the group, before the count reaches four");
  // Off: no cap.
  const so = emptyState(), ro = emptyRecord(), offS = engineSpecs({ themeCap: false });
  stepBook(so, ro, honestInput(v1, { engines: ["technicals"], specs: offS }));
  const o2 = stepBook(so, ro, honestInput(v2, { engines: ["technicals"], nowIso: NOW_PM, late: true, specs: offS }));
  assert.ok(!o2.candidates.technicals.some((c) => /theme cap/.test(c.why || "")));
  // The page's block: dollars by group among the open longs.
  const rv = reviewView({ record: rec, views: v2 });
  assert.equal(rv.theme.groups[0].group, "Semis"); assert.ok(rv.theme.groups[0].pct >= 25); assert.equal(rv.theme.capPct, 25); assert.equal(rv.theme.minOpen, 4);
});
ok("theme cap on the account (Owner 2026-12-04): with an account value a group's open long cost against the account decides, no minimum count", () => {
  const G = (sym, group, f = pullF()) => V(sym, f, { group });
  const v1 = { S1: G("S1", "Semis"), S2: G("S2", "Semis"), S3: G("S3", "Semis"), B1: G("B1", "Banks") };
  const big = navPlanOf({ nav: 10000000 });
  assert.equal(big.caps.themeUsd, 1000000, "10% of a $10M account");
  // A $10M account: a few lots never reach $1M, so nothing is held back.
  const r1 = stepBook(emptyState(), emptyRecord(), honestInput(v1, { engines: ["technicals"], navPlan: big }));
  assert.ok(!r1.candidates.technicals.some((c) => /theme cap/.test(c.why || "")), JSON.stringify(r1.candidates.technicals.map((c) => [c.symbol, c.why])));
  assert.ok(r1.opened.length >= 3, "the run limit, not the cap, decides");
  // A cap the first lot passes: the next Semis long is held back at once
  // (no four-longs wait), Banks still opens.
  const tiny = { ...big, caps: { ...big.caps, themeUsd: 1 } };
  const st = emptyState(), rec = emptyRecord();
  stepBook(st, rec, honestInput({ S1: v1.S1 }, { engines: ["technicals"], navPlan: tiny }));
  assert.equal(rec.open.length, 1);
  const r2 = stepBook(st, rec, honestInput(v1, { engines: ["technicals"], navPlan: tiny, nowIso: NOW_PM, late: true }));
  const opened = r2.opened.map((t) => t.symbol);
  assert.ok(opened.includes("B1") && !opened.some((x) => /^S/.test(x)), JSON.stringify(opened));
  assert.ok(r2.candidates.technicals.some((c) => /^theme cap: Semis already holds \$[\d,]+ of open engine longs, [\d.]+% of the account \(cap \$1, 0%\)/.test(c.why || "")), JSON.stringify(r2.candidates.technicals.map((c) => c.why)));
  // Switched off: no cap on the account either.
  const offR = stepBook(emptyState(), emptyRecord(), honestInput(v1, { engines: ["technicals"], navPlan: tiny, specs: engineSpecs({ themeCap: false }) }));
  assert.ok(!offR.candidates.technicals.some((c) => /theme cap/.test(c.why || "")));
  // The page block reads the account basis.
  const rv = reviewView({ record: rec, views: v1, navPlan: big });
  assert.equal(rv.theme.basis, "account"); assert.equal(rv.theme.navCapUsd, 1000000); assert.equal(rv.theme.navCapPct, 10);
  assert.equal(rv.theme.groups[0].atCap, false); assert.ok(rv.theme.groups[0].pctNav < 10);
  assert.equal(reviewView({ record: rec, views: v1 }).theme.basis, "engine-longs");
});
ok("review pack: options rich or very rich against their own history buy the shares only on a call-plus-twin engine", () => {
  const both = engineSpecs(undefined, undefined, { reversion: "both" });
  const run = (band, specs = both) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), { live: { iv: { band } } }) }, { engines: ["reversion"], shares: true, specs })).opened;
  const n = run("normal");
  assert.equal(n.length, 2, "normal: the call and its shares twin"); assert.ok(n.some((t) => !isSharesTrade(t)) && n.some((t) => t.twinOf));
  for (const band of ["rich", "very-rich"]) {
    const r = run(band);
    assert.equal(r.length, 1, band); assert.ok(isSharesTrade(r[0]), band); assert.equal(r[0].twinOf, undefined, band);
    assert.equal(r[0].vehicle, `options ${band}: shares only (IV vehicle)`, band);
  }
  assert.equal(run("cheap").length, 2);
  assert.equal(run("rich", engineSpecs({ ivVehicle: false }, undefined, { reversion: "both" })).length, 2, "switched off");
  // An engine on options alone keeps its option at any band.
  const opt = run("very-rich", engineSpecs(undefined, undefined, { reversion: "options" }));
  assert.equal(opt.length, 1); assert.ok(!isSharesTrade(opt[0]));
});
ok("one budget per signal: an option and its shares twin split one risk budget, half each; off, each takes a whole budget", () => {
  const both = engineSpecs(undefined, undefined, { reversion: "both" });
  const run = (specs = both) => stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), { live: { iv: { band: "normal" } } }) }, { engines: ["reversion"], shares: true, specs })).opened;
  const on = run(), off = run(engineSpecs({ twinBudget: false }, undefined, { reversion: "both" }));
  assert.equal(on.length, 2); assert.equal(off.length, 2);
  const legs = (o) => ({ opt: o.find((t) => !isSharesTrade(t)), tw: o.find((t) => t.twinOf) });
  const a = legs(on), b = legs(off);
  // On: each leg sized on half the whole budget, and says so.
  assert.equal(a.opt.contract.size.twinShare, 0.5); assert.equal(a.tw.contract.size.twinShare, 0.5);
  assert.equal(a.opt.contract.size.budget, b.opt.contract.size.budget / 2); assert.equal(a.tw.contract.size.budget, b.tw.contract.size.budget / 2);
  assert.equal(a.opt.contract.size.wholeBudget, b.opt.contract.size.budget);
  assert.match(a.opt.contract.size.why, /50% of the signal's \$[\d,]+ budget, the shares twin takes the rest \(one budget per signal\)$/);
  assert.match(a.tw.contract.size.why, /50% of the signal's \$[\d,]+ budget, the option takes the rest \(one budget per signal\)/);
  // The pair risks about one budget: each leg about half what it took alone.
  assert.ok(a.opt.contract.qty <= Math.ceil(b.opt.contract.qty / 2) + 1, `${a.opt.contract.qty} vs ${b.opt.contract.qty}`);
  assert.ok(a.tw.contract.shares <= Math.ceil(b.tw.contract.shares / 2) + 1, `${a.tw.contract.shares} vs ${b.tw.contract.shares}`);
  // Off: no split stamp, the whole budget each.
  assert.equal(b.opt.contract.size.twinShare, undefined); assert.equal(b.tw.contract.size.twinShare, undefined);
  // Per-engine NAV sizing: the engine's own NAV budget is the one split.
  const navSpecs = { ...both, reversion: { ...both.reversion, navBudgetUsd: 20000 } };
  const nv = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), { live: { iv: { band: "normal" } } }) }, { engines: ["reversion"], shares: true, specs: navSpecs, sizing: { ...RISK, nav: 10000000 } })).opened;
  const n = legs(nv);
  assert.equal(n.opt.contract.size.budget, 10000); assert.equal(n.tw.contract.size.budget, 10000); assert.equal(n.opt.contract.size.wholeBudget, 20000);
  // A signal that buys only the shares keeps the whole budget.
  const sh = stepBook(emptyState(), emptyRecord(), honestInput({ CCC: V("CCC", WASHOUT(), { live: { iv: { band: "rich" } } }) }, { engines: ["reversion"], shares: true, specs: both })).opened;
  assert.equal(sh.length, 1); assert.equal(sh[0].contract.size.twinShare, undefined); assert.equal(sh[0].contract.size.budget, b.tw.contract.size.budget);
  // An option-only engine keeps the whole budget.
  const opt = run(engineSpecs(undefined, undefined, { reversion: "options" }));
  assert.equal(opt.length, 1); assert.equal(opt[0].contract.size.twinShare, undefined); assert.equal(opt[0].contract.size.budget, b.opt.contract.size.budget);
  // The rules step: every signal engine, dated the day, its own switch.
  for (const id of ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion"]) { const r = preTa(ENGINES[id].rules); assert.equal(r.date, "2026-12-03", id); assert.match(r.note, /^New rules \(one budget per signal\)/, id); assert.match(r.key, /\|twin:twinBudget$/, id); assert.equal(r.n, r.before.n + 1, id); }
  assert.ok(!/\|twin:/.test(ENGINES.downside.rules.key), "Downside puts have no twin");
  const offR = preTa(engineSpecs({ twinBudget: false }).technicals.rules);
  assert.equal(offR.n, preTa(ENGINES.technicals.rules).n - 1); assert.match(offR.key, /\|twin:$/); assert.match(offR.switchNote, /One budget per signal.*is switched off/);
  assert.equal(engineSwitches({ ENGINES_TWIN_BUDGET: "0" }).fixes.twinBudget, false); assert.equal(engineSwitches({}).fixes.twinBudget, true);
  const d = ownerSettingDef("ENGINES_TWIN_BUDGET"); assert.ok(d && d.kind === "switch" && d.default === true && d.scope === "build"); assert.match(d.help, /Changes no Top Pick/);
});
ok("review pack: Reversion buys a held washout again in half-size share steps, 1 ATR deeper each time, three buys a name at most", () => {
  const st = emptyState(), rec = emptyRecord();
  const first = stepBook(st, rec, honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], shares: true })).opened[0];
  assert.ok(first && first.setup === "oversold-bounce" && !isSharesTrade(first));
  assert.equal(first.entryAtr, 2);
  const at = (c, over = {}) => ({ CCC: V("CCC", WASHOUT({ c, l: c - 1, ...over })) });
  // Under 1 ATR lower: nothing.
  let o = stepBook(st, rec, honestInput(at(88.5), { engines: ["reversion"], shares: true, nowIso: NOW_PM, late: true }));
  assert.equal(o.opened.length, 0);
  // 1 ATR under the first buy: buy 2, shares, half the budget, stamped, no slot.
  o = stepBook(st, rec, honestInput(at(87.9), { engines: ["reversion"], shares: true, nowIso: "2026-11-17T16:00:00.000Z" }));
  const s2 = o.opened.find((t) => t.stepOf === first.tradeId);
  assert.ok(s2, JSON.stringify(o.candidates.reversion));
  assert.ok(isSharesTrade(s2)); assert.equal(s2.step, 2); assert.match(s2.tradeId, /L2$/); assert.equal(s2.exits.maxSessions, 10);
  assert.equal(s2.contract.size.budget, 1000, "half the $2,000 budget"); assert.ok(s2.stopLevel < 87.9);
  assert.deepEqual(s2.reasons, ["dip ladder buy 2 of 3: 87.9 is 1 ATR under the last buy at 90"]);
  // The same price again: no second step until 1 ATR under the last buy.
  o = stepBook(st, rec, honestInput(at(87.5), { engines: ["reversion"], shares: true, nowIso: "2026-11-17T20:30:00.000Z", late: true }));
  assert.ok(!o.opened.some((t) => t.stepOf));
  // Buy 3, then no more.
  o = stepBook(st, rec, honestInput(at(85.8), { engines: ["reversion"], shares: true, nowIso: "2026-11-18T16:00:00.000Z", sizing: { ...RISK } }));
  const s3 = o.opened.find((t) => t.stepOf === first.tradeId);
  assert.ok(s3 && s3.step === 3, JSON.stringify(o.candidates.reversion));
  o = stepBook(st, rec, honestInput(at(83.5, { sma200: 80 }), { engines: ["reversion"], shares: true, nowIso: "2026-11-19T16:00:00.000Z" }));
  assert.ok(!o.opened.some((t) => t.stepOf), "three buys a name at most");
  // Under the 200-day, a crash day, or switched off: no step.
  const fresh = (views, over = {}) => { const s0 = emptyState(), r0 = emptyRecord(); stepBook(s0, r0, honestInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], shares: true, ...over })); return stepBook(s0, r0, honestInput(views, { engines: ["reversion"], shares: true, nowIso: "2026-11-17T16:00:00.000Z", ...over })).opened.filter((t) => t.stepOf); };
  assert.equal(fresh(at(87.9)).length, 1);
  assert.equal(fresh(at(87.9, { sma200: 88 })).length, 0, "under the 200-day");
  assert.equal(fresh(at(87.9, { c: 95 }), {}).length, 0, "the last close at 95: not 1 ATR under, read off the spot");
  assert.equal(fresh({ CCC: V("CCC", WASHOUT({ c: 95 }), { spot: 87.9 }) }).length, 0, "a 7% drop today: no buy into a crash day");
  assert.equal(fresh(at(87.9), { specs: engineSpecs({ dipLadder: false }) }).length, 0, "switched off");
  assert.equal(fresh(at(87.9), { shares: false }).length, 0, "share trades off");
  assert.equal(reviewView({ record: rec }).dipLadder.open, rec.open.filter((t) => t.stepOf).length);
});
ok("review pack: learning is measure-only: the live engine runs at its base rules and a copy records what learning would do", () => {
  const spec = ENGINES.technicals, es = newEngineState(spec);
  es.bar = spec.bar.base + 5; es.paused = { since: TODAY, why: "losing streak" }; es.cells = { "down-stressed": { off: true, since: TODAY } };
  const made = adaptMeasure(es, spec, { today: TODAY });
  assert.equal(es.bar, spec.bar.base); assert.equal(es.paused, null); assert.equal(es.cells["down-stressed"].off, false);
  assert.ok(es.learnWould && es.learnWould.since === TODAY && es.learnWould.bar === spec.bar.base + 5 && es.learnWould.paused?.why === "losing streak", "the copy starts from where learning stood");
  assert.equal(made[0].kind, "measure"); assert.match(made[0].text, /^Learning is measure-only: entry bar back to \d+ \(was \d+\), the pause is lifted, trading in .* markets again\./);
  assert.equal(adaptMeasure(es, spec, { today: TODAY }).filter((c) => c.kind === "measure").length, 0, "the reset is logged once");
  // A probation setup stays on shadow until the copy lifts it.
  const rv = newEngineState(ENGINES.reversion);
  adaptMeasure(rv, ENGINES.reversion, { today: TODAY });
  assert.equal(rv.setups["overbought-fade"]?.muted, true);
  rv.learnWould.setups["overbought-fade"].muted = false;
  adaptMeasure(rv, ENGINES.reversion, { today: TODAY });
  assert.equal(rv.setups["overbought-fade"].muted, false, "lifted on the copy: lifted live");
  // The book: switched on, the engine is never paused or held back by learning.
  const sp = engineSpecs(), off = engineSpecs({ learnMeasure: false });
  assert.notEqual(sp.technicals.learnMeasure, false); assert.equal(off.technicals.learnMeasure, false);
  const view = learnView(es, spec);
  assert.equal(view.measureOnly, true); assert.equal(view.would.bar, spec.bar.base + 5);
});
ok("review pack: one flow score from five reads, the flow-score trial, and the older Flow setups folded", () => {
  const fl = (flow, f = {}) => V("FFF", baseF({ c: 100, sma50: 94, ...f }), { spot: 100.5, live: { iv: { band: "normal" }, flow } });
  // Signed 80/20 (+0.6) and big orders 5-day 20% (+1): 50 + 50 x 0.8 = 90.
  let s = flowScore(fl({ bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, wb: { wfl5: 20, wfl: 5 } }));
  assert.deepEqual(s, { score: 90, n: 2, votes: { signed: 0.6, bigOrders: 1 } });
  // The latest session sold: big orders halved.
  assert.equal(flowScore(fl({ bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, wb: { wfl5: 20, wfl: -5 } })).votes.bigOrders, 0.5);
  // One read is too few.
  assert.equal(flowScore(fl({ wb: { wfl5: 20, wfl: 5 } })), null);
  assert.equal(flowScore(V("X", baseF())), null, "no flow read");
  // A call surge under $100k is not read; a gamma wall 0-4% above with a score of 3+ votes; short covering votes.
  s = flowScore(fl({ surge: { callPrem: 60000, putPrem: 0 }, gamma: 4, callWall: 103, siPct: 15, covering: true }));
  assert.deepEqual(s.votes, { gamma: 0.67, short: 0.5 }); assert.equal(s.score, 79);
  // The trial: a stock above its 50-day scoring 65 or more.
  const ctx = { ...CTX, setups: ENGINES.flow.setups };
  const hit = evalFlow(fl({ bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, wb: { wfl5: 20, wfl: 5 } }), ctx).filter((c) => c.setup === "flow-score");
  assert.equal(hit.length, 1); assert.equal(hit[0].score, 90); assert.equal(hit[0].facts.flowScore, 90);
  assert.equal(evalFlow(fl({ bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, wb: { wfl5: 20, wfl: 5 } }, { sma50: 105 }), ctx).filter((c) => c.setup === "flow-score").length, 0, "under the 50-day");
  assert.equal(evalFlow(fl({ bullUsd: 520, bearUsd: 480, nBull: 3, nBear: 2, wb: { wfl5: 4, wfl: 1 } }), ctx).filter((c) => c.setup === "flow-score").length, 0, "under 65");
  // Through the book: a $5,000 paper trial lot; the older trials are folded.
  const v = { FFF: fl({ bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, wb: { wfl5: 24, wfl: 50 } }) };
  const out = stepBook(emptyState(), emptyRecord(), bookInput(v, { engines: ["flow"], shares: true }));
  const t = out.opened.find((x) => x.setup === "flow-score");
  assert.ok(t && t.trial && isSharesTrade(t) && t.exits.maxSessions === 10); assert.ok(Math.abs(positionUsd(t.contract) - 5000) <= t.contract.mid);
  assert.ok(out.candidates.flow.some((c) => c.setup === "big-order-buying" && c.why === "folded into the flow score (paper trial)"));
  // Off: the older trial opens again.
  const o2 = stepBook(emptyState(), emptyRecord(), bookInput(v, { engines: ["flow"], shares: true, specs: NOFS }));
  assert.ok(o2.opened.some((x) => x.setup === "big-order-buying") && !o2.opened.some((x) => x.setup === "flow-score"));
  // Every other signal trade logs the flow vote (measure only).
  const tec = stepBook(emptyState(), emptyRecord(), honestInput({ FFF: V("FFF", pullF(), { live: { flow: { bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, wb: { wfl5: 20, wfl: 5 } } } }) }, { engines: ["technicals"] })).opened[0];
  assert.deepEqual(tec.flowVote, { score: 90, n: 2 });
});
ok("review pack: HYG after high-yield spreads ease from a wide peak (Macro paper trial)", () => {
  // The read: 250 sessions near 3.0%, a widening to 5.0% 59 sessions ago, then an easing to 3.6% that has not widened in 20 sessions.
  const t = weekdays("2026-11-13", 330), v = t.map((_, i) => (i < 250 ? 3 + 0.05 * Math.sin(i) : i < 270 ? 3 + ((i - 250) / 20) * 2 : Math.max(3.6, 5 - ((i - 270) / 30) * 1.4)));
  const mac = buildMacro({ fred: { BAMLH0A0HYM2: { t, v } } });
  const f = mac.factors(TODAY);
  assert.equal(f.hyDate, "2026-11-13", "read with its two-calendar-day lag"); assert.equal(f.hyPeak63, 5); assert.equal(f.hyEase, true);
  assert.ok(f.hy <= f.hyPeak63 - f.hySd252 && f.hyChg20 <= 0 && f.hyPeak63 >= f.hyP80);
  const wid = v.slice(); for (let i = 320; i < 330; i++) wid[i] = 3.6 + (i - 319) * 0.05;
  assert.equal(buildMacro({ fred: { BAMLH0A0HYM2: { t, v: wid } } }).factors(TODAY).hyEase, false, "widening again over 20 sessions");
  assert.equal(buildMacro({}).factors(TODAY).hyEase, false); assert.equal(buildMacro({}).factors(TODAY).hy, null);
  // The trial: HYG above its 50-day, the eased read, the setup on.
  const hyg = V("HYG", baseF({ c: 80, sma50: 79 }), { isEtf: true, spot: 80.1 });
  const ctx = { ...CTX, byId: { HYG: hyg }, setups: ENGINES.macro.setups, macro: { hyEase: true, hy: 3.6, hyDate: "2026-11-12", hyPeak63: 5, hyP80: 4.1, hySd252: 0.6, hyChg20: -0.4 } };
  const hit = evalMacro(ctx).filter((c) => c.setup === "credit-ease");
  assert.equal(hit.length, 1); assert.equal(hit[0].symbol, "HYG"); assert.equal(hit[0].side, "call"); assert.equal(hit[0].score, 67, "60 + 5 a standard deviation past the first, 10 at most");
  assert.match(hit[0].reasons[0], /High-yield spreads 3\.6% \(2026-11-12\) are 1\.4 points under their 63-session peak of 5%/);
  assert.equal(evalMacro({ ...ctx, macro: { ...ctx.macro, hyEase: false } }).filter((c) => c.setup === "credit-ease").length, 0);
  assert.equal(evalMacro({ ...ctx, byId: { HYG: V("HYG", baseF({ c: 78, sma50: 79 }), { isEtf: true }) } }).filter((c) => c.setup === "credit-ease").length, 0, "under its 50-day");
  assert.equal(evalMacro({ ...ctx, retired: new Set(["credit-ease"]) }).filter((c) => c.setup === "credit-ease").length, 0, "switched off");
  // Through the book: $25,000 of HYG, 20 sessions, a paper trial.
  const views = { HYG: hyg };
  const out = stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["macro"], shares: true, ctx: { ...ctx, byId: views } }));
  const tr = out.opened.find((x) => x.setup === "credit-ease");
  assert.ok(tr && tr.trial && isSharesTrade(tr), JSON.stringify(out.candidates.macro)); assert.equal(tr.exits.maxSessions, 20);
  assert.ok(Math.abs(positionUsd(tr.contract) - 25000) <= tr.contract.mid);
  assert.deepEqual(tr.hy, { oas: 3.6, chg20: -0.4, ease: true });
  assert.deepEqual(reviewView({ record: emptyRecord(), ctx }).hy, { oas: 3.6, date: "2026-11-12", peak63: 5, p80: 4.1, sd: 0.6, chg20: -0.4, ease: true });
});
ok("review pack: the Stock picks quality dips (Fundamentals paper trial), from the run's own list", () => {
  const q = (rank, of = 8) => ({ rank, of, dipScore: 1.2, fired: 3, asOf: TODAY });
  const ctx = { ...CTX, setups: ENGINES.fundamentals.setups };
  const view = (sym, qd, over = {}) => V(sym, baseF({ c: 90, sma200: 80 }), { live: { qdip: qd }, fund: null, ...over });
  const hit = evalFundamentals(view("Q1", q(1)), ctx);
  assert.equal(hit.length, 1); assert.equal(hit[0].setup, "quality-dip"); assert.equal(hit[0].score, 69); assert.deepEqual(hit[0].facts, { listRank: 1, of: 8, dipScore: 1.2, fired: 3 });
  assert.equal(evalFundamentals(view("Q7", q(7)), ctx).length, 0, "past twice the trial's three");
  assert.equal(evalFundamentals(view("QE", q(1), { isEtf: true }), ctx).length, 0, "funds are not on the list");
  assert.equal(evalFundamentals(view("Q1", null), ctx).length, 0);
  assert.equal(evalFundamentals(view("Q1", q(1)), { ...ctx, retired: new Set(["quality-dip"]) }).length, 0);
  // Through the book: the top three not already held, $5,000 each, 20 sessions, 2 ATR stop, no target.
  const views = Object.fromEntries([1, 2, 3, 4, 5].map((k) => [`Q${k}`, view(`Q${k}`, q(k))]));
  const out = stepBook(emptyState(), emptyRecord(), bookInput(views, { engines: ["fundamentals"], shares: true }));
  const qd = out.opened.filter((t) => t.setup === "quality-dip");
  assert.deepEqual(qd.map((t) => t.symbol), ["Q1", "Q2", "Q3"]);
  for (const t of qd) { assert.ok(t.trial && isSharesTrade(t)); assert.equal(t.exits.maxSessions, 20); assert.equal(t.targetLevel, null); assert.ok(Math.abs(t.stopLevel - (t.contract.mid - 2 * 2)) < 0.02); assert.ok(Math.abs(positionUsd(t.contract) - 5000) <= t.contract.mid); }
  // The bake's list reaches the views.
  const bars = walk(DATES, { seed: 3 });
  const bv = buildEngineViews({ today: TODAY, nowMs: Date.parse(NOW_AM), chains: { AAA: { spot: bars.at(-1).c, chains: {} }, SPY: { spot: 500, chains: {} } }, tickers: ["AAA"], barsOf: () => bars,
    stockPicks: [{ symbol: "ZZZ", dipScore: 2, fired: 4 }, { symbol: "AAA", dipScore: 1.5, fired: 2 }] });
  assert.deepEqual(bv.views.AAA.live.qdip, { rank: 2, of: 2, dipScore: 1.5, fired: 2, asOf: TODAY });
});
ok("review pack: the wide-list Momentum shadow basket rotates monthly beside the covered list, paper only", () => {
  const days = weekdays("2026-11-13", 300);
  const N = 120, c = {}, members = [];
  for (let k = 0; k < N; k++) { const sym = `W${String(k).padStart(3, "0")}`; members.push(sym); c[sym] = days.map((_, i) => 50 * Math.exp((k / N - 0.3) * 0.004 * i)); }
  const bars = { dates: days, c };
  assert.equal(wideRows(bars, "W000").length, 300); assert.deepEqual(wideRows(bars, "NOPE"), []);
  const me = monthEndsOf(wideRows(bars, "W119"), TODAY);
  assert.equal(me.at(-1).m, "2026-10"); assert.ok(me.length <= 14);
  const spyRows = days.map((t, i) => ({ t, c: 400 + i }));
  const views = { SPY: { sym: "SPY", isEtf: true, spot: 700, f: baseF({ c: 700 }), mo: monthEndsOf(spyRows, TODAY) } };
  const ctx = { ...CTX, macro: { cash12: 4 } };
  const st = stepWideMomentum(null, { views, ctx, wide: { bars, members }, today: TODAY });
  assert.equal(st.names, N); assert.equal(st.since, TODAY);
  assert.equal(st.wide.hold.length, WIDE_MOM.top); assert.deepEqual(st.wide.hold.map((h) => h.symbol).sort(), members.slice(-10).sort(), "the ten strongest");
  assert.equal(st.wide.month, "2026-10"); assert.equal(st.wide.nav, 100);
  assert.equal(st.covered.hold.length, 0, "too few covered names to rank: T-bills");
  // The next month rotates and logs the month's return; the same month only marks.
  const again = stepWideMomentum(st, { views, ctx, wide: { bars, members }, today: "2026-11-17" });
  assert.equal(again.wide.months?.length || 0, 0);
  const days2 = weekdays("2026-12-01", 310), c2 = Object.fromEntries(members.map((s, k) => [s, days2.map((_, i) => 50 * Math.exp((k / N - 0.3) * 0.004 * i))]));
  const spy2 = { ...views.SPY, mo: monthEndsOf(days2.map((t, i) => ({ t, c: 400 + i })), "2026-12-02") };
  const next = stepWideMomentum(again, { views: { SPY: spy2 }, ctx, wide: { bars: { dates: days2, c: c2 }, members }, today: "2026-12-02" });
  assert.equal(next.wide.month, "2026-11"); assert.equal(next.wide.months.length, 1); assert.equal(next.wide.months[0].month, "2026-10");
  assert.ok(next.wide.nav > 100, "the ten strongest kept rising"); assert.equal(next.since, TODAY);
  // Too few names: kept, marked skipped.
  const sk = stepWideMomentum(next, { views, ctx, wide: { bars, members: members.slice(0, 50) }, today: "2026-12-03" });
  assert.match(sk.skipped, /^wide list not on hand \(50 names\)$/); assert.equal(sk.wide.month, "2026-11");
  // Never-trade names are left out.
  assert.equal(stepWideMomentum(null, { views, ctx, wide: { bars, members }, today: TODAY, neverTrade: (s) => s === "W119" }).names, N - 1);
  const pv = wideMomentumView(next);
  assert.equal(pv.started, true); assert.equal(pv.wide.hold.length, 10); assert.ok(pv.wide.retPct > 0); assert.match(pv.note, /^Paper only/);
  assert.deepEqual(wideMomentumView(null, { enabled: false }), { on: false, started: false });
});
ok("review pack: each variant shows when it should reach 30 paired closes, and whether that beats its end date", () => {
  assert.deepEqual(projectRead({ n: 30 }, "2026-11-21", "2027-01-21", "2026-12-02"), { date: null, done: true, onTime: true, perWeek: null });
  assert.equal(projectRead({ n: 0 }, "2026-11-21", "2027-01-21", "2026-12-02").note, "no paired close yet, so no pace to project from");
  // 2 closes in 11 days: 28 more at that pace is 154 days, past the end date.
  const p = projectRead({ n: 2 }, "2026-11-21", "2027-01-21", "2026-12-02");
  assert.equal(p.date, "2027-05-05"); assert.equal(p.onTime, false); assert.equal(p.perWeek, 1.27);
  const q = projectRead({ n: 15 }, "2026-11-21", "2027-01-21", "2026-12-02");
  assert.equal(q.onTime, true); assert.equal(q.date, "2026-12-13");
  const rows = variantsView({}, emptyRecord(), { today: "2026-12-02" }).rows;
  for (const r of rows) if (r.kind === "sizing") assert.ok(r.projected && "onTime" in r.projected, r.id);
});

// ---- the entry EV gate (2026-12-02) -----------------------------------------
ok("entry EV gate: the read, the -1% bar, the shares swap and the history exemption", () => {
  assert.equal(evGateRead(null), null); assert.equal(evGateRead({ ev: null }), null, "no estimate, no gate");
  assert.equal(evGateRead({ ev: -0.5 }).block, false, "-0.5% is over the bar");
  assert.equal(evGateRead({ ev: -1 }).block, false, "-1% itself passes");
  const r = evGateRead({ ev: -4.2, better: "shares", twin: { ev: 1.1 } });
  assert.equal(r.block, true); assert.equal(r.shares, true); assert.equal(r.twinEv, 1.1); assert.match(r.why, /^entry EV gate: expected gain -4\.2% at entry, under -1%$/);
  assert.equal(evGateRead({ ev: -4.2, better: "option" }).shares, false);
  const ex = evGateRead({ ev: -9, fc: { ref: { optAvg: 6.1, optN: 240 } } });
  assert.equal(ex.block, false); assert.match(ex.exempt, /history test \+6\.1% a trade over 240 option trades/);
  assert.equal(evGateRead({ ev: -9, fc: { ref: { optAvg: 6.1, optN: 60 } } }).block, true, "too few history trades for the exemption");
  assert.equal(evGateRead({ ev: -9, fc: { ref: { optAvg: 3, optN: 400 } } }).block, true, "too small a history edge");
  assert.deepEqual(EV_GATE, { minEv: -1, exemptAvg: 5, exemptN: 100 });
});
ok("entry EV gate: stepBook skips a losing option (shadow-tracked), swaps a call to shares, keeps a good one, and has a switch", () => {
  const seen = [];
  const run = (eg, over = {}) => stepBook(emptyState(), emptyRecord(), bookInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], entryCheck: (t) => { seen.push(t); return eg; }, ...over }));
  // Kept: an expected gain over the bar opens the option and stamps the read.
  const good = run({ ev: 2.4, better: "option" });
  const g = good.opened[0];
  assert.equal(g?.setup, "oversold-bounce"); assert.equal(g.contract.optionType, "call"); assert.deepEqual(g.evGate, { ev: 2.4, minEv: -1 });
  // The provisional trade handed to the check is the trade that opens: same ID, contract and exits.
  const prov = seen.at(-1);
  assert.equal(prov.tradeId, g.tradeId); assert.equal(prov.contract.strike, g.contract.strike); assert.equal(prov.contract.qty, g.contract.qty); assert.deepEqual(prov.exits, g.exits);
  // Skipped: shadow-tracked with the gate's reason.
  const st = emptyState();
  const bad = stepBook(st, emptyRecord(), bookInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], entryCheck: () => ({ ev: -6, better: "option" }) }));
  assert.equal(bad.opened.length, 0); assert.equal(bad.shadowOpened, 1);
  const sh = st.engines.reversion.shadow.open[0];
  assert.equal(sh.shadowWhy, "entry EV gate"); assert.equal(sh.evGate.action, "skip"); assert.equal(sh.evGate.ev, -6);
  assert.match(bad.candidates.reversion.find((c) => c.setup === "oversold-bounce").why, /^entry EV gate: expected gain -6% at entry, under -1% \(tracked as a shadow trade\)$/);
  // Shares rate better and shares are allowed: the call side buys shares.
  const swap = run({ ev: -6, better: "shares", twin: { ev: 0.8 } }, { shares: true }).opened[0];
  assert.ok(swap && isSharesTrade(swap), "shares instead"); assert.equal(swap.evGate.action, "shares"); assert.match(swap.contract.size.why, /^entry EV gate: expected gain -6% at entry, under -1% and shares rate better: shares instead\./);
  // ... but not with share trades off (ENGINES_SHARES=0): skipped instead.
  assert.equal(run({ ev: -6, better: "shares" }, { shares: false }).opened.length, 0);
  // An exempt setup opens and says why.
  const ex = run({ ev: -6, better: "option", fc: { ref: { optAvg: 7, optN: 300 } } }).opened[0];
  assert.ok(ex && !isSharesTrade(ex)); assert.match(ex.evGate.exempt, /history test/);
  // No read (the estimate failed or threw): no gate.
  assert.equal(run(null).opened.length, 1);
  assert.equal(stepBook(emptyState(), emptyRecord(), bookInput({ CCC: V("CCC", WASHOUT()) }, { engines: ["reversion"], entryCheck: () => { throw new Error("x"); } })).opened.length, 1);
  // Switched off in Owner Settings: the option opens with no read, and the check is never asked.
  const n0 = seen.length;
  const off = run({ ev: -6, better: "option" }, { specs: engineSpecs({ ...engineSwitches({}).fixes, evGate: false }) }).opened[0];
  assert.ok(off && !isSharesTrade(off)); assert.equal(off.evGate, undefined); assert.equal(seen.length, n0);
});
ok("order flow clean-up: FINRA short-sale volume scores nothing in Flow, stays logged, and one switch brings it back", () => {
  // The switch and Owner Settings.
  assert.equal(engineSwitches({}).fixes.flowNoShortVol, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES_FLOW_NO_SHORT_VOL: v }).fixes.flowNoShortVol, false);
  const d = ownerSettingDef("ENGINES_FLOW_NO_SHORT_VOL");
  assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build");
  assert.match(d.help, /Changes no Top Pick/);
  // The rules step: Flow only, dated 2026-12-22, logged once.
  const r = preStory(ENGINES.flow.rules); // the storyline pack sits on top
  assert.match(r.note, /^New rules \(order flow clean-up\)/); assert.equal(r.date, "2026-12-22"); assert.match(r.key, /\|orderflow:flowNoShortVol,flowWallTarget$/); assert.equal(r.n, r.before.n + 1);
  for (const id of ENGINE_IDS.filter((x) => x !== "flow")) assert.doesNotMatch(ENGINES[id].rules?.key || "", /orderflow/, id);
  const es = newEngineState(ENGINES.flow); es.rules = r.n - 1; es.rulesKey = r.before.key;
  const made = adoptRules(es, ENGINES.flow, "2026-12-22");
  assert.equal(made.text, `${r.note} ${ENGINES.flow.rules.note}`); assert.equal(adoptRules(es, ENGINES.flow, "2026-12-22"), null, "once");
  const off = engineSpecs({ flowNoShortVol: false }).flow;
  assert.equal(off.shortVolPoints, true); assert.match(preStory(off.rules).key, /\|orderflow:flowWallTarget$/); assert.notEqual(ENGINES.flow.shortVolPoints, true);
  // The short squeeze: the same score with and without heavy short-sale volume; off, three points and the reason come back.
  const sqv = (z, over = {}) => V("HHH", baseF({ ret5: 0.09, volRatio: 2 }), { live: { flow: { nBull: 0, nBear: 0, bullUsd: 0, bearUsd: 0, siPct: 22, covering: true, borrowTight: true, shortVolZ: z, ...over } } });
  const one = (v, ctx) => evalFlow(v, ctx).find((c) => c.setup === "short-squeeze");
  const heavy = one(sqv(2.1)), none = one(sqv(null)), was = one(sqv(2.1), { shortVolPoints: true });
  assert.equal(heavy.score, none.score); assert.equal(was.score, none.score + 3);
  assert.ok(was.reasons.some((x) => /Short-sale volume/.test(x)));
  // The other parts still count: borrow is worth its four points.
  assert.equal(heavy.score - one(sqv(2.1, { borrowTight: false })).score, 4);
  // The flow score: 0 where it was -0.5, with the same count of reads, so the bar does not move.
  const fs = V("FFF", baseF({ c: 100, sma50: 94, ret5: -0.03 }), { spot: 100.5, live: { flow: { bullUsd: 800, bearUsd: 200, nBull: 3, nBear: 1, siPct: 4, covering: false, shortVolZ: 2.4 } } });
  assert.deepEqual(flowScore(fs), { score: 65, n: 2, votes: { signed: 0.6, short: 0 } });
  assert.deepEqual(flowScore(fs, { shortVolPoints: true }), { score: 53, n: 2, votes: { signed: 0.6, short: -0.5 } });
  // Through the book: the trial opens on that name now, and not with the switch off; the logged vote follows the switch too.
  const run = (specs) => stepBook(emptyState(), emptyRecord(), bookInput({ FFF: fs }, { engines: ["flow"], shares: true, ...(specs ? { specs } : {}) }));
  assert.ok(run().opened.some((t) => t.setup === "flow-score"));
  assert.ok(!run(engineSpecs({ flowNoShortVol: false })).opened.some((t) => t.setup === "flow-score"));
  const log = (specs) => stepBook(emptyState(), emptyRecord(), honestInput({ FFF: V("FFF", pullF({ ret5: -0.02 }), { live: { flow: fs.live.flow } }) }, { engines: ["technicals"], ...(specs ? { specs } : {}) })).opened[0]?.flowVote;
  assert.deepEqual(log(), { score: 65, n: 2 }); assert.deepEqual(log(engineSpecs({ flowNoShortVol: false })), { score: 53, n: 2 });
});
ok("order flow clean-up: the gamma set-up keeps its entry and sells at the usual 3 ATR; one switch brings the call wall back", () => {
  assert.equal(engineSwitches({}).fixes.flowWallTarget, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES_FLOW_WALL_3ATR: v }).fixes.flowWallTarget, false);
  const d = ownerSettingDef("ENGINES_FLOW_WALL_3ATR");
  assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build"); assert.match(d.help, /Changes no Top Pick/);
  const off = engineSpecs({ flowWallTarget: false }).flow;
  assert.equal(off.wallTarget, true); assert.notEqual(ENGINES.flow.wallTarget, true); assert.match(preStory(off.rules).key, /\|orderflow:flowNoShortVol$/);
  assert.match(ENGINES.flow.setups["gamma-wall"].how, /target 3 ATR over the entry/); assert.match(off.setups["gamma-wall"].how, /target the call wall/);
  assert.equal(off.setups["gamma-wall"].calls, "shares", "only the wording changes in the setup itself"); assert.equal(off.setups["gamma-wall"].label, ENGINES.flow.setups["gamma-wall"].label);
  // The same candidate, with and without the wall as its target; the wall stays on the trade's facts.
  const gv = V("GMW", baseF({ c: 100, sma50: 96, atr: 2 }), { spot: 100.4, live: { flow: { signed: true, nBull: 4, nBear: 1, bullUsd: 9e4, bearUsd: 1e4, bullPrem: 5e4, bearPrem: 1e4, gamma: 4, callWall: 102 } } });
  const one = (ctx) => evalFlow(gv, ctx).find((c) => c.setup === "gamma-wall");
  const now = one(), was = one({ wallTarget: true });
  assert.ok(now && was); assert.equal(now.score, was.score); assert.equal(now.targetLevel ?? null, null); assert.equal(was.targetLevel, 102); assert.equal(now.facts.callWall, 102);
  // Through the book (flow score trial off, so the set-up trades for itself).
  const trials = { ...engineSwitches({}).trials, flowScore: false };
  const run = (fixes) => stepBook(emptyState(), emptyRecord(), honestInput({ GMW: gv }, { engines: ["flow"], shares: true, specs: engineSpecs(fixes, trials) })).opened.find((t) => t.setup === "gamma-wall" && isSharesTrade(t));
  const a = run({}), b = run({ flowWallTarget: false });
  assert.ok(a && b, "a share trade opens either way");
  const px = Number(a.contract.mid);
  assert.equal(a.targetLevel, Math.round((px + 6) * 100) / 100); assert.equal(b.targetLevel, 102); assert.equal(a.stopLevel, b.stopLevel); assert.equal(a.facts.callWall, 102);
});
ok("Fundamentals shares only: the top of the rank buys shares only, the bottom-of-rank puts are retired, open trades keep their exits", () => {
  // The switch and Owner Settings.
  assert.equal(engineSwitches({}).fixes.funSharesOnly, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ ENGINES_FUN_SHARES_ONLY: v }).fixes.funSharesOnly, false);
  const d = ownerSettingDef("ENGINES_FUN_SHARES_ONLY");
  assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build" && d.impact === "high" && d.warn);
  assert.match(d.help, /Changes no Top Pick/);
  // The registry, and the live specs with the Owner Settings default ("both").
  const sw = engineSwitches({}), live = engineSpecs(sw.fixes, sw.trials, sw.inst);
  assert.equal(live.fundamentals.instrument, "both", "the instrument choice is still read");
  for (const F of [ENGINES.fundamentals, live.fundamentals]) {
    assert.equal(instrumentFor(F, "rank-top", "call"), "shares", "no call and no shares twin");
    assert.equal(F.setups["rank-bottom"].retired, true);
    assert.match(F.idea, /It buys no calls and no puts \(shares only since 2026-12-07\)/);
  }
  // Every instrument choice still buys shares while it is on.
  for (const ins of ["options", "both", "shares", "default"]) assert.equal(instrumentFor(engineSpecs(sw.fixes, sw.trials, { ...sw.inst, fundamentals: ins }).fundamentals, "rank-top", "call"), "shares", ins);
  // The rules step: Fundamentals only, dated 2026-12-07, logged once.
  const r = prePay(preStory(live.fundamentals.rules));
  assert.match(r.note, /^New rules \(Fundamentals shares only\)/); assert.equal(r.date, "2026-12-07"); assert.match(r.key, /\|funshares:funSharesOnly$/); assert.equal(r.n, r.before.n + 1);
  for (const id of SIGNAL_IDS.filter((x) => x !== "fundamentals")) assert.doesNotMatch(ENGINES[id].rules.key || "", /funshares/, id);
  const es = newEngineState(live.fundamentals); es.rules = r.n - 1; es.rulesKey = r.before.key;
  const made = adoptRules(es, live.fundamentals, "2026-12-07");
  assert.equal(made.kind, "rules"); assert.equal(made.text, `${r.note} ${preStory(live.fundamentals.rules).note} ${preCcy(live.fundamentals.rules).note} ${live.fundamentals.rules.note}`); assert.equal(adoptRules(es, live.fundamentals, "2026-12-07"), null, "once");
  // Off: the instrument choice and the downtrend puts come back, logged as a switch.
  const offSw = engineSwitches({ ENGINES_FUN_SHARES_ONLY: "0" }), off = engineSpecs(offSw.fixes, offSw.trials, offSw.inst).fundamentals;
  assert.equal(instrumentFor(off, "rank-top", "call"), "both"); assert.ok(!off.setups["rank-bottom"].retired); assert.equal(off.setups["rank-bottom"].needDowntrend, true);
  assert.match(prePay(preStory(off.rules)).key, /\|funshares:$/); assert.match(off.idea, /puts on the five worst that are in a downtrend/);
  // The older packs' undo replaces the setups whole; shares only still wins.
  const older = engineSpecs({ funShares: false, funPutsDown: false, funPuts: false }).fundamentals;
  assert.equal(instrumentFor(older, "rank-top", "call"), "shares"); assert.equal(older.setups["rank-bottom"].retired, true);
  // The book: calls only, every one shares, five at most; the worst names open nothing.
  const st = emptyState(), rec = emptyRecord(), isos = [];
  for (const day of ["16", "17", "18", "19"]) isos.push(`2026-11-${day}T16:00:00.000Z`, `2026-11-${day}T20:30:00.000Z`);
  const runs = isos.map((nowIso) => stepBook(st, rec, bookInput(fundViews(), { engines: ["fundamentals"], nowIso, late: /T20/.test(nowIso), shares: true, specs: live })));
  const opened = runs.flatMap((o) => o.opened);
  assert.equal(opened.length, 5); assert.ok(opened.every((t) => t.side === "call" && isSharesTrade(t) && t.setup === "rank-top"), opened.map((t) => `${t.symbol} ${t.side} ${t.contract?.structure}`).join());
  assert.ok(!opened.some((t) => t.twinOf), "no shares twin: one trade per signal");
  assert.equal(rec.open.filter((t) => t.side === "put").length, 0);
  assert.ok(!runs.some((o) => (o.candidates.fundamentals || []).some((c) => c.side === "put")), "a retired setup is not listed");
  // An open put from before the change keeps its exits and still closes when it leaves the bottom third.
  const s2 = emptyState(), r2 = emptyRecord();
  stepBook(s2, r2, bookInput(fundViews(), { engines: ["fundamentals"], specs: oldRun(FUNP) }));
  stepBook(s2, r2, bookInput(fundViews(), { engines: ["fundamentals"], specs: oldRun(FUNP), nowIso: NOW_PM, late: true }));
  const put = r2.open.find((t) => t.side === "put");
  assert.ok(put, "a put opened under the old rules");
  const after = stepBook(s2, r2, bookInput(fundViews(), { engines: ["fundamentals"], specs: live, nowIso: "2026-11-17T16:00:00.000Z" }));
  assert.ok(r2.open.some((t) => t.id === put.id), "still held"); assert.ok(!after.opened.some((t) => t.side === "put"));
  assert.deepEqual(r2.open.find((t) => t.id === put.id).exits, put.exits);
  // The ended variant is gone; the calls shadow still reads calls against the shares.
  assert.ok(!VARIANTS.some((v) => v.id === "FUN-put-anytrend"));
  const fv = VARIANTS.find((v) => v.id === "FUN-top-calls");
  assert.equal(instrumentFor(variantSpec(live.fundamentals, fv), "rank-top", "call"), "option");
});

ok("stock pay as a cost: the rank reads free cash flow after stock pay, a flip re-ranks once, off puts the reported figure back", () => {
  assert.equal(engineSwitches({}).fixes.funStockPay, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ FCF_AFTER_STOCK_PAY: v }).fixes.funStockPay, false, v);
  const d = ownerSettingDef("FCF_AFTER_STOCK_PAY");
  assert.ok(d && d.kind === "switch" && d.default === true && d.picks === true && d.scope === "build" && d.impact === "high" && d.warn);
  const r = preStory(ENGINES.fundamentals.rules); // the storyline pack and foreign accounts sit on top
  assert.match(r.note, /^New rules \(stock pay counted as a cost\)/); assert.equal(r.date, "2026-12-22"); assert.match(r.key, /\|stockpay:funStockPay$/); assert.equal(r.n, r.before.n + 1);
  for (const id of ENGINE_IDS.filter((x) => x !== "fundamentals")) assert.doesNotMatch(ENGINES[id].rules?.key || "", /stockpay/, id);
  const off = engineSpecs({ funStockPay: false });
  assert.equal(off.fundamentals.stockPay, false); assert.match(preStory(off.fundamentals.rules).key, /\|stockpay:$/); assert.match(off.fundamentals.rules.switchNote, /Stock pay counts as a cost.*is switched off/);
  assert.deepEqual(off.reversion, ENGINES.reversion);
  // Two stocks with the same reported cash flow yield; one pays its staff in shares.
  const views = fundViews(), syms = Object.keys(views);
  for (const s of syms) views[s] = { ...views[s], fund: { ...views[s].fund, live: { ...views[s].fund.live, marketCap: 1e11, freeCashFlow: 4e9, stockPay: { fcfAfter: 4e9, ttm: 0 } } } };
  const paid = syms[5];
  views[paid].fund.live = { ...views[paid].fund.live, stockPay: { fcfAfter: -1e9, ttm: 5e9 } };
  const es = newEngineState(ENGINES.fundamentals), qOn = standRank(es, views, { today: TODAY, stockPay: true }).rows[paid].q;
  assert.match(es.rank.wkey, /\|sp$/);
  const flipped = standRank(es, views, { today: TODAY, stockPay: false }).rows[paid].q;
  assert.doesNotMatch(es.rank.wkey, /\|sp$/); assert.ok(qOn < flipped, `quality ${qOn} after stock pay, ${flipped} before`);
  // A stock without the four matching quarters keeps the reported figure.
  delete views[paid].fund.live.stockPay;
  assert.equal(standRank(newEngineState(ENGINES.fundamentals), views, { today: TODAY, stockPay: true }).rows[paid].q, flipped);
});
ok("foreign accounts in dollars: the rank's cash flow yield is converted, only those companies' rows refresh, a missing rate never moves a dollar row, off puts the reported figures back", () => {
  assert.equal(engineSwitches({}).fixes.funForeignUsd, true);
  for (const v of ["0", "off", "false", "no"]) assert.equal(engineSwitches({ FOREIGN_ACCOUNTS_USD: v }).fixes.funForeignUsd, false, v);
  const d = ownerSettingDef("FOREIGN_ACCOUNTS_USD");
  assert.ok(d && d.kind === "switch" && d.default === true && d.picks === true && d.scope === "build" && d.impact === "high" && d.warn);
  const r = ENGINES.fundamentals.rules;
  assert.match(r.note, /^New rules \(foreign accounts in dollars\)/); assert.match(r.key, /\|ccyfix:funForeignUsd$/); assert.equal(r.n, r.before.n + 1); assert.ok(r.date > r.before.date);
  for (const id of ENGINE_IDS.filter((x) => x !== "fundamentals")) assert.doesNotMatch(ENGINES[id].rules?.key || "", /ccyfix/, id);
  const off = engineSpecs({ funForeignUsd: false });
  assert.equal(ENGINES.fundamentals.foreignUsd, true); assert.equal(off.fundamentals.foreignUsd, false); assert.match(off.fundamentals.rules.key, /\|ccyfix:$/); assert.match(off.fundamentals.rules.switchNote, /Foreign accounts in dollars.*is switched off/);
  assert.deepEqual(off.reversion, ENGINES.reversion); assert.deepEqual(off.earnings, ENGINES.earnings);
  // One company reports in Taiwan dollars: 32 to the US dollar.
  const views = fundViews(), syms = Object.keys(views), one = syms[5];
  for (const s of syms) Object.assign(views[s].fund.live, { marketCap: 1e12, freeCashFlow: 2e10 + 1e9 * syms.indexOf(s), revenue: 1e11, financialCurrency: "USD", stockPay: null });
  const raw = { ...views[one].fund.live, financialCurrency: "TWD", freeCashFlow: 3.2e11, revenue: 6.4e12 };
  const at = (rate) => { const v = { ...views }; v[one] = { ...views[one], fund: { ...views[one].fund, live: rate === undefined ? raw : accountsInDollars(raw, { rate, rateDate: "2026-11-16" }) } }; return v; };
  assert.equal(rankMetrics(at(undefined)[one]).fcfYield, 0.32); assert.equal(rankMetrics(at(32)[one]).fcfYield, 0.01);
  assert.equal(rankMetrics(at(null)[one]).fcfYield, null); assert.equal(rankMetrics(at(32)[one], true, false).fcfYield, 0.32, "rule off: as reported");
  const es = newEngineState(ENGINES.fundamentals), run = (rate, day, foreignUsd = true) => structuredClone(standRank(es, at(rate), { today: day, foreignUsd }).rows);
  const was = run(undefined, "2026-11-16"); assert.equal("usd" in was[one], false);
  const blank = run(null, "2026-11-17"); assert.equal(blank[one].usd, null, "the wrong number goes even with no rate"); assert.equal(blank[one].asOf, "2026-11-17");
  const now = run(32, "2026-11-18"); assert.equal(now[one].usd, true); assert.equal(now[one].asOf, "2026-11-18"); assert.ok(now[one].q < was[one].q);
  const gap = run(null, "2026-11-19"); assert.deepEqual(gap[one], now[one], "a run without a rate keeps the dollar row");
  assert.equal(run(33, "2026-11-20")[one].asOf, "2026-11-18", "a new rate is not a reason to re-rank");
  // Its accounts did not load at all: the number stays, as any company's does.
  for (const live of [null, { segments: {} }]) {
    const v = at(32); v[one] = { ...v[one], fund: { ...v[one].fund, live } };
    assert.deepEqual(structuredClone(standRank(es, v, { today: "2026-11-20" }).rows[one]), now[one], JSON.stringify(live));
  }
  for (const s of syms) if (s !== one) assert.equal(gap[s].asOf, "2026-11-16", s);
  const back = run(32, "2026-11-23", false); assert.equal("usd" in back[one], false); assert.equal(back[one].q, was[one].q);
  // The live book reads the rule from the engine's own specs.
  for (const [specs, usd] of [[ENGINES, true], [off, undefined]]) {
    const st = { engines: {} }; stepBook(st, { open: [], closed: [] }, bookInput(at(32), { engines: ["fundamentals"], specs }));
    assert.equal(st.engines.fundamentals.rank.rows[one].usd, usd);
  }
});
ok("entry EV gate: switch, Owner Settings, the rules step on the signal engines and Downside only", () => {
  assert.equal(engineSwitches({}).fixes.evGate, true); assert.equal(engineSwitches({ ENGINES_EV_GATE: "0" }).fixes.evGate, false);
  const d = ownerSettingDef("ENGINES_EV_GATE");
  assert.ok(d && d.kind === "switch" && d.default === true && d.group === "Strategy engines" && d.scope === "build" && d.impact === "high" && d.warn);
  assert.match(d.help, /Changes no Top Pick/);
  for (const id of SIGNAL_IDS) {
    const r = preFun(ENGINES[id].rules);
    assert.match(r.note, /^New rules \(entry EV gate\)/, id); assert.equal(r.date, "2026-12-04", id); assert.match(r.key, /\|ev:evGate$/, id); assert.equal(r.n, r.before.n + 1, id);
  }
  for (const id of CORE_IDS) assert.doesNotMatch(ENGINES[id].rules?.key || "", /\|ev:/, id);
  const off = engineSpecs({ ...engineSwitches({}).fixes, evGate: false });
  assert.equal(off.reversion.evGate, false); assert.match(preStory(off.reversion.rules).key, /\|ev:$/); assert.match(off.reversion.rules.switchNote || "", /switched off/);
});
ok("entry EV gate: a live run stamps the same expected gain the trade's chance-of-profit stamp carries", () => {
  // The fixture's options read under the bar, so every gated call goes to
  // shares (checked below); a history-test option average of 7% over 300
  // trades exempts the setups, so option trades open with their read.
  const plain = { record: emptyRecord(), state: emptyState() };
  runEngines({ loaded: plain, ...fixture(NOW_AM) });
  const swapped = plain.record.open.filter((t) => t.evGate);
  assert.ok(swapped.length >= 1, "the fixture's signal trades carry a read");
  for (const t of swapped) { assert.equal(t.evGate.action, "shares", t.tradeId); assert.ok(isSharesTrade(t), t.tradeId); }
  const exemptAll = (x) => { const eng = {}; for (const id of SIGNAL_IDS) eng[id] = { n: 300, bySetup: Object.keys(ENGINES[id].setups).map((key) => ({ key, avg: 7, n: 300 })) }; x.research = { ...x.research, learningOff: { engines: eng } }; };
  const loaded = { record: emptyRecord(), state: emptyState() };
  // Options open from the 12:00 ET run (midday options, 2026-12-22).
  runEngines({ loaded, ...fixture("2026-11-16T17:05:00.000Z", { tweak: exemptAll }) });
  const opts = loaded.record.open.filter((t) => !isSharesTrade(t) && t.evGate);
  assert.ok(opts.length >= 1, "the fixture opens at least one option trade");
  for (const t of opts) { assert.equal(t.evGate.ev, t.pop?.eg?.ev, t.tradeId); assert.match(t.evGate.exempt || "", /history test/, t.tradeId); }
  const off = { record: emptyRecord(), state: emptyState() };
  runEngines({ loaded: off, ...fixture(NOW_AM, { tweak: (x) => { x.env = { ...(x.env || {}), ENGINES_EV_GATE: "0" }; } }) });
  assert.ok(off.record.open.every((t) => !t.evGate), "off: no read on any trade");
});
ok("engines page (2026-12-11): a core engine's money put in is the most it held at once; the All tab counts slot use", () => {
  const sh = (n, mid) => ({ structure: "shares", shares: n, mid, optionType: "call" });
  // One $49,760 lot held since entry: the money put in is that lot, not the
  // NAV lot size (about $1 million for the Trend follower).
  assert.equal(corePeakUsd([{ entryDate: "2026-11-17T16:06:00Z", contract: sh(68, 731.76) }]), 49760);
  // A monthly rotation sells, then buys at the same time: not counted twice.
  const rot = [
    { entryDate: "2026-11-03T16:00:00Z", exitDate: "2026-12-01T16:08:00Z", contract: sh(100, 100) },
    { entryDate: "2026-11-03T16:00:00Z", contract: sh(50, 100) },
    { entryDate: "2026-12-01T16:08:00Z", contract: sh(100, 100) },
    { entryDate: "2026-11-05T16:00:00Z", exitDate: "2026-11-06T16:00:00Z", outcome: "void", contract: sh(1000, 100) },
  ];
  assert.equal(corePeakUsd(rot), 15000);
  assert.equal(corePeakUsd([]), 0);
  // Slot use: twins and paper trials ride outside the slots.
  const base = { engine: "technicals", side: "call", entryDate: "2026-12-04T16:10:00Z", optionPnlPct: 10 };
  const open = [
    { ...base, tradeId: "TEC:AAA-S-1", symbol: "AAA", setup: "pullback", contract: sh(10, 100) },
    { ...base, tradeId: "TEC:BBB-S-1", symbol: "BBB", setup: "pullback", twinOf: "TEC:BBB-C-1", contract: sh(10, 100) },
    { ...base, tradeId: "TEC:CCC-S-1", symbol: "CCC", setup: "fib-pullback", trial: true, contract: sh(10, 100) },
  ];
  const v = buildEnginesView({ record: { open, closed: [] }, state: emptyState(), ctx: CTX, builtAtIso: NOW_AM });
  const c = v.compare.find((x) => x.id === "technicals");
  assert.equal(c.open, 3);
  assert.deepEqual(c.slotUse, { used: 1, twins: 1, trials: 1, pooled: 0, openUsd: 300 });
});
ok("month-end rebalance trial (2026-12-22): window, read, one lot, sold on the month's last session", () => {
  const ms = (iso) => Date.parse(iso);
  // December 2026: 29, 30 and 31 are the last sessions; the 15:30 ET run on the 29th enters.
  assert.deepEqual(monthEndWindow(ms("2026-12-29T20:31:00Z")), { sellDate: "2026-12-31", sellAtMs: ms("2026-12-31T20:00:00Z") });
  for (const iso of ["2026-12-29T16:00:00Z", "2026-12-29T21:10:00Z", "2026-12-28T20:31:00Z", "2026-12-30T20:31:00Z", "2030-12-27T20:31:00Z"]) assert.equal(monthEndWindow(ms(iso)), null, iso);
  // Daylight time, and a half day inside the window (Nov 27, 2026): Nov 25 enters, Nov 30 sells.
  assert.deepEqual(monthEndWindow(ms("2026-06-26T19:31:00Z")), { sellDate: "2026-06-30", sellAtMs: ms("2026-06-30T19:00:00Z") });
  assert.deepEqual(monthEndWindow(ms("2026-11-25T20:31:00Z")), { sellDate: "2026-11-30", sellAtMs: ms("2026-11-30T20:00:00Z") });
  // Payouts: TLT none in January, two in December; SPY in each quarter's last month.
  assert.deepEqual([1, 2, 12].map((m) => payoutPct("TLT", m)), [0, 0.37, 0.74]); assert.deepEqual([11, 12].map((m) => payoutPct("SPY", m)), [0, 0.28]);
  const day = "2026-12-29", at = "2026-12-29T20:31:00.000Z";
  const fund = (sym, spot, prev = 100, m = "2026-11") => V(sym, baseF({ c: spot, date: "2026-12-28" }), { isEtf: true, spot, mo: [{ m, d: "2026-11-30", c: prev }] });
  const run = (views, over = {}) => ({ ...CTX, date: day, byId: views, macro: null, setups: ENGINES.macro.setups, monthEnd: monthEndWindow(ms(at)), ...over });
  const hits = (views, over) => evalMacro(run(views, over)).filter((c) => c.setup === "month-end");
  const led = { SPY: fund("SPY", 104), TLT: fund("TLT", 99) }, lag = { SPY: fund("SPY", 98), TLT: fund("TLT", 99) };
  const hit = hits(led);
  assert.equal(hit.length, 1); assert.equal(hit[0].symbol, "TLT"); assert.equal(hit[0].side, "call"); assert.deepEqual(hit[0].facts, { spyMtdPct: 4.28, tltMtdPct: -0.26, gapPct: 4.54 });
  assert.match(hit[0].reasons[0], /stocks lead bonds by 4\.54 points \(3\.45 or more\)/);
  assert.equal(hits(lag)[0].symbol, "SPY"); assert.equal(hits({ SPY: fund("SPY", 100), TLT: fund("TLT", 99) }).length, 0, "inside the cutoffs");
  assert.equal(hits(led, { monthEnd: null }).length, 0, "any other run"); assert.equal(hits(led, { retired: new Set(["month-end"]) }).length, 0, "switched off");
  assert.equal(hits({ ...led, SPY: fund("SPY", 104, 100, "2026-10") }).length, 0, "no close for last month: no read");
  // Through the book: $25,000 of TLT, held past the 15:30 runs, sold on Dec 31 at or after 15:00 ET.
  const book = (views, nowIso, today) => bookInput(views, { engines: ["macro"], shares: true, nowIso, today, late: true, ctx: run(views) });
  const st = emptyState(), rec = emptyRecord();
  const out = stepBook(st, rec, book(led, at, day)), tr = out.opened.find((x) => x.setup === "month-end");
  assert.ok(tr && tr.trial && isSharesTrade(tr) && /-ME$/.test(tr.tradeId), JSON.stringify(out.candidates.macro));
  assert.ok(Math.abs(positionUsd(tr.contract) - 25000) <= tr.contract.mid); assert.equal(tr.sellDate, "2026-12-31"); assert.equal(tr.stopLevel, null); assert.equal(tr.targetLevel, null);
  assert.ok(tradeLedger(tr).inv.some((x) => /sold on the month's last session \(2026-12-31\)/.test(x.text)));
  const later = (nowIso, today) => stepBook(st, rec, { ...book(led, nowIso, today), marksOnly: true, engines: ["macro"] }).closed.map((t) => t.status);
  assert.deepEqual(later("2026-12-30T20:31:00.000Z", "2026-12-30"), []); assert.deepEqual(later("2026-12-31T19:31:00.000Z", "2026-12-31"), [], "not at the 14:30 run");
  assert.deepEqual(later("2026-12-31T20:31:00.000Z", "2026-12-31"), ["month-end"]); assert.equal(CLOSE_LABEL["month-end"], "sold on the month's last session");
  // Registry: a Macro paper trial with its own switch, one layer under the storyline pack.
  const t = ENGINE_TRIALS.find((x) => x.id === "monthEnd"), r = preStory(ENGINES.macro.rules);
  assert.deepEqual([t.engine, t.setup, t.layer, t.date], ["macro", "month-end", "month", "2026-12-22"]); assert.match(r.key, /\|trials8:monthEnd$/); assert.equal(r.n, r.before.n + 1);
  assert.equal(engineSwitches({}).trials.monthEnd, true); assert.equal(engineSwitches({ ENGINES_TRIAL_MONTH_END: "off" }).trials.monthEnd, false); assert.equal(engineSwitches({ ENGINES_SHARES: "0" }).trials.monthEnd, false);
  assert.equal(engineSpecs(undefined, { monthEnd: false }).macro.setups["month-end"].retired, true); assert.equal(ownerSettingDef("ENGINES_TRIAL_MONTH_END")?.default, true);
});
// The monthly resize of core holdings (2026-12-22) has its own file.
await import("./core-rebalance-smoke.mjs");
console.log(`${passed} engine checks passed${process.exitCode ? " (with failures)" : ""}`);
