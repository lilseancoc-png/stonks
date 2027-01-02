// Strategy engines: the book. One step (a) marks every open engine trade and
// shadow trade and closes the ones whose exit rule fired, (b) lets each
// engine learn from what closed, and (c) opens new trades from this run's
// candidates inside each engine's slots. The live bake calls it at the 11:00
// and 15:30 ET decision runs with chain quotes; the history test calls it with
// modeled quotes. Same code, so a rule can't behave differently in the two.
//
// Same-contract rule (owner, 2026-11-15): when the exact contract (ticker,
// expiry, strike, call/put) is already held by another engine or by Top
// Picks, the new trade is still recorded on its own engine's record, labeled
// "held by <engine>", and is not bought a second time in Webull
// (`noMirror`). The holder's trade is labeled "also held by <engine>".
//
// Share trades (2026-11-17): the call side of a setup marked
// `calls: "shares"` buys BOOK.sharesUsd of stock instead of a call
// (sharesContract). It is marked at the stock price, its result is the stock
// move less 0.1% of costs, it exits on stock levels (the setup's own stop or
// 2 ATR under the entry, whichever is higher; Technicals since 2026-11-17: 3
// ATR under the entry and no setup stop; the setup's own target or 3 ATR
// over it), the setup's thesis and event exits, or after 20 sessions. The same-contract
// rule does not apply to it, and the Webull mirror (options only) leaves it
// out: it is a paper record line only.
//
// Core engines (2026-11-17, lib/engines/core.mjs): the Trend follower and the
// Momentum basket keep a standing monthly target. It is brought up to date at
// the top of each step, a holding the new target drops closes as "rotate",
// and the target's names open as share lots of the engine's own size
// (`lotUsd`). They have no stops or targets, never learn, and do not count
// against the book's per-run limit (which exists for the Webull mirror's
// time budget; share trades never reach Webull).
//
// Option size (2026-11-17): an option trade buys about BOOK.optionUsd of
// premium (`contract.qty` contracts, at least one); a trade without `qty` is
// one contract. Results in % are per contract either way.
//
// The Allocator (lib/engines/allocator.mjs) reads each signal-engine
// candidate's record in today's market: a setup that loses there is held
// back (tracked as a shadow trade) and every trade carries the size the
// Allocator would give it (`alloc`).
//
// Honest paper trades (2026-11-19, docs/engines.md "Honest paper trades"):
//   - fill basis: a new option trade (live quotes) books the ask going in and
//     the bid coming out (`fill`, `contract.entryFill`); stops, targets and
//     the trailing exit still fire on the mid (`markPnlPct`), only the booked
//     result (`optionPnlPct`) changes. Trades opened before keep the mid.
//   - risk sizing: 1 to 200 contracts and at most $200,000 of premium (a put 100 and $100,000; Owner Settings ENGINES_MAX_QTY, ENGINES_MAX_PREMIUM_USD, ENGINES_PUT_MAX_QTY, ENGINES_PUT_MAX_PREMIUM_USD; 25 until 2026-11-23, 10 until 2026-11-20) or a share count sized to the risk (at most ENGINES_SHARES_MAX_USD, $250,000)
//     budget, times the conviction multiplier; `size` on the trade says why,
//     `contract.qty` / `contract.flatQty` (shares: `shares` / `flatShares`)
//     keep the conviction size and the flat size apart. A contract dearer
//     than twice the budget is not bought; a call side buys shares instead.
//   - "both": an option trade plus a shares twin (`twinOf`), scored apart,
//     taking one slot between them.
//   - a setup with its own `pool` (the extreme-fear test) has its own slots,
//     run limit and one-trade-per-name rule; `ownFills` keeps it off any
//     contract another trade holds, so it always gets its own Webull fills.
//
// Owner controls (2026-11-19, lib/owner-controls.mjs): the live run passes
// `controls` (the stop, the avoid and watch lists, the risk dial and the
// account limits). Stop and Avoid open nothing (not even a shadow trade),
// Avoid with "close" closes a name's open trades as "owner-avoid" (counted,
// never learned from), Watch moves a name to the front of each engine's
// queue, the dial scales size and moves the entry bar, and the limits hold
// back a trade that would pass them. The history test passes none.
// They come before the pool, twin and sizing steps: Stop and Avoid hold
// every new trade, the dial scales the sized option trade and its twin.
//
// Pure. No network, no AI.

import { ENGINES, ENGINE_IDS, ENGINE_FIXES, BOOK, FLAGSHIP, REVIEW, TWIN, NOT_COUNTED, engineName, instrumentFor, isSharesTrade, sideMaxQty, sideMaxPremiumUsd, premiumMaxQty, normalizeSharesMaxUsd, newsBlock, eventBlock, creditBlock, unlockBlock, creditSizeMult, storyBlock, storySizeMult, evGateRead, tapeRead, optionExitsFor, optTimeOnly, CLOSE_ENTRY_SETUPS } from "./config.mjs";
import { EVALUATORS, evalMacro, thesisCheck, withSkips, isRetiredCand, fearRead, flowScore } from "./signals.mjs";
import { contractKey, dteOf, expiryExitDate, sharesContract, positionUsd, exitFill, sizeOption, sizeShares, convictionRead, contractsOf, openSharesOf, heldUsd, ridesAlong } from "./contracts.mjs";
import { newEngineState, observe, adapt, adaptMeasure, rulesVersion, adoptRules } from "./learn.mjs";
import { standRank } from "./rank.mjs";
import { standCore, evalCore, markCoreViews, coreSizeCheck, coreTopUp, partDrops, splitLots, sliceOf, readToday } from "./core.mjs";
import { allocObserve, allocDecide, allocKey, allocStamp, emptyAlloc } from "./allocator.mjs";
import { tradeUsd } from "./record.mjs";
import { avoidCloses, tradeStamp, scaleContract, LIMIT_LABEL } from "../owner-controls.mjs";
import { isNeverTrade, neverTradeNote, isSharesOnly, sharesOnlyNote } from "../never-trade.mjs";
import { brakeObserve, brakeRead, brakeMult, brakeWhy, brakeKeyOf, BRAKE_ENGINES } from "./brake.mjs";
import { etClock, sessionsBetween } from "../us-equity-calendar.mjs";
import { engineSplitFactor, applyEngineSplit, splitHoldRuns } from "./split.mjs";
import { hedgePauseWhy, bounceSkipWhy } from "./hedge.mjs";
import { openStraddles } from "./straddle.mjs";
import { openEventTrades, eventExitDue, isEventDeskTrade } from "./event-desk-trades.mjs";
import { navLimitWhy, reportRiskPerShare, tradeRiskUsd } from "./nav-sizing.mjs";
import { gateKindOf, foldGatePast } from "./gate-shadow.mjs";
import { followReportDate } from "./report-reread.mjs";

const fin = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => (fin(x) ? Math.round(x * 10) / 10 : null);
const r2 = (x) => (fin(x) ? Math.round(x * 100) / 100 : null);

const ET_ID = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "2-digit", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
// TAG:SYMBOL-C|P|S-MM/DD/YY-HH:MM (entry time, ET; S = a share trade). The
// tag keeps two engines that open the same name in the same run apart; the
// rest matches Top Picks.
// A setup with its own pool (the extreme-fear test, 2026-11-19, "-XF") and
// every paper trial (all of them since 2026-12-23) add their own `idSuffix`
// from config.mjs, so their trades never share an ID with the engine's own
// trade on the same name in the same run. Trades opened before keep their ID.
export function engineTradeId(tag, symbol, side, entryIso, { shares = false, suffix = null } = {}) {
  const p = {};
  for (const x of ET_ID.formatToParts(new Date(entryIso))) p[x.type] = x.value;
  return `${tag}:${symbol}-${shares ? "S" : side === "put" ? "P" : "C"}-${p.month}/${p.day}/${p.year}-${p.hour}:${p.minute}${suffix ? `-${suffix}` : ""}`;
}

export function emptyRecord() { return { version: 1, builtAtIso: null, startedIso: null, open: [], closed: [], archive: {}, flagshipShared: {} }; }
export function emptyState() { return { version: 1, engines: {}, runs: [], lastRunIso: null }; }

export const outcomeOf = (pnl) => { if (!fin(pnl)) return "void"; const p = Math.round(pnl * 10) / 10; return p === 0 ? "flat" : p > 0 ? "win" : "loss"; };

// Closes that are not the engine's own rule: no re-entry pause, learning,
// Allocator, brake or lead count (an Owner close, a hard block, news, and the
// Webull settles of 2026-12-11).
const CLOSE_NOT_ENGINE = new Set(["owner-avoid", "never-trade", "news-close", "webull-missed", "owner-hand-close"]);
// A trade the Owner sold by hand at Webull (webull-settle) is closed at that
// sale's price, so the record shows what the account got (not counted).
function settleAtPrice(t, px) {
  const entry = Number(t.contract?.mid);
  if (!(px > 0) || !(entry > 0)) return;
  t.lastMid = r2(px); t.markSource = "webull-hand";
  let booked = (px / entry - 1) * 100 - (Number(t.contract?.costPct) || 0);
  if (t.fill && Number(t.fill.entry) > 0 && !isSharesTrade(t)) { booked = (px / Number(t.fill.entry) - 1) * 100; t.lastBid = r2(px); t.fill.exitBasis = "webull-hand"; }
  t.optionPnlPct = r1(booked);
}

// Mark one trade with a quote. Returns the close reason, or null to hold.
// priceOnly (extended-hours passes, lib/webull-session.mjs): a share trade
// marked on a pre-market, after-hours or overnight price checks only its
// price exits (stop, take-profit, trail, stock stop, target); sessions, time,
// event and thesis exits wait for the next regular-session run.
// optionWait (midday options, 2026-12-22, ENGINES_OPTION_MIDDAY): before 12:00
// ET an option trade's two unhurried exits, the days-to-expiry exit on its day
// and the time limit on the session it is reached, wait for the 12:00 ET run
// (tighter spreads). A day late already, they close at once; every price,
// event and thesis exit is unchanged.
function markAndCheck(t, q, { today, late, nowMs, view, priceOnly = false, optionWait = false }) {
  const entry = Number(t.contract?.mid);
  const wait = optionWait && !isSharesTrade(t);
  const exitDay = expiryExitDate(t.contract?.expiry), dteDue = !!exitDay && today >= exitDay && !(wait && today === exitDay);
  // No quote this run (the name's chain did not load): hold, unless the
  // contract has reached its pre-expiry exit day (the mirror closes the paper
  // position that day whatever the record says) or its last day has passed;
  // then it closes at its last mark.
  if (!(entry > 0) || !q || !(q.mid > 0)) {
    const d0 = dteOf(t.contract?.expiry, nowMs);
    // An earnings straddle with no quote on its sale day waits one session
    // for one, then closes at its last mark.
    // An event desk trade with no quote waits up to a day past its exit for
    // one, then closes at its last mark.
    return fin(d0) && d0 <= 0 ? "expired" : dteDue ? "dte-exit" : t.sellOn && today > t.sellOn ? "after-report"
      : isEventDeskTrade(t) && fin(t.eventDesk.exitMs) && nowMs > t.eventDesk.exitMs + 86400000 ? "after-event"
      : fin(t.sellAtMs) && nowMs > t.sellAtMs + 86400000 ? "month-end" : null;
  }
  // A share trade's result is the stock move less its round-trip cost.
  // `pnl` is the mark at the mid: every exit below fires on it.
  const pnl = (q.mid / entry - 1) * 100 - (Number(t.contract?.costPct) || 0);
  t.lastMid = r2(q.mid); t.lastSpot = r2(q.spot); t.markSource = q.source || null;
  // Fill basis (2026-11-19): the booked result is what selling at the bid
  // would get against what the ask cost (`fill.entry`).
  let booked = pnl;
  if (t.fill && Number(t.fill.entry) > 0 && !isSharesTrade(t)) {
    const ex = exitFill(q, t.contract);
    if (ex) { booked = (ex.px / Number(t.fill.entry) - 1) * 100; t.lastBid = r2(ex.px); t.fill.exitBasis = ex.basis; }
    t.markPnlPct = r1(pnl);
  }
  t.optionPnlPct = r1(booked);
  // Best and worst marks stay at the mid (the trailing exit reads them).
  t.hiPct = r1(Math.max(t.hiPct ?? pnl, pnl)); t.loPct = r1(Math.min(t.loPct ?? pnl, pnl));
  if (!priceOnly && t.lastMarkDate !== today) { if (today > String(t.entryDate).slice(0, 10)) t.sessions = (t.sessions || 0) + 1; t.lastMarkDate = today; }
  if (priceOnly) {
    const x = t.exits || {};
    if (fin(x.tp) && pnl >= x.tp) return "take-profit";
    if (fin(x.stop) && pnl <= x.stop) return "stop";
    if (fin(x.trailArm) && fin(x.trailGive) && (t.hiPct ?? 0) >= x.trailArm && pnl <= t.hiPct - x.trailGive) return "trail";
    if (fin(t.stopLevel) && q.spot > 0 && q.spot <= t.stopLevel) return "stock-stop";
    if (fin(t.targetLevel) && q.spot > 0 && q.spot >= t.targetLevel) return "target";
    return null;
  }
  const dte = dteOf(t.contract.expiry, nowMs);
  if (fin(dte) && dte <= 0) return "expired";
  if (dteDue) return "dte-exit";
  // The earnings straddle trial (lib/engines/straddle.mjs): both legs are
  // sold at the first run on the report's reaction day, whatever they show.
  if (t.sellOn && today >= t.sellOn) return "after-report";
  // The event desk's trades (event-desk-trades.mjs) are sold at the 11:00 ET
  // run after their event, whatever they show (a share trade's stock stop
  // below still closes it first).
  if (eventExitDue(t, nowMs)) return "after-event";
  // The month-end trial (month-end.mjs) is sold on the month's last session.
  if (fin(t.sellAtMs) && nowMs >= t.sellAtMs) return "month-end";
  const x = t.exits || {};
  if (fin(x.tp) && pnl >= x.tp) return "take-profit";
  if (fin(x.stop) && pnl <= x.stop) return "stop";
  // Trailing exit: once the trade has been up `trailArm`, close when it gives
  // back `trailGive` points from its best mark.
  if (fin(x.trailArm) && fin(x.trailGive) && (t.hiPct ?? 0) >= x.trailArm && pnl <= t.hiPct - x.trailGive) return "trail";
  const call = t.side !== "put";
  if (fin(t.stopLevel) && q.spot > 0 && (call ? q.spot <= t.stopLevel : q.spot >= t.stopLevel)) return "stock-stop";
  if (fin(t.targetLevel) && q.spot > 0 && (call ? q.spot >= t.targetLevel : q.spot <= t.targetLevel)) return "target";
  // `exitEarly` (logic audit fix, 2026-11-21, ENGINES_FIX_RUNIN_EARLY): the
  // trade closes at whichever run comes first on its last day, so a late or
  // missed afternoon run never holds it through the report.
  if (t.exitBy && (today > t.exitBy || (today === t.exitBy && (late || t.exitEarly)))) { if (today > t.exitBy) t.exitLate = true; return "event-exit"; }
  const thesis = thesisCheck(t, view);
  if (thesis) return thesis;
  if (fin(x.maxSessions) && (t.sessions || 0) >= x.maxSessions && !(wait && (t.sessions || 0) === x.maxSessions)) return "time";
  return null;
}
// One closed real trade's bookkeeping: onto the record, the last review, and
// (for the engine's own exits) the re-entry pause, learning, the Allocator's
// and the brake's counts and the lead record. Shared by stepBook and the
// extended-hours pass (stepSessionBook).
function settleClose(state, record, out, t, status, { nowIso, today, view, allocCount }) {
  closeTrade(t, status, nowIso); record.closed.unshift(t); out.closed.push(t);
  // The last review says why it closed; the ledger stays with open trades.
  if (t.ledger || t.review) { t.review = { ...reviewTrade(t, { nowIso, view, verdict: "exit" }), why: status }; delete t.ledger; }
  const es = state.engines[t.engine];
  // An Owner close is not the engine's rule: no cooldown, no learning. A
  // paper trial is kept apart from the engine's learning and its re-entry
  // pause, so it can't hold back the engine's own setups.
  if (!CLOSE_NOT_ENGINE.has(status) && es) {
    if (!t.trial && t.outcome === "loss") (es.cooldown ||= {})[t.symbol] = today;
    if (!t.trial && t.outcome !== "void") observe(es, t);
    allocCount(t);
    leadObserve(state, t, out, today);
  }
}

