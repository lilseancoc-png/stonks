// Strategy engines: the bake hooks. The build calls three things here:
//   loadEngineFiles()   before the data/ wipe (record, state, page file);
//   runEngines()        at the 11:00 and 15:30 ET Top Picks runs, right after
//                       the flagship record is written: mark and close, learn,
//                       open new trades, and build the page file;
//   carryEngineFiles()  on every other bake (the three files are re-written
//                       exactly as they were read).
// The engines act only at the two decision runs because that is when the
// Webull paper mirror is pinged, so the record and the paper account move
// together.
//
// What each engine is fed (nothing here is fetched: every input is something
// the build already holds in memory):
//   Technicals     confirmed daily bars (open, high, low, close, volume)
//   Reversion      the same bars, plus report dates (it stands aside near one)
//   Macro          FRED yields, financial conditions, dollar, fed funds, CPI,
//                  unemployment; the VIX curve from the overnight sweep; Fed,
//                  CPI and jobs dates; fund bars and chains
//   Earnings       the stored report list (dates, sessions, EPS, surprise,
//                  guidance, implied move), reactions and run-ins from bars,
//                  the IV band (no run-in trade into very rich options)
//   Fundamentals   EPS growth and beat record from the report list, estimate
//                  revisions, margins, cash flow, debt, forward P/E against
//                  the sector group, analyst targets
//   Flow           signed unusual flow (bought vs sold, delta dollars), the 7-day flow
//                  balance, OI walls and gamma score, short interest, FINRA
//                  short-sale volume, borrow, the hourly volume read
//   Trend follower month-end closes of SPY, QQQ and TLT, and the fed funds
//                  rate (the T-bill return)
//   Momentum       month-end closes of every covered stock, SPY's 10-month
//                  average, TLT and the fed funds rate
//   Allocator      every finished signal-engine trade (real and shadow) by
//                  market type, plus the history test's record as a prior
// and every engine gets the option chain (its own expiry window and delta),
// the Regime Lab market type and the macro backdrop tags on each trade.
//
// No AI call, no network. The files are Owner-only (lib/premium-keys.mjs).

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { REVIEW, TWIN, ENGINES, ENGINE_IDS, SIGNAL_IDS, CLOSE_ENTRY_SETUPS, ENGINES_VERSION, RECORD_KEY, STATE_KEY, VIEW_KEY, ENGINES_START, FLAGSHIP, BOOK, MACRO_ETFS, CLOSE_LABEL, ENGINE_FIXES, ENGINE_TRIALS, SIZE_WEIGHTS, engineSwitches, engineSpecs, engineName, isSharesTrade, contractFor, optionExitsFor, optTimeOnly, LEAD_ENGINES } from "./config.mjs";
import { precompute, featAt, barDate, monthEnds, addCheckReads } from "./features.mjs";
import { buildMacro, fearReading } from "./macro.mjs";
import { prepareReports, earnView, fundCore } from "./earn.mjs";
import { disputedReport, lastReportDate } from "../report-dates.mjs";
import { stepBook, emptyRecord, emptyState } from "./book.mjs";
import { pickContract, quoteContract, contractKey, positionUsd, heldUsd, heldHalfOn, contractsOf, expiryExitDate } from "./contracts.mjs";
import { stampOpposites, oppositeScoreboard, oppositeTagEnabled } from "./opposite.mjs";
import { gateScoreboard } from "./gate-shadow.mjs";
import { runInRereadOn } from "./report-reread.mjs";
import { gammaWallCheck } from "./gamma-wall-check.mjs";
import { FUNDS_IN_A_SECTOR } from "../option-stock-volume.mjs";
import { marketRiskTagCounts } from "../market-risk-stamp.mjs";
import { historyStamp, historyTagCounts, historyTagsEnabled } from "../history-standing.mjs";
import { engineTradePop, stampPopResults, popRows, buildPopCheck, tradePopEnabled, compactPop } from "../trade-pop.mjs";
import { engineStats, summarize, maxDrawdown, tradeUsd, flatTradeUsd } from "./record.mjs";
import { coreView, sliceOf, weeklyOn } from "./core.mjs";
import { allocPrior, allocView, allocBook } from "./allocator.mjs";
import { learnView } from "./learn.mjs";
import { cardView } from "./rule-cards.mjs";
import { HEDGE, auxView } from "./hedge.mjs";
import { rankView } from "./rank.mjs";
import { brakePrior, brakeSeed, brakeView } from "./brake.mjs";
import { buildScorecard } from "./scorecard.mjs";
import { judgeVariants, runVariants, variantsView } from "./variants.mjs";
import { PASS_RULE } from "../pass-rule.mjs";
import { straddleRows, STRADDLE } from "./straddle.mjs";
import { stepWideMomentum, wideMomentumView } from "./wide-momentum.mjs";
import { fearRead } from "./signals.mjs";
import { isNeverTrade } from "../never-trade.mjs";
import { runBacktest, publicResult, WINDOWS } from "./backtest.mjs";
import { navSizingOn, navRiskScale, navFallback, chooseNav, stepFactors, navPlan, navSpecs, navSizing, navView } from "./nav-sizing.mjs";
import { IV_RICHNESS } from "../iv-richness.mjs";
import { etClock, sessionForDate, optionMorning, nextTradingDate } from "../us-equity-calendar.mjs";
import { monthEndWindow } from "./month-end.mjs";
import { tradingSessionAt } from "../extended-hours.mjs";
import { pickTradeId } from "../pick-trade-text.mjs";
import { storyMovesOn } from "../story-move.mjs";

export { RECORD_KEY as ENGINES_RECORD_KEY, STATE_KEY as ENGINES_STATE_KEY, VIEW_KEY as ENGINES_VIEW_KEY };
export const ENGINES_RESEARCH_PATH = "research/engines/results/latest.json";
// The 2026-11-20 scorecard review on real option prices (aggregates only):
// the scorecard's history reference and the loser brake's prior.
export const ENGINES_SCORECARD_PATH = "research/engines/scorecard/latest.json";
// The Allocator's starting record on real option prices (2026-11-23,
// scripts/engines-alloc-prior.mjs: the history test's every-setup run with
// options priced on Cboe implied volatility). When present it replaces the
// main history run's modeled-price `allocPrior`.
export const ENGINES_ALLOC_PRIOR_PATH = "research/engines/allocator/latest.json";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const num = (x) => (x == null || x === "" ? null : fin(Number(x)) ? Number(x) : null);
const firstLine = (err) => String(err?.message || err).split("\n")[0];
const DAY = 86400000;

export const enginesEnabled = (env = process.env) => engineSwitches(env).mode !== "off";