// The extended-hours pass (2026-12-07, lib/webull-session.mjs): marks each
// open signal-engine SHARE trade on a pre-market, after-hours or overnight
// price and closes the ones that hit a price exit. Nothing opens, nothing
// learns beyond the closes themselves, options and core holdings are not
// touched (options trade 09:30-16:00 only; core engines rebalance monthly).
// quotes: { SYM: { mid, spot, source } }.
export function stepSessionBook(state, record, { nowIso, today, quotes = {}, specs = ENGINES, allocator = { mode: "off" }, brake = null, session = null } = {}) {
  const out = { opened: [], closed: [], trimmed: [], marked: 0, shadowOpened: 0, shadowClosed: 0, changes: [], errors: [] };
  state.engines ||= {}; record.open ||= []; record.closed ||= [];
  const allocMode = allocator?.mode || "off";
  const allocCount = (t) => {
    if (allocMode !== "off" && !specs[t.engine]?.core && !t.trial && t.outcome !== "void") allocObserve(state, t);
    if (brake) brakeObserve(state, t, specs);
  };
  const nowMs = Date.parse(nowIso);
  const keep = [];
  for (const t of record.open) {
    const q = quotes[t.symbol];
    if (!isSharesTrade(t) || specs[t.engine]?.core || !q || !(q.mid > 0) || isNeverTrade(t.symbol)) { keep.push(t); continue; }
    let status = null;
    unblend(t);
    try { status = markAndCheck(t, { mid: q.mid, spot: q.spot > 0 ? q.spot : q.mid, source: q.source || null }, { today, nowMs, priceOnly: true }); out.marked++; }
    catch (err) { out.errors.push(`mark ${t.tradeId}: ${String(err?.message || err).split("\n")[0]}`); }
    blend(t);
    if (status) { t.extendedExit = { session: session || null, at: nowIso, source: q.source || null }; settleClose(state, record, out, t, status, { nowIso, today, view: null, allocCount }); }
    else keep.push(t);
  }
  record.open = keep;
  record.builtAtIso = nowIso;
  return out;
}

const fundStamp = (rk) => ({ rank: rk.rank, of: rk.n ?? null, score: rk.score ?? null, e: rk.e ?? null, q: rk.q ?? null, p: rk.p ?? null, eZone: rk.eZone || null, asOf: rk.asOf || null });
function closeTrade(t, status, nowIso) {
  t.exitDate = nowIso; t.exitSpot = t.lastSpot ?? null; t.exitMid = t.lastMid ?? null;
  if (t.fill && t.lastBid != null) t.fill.exit = t.lastBid;
  t.status = status; t.outcome = NOT_COUNTED.has(status) ? "void" : outcomeOf(t.optionPnlPct);
  // A trade that sold part at its scale-out: what selling part added against
  // holding all of it to this exit.
  if (t.scale && fin(t.restPnlPct)) t.scale.addedPct = r1(t.optionPnlPct - t.restPnlPct);
  return t;
}

// Undoes closeTrade for a "webull-missed" trade put back on the record. Its
// ledger is written again from its own exits at the next mark, and the
// sessions it was off count toward its time limit (that mark adds the last).
function reopenTrade(t, nowIso, today) {
  const off = t.lastMarkDate ? sessionsBetween(t.lastMarkDate, today) : 0;
  if (off > 1) t.sessions = (t.sessions || 0) + off - 1;
  t.putBack = { at: nowIso, offSince: t.exitDate || null };
  for (const k of ["exitDate", "exitSpot", "exitMid", "status", "outcome", "webullSettle", "review"]) delete t[k];
  if (t.fill) delete t.fill.exit;
  if (t.scale) delete t.scale.addedPct;
  if (t.pop?.res) { t.pop = { ...t.pop }; delete t.pop.res; }
  return t;
}

// ---------------------------------------------------------------------------
// The management pack (2026-12-01, owner: "make the engines actively manage
// their positions ... always justify their positions and review them
// constantly"). Three parts, all in the book so the history test runs them
// the same way:
//   * the position ledger (tradeLedger): what would end the trade and the
//     plan for it, written at entry from the trade's own exits;
//   * the review (reviewTrade): every mark (now also the 10:00 and 13:30 ET
//     builds, runEngines manageOnly) says hold / trim / exit and names the
//     closest limit;
//   * scale-out (scalePlanFor / scaleOutCheck, ENGINES_SCALE_OUT): part of a
//     winning trade is sold once, the rest runs to its own exits.
// No adds, no hedges, no pairs: each signal is still one entry.
// ---------------------------------------------------------------------------
const money = (v) => `$${Math.round(v * 100) / 100}`;
// The setup's own check (signals.mjs thesisCheck), in words.
function thesisWords(t) {
  if (t.engine === "fundamentals" && /^rank-/.test(String(t.setup || ""))) return `leaves the ${t.side === "put" ? "bottom" : "top"} third of the Fundamentals rank`;
  if (t.engine === "earnings" && t.setup === "drift") return "gives back the whole reaction day";
  if (ENGINES[t.engine]?.core) return t.slices ? "drops out of the target of every part of the engine that holds it (one part is checked each week)" : "drops out of the engine's monthly target (checked at the monthly re-pick)";
  return null;
}
// Which part of a new trade the scale-out sells, if any (BOOK.scale). Option
// trades only on time-only exits (Reversion and Macro); share trades on every
// signal engine. Never a core holding, a paper trial, a labeled test or an
// earnings straddle leg (they keep the rules they were tested with).
const SCALE_ENGINES = new Set(ENGINE_FIXES.find((f) => f.id === "scaleOut")?.engines || []);
export function scalePlanFor(t, spec, sdef = {}) {
  if (!t?.contract || !SCALE_ENGINES.has(t.engine) || spec?.core || spec?.scaleOut === false || sdef?.trial || sdef?.test || t.straddle || t.side === "put" && isSharesTrade(t)) return null;
  const S = BOOK.scale;
  if (isSharesTrade(t)) {
    const px = Number(t.contract.mid), atr = Number(t.entryAtr);
    if (!(Number(t.contract.shares) >= S.minShares) || !(px > 0) || !(atr > 0)) return null;
    const at = r2(px + S.sharesAtr * atr);
    return { kind: "shares", at, frac: S.sharesFrac, text: `sell a third of the shares at ${money(at)} (${S.sharesAtr} ATR over the entry), hold the rest to its own exits` };
  }
  if (!optTimeOnly(spec, t.setup) || contractsOf(t.contract) < S.minQty) return null;
  return { kind: "option", atPct: S.optAtPct, frac: S.optFrac, text: `sell half the contracts the first time the option is up ${S.optAtPct}% at the mid, hold the rest to the session limit` };
}
// What would end the trade and the plan for it (T1). Display and review
// only: markAndCheck still decides every exit.
export function tradeLedger(t) {
  const inv = [], plan = [];
  const call = t.side !== "put", shr = isSharesTrade(t), x = t.exits || {};
  if (fin(t.stopLevel)) inv.push({ kind: "price", at: t.stopLevel, text: `stock ${call ? "at or under" : "at or over"} ${money(t.stopLevel)}` });
  if (fin(x.stop)) inv.push({ kind: "premium", at: x.stop, text: `down ${Math.abs(x.stop)}% at the mid` });
  const th = thesisWords(t);
  if (th) inv.push({ kind: "thesis", text: th });
  if (t.exitBy) inv.push({ kind: "event", at: t.exitBy, text: `closed before the report (by ${t.exitBy})` });
  if (t.sellOn) inv.push({ kind: "event", at: t.sellOn, text: `sold on the report's reaction day (${t.sellOn})` });
  if (fin(t.sellAtMs)) inv.push({ kind: "event", at: t.sellDate, text: `sold on the month's last session (${t.sellDate})` });
  if (fin(x.maxSessions)) inv.push({ kind: "time", at: x.maxSessions, text: `held ${x.maxSessions} sessions at most` });
  if (!shr && t.contract?.expiry) { const d = expiryExitDate(t.contract.expiry); if (d) inv.push({ kind: "expiry", at: d, text: `closed by ${d}, ahead of expiry` }); }
  if (fin(x.tp)) plan.push({ kind: "exit", text: `take the gain at +${x.tp}%` });
  if (fin(t.targetLevel)) plan.push({ kind: "exit", text: `sell at the target ${money(t.targetLevel)}` });
  if (fin(x.trailArm) && fin(x.trailGive)) plan.push({ kind: "exit", text: `once up ${x.trailArm}%, sell on a ${x.trailGive}-point give-back` });
  if (t.scalePlan) plan.push({ kind: "trim", text: t.scalePlan.text });
  if (!plan.length) plan.push({ kind: "hold", text: ENGINES[t.engine]?.core ? "hold while it stays in the monthly target" : "hold to the limits above" });
  plan.push({ kind: "no-add", text: "no adds: one entry per signal" });
  return { inv, plan };
}
// This run's review of an open trade (T1): the verdict and what is closest.
export function reviewTrade(t, { nowIso, view = null, verdict = "hold" } = {}) {
  const prev = t.review || null, near = [];
  const spot = Number(t.lastSpot), atr = Number(t.entryAtr) > 0 ? Number(t.entryAtr) : Number(view?.f?.atr);
  if (fin(t.stopLevel) && spot > 0) {
    const gap = t.side === "put" ? t.stopLevel - spot : spot - t.stopLevel;
    near.push({ kind: "price", d: atr > 0 ? gap / atr : null, text: atr > 0 ? `${r1(gap / atr)} ATR from its stop` : `${money(Math.abs(gap))} from its stop` });
  }
  const x = t.exits || {};
  if (fin(x.stop) && fin(t.markPnlPct ?? t.optionPnlPct)) near.push({ kind: "premium", text: `${r1((t.markPnlPct ?? t.optionPnlPct) - x.stop)} points above its ${x.stop}% stop` });
  if (fin(x.maxSessions)) near.push({ kind: "time", left: Math.max(0, x.maxSessions - (t.sessions || 0)), text: `${Math.max(0, x.maxSessions - (t.sessions || 0))} sessions left` });
  if (t.exitBy) near.push({ kind: "event", text: `closes by ${t.exitBy}` });
  if (fin(t.sellAtMs)) near.push({ kind: "event", text: `sold on ${t.sellDate}` });
  if (t.scalePlan && !t.scale) near.push({ kind: "trim", text: t.scalePlan.kind === "shares" ? `trims a third at ${money(t.scalePlan.at)}` : `trims half at +${t.scalePlan.atPct}%` });
  return { at: nowIso, n: (prev?.n || 0) + 1, verdict, pnl: r1(t.optionPnlPct), near: near.slice(0, 4).map((r) => r.text) };
}
// Restore the unsold part's own result before a mark, and blend the sold
// part back in after it, so `optionPnlPct` stays the whole trade's result
// (the sold part at its scale-out price, the rest at this mark) and every
// reader (learning, the Allocator, the brake, the dollar totals) sees it.
const unblend = (t) => { if (t.scale && fin(t.restPnlPct)) t.optionPnlPct = t.restPnlPct; };
function blend(t) {
  if (!t.scale || !fin(t.optionPnlPct)) return;
  const f = Number(t.scale.frac);
  t.restPnlPct = t.optionPnlPct;
  if (fin(f) && fin(t.scale.pnlPct)) t.optionPnlPct = r1(f * t.scale.pnlPct + (1 - f) * t.restPnlPct);
}
// Fire the scale-out when its level is reached (once per trade).
export function scaleOutCheck(t, q, { nowIso, today }) {
  const p = t.scalePlan;
  if (!p || t.scale || !q || !(q.mid > 0)) return null;
  const entry = Number(t.contract?.mid);
  if (!(entry > 0)) return null;
  let of, hit;
  if (p.kind === "option") {
    of = contractsOf(t.contract);
    hit = (q.mid / entry - 1) * 100 - (Number(t.contract.costPct) || 0) >= p.atPct;
  } else {
    of = Number(t.contract.shares) || 0;
    hit = Number(q.mid) >= Number(p.at);
  }
  if (!hit) return null;
  const qty = Math.floor(of * p.frac + 1e-9);
  if (qty < 1 || qty >= of) return null;
  t.scale = { at: nowIso, date: today, kind: p.kind, of, qty, frac: Math.round((qty / of) * 10000) / 10000, pnlPct: r1(t.optionPnlPct), px: r2(p.kind === "option" ? (t.lastBid ?? q.mid) : q.mid), mid: r2(q.mid), spot: r2(q.spot) };
  t.restPnlPct = t.optionPnlPct;
  return t.scale;
}
// Sells `qty` shares of an open core lot (the core rebalance, 2026-12-22).
// The same ledger as a scale-out (`t.scale`), so the blended result, the
// dollars and the Webull mirror's part-sale all follow; unlike a scale-out it
// can happen again in a later month, so the sold parts are added together.
// `drop` (the weekly parts, 2027-01-11): a part of the engine left the name.
export function sellCorePart(t, qty, q, { nowIso, today, drop = false }) {
  const of = Number(t.contract?.shares) || 0, was = t.scale || null, had = was ? Number(was.qty) || 0 : 0;
  if (!(qty >= 1) || had + qty >= of || !q || !(q.mid > 0)) return null;
  const rest = was && fin(t.restPnlPct) ? t.restPnlPct : t.optionPnlPct, total = had + qty;
  const sold = was && fin(was.pnlPct) ? (had * was.pnlPct + qty * rest) / total : rest;
  const part = { at: nowIso, qty, px: r2(q.mid), pnlPct: r1(rest), ...(drop ? { drop: true } : {}) };
  t.scale = { at: nowIso, date: today, kind: "shares", why: "resize", of, qty: total, frac: Math.round((total / of) * 1e6) / 1e6, pnlPct: r2(sold), px: r2(q.mid), mid: r2(q.mid), spot: r2(q.spot), n: (was?.n || (was ? 1 : 0)) + 1, last: qty, parts: [...(was?.parts || []), part] };
  t.restPnlPct = rest;
  t.optionPnlPct = r1(t.scale.frac * t.scale.pnlPct + (1 - t.scale.frac) * rest);
  return t.scale;
}
// The lead step's own record (BOOK.lead): it switches itself off for an
// engine once enough lead trades have closed badly.
function leadObserve(state, t, out, today) {
  const L = BOOK.lead, p = Number(t.optionPnlPct);
  if (!t.lead || t.outcome === "void" || !fin(p)) return;
  const s = ((state.lead ||= {})[t.engine] ||= { n: 0, sum: 0, sumSq: 0, off: null });
  s.n++; s.sum = r2(s.sum + p); s.sumSq = r2(s.sumSq + p * p);
  if (s.off || s.n < L.offN) return;
  const avg = s.sum / s.n, sd = Math.sqrt(Math.max(0, (s.sumSq - s.n * avg * avg) / (s.n - 1))), tv = sd > 0 ? avg / (sd / Math.sqrt(s.n)) : null;
  if (avg < 0 && fin(tv) && tv < L.offT) {
    s.off = { date: today, n: s.n, avg: r1(avg), t: r2(tv) };
    out.changes.push({ engine: t.engine, kind: "lead-off", text: `Lead step switched off: ${s.n} lead trades closed averaging ${r1(avg)}% (t ${r2(tv)}). Its share trades go back to normal size and slots.` });
  }
}