// A change to what the engines read, not to their own rules: one dated line in
// the change list for every engine it reaches, so results before and after can
// be read apart. No rules number moves. Logged once, and again when its switch
// changes. 2026-12-22: the news read behind the event gate.
export function inputNotes(state, specs, env = process.env) {
  const on = storyMovesOn(env), was = state.inputNotes?.storyMove;
  if (was === on || (was == null && !on)) return [];
  state.inputNotes = { ...(state.inputNotes || {}), storyMove: on };
  const text = on
    ? "The news behind the event gate is read more strictly: charges, late reports and \"could be material\" losses count as high impact, a pay filing is no longer read as a resignation, and news counts as priced in by the stock's own move after the market and its group since the story began (was: the move after SPY since each headline)."
    : "Owner Settings: the event gate is back to judging \"priced in\" by the stock's move after SPY.";
  return Object.entries(specs).filter(([, x]) => !x.core && x.eventGate !== false).map(([engine]) => ({ engine, kind: "input", text }));
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------
const validRecord = (d) => !!d && typeof d === "object" && Array.isArray(d.open) && Array.isArray(d.closed);
const validState = (d) => !!d && typeof d === "object" && !!d.engines && typeof d.engines === "object";

async function readBody(dataDir, key) {
  try { return { body: await readFile(resolve(dataDir, key), "utf8") }; } catch (err) {
    return err?.code === "ENOENT" ? { missing: true } : { error: firstLine(err) };
  }
}

// A missing file is a fresh start. A file that is there but cannot be read or
// parsed sets `skip`: the engines do nothing this build and the stored copy
// is left alone (an empty record must never replace a real one).
export async function loadEngineFiles(dataDir) {
  const out = { record: null, state: null, raw: {}, fresh: false, skip: false, error: null, partial: null };
  const parts = [[RECORD_KEY, "record", validRecord, emptyRecord], [STATE_KEY, "state", validState, emptyState]];
  for (const [key, name, valid, empty] of parts) {
    const r = await readBody(dataDir, key);
    if (r.missing) { out[name] = empty(); if (name === "record") out.fresh = true; continue; }
    if (r.error) { out.skip = true; out.error = `${key}: ${r.error}`; continue; }
    let doc = null;
    try { doc = JSON.parse(r.body); } catch { doc = null; }
    if (!valid(doc)) { out.skip = true; out.error = `${key} does not parse as engine ${name}`; continue; }
    out[name] = doc; out.raw[key] = r.body;
  }
  // One file present without the other (a part-written run, or a file removed
  // by hand): carry on with a fresh copy of the missing one rather than freeze.
  // "Already holds this name" still stops a duplicate of any open trade.
  if (!out.skip && !!out.raw[RECORD_KEY] !== !!out.raw[STATE_KEY]) out.partial = out.raw[RECORD_KEY] ? `${STATE_KEY} was missing: learning state starts over` : `${RECORD_KEY} was missing: the record starts over`;
  const v = await readBody(dataDir, VIEW_KEY);
  if (v.body) out.raw[VIEW_KEY] = v.body;
  if (out.skip) { out.record = null; out.state = null; }
  return out;
}

// Re-write the files exactly as they were read (bakes that are not decision
// runs, and decision runs where the engines could not run).
export async function carryEngineFiles(dataDir, loaded) {
  let n = 0;
  for (const key of [RECORD_KEY, STATE_KEY, VIEW_KEY]) {
    const body = loaded?.raw?.[key];
    if (typeof body === "string" && body.length) { await writeFile(resolve(dataDir, key), body, "utf8"); n++; }
  }
  return n;
}

export async function writeEngineFiles(dataDir, { record, state, view }) {
  const bodies = { [RECORD_KEY]: JSON.stringify(record), [STATE_KEY]: JSON.stringify(state), ...(view ? { [VIEW_KEY]: JSON.stringify(view) } : {}) };
  // The record goes last: if a write fails part-way, the next build still
  // reads the previous record from the store with a state that is at worst
  // one run ahead (extra "seen" signals), never a record ahead of its state.
  // A null view (an extended-hours pass whose stored page file would not
  // parse) leaves the page file as it is for the next build to rewrite.
  for (const key of [STATE_KEY, VIEW_KEY, RECORD_KEY]) if (bodies[key] != null) await writeFile(resolve(dataDir, key), bodies[key], "utf8");
  return { recordBytes: bodies[RECORD_KEY].length, stateBytes: bodies[STATE_KEY].length, viewBytes: bodies[VIEW_KEY]?.length ?? 0 };
}

// The real-price prior file, in the shape the Allocator reads
// (`allocPrior(research)`), or null when it is missing or malformed.
// Each row must be { "*": [n, sum], cell: [n, sum], ... } with finite
// numbers; a row that is not is dropped, so a bad cell can't turn a size into
// NaN.
const priorCellOk = (x) => Array.isArray(x) && x.length >= 2 && Number.isInteger(x[0]) && x[0] >= 0 && fin(x[1]);
export function realAllocPrior(doc) {
  const raw = doc?.rows;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rows = {};
  for (const [key, row] of Object.entries(raw)) {
    if (key.split("|").length !== 4 || !row || typeof row !== "object" || !priorCellOk(row["*"])) continue;
    if (Object.values(row).every(priorCellOk)) rows[key] = row;
  }
  if (!Object.keys(rows).length) return null;
  return { from: doc.from || null, to: doc.to || null, n: Number.isFinite(doc.n) ? doc.n : null, rows, pricing: "real", generatedAt: doc.generatedAt || null };
}

export async function loadEnginesResearch(root) {
  try {
    const doc = JSON.parse(await readFile(resolve(root, ENGINES_RESEARCH_PATH), "utf8"));
    if (!(doc && typeof doc === "object" && doc.learningOn)) return null;
    try { const sc = JSON.parse(await readFile(resolve(root, ENGINES_SCORECARD_PATH), "utf8")); if (sc && typeof sc === "object" && Array.isArray(sc.sleeves)) doc.scorecard = sc; } catch { /* no scorecard file: no brake prior, no history reference */ }
    try { const ap = realAllocPrior(JSON.parse(await readFile(resolve(root, ENGINES_ALLOC_PRIOR_PATH), "utf8"))); if (ap) doc.allocPrior = ap; } catch { /* no file: the modeled-price prior stays */ }
    return doc;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Views: what each engine sees for one name
// ---------------------------------------------------------------------------
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Confirmed bars only: nothing dated today or later (a decision during the
// session reads through the prior close, exactly like the history test).
// `throughToday`: the after-close run's close view, today's finished bar too.
function confirmedBars(bars, today, throughToday = false) {
  if (!Array.isArray(bars)) return [];
  const out = [];
  for (const b of bars) { const d = barDate(b?.t ?? b?.date); if (d && (d < today || (throughToday && d === today))) out.push({ t: d, o: num(b.o), h: num(b.h), l: num(b.l), c: num(b.c), v: num(b.v) }); }
  return out;
}

// The Flow engine's read of one name. Since 2026-11-16 the flow numbers are
// signed (lib/flow-direction.mjs, attached as data.signedFlow by the grade's
// scoreAllTickers): bull = calls bought or puts sold, bear = calls sold or puts
// bought, today's prints in delta dollars plus their premium. With
// FLOW_SIGNED=0 (data.flowPersist not marked signed) it keeps the older
// ask-side call vs put premium, put in the same shape.
function flowRead(sym, data, { unusual, crowdRow, nowMs }) {
  const sf = data?.signedFlow || null;
  const signedOn = !!(unusual && (data?.flowPersist?.signed || (sf && data?.flowPersist == null)));
  let flowNums;
  if (signedOn) {
    const t = sf?.today || {};
    flowNums = {
      signed: true, nBull: t.nBull || 0, nBear: t.nBear || 0,
      bullUsd: t.bullUsd || 0, bearUsd: t.bearUsd || 0, bullPrem: t.bullPrem || 0, bearPrem: t.bearPrem || 0,
    };
  } else {
    const uRow = Array.isArray(unusual?.tickers) ? unusual.tickers.find((t) => t?.symbol === sym) : null;
    const tape = Array.isArray(uRow?.contracts) ? uRow.contracts.filter((c) => c && c.flagged !== false && ["ask", "abv"].includes(c.tape)) : [];
    const sum = (side) => tape.filter((c) => c.side === side).reduce((a, c) => a + (num(c.premium) || 0), 0);
    flowNums = {
      signed: false, nBull: tape.filter((c) => c.side === "call").length, nBear: tape.filter((c) => c.side === "put").length,
      bullUsd: sum("call"), bearUsd: sum("put"), bullPrem: sum("call"), bearPrem: sum("put"),
    };
  }
  const f = data?.fundamentals || {}, si = f.shortInterest || null;
  const settle = si?.settlementDate || f.dateShortInterest || null;
  const settleMs = settle ? Date.parse(String(settle).slice(0, 10) + "T12:00:00Z") : NaN;
  // A snapshot older than 45 days is not read; one with no date is taken as is.
  const siCurrent = fin(settleMs) ? nowMs - settleMs <= 45 * DAY : true;
  const sNow = num(si?.sharesShort) ?? num(f.sharesShort), sPrev = num(si?.priorSharesShort) ?? num(f.sharesShortPriorMonth);
  const oi = data?.oiTrackerRow || null;
  const fee = num(crowdRow?.borrowFeePct);
  // The call volume surge trial (2026-11-20): today's flagged contracts 7+
  // days out, read side by call or put only (most prints have no readable
  // bought or sold side). Premium is the contract's traded premium so far today.
  const uRowAll = Array.isArray(unusual?.tickers) ? unusual.tickers.find((t) => t?.symbol === sym) : null;
  const flagged = Array.isArray(uRowAll?.contracts) ? uRowAll.contracts.filter((c) => c && c.flagged !== false && num(c.dte) >= SURGE_MIN_DTE && num(c.premium) > 0) : [];
  const surgePrem = (side) => flagged.filter((c) => c.side === side).reduce((a, c) => a + num(c.premium), 0);
  const surge = flagged.length ? { n: flagged.length, nCall: flagged.filter((c) => c.side === "call").length, callPrem: Math.round(surgePrem("call")), putPrem: Math.round(surgePrem("put")) } : null;
  return {
    hasUnusual: !!unusual, ...flowNums, surge,
    persist: num(data?.flowPersist?.balance),
    gamma: num(oi?.score), callWall: num(oi?.callWall?.strike),
    siPct: siCurrent ? num(si?.percentFloat) ?? num(f.shortPercentOfFloat) : null,
    covering: siCurrent && sNow != null && sPrev > 0 && sNow < sPrev * 0.95,
    rvol: num(data?.hourlyVolume?.volRatio) ?? num(data?.technicals?.volume?.rvol),
    borrowTight: fee != null && fee >= 8, shortVolZ: num(crowdRow?.shortZ20),
  };
}

const SURGE_MIN_DTE = 7;

// How readable today's option prints are for the Flow engine (2026-11-20):
// its own setups count only prints whose bought or sold side can be read,
// and the hourly scan cannot read a side when the last trade is more than 15
// minutes older than the scan (`tapeStale`). Counts only, for the page.
export function flowHealth(unusual, chains = {}) {
  if (!unusual) return { scan: null, prints: 0, readable: 0, stale: 0, noTape: 0, signedNames: 0 };
  const all = (Array.isArray(unusual.tickers) ? unusual.tickers : []).flatMap((t) => (Array.isArray(t?.contracts) ? t.contracts : []).filter((c) => c && c.flagged !== false));
  const readable = all.filter((c) => !c.tapeStale && ["ask", "abv", "bid", "blw"].includes(c.tape)).length;
  const stale = all.filter((c) => c.tapeStale).length;
  const signedNames = Object.values(chains || {}).filter((d) => d?.signedFlow?.today && ((d.signedFlow.today.nBull || 0) + (d.signedFlow.today.nBear || 0)) > 0).length;
  return { scan: unusual.scannedAt || null, prints: all.length, readable, stale, noTape: all.length - readable - stale, signedNames };
}

// input: { today, nowMs, chains, tickers, isEtf(sym), barsOf(sym), earningsStore,
//          groupOf(sym), unusual, crowdRollup, webullFlow, policyNews }
// webullFlow: { SYM: { wfl, wft, wfl5 } } (lib/webull-data/flow.mjs
// flowShadowRows, sessions before today only); policyNews: { SYM: { frn,
// nvr, ntn } } (lib/policy-news policyNewsShadow rows). Both optional; the
// Flow big-order trial reads the first, Reversion's news tag the second.
export function buildEngineViews(input) {
  const { today, nowMs, chains = {}, tickers = [], isEtf = () => false, barsOf, earningsStore = null, groupOf = () => null, unusual = null, crowdRollup = null, earningsBackup = null, brokerEarnings = null, reportDates = null, brokerIv = null, webullFlow = null, policyNews = null, newsEvents = null, credit = null, unlocks = null, storylines = null, dataGuard = null, stockPicks = null } = input;
  const universe = [...new Set([...tickers, ...MACRO_ETFS])];
  // The quality-dip paper trial (strategy review pack, 2026-12-02): each
  // name's place on this run's Stock picks list (quality on a dip).
  const qdipList = Array.isArray(stockPicks) ? stockPicks.filter((c) => c?.symbol) : [];
  const qdipOf = new Map(qdipList.map((c, i) => [c.symbol, { rank: i + 1, of: qdipList.length, dipScore: num(c.dipScore), fired: num(c.fired), asOf: today }]));
  const crowd = new Map((Array.isArray(crowdRollup) ? crowdRollup : []).map((r) => [r?.symbol, r]));
  const views = {}, P = {}, health = { universe: universe.length, views: 0, noChain: [], thinBars: [], staleBars: [], earnBackup: [], earnTasty: [], earnDisputed: [], tastyIv: [], flow: flowHealth(unusual, chains), webullFlowNames: webullFlow ? Object.keys(webullFlow).length : 0, badInput: [] };
  // Automatic data checks (lib/data-checks.mjs, 2026-11-24): the feeds the
  // bake took away from this run because they failed a check, and the names
  // whose price bars were not believable (left out of new entries this run,
  // like a name with out-of-date bars).
  const guardNames = dataGuard?.names && typeof dataGuard.names === "object" ? dataGuard.names : {};
  if (dataGuard) health.dataGuard = { mode: dataGuard.mode || "guard", skipped: Array.isArray(dataGuard.skipped) ? dataGuard.skipped.map((r) => ({ id: r.id, label: r.label, what: r.what, why: String(r.why || "").slice(0, 300) })) : [], names: [] };
  // Sector-group median forward P/E (Fundamentals reads a stock against it).
  const groupPEs = new Map();
  for (const sym of universe) {
    const pe = num(chains[sym]?.fundamentals?.forwardPE), g = groupOf(sym);
    if (!isEtf(sym) && g && pe > 0) { if (!groupPEs.has(g)) groupPEs.set(g, []); groupPEs.get(g).push(pe); }
  }
  for (const sym of universe) {
    // One name's bad input (2026-11-20): a throw while reading one stock
    // leaves that stock out of this run, named in health.badInput, instead of
    // failing every engine's run (which would also skip every stop and
    // target on the open trades).
    try {
    const data = chains[sym];
    if (!data || !(Number(data.spot) > 0)) { health.noChain.push(sym); continue; }
    if (guardNames[sym]) { health.dataGuard.names.push({ symbol: sym, why: String(guardNames[sym]).slice(0, 160) }); continue; }
    const p = precompute(confirmedBars(barsOf(sym), today));
    const f = featAt(p);
    if (!f) { health.thinBars.push(sym); continue; }
    // Bars that stop well before today (a failed history fetch reused an old
    // copy) would make every read stale: skip the name this run.
    if ((Date.parse(today + "T12:00:00Z") - Date.parse(f.date + "T12:00:00Z")) / DAY > 5) { health.staleBars.push(sym); continue; }
    P[sym] = p;
    const etf = !!isEtf(sym) || MACRO_ETFS.includes(sym);
    const view = { sym, isEtf: etf, spot: Number(data.spot), f, group: groupOf(sym) || null };
    // Month-end closes for the core engines' monthly check, and the last
    // daily closes for the volatility target (2026-11-21; not enumerable, so
    // a view never carries the series into a file).
    view.mo = monthEnds(p, p.n - 1, today, 14);
    Object.defineProperty(view, "closes", { value: (k) => p.S.c.slice(Math.max(0, p.n - k), p.n), enumerable: false });
    addCheckReads(view, p, p.n - 1, today);
    if (!etf) {
      const events = earningsStore?.tickers?.[sym]?.events;
      if (Array.isArray(events) && events.length) {
        view.earn = earnView(p, p.n - 1, prepareReports(events), { today, next: data.earningsHx?.next || null });
        const g = groupOf(sym), pes = g ? groupPEs.get(g) || [] : [];
        view.fund = { core: fundCore(view.earn), live: data.fundamentals || null, groupPE: pes.length >= 3 ? median(pes) : null };
      } else if (data.earningsHx?.next?.date) {
        view.earn = earnView(p, p.n - 1, [], { today, next: data.earningsHx.next });
      }
      // Webull earnings-date backup (data integration, 2026-11-19): a stock
      // with no upcoming report from the main source (Yahoo/Nasdaq, through
      // earningsHx and the earnings store) takes Webull's date, session
      // unknown, so the engines' report rules (Reversion stands aside two
      // sessions before a report, Fundamentals holds off six) still see it.
      // It only holds back new entries: the run-in setup never opens on a
      // backup date alone. Same switch as the Top Picks backup
      // (WEBULL_BACKUPS).
      const bk = earningsBackup?.[sym];
      if (bk && !view.earn?.next) {
        const withBk = earnView(p, p.n - 1, Array.isArray(events) && events.length ? prepareReports(events) : [], { today, next: { date: bk, session: "TBD" } });
        if (withBk?.next) {
          withBk.next.source = "webull-backup";
          view.earn = view.earn ? { ...view.earn, next: withBk.next } : withBk;
          health.earnBackup.push(sym);
        }
      }
      // tastytrade's next report (2026-12-10, lib/tastytrade.mjs; Owner
      // Settings TASTYTRADE_EARNINGS): after the Webull backup, for a stock
      // still with no upcoming report, with its time of day when tastytrade
      // names one. Same rule as the Webull backup: it holds back new entries
      // near the report and never opens a run-in trade on its own.
      const tb = brokerEarnings?.[sym];
      if (tb?.date && !view.earn?.next) {
        const withTb = earnView(p, p.n - 1, Array.isArray(events) && events.length ? prepareReports(events) : [], { today, next: { date: tb.date, session: tb.session || "TBD" } });
        if (withTb?.next) {
          withTb.next.source = "tastytrade-backup";
          view.earn = view.earn ? { ...view.earn, next: withTb.next } : withTb;
          health.earnTasty.push(sym);
        }
      }
      // Another source has the coming report on an earlier day (2026-12-26,
      // lib/report-dates.mjs; Owner Settings REPORT_DATE_CHECK): nobody knows
      // which day is right, so the report rules count to the earlier one.
      // Named like a backup date, so it holds entries back and never opens a
      // run-in or a straddle; once it passes, the next date takes over.
      const dis = disputedReport(view.earn?.next, reportDates?.[sym], { todayEt: today, lastReport: lastReportDate(today, events, data.earningsHx?.events) });
      if (dis) {
        const withDis = earnView(p, p.n - 1, Array.isArray(events) && events.length ? prepareReports(events) : [], { today, next: { date: dis.date, session: dis.session } });
        if (withDis?.next) {
          view.earn = { ...view.earn, next: { ...withDis.next, source: `${dis.source}-backup`, dispute: dis.main } };
          health.earnDisputed.push(sym);
        }
      }
    }
    const ivr = data.ivRank || null;
    // tastytrade's IV percentile over the past year (2026-12-10; Owner
    // Settings ENGINES_TASTY_IV) stands in for our own when our own daily IV
    // history is shorter than TASTY_THIN_IV_HISTORY sessions (the feed holds
    // only those names: DIS / BA / HYG since Dec 1, ZS / CSCO since Dec 3, ANT
    // since Dec 22).
    // Same rule (lib/iv-richness.mjs), our own 30-day realized vol, or
    // tastytrade's when ours is missing.
    const biv = brokerIv?.[sym];
    const useBiv = !!(biv && fin(num(biv.pctile)));
    const pct = useBiv ? num(biv.pctile) : num(ivr?.pctile);
    let band = null;
    try {
      band = (useBiv || ivr) && fin(pct)
        ? IV_RICHNESS.classify({ pctile: pct, iv: useBiv ? num(biv.iv) : num(ivr.iv), rv30: num(data.technicals?.volRegime?.rv30) ?? (useBiv ? num(biv.hv30) : null), earningsDays: null })?.band || null
        : null;
    } catch { band = null; }
    if (useBiv) health.tastyIv.push(sym);
    view.live = { iv: { band, pctile: pct, ...(useBiv ? { src: "tastytrade", ownN: num(biv.ownN) } : {}) }, flow: flowRead(sym, data, { unusual, crowdRow: crowd.get(sym) || null, nowMs }) };
    const wb = webullFlow?.[sym];
    if (wb && (fin(num(wb.wfl)) || fin(num(wb.wfl5)))) view.live.flow.wb = { wfl: num(wb.wfl), wft: num(wb.wft), wfl5: num(wb.wfl5), ...(typeof wb.date === "string" ? { date: wb.date } : {}) };
    const nw = policyNews?.[sym];
    if (nw) view.live.news = { frn: num(nw.frn), nvr: num(nw.nvr), ntn: num(nw.ntn) };
    // The news events pack (2026-11-29): the name's high-impact events with
    // their priced-in check (lib/news-events.mjs engineEvents).
    const ne = newsEvents?.[sym];
    if (Array.isArray(ne) && ne.length) view.live.events = ne.slice(0, 6);
    // The company credit pack (2026-12-01): the stock's own bond spread read
    // (lib/company-credit.mjs creditGateRead): level, spread, trend.
    const cr = credit?.[sym];
    if (cr && cr.level) view.live.credit = cr;
    // Share unlocks (2026-12-22): a prospectus unlock step within two
    // sessions (lib/market-dates.mjs unlockGateFeed); the unlock gate reads it.
    const ul = unlocks?.[sym];
    if (ul && ul.date) view.live.unlock = ul;
    // The storyline pack (2026-12-22): the name's running storyline when it
    // is escalating on bad news (lib/news-storylines.mjs engineStorylines).
    const st = storylines?.[sym];
    if (st && st.status) view.live.story = st;
    const qd = qdipOf.get(sym);
    if (qd) view.live.qdip = qd;
    views[sym] = view;
    health.views++;
    } catch (err) {
      delete views[sym]; delete P[sym];
      health.badInput.push({ symbol: sym, error: String(err?.message || err).split("\n")[0].slice(0, 200) });
    }
  }
  // Input coverage for the page's data check (2026-11-24 labeling pass): how
  // many covered stocks had a fresh news read (the news gate and Downside's
  // news points skip a stock with none), how many had a borrow fee (the
  // short-squeeze setup's hard-to-borrow bonus; the feed is off by default
  // since 2026-11-13), and the newest Webull flow session. A spike counts
  // only with a tone read beside it (2026-12-13), as the news gate needs:
  // our own and Alpaca's counts set the tone only on 5+ stories, so a 2x
  // ratio on two or three stories is not counted. (GDELT sets a tone on most
  // reads, so this changes little for its rows.)
  // Funds have no news query (lib/policy-news GDELT_QUERIES covers every
  // covered stock, policy-news-smoke checks it), so the base is the stocks.
  const stocks = universe.filter((s) => !isEtf(s) && !MACRO_ETFS.includes(s));
  health.news = { of: stocks.length, read: stocks.filter((s) => policyNews?.[s] && fin(num(policyNews[s].nvr))).length, spikes: stocks.filter((s) => num(policyNews?.[s]?.nvr) >= 2 && fin(num(policyNews[s].ntn))).length };
  // News events pack (2026-11-29): names with a high-impact event in force,
  // and how many of those the market has not priced yet (the event gate).
  health.events = newsEvents ? { names: Object.keys(newsEvents).length, unpriced: Object.values(newsEvents).filter((l) => Array.isArray(l) && l.some((e) => e && (e.priced === "no" || e.priced === "partly"))).length } : null;
  // Company credit pack (2026-12-01): stocks with a bond read, and how many
  // read as a warning or distress (the credit gate).
  health.unlocks = unlocks ? { names: Object.keys(unlocks).length } : null;
  health.credit = credit ? { names: Object.keys(credit).length, warn: Object.values(credit).filter((r) => r?.level === "warn").length, distress: Object.values(credit).filter((r) => r?.level === "distress").length } : null;
  // Storyline pack (2026-12-22): names whose running story is getting worse,
  // and how many of those are major (the storyline gate).
  health.storylines = storylines ? { names: Object.keys(storylines).length, major: Object.values(storylines).filter((r) => r?.severity >= 3).length } : null;
  health.borrowNames = universe.filter((s) => fin(num(crowd.get(s)?.borrowFeePct))).length;
  health.webullFlowDate = webullFlow ? Object.values(webullFlow).map((r) => (typeof r?.date === "string" ? r.date : "")).sort().pop() || null : null;
  return { views, P, health };
}

// The close views (2026-12-22, ENGINES_CLOSE_ENTRY): each covered name read
// through today's finished bar, for the setups in CLOSE_ENTRY_SETUPS at the
// after-close run. The report reads are rebuilt on the same bars as the next
// session will read them, so a stock near its own report stands aside here
// exactly when it would the next morning; a report dated today always does (its
// reaction may still be to come), and a backup date (Webull, tastytrade)
// counts too. A name whose bar for today is not in yet has no close view.
export function buildCloseViews({ today, views, chains = {}, barsOf, earningsStore = null }) {
  const out = {}, morning = nextTradingDate(today) || today;
  for (const [sym, view] of Object.entries(views || {})) {
    if (!view?.f || view.aux) continue;
    try {
      const p = precompute(confirmedBars(barsOf(sym), today, true));
      const f = featAt(p);
      if (!f || f.date !== today) continue;
      const cv = { ...view, f };
      if (view.earn) {
        const events = earningsStore?.tickers?.[sym]?.events;
        const known = [chains[sym]?.earningsHx?.next, view.earn.next].filter((n) => n?.date);
        // The earlier of two disputed days counts until it has passed.
        const early = view.earn.next?.dispute && view.earn.next.date >= morning ? view.earn.next : null;
        const earn = earnView(p, p.n - 1, Array.isArray(events) && events.length ? prepareReports(events) : [], { today: morning, next: early || known[0] || null });
        const now = known.find((n) => String(n.date).slice(0, 10) === today);
        cv.earn = earn ? { ...earn, ...(now && !earn.reacting ? { reacting: { date: today, session: now.session || "TBD" } } : {}) } : view.earn;
      }
      out[sym] = cv;
    } catch { /* no close view: the name waits for the next morning */ }
  }
  return out;
}

// Views for the sector funds (sectorBars: { SYM: [{ t, c }] } from the wide
// tier's bar store, sectorSpot: { SYM: price }), added to `views` (never over
// a covered name). A fund with too little history is left out.
export function auxViews(sectorBars, sectorSpot, today, views = {}) {
  const out = {};
  if (!sectorBars || typeof sectorBars !== "object") return out;
  for (const sym of HEDGE.sectorFunds) {
    if (views[sym] || !Array.isArray(sectorBars[sym])) continue;
    const v = auxView(sym, sectorBars[sym], today, num(sectorSpot?.[sym]));
    if (v) { views[sym] = v; out[sym] = v; }
  }
  return out;
}

// The run's market context (macro factors with their publication lags, the
// event on the last confirmed session, the Regime Lab market type).
// fearGreed: the bake's CNN fear and greed snapshot ({ score, asOf, stale,
// previous }), read by the extreme-fear bounce test (2026-11-19).
export function fearGreedCtx(fg) {
  if (!fg || !fin(num(fg.score))) return null;
  return { score: num(fg.score), prevClose: num(fg.previous?.close), asOf: fg.asOf ? String(fg.asOf) : null, stale: !!fg.stale, source: fg.source === "webull-backup" ? "Webull (backup)" : "CNN" };
}
export function buildEngineContext({ today, views, fred = {}, vix = null, vix3m = null, liveVol = null, macroEvents = [], regime = null, macroState = null, macroGross = null, bubble = null, fearGreed = null, fearHistory = null, relief = null }) {
  const lib = buildMacro({ fred, vix, vix3m, events: macroEvents, live: liveVol });
  const factors = lib.factors(today), env = lib.env(today, factors);
  const prev = views.SPY?.f?.date || null;
  return {
    ctx: {
      date: today, spy: views.SPY?.f || null, byId: views, macro: factors, env,
      macroEvent: prev ? lib.eventOn(prev) : null,
      regime: regime?.cell ? { cell: regime.cell, era: regime.era || null, stressed: regime.stressed ?? /stressed$/.test(regime.cell) } : null,
      macroState: macroState || null,
      // The tape's own de-gross multiplier (market-risk sizing, 2026-11-20).
      macroGross: fin(num(macroGross)) ? num(macroGross) : null,
      // The bubble tracker (Downside puts, 2026-11-20): stage ids and the
      // covered stocks' AI buildout roles; null when stale or not built.
      bubble: bubble && (bubble.ai || bubble.market) ? { ai: bubble.ai || null, market: bubble.market || null, roles: bubble.roles || {} } : null,
      fearGreed: fearGreedCtx(fearGreed),
      // The last two confirmed Fear & Greed closes (the index-fear paper trial).
      fear: fearReading(fearHistory, today),
      // Top Picks' call relief (lib/call-relief, #982), passed by the bake
      // (strategy review pack, 2026-12-02): engine longs back to full size
      // and no new Downside put while it is active.
      relief: relief && typeof relief === "object" ? { active: !!relief.active, state: relief.state || null, run: num(relief.run), sessions: num(relief.sessions), stocksCalm: relief.stocksCalm ?? null, reason: relief.reason ? String(relief.reason).slice(0, 240) : null } : null,
    },
    lib,
  };
}

// ---------------------------------------------------------------------------
// The decision-run step
// ---------------------------------------------------------------------------
// input:
//   loaded { record, state }, builtAtIso, chains, tickers, isEtf, barsOf,
//   earningsStore, groupOf, unusual, crowdRollup, fred { ID: rows }, vix,
//   vix3m, macroEvents, regime (today's Regime Lab label), labelRows (the
//   label history, for the replay), macroState, flagshipOpen (the Top Picks
//   record's open trades, just written), flagshipStats, rfr, env,
//   research (the committed history-test results),
//   fearGreed (the bake's CNN fear and greed snapshot, 2026-11-19).
//   fearHistory (the bake's daily Fear & Greed closes, read by the index-fear
//   paper trial), controls (the Owner controls in force with the account
//   limits, lib/owner-controls.mjs; null = none).
export function runEngines(input) {
  const { loaded, builtAtIso, chains = {}, tickers = [], rfr = 0.045, env = process.env, research = null } = input;
  const record = loaded.record, state = loaded.state;
  const nowMs = Date.parse(builtAtIso);
  const clock = etClock(nowMs), today = clock.date;
  const sess = sessionForDate(today);
  // The engines act only while the market is open. A forced build on a
  // weekend, a market holiday, before the open or after the close has stale
  // quotes and nothing the paper account could fill: the build carries the
  // stored files forward instead (no marks, no session counted, no trades).
  const closedWhy = !sess ? null : !sess.open ? "the market is closed today" : clock.minute < sess.openMinute ? "the market has not opened yet" : clock.minute >= sess.closeMinute ? "the market has closed for the day" : null;
  const { mode, off, shares, allocator, fixes, trials, optionUsd, sizing: sizing0, inst, maxQty, putMaxQty, caps, variants, liveVix, perRunTotal, manage, leads, wideMomentum, gateShadow, webullSettle, eventDesk: eventDeskOn, extended, optionMidday, closeEntry } = engineSwitches(env);
  // The after-close run (2026-12-07, 23/5 trading; input.afterClose from the
  // 16:10 ET bake): Webull takes limit orders on whole shares until 20:00 ET,
  // so the engines may still manage open share trades and open new SHARE
  // trades after the bell. Options trade 09:30-16:00 only, so they are left
  // alone (lib/extended-hours.mjs). ENGINES_EXTENDED=exits makes it a
  // management run; =off leaves the after-close bake carrying files forward.
  const afterClose = !!input.afterClose && extended !== "off" && tradingSessionAt(nowMs).id === "post";
  if (closedWhy && !input.anyTime && !afterClose) return { skipped: closedWhy };
  // The afternoon run, or any run on a half day (the only one that day).
  const late = clock.minute >= 13 * 60 || (sess ? sess.closeMinute < 960 : false);
  let sizing = sizing0;
  // A management run (management pack, 2026-12-01; the 10:00, 12:00, 13:30
  // and 14:30 ET builds, ENGINES_MANAGE): marks every open signal-engine
  // trade, closes what hit an exit, sells any scale-out and writes each
  // trade's review. It opens nothing, learns nothing and leaves the core
  // engines (monthly holdings) and the candidate lists to the entry runs.
  const manageOnly = !!input.manageOnly || (afterClose && extended !== "entries");
  if (manageOnly && !manage) return { skipped: "management runs are switched off" };
  // Runs that are not a full entry run: they never learn, never step the
  // weekly size factor, never rebalance the core engines and never replace
  // the candidate lists the last entry run left on the page.
  const limited = manageOnly || afterClose;
  // The registry with any rule change the owner switched off put back, any
  // paper trial switched off retired for new trades, and the Owner Settings
  // instrument choice per engine, and the contract cap (rules 5/6, 2026-11-20).
  let specs = engineSpecs(fixes, trials, inst, maxQty, putMaxQty, caps, leads), fixesOff = ENGINE_FIXES.filter((f) => !fixes[f.id]).map((f) => f.id);
  // Per-engine sizing in units of the account (2026-12-02,
  // lib/engines/nav-sizing.mjs, ENGINES_NAV_SIZING): the Webull account value
  // the mirror last read (input.webullAccount, from the ledger), else Owner
  // Settings ACCOUNT_NAV_USD. Each signal engine risks its own share of it a
  // trade, times its record factor (stepped weekly, decision runs only); the
  // core lots and the caps follow it. No value: the fixed sizing, unchanged.
  // The recent replay keeps the fixed sizing, like the history test.
  const specsFixed = specs;
  const navInfo = { on: navSizingOn(env) && sizing.mode === "risk" };
  let plan = null;
  if (navInfo.on) {
    const ch = chooseNav({ account: input.webullAccount || null, fallback: navFallback(env), prev: state.nav, nowMs, today });
    state.nav = ch.state;
    if (!limited) state.navFactor = stepFactors(state.navFactor, record.closed, today);
    plan = navPlan({ nav: ch.nav, scale: navRiskScale(env), factors: state.navFactor, source: ch.source, asOf: ch.asOf });
    navInfo.why = ch.why || null;
    specs = navSpecs(specs, plan);
    sizing = navSizing(sizing, plan);
  }
  const prior = allocator !== "off" ? allocPrior(research) : null;

  const { views, P, health } = buildEngineViews({ ...input, today, nowMs });
  // The sector funds the Momentum basket can hold (the VIX and rates pack,
  // 2026-11-21): views from the wide tier's stored daily closes and its
  // latest price, for the core engines only (`aux`).
  const aux = auxViews(input.sectorBars, input.sectorSpot, today, views);
  health.sectorFunds = Object.keys(aux).length;
  // Live VIX (2026-11-22): today's quoted VIX / VIX3M, only for today's date.
  const liveVol = liveVix && input.liveVol?.date === today && fin(num(input.liveVol.vix)) ? input.liveVol : null;
  const { ctx } = buildEngineContext({ today, views, fred: input.fred, vix: input.vix, vix3m: input.vix3m, liveVol, macroEvents: input.macroEvents, regime: input.regime, macroState: input.macroState, macroGross: input.macroGross, bubble: input.bubble, fearGreed: input.fearGreed, fearHistory: input.fearHistory, relief: input.callRelief || null });
  // The month-end rebalance trial's entry run (month-end.mjs), else null.
  ctx.monthEnd = monthEndWindow(nowMs);

  const flagshipOpen = (Array.isArray(input.flagshipOpen) ? input.flagshipOpen : [])
    .filter((e) => e?.symbol && e?.contract)
    .map((e) => ({ tradeId: pickTradeId(e), symbol: e.symbol, side: e.side, contract: e.contract }));
  const quote = (t) => (chains[t.symbol] ? quoteContract(chains[t.symbol], t.contract, { nowMs, rfr })
    : aux[t.symbol] ? quoteContract({ spot: aux[t.symbol].spot }, t.contract, { nowMs, rfr }) : null);
  // The setup's own window and delta where it has them (contractFor).
  // The trade audit fixes (2026-11-24): the spec's switches ride the prefs.
  const pick = (view, side, spec, c, o = {}) => pickContract(chains[view.sym], side, { ...contractFor(spec, c?.setup), fit: spec?.contractFit !== false, liquidAnd: spec?.liquidAnd !== false }, { nowMs, rfr, avoid: o.avoid || null, symbol: view.sym });
  // The loser brake (scorecard pack, 2026-11-21): its prior from the
  // committed real-price history, its live table filled once from the record.
  // The lead step's own record restarts when the Owner picks the leads
  // again (a changed ENGINES_LEAD), so a lead engine that stepped back can be
  // named again and earns its tilt from a fresh record.
  const leadKey = leads.join(",") || "off";
  if (state.leadKey !== leadKey) { if (state.leadKey != null) state.lead = {}; state.leadKey = leadKey; }
  const bprior = brakePrior(research?.scorecard);
  brakeSeed(state, record, specs);
  // Midday options (2026-12-22, ENGINES_OPTION_MIDDAY): before 12:00 ET on a
  // full trading day no option trade opens, and an option's time and
  // days-to-expiry exits wait. The mirror reads the same rule off each open
  // option trade (`middayExit`, stamped below), so it does not sell first.
  const optionWait = optionMidday && optionMorning(nowMs);
  // Close entries (2026-12-22, ENGINES_CLOSE_ENTRY): the after-close run only.
  const closeViews = closeEntry && afterClose && !manageOnly && typeof input.barsOf === "function"
    ? buildCloseViews({ today, views, chains, barsOf: input.barsOf, earningsStore: input.earningsStore || null }) : null;
  const runInReread = runInRereadOn(env), heldHalf = heldHalfOn(env);
  // The entry EV gate's forecast also reads the stock moves of skipped
  // (shadow) trades, as its text says (2027-01-02, ENGINES_SKIPPED_MOVES).
  const skipMoves = !/^(0|off|false|no)$/i.test(String(env.ENGINES_SKIPPED_MOVES ?? "").trim());
  const stepInput = {
    nowIso: builtAtIso, today, late, optionWait, closeViews, views, ctx, quote, pick, flagshipOpen,
    coverage: new Set([...tickers, ...MACRO_ETFS, ...HEDGE.sectorFunds]), mode: mode === "pause" ? "pause" : "on", off, learn: !limited, shares,
    ...(manageOnly ? { marksOnly: true, engines: SIGNAL_IDS } : {}),
    // The after-close run: signal engines only, share trades only.
    ...(afterClose && !manageOnly ? { sharesOnly: true, engines: SIGNAL_IDS } : {}),
    allocator: { mode: allocator, prior }, specs, optionUsd, fixesOff, sizing, fillBasis: !!fixes.fillBasis, controls: input.controls || null,
    navPlan: plan,
    // News against open trades (lib/news-positions.mjs, 2026-11-29): trade
    // IDs to close this run as "news-close" (a buyout target or a clear
    // thesis killer). Empty unless NEWS_POSITION_ACT is on.
    newsCloses: input.newsCloses || null,
    // Webull settles (lib/engines/webull-settle.mjs, 2026-12-11): trade IDs
    // the Webull paper account never filled, or the Owner sold there by
    // hand, closed this run as not counted. Owner Settings
    // ENGINES_WEBULL_SETTLE (on).
    webullSettle: webullSettle ? input.webullSettle || null : null,
    // New signal-engine trades this run, all engines together (Owner
    // Settings ENGINES_PER_RUN_TOTAL, 20 unless set; 5 until 2026-11-23).
    maxTotal: perRunTotal,
    // The stock split guard reads each name's daily history (Yahoo
    // back-adjusts it after a split) and its split list (bars.splitEvents).
    // ENGINES_SPLIT_GUARD=0 (or off/false/no) turns it off.
    splitBars: /^(0|off|false|no)$/.test(String(env.ENGINES_SPLIT_GUARD ?? "").trim().toLowerCase()) ? null : (sym) => (typeof input.barsOf === "function" ? input.barsOf(sym) : null) || [],
    brake: { enabled: !!fixes.loserBrake, prior: bprior },
    // Gate shadows (2026-12-03, ENGINES_GATE_SHADOW): Fundamentals' gated
    // names run as shadow trades too (lib/engines/gate-shadow.mjs).
    gateShadow,
    // A run-in trade's sale day follows its report date (2026-12-30,
    // ENGINES_RUNIN_REREAD, lib/engines/report-reread.mjs).
    runInReread,
    // Shares left over from a call-and-shares pair hold the stock
    // (2027-01-02, ENGINES_HELD_HALF, ridesAlong in contracts.mjs).
    heldHalf,
    // The earnings straddle trial (2026-11-27, lib/engines/straddle.mjs):
    // live runs only, from the chains this run read. Retired for new trades
    // with ENGINES_TRIAL_STRADDLE off (engineSpecs marks the setup retired).
    straddle: trials.straddle && !limited ? { chains, rfr } : null,
    // The event desk's ideas (2026-12-04, lib/engines/event-desk-trades.mjs):
    // the previous bake's event-desk.json `suggest.live` and the Owner's
    // approve / skip choices, read before the wipe. Live runs only;
    // ENGINES_EVENT_DESK=off opens none (open ones still close on time).
    eventDesk: eventDeskOn !== "off" && !limited && input.eventDesk ? { live: input.eventDesk.live || [], decisions: input.eventDesk.decisions || null, builtAtIso: input.eventDesk.builtAtIso || null, chains, mode: eventDeskOn } : null,
  };
  // The entry EV gate (2026-12-02, ENGINES_EV_GATE): the book asks for the
  // expected-gain read of each option trade it is about to open, built exactly
  // as the chance-of-profit stamp below builds it (same trade ID, so the same
  // seed). Each read is kept by trade ID, so the stamp reuses it.
  const egCache = new Map();
  let egCacheOn = true; // off while the variant books step (their trade IDs match the live ones)
  const popCtx = (t) => {
    const chain = chains[t.symbol] || (aux[t.symbol] ? { spot: aux[t.symbol].spot } : null);
    const shadowClosed = ENGINE_IDS.map((id) => state.engines?.[id]?.shadow?.closed || []).map((l) => (skipMoves ? l : l.map(({ entrySpot, exitSpot, ...c }) => c)));
    return { research, closedLists: [record.closed, ...shadowClosed], chain, bars: (typeof input.barsOf === "function" ? input.barsOf(t.symbol) : null)?.length ? input.barsOf(t.symbol) : input.sectorBars?.[t.symbol] || null,
      rfr, nowMs, today, exitDay: isSharesTrade(t) ? null : expiryExitDate(t.contract?.expiry), costUsd: positionUsd(t.contract) };
  };
  if (fixes.evGate && !limited) {
    stepInput.entryCheck = (t) => {
      const stamp = engineTradePop(t, popCtx(t));
      if (stamp && t.tradeId && egCacheOn) egCache.set(t.tradeId, stamp);
      return stamp?.eg || null;
    };
  }
  // A new variant book starts from its parent's seen signals and cooldowns as
  // they were before this run (lib/engines/variants.mjs).
  const variantSeed = variants ? Object.fromEntries(ENGINE_IDS.map((id) => [id, { seen: { ...(state.engines?.[id]?.seen || {}) }, cooldown: { ...(state.engines?.[id]?.cooldown || {}) } }])) : null;
  const out = stepBook(state, record, stepInput);
  for (const t of record.open) {
    if (optionMidday && !isSharesTrade(t)) t.middayExit = true; else delete t.middayExit;
  }
  // The timing switches change when a trade is placed or sold, not a rule, so
  // they take no rules step. Turning one on or off still gets a dated line in
  // the change log, so the record can be read before and after that day.
  for (const [key, on, ids, onText, offText] of [
    ["optionMidday", optionMidday, SIGNAL_IDS, "New option trades open from the 12:00 ET run on. An option's time limit and days-to-expiry sale wait for that run too.", "Option trades open and close at every run again, the morning ones included."],
    ["closeEntry", closeEntry, Object.keys(CLOSE_ENTRY_SETUPS), "Channel lows (paper trial) are bought at the 16:10 ET run, on that day's close.", "Channel lows (paper trial) are bought the morning after again."],
    ["heldHalf", heldHalf, SIGNAL_IDS, "Shares left over after their option closed now count as holding the stock, so the engine does not buy it a second time.", "Shares left over after their option closed no longer count as holding the stock."],
    ["skipMoves", skipMoves, SIGNAL_IDS, "The entry EV gate's forecast now counts how the stocks of skipped trades moved, one skipped trade per stock at a time.", "The entry EV gate's forecast reads real closed trades and the history test only."],
    ["runInReread", runInReread, ["earnings"], "A run-in trade's sale day now follows the report date: if the report moves earlier, the trade is sold before the new date.", "A run-in trade keeps the sale day set when it was bought, even if the report moves earlier."],
  ]) {
    const was = state.timing?.[key];
    state.timing = { ...(state.timing || {}), [key]: on };
    if (was !== on && (on || was != null)) for (const id of ids) out.changes.push({ engine: id, kind: "timing", text: on ? onText : offText });
  }
  // Variant shadows (2026-11-21, ENGINES_VARIANTS): each one changes one
  // variable and is stepped on the same input, after the live book. Never
  // mirrored, never learned from, never in the live record.
  let variantRun = null;
  if (variants && !limited && (mode === "on" || mode === "pause")) {
    egCacheOn = false;
    try { variantRun = runVariants(state, stepInput, { specs, today, nowIso: builtAtIso, seedFrom: variantSeed }); }
    catch (err) { variantRun = { ran: 0, opened: 0, closed: 0, errors: [`variants: ${firstLine(err)}`] }; }
    finally { egCacheOn = true; }
    // A variant whose time is up gets its one verdict (lib/pass-rule.mjs).
    const judged = safely(() => judgeVariants(state, record, { today }));
    for (const j of Array.isArray(judged) ? judged : []) out.changes.push({ engine: j.engine, kind: "variant", text: `Variant ${j.id} judged: ${j.verdict}.` });
    if (variantRun.ran || variantRun.errors?.length) state.variantRuns = [{ iso: builtAtIso, ...variantRun, errors: (variantRun.errors || []).slice(0, 8) }, ...(state.variantRuns || [])].slice(0, 20);
  }

  // The wide-list Momentum shadow basket (strategy review pack, 2026-12-02;
  // ENGINES_WIDE_MOMENTUM): the Momentum rule on the wide list beside the
  // same rule on the covered list. Paper only, entry runs only.
  if (wideMomentum && !limited && input.wideMomentum?.bars) {
    try { state.wideMom = stepWideMomentum(state.wideMom || null, { views, ctx, wide: input.wideMomentum, today, neverTrade: isNeverTrade }); }
    catch (err) { out.errors = [...(out.errors || []), `wide momentum: ${firstLine(err)}`]; }
  }

  // Chance of profit (lib/trade-pop.mjs, 2026-11-22): each trade this run
  // opened gets its stated chance, frozen at entry, and each close its
  // outcome. Changes nothing the book does. TRADE_POP=0: no new stamps.
  const popOn = tradePopEnabled(env);
  let popStamped = 0;
  if (popOn) {
    for (const t of record.open) {
      // A straddle leg alone has no meaningful chance of profit (one side
      // of the pair always loses); the pair is read on the engines page.
      // An event desk trade's exit is the 11:00 ET run after its event, which
      // the model does not follow.
      if (t.pop || t.straddle || t.eventDesk || t.entryDate !== builtAtIso) continue;
      try {
        // The entry EV gate's read of this trade, when its size did not
        // change after the read (the tape, credit, brake or lead steps).
        const ctxT = popCtx(t), cached = egCache.get(t.tradeId);
        const stamp = cached && (cached.eg?.costUsd ?? null) === (ctxT.costUsd > 0 ? Math.round(ctxT.costUsd) : null) ? cached : engineTradePop(t, ctxT);
        if (stamp) { t.pop = stamp; popStamped++; }
      } catch (err) { out.errors = [...(out.errors || []), `chance of profit ${t.tradeId}: ${firstLine(err)}`]; }
    }
  }
  const popClosed = stampPopResults(record.closed);

  // Measure-only stamps (2026-11-26): the market-risk read in force at entry
  // (Bottom tracker verdict, Quant labs fall / low-holds odds; built by the
  // bake as input.marketRisk) and opposite-side tags. Written after the book
  // step on this run's new trades; the book never reads either.
  let riskStamped = 0, oppositeLinks = 0;
  if (input.marketRisk && typeof input.marketRisk === "object") {
    for (const t of record.open) if (t.entryDate === builtAtIso && !t.marketRisk) { t.marketRisk = { ...input.marketRisk }; riskStamped++; }
  }
  // History standing (2026-12-10, lib/history-standing.mjs, Owner Settings
  // ENGINES_HISTORY_TAGS): where rates, spreads, VIX, CPI and Fear & Greed
  // sat in their own 1-year / 10-year / full history at entry. Log only.
  let histStamped = 0;
  const histOn = historyTagsEnabled(env);
  const histTag = histOn ? historyStamp(input.historyNow) : null;
  if (histTag) for (const t of record.open) if (t.entryDate === builtAtIso && !t.hist) { t.hist = { ...histTag }; histStamped++; }
  const oppositeOn = oppositeTagEnabled(env);
  if (oppositeOn) {
    try { oppositeLinks = stampOpposites(record, { flagshipOpen, nowIso: builtAtIso }); }
    catch (err) { out.errors = [...(out.errors || []), `opposite tags: ${firstLine(err)}`]; }
  }
  let opposites = null;
  try { opposites = oppositeScoreboard(record, { flagship: [...(input.flagshipOpen || []), ...(input.flagshipClosed || [])], enabled: oppositeOn, builtAtIso }); }
  catch (err) { out.errors = [...(out.errors || []), `opposite scoreboard: ${firstLine(err)}`]; }
  let popCheck = null;
  try {
    popCheck = buildPopCheck(popRows({ flagship: [...(input.flagshipOpen || []), ...(input.flagshipClosed || [])], engines: [...record.open, ...record.closed], webull: input.webullClosed || null }), { builtAtIso, enabled: popOn });
  } catch (err) { out.errors = [...(out.errors || []), `chance of profit check: ${firstLine(err)}`]; }

  // The money each core engine runs, for its comparison with SPY.
  if (!limited) for (const id of ENGINE_IDS) {
    if (specs[id]?.core) stepCoreBench(state.engines?.[id], record.closed.filter((t) => t.engine === id), record.open.filter((t) => t.engine === id), { today, spyNow: num(chains.SPY?.spot) });
  }
  state.runs = [{ iso: builtAtIso, late, mode, ...(manageOnly ? { manage: true } : {}), ...(afterClose ? { afterClose: true } : {}), trimmed: (out.trimmed || []).length, ...(fixesOff.length ? { fixesOff } : {}), runCap: perRunTotal, opened: out.opened.length, closed: out.closed.length, shadowOpened: out.shadowOpened, shadowClosed: out.shadowClosed, changes: out.changes.length, views: health.views, first: out.order?.[0] || null, skippedPrice: out.skippedPrice || 0, errors: out.errors || [], ...(out.controls ? { controls: out.controls } : {}), ...(out.splits?.length ? { splits: out.splits } : {}) }, ...(state.runs || [])].slice(0, 40);
  // A management run opens nothing: the last entry run's candidates and
  // checks stay on the page.
  if (!limited) {
    state.candidates = out.candidates;
    // Check this stock: every scored row of this run, by name.
    state.checks = { iso: builtAtIso, rows: out.checks || {} };
  }
  // Every scale-out sale, newest first (the page's "What scale-out did").
  if (out.trimmed?.length) state.trims = [...out.trimmed.map((t) => ({ iso: builtAtIso, tradeId: t.tradeId, engine: t.engine, symbol: t.symbol, kind: t.scale.kind, ...(t.scale.why ? { why: t.scale.why } : {}), qty: t.scale.last ?? t.scale.qty, of: t.scale.of, pnlPct: t.scale.pnlPct })), ...(state.trims || [])].slice(0, 60);
  state.changesLog = [...[...inputNotes(state, specs, env), ...out.changes].map((c) => ({ ...c, iso: builtAtIso })), ...(state.changesLog || [])].slice(0, 120);

  // The recent replay: once per ET day, every engine that can be replayed
  // from bars and report dates, over the bars the build holds, with the same
  // rule code. It catches a rule that has drifted from its long-history read.
  if (!limited && state.replay?.date !== today) {
    try { state.replay = { date: today, ...recentReplay({ P, input, today, specs: specsFixed, optionUsd, sizing: sizing0 }) }; } catch (err) { state.replay = { date: today, error: firstLine(err) }; }
  }

  const view = buildEnginesView({ record, state, ctx, builtAtIso, mode, off, shares, allocator, prior, spyNow: num(chains.SPY?.spot), health, research, flagshipStats: input.flagshipStats || null, out, specs, fixes, trials, optionUsd, sizing, inst, variants, today, brakePriorRows: bprior, perRunTotal, leads, manageOn: manage });
  view.popCheck = popCheck;
  view.navSizing = safely(() => navView(plan, navInfo, state.navFactor));
  view.opposites = opposites;
  // Gate shadows (2026-12-03): how the trades the news, event and credit
  // gates held back did, every engine together.
  view.gates = safely(() => gateScoreboard(state, { enabled: gateShadow }));
  // Is a call wall reached more often than a level as far away on other
  // stocks? (2026-12-22, lib/engines/gamma-wall-check.mjs; read only.)
  view.wallCheck = safely(() => gammaWallCheck({ P, days: input.wallDays || [], record, state, isFund: (s) => !!input.isEtf?.(s) || MACRO_ETFS.includes(s) || HEDGE.sectorFunds.includes(s) || FUNDS_IN_A_SECTOR.includes(s), target: specs.flow?.wallTarget === true ? "wall" : "atr" }));
  view.marketRiskTags = safely(() => marketRiskTagCounts(record));
  view.historyNow = histOn && input.historyNow?.rows?.length ? input.historyNow : null;
  view.historyTags = histOn ? safely(() => historyTagCounts(record)) : null;
  view.wideMomentum = safely(() => wideMomentumView(state.wideMom || null, { enabled: !!wideMomentum }));
  view.review = safely(() => reviewView({ record, views, ctx, fixes, trials, specs, navPlan: plan }));
  return {
    record, state, view,
    summary: { manage: manageOnly, afterClose, nav: plan ? { source: plan.source, scale: plan.scale } : { off: !navInfo.on, missing: navInfo.on }, trimmed: (out.trimmed || []).length, pop: { on: popOn, stamped: popStamped, closed: popClosed }, marketRisk: riskStamped, history: histStamped, opposites: oppositeLinks, variants: variantRun ? { ran: variantRun.ran, opened: variantRun.opened, closed: variantRun.closed, errors: variantRun.errors.length } : null, opened: out.opened.length, openedCore: out.opened.filter((t) => ENGINES[t.engine]?.core).length, openedTrial: out.opened.filter((t) => t.trial).length, closed: out.closed.length, shadowOpened: out.shadowOpened, shadowClosed: out.shadowClosed, changes: out.changes.length, views: health.views, open: record.open.length, closedTotal: record.closed.length, errors: out.errors || [], late, mode },
  };
}

// ---------------------------------------------------------------------------
// Extended-hours closes (2026-12-07, 23/5 trading; lib/webull-session.mjs)
// ---------------------------------------------------------------------------
// The options the bake hands stepSessionBook when it replays the price passes
// the Webull mirror queued: the same specs, Allocator mode and loser brake a
// regular run uses, so a close made outside market hours is counted by the
// Allocator and the brake exactly like one made at a build.
export function sessionStepOptions(env = process.env, research = null) {
  const { allocator, fixes, trials, inst, maxQty, putMaxQty, caps, leads } = engineSwitches(env);
  return {
    specs: engineSpecs(fixes, trials, inst, maxQty, putMaxQty, caps, leads),
    allocator: { mode: allocator },
    brake: { enabled: !!fixes.loserBrake, prior: brakePrior(research?.scorecard) },
  };
}

// The stored page file with this pass's closes moved across. A missing or
// unreadable page file is left alone (the next build writes a fresh one).
export function sessionPatchView(view, { out, builtAtIso, session }) {
  if (!view || typeof view !== "object" || !Array.isArray(view.engines)) return null;
  const byEngine = new Map();
  for (const t of out.closed) {
    if (!byEngine.has(t.engine)) byEngine.set(t.engine, []);
    byEngine.get(t.engine).push(t);
  }
  for (const e of view.engines) {
    const closed = byEngine.get(e.id);
    if (!closed?.length) continue;
    const ids = new Set(closed.map((t) => t.tradeId));
    if (Array.isArray(e.open)) e.open = e.open.filter((r) => !ids.has(r.tradeId));
    const rows = closed.map((t) => ({ ...tradeRow(t), pop: compactPop(t.pop) }));
    e.closed = [...rows, ...(Array.isArray(e.closed) ? e.closed : [])];
    if (Number.isFinite(e.closedTotal)) e.closedTotal += rows.length;
  }
  // The totals on the page (win rate, P&L, curves) were worked out at the
  // last build; the next one re-reads them with these closes in.
  view.statsAsOf = view.builtAtIso || null;
  view.sessionPass = { at: builtAtIso, session, marked: out.marked, closed: out.closed.map((t) => ({ tradeId: t.tradeId, engine: t.engine, symbol: t.symbol, status: t.status, pnlPct: t.pnlPct ?? null })) };
  view.builtAtIso = builtAtIso;
  return view;
}

// Replays the engines over the confirmed bars on hand (about two years; the
// first ten months only warm up the 200-day reads) with real report dates.
function recentReplay({ P, input, today, specs = ENGINES, optionUsd = BOOK.optionUsd, sizing = null }) {
  const series = {};
  for (const [sym, p] of Object.entries(P)) series[sym] = p.S;
  const spy = P.SPY?.S?.t || [];
  if (spy.length < 300) return { skipped: `only ${spy.length} SPY sessions on hand` };
  const from = spy[Math.min(spy.length - 1, 215)];
  const reports = {};
  for (const [sym, row] of Object.entries(input.earningsStore?.tickers || {})) if (series[sym] && Array.isArray(row?.events) && row.events.length) reports[sym] = row.events;
  const labels = new Map();
  for (const r of Array.isArray(input.labelRows) ? input.labelRows : []) if (r?.date && r.cell) labels.set(r.date, { cell: r.cell, era: r.era || null, stressed: /stressed$/.test(r.cell) });
  const isEtf = (s) => !!input.isEtf?.(s) || MACRO_ETFS.includes(s);
  const base = { series, isEtf, fred: input.fred || {}, vix: input.vix, vix3m: input.vix3m, macroEvents: input.macroEvents || [], reports, labels: labels.size ? labels : null, from, to: today, engines: ENGINE_IDS.filter((id) => id !== "flow"), learn: false, control: 8, specs, optionUsd, sizing };
  const slim = (res) => {
    const pub = publicResult(res);
    for (const e of Object.values(pub.engines)) { delete e.byYear; delete e.byScore; delete e.log; delete e.byEnv; if (e.shares) { delete e.shares.byYear; delete e.shares.byEnv; } }
    return pub;
  };
  return { from, to: today, raw: slim(runBacktest({ ...base, raw: true })), held: slim(runBacktest(base)) };
}

// ---------------------------------------------------------------------------
// The page file (engines.json, Owner-only)
// ---------------------------------------------------------------------------
const tradeRow = (t) => ({
  tradeId: t.tradeId, engine: t.engine, tag: t.tag, symbol: t.symbol, side: t.side, setup: t.setup, score: t.score, bar: t.bar ?? null,
  reasons: t.reasons || [], facts: t.facts || null,
  entryDate: t.entryDate, entrySpot: t.entrySpot ?? null, instrument: isSharesTrade(t) ? "shares" : "option",
  contract: !t.contract ? null : isSharesTrade(t) ? { structure: "shares", optionType: "call", shares: t.contract.shares, flatShares: t.contract.flatShares ?? null, mid: t.contract.mid, usd: t.contract.usd ?? null, costPct: t.contract.costPct ?? null }
    : { structure: "long", optionType: t.contract.optionType, strike: t.contract.strike, expiry: t.contract.expiry, dte: t.contract.dte ?? null, mid: t.contract.mid, bid: t.contract.bid ?? null, ask: t.contract.ask ?? null, spreadPct: t.contract.spreadPct ?? null, iv: t.contract.iv ?? null, delta: t.contract.delta ?? null, qty: contractsOf(t.contract), flatQty: t.contract.flatQty ?? null, usd: Math.round(positionUsd(t.contract)) },
  // How the size was set (2026-11-19) and the fill basis (ask in, bid out).
  size: t.contract?.size ? { mode: t.contract.size.mode || null, why: t.contract.size.why || null, mult: t.contract.size.mult ?? null, parts: t.contract.size.parts || [], budget: t.contract.size.budget ?? null,
    cap: t.contract.size.cap ?? null, capped: t.contract.size.capped ?? null, wantQty: t.contract.size.wantQty ?? null, tapeMult: t.contract.size.tapeMult ?? null } : null,
  fill: t.fill ? { basis: t.fill.basis, entry: t.fill.entry ?? null, exit: t.fill.exit ?? null, exitBasis: t.fill.exitBasis || null } : null,
  markPnlPct: t.markPnlPct ?? null, lastBid: t.lastBid ?? null, flatUsd: fin(t.optionPnlPct) ? Math.round(flatTradeUsd(t)) : null,
  test: !!t.test, twinOf: t.twinOf || null, twin: t.twin || null,
  // The earnings straddle trial (2026-11-27): the pair this leg belongs to and its sale day.
  // The event desk's ideas (2026-12-04): which idea, the event and its exit.
  ...(t.eventDesk ? { eventDesk: { id: t.eventDesk.id, kind: t.eventDesk.kind, event: t.eventDesk.event, eventLabel: t.eventDesk.eventLabel || null, vehicle: t.eventDesk.vehicle, exitAt: Number.isFinite(t.eventDesk.exitMs) ? new Date(t.eventDesk.exitMs).toISOString() : null, decision: t.eventDesk.decision || null } } : {}),
  ...(t.straddle ? { straddle: { id: t.straddle.id, leg: t.straddle.leg, pair: t.straddle.pair, reportDate: t.straddle.reportDate || null, session: t.straddle.session || null, expectedPct: t.straddle.expectedPct ?? null, impliedPct: t.straddle.impliedPct ?? null, ratio: t.straddle.ratio ?? null }, sellOn: t.sellOn || null } : {}),
  // Stock splits the trade followed (lib/engines/split.mjs), and a big gap
  // marked as a real move after the split hold, for a look.
  splits: (t.corpActions || []).filter((a) => a?.type === "split").map((a) => ({ factor: a.factor, date: a.date })), splitReview: t.splitReview || null, splitUnconfirmed: t.splitUnconfirmed || null,
  exits: t.exits || null, stopLevel: t.stopLevel ?? null, targetLevel: t.targetLevel ?? null, exitBy: t.exitBy || null,
  lastMid: t.lastMid ?? null, lastSpot: t.lastSpot ?? null, markSource: t.markSource || null, optionPnlPct: t.optionPnlPct ?? null, hiPct: t.hiPct ?? null, loPct: t.loPct ?? null, sessions: t.sessions ?? 0,
  status: t.status || "open", statusLabel: t.status ? `${CLOSE_LABEL[t.status] || t.status}${t.exitDate && t.markSource === "model" && !isSharesTrade(t) ? " (on a model price: the contract had no usable quote)" : ""}` : null, exitModel: !!(t.exitDate && t.markSource === "model" && !isSharesTrade(t)), exitDate: t.exitDate || null, exitMid: t.exitMid ?? null, exitSpot: t.exitSpot ?? null, outcome: t.outcome || null, exitLate: !!t.exitLate,
  rulesVersion: t.rulesVersion || null, regime: t.regime || null, env: t.env || null, macroState: t.macroState || null,
  tape: t.tape || null, news: t.news || null,
  noMirror: !!t.noMirror, shared: t.shared || null, sharedWith: t.sharedWith || null,
  alloc: t.alloc || null, fixesOff: t.fixesOff || null, trial: !!t.trial,
  // The stated chance of profit at entry and, once closed, its outcome.
  pop: t.pop || null,
  // The management pack (2026-12-01): the position ledger and this run's
  // review, the scale-out plan and any part sold, and the lead step.
  ledger: t.ledger || null, review: t.review || null, scalePlan: t.scalePlan || null, scale: t.scale || null, restPnlPct: t.restPnlPct ?? null, lead: t.lead || null,
  // The strategy review pack (2026-12-02): the vehicle choice, the other
  // side held (net the book), the dip ladder step, the flow vote (log only)
  // and a Macro trade's high-yield read.
  vehicle: t.vehicle || null, netted: t.netted || null, stepOf: t.stepOf || null, step: t.step ?? null, topUpOf: t.topUpOf || null, ...(t.slices ? { slices: t.slices } : {}), flowVote: t.flowVote || null, hy: t.hy || null,
});

// A core engine against the S&P 500: what its holdings made (closed and
// open, in dollars) against the same money put in SPY on the day it first had
// a target. Days in T-bills earn nothing in the record (no interest is
// booked), which the page says.
// The money put in is the most the engine had in its holdings at once, at
// their entry cost (2026-12-11). It was the lot size times the holdings, but
// per-engine NAV sizing (2026-12-02) made the lot size a share of the account
// (about $1 million for the Trend follower) while the lots already held kept
// their old size ($50,000), so the page read the result on twenty times the
// money and showed it near zero. No holding yet: the lot size, as before.
export function corePeakUsd(trades) {
  const ev = [];
  for (const t of trades || []) {
    if (!t || t.outcome === "void") continue;
    const usd = positionUsd(t.contract), at = Date.parse(t.entryDate);
    if (!(usd > 0) || !Number.isFinite(at)) continue;
    ev.push([at, usd]);
    // Shares the core rebalance sold come off at their cost on the day.
    let left = usd;
    for (const p of t.scale?.why === "resize" ? t.scale.parts || [] : []) {
      const x = (Number(p.qty) || 0) * (Number(t.contract.mid) || 0), on = Date.parse(p.at);
      if (x > 0 && Number.isFinite(on)) { ev.push([on, -x]); left -= x; }
    }
    const out = Date.parse(t.exitDate);
    if (Number.isFinite(out)) ev.push([out, -left]);
  }
  // Sales before buys at one time: a monthly rotation sells, then buys.
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0, peak = 0;
  for (const [, d] of ev) { now += d; if (now > peak) peak = now; }
  return Math.round(peak);
}
function slotUseOf(spec, open, openUsd) {
  const own = (t) => !!spec?.setups?.[t.setup]?.pool;
  // A core engine in weekly parts (2027-01-11): each part fills the slots on
  // its own, so the count is the fullest part's names.
  const n = Math.max(0, ...open.map((t) => t.slices?.length || 0));
  if (n) return { used: Math.max(...Array.from({ length: n }, (_, k) => new Set(open.filter((t) => sliceOf(t, k) > 0).map((t) => t.symbol)).size)), twins: 0, trials: 0, pooled: 0, openUsd, ofParts: n };
  return { used: open.filter((t) => !t.twinOf && !t.trial && !t.topUpOf && !own(t)).length, twins: open.filter((t) => t.twinOf).length,
    trials: open.filter((t) => t.trial).length, pooled: open.filter((t) => !t.twinOf && !t.trial && own(t)).length, openUsd };
}
const coreUsd = (closed, open) => [...closed.filter((t) => t.outcome !== "void"), ...open].map(tradeUsd).filter(fin).reduce((a, x) => a + x, 0);
// The money an engine runs grew (the core rebalance, 2026-12-22: the Trend
// follower goes from about $50,000 to about $1 million in one day). Each
// stretch on about the same money is kept apart (`bench.steps`), so the weeks
// on the small lots are not read as if they had run on the big one, for the
// engine or for SPY. A new stretch starts when the most it ever held at once
// rises by more than BENCH_STEP; smaller rises stay in the stretch.
const BENCH_STEP = 1.25;
export function stepCoreBench(es, closed, open, { today, spyNow }) {
  const b = es?.bench, peak = b?.spy > 0 ? corePeakUsd([...closed, ...open]) : 0;
  if (!(peak > 0)) return null;
  const steps = (b.steps ||= [{ date: b.date, spy: b.spy, capital: peak, usd: 0 }]), last = steps[steps.length - 1];
  if (peak > last.capital * BENCH_STEP) { if (fin(spyNow) && spyNow > 0) steps.push({ date: today, spy: Math.round(spyNow * 100) / 100, capital: peak, usd: Math.round(coreUsd(closed, open)) }); }
  else if (peak > last.capital) last.capital = peak;
  return b;
}
function coreBench(es, spec, closed, open, spyNow) {
  const b = es?.bench;
  if (!b || !(b.spy > 0)) return null;
  const peak = corePeakUsd([...closed, ...open]);
  const capital = peak > 0 ? peak : Math.round((spec.lotUsd || 0) * (spec.top || spec.slots || 1));
  const usd = coreUsd(closed, open);
  const spyPct = fin(spyNow) && spyNow > 0 ? (spyNow / b.spy - 1) * 100 : null;
  const base = { since: b.date, spyThen: b.spy, spyNow: fin(spyNow) ? spyNow : null, capital, capitalFrom: peak > 0 ? "peak" : "lot", usd: Math.round(usd), spyPct: fin(spyPct) ? Math.round(spyPct * 10) / 10 : null };
  const steps = b.steps || [];
  if (steps.length < 2) return { ...base, pct: capital ? Math.round((usd / capital) * 1000) / 10 : null, spyUsd: fin(spyPct) ? Math.round((capital * spyPct) / 100) : null };
  // More than one stretch: the engine's % is chained stretch by stretch, and
  // SPY's dollars are each stretch's money times SPY's move in it.
  let mult = 1, spyUsd = 0;
  steps.forEach((s, i) => {
    const nx = steps[i + 1], endUsd = nx ? nx.usd : usd, endSpy = nx ? nx.spy : spyNow;
    mult *= 1 + (endUsd - s.usd) / s.capital;
    if (fin(endSpy) && endSpy > 0) spyUsd += s.capital * (endSpy / s.spy - 1);
  });
  return { ...base, capital: steps[steps.length - 1].capital, pct: Math.round((mult - 1) * 1000) / 10, spyUsd: fin(spyPct) ? Math.round(spyUsd) : null, steps: steps.map((s) => ({ date: s.date, capital: s.capital })) };
}

// The management pack (2026-12-01) on the page: each lead engine and what
// its lead step added (the closed lead trades' dollars less what the same
// trades made at their size before the step), each scale-out sale and what
// selling part added against holding all of it to the same exit, and the
// management runs.
export function managementView({ record, state, specs = ENGINES, manageOn = true, scaleOn = false }) {
  const closed = (record?.closed || []).filter((t) => t.outcome !== "void");
  const leads = LEAD_ENGINES.filter((id) => specs[id]).map((id) => {
    const lc = closed.filter((t) => t.engine === id && t.lead);
    const usd = lc.map(tradeUsd).filter(fin).reduce((a, x) => a + x, 0);
    const added = lc.reduce((a, t) => { const u = tradeUsd(t), m = Number(t.lead.mult); return fin(u) && m > 1 ? a + u * (1 - 1 / m) : a; }, 0);
    const own = state?.lead?.[id] || null;
    return { engine: id, name: engineName(id), on: specs[id].lead === true, off: own?.off || null, closed: lc.length, open: (record?.open || []).filter((t) => t.engine === id && t.lead).length,
      usd: Math.round(usd), addedUsd: Math.round(added), avgPct: own?.n ? Math.round((own.sum / own.n) * 10) / 10 : null };
  });
  // A core rebalance sale uses the same ledger but is not a scale-out.
  const isScale = (t) => t.scale && t.scale.why !== "resize";
  const sc = closed.filter((t) => isScale(t) && fin(t.scale.addedPct));
  const scaleAdded = sc.reduce((a, t) => a + (t.scale.addedPct / 100) * positionUsd(t.contract), 0);
  const manageRuns = (state?.runs || []).filter((r) => r.manage);
  return {
    leads, lead: BOOK.lead,
    scale: { on: !!scaleOn, rule: BOOK.scale, closed: sc.length, addedUsd: Math.round(scaleAdded), open: (record?.open || []).filter(isScale).length,
      waiting: (record?.open || []).filter((t) => t.scalePlan && !t.scale).length, recent: (state?.trims || []).filter((x) => x.why !== "resize").slice(0, 12) },
    manage: { on: !!manageOn, last: manageRuns[0] ? { iso: manageRuns[0].iso, closed: manageRuns[0].closed, trimmed: manageRuns[0].trimmed || 0 } : null, runs: manageRuns.length },
    reviewed: (record?.open || []).filter((t) => t.review).length,
  };
}

// Live against the history test, setup by setup (2026-11-17, the money-leak
// fixes): the engine's closed trades under its current hand-made rules (from
// the rules version its newest rules change started) beside the same setup
// in the committed history test ("as it runs"), options and share trades on
// rows of their own. `modelGain` setups carry the caveat that most of their
// history gain came from the option-price model (volatility read from past
// moves, which lags a shock), not from the funds moving their way.
export const LIVE_VS_HISTORY = Object.freeze({ minLive: 10, band: 5 });
const versionNum = (v) => { const m = /-(\d+)$/.exec(String(v || "")); return m ? Number(m[1]) : null; };
export function liveVsHistory(spec, es, closed, open, hist) {
  const rulesLog = es?.rulesFrom || (es?.log || []).find((l) => l.kind === "rules") || null;
  const fromV = versionNum(rulesLog?.v);
  const current = (t) => fromV == null || (versionNum(t.rulesVersion) ?? 0) >= fromV;
  const live = closed.filter(current), liveOpen = open.filter(current);
  const liveStats = engineStats(live);
  const pickRow = (rows, key) => (rows || []).find((r) => r.key === key) || null;
  const out = [];
  for (const [key, s] of Object.entries(spec.setups || {})) {
    if (s.retired) continue;
    // A paper trial is scored apart (engineStats `trials`), on one row.
    for (const inst of s.trial ? ["trial"] : ["option", "shares"]) {
      const block = (x) => (inst === "trial" ? x?.trials : inst === "shares" ? x?.shares : x);
      const L = pickRow(block(liveStats)?.bySetup, key);
      const H = pickRow(block(hist)?.bySetup, key);
      const openN = liveOpen.filter((t) => t.setup === key && (inst === "trial" ? !!t.trial : !t.trial && isSharesTrade(t) === (inst === "shares"))).length;
      if (!L && !H && !openN) continue;
      const n = L?.n || 0, diff = L && H && fin(L.avg) && fin(H.avg) ? Math.round((L.avg - H.avg) * 10) / 10 : null;
      const read = !H ? "no-history" : n < LIVE_VS_HISTORY.minLive ? "too-early" : diff > LIVE_VS_HISTORY.band ? "ahead" : diff < -LIVE_VS_HISTORY.band ? "behind" : "in-line";
      out.push({ key, label: s.label, instrument: inst === "trial" ? (s.straddle ? "option" : s.eventDesk ? (s.instrument === "both" ? "both" : "option") : "shares") : inst, trial: inst === "trial", modelGain: !!s.modelGain,
        live: { n, open: openN, winRate: L?.winRate ?? null, avg: L?.avg ?? null, usd: L?.usd ?? 0 },
        history: H ? { n: H.n, winRate: H.winRate ?? null, avg: H.avg ?? null } : null, diff, read });
    }
  }
  return { since: rulesLog ? { date: rulesLog.date, v: rulesLog.v } : null, rows: out };
}

// What a setup buys on its up side, for the page: "option", "shares" or "both".
function instrumentOfSetup(spec, key, s, shares) {
  if (spec.core) return "shares";
  if (s.instrument === "both" || s.instrument === "shares") return s.instrument;
  if (s.instrument === "options" || spec.instrument === "options") return "option";
  if (spec.instrument === "shares" || spec.instrument === "both") return spec.instrument;
  return s.calls === "shares" && shares ? "shares" : "option";
}
// Conviction sizing against flat sizing (2026-11-19): closed trades that
// carry a flat size, their dollars at the size taken and at the flat size.
export function sizingCompare(closed, open = []) {
  const sized = (closed || []).filter((t) => t.contract && (Number.isInteger(t.contract.flatQty) || Number.isInteger(t.contract.flatShares)) && t.outcome !== "void" && fin(t.optionPnlPct));
  const half = (rows) => ({ n: rows.length, usd: Math.round(rows.reduce((a, t) => a + (tradeUsd(t) || 0), 0)), flatUsd: Math.round(rows.reduce((a, t) => a + (flatTradeUsd(t) || 0), 0)),
    bigger: rows.filter((t) => sizeOf(t) > flatOf(t)).length, smaller: rows.filter((t) => sizeOf(t) < flatOf(t)).length });
  const opt = sized.filter((t) => !isSharesTrade(t)), shr = sized.filter(isSharesTrade);
  const openSized = (open || []).filter((t) => t.contract && (Number.isInteger(t.contract.flatQty) || Number.isInteger(t.contract.flatShares)));
  return { options: half(opt), shares: half(shr), open: openSized.length, ...sizeBuckets(sized, openSized) };
}
// Does the engine size well on its own? (2026-11-20, owner: "if we give it a
// wide range and our engine makes better decisions and sizes accordingly per
// conviction ... then I'm more confident"). The same closed, risk-sized
// trades split by the conviction multiplier (sized down / about flat / sized
// up) and, for options, by contracts bought, each with its win rate, average
// result in % and dollars. Labeled tests (fixed at one contract) are left
// out. `capped` counts trades whose size the contract cap set (recorded since
// 2026-11-20). A read needs SIZE_READ_MIN closed trades in both the sized-up
// and the sized-down group; until then it says so. 200 since 2026-12-23 (20
// before): with option results this spread out, 20 a side calls a coin flip a
// winner, and about 200 are needed for even odds of seeing a real 10-point gap.
export const SIZE_READ_MIN = PASS_RULE.sizeSide;
const MULT_BANDS = [["down", "Sized down (under 0.9x)", (m) => m < 0.9], ["flat", "About flat (0.9x to 1.1x)", (m) => m >= 0.9 && m <= 1.1], ["up", "Sized up (over 1.1x)", (m) => m > 1.1]];
const QTY_BANDS = [["1-2", 1, 2], ["3-5", 3, 5], ["6-10", 6, 10], ["11-17", 11, 17], ["18-25", 18, 25], ["26-50", 26, 50], ["51-100", 51, 100], ["over 100", 101, Infinity]];
const multOf = (t) => (fin(Number(t.contract?.size?.mult)) ? Number(t.contract.size.mult) : 1);
function bandStats(rows) {
  const n = rows.length, wins = rows.filter((t) => t.optionPnlPct > 0).length;
  return { n, winRate: n ? Math.round((wins / n) * 1000) / 10 : null, avg: n ? Math.round((rows.reduce((a, t) => a + t.optionPnlPct, 0) / n) * 100) / 100 : null,
    usd: Math.round(rows.reduce((a, t) => a + (tradeUsd(t) || 0), 0)), avgMult: n ? Math.round((rows.reduce((a, t) => a + multOf(t), 0) / n) * 100) / 100 : null };
}
function sizeRead(bands) {
  const up = bands.find((b) => b.key === "up"), down = bands.find((b) => b.key === "down");
  if (!up || !down || up.n < SIZE_READ_MIN || down.n < SIZE_READ_MIN) return { state: "too-few", need: SIZE_READ_MIN, up: up?.n || 0, down: down?.n || 0 };
  const gap = Math.round((up.avg - down.avg) * 100) / 100;
  return { state: gap > 0 ? "helps" : gap < 0 ? "hurts" : "even", gap, need: SIZE_READ_MIN, up: up.n, down: down.n };
}
function sizeBuckets(sized, open) {
  const rows = sized.filter((t) => !t.test && t.contract?.size?.mode === "risk");
  const byMult = (list) => {
    const bands = MULT_BANDS.map(([key, label, test]) => ({ key, label, ...bandStats(list.filter((t) => test(multOf(t)))) }));
    return { bands, read: sizeRead(bands) };
  };
  const opt = rows.filter((t) => !isSharesTrade(t)), shr = rows.filter(isSharesTrade);
  const byQty = QTY_BANDS.map(([label, lo, hi]) => ({ label, lo, hi, ...bandStats(opt.filter((t) => { const q = contractsOf(t.contract); return q >= lo && q <= hi; })) })).filter((b) => b.n || b.hi <= 25);
  const capOf = (list) => list.filter((t) => t.contract?.size?.capped === true).length;
  const openRisk = (open || []).filter((t) => !t.test && t.contract?.size?.mode === "risk");
  return { buckets: { options: byMult(opt), shares: byMult(shr), byQty, capped: { options: capOf(opt), recorded: opt.filter((t) => typeof t.contract?.size?.capped === "boolean").length, open: capOf(openRisk.filter((t) => !isSharesTrade(t))) } } };
}
const sizeOf = (t) => (isSharesTrade(t) ? Number(t.contract.shares) || 0 : contractsOf(t.contract));
const flatOf = (t) => (isSharesTrade(t) ? (Number.isInteger(t.contract.flatShares) ? t.contract.flatShares : Number(t.contract.shares) || 0) : (Number.isInteger(t.contract.flatQty) ? t.contract.flatQty : contractsOf(t.contract)));

// Every hand-made rules step up to the current one, oldest first, each with
// its rule card (expected effect, smallest useful effect, decision date;
// lib/engines/rule-cards.mjs) when it has one. An engine's first rules are
// listed only when they are new enough to need a card.
function rulesSteps(r, id, day) {
  const out = [];
  for (let x = r; x; x = x.before) {
    const step = { n: x.n || 1, date: x.date || null, note: x.note || "" }, card = cardView(id, step, day);
    if (step.n > 1 || card) out.unshift(card ? { ...step, card } : step);
  }
  return out;
}
export function buildEnginesView({ record, state, ctx, builtAtIso, mode = "on", off = new Set(), shares = true, allocator = "off", prior = null, spyNow = null, health = null, research = null, flagshipStats = null, out = null, specs = ENGINES, fixes = null, trials = null, optionUsd = BOOK.optionUsd, sizing = null, inst = null, variants = true, today = null, brakePriorRows = undefined, perRunTotal = BOOK.perRunTotal, leads = null, manageOn = true }) {
  const day = today || String(builtAtIso || "").slice(0, 10);
  const CLOSED_SHOWN = 80;
  const engines = ENGINE_IDS.map((id) => {
    const spec = specs[id] || ENGINES[id], es = state.engines?.[id] || null;
    const open = record.open.filter((t) => t.engine === id), closed = record.closed.filter((t) => t.engine === id);
    const stats = engineStats(closed);
    const arch = record.archive?.[id] || null, archShares = record.archiveShares?.[id] || null;
    const lv = es ? learnView(es, spec) : null;
    const openUsdOf = (list) => list.reduce((a, t) => a + (fin(t.optionPnlPct) && t.contract?.mid > 0 ? (t.optionPnlPct / 100) * positionUsd(t.contract) : 0), 0);
    const openOpt = open.filter((t) => !t.trial && !isSharesTrade(t)), openShr = open.filter((t) => !t.trial && isSharesTrade(t)), openTrial = open.filter((t) => t.trial);
    const { shares: shareStats, trials: trialStats, ...optStats } = stats;
    return {
      id, tag: spec.tag, name: spec.name, idea: spec.idea, reads: spec.reads, universe: spec.universe, slots: spec.slots, perRun: spec.perRun,
      // Exit pack (2026-11-27): an engine on time-only option exits shows
      // only its session limit (what its option trades open with).
      contract: spec.contract, exits: spec.optTimeExits === true ? optionExitsFor({ exits: spec.exits, optTimeExits: true }, null) : spec.exits, optTimeExits: spec.optTimeExits === true, noShareTarget: spec.noShareTarget === true, test: spec.test, forwardWhy: spec.forwardWhy || null, budgetX: spec.budgetX ?? null, onlySide: spec.onlySide || null,
      sideSlots: spec.sideSlots || null, standing: !!spec.standing, rules: spec.rules ? { n: spec.rules.n, date: spec.rules.date, note: spec.rules.note, steps: rulesSteps(spec.rules, id, day) } : null,
      rank: id === "fundamentals" && es ? rankView(es, open) : null,
      // The rank's weights in force (the quantamental pack, 2026-11-28).
      rankWeights: id === "fundamentals" ? spec.rankWeights || null : null,
      // Core engines: the monthly target, its log and the S&P comparison.
      core: !!spec.core, ...(spec.core && spec.resize && fin(spec.lotUsdBefore) ? { resize: spec.resize } : {}), lotUsd: spec.lotUsd || null, top: spec.top || null, funds: spec.funds || null, liveTest: !!spec.liveTest,
      ...(spec.core && spec.weekly ? { weekly: { from: spec.weekly.from, days: spec.weekly.days, on: weeklyOn(spec, day) } } : {}),
      holdings: spec.core ? { ...coreView(es, open, { days: weeklyOn(spec, day) ? spec.weekly.days : null, today: day }), bench: coreBench(es, spec, closed, open, spyNow) } : null,
      switchedOff: off.has(id),
      bar: { now: es?.bar ?? spec.bar.base, base: spec.bar.base, min: spec.bar.min, max: spec.bar.max },
      rulesVersion: lv?.rulesVersion || `${spec.tag}-1`, paused: es?.paused || null,
      setups: Object.entries(spec.setups).map(([key, s]) => {
        const st = es?.setups?.[key] || {}, row = lv?.setups?.find((x) => x.key === key) || null;
        const ins = instrumentOfSetup(spec, key, s, shares);
        return { key, label: s.label, how: s.how, exits: optTimeOnly(spec, key) ? (s.exits ? optionExitsFor(spec, key) : null) : s.exits || null, exitsAll: s.exits ? optionExitsFor(spec, key) : null, contract: s.contract || null, modelGain: !!s.modelGain,
          calls: ins === "option" ? "option" : ins, instrument: ins, retiredSides: s.retiredSides || [], test: !!s.test, needDowntrend: !!s.needDowntrend, switchedOff: !!s.switchedOff, crashStand: !!s.crashStand, trial: !!s.trial, logOnly: !!s.logOnly,
          state: s.retired ? (s.switchedOff ? "off" : "retired") : s.logOnly ? "logged" : st.muted ? (st.probation ? "shadow" : "muted") : "trading", since: st.since || null, startsOnShadow: !!s.probation, retired: !!s.retired, real: row?.real || null, shadow: row?.shadow || null, realShares: row?.realShares || null, shadowShares: row?.shadowShares || null };
      }),
      vsHistory: spec.core ? null : liveVsHistory(spec, es, closed, open, research?.learningOn?.engines?.[id] || null),
      // Money-leak fixes switched off that reach this engine (the history
      // test always runs with every fix on).
      fixesOff: spec.core || !fixes ? [] : ENGINE_FIXES.filter((f) => fixes[f.id] === false && f.engines.includes(id)).map((f) => f.id),
      sharesStopAtr: fin(spec.sharesStopAtr) ? spec.sharesStopAtr : null, sharesOwnStop: spec.sharesOwnStop !== false,
      instrument: spec.core ? "shares" : inst?.[id] || "default",
      // Conviction size against flat size (2026-11-19): the same closed
      // trades at each size, options and shares, since sizing began.
      sizing: spec.core ? null : sizingCompare(closed, open),
      standDown: lv?.cells || [],
      candidates: state.candidates?.[id] || [],
      open: open.map(tradeRow),
      closed: closed.slice(0, CLOSED_SHOWN).map((t) => ({ ...tradeRow(t), pop: compactPop(t.pop) })), closedTotal: closed.length + (arch?.n || 0),
      // Option trades at the top; share trades scored apart (null until the
      // engine has held one).
      stats: { ...optStats, maxDrawdownUsd: maxDrawdown(optStats.curve), openUsd: Math.round(openUsdOf(openOpt)), archived: arch },
      sharesStats: shareStats || openShr.length || archShares ? { ...(shareStats || summarize([])), maxDrawdownUsd: maxDrawdown(shareStats?.curve), open: openShr.length, openUsd: Math.round(openUsdOf(openShr)), archived: archShares } : null,
      // Paper trials (unproven setups, shares), scored apart from both.
      trialStats: trialStats || openTrial.length ? { ...(trialStats || summarize([])), maxDrawdownUsd: maxDrawdown(trialStats?.curve), open: openTrial.length, openUsd: Math.round(openUsdOf(openTrial)) } : null,
      // What holds a slot (2026-12-11), counted as the book's slot check
      // does (book.mjs consider()): a shares twin rides on its option trade,
      // a paper trial and a setup with its own pool (the fear test) keep
      // their own slots. The open result is every open trade's.
      slotUse: slotUseOf(spec, open, Math.round(openUsdOf(open))),
      shadow: { open: (es?.shadow?.open || []).map((t) => ({ symbol: t.symbol, side: t.side, setup: t.setup, score: t.score, entryDate: t.entryDate, optionPnlPct: t.optionPnlPct ?? null, why: t.shadowWhy || null,
        contract: isSharesTrade(t) ? { structure: "shares", shares: t.contract.shares, mid: t.contract.mid, optionType: "call" } : { strike: t.contract?.strike, expiry: t.contract?.expiry, mid: t.contract?.mid, optionType: t.contract?.optionType } })),
        closed: (es?.shadow?.closed || []).slice(0, 40), stats: summarize(es?.shadow?.closed || []) },
      learning: lv ? { log: lv.log, changes: lv.changes, shadowOpen: lv.shadow.open, shadowClosed: lv.shadow.closed, ...(lv.measureOnly ? { measureOnly: true, would: lv.would } : {}) } : null,
      history: research ? { raw: research.raw?.engines?.[id] || null, held: research.learningOff?.engines?.[id] || null, live: research.learningOn?.engines?.[id] || null } : null,
      replay: state.replay && !state.replay.error && !state.replay.skipped ? { raw: state.replay.raw?.engines?.[id] || null, held: state.replay.held?.engines?.[id] || null } : null,
    };
  });
  // Same-contract labels, one row per shared contract.
  const shared = [];
  const byKey = new Map();
  for (const t of record.open) { if (isSharesTrade(t)) continue; const k = contractKey(t.symbol, t.contract); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(t); }
  for (const [k, list] of byKey) {
    const flag = Object.entries(record.flagshipShared || {}).filter(([, rows]) => rows.some((r) => list.some((t) => t.tradeId === r.tradeId)));
    if (list.length < 2 && !flag.length) continue;
    const holder = list.find((t) => !t.noMirror) || null;
    const flagHolds = flag.length && list.every((t) => t.noMirror);
    shared.push({
      key: k, symbol: list[0].symbol, contract: { optionType: list[0].contract.optionType, strike: list[0].contract.strike, expiry: list[0].contract.expiry },
      heldBy: flagHolds ? { engine: FLAGSHIP.id, name: FLAGSHIP.name, tradeId: flag[0][0] } : holder ? { engine: holder.engine, name: engineName(holder.engine), tradeId: holder.tradeId } : null,
      alsoOn: [
        ...list.filter((t) => t !== holder || flagHolds).map((t) => ({ engine: t.engine, name: engineName(t.engine), tradeId: t.tradeId })),
        ...(flagHolds ? [] : flag.map(([id]) => ({ engine: FLAGSHIP.id, name: FLAGSHIP.name, tradeId: id }))),
      ],
    });
  }
  const compare = engines.map((e) => ({ id: e.id, name: e.name, tag: e.tag, core: e.core, open: e.core ? new Set(e.open.map((t) => t.symbol)).size : e.open.length, slots: e.slots, n: e.stats.n, winRate: e.stats.winRate, winRange: e.stats.winRange, avg: e.stats.avg, median: e.stats.median, usd: e.stats.usd, openUsd: e.stats.openUsd, profitFactor: e.stats.profitFactor, maxDrawdownUsd: e.stats.maxDrawdownUsd, bar: e.bar.now, rulesVersion: e.rulesVersion, paused: !!e.paused, switchedOff: e.switchedOff, shadowN: e.shadow.stats.n, shadowAvg: e.shadow.stats.avg,
    shares: e.sharesStats ? { open: e.sharesStats.open, n: e.sharesStats.n, winRate: e.sharesStats.winRate, avg: e.sharesStats.avg, usd: e.sharesStats.usd, openUsd: e.sharesStats.openUsd } : null,
    trials: e.trialStats ? { open: e.trialStats.open, n: e.trialStats.n, winRate: e.trialStats.winRate, avg: e.trialStats.avg, usd: e.trialStats.usd, openUsd: e.trialStats.openUsd } : null,
    slotUse: e.slotUse || null,
    bench: e.holdings?.bench ? { pct: e.holdings.bench.pct, spyPct: e.holdings.bench.spyPct, usd: e.holdings.bench.usd, spyUsd: e.holdings.bench.spyUsd, capital: e.holdings.bench.capital } : null }));
  // Totals: the signal engines' options and share trades, and the core
  // engines' holdings apart (a monthly fund or basket holding is a third unit).
  const isCore = (t) => !!ENGINES[t.engine]?.core;
  const all = record.closed.filter((t) => !t.trial && !isSharesTrade(t)), allShares = record.closed.filter((t) => !t.trial && isSharesTrade(t) && !isCore(t)), allCore = record.closed.filter(isCore), allTrials = record.closed.filter((t) => t.trial);
  // The Allocator: today's read of every signal-engine setup, and the dollar
  // line of the real trades it stamped (at its size against normal size).
  let alloc = null;
  if (allocator !== "off") {
    try {
      alloc = { ...allocView(state, prior, specs, SIGNAL_IDS, ctx?.regime?.cell || null, { mode: allocator, shares }),
        book: allocBook(record.closed.filter((t) => !isCore(t) && !t.trial), tradeUsd),
        held: SIGNAL_IDS.reduce((a, id) => a + (state.engines?.[id]?.shadow?.open || []).filter((t) => t.alloc && t.alloc.status === "closed").length, 0),
        history: research?.allocator || null, priorFrom: research?.allocPrior ? { from: research.allocPrior.from || null, to: research.allocPrior.to || null, n: research.allocPrior.n || null, pricing: research.allocPrior.pricing || "modeled", builtAt: research.allocPrior.generatedAt || null } : null };
    } catch (err) { alloc = { mode: allocator, error: firstLine(err) }; }
  }
  return {
    version: ENGINES_VERSION, builtAtIso, runIso: state.lastRunIso || builtAtIso, startDate: ENGINES_START, startedIso: record.startedIso || null,
    // Risk and conviction sizing and the fill basis (2026-11-19).
    sizing: sizing ? { mode: sizing.mode, budget: sizing.budget ?? null, conviction: !!sizing.conviction, maxQty: sizing.maxQty ?? BOOK.riskMaxQty, putMaxQty: sizing.mode === "risk" ? Math.min(sizing.maxQty ?? BOOK.riskMaxQty, sizing.putMaxQty ?? BOOK.putMaxQty) : null, maxQtyBefore: BOOK.riskMaxQtyBefore, wholeDte: BOOK.riskWholeDte, stopPad: BOOK.riskStopPad, skipX: BOOK.riskSkipX, sharesMaxUsd: sizing.sharesMaxUsd ?? BOOK.sharesMaxUsd, maxPremiumUsd: sizing.mode === "risk" ? sizing.maxPremiumUsd ?? BOOK.maxPremiumUsd : null, putMaxPremiumUsd: sizing.mode === "risk" ? Math.min(sizing.maxPremiumUsd ?? BOOK.maxPremiumUsd, sizing.putMaxPremiumUsd ?? BOOK.putMaxPremiumUsd) : null, convMin: BOOK.convMin, convMax: BOOK.convMax, weights: SIZE_WEIGHTS, optionUsd: sizing.optionUsd ?? null,
      compare: sizingCompare(record.closed.filter((t) => !ENGINES[t.engine]?.core), record.open.filter((t) => !ENGINES[t.engine]?.core)) } : null,
    fillBasis: fixes ? fixes.fillBasis !== false : false,
    fear: ctx?.fearGreed ? { score: ctx.fearGreed.score, asOf: ctx.fearGreed.asOf, stale: ctx.fearGreed.stale, source: ctx.fearGreed.source, below: BOOK.fearBelow } : null,
    mode, flagship: FLAGSHIP,
    book: { perRunTotal, maxCost: BOOK.maxCost, minMid: BOOK.minMid, maxSpreadPct: BOOK.maxSpreadPct, expiryExitSessions: BOOK.expiryExitSessions, reentrySessions: BOOK.reentrySessions,
      optionUsd: fin(optionUsd) && optionUsd > 0 ? optionUsd : null,
      shares: { on: !!shares, usd: BOOK.sharesUsd, costPct: BOOK.sharesCostPct * 2, stopAtr: BOOK.sharesStopAtr, targetAtr: BOOK.sharesTargetAtr, maxSessions: BOOK.sharesMaxSessions } },
    market: { regime: ctx?.regime || null, env: ctx?.env || null, macroState: ctx?.macroState || null, macroGross: ctx?.macroGross ?? null, macroEvent: ctx?.macroEvent || null,
      macro: ctx?.macro ? { y10: ctx.macro.y10, y10Chg: ctx.macro.y10Chg, nfci: ctx.macro.nfci, nfciChg: ctx.macro.nfciChg, usdChgPct: ctx.macro.usdChgPct, vix: ctx.macro.vix, vixLive: !!ctx.macro.vixLive, vixRatio: ctx.macro.vixRatio, dffChg: ctx.macro.dffChg, cpiYoy: ctx.macro.cpiYoy } : null },
    engines, compare,
    total: { ...summarize(all), open: record.open.filter((t) => !t.trial && !isSharesTrade(t)).length, shares: { ...summarize(allShares), open: record.open.filter((t) => !t.trial && isSharesTrade(t) && !isCore(t)).length },
      core: { ...summarize(allCore), open: record.open.filter(isCore).length },
      trials: { ...summarize(allTrials), open: record.open.filter((t) => t.trial).length } },
    allocator: alloc,
    flagshipStats,
    shared, flagshipShared: record.flagshipShared || {},
    // The management pack (2026-12-01): the lead engines, scale-out and the
    // management runs.
    management: safely(() => managementView({ record, state, specs, manageOn, scaleOn: !!fixes && fixes.scaleOut === true })),
    lastRun: out ? { trimmed: (out.trimmed || []).map((t) => t.tradeId), opened: out.opened.map((t) => t.tradeId), closed: out.closed.map((t) => ({ tradeId: t.tradeId, status: t.status, optionPnlPct: t.optionPnlPct })), shadowOpened: out.shadowOpened, shadowClosed: out.shadowClosed, changes: out.changes, errors: out.errors || [] } : null,
    runs: (state.runs || []).slice(0, 20), changes: (state.changesLog || []).slice(0, 60),
    health,
    research: research ? { version: research.version, generatedAt: research.generatedAt, data: research.data, notes: research.notes, windows: research.windows || WINDOWS, engines: research.engines, optionUsd: research.optionUsd ?? null } : null,
    replay: state.replay ? { date: state.replay.date, from: state.replay.from || null, to: state.replay.to || null, error: state.replay.error || null, skipped: state.replay.skipped || null } : null,
    closeLabels: CLOSE_LABEL,
    // The money-leak fixes (2026-11-17) and whether each is on.
    fixes: ENGINE_FIXES.map((f) => ({ id: f.id, label: f.label, engines: f.engines, step: f.step, on: fixes ? fixes[f.id] !== false : true })),
    // The paper trials (2026-11-19, more on 2026-11-20) and whether each is on.
    trialSwitches: ENGINE_TRIALS.map((t) => ({ id: t.id, label: t.label, engine: t.engine, setup: t.setup, date: t.date || null, on: trials ? trials[t.id] !== false : true })),
    liveVsHistory: LIVE_VS_HISTORY,
    // Check this stock (Owner controls): every scored row of the last run.
    checks: state.checks || null,
    // The scorecard pack (2026-11-21): the per-engine scorecard from the live
    // record, the loser brake's table and the variant shadows.
    scorecard: safely(() => buildScorecard(record, { today: day, history: research?.scorecard || null, specs })),
    brake: safely(() => ({ ...brakeView(state, brakePriorRows === undefined ? brakePrior(research?.scorecard) : brakePriorRows, { enabled: fixes ? fixes.loserBrake !== false : true }),
      priorFrom: research?.scorecard ? { from: research.scorecard.from, to: research.scorecard.to } : null })),
    variants: safely(() => ({ ...variantsView(state, record, { today: day, enabled: variants !== false }), runs: (state.variantRuns || []).slice(0, 10) })),
    // The earnings straddle trial (2026-11-27): each straddle as one row, both
    // legs together, and its switch.
    straddles: safely(() => ({ ...straddleRows(record), on: trials ? trials.straddle !== false : true, cheapX: STRADDLE.cheapX, perDay: STRADDLE.perDay, slots: STRADDLE.slots })),
  };
}

// The strategy review pack (2026-12-02) on the page: the put brake, the call
// relief, the theme cap's group shares and the switches.
export function reviewView({ record, views = {}, ctx = null, fixes = null, trials = null, specs = ENGINES, navPlan = null }) {
  const fr = fearRead(ctx || {});
  const groups = {};
  let all = 0, n = 0;
  for (const t of record?.open || []) {
    if (specs[t.engine]?.core || t.side === "put" || views[t.symbol]?.isEtf) continue;
    const u = heldUsd(t);
    if (!(u > 0)) continue;
    all += u; n++;
    const g = views[t.symbol]?.group || "Other";
    groups[g] = (groups[g] || 0) + u;
  }
  const on = (id) => (fixes ? fixes[id] !== false : true);
  return {
    putBrake: { on: on("fearPutBrake"), below: REVIEW.fearPutBelow, read: fr.ok ? { score: fr.score, asOf: fr.asOf, source: fr.source } : null, why: fr.ok ? null : fr.why, active: on("fearPutBrake") && fr.ok && fr.score < REVIEW.fearPutBelow },
    relief: { on: on("reliefTape"), ...(ctx?.relief || { active: false }) },
    theme: (() => {
      // With an account value the cap is a group's cost against the account
      // (navCapUsd); the share of the engine longs stays shown.
      const nav = Number.isFinite(navPlan?.nav) && Number.isFinite(navPlan?.caps?.themeUsd) ? navPlan : null;
      return { on: on("themeCap"), capPct: REVIEW.theme.capPct, minOpen: REVIEW.theme.minOpen, openLongs: n, usd: Math.round(all),
        ...(nav ? { basis: "account", nav: nav.nav, navCapUsd: nav.caps.themeUsd, navCapPct: Math.round((nav.caps.themeUsd / nav.nav) * 100) } : { basis: "engine-longs" }),
        groups: Object.entries(groups).map(([group, usd]) => ({ group, usd: Math.round(usd), pct: all > 0 ? Math.round((usd / all) * 100) : null,
          ...(nav ? { pctNav: Math.round((usd / nav.nav) * 1000) / 10, atCap: usd >= nav.caps.themeUsd } : { atCap: n >= REVIEW.theme.minOpen && all > 0 && Math.round((usd / all) * 100) >= REVIEW.theme.capPct }) })).sort((a, b) => b.usd - a.usd) };
    })(),
    oppositeHalf: { on: on("oppositeHalf"), mult: REVIEW.oppositeMult },
    dipLadder: { on: on("dipLadder"), ...REVIEW.dip, open: (record?.open || []).filter((t) => t.stepOf).length },
    ivVehicle: { on: on("ivVehicle") }, learnMeasure: { on: on("learnMeasure") },
    twinBudget: { on: on("twinBudget"), optionShare: TWIN.optionShare },
    trials: { flowScore: trials ? trials.flowScore !== false : true, hygCredit: trials ? trials.hygCredit !== false : true, qualityDip: trials ? trials.qualityDip !== false : true },
    hy: ctx?.macro && Number.isFinite(ctx.macro.hy) ? { oas: ctx.macro.hy, date: ctx.macro.hyDate, peak63: ctx.macro.hyPeak63, p80: ctx.macro.hyP80, sd: ctx.macro.hySd252, chg20: ctx.macro.hyChg20, ease: !!ctx.macro.hyEase } : null,
  };
}

// One page block that throws is shown as its error, not the whole page lost.
function safely(fn) { try { return fn(); } catch (err) { return { error: firstLine(err) }; } }

// Compact stats of the flagship record for the "All engines" comparison row.
export function flagshipCompare(acc) {
  if (!acc) return null;
  const closed = (Array.isArray(acc.closed) ? acc.closed : []).filter((t) => fin(num(t?.optionPnlPct)) && (t.outcome === "win" || t.outcome === "loss" || t.outcome === "flat"));
  const p = closed.map((t) => Number(t.optionPnlPct)), wins = p.filter((x) => x > 0).length;
  return { id: FLAGSHIP.id, name: FLAGSHIP.name, open: Array.isArray(acc.open) ? acc.open.length : 0, n: p.length, winRate: p.length ? Math.round((wins / p.length) * 1000) / 1000 : null, avg: p.length ? Math.round((p.reduce((a, b) => a + b, 0) / p.length) * 10) / 10 : null };
}