// input:
//   nowIso, today (ET date), late (afternoon run), views { SYM: view }, ctx,
//   quote(trade) -> { mid, spot, source } | null,
//   pick(view, side, spec, candidate) -> contract | { skip },
//   flagshipOpen: [{ tradeId, symbol, contract }], coverage: Set | null,
//   mode: "on" | "pause", off: Set of engine ids that open nothing,
//   learn: bool, engines: ids to run (default all), maxTotal: per-run cap,
//   shares: false puts every setup on options (ENGINES_SHARES=0),
//   closedKept: closed rows kept before folding (the history test keeps all),
//   specs: the engine registry (live: engineSpecs() with the Owner Settings
//     fixes; what-if tests pass their own),
//   allocator: { mode: "on" | "advise" | "off", prior } (the Allocator; its
//     prior is the history test's record, null in the history test itself).
//     Not passed: off (the live run passes the ENGINES_ALLOCATOR switch).
//   optionUsd: premium an option trade buys (BOOK.optionUsd; null = one
//     contract, the size before 2026-11-17), used when `sizing` is not given,
//   sizing: { mode: "risk", budget, conviction } (2026-11-19) or
//     { mode: "premium", optionUsd } / { mode: "one" },
//   fillBasis: true books new option trades at the ask and the bid (needs
//     quotes with a bid and ask: the history test's modeled prices have
//     none and keep their own cost),
//   fearGreed: { score, asOf, source, stale } for the extreme-fear test (also
//     read from ctx.fearGreed),
//   fixesOff: ids of the money-leak fixes switched off (each new trade is
//     stamped with the ones that reach its engine).
//   controls: the Owner controls in force (activeControls() plus `limits`
//     from accountLimits()); null = none (the history test).
//   optionWait: true before 12:00 ET on a full trading day (midday options,
//     2026-12-22, ENGINES_OPTION_MIDDAY): no option trade opens, and an
//     option's time and days-to-expiry exits wait. Never passed by the
//     history test.
//   closeViews: { SYM: view } read through today's finished bar, for setups
//     marked `closeEntry` at the after-close run (ENGINES_CLOSE_ENTRY); null
//     on every other run.
//   runInReread: an open run-in trade's sale day follows its report date
//     (lib/engines/report-reread.mjs); live runs only.
//   heldHalf: false = a shares twin never counts as holding its stock, even
//     after its option closed (ENGINES_HELD_HALF off; true everywhere else).
//   splitBars: (symbol) -> daily bars [{ t, c }] turns on the stock split
//     guard (lib/engines/split.mjs, 2026-11-20); the live run passes it, the
//     history test (split-adjusted bars, no gaps) does not.
export function stepBook(state, record, input) {
  const { nowIso, today, late = false, views = {}, ctx = {}, quote, pick, flagshipOpen = [], coverage = null,
    mode = "on", off = new Set(), learn = true, engines = ENGINE_IDS, maxTotal = BOOK.perRunTotal, closedKept = BOOK.closedKept, specs = ENGINES, shares = true,
    allocator = { mode: "off", prior: null }, optionUsd = BOOK.optionUsd, fixesOff = [], fillBasis = false, controls = null, splitBars = null,
    brake = null, gate = null, newsCloses = null, navPlan = null, gateShadow = false, entryCheck = null, sharesOnly = false, webullSettle = null, optionWait = false, closeViews = null, runInReread = false, heldHalf = true } = input;
  const rides = (t) => ridesAlong(t, record.open, heldHalf);
  const sizing = input.sizing || (optionUsd > 0 ? { mode: "premium", optionUsd } : { mode: "one" });
  const ctl = controls || null, lim = ctl?.limits || null, dial = ctl?.dial && ctl.dial.level !== "normal" ? ctl.dial : null;
  // Safer: one new trade a run across the book.
  const runCap = dial?.perRun ? Math.min(maxTotal, dial.perRun) : maxTotal;
  const allocMode = allocator?.mode || "off", allocPriorRows = allocator?.prior || null;
  const nowMs = Date.parse(nowIso);
  state.engines ||= {}; record.open ||= []; record.closed ||= [];
  if (allocMode !== "off") state.alloc ||= emptyAlloc(today);
  const out = { opened: [], closed: [], trimmed: [], shadowOpened: 0, shadowClosed: 0, changes: [], candidates: {} };
  for (const id of engines) {
    state.engines[id] ||= newEngineState(specs[id]);
    // A rule change made by hand (not by the learning layer) bumps the
    // engine's rules version once, with a note in its change log.
    const made = adoptRules(state.engines[id], specs[id], today);
    if (made) out.changes.push({ engine: id, ...made });
  }
  // Fundamentals: bring the standing rank up to date and put each stock's
  // place on its view, before any trade is marked (a holding that left its
  // third closes this run) or opened.
  if (engines.includes("fundamentals")) {
    try {
      // The rank's weights are the engine's (the quantamental pack,
      // 2026-11-28, ENGINES_FUN_WEIGHTS; a new weighting re-ranks every stock).
      const rk = standRank(state.engines.fundamentals, views, { today, coverage, weights: specs.fundamentals?.rankWeights, stockPay: specs.fundamentals?.stockPay !== false });
      for (const sym of rk.order) { const v = views[sym]; if (v?.fund) v.fund.rank = { ...rk.rows[sym], n: rk.n }; }
    } catch (err) { out.errors = [...(out.errors || []), `fundamentals rank: ${String(err?.message || err).split("\n")[0]}`]; }
  }
  // Core engines: the monthly target, and each name's place in it on its view
  // (a holding the new month's target drops closes this run as "rotate").
  for (const id of engines) {
    if (!specs[id]?.core) continue;
    try {
      const es = state.engines[id];
      standCore(es, id, views, ctx, { today, spec: specs[id] }); markCoreViews(views, id, es);
      splitLots(es, id, record.open);
      // The S&P 500 price the day the engine first had a target: its live
      // record is read against the same money left in SPY from that day.
      if (es.core && !es.bench && views.SPY?.spot > 0) es.bench = { date: today, spy: r2(views.SPY.spot) };
    }
    catch (err) { out.errors = [...(out.errors || []), `${id} target: ${String(err?.message || err).split("\n")[0]}`]; }
  }
  // The Allocator counts every finished signal-engine trade, real or shadow.
  // The loser brake (2026-11-21) keeps its own table of the same closes
  // (with the sum of squares, for its t value), whether or not it is on.
  const allocCount = (t) => {
    if (allocMode !== "off" && !specs[t.engine]?.core && !t.trial && t.outcome !== "void") allocObserve(state, t);
    if (brake) brakeObserve(state, t, specs);
  };

  // Put back (2026-12-22, owner: a pick missed because of the stuck sale stays
  // on the record): a trade closed as "webull-missed" that Webull's ledger now
  // names "held" opens again as it was, with its own entry and exits. Its next
  // mark is this run's, so a stop or target crossed while it was off closes it
  // at today's price. Not when the engine has bought that stock again since.
  out.putBack = [];
  if (webullSettle && typeof webullSettle.get === "function") for (const t of record.closed.filter((x) => x.status === "webull-missed" && webullSettle.get(x.tradeId)?.kind === "held")) {
    // A trade opened later, not the option's own share twin or another one put back now.
    const again = (x) => x.engine === t.engine && x.symbol === t.symbol && !x.putBack && Date.parse(x.entryDate) > Date.parse(t.entryDate);
    if (!engines.includes(t.engine) || specs[t.engine]?.core || record.open.some((x) => x.tradeId === t.tradeId || again(x))) continue;
    record.closed.splice(record.closed.indexOf(t), 1);
    record.open.push(reopenTrade(t, nowIso, today)); out.putBack.push(t);
    if (state.day?.date === today) (state.day.start ||= {})[t.tradeId] = Math.round(tradeUsd(t) || 0);
  }

  // The open book's result at the start of the day (the last marks before
  // today's first run), for the daily loss stop.
  if (ctl && state.day?.date !== today) state.day = { date: today, start: Object.fromEntries(record.open.map((t) => [t.tradeId, Math.round(tradeUsd(t) || 0)])) };

  // Stock split guard: rescale a trade's dollar levels before it is marked
  // when the tape moved by a split ratio since its last mark, so a split
  // never reads as a loss (or trips a stop). The quote is taken again after
  // the rescale (an option's strike changed).
  out.splits = [];
  const markQuote = (t) => {
    const q = quote(t);
    if (!splitBars || !q || !(q.spot > 0)) return q;
    const prev = t.lastSpot ?? t.entrySpot;
    const lastDate = t.lastSpot != null && t.lastMarkDate ? t.lastMarkDate : String(t.entryDate || "").slice(0, 10);
    let k = null, bars = null;
    try { bars = splitBars(t.symbol); k = engineSplitFactor({ lastSpot: prev, lastDate, spot: q.spot, bars, today }); }
    catch { k = null; }
    if (!k) {
      // A gap of about a split ratio that nothing confirms yet: hold the
      // trade unmarked for a few runs (split.mjs splitHoldRuns), then mark it.
      const max = splitHoldRuns(prev, q.spot, { lastDate, today });
      if (max > 0 && (t.splitHold || 0) < max) {
        t.splitHold = (t.splitHold || 0) + 1;
        out.splits.push({ tradeId: t.tradeId || null, symbol: t.symbol, factor: null, held: t.splitHold, of: max, shadow: !!t.shadow });
        return null;
      }
      if (max > 0) {
        // Marked as a real move after the hold: flagged for a look.
        t.splitUnconfirmed = { date: today, from: prev, to: q.spot };
        out.splits.push({ tradeId: t.tradeId || null, symbol: t.symbol, factor: null, marked: true, shadow: !!t.shadow });
      }
      delete t.splitHold;
      return q;
    }
    delete t.splitHold;
    applyEngineSplit(t, k, nowIso);
    out.splits.push({ tradeId: t.tradeId || null, symbol: t.symbol, factor: Math.round(k * 10000) / 10000, shadow: !!t.shadow });
    return quote(t);
  };

  // (a) Mark and close. `coreQuotes`: this run's mark of each core holding.
  const stillOpen = [], coreQuotes = new Map();
  for (const t of record.open) {
    // The after-close run (sharesOnly, 2026-12-07): option trades wait for
    // the next regular session, when they can be sold.
    if (!engines.includes(t.engine) || (sharesOnly && !isSharesTrade(t))) { stillOpen.push(t); continue; }
    let status = null, qt = null;
    if (coverage && !coverage.has(t.symbol)) status = "left-coverage";
    else {
      // A trade whose mark throws stays open untouched this run (named in
      // out.errors) so the other trades still get their stops and targets.
      if (runInReread) followReportDate(t, views[t.symbol]?.earn, today); // a run-in's sale day follows its report date
      unblend(t);
      try { qt = markQuote(t); status = markAndCheck(t, qt, { today, late, nowMs, view: views[t.symbol], optionWait }); }
      catch (err) { blend(t); out.errors = [...(out.errors || []), `mark ${t.tradeId}: ${String(err?.message || err).split("\n")[0]}`]; stillOpen.push(t); continue; }
      blend(t);
    }
    // The Owner put the stock on Avoid with "close open trades" after this
    // trade opened: it closes at this run's mark.
    if (!status && ctl && avoidCloses(ctl, t.symbol, t.entryDate)) status = "owner-avoid";
    // News against open trades (lib/news-positions.mjs): a buyout of the
    // company or a clear thesis killer closes the trade at this run's mark.
    // Like an Owner close, it is not the engine's rule: no cooldown, no learning.
    if (!status && newsCloses && typeof newsCloses.get === "function" && newsCloses.has(t.tradeId)) {
      status = "news-close";
      const why = newsCloses.get(t.tradeId);
      t.newsClose = { rule: why?.rule || null, title: String(why?.title || "").slice(0, 160) };
    }
    // Webull settles (lib/engines/webull-settle.mjs, 2026-12-11): the Webull
    // paper account never filled this trade, or the Owner sold it there by
    // hand. It closes as not counted (a hand sale at the sale price), so the
    // record matches the account and no metric moves. It wins over the
    // trade's own exit on the same run (the account never held it, or had
    // already sold it). Signal engines only: a core engine's standing target
    // is re-read monthly and would buy again.
    const ws = status !== "left-coverage" && webullSettle && typeof webullSettle.get === "function" && !specs[t.engine]?.core ? webullSettle.get(t.tradeId) : null;
    if (ws && (ws.kind === "missed" || ws.kind === "hand-close")) {
      status = ws.kind === "missed" ? "webull-missed" : "owner-hand-close";
      if (ws.kind === "hand-close") { unblend(t); settleAtPrice(t, Number(ws.price)); blend(t); }
      t.webullSettle = { kind: ws.kind, ...(ws.kind === "hand-close" ? { price: r2(Number(ws.price)) } : {}), at: ws.at || null };
    }
    // The never-trade list (lib/never-trade.mjs, 2026-11-23): a hard block in
    // code that no switch lifts. A trade on a listed name closes at this
    // run's mark, whatever the Owner controls say. It wins over the trade's
    // own exit on the same run (a Rotation fund dropped from the target for
    // being listed would otherwise read "swapped at the monthly check").
    if (isNeverTrade(t.symbol) && status !== "left-coverage" && !t.webullSettle) status = "never-trade";
    if (status) {
      settleClose(state, record, out, t, status, { nowIso, today, view: views[t.symbol], allocCount });
    } else {
      // Scale-out (ENGINES_SCALE_OUT): part of a winner sold once; then the
      // run's review of the trade. A trade opened before 2026-12-01 has no
      // ledger: it is written from its own exits the first time it is read.
      // Switched off: a plan already on a trade waits and sells nothing.
      if (specs[t.engine]?.scaleOut !== false && scaleOutCheck(t, qt, { nowIso, today })) out.trimmed.push(t);
      if (!t.ledger) t.ledger = tradeLedger(t);
      if (t.ledger) t.review = reviewTrade(t, { nowIso, view: views[t.symbol], verdict: t.scale?.at === nowIso ? "trim" : "hold" });
      if (specs[t.engine]?.core && qt?.mid > 0) {
        coreQuotes.set(t.tradeId, qt);
        if (readToday(state.engines[t.engine], t, today)) t.targetOn = today; // still in the target read today (core.mjs)
      }
      stillOpen.push(t);
    }
  }
  record.open = stillOpen;
  // The core rebalance (2026-12-22, ENGINES_CORE_RESIZE; core.mjs
  // coreSizeCheck): once a month a holding that stays in the target is judged
  // against the month's size. What is over is sold here; what is under is
  // bought after the engines' own entries. After the mark pass, so a stock
  // split is already in the share counts, and a holding with no mark this run
  // (no price, or a gap that looks like a split) waits. Only while the
  // engines trade: paused or switched off, the holdings are left as they are.
  // With the weekly parts (2027-01-11, ENGINES_CORE_WEEKLY) the check is by
  // part, and the shares of a name one part dropped while another keeps it
  // are sold here too; like a holding the whole target drops, in any mode.
  const resize = {};
  for (const id of engines) {
    if (!specs[id]?.core) continue;
    try {
      const es = state.engines[id], cuts = new Map();
      const rz = mode === "on" && !input.marksOnly && !off.has(id) ? coreSizeCheck(id, views, es, specs[id], record.open, { nowIso, marked: coreQuotes }) : { adds: [], cuts: [] };
      resize[id] = rz;
      // One sale a lot a run, whatever its parts sell.
      for (const c of [...partDrops(id, es, record.open, { marked: coreQuotes }), ...rz.cuts]) (cuts.get(c.tradeId) || cuts.set(c.tradeId, []).get(c.tradeId)).push(c);
      for (const [tradeId, list] of cuts) {
        const t = record.open.find((x) => x.tradeId === tradeId), n = Math.round(list.reduce((a, c) => a + c.shares, 0) * 1e4) / 1e4, drop = list.some((c) => c.drop);
        if (n >= openSharesOf(t)) { record.open = record.open.filter((x) => x !== t); settleClose(state, record, out, t, list.every((c) => c.drop) ? "rotate" : "resize", { nowIso, today, view: views[t.symbol], allocCount }); }
        else {
          if (!sellCorePart(t, n, coreQuotes.get(tradeId), { nowIso, today, drop })) continue;
          if (t.ledger) t.review = reviewTrade(t, { nowIso, view: views[t.symbol], verdict: "trim" });
          out.trimmed.push(t);
        }
        for (const c of list) {
          if (t.slices && Number.isInteger(c.part)) t.slices[c.part] = Math.max(0, Math.round((sliceOf(t, c.part) - c.shares) * 1e4) / 1e4);
          if (c.sized) { c.sized.done = nowIso; c.sized.shares = (c.sized.shares || 0) - c.shares; }
        }
      }
    } catch (err) { out.errors = [...(out.errors || []), `${id} rebalance: ${String(err?.message || err).split("\n")[0]}`]; }
  }
  for (const id of engines) {
    const es = state.engines[id]; es.shadow ||= { open: [], closed: [] };
    const keep = [];
    for (const t of es.shadow.open) {
      if (sharesOnly && !isSharesTrade(t)) { keep.push(t); continue; }
      let qs = null;
      if (runInReread) followReportDate(t, views[t.symbol]?.earn, today);
      unblend(t);
      const status = isNeverTrade(t.symbol) ? "never-trade" : coverage && !coverage.has(t.symbol) ? "left-coverage" : markAndCheck(t, (qs = markQuote(t)), { today, late, nowMs, view: views[t.symbol], optionWait });
      blend(t);
      // A shadow trade sells part the same way, so a gate is scored against
      // the trade it held back as that trade would have been managed.
      if (!status && specs[id]?.scaleOut !== false) scaleOutCheck(t, qs, { nowIso, today });
      if (status) {
        closeTrade(t, status, nowIso); out.shadowClosed++;
        if (t.outcome !== "void" && status !== "never-trade") { if (!t.gateHold) { observe(es, t, { shadow: true }); allocCount(t); } es.shadow.closed.unshift(compactShadow(t)); }
      } else keep.push(t);
    }
    es.shadow.open = keep;
    if (es.shadow.closed.length > BOOK.shadowClosedKept) {
      // Gate-held trades cut from the kept list go into running totals first,
      // so the gate scoreboard keeps every trade it ever scored (2026-12-04).
      es.shadow.gatePast = foldGatePast(es.shadow.gatePast, es.shadow.closed.slice(BOOK.shadowClosedKept));
      if (!Object.keys(es.shadow.gatePast).length) delete es.shadow.gatePast;
      es.shadow.closed.length = BOOK.shadowClosedKept;
    }
  }

  // (b) Learn. A core engine runs a fixed monthly rule and does not learn.
  // Measure-only (strategy review pack, 2026-12-02; ENGINES_LEARN_MEASURE):
  // the same rules run on a copy (es.learnWould) and only record what they
  // would change; the live engine keeps its base bar, no pause, no
  // stand-down and no learned mute (lib/engines/learn.mjs adaptMeasure).
  if (learn) for (const id of engines) {
    if (specs[id]?.core) continue;
    const es = state.engines[id], measure = specs[id]?.learnMeasure !== false;
    if (!measure && es.learnWould) delete es.learnWould;
    const step = measure ? adaptMeasure : adapt;
    for (const c of step(es, specs[id], { today, parts: typeof learn === "object" ? learn : null })) out.changes.push({ engine: id, ...c });
  }

  // A marks-only step (the history test's close-of-day mark) stops here.
  if (input.marksOnly) { record.builtAtIso = nowIso; record.startedIso ||= nowIso; state.lastRunIso = nowIso; return out; }

  // (c) Candidates and entries. Who holds which contract right now.
  const holders = new Map();
  for (const f of flagshipOpen) if (f?.symbol && f?.contract?.strike && (f.contract.structure || "long") === "long") holders.set(contractKey(f.symbol, { ...f.contract, optionType: f.contract.optionType || f.side }), { engine: FLAGSHIP.id, tradeId: f.tradeId });
  for (const t of record.open) if (!t.noMirror && !isSharesTrade(t)) { const k = contractKey(t.symbol, t.contract); if (!holders.has(k)) holders.set(k, { engine: t.engine, tradeId: t.tradeId, trade: t }); }
  // A Top Picks trade opened on a contract an engine already held: label the
  // engine's trade (the mirror keeps the engine's position and skips the copy).
  record.flagshipShared ||= {};
  for (const f of flagshipOpen) {
    if (!f?.symbol || !f?.contract?.strike) continue;
    const k = contractKey(f.symbol, { ...f.contract, optionType: f.contract.optionType || f.side });
    for (const t of record.open) {
      if (contractKey(t.symbol, t.contract) !== k) continue;
      const fl = (record.flagshipShared[f.tradeId] ||= []);
      // engineRole: "holder" = the engine bought it first (Webull holds the
      // engine's position and skips the Top Picks copy); "follower" = Top
      // Picks holds it and the engine's trade is recorded without a second buy.
      if (!fl.some((x) => x.tradeId === t.tradeId)) fl.push({ engine: t.engine, tradeId: t.tradeId, engineRole: t.noMirror ? "follower" : "holder", since: nowIso });
      if (!t.noMirror && !(t.sharedWith || []).some((x) => x.tradeId === f.tradeId)) (t.sharedWith ||= []).push({ engine: FLAGSHIP.id, tradeId: f.tradeId, since: nowIso });
    }
  }
  const liveFlag = new Set(flagshipOpen.map((f) => f.tradeId));
  for (const id of Object.keys(record.flagshipShared)) if (!liveFlag.has(id)) delete record.flagshipShared[id];

  // The book's per-run limit (BOOK.perRunTotal) is shared by all engines, so
  // the new trades are handed out in turns: each engine takes at most one per
  // pass, and the engine that goes first moves on by one every run
  // (state.turn). Until 2026-11-16 the engines ran to completion in registry
  // order, which left the last ones (Flow, Reversion) nothing on a busy run.
  let total = 0, trialRun = 0;
  const queues = {};
  // Account limits (Owner Settings, all off until set): what is already used.
  const etDay = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? etClock(ms).date : null; };
  let newToday = lim?.newPerDay != null ? [...record.open, ...record.closed].filter((t) => !specs[t.engine]?.core && etDay(t.entryDate) === today).length : 0;
  let dayPnl = null;
  if (lim?.dayLossUsd != null) {
    const start = state.day?.date === today ? state.day.start || {} : {};
    dayPnl = 0;
    // Signal engines only: the core engines' standing monthly book is not counted.
    for (const t of record.closed) { if (specs[t.engine]?.core || etDay(t.exitDate) !== today || t.outcome === "void") continue; dayPnl += (tradeUsd(t) || 0) - (start[t.tradeId] || 0); }
    for (const t of record.open) { if (!specs[t.engine]?.core) dayPnl += (tradeUsd(t) || 0) - (start[t.tradeId] || 0); }
    dayPnl = Math.round(dayPnl);
  }
  const limitWhy = (spec, c, contract) => {
    if (!lim?.any) return null;
    const usd = positionUsd(contract), shr = contract?.structure === "shares";
    if (!spec.core && lim.dayLossUsd != null && dayPnl <= -lim.dayLossUsd) return `account limit: ${LIMIT_LABEL.dayLossUsd} reached ($${Math.abs(dayPnl).toLocaleString("en-US")} down today)`;
    if (!spec.core && lim.newPerDay != null && newToday >= lim.newPerDay) return `account limit: ${lim.newPerDay} ${LIMIT_LABEL.newPerDay} reached`;
    if (!shr && lim.openUsd != null) {
      const open = record.open.filter((t) => !isSharesTrade(t)).reduce((a, t) => a + heldUsd(t), 0);
      if (open + usd > lim.openUsd) return `account limit: ${LIMIT_LABEL.openUsd} ($${Math.round(lim.openUsd).toLocaleString("en-US")}) would be passed`;
    }
    // Open engine stock (2026-11-23, on at $1,000,000 unless set): every open
    // share trade at cost, core holdings and paper trials included.
    if (shr && lim.sharesUsd != null && !(navPlan && !lim.sharesSet)) {
      const open = record.open.filter((t) => isSharesTrade(t)).reduce((a, t) => a + heldUsd(t), 0);
      if (open + usd > lim.sharesUsd) return `account limit: ${LIMIT_LABEL.sharesUsd} ($${Math.round(lim.sharesUsd).toLocaleString("en-US")}) would be passed`;
    }
    if (lim.nameUsd != null) {
      const name = record.open.filter((t) => t.symbol === c.symbol).reduce((a, t) => a + heldUsd(t), 0);
      if (name + usd > lim.nameUsd) return `account limit: ${LIMIT_LABEL.nameUsd} on ${c.symbol} ($${Math.round(lim.nameUsd).toLocaleString("en-US")}) would be passed`;
    }
    return null;
  };
  for (const id of engines) {
    const spec = specs[id], es = state.engines[id];
    let list = [], skips = [];
    const closeSkips = [];
    // A retired setup opens nothing and is not listed (its open trades still
    // run to their exits above). The rule code drops it before it can cancel
    // or add to another setup on the same name.
    // A retired side ("squeeze|put", 2026-11-19) is kept out the same way.
    const retired = new Set(Object.entries(spec.setups || {}).flatMap(([k, s]) => [...(s.retired ? [k] : []), ...(s.retiredSides || []).map((side) => `${k}|${side}`)]));
    // Can a call signal be swapped for shares (the run-in's `buyShares`)? Only
    // with share trades on and no instrument chosen by hand for the engine or
    // the setup ("options" means options), or when the engine buys shares
    // anyway and the run-in may buy them alone (`bothShares`, 2026-12-30;
    // before, very rich options bought nothing).
    const swapToShares = canSwapToShares(spec, shares) || (!!shares && ["both", "shares"].includes(spec.instrument) && spec.setups?.["run-in"]?.bothShares === true);
    const ectx = { ...ctx, ...(retired.size ? { retired } : {}), setups: spec.setups || {}, swapToShares, ...(spec.shortVolPoints === true ? { shortVolPoints: true } : {}), ...(spec.wallTarget === true ? { wallTarget: true } : {}) };
    try {
      // withSkips also returns the setups that matched but that today's price
      // move ruled out (the chasing filter), so the page can list them.
      ({ skips } = withSkips(() => {
        if (id === "macro") list = evalMacro(ectx);
        else if (spec.core) list = evalCore(id, views, es, spec, record.open);
        else for (const view of Object.values(views)) {
          // A fund outside coverage (the sector funds Momentum can hold,
          // 2026-11-21) is for the core engines only.
          if (!view || !view.f || view.aux) continue;
          if (spec.universe === "stocks" && view.isEtf) continue;
          if (spec.universe === "etfs" && !view.isEtf) continue;
          // One name that throws is left out of this engine's run, not the
          // whole engine (2026-11-20).
          let found;
          // Close entries (2026-12-22): at the after-close run a setup in
          // CLOSE_ENTRY_SETUPS is read on today's finished bar, never on
          // yesterday's (that signal had its morning). No close view for the
          // name (today's bar is not in): the usual read stands.
          const cv = CLOSE_ENTRY_SETUPS[id] ? closeViews?.[view.sym] : null, atClose = (k) => CLOSE_ENTRY_SETUPS[id].includes(k.setup);
          try {
            if (!cv) found = EVALUATORS[id](view, ectx);
            else {
              const usual = withSkips(() => EVALUATORS[id](view, ectx)), close = withSkips(() => EVALUATORS[id](cv, ectx));
              found = [...usual.out.filter((k) => !atClose(k)), ...close.out.filter(atClose).map((k) => ({ ...k, closeEntry: true }))];
              closeSkips.push(...usual.skips.filter((k) => !atClose(k)), ...close.skips.filter(atClose));
            }
          }
          catch (err) { out.errors = [...(out.errors || []), `${id} ${view.sym}: ${String(err?.message || err).split("\n")[0]}`]; continue; }
          for (const c of found) list.push(c);
        }
      }));
      if (closeSkips.length) skips = [...skips, ...closeSkips];
    } catch (err) { out.errors = [...(out.errors || []), `${id}: ${String(err?.message || err).split("\n")[0]}`]; list = []; skips = []; }
    list = list.filter((c) => !isRetiredCand(c, { retired }));
    skips = skips.filter((k) => !isRetiredCand(k, { retired }));
    // The never-trade list (lib/never-trade.mjs): a listed name never opens a
    // trade or a shadow trade on any engine. It is shown as skipped by rule.
    const banned = [...list, ...skips].filter((c) => isNeverTrade(c.symbol));
    if (banned.length) {
      list = list.filter((c) => !isNeverTrade(c.symbol));
      skips = [...skips.filter((k) => !isNeverTrade(k.symbol)), ...banned.map((c) => ({ symbol: c.symbol, side: c.side, setup: c.setup, why: `never traded: ${neverTradeNote(c.symbol)}` }))];
    }
    list = list.filter((c) => c.score >= spec.bar.min).sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
    // Watch closely: watched names go to the front of the queue (score order
    // kept inside each part). No bar is lowered.
    if (ctl?.watch?.size && !spec.core) list = [...list.filter((c) => ctl.watch.has(c.symbol)), ...list.filter((c) => !ctl.watch.has(c.symbol))];
    // Shown only: not scored, not traded, not tracked as a shadow trade, and
    // not marked as seen, so the same setup can still open at a later run if
    // the price comes back.
    const listed = new Set(list.map((c) => `${c.symbol}|${c.side}`)), once = new Set();
    // A name this engine already holds on that side says so first (until
    // 2026-11-23 it read only as a price skip, as if it were a new idea).
    const heldHere = new Set(record.open.filter((t) => t.engine === id && !rides(t)).map((t) => `${t.symbol}|${t.side === "put" ? "put" : "call"}`));
    const skipped = [];
    for (const k of skips) {
      const key = `${k.symbol}|${k.side}|${k.setup}`;
      if (!k.symbol || once.has(key) || listed.has(`${k.symbol}|${k.side}`)) continue;
      once.add(key);
      const moved = k.ran ? `price already ran ${k.moveAtr} ATR its way today (not chased)` : `price moved ${k.moveAtr} ATR against it today`;
      skipped.push({ symbol: k.symbol, side: k.side, setup: k.setup, score: null, reasons: [], taken: false, skipped: k.why ? "rule" : "price",
        why: k.why || (heldHere.has(`${k.symbol}|${k.side === "put" ? "put" : "call"}`) ? `already holds this name (${moved})` : moved) });
    }
    skipped.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));
    // Paper trials (config.mjs ENGINE_TRIALS) are taken after every engine's
    // own setups, in their own slots, so a trial never takes a slot, a run
    // place or a name from the setups it sits beside.
    const isTrial = (c) => !!spec.setups?.[c.setup]?.trial;
    const trials = list.filter(isTrial); list = list.filter((c) => !isTrial(c));
    queues[id] = { id, spec, es, list, trials, skipped, next: 0, shown: [], openedHere: 0, openedPool: {}, openedTrial: {}, mine: record.open.filter((t) => t.engine === id) };
  }
  // One candidate through every entry rule. True when a real trade opened.
  // Positioning for conviction sizing: open trades (every engine, twins
  // counted once) by name and by sector group, plus Top Picks' names.
  const flagNames = new Set(flagshipOpen.map((f) => f?.symbol).filter(Boolean));
  // The same by name and side (logic audit fix, 2026-11-21: the name-held
  // cut counts only same-side trades and leaves out the core engines' fund
  // holdings). Top Picks' side is call or put (a bearish pick is a put).
  const sideOfFlag = (f) => (/^(put|bear)/i.test(String(f?.side || "")) ? "put" : "call");
  const flagSides = new Set(flagshipOpen.filter((f) => f?.symbol).map((f) => `${f.symbol}|${sideOfFlag(f)}`));
  const groupOf = (sym) => views[sym]?.group || null;
  // A paper trial whose setup is marked `apart` (config.mjs) stays out of the
  // conviction positioning read (name held, group crowding).
  const apartTrial = (t) => !!(t?.trial && specs[t.engine]?.setups?.[t.setup]?.apart);
  // The strategy review pack (2026-12-02, config.mjs REVIEW). Fear & Greed
  // now: a stale reading, or one more than BOOK.fearMaxAgeDays old, reads as
  // not ok and leaves the put brake off.
  const fearNow = fearRead(ctx);
  const sideOf = (t) => (t.side === "put" ? "put" : "call");
  // The theme cap: the signal engines' open long cost by sector group
  // (stocks only; funds have no group), read when a new long is considered.
  // With an account value (navPlan) the cap is that group's cost against
  // the account (NAV.themePct, Owner 2026-12-04); without one, the earlier
  // share of the open engine longs.
  const themeNavUsd = Number.isFinite(navPlan?.caps?.themeUsd) && navPlan.caps.themeUsd > 0 ? navPlan.caps.themeUsd : null;
  const themeWhyFor = (sym, view) => {
    const g = groupOf(sym);
    if (!g || !view || view.isEtf) return null;
    let all = 0, here = 0, n = 0;
    for (const t of record.open) {
      if (specs[t.engine]?.core || sideOf(t) === "put" || views[t.symbol]?.isEtf) continue;
      const u = heldUsd(t);
      if (!(u > 0)) continue;
      all += u; n++;
      if (groupOf(t.symbol) === g) here += u;
    }
    if (themeNavUsd != null) {
      if (!(here >= themeNavUsd)) return null;
      const pc = (x) => Math.round((x / navPlan.nav) * 1000) / 10;
      const dollars = (x) => "$" + Math.round(x).toLocaleString("en-US");
      return `theme cap: ${g} already holds ${dollars(here)} of open engine longs, ${pc(here)}% of the account (cap ${dollars(themeNavUsd)}, ${pc(themeNavUsd)}%)`;
    }
    if (n < REVIEW.theme.minOpen || !(all > 0)) return null;
    const pct = Math.round((here / all) * 100);
    return pct >= REVIEW.theme.capPct ? `theme cap: ${g} already holds ${pct}% of the open engine longs (cap ${REVIEW.theme.capPct}%)` : null;
  };
  // The stepped dip ladder (ENGINES_DIP_LADDER; the owner's pick on
  // 2026-12-02): a name Reversion holds from the washout or the capitulation
  // day is bought again in shares each time the price is REVIEW.dip.stepAtr
  // ATRs under the last buy. Each add is a candidate of its own, run through
  // consider() below like a signal (the Owner controls, the gates, the size
  // steps, the account limits), at REVIEW.dip.addBudgetX of the risk budget,
  // taking no slot and never tracked as a shadow trade.
  const DIP = new Set(REVIEW.dip.setups);
  const dipAdds = (q) => {
    const { spec, mine } = q, adds = [];
    if (!spec || spec.core || spec.dipLadder === false) return adds;
    for (const t of mine) {
      if (t.twinOf || t.trial || t.test || t.stepOf || sideOf(t) === "put" || !DIP.has(t.setup)) continue;
      const view = views[t.symbol], f = view?.f, spot = Number(view?.spot);
      const atr = Number(t.entryAtr) > 0 ? Number(t.entryAtr) : Number(f?.atr);
      if (!f || !(spot > 0) || !(atr > 0)) continue;
      // Every add this ladder has made, closed ones too: a stopped-out add
      // still counts toward the three buys.
      const steps = [...record.open, ...record.closed].filter((x) => x.stepOf === t.tradeId || (t.twin && x.stepOf === t.twin));
      const n = steps.length + 2;
      if (n > REVIEW.dip.maxSteps || sessionsSince(String(t.entryDate).slice(0, 10), today) > REVIEW.dip.window) continue;
      const last = Math.min(...[t, ...steps].map((x) => (Number(x.entrySpot) > 0 ? Number(x.entrySpot) : Infinity)));
      if (!fin(last) || spot > last - REVIEW.dip.stepAtr * atr) continue;
      // Still an uptrend, and not a crash day.
      if (!(fin(f.sma200) && spot > f.sma200)) continue;
      if (fin(f.c) && f.c > 0 && (spot / f.c - 1) * 100 <= -REVIEW.dip.crashPct) continue;
      adds.push({ symbol: t.symbol, side: "call", setup: t.setup, score: t.score, stepOf: t.tradeId, step: n,
        signalKey: `L${n}|${t.tradeId}|${today}`, signalDate: f.date || null,
        targetLevel: fin(t.targetLevel) ? t.targetLevel : fin(f.sma20) ? r2(f.sma20) : null, maxSessions: REVIEW.dip.window,
        budgetX: REVIEW.dip.addBudgetX, facts: t.facts || null,
        reasons: [`dip ladder buy ${n} of ${REVIEW.dip.maxSteps}: ${r2(spot)} is ${r1((last - spot) / atr)} ATR under the last buy at ${r2(last)}`] });
    }
    return adds;
  };
  const consider = (q, c) => {
    // Second lock behind the list filter above: a never-trade name opens
    // nothing, not even a shadow trade, whatever path reached here.
    if (isNeverTrade(c?.symbol)) return false;
    const { id, spec, es, shown, mine } = q;
    const view = (c.closeEntry && closeViews?.[c.symbol]) || views[c.symbol];
    const row = { symbol: c.symbol, side: c.side, setup: c.setup, score: c.score, reasons: c.reasons, taken: false, why: null };
    shown.push(row);
    // "w" (logic audit fix, 2026-11-21, ENGINES_FIX_SLOT_RETRY): the signal
    // was turned away only for a slot or the run limit and is tracked as a
    // shadow trade; it may still open for real when room frees up, but is
    // never shadowed twice.
    const waited = es.seen[c.signalKey] === "w";
    // Midday options (2026-12-22): the option half of a signal whose shares
    // half opened this morning (`optionLater`). From the 12:00 ET run it is
    // bought on its part of the same budget and the pair is linked as usual.
    const legOf = !optionWait && !sharesOnly && !spec.core ? mine.find((t) => t.optionLater === today && t.signalKey === c.signalKey && !t.twin && !t.twinOf) || null : null;
    if (es.seen[c.signalKey] && !waited && !legOf) { row.why = es.seen[c.signalKey] === "t" ? "already traded this signal" : "already tracked this signal"; return false; }
    // A variant shadow's own entry rule (lib/engines/variants.mjs): it opens
    // nothing and is not tracked as a shadow trade.
    const gateWhy = gate ? gate(c, id, ctx) : null;
    if (gateWhy) { row.why = gateWhy; return false; }
    const sdef = spec.setups?.[c.setup] || {};
    // A setup with its own pool (the extreme-fear test) counts only its own
    // trades for slots, the run limit and one trade per name. Twins
    // (`twinOf`) ride on their option trade and take no slot of their own.
    // Paper trials have their own slots and count in no pool.
    // A dip ladder add (dipAdds above) takes no slot and is not a new name.
    const isStep = !!c.stepOf;
    // A core rebalance top-up (coreTopUp) is more of a name the engine holds:
    // it takes no slot and no place in the run, and is never shadowed.
    const isTopUp = !!c.topUpOf;
    // The weekly parts (2027-01-11): a core candidate buys for one part of its
    // engine. Slots, the run limit and "already holds" are that part's own.
    const part = spec.core && Number.isInteger(c.part) ? c.part : null;
    if (part != null) row.part = part;
    const pool = sdef.pool || null;
    const inPool = part != null ? [...new Map(mine.filter((t) => sliceOf(t, part) > 0).map((t) => [t.symbol, t])).values()]
      : mine.filter((t) => !t.twinOf && !t.trial && !(spec.core && t.topUpOf) && (spec.setups?.[t.setup]?.pool || null) === pool);
    // Shares left over after their option closed hold the name (ridesAlong);
    // like every twin they still take no slot.
    const leftHalf = heldHalf && mine.some((t) => t.twinOf && !rides(t) && !t.trial && t.symbol === c.symbol && (spec.setups?.[t.setup]?.pool || null) === pool);
    const slots = pool ? (sdef.slots ?? spec.slots) : spec.slots, perRun = pool ? (sdef.perRun ?? spec.perRun) : spec.perRun;
    const runKey = part != null ? `part${part}` : pool || "", openedHere = q.openedPool[runKey] || 0;
    let inst = instrumentFor(spec, c.setup, c.side, { shares });
    // Live data pack (2026-11-20): a candidate marked `buyShares` (the
    // earnings run-in when its options are rich) buys shares instead of an
    // option, unless share trades are off (ENGINES_SHARES=0).
    if (c.buyShares && c.side === "call" && canSwapToShares(spec, shares) && !sdef.instrument && inst === "option") inst = "shares";
    // A paper trial buys shares only ("both" on its engine still means shares).
    if (sdef.trial && inst === "both") inst = "shares";
    // Shares-only names (lib/never-trade.mjs, owner review 2026-11-23): a
    // call signal buys shares, never an option or an option twin; a put
    // signal is skipped below (the engines never short stock).
    const sharesOnlyName = isSharesOnly(c.symbol);
    const sharesForced = sharesOnlyName && c.side !== "put" && (inst === "option" || inst === "both") && !!shares;
    if (sharesForced) inst = "shares";
    // The vehicle (strategy review pack, 2026-12-02). A dip ladder add buys
    // shares. With an option plus a shares twin ("both", ENGINES_IV_VEHICLE),
    // a long whose options read rich or very rich against the stock's own
    // history buys the shares only; a put, a paper trial and a labeled test
    // keep their instrument.
    let vehicle = null;
    const ivBand = view?.live?.iv?.band || null;
    if (isStep) {
      if (!shares) { row.why = "dip ladder adds buy shares (share trades are off)"; return false; }
      inst = "shares";
    } else if (!spec.core && !sdef.trial && !sdef.test && c.side !== "put" && inst === "both" && spec.ivVehicle !== false && (ivBand === "rich" || ivBand === "very-rich")) {
      inst = "shares"; vehicle = `options ${ivBand}: shares only (IV vehicle)`;
    } else if (c.buyShares && c.side === "call" && inst === "both" && sdef.bothShares && !!shares) {
      // The run-in's own rule, also with the IV vehicle switched off.
      inst = "shares"; vehicle = `options ${ivBand}: shares only (run-in rule)`;
    }
    // The after-close run (sharesOnly, 2026-12-07; lib/extended-hours.mjs):
    // options trade 09:30-16:00 ET only, so an option-plus-twin signal buys
    // its share twin alone and an option-only signal waits for the next
    // regular-session run (not shadowed: it is not a rule saying no).
    if (sharesOnly && !spec.core) {
      if (inst === "both") { inst = "shares"; vehicle ||= "after the close: shares only (options trade 09:30-16:00 ET)"; }
      else if (inst !== "shares") { row.why = "after the close: options trade 09:30-16:00 ET only"; return false; }
    }
    // The option half only: the shares half is already held. When the signal
    // no longer buys an option (rich options, a changed setting) there is
    // nothing left to buy.
    if (legOf) {
      if (inst !== "both") { row.why = `the shares half is held; no option half${vehicle ? ` (${vehicle})` : ""}`; return false; }
      inst = "option";
    }
    // The Allocator's read of this setup in today's market (signal engines).
    // A paper trial is outside the Allocator: never read, sized or held back.
    const ad = !spec.core && !sdef.trial && allocMode !== "off" ? allocDecide(state, allocPriorRows, allocKey(id, c.setup, c.side, inst === "shares" ? "shares" : "option"), ctx.regime?.cell || null) : null;
    if (ad) row.alloc = { status: ad.status, w: ad.w, ev: ad.ev };
    // An option trade with a shares twin ("both", the extreme-fear bounce
    // test): the shares half reads its own row (2026-11-23; it used to carry
    // the option row's read). The hold-back above stays one call per signal.
    const adS = ad && inst === "both" ? allocDecide(state, allocPriorRows, allocKey(id, c.setup, c.side, "shares"), ctx.regime?.cell || null) : null;
    const readFor = (isShares) => (isShares && adS ? adS : ad);
    // The lead engines (management pack, 2026-12-01; BOOK.lead, Owner
    // Settings ENGINES_LEAD): a lead engine's share trade on a setup the
    // Allocator rates above normal gets more room and a bigger size. Never a
    // put, a paper trial, a labeled test or a pooled setup.
    const leadOn = spec.lead === true && !spec.core && !sdef.trial && !sdef.test && !pool && !isStep && inst === "shares" && c.side !== "put"
      && !!ad && ad.open && fin(ad.w) && ad.w > 1 && !state.lead?.[id]?.off;
    // An option with a shares twin ("both", every signal engine's default
    // since 2026-12-02): the twin is this setup's share trade, so it gets the
    // lead size step on its own Allocator row (audit 2026-12-04: before this
    // the tilt fired only on shares-only trades, so almost never). No extra
    // slots or trades a run: those would open more options too.
    const leadTwinOn = spec.lead === true && !spec.core && !sdef.trial && !sdef.test && !pool && !isStep && inst === "both" && c.side !== "put"
      && !!adS && adS.open && fin(adS.w) && adS.w > 1 && !state.lead?.[id]?.off;
    if (leadOn || leadTwinOn) row.lead = true;
    // The flow vote (one flow score, logged on every signal trade).
    const fv = !spec.core ? flowScore(view, { shortVolPoints: specs.flow?.shortVolPoints === true }) : null;
    const flowVote = fv && fin(fv.score) ? { score: fv.score, n: fv.n } : null;
    const slotsHere = slots + (leadOn ? BOOK.lead.slots : 0), perRunHere = perRun + (leadOn ? BOOK.lead.perRun : 0);
    let why = null, shadowable = true;
    // The news gate (downtrend pack, 2026-11-20; ENGINES_NEWS_GATE): a news
    // spike on the name with a souring tone holds back a new long, a
    // brightening one a new put. Signal engines only (a core engine checks
    // its holdings once a month, so a one-day block would leave a slot empty
    // for the month).
    // The event gate (news events pack, 2026-11-29; ENGINES_EVENT_GATE): a
    // high-impact news event the price has not taken in yet blocks a new
    // trade against it. Read after the GDELT gate, held back the same way.
    const newsWhy = (!spec.core && spec.newsGate !== false ? newsBlock(view?.live?.news, c.side) : null)
      || (!spec.core && spec.eventGate !== false ? eventBlock(view?.live?.events, c.side) : null)
      // The credit gate (company credit pack, 2026-12-01; ENGINES_CREDIT_GATE):
      // the stock's own bonds read as distress hold back a new long.
      || (!spec.core && spec.creditGate !== false ? creditBlock(view?.live?.credit, c.side) : null)
      // The unlock gate (2026-12-22; ENGINES_UNLOCK_GATE, read by the bake,
      // which passes no unlock rows when it is off): a big prospectus share
      // unlock in the next two sessions holds back a new long.
      || (!spec.core ? unlockBlock(view?.live?.unlock, c.side) : null)
      // The storyline gate (storyline pack, 2026-12-22; ENGINES_STORYLINE_GATE):
      // a major running story that is getting worse holds back a new long.
      || (!spec.core && spec.storylineGate !== false ? storyBlock(view?.live?.story, c.side, Date.parse(nowIso)) : null);
    // The VIX and rates pack (2026-11-21; ENGINES_VIX_PAUSE, ENGINES_HIKE_PAUSE):
    // no new tech or index-fund long while VIX is rising or while hikes are
    // priced with QQQ under its 200-day. Signal engines only, never a put or
    // a paper trial; the skipped trade is tracked as a shadow trade.
    const pauseWhy = hedgePauseWhy(ctx, view, c, spec, sdef);
    // The bounce skip rule (2026-11-22; ENGINES_BOUNCE_SKIP): no new washout
    // bounce or RSI(2) dip while VIX is under 30 and the market is grinding
    // lower. The washout bounce is tracked as a shadow
    // trade; the dip trial, like every trial, is not.
    const bounceWhy = bounceSkipWhy(ctx, c, spec);
    // The strategy review pack (2026-12-02). Each is tracked as a shadow
    // trade (a standing engine reads its rank again next run instead).
    // The put brake (ENGINES_FEAR_PUT_BRAKE, the owner's rule): no new put on
    // any engine while fear and greed reads under REVIEW.fearPutBelow. The
    // earnings straddle trial buys its pair elsewhere and is not held back.
    const fearWhy = c.side === "put" && !spec.core && spec.fearPutBrake !== false && fearNow.ok && fearNow.score < REVIEW.fearPutBelow
      ? `no new puts while fear and greed is under ${REVIEW.fearPutBelow} (${fearNow.source} ${fearNow.score})` : null;
    // The call relief (ENGINES_RELIEF_TAPE, Top Picks' read since #982): a
    // risk-off tape read as rates-only with stocks calm opens no Downside put.
    const reliefWhy = spec.onlySide === "put" && spec.reliefTape !== false && ctx.relief?.active ? "call relief is on (a rates-only risk-off with stocks calm): no new Downside put" : null;
    // One flow score (ENGINES_TRIAL_FLOW_SCORE): while the score trial runs,
    // Flow's own long setups are tracked as shadow trades and its two older
    // trials open nothing new (bearish flow still buys puts).
    const scoreSetup = spec.setups?.["flow-score"];
    const foldWhy = id === "flow" && c.side !== "put" && REVIEW.flowScore.folded.includes(c.setup) && scoreSetup && !scoreSetup.retired ? "folded into the flow score (paper trial)" : null;
    // The theme cap (ENGINES_THEME_CAP): a new stock long while its sector
    // group already holds NAV.themePct% of the account (with an account
    // value), else REVIEW.theme.capPct% of the open engine longs.
    const themeWhy = !spec.core && !sdef.trial && spec.themeCap !== false && c.side !== "put" ? themeWhyFor(c.symbol, view) : null;
    // The Owner's Stop and Avoid come first for every new trade (a pool
    // test, a shares twin and a paper trial included): nothing below runs.
    if (sdef.trial) {
      // A paper trial: shares only, its own slots and run limit, no learning,
      // no entry bar (its score only orders the candidates), never a shadow.
      // Under the Safer dial (one new trade a run) it opens only when the
      // run has opened nothing else.
      const tpool = mine.filter((t) => t.trial && t.setup === c.setup);
      if (mode !== "on") why = "engines paused by the owner";
      else if (ctl?.stop) why = "new trades stopped by the owner";
      else if (inst !== "shares") why = "paper trial buys shares only (share trades are off)";
      else if (off.has(id)) why = "engine switched off";
      else if (ctl?.avoid?.has(c.symbol)) why = "on the owner's avoid list";
      else if (foldWhy) why = foldWhy;
      // One trial lot per name in an engine, across its trials (Flow has two).
      else if (mine.some((t) => t.trial && t.symbol === c.symbol)) why = "already holds this name";
      // No double opens: a name the extreme-fear test holds (option or its
      // shares twin) in this engine is left to it.
      else if (mine.some((t) => !t.trial && t.symbol === c.symbol && spec.setups?.[t.setup]?.pool)) why = "the extreme-fear test already holds this name";
      else if (newsWhy) why = newsWhy;
      else if (bounceWhy) why = bounceWhy;
      else if (tpool.length >= (sdef.slots ?? spec.slots)) why = "no free slot";
      else if ((q.openedTrial[c.setup] || 0) >= (sdef.perRun ?? spec.perRun)) why = "run limit";
      else if (dial?.perRun && total + trialRun >= runCap) why = `book run limit (risk dial ${dial.label}: one new trade a run)`;
      if (why) { row.why = why; return false; }
    } else if (sharesOnlyName && inst !== "shares") { why = c.side === "put" ? `${sharesOnlyNote(c.symbol)}: no puts (the engines never short stock)` : `${sharesOnlyNote(c.symbol)} and share trades are off`; shadowable = false; }
    else if (mode !== "on") { why = "engines paused by the owner"; shadowable = false; }
    else if (ctl?.stop) { why = "new trades stopped by the owner"; shadowable = false; }
    else if (off.has(id)) { why = "engine switched off"; shadowable = false; }
    else if (ctl?.avoid?.has(c.symbol)) { why = "on the owner's avoid list"; shadowable = false; }
    else if (!isStep && !isTopUp && !legOf && (inPool.some((t) => t.symbol === c.symbol) || leftHalf || (spec.core && part == null && mine.some((t) => t.symbol === c.symbol)))) { why = "already holds this name"; shadowable = false; }
    // No double opens: the extreme-fear test leaves a name a paper trial in
    // this engine holds (the regular setups keep #870's rule: a trial never
    // takes a name from them).
    else if (pool && mine.some((t) => t.trial && t.symbol === c.symbol)) { why = "a paper trial already holds this name"; shadowable = false; }
    else if (!spec.core && es.cooldown[c.symbol] && sessionsSince(es.cooldown[c.symbol], today) < BOOK.reentrySessions) { why = "lost on this name within five sessions"; shadowable = false; }
    else if (es.setups?.[c.setup]?.muted) why = es.setups[c.setup].probation ? "setup on shadow until it proves itself" : "setup muted (learning)";
    else if (es.paused) why = `engine paused: ${es.paused.why}`;
    else if (c.cell && es.cells?.[c.cell]?.off) why = "standing down in this market type";
    else if (ctx.regime?.cell && es.cells?.[ctx.regime.cell]?.off) why = "standing down in this market type";
    // Tracked as a shadow trade, so the gate can be scored against the trades
    // it held back.
    else if (newsWhy) why = newsWhy;
    else if (pauseWhy) why = pauseWhy;
    else if (bounceWhy) why = bounceWhy;
    else if (foldWhy) why = foldWhy;
    else if (fearWhy) why = fearWhy;
    else if (reliefWhy) why = reliefWhy;
    else if (themeWhy) why = themeWhy;
    // A standing engine enters by rank; its score only orders the candidates.
    // A dip ladder add rides on its first buy, which cleared the bar.
    else if (!spec.standing && !isStep && c.score < es.bar + (dial && !spec.core ? dial.barDelta : 0)) why = dial && !spec.core && c.score >= es.bar ? `below the bar (risk dial ${dial.label}: +${dial.barDelta})` : "below the bar";
    else if (!pool && !isStep && !legOf && fin(spec.sideSlots?.[c.side]) && inPool.filter((t) => t.side === c.side).length >= spec.sideSlots[c.side]) why = `no free ${c.side} slot`;
    // `mine` already holds the trades opened this run (until 2026-11-17 they
    // were counted twice, which left slots empty on a busy run).
    else if (!isStep && !isTopUp && !legOf && inPool.length >= slotsHere) why = "no free slot";
    else if (!isStep && !isTopUp && !legOf && openedHere >= perRunHere) why = "run limit";
    // Core engines are not counted: share trades never reach Webull, whose
    // time budget the limit is for.
    else if (!spec.core && total >= runCap) why = runCap < maxTotal ? `book run limit (risk dial ${dial.label}: one new trade a run)` : "book run limit";
    // The Allocator holds back a setup whose record in today's market is at or
    // under zero ("advise" only records what it would have done). A labeled
    // test (the extreme-fear bounce) is never held back: it is there to
    // gather its own record; the Allocator only stamps its read.
    else if (ad && !ad.open && allocMode === "on" && !sdef.test) why = ad.why;
    // A standing engine (Fundamentals) re-reads the same rank every run: a
    // name with no room today is simply looked at again next run, not parked
    // as a shadow trade (which would mark the signal as used).
    // The same for a news-gated name: the rank is read again next run. Since
    // 2026-12-03 (gate shadows, ENGINES_GATE_SHADOW) a name the news, event or
    // credit gate holds back is tracked as a shadow trade once, so the gate
    // can be scored on this engine too; it closes as "gate-cleared" if the
    // engine later opens the name for real (clearGateShadows below).
    if (why && spec.standing && (/slot$|run limit$/.test(why) || (why === newsWhy && !gateShadow) || why === pauseWhy || why === fearWhy || why === themeWhy || why === reliefWhy || why === foldWhy)) shadowable = false;
    // A dip ladder add or a core top-up is shown with its reason, never
    // shadowed; nor is the option half of a signal already traded in shares.
    if (why && (isStep || isTopUp || legOf)) shadowable = false;
    // Midday options (2026-12-22): an option-only signal waits for the 12:00
    // ET run. It is not a rule saying no, so it is neither shadowed nor marked
    // seen: noon reads it again. The same for a signal a rule holds back whose
    // shadow trade would buy an option at the morning's spread.
    if (optionWait && !spec.core && (inst === "option" || (inst === "both" && why))) {
      row.why = why || "options open from the 12:00 ET run (morning spreads are wider)";
      return false;
    }
    // One shadow per name. A shadow trade never holds back a real one: a
    // setup that clears every rule still opens while another setup on the
    // same name is being tracked.
    if (why && shadowable && es.shadow.open.some((t) => t.symbol === c.symbol && (spec.setups?.[t.setup]?.pool || null) === pool)) { row.why = `${why} (this name is already tracked as a shadow trade)`; return false; }
    if (why && waited) { row.why = `${why} (this signal is already tracked as a shadow trade)`; return false; }
    if (why && !shadowable) { row.why = why; return false; }
    // The option side. `ownFills` (the extreme-fear test): never a contract
    // another trade already holds, so the test always has its own fills.
    const wantOption = inst === "option" || inst === "both";
    let contract = null, sizeNote = sharesForced ? sharesOnlyNote(c.symbol) : vehicle;
    const lotUsd = c.lotUsd ?? sdef.lotUsd ?? spec.lotUsd ?? BOOK.sharesUsd;
    // Exit pack (2026-11-27, ENGINES_OPT_TIME_EXITS): an engine on time-only
    // option exits keeps only the session limit, and no stock levels on the
    // option (optionExitsFor). With no premium stop the risk size reads the
    // whole premium (sizeOption).
    const exitsOpt = optionExitsFor(spec, c.setup), timeOnlyOpt = optTimeOnly(spec, c.setup);
    // Conviction (2026-11-19): conviction, opportunity and positioning, each
    // a stated small multiplier (SIZE_WEIGHTS in config.mjs).
    // A put is held under the put cap too (2026-11-20, ENGINES_PUT_MAX_QTY).
    const capHere = sideMaxQty(sizing, c.side);
    // The premium cap on this side (2026-11-23: $200,000, a put $100,000).
    const premHere = sizing.mode === "risk" ? sideMaxPremiumUsd(sizing, c.side) : null;
    // The most contracts a size step may reach for one leg: the contract cap,
    // held under the premium cap at the leg's own price (shares: the cap is
    // not used).
    const capFor = (ct) => (premHere == null || ct?.structure === "shares" ? capHere : Math.min(capHere, premiumMaxQty((Number(ct?.entryFill) > 0 ? Number(ct.entryFill) : Number(ct?.mid) || 0) * 100, premHere)));
    // A share leg: the most shares the share cap ($250,000 unless set) buys
    // at its price, so a size step never takes it past the cap (2026-11-23).
    const sharesFor = (ct) => (sizing.mode === "risk" && ct?.structure === "shares" && Number(ct.mid) > 0 ? Math.max(1, Math.floor(normalizeSharesMaxUsd(sizing.sharesMaxUsd) / Number(ct.mid) + 1e-9)) : null);
    // An engine on part of the budget (Downside puts: half) and a candidate
    // that asks for less (its extreme-fear half size) scale the risk budget.
    // Per-engine sizing (2026-12-02, lib/engines/nav-sizing.mjs): with an
    // account value the engine's own budget (its % of NAV) replaces the
    // fixed one and its own share of it (Downside's half), so only a
    // candidate's own step (the extreme-fear half) scales it here.
    const navB = sizing.mode === "risk" && sizing.nav && fin(spec.navBudgetUsd) ? spec.navBudgetUsd : null;
    const budgetX = (navB == null && fin(spec.budgetX) ? spec.budgetX : 1) * (fin(c.budgetX) ? c.budgetX : 1);
    // The too-dear check reads the full budget (logic audit fix, 2026-11-21,
    // ENGINES_FIX_DEAR_FULL): the half sizes set only the count, so Downside
    // puts are not all skipped in extreme fear.
    const fullBudget = navB ?? (Number(sizing.budget) > 0 ? Number(sizing.budget) : BOOK.riskUsd);
    const sizedFor = sizing.mode === "risk" ? { ...sizing, maxQty: capHere, maxPremiumUsd: premHere, ...(navB != null ? { budget: fullBudget * budgetX, navEngine: true, ...(spec.navWhole ? { whole: true } : {}) } : {}), ...(budgetX !== 1 ? { budget: fullBudget * budgetX, ...(spec.dearFull !== false ? { dearBudget: fullBudget } : {}) } : {}) } : sizing;
    const conv = (option, ct) => spec.core || sdef.trial || sizing.mode !== "risk" || !sizing.conviction ? null : convictionRead({
      // While the Allocator only advises, its read is recorded on the trade
      // but no longer moves the size (logic audit fix, 2026-11-21,
      // ENGINES_FIX_ALLOC_ADVISE).
      score: c.score, bar: es.bar, scorePart: spec.convScore !== false, alloc: allocMode === "on" || spec.allocAdvise === false ? readFor(!option) : null, ivBand: option ? view?.live?.iv?.band || null : null, spreadPct: option ? ct?.spreadPct : null,
      // A dip ladder add is the name held on purpose: no positioning cut.
      // A paper trial marked `apart` (the technical analysis pack's two,
      // 2026-12-04) is left out of this positioning read, so its $5,000 lots
      // never size down the engines' own trades.
      nameHeld: isStep || legOf ? false : spec.heldSameSide === false
        ? record.open.some((t) => t.symbol === c.symbol && !rides(t) && !apartTrial(t)) || flagNames.has(c.symbol)
        : record.open.some((t) => t.symbol === c.symbol && !rides(t) && !apartTrial(t) && !specs[t.engine]?.core && (t.side === "put" ? "put" : "call") === (c.side === "put" ? "put" : "call")) || flagSides.has(`${c.symbol}|${c.side === "put" ? "put" : "call"}`),
      groupOpen: groupOf(c.symbol) ? record.open.filter((t) => t !== legOf && !rides(t) && !apartTrial(t) && !specs[t.engine]?.core && groupOf(t.symbol) === groupOf(c.symbol)).length : null,
      option });
    // One budget per signal (2026-12-03, ENGINES_TWIN_BUDGET): an option
    // trade that will buy a shares twin sizes each leg on its part of one
    // risk budget (TWIN.optionShare to the option, the rest to the twin)
    // instead of a whole budget each. The too-dear check keeps the whole
    // budget, so the same contracts qualify. Only when the twin can be
    // bought (a price to buy it at) and the trade is not a shadow; a labeled
    // test keeps its tested size. If the option falls through, the shares
    // trade keeps the whole budget.
    const wholeBudget = sizing.mode === "risk" ? (Number(sizedFor.budget) > 0 ? Number(sizedFor.budget) : BOOK.riskUsd) : null;
    const twinShare = (inst === "both" || legOf) && !why && wholeBudget && !spec.core && !sdef.trial && !sdef.test && !Number.isInteger(sdef.qty) && spec.twinBudget !== false && !sharesContract(view?.spot, { usd: lotUsd }).skip ? TWIN.optionShare : null;
    const splitSizing = (x) => ({ ...sizedFor, budget: wholeBudget * x, dearBudget: Number(sizedFor.dearBudget) > 0 ? Number(sizedFor.dearBudget) : wholeBudget });
    const splitNote = (size, x, other) => (size ? { ...size, twinShare: x, wholeBudget: Math.round(wholeBudget), why: `${size.why}; ${Math.round(x * 100)}% of the signal's $${Math.round(wholeBudget).toLocaleString("en-US")} budget, the ${other} takes the rest (one budget per signal)` } : size);
    if (wantOption) {
      const avoid = sdef.ownFills ? new Set(holders.keys()) : null;
      const picked = pick(view, c.side, spec, c, { avoid });
      if (!picked || picked.skip) {
        // "both" keeps its shares half when no option can be bought.
        if (inst === "both") { inst = "shares"; sizeNote = `no option: ${picked?.skip || "none"}; shares only`; }
        else if (!why) { row.why = `no contract: ${picked?.skip || "none"}`; return false; }
        else { row.why = why; return false; }
      } else {
        const sz = sizeOption(picked, { sizing: twinShare ? splitSizing(twinShare) : sizedFor, exits: exitsOpt, fixedQty: Number.isInteger(sdef.qty) ? sdef.qty : null, conviction: conv(true, picked), fillBasis });
        if (sz.skip) {
          // A contract dearer than twice the budget: the up side buys shares
          // instead (long only; a put has no shares side and is skipped).
          // Only where shares are allowed: not with ENGINES_SHARES=0, and
          // not when the engine or the setup is set to options only (logic
          // audit, 2026-11-21).
          if (sz.dear && !legOf && c.side !== "put" && !spec.core && shares !== false && spec.instrument !== "options" && sdef.instrument !== "options") { inst = "shares"; sizeNote = `${sz.skip}: shares instead`; }
          else if (!why) { row.why = `no contract: ${sz.skip}`; return false; }
          else { row.why = why; return false; }
        } else {
          contract = { ...picked, qty: sz.qty, flatQty: sz.flatQty };
          if (fillBasis && Number(picked.ask) > 0) contract.entryFill = picked.ask;
          contract.size = twinShare ? splitNote(sz.size, twinShare, "shares twin") : sz.size;
        }
      }
    }
    // The entry EV gate (2026-12-02, ENGINES_EV_GATE; the Webull loss
    // review): the run's expected-gain read of this option trade as it would
    // open (entryCheck: the chance-of-profit stamp's simulation, built in
    // index.mjs with the same trade ID, so the seed matches the stamp the
    // trade gets). Under -1%: the call side buys shares when they rate
    // better (or the engine buys both), else the trade is tracked as a
    // shadow trade. Signal engines only; never a paper trial or a labeled
    // test. No read (no estimate) = no gate.
    let evRead = null;
    if (contract && !why && typeof entryCheck === "function" && !spec.core && !sdef.trial && !sdef.test && spec.evGate !== false) {
      const prov = { engine: id, tag: spec.tag, setup: c.setup, symbol: c.symbol, side: c.side, entryDate: nowIso, entrySpot: r2(view?.spot), contract,
        exits: exitsOpt, stopLevel: timeOnlyOpt ? null : c.stopLevel ?? null, targetLevel: timeOnlyOpt ? null : c.targetLevel ?? null, exitBy: c.exitBy || null,
        tradeId: engineTradeId(spec.tag, c.symbol, c.side, nowIso, { shares: false, suffix: sdef.idSuffix || null }) };
      let eg = null;
      try { eg = entryCheck(prov); } catch { eg = null; }
      evRead = evGateRead(eg);
      if (evRead?.block) {
        // "both" already buys a shares twin, so it keeps that half; otherwise
        // the call swaps only where a share trade is allowed (as the run-in
        // swap above).
        const swap = !legOf && c.side !== "put" && sdef.instrument !== "options" && (inst === "both" || (evRead.shares && canSwapToShares(spec, shares)));
        if (swap) { inst = "shares"; contract = null; evRead.action = "shares"; sizeNote = `${evRead.why}${evRead.shares ? " and shares rate better" : ""}: shares instead`; }
        else { why = evRead.why; evRead.action = "skip"; }
        if (legOf) { row.why = `${why}: the shares half stays alone`; return false; }
      }
      if (evRead) row.ev = { ev: evRead.ev, ...(evRead.action ? { action: evRead.action } : {}), ...(evRead.exempt ? { exempt: true } : {}) };
    }
    // A share trade: no premium exits, a session limit (the setup's own when
    // it sets one: the RSI(2) dip trial, 10), and stock levels from the ATR
    // (the setup's own stop or target where it is tighter).
    const sharesLeg = (legSizing = sizedFor) => {
      const lot = sharesContract(view?.spot, { usd: lotUsd });
      if (lot.skip) return { skip: lot.skip };
      let exits = { maxSessions: c.maxSessions ?? sdef.exits?.maxSessions ?? BOOK.sharesMaxSessions }, stopLevel = c.stopLevel ?? null, targetLevel = c.targetLevel ?? null;
      if (spec.core) return { contract: lot, exits: {}, stopLevel: null, targetLevel: null };
      const atr = Number(view?.f?.atr), px = Number(lot.mid);
      // An engine may set its own stop distance and drop the setup's own
      // stock stop (Technicals since 2026-11-17: 3 ATR, `sharesOwnStop: false`).
      // A setup may set its own (the quality-dip trial, 2026-12-02: 2 ATR).
      const stopAtr = fin(sdef.sharesStopAtr) ? sdef.sharesStopAtr : fin(spec.sharesStopAtr) ? spec.sharesStopAtr : BOOK.sharesStopAtr, ownStop = spec.sharesOwnStop !== false;
      // A setup with `levels: false` holds for its sessions only (the
      // index-fear trial, tested that way).
      if (sdef.levels === false) { stopLevel = null; targetLevel = null; }
      else if (atr > 0 && px > 0) {
        const lo = px - stopAtr * atr, hi = px + BOOK.sharesTargetAtr * atr;
        stopLevel = r2(ownStop && fin(stopLevel) ? Math.max(stopLevel, lo) : lo);
        targetLevel = r2(fin(targetLevel) ? Math.min(targetLevel, hi) : hi);
        // Exit pack (2026-11-27, ENGINES_TEC_NO_TARGET): no price target.
        if (spec.noShareTarget === true) targetLevel = null;
      }
      // A paper trial keeps the fixed lot it was tested with.
      if (sdef.trial) return { contract: { ...lot, size: { mode: "lot", why: `$${Number(lotUsd).toLocaleString("en-US")} of stock (paper trial lot)` } }, exits, stopLevel, targetLevel };
      // Risk sizing: budget / (entry - stop) shares, times conviction.
      // Trade audit fix (2026-11-24, ENGINES_FIX_SHARE_RISK): at least 1 ATR
      // or 2% of the price counted as risk a share.
      let minRisk = spec.shareRisk === false || !(px > 0) ? null : Math.max(atr > 0 ? BOOK.shareRiskAtr * atr : 0, (BOOK.shareRiskPct / 100) * px);
      // Per-engine sizing (2026-12-02): a report inside the hold (and no exit
      // before it) counts at least 1.25x the stock's typical report move as
      // risk a share, since the price can gap past the stop.
      const rep = legSizing.navEngine ? reportRiskPerShare(view, px, exits.maxSessions, c.exitBy || null) : null;
      if (rep && !(fin(minRisk) && minRisk >= rep.perShare)) minRisk = rep.perShare;
      const sz0 = sizeShares(px, stopLevel, { sizing: legSizing, conviction: conv(false, null), minRisk });
      const sz = sz0 && rep && sz0.size.riskFloor && sz0.size.riskPerShare === rep.perShare ? { ...sz0, size: { ...sz0.size, report: { date: rep.date, movePct: rep.movePct }, why: sz0.size.why.replace("the 1 ATR / 2% floor", `a report on ${rep.date} inside the hold: 1.25x its typical ${rep.movePct}% report move`) } } : sz0;
      const ct = sz ? { ...lot, shares: sz.shares, flatShares: sz.flatShares, usd: Math.round(sz.shares * px), size: sz.size }
        : { ...lot, flatShares: lot.shares, size: { mode: sizing.mode === "risk" ? "lot" : sizing.mode, why: `$${Number(lotUsd).toLocaleString("en-US")} of stock${sizing.mode === "risk" ? " (no stop to size from)" : ""}` } };
      return { contract: ct, exits, stopLevel, targetLevel };
    };
    let main = null, twin = null;
    if (inst === "shares" || spec.core) {
      const leg = sharesLeg();
      if (leg.skip) { if (!why) { row.why = `no contract: ${leg.skip}`; return false; } row.why = why; return false; }
      main = leg;
      if (sizeNote) main.contract.size = { ...main.contract.size, why: `${sizeNote}. ${main.contract.size.why}` };
    } else {
      main = { contract, exits: exitsOpt, stopLevel: timeOnlyOpt ? null : c.stopLevel ?? null, targetLevel: timeOnlyOpt ? null : c.targetLevel ?? null };
      if (inst === "both" && !why) {
        // The option was sized on its part of the budget only when it is
        // still "both" here (a dear or missing option turned it to shares).
        const split = twinShare && contract?.size?.twinShare === twinShare;
        const leg = sharesLeg(split ? splitSizing(1 - twinShare) : sizedFor);
        if (!leg.skip) twin = split && leg.contract.size?.mode === "risk" ? { ...leg, contract: { ...leg.contract, size: splitNote(leg.contract.size, 1 - twinShare, "option") } } : leg;
      }
    }
    // Midday options (2026-12-22): a morning signal that buys both halves
    // buys its shares now and leaves the option for the 12:00 ET run (legOf
    // above). With no shares half to buy it waits whole.
    const optionLater = optionWait && !spec.core && !isSharesTrade(main);
    if (optionLater) {
      if (!twin) { row.why = "options open from the 12:00 ET run (morning spreads are wider)"; return false; }
      main = twin; twin = null;
      main.contract = { ...main.contract, size: { ...main.contract.size, why: `${main.contract.size?.why || "shares half"}; the option half waits for the 12:00 ET run` } };
      row.note = "Shares half bought now; the option half waits for the 12:00 ET run";
    }
    // A core holding has none of these: it is held until a monthly check drops it.
    if (spec.core) { main.exits = {}; main.stopLevel = null; main.targetLevel = null; }
    // Market-risk sizing (downtrend pack, 2026-11-20; ENGINES_TAPE_SIZE): a
    // new long on a signal engine (calls and shares, a shares twin too) is
    // scaled by the Top Picks market tape's own de-gross multiplier; a put
    // keeps its size. A paper trial keeps the fixed lot it was tested with.
    // The call relief (strategy review pack, 2026-12-02; ENGINES_RELIEF_TAPE):
    // while Top Picks' relief reads the risk-off as rates-only with stocks
    // calm, engine longs go back to full size.
    const tape = !spec.core ? tapeRead(ctx.macroState, ctx.macroGross, spec.reliefTape !== false ? ctx.relief : null) : null;
    const tapeMult = tape && !sdef.trial && spec.tapeSize !== false && c.side !== "put" ? tape.mult : 1;
    const taped = (leg) => {
      if (!leg || tapeMult === 1) return leg;
      const ct = scaleContract(leg.contract, tapeMult, capFor(leg.contract), sharesFor(leg.contract));
      if (ct === leg.contract) return leg;
      return { ...leg, contract: { ...ct, ...(ct.size ? { size: { ...ct.size, tapeMult, why: `${ct.size.why}; market tape ${tape.state} ${tapeMult}x` } } : {}) } };
    };
    main = taped(main); twin = taped(twin);
    // The credit gate's size step (company credit pack, 2026-12-01): a new
    // long on a stock whose bond spread reads as a warning (wide, or widening
    // hard against the market) is bought at half size, never under one
    // contract or share. Signal engines only; a paper trial keeps its lot.
    const creditMult = !spec.core && !sdef.trial && spec.creditGate !== false ? creditSizeMult(view?.live?.credit, c.side) : 1;
    const credited = (leg) => {
      if (!leg || creditMult === 1) return leg;
      const ct = scaleContract(leg.contract, creditMult, capFor(leg.contract), sharesFor(leg.contract));
      if (ct === leg.contract) return leg;
      return { ...leg, contract: { ...ct, ...(ct.size ? { size: { ...ct.size, creditMult, why: `${ct.size.why}; its bond spread reads as a warning ${creditMult}x` } } : {}) } };
    };
    main = credited(main); twin = credited(twin);
    // The storyline gate's size step (storyline pack, 2026-12-22): a new long
    // on a serious story that is getting worse is bought at half size, never
    // under one contract or share. Signal engines only, not a paper trial.
    const storyMult = !spec.core && !sdef.trial && spec.storylineGate !== false ? storySizeMult(view?.live?.story, c.side, Date.parse(nowIso)) : 1;
    const storied = (leg) => {
      if (!leg || storyMult === 1) return leg;
      const ct = scaleContract(leg.contract, storyMult, capFor(leg.contract), sharesFor(leg.contract));
      if (ct === leg.contract) return leg;
      return { ...leg, contract: { ...ct, ...(ct.size ? { size: { ...ct.size, storyMult, why: `${ct.size.why}; a serious story on it is getting worse ${storyMult}x` } } : {}) } };
    };
    main = storied(main); twin = storied(twin);
    // Net the book (strategy review pack, 2026-12-02; ENGINES_OPPOSITE_HALF):
    // a trade on the other side of a name another engine or Top Picks holds
    // opens at REVIEW.oppositeMult of its size, never under one contract or
    // share. Signal engines only; a paper trial keeps its lot. An event desk
    // protect hedge and an earnings straddle leg are not a view on the stock
    // (audit 2026-12-04): they never halve a new trade. Nor does a trade of
    // this same engine, a paper trial say: the rule is about another engine
    // (audit 2026-12-28).
    const otherSide = c.side === "put" ? "call" : "put";
    const oppBy = !spec.core && !sdef.trial && spec.oppositeHalf !== false
      ? (record.open.find((t) => t.symbol === c.symbol && t.engine !== id && !specs[t.engine]?.core && !t.straddle && !(isEventDeskTrade(t) && t.setup === "event-protect") && sideOf(t) === otherSide)?.engine || (flagSides.has(`${c.symbol}|${otherSide}`) ? FLAGSHIP.id : null)) : null;
    const netMult = oppBy ? REVIEW.oppositeMult : 1;
    const netted = (leg) => {
      if (!leg || netMult === 1) return leg;
      const ct = scaleContract(leg.contract, netMult, capFor(leg.contract), sharesFor(leg.contract));
      if (ct === leg.contract) return leg;
      return { ...leg, contract: { ...ct, ...(ct.size ? { size: { ...ct.size, netMult, why: `${ct.size.why}; the other side is held by ${oppBy === FLAGSHIP.id ? FLAGSHIP.name : engineName(oppBy)} (net the book) ${netMult}x` } } : {}) } };
    };
    main = netted(main); twin = netted(twin);
    // The loser brake (scorecard pack, 2026-11-21; ENGINES_LOSER_BRAKE): a
    // setup whose own record (history prior plus live) has 30+ closes and t
    // under -1 is sized at half, never under a quarter with the tape's step,
    // never skipped (at least one contract or share). Each leg reads its own
    // instrument's record (an option and its shares twin are scored apart).
    // Signal engines only; a paper trial keeps its fixed lot.
    const braked = (leg) => {
      if (!leg || !brake?.enabled || !BRAKE_ENGINES.has(id) || spec.core || sdef.trial || spec.loserBrake === false) return leg;
      const rd = brakeRead(state, brake.prior, brakeKeyOf({ engine: id, setup: c.setup, side: c.side, contract: leg.contract }));
      const bm = brakeMult(rd, tapeMult);
      if (bm >= 1) return leg;
      const ct = scaleContract(leg.contract, bm, capFor(leg.contract), sharesFor(leg.contract));
      const stamp = { mult: bm, t: rd.t, n: rd.n, priorN: rd.priorN, avg: rd.avg };
      return { ...leg, brake: stamp, contract: { ...ct, ...(ct.size ? { size: { ...ct.size, brakeMult: bm, why: `${ct.size.why}; ${brakeWhy(rd, bm)}` } } : {}) } };
    };
    main = braked(main); twin = braked(twin);
    // The lead step (BOOK.lead): after the brake, which still wins (a braked
    // trade gets none), held so conviction times the lead step stays at or
    // under BOOK.lead.combinedMax.
    const leadStep = (leg, rd = ad) => {
      if (!leg || !rd || leg.brake || leg.contract?.structure !== "shares") return leg;
      const cm = fin(leg.contract.size?.mult) && leg.contract.size.mult > 0 ? leg.contract.size.mult : 1;
      const lm = Math.round(Math.min(BOOK.lead.mult, BOOK.lead.combinedMax / cm) * 100) / 100;
      if (!(lm > 1)) return leg;
      const ct = scaleContract(leg.contract, lm, capFor(leg.contract), sharesFor(leg.contract));
      if (ct === leg.contract || ct.shares === leg.contract.shares) return leg;
      const sz = ct.size || {};
      return { ...leg, lead: { mult: lm, w: rd.w }, contract: { ...ct, size: { ...sz, leadMult: lm, parts: [...(sz.parts || []), { key: "lead", x: lm, why: `lead engine (the Allocator rates this setup ${rd.w}x)` }], why: `${sz.why || "size"}; lead engine ${lm}x` } } };
    };
    if (leadOn) main = leadStep(main);
    if (leadTwinOn) { twin = leadStep(twin, adS); if (!twin) main = leadStep(main, adS); }
    // Risk dial size (signal engines), on top of the sizing above: half or
    // 1.5x the contracts or shares, the option trade and its twin alike.
    const dialed = (leg) => {
      if (!leg || !dial || spec.core) return leg;
      const ct = scaleContract(leg.contract, dial.sizeMult, capFor(leg.contract), sharesFor(leg.contract));
      if (ct === leg.contract) return leg;
      return { ...leg, unscaled: leg.contract, contract: { ...ct, ...(ct.size ? { size: { ...ct.size, why: `${ct.size.why}; risk dial ${dial.label} ${dial.sizeMult}x` } } : {}) } };
    };
    main = dialed(main); twin = dialed(twin);
    // Account limits: a trade that would pass one is not opened (and not
    // tracked as a shadow trade). Riskier stays inside them: when 1.5x would
    // pass a limit, the normal size is tried before the trade is held back.
    const fitLimits = (leg) => {
      let lw = limitWhy(spec, c, leg.contract);
      if (lw && leg.unscaled && dial.sizeMult > 1 && !limitWhy(spec, c, leg.unscaled)) { leg.contract = leg.unscaled; lw = null; }
      delete leg.unscaled;
      return lw;
    };
    // Per-engine sizing's book caps (% of NAV): the new trade and its twin
    // together. A trade that would pass one is not opened this run (listed
    // with the reason, like the account limits).
    // A paper trial (fixed lot) and a core holding count only against
    // engine stock.
    const navWhy = () => (navPlan ? navLimitWhy(navPlan, record.open, specs, { symbol: c.symbol, core: !!spec.core || !!sdef.trial, ownerStockCap: !!lim?.sharesSet,
      legs: [main, twin].filter(Boolean).map((l) => ({ contract: l.contract, risk: spec.core ? 0 : tradeRiskUsd({ contract: l.contract, stopLevel: l.stopLevel }) })) }) : null);
    if (!why) { const lw = fitLimits(main) || navWhy(); if (lw) { row.why = lw; return false; } }
    else { delete main.unscaled; if (twin) delete twin.unscaled; }
    const mkBase = (leg) => ({
      engine: id, tag: spec.tag, symbol: c.symbol, side: c.side, setup: c.setup, score: c.score,
      reasons: c.reasons, facts: c.facts, signalKey: c.signalKey, signalDate: c.signalDate || view?.f?.date || null,
      entryDate: nowIso, entrySpot: r2(view?.spot), contract: leg.contract,
      exits: leg.exits, stopLevel: leg.stopLevel, targetLevel: leg.targetLevel, exitBy: c.exitBy || null, ...(c.exitBy && spec.runInEarly !== false ? { exitEarly: true } : {}),
      ...(fin(c.sellAtMs) ? { sellAtMs: c.sellAtMs, sellDate: c.sellDate } : {}),
      // A paper trial's trades say so on the record (config.mjs ENGINE_TRIALS).
      ...(sdef.trial ? { trial: true } : {}),
      // Bought at the after-close run on that day's finished bar (2026-12-22).
      ...(c.closeEntry ? { closeEntry: true } : {}),
      rulesVersion: rulesVersion(spec, es), bar: es.bar,
      regime: ctx.regime ? { cell: ctx.regime.cell || null } : null, env: ctx.env || null, macroState: ctx.macroState || null,
      // The downtrend pack's reads (2026-11-20), on every signal trade so the
      // record can be split by them: the tape and the size multiplier it set
      // (1 for a put, a trial or with the switch off), and the name's news read.
      ...(tape?.state ? { tape: { state: tape.state, mult: tapeMult, ...(tape.relief ? { relief: true } : {}) } } : {}),
      // The strategy review pack (2026-12-02): the vehicle choice, the other
      // side held (net the book), the dip ladder step, the flow vote (log
      // only: no engine reads it) and, on Macro trades, the high-yield read.
      ...(vehicle ? { vehicle } : {}),
      ...(oppBy ? { netted: { by: oppBy, mult: netMult } } : {}),
      ...(isStep ? { stepOf: c.stepOf, step: c.step } : {}),
      ...(isTopUp ? { topUpOf: c.topUpOf } : {}),
      // The weekly parts: whose shares these are.
      ...(part != null ? { slices: es.core.parts.map((_, k) => (k === part ? leg.contract.shares : 0)) } : {}),
      ...(flowVote ? { flowVote } : {}),
      ...(id === "macro" && ctx.macro && fin(ctx.macro.hy) ? { hy: { oas: r2(ctx.macro.hy), chg20: r2(ctx.macro.hyChg20), ease: !!ctx.macro.hyEase } } : {}),
      ...(!spec.core && view?.live?.news ? { news: { frn: view.live.news.frn ?? null, nvr: view.live.news.nvr ?? null, ntn: view.live.news.ntn ?? null } } : {}),
      // The news events pack (2026-11-29): the name's high-impact events at
      // entry and whether the price had taken each in, so the record can be
      // split by them. Measure only (the gate above decides).
      // The company credit pack (2026-12-01): the stock's bond read at entry
      // (level, spread, 20-session change), so the record can be split by it.
      ...(!spec.core && view?.live?.credit ? { credit: { level: view.live.credit.level, spreadBp: view.live.credit.spreadBp ?? null, chg20Bp: view.live.credit.chg20Bp ?? null } } : {}),
      // The storyline pack (2026-12-22): the name's storyline at entry when it
      // was escalating, so the record can be split by it.
      ...(!spec.core && view?.live?.story ? { story: { status: view.live.story.status, severity: view.live.story.severity, subject: view.live.story.label } } : {}),
      ...(!spec.core && Array.isArray(view?.live?.events) && view.live.events.length ? { events: view.live.events.slice(0, 3).map((e) => ({ type: e.type, surprise: e.surprise, priced: e.priced })) } : {}),
      // The quantamental pack (2026-11-28): the stock's place in the
      // Fundamentals rank at entry, on every signal trade, so a later read can
      // split any engine's record by it (the Quant labs earnings-tilt watch:
      // do Reversion's dips on strong earners do better?). Measure only.
      ...(!spec.core && view?.fund?.rank?.rank ? { fund: fundStamp(view.fund.rank) } : {}),
      lastSpot: r2(view?.spot), lastMid: leg.contract.mid, optionPnlPct: 0, hiPct: 0, loPct: 0, sessions: 0, lastMarkDate: today,
      ...(sdef.test ? { test: true } : {}),
      ...(leg.brake ? { brake: leg.brake } : {}),
      // The management pack (2026-12-01): the ATR at entry (the scale-out
      // level and the review's distances read it) and the lead step.
      ...(!spec.core && Number(view?.f?.atr) > 0 ? { entryAtr: r2(Number(view.f.atr)) } : {}),
      ...(leg.lead ? { lead: leg.lead } : {}),
      // The entry EV gate's read (2026-12-02): what the gate saw and did.
      ...(evRead ? { evGate: { ev: evRead.ev, minEv: evRead.minEv, ...(evRead.action ? { action: evRead.action } : {}), ...(evRead.exempt ? { exempt: evRead.exempt } : {}) } } : {}),
    });
    // The scale-out plan and the position ledger, from the trade's own exits.
    const managed = (t) => {
      const sp = scalePlanFor(t, spec, sdef);
      if (sp) t.scalePlan = sp;
      return t;
    };
    const base = managed(mkBase(main));
    // Fill basis: what the ask cost going in (option trades with a live quote).
    if (!isSharesTrade(base) && Number(base.contract.entryFill) > 0) {
      base.fill = { basis: "ask-bid", entry: base.contract.entryFill, entryMid: base.contract.mid };
      // Booked at open as if sold back at the bid right away (the mid when
      // the quote has no bid); the mid result starts at zero.
      const bid0 = Number(base.contract.bid) > 0 ? Number(base.contract.bid) : Number(base.contract.mid);
      base.optionPnlPct = r1((bid0 / base.contract.entryFill - 1) * 100);
      base.markPnlPct = 0;
      if (Number(base.contract.bid) > 0) base.lastBid = base.contract.bid;
    }
    if (ad) base.alloc = allocStamp(readFor(base.contract?.structure === "shares"), allocMode);
    const offHere = spec.core ? [] : fixesOff.filter((f) => (ENGINE_FIXES.find((x) => x.id === f)?.engines || []).includes(id));
    if (offHere.length) base.fixesOff = offHere;
    // Which Owner controls touched this trade (scorecard).
    const stamp = ctl ? tradeStamp(ctl, c.symbol, { dial: !spec.core }) : null;
    if (stamp) base.ownerControls = stamp;
    if (why) {
      // The entry EV gate speaks after the one-shadow-per-name check above, so
      // an idea it refused run after run was tracked again each time (five
      // copies of one stock by 2026-12-24). The first copy carries it; the
      // signal itself is spent either way.
      if (es.shadow.open.some((t) => t.symbol === c.symbol && (spec.setups?.[t.setup]?.pool || null) === pool)) { es.seen[c.signalKey] = "s"; row.why = `${why} (this name is already tracked as a shadow trade)`; return false; }
      if (es.shadow.open.length >= BOOK.shadowOpenMax) { row.why = why; return false; }
      // gateHold (2026-12-03): a standing engine's gate shadow is measure only,
      // kept out of learning, the Allocator and the loser brake, so tracking
      // it can never change a real trade.
      es.shadow.open.push({ ...base, shadow: true, shadowWhy: why.replace(/^engine paused.*/, "engine paused").replace(/^entry EV gate:.*/, "entry EV gate").replace(/^Allocator:.*/, "held back by the Allocator"), ...(spec.standing && why === newsWhy ? { gateHold: true } : {}) });
      // A standing engine's gate shadow (2026-12-03) is "w" too: its rank keeps
      // the same signal key for weeks, and the name must still open for real
      // once the gate clears, exactly as it did before it was tracked.
      es.seen[c.signalKey] = (spec.slotRetry !== false && /no free (\w+ )?slot$|run limit/.test(why)) || (spec.standing && why === newsWhy) ? "w" : "s"; out.shadowOpened++; row.why = `${why} (tracked as a shadow trade)`;
      return false;
    }
    const isShr = isSharesTrade(base);
    const trade = { ...base, tradeId: engineTradeId(spec.tag, c.symbol, c.side, nowIso, { shares: isShr, suffix: sdef.idSuffix || (isStep ? `L${c.step}` : `${part != null ? `P${part + 1}` : ""}${isTopUp ? "T" : ""}` || null) }) };
    // Midday options: the shares half says its option half is still to come;
    // once bought, the pair is linked the way a same-run pair is.
    if (optionLater) trade.optionLater = today;
    if (legOf) { trade.twin = legOf.tradeId; legOf.twinOf = trade.tradeId; delete legOf.optionLater; row.twin = legOf.tradeId; }
    trade.ledger = tradeLedger(trade);
    // Stock is not bought in the paper account, so the same-contract rule
    // (one Webull position per contract) has nothing to share.
    const key = isShr ? null : contractKey(c.symbol, trade.contract), holder = key ? holders.get(key) : null;
    if (holder) {
      trade.noMirror = true;
      trade.shared = { role: "follower", heldBy: holder.engine, heldById: holder.tradeId, since: nowIso };
      if (holder.trade) (holder.trade.sharedWith ||= []).push({ engine: id, tradeId: trade.tradeId, since: nowIso });
      else (record.flagshipShared[holder.tradeId] ||= []).push({ engine: id, tradeId: trade.tradeId, engineRole: "follower", since: nowIso });
      row.note = `Same contract is held by ${engineName(holder.engine)}: recorded here, not bought twice`;
    } else if (key) holders.set(key, { engine: id, tradeId: trade.tradeId, trade });
    record.open.push(trade); mine.push(trade); out.opened.push(trade);
    es.seen[c.signalKey] = "t";
    // A waiting signal that opens for real drops its shadow copy, so its
    // close is not counted twice by learning, the Allocator and the brake.
    // A standing engine's gate shadow on this name ends here (gate shadows,
    // 2026-12-03): its result up to now is what waiting for the gate did.
    // Before the waiting-signal drop below, which would discard it unscored.
    if (spec.standing) clearGateShadows(es, c, pool, spec, trade.tradeId, nowIso);
    if (waited) es.shadow.open = es.shadow.open.filter((t) => t.signalKey !== c.signalKey);
    if (sdef.trial) { q.openedTrial[c.setup] = (q.openedTrial[c.setup] || 0) + 1; trialRun++; }
    else if (isStep || isTopUp || legOf) { if (!spec.core) total++; }
    else { q.openedHere++; q.openedPool[runKey] = openedHere + 1; if (!spec.core) total++; }
    // Every new non-core trade, a paper trial's too, counts toward the
    // Owner's new-trades-a-day limit.
    if (!spec.core) newToday++;
    // The shares twin ("both"): the same signal in stock, scored apart. It is
    // its own position, so it is checked against the account limits on its
    // own (with the option trade already counted) and counts as a new trade.
    if (twin) {
      const lw = fitLimits(twin);
      if (lw) row.twinWhy = `shares twin not opened: ${lw}`;
      else {
        const tw = { ...managed(mkBase(twin)), tradeId: engineTradeId(spec.tag, c.symbol, c.side, nowIso, { shares: true, suffix: sdef.idSuffix || null }), twinOf: trade.tradeId };
        tw.ledger = tradeLedger(tw);
        if (ad) tw.alloc = allocStamp(readFor(true), allocMode);
        if (offHere.length) tw.fixesOff = offHere;
        if (stamp) tw.ownerControls = stamp;
        trade.twin = tw.tradeId;
        record.open.push(tw); mine.push(tw); out.opened.push(tw);
        row.twin = tw.tradeId;
        if (!spec.core) newToday++;
      }
    }
    row.taken = true; row.tradeId = trade.tradeId;
    if (trade.lead) row.leadMult = trade.lead.mult;
    if (trade.contract.size) row.size = trade.contract.size.why;
    return true;
  };
  const turn = engines.length ? (((Number.isInteger(state.turn) ? state.turn : -1) + 1) % engines.length) : 0;
  state.turn = turn;
  const order = [...engines.slice(turn), ...engines.slice(0, turn)];
  out.order = order;
  for (let moved = true; moved;) {
    moved = false;
    for (const id of order) {
      const q = queues[id];
      // This engine's turn: its candidates in score order until one opens.
      while (q.next < q.list.length) {
        moved = true;
        if (consider(q, q.list[q.next++])) break;
      }
    }
  }
  // The core rebalance's top-ups, after every engine's own entries.
  for (const id of order) for (const a of resize[id]?.adds || []) {
    const es = state.engines[id];
    if (consider(queues[id], coreTopUp(id, es, specs[id], a))) { a.sized.done = nowIso; a.sized.shares = out.opened[out.opened.length - 1].contract.shares; }
  }
  // The stepped dip ladder's adds, after every engine's own setups.
  if (queues.reversion) for (const c of dipAdds(queues.reversion)) consider(queues.reversion, c);
  // Then the paper trials, in score order, inside their own limits.
  for (const id of order) for (const c of queues[id].trials) consider(queues[id], c);
  // The earnings straddle trial (2026-11-27, lib/engines/straddle.mjs): live
  // runs only (input.straddle), last, after every other new trade, so the
  // Owner controls, account limits and the same-contract rule see them.
  if (input.straddle && queues.earnings) {
    try {
      const q = queues.earnings;
      const st = openStraddles({ record, views, chains: input.straddle.chains, nowIso, nowMs, today, late, rfr: input.straddle.rfr, spec: q.spec, es: q.es, sizing: sizing.mode === "risk" && sizing.nav && fin(q.spec?.navBudgetUsd) ? { ...sizing, budget: q.spec.navBudgetUsd } : sizing, fillBasis,
        mode, off, ctl, dial, holders, limitWhy: (sp, c, ct) => limitWhy(sp, c, ct), countNew: () => { newToday++; } });
      for (const t of st.opened) { out.opened.push(t); q.mine.push(t); }
      q.shown.push(...st.rows);
    } catch (err) { out.errors = [...(out.errors || []), `earnings straddle: ${String(err?.message || err).split("\n")[0]}`]; }
  }
  // The event desk's ideas (2026-12-04, lib/engines/event-desk-trades.mjs):
  // live runs only (input.eventDesk), after the straddles, on the engine
  // whose subject each idea is (protect -> Earnings, after -> Macro).
  if (input.eventDesk && (queues.earnings || queues.macro)) {
    try {
      const navOf = (id) => {
        const sp = queues[id]?.spec;
        return sizing.mode === "risk" && sizing.nav && fin(sp?.navBudgetUsd) ? { ...sizing, budget: sp.navBudgetUsd } : sizing;
      };
      const ev = openEventTrades({ record, views, chains: input.eventDesk.chains, nowIso, nowMs, today, queues, sizingFor: navOf, fillBasis,
        mode, off, ctl, dial, holders, limitWhy: (sp, c, ct) => limitWhy(sp, c, ct), countNew: () => { newToday++; }, desk: input.eventDesk, sharesOn: shares,
        // The NAV caps (open risk, option premium, engine stock); a protect
        // is a hedge, so it does not count against its stock's name cap.
        navWhy: navPlan ? (sym, ct, stopLevel, hedge) => navLimitWhy(navPlan, record.open, specs, { symbol: hedge ? null : sym, core: false, ownerStockCap: !!lim?.sharesSet,
          legs: [{ contract: ct, risk: tradeRiskUsd({ contract: ct, stopLevel }) }] }) : null });
      for (const t of ev.opened) { out.opened.push(t); queues[t.engine]?.mine.push(t); }
      for (const [id, rows] of Object.entries(ev.rows)) queues[id]?.shown.push(...rows);
    } catch (err) { out.errors = [...(out.errors || []), `event desk trades: ${String(err?.message || err).split("\n")[0]}`]; }
  }
  // Check this stock (the Owner page): every scored row of this run by name
  // (a paper trial's rows are in `shown`, since consider() records them there).
  out.checks = {};
  for (const id of engines) for (const r of [...queues[id].shown, ...queues[id].skipped]) {
    (out.checks[r.symbol] ||= []).push({ engine: id, setup: r.setup, side: r.side, score: r.score ?? null, taken: !!r.taken, why: r.why || null, ...(r.skipped ? { skipped: r.skipped } : {}) });
  }
  if (ctl) out.controls = { dial: dial ? dial.level : "normal", stop: !!ctl.stop, avoid: ctl.avoid ? ctl.avoid.size : 0, watch: ctl.watch ? ctl.watch.size : 0, dayPnl, newToday };
  for (const id of engines) {
    const { es, shown, skipped } = queues[id];
    // Scored candidates first; up to BOOK.skippedKept price-ruled-out rows after them.
    const sk = skipped.slice(0, BOOK.skippedKept);
    out.candidates[id] = [...shown.slice(0, BOOK.candidatesKept), ...sk];
    if (skipped.length) out.skippedPrice = (out.skippedPrice || 0) + skipped.length;
    // Forget signals more than 30 trading sessions old (keys end in a date).
    for (const k of Object.keys(es.seen)) { const d = k.slice(-10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && sessionsSince(d, today) > 30) delete es.seen[k]; }
    for (const [sym, d] of Object.entries(es.cooldown)) if (sessionsSince(d, today) > BOOK.reentrySessions + 2) delete es.cooldown[sym];
  }

  // Fold the oldest closed rows into per-engine totals once the list is long.
  if (record.closed.length > closedKept) {
    record.archive ||= {};
    for (const t of record.closed.splice(closedKept)) {
      // Share trades fold into their own totals (archiveShares).
      const box = isSharesTrade(t) ? (record.archiveShares ||= {}) : record.archive;
      const a = (box[t.engine] ||= { n: 0, wins: 0, losses: 0, sumPnl: 0, sumUsd: 0 });
      if (t.outcome === "void") continue;
      a.n++; if (t.outcome === "win") a.wins++; if (t.outcome === "loss") a.losses++;
      a.sumPnl = r1(a.sumPnl + (t.optionPnlPct || 0)); a.sumUsd = Math.round(a.sumUsd + ((t.optionPnlPct || 0) / 100) * positionUsd(t.contract));
    }
  }
  record.builtAtIso = nowIso; record.startedIso ||= nowIso;
  state.lastRunIso = nowIso;
  return out;
}

// Gate shadows (2026-12-03, lib/engines/gate-shadow.mjs): when a standing
// engine opens a name for real, its open shadow trades on the same name and
// side that a news, event, credit, unlock or storyline gate held back close at this run's mark
// as "gate-cleared". Not passed to learning, the Allocator or the brake: the
// real trade carries the signal from here, so counting both would count it
// twice.
function clearGateShadows(es, c, pool, spec, tradeId, nowIso) {
  const keep = [];
  for (const t of es.shadow.open) {
    const same = t.symbol === c.symbol && t.side === c.side && (spec.setups?.[t.setup]?.pool || null) === pool && gateKindOf(t.shadowWhy);
    if (!same) { keep.push(t); continue; }
    closeTrade(t, "gate-cleared", nowIso);
    t.clearedBy = tradeId;
    es.shadow.closed.unshift(compactShadow(t));
  }
  es.shadow.open = keep;
}

function compactShadow(t) {
  return { engine: t.engine, symbol: t.symbol, side: t.side, setup: t.setup, score: t.score, entryDate: t.entryDate, exitDate: t.exitDate, status: t.status,
    // The stock's own move, which the entry EV gate's forecast reads
    // (engineForecast in lib/trade-pop.mjs; the 2026-12-28 audit).
    ...(Number(t.entrySpot) > 0 && Number(t.exitSpot) > 0 ? { entrySpot: t.entrySpot, exitSpot: t.exitSpot } : {}),
    optionPnlPct: t.optionPnlPct, shadowWhy: t.shadowWhy, ...(t.gateHold ? { gateHold: true } : {}), ...(t.clearedBy ? { clearedBy: t.clearedBy } : {}), regime: t.regime, alloc: t.alloc || undefined, ...(t.fill ? { fill: { basis: t.fill.basis } } : {}), ...(t.test ? { test: true } : {}),
    // The wall a gamma set-up shadow opened under (lib/engines/gamma-wall-check.mjs).
    ...(t.setup === "gamma-wall" && fin(t.facts?.callWall) ? { callWall: t.facts.callWall } : {}),
    contract: isSharesTrade(t) ? { structure: "shares", shares: t.contract.shares, mid: t.contract.mid, optionType: "call" } : { strike: t.contract.strike, expiry: t.contract.expiry, mid: t.contract.mid, optionType: t.contract.optionType, ...(t.contract.qty ? { qty: t.contract.qty } : {}) } };
}

// Trading sessions since `from` (NYSE holidays do not count; 2026-12-22 math
// check), for the re-entry cooldown, the dip ladder window and pruning.
const sessionsSince = sessionsBetween;

// The run-in's `buyShares` swap (live data pack, 2026-11-20): only with share
// trades on and no instrument chosen by hand for the engine ("options" means
// options; "both" already buys a shares twin).
function canSwapToShares(spec, shares) {
  return !!shares && !spec?.core && (!spec?.instrument || spec.instrument === "default");
}
