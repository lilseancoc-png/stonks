// Webull sandbox mirror. Durable intents precede mutations; quantities come
// from cumulative broker fills. Engine exits and conservative expiry controls
// request closes; only confirmed fills or verified flat settlement end exposure.
import { marketSession, expiryControl, optionMorning, etClock } from "./us-equity-calendar.mjs";
import { parsePositions, reconcilePositions, expectedEquities, contractKey, unboundGroupKeys, positionMarks } from "./webull-reconciliation.mjs";
import { bindNewFilledGroups, positionBindings, confirmedOrderLegs, brokerLegKey } from "./webull-position-groups.mjs";
import { ownerGroupBindings, ownerPnlAtMarks } from "./owner-trades.mjs";
import { sharedContractBindings } from "./owner-trades.mjs";
import { createHash, createHmac } from "node:crypto";
import { pickTradeId, entryPrice, markPrice } from "./pick-trade-text.mjs";
import { fillPnlPct, entrySlippagePct, FILL_COLUMNS } from "./track-record-fills.mjs";
import { EXECUTION_POLICY, ENTRY_DWELL_MS, EXIT_CHASE_LAST, executionPrice, endOfDayWindow, entrySessionMatches } from "./webull-execution-policy.mjs";
import { engineName, engineByTag, ENGINES as ENGINE_SPECS, FLAGSHIP } from "./engines/config.mjs";
import { optionTick, NOT_TRADABLE_PREFIX } from "./webull-contracts.mjs";
import { feeBreakdown } from "./webull-fees.mjs";
import { WEBULL_STOCK_SOURCE, yahooBookOff, yahooLastPriceQuote } from "./webull-quotes.mjs";
import { makeCallQuota, quotaClient, quotaStop, EXIT_RESERVE } from "./webull-quota.mjs";
import { isNeverTrade, neverTradeNote, isSharesOnly, sharesOnlyNote } from "./never-trade.mjs";
import { NAV } from "./engines/nav-sizing.mjs";
import { openSharesOf } from "./engines/contracts.mjs";
import { EXIT_TRIES_NOTE, EXIT_TRIES_PER_DAY, exitTriesReviewUncoded, stampSaleHolds } from "./webull-sale-hold.mjs";
import { tradingSessionAt, extendedAllows, extendedEntryOpen, outOfHoursEntry } from "./extended-hours.mjs";
const engineTag = (id) => ENGINE_SPECS[id]?.tag || null;

export const LEDGER_KEY = "webull-paper-ledger.json";
export const ACCOUNT_LABEL = "Webull paper";
const ENTRY_MAX_ATTEMPTS = 2;
const EXIT_MAX_ATTEMPTS = EXIT_TRIES_PER_DAY;
// Scale-out orders per trade (management pack, 2026-12-01).
const TRIM_MAX_ATTEMPTS = 6;
// Refusals of one sale in a day before the mirror stops trying (2026-12-24,
// WEBULL_OWNER_ORDERS). The last one is kept for the closing window.
export const SALE_REFUSALS_PER_DAY = 3;
// Reviews about one unsold position only (saleReviewOnly).
const SALE_REVIEWS = ["EXIT_TRIES_USED", "EOD_EXIT_UNFILLED", "SALE_REFUSED"];
// Marks that say one answer from Webull did not fit the trade (2026-12-30).
// They clear by themselves (checkReview, reviewLooksRight); a mark set before
// these codes existed has none (null) and is read the same way.
const CHECK_REVIEWS = ["FILL_COUNT_MISMATCH", "ORDER_LEGS_MISMATCH", "RECORD_MISSING"];
// The two good looks that clear such a mark are at least this far apart.
const REVIEW_LOOK_GAP_MS = 60000;
// Resting stops (2026-12-02, Owner Settings WEBULL_SHARE_GUARD): stop
// orders placed per trade per session at most (a moved stop re-places), and
// how long the mirror stops trying after Webull refuses both a GTC and a DAY
// stop order.
const STOP_MAX_PER_DAY = 4;
const STOP_READ_EVERY_MS = 10 * 60 * 1000;
export const STOP_UNSUPPORTED_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_RUN_GAP_MS = 60 * 1000;
const RUNS_KEPT = 60;
const GO_LIVE_LOOKBACK_MS = 3 * 60 * 60 * 1000;
const MAX_CANCEL_FAILS = 3;
// Webull answers a cancel request before it applies it, so the order read
// straight after can still show the order working (first live sized window,
// 2026-11-19: "1 cancel unconfirmed" on the last follow-up). Before calling a
// cancel unconfirmed the mirror reads the order again after these waits, as
// long as the run's time budget allows.
export const CANCEL_SETTLE_MS = Object.freeze([1000, 2000]);
// Order reads a new entry and a re-price need (runWebullMirror entryNeed,
// repriceNeed), and what the opening pass leaves for the run's own orders.
const ENTRY_READS = 3 + CANCEL_SETTLE_MS.length, REPRICE_READS = ENTRY_READS + 1 + CANCEL_SETTLE_MS.length;
const READ_RESERVE = 2 * REPRICE_READS;
// Quantities (2026-11-19): an option trade sends its record's `qty` (engines)
// or a risk-sized count (Top Picks), never more than this many contracts
// (10 until 2026-11-20, 25 until 2026-11-23, then 200; owner, 2026-11-23:
// "Options up to 200 contracts per trade or a limit of $200,000 whichever
// first ... Top picks can increase the cap to 200 contracts cap too with the
// same $200,000 limit", and puts "100 contracts or a limit of $100,000").
// Top Picks use the Owner Settings caps WEBULL_PICKS_MAX_QTY /
// WEBULL_PICKS_MAX_PREMIUM_USD and, for a put, WEBULL_PICKS_PUT_MAX_QTY /
// WEBULL_PICKS_PUT_MAX_PREMIUM_USD; an engine trade's record is already
// inside the engines' own caps (ENGINES_MAX_QTY, ENGINES_MAX_PREMIUM_USD and
// the put caps). Every cap applies to new orders only: a ledger trade keeps
// the size it was given.
export const MIRROR_MAX_QTY = 200;
export const PICKS_MAX_QTY = 200;
export const PICKS_MAX_PREMIUM_USD = 200000;
export const PICKS_PUT_MAX_QTY = 100;
export const PICKS_PUT_MAX_PREMIUM_USD = 100000;
// Top Picks risk budget per trade when no Owner Settings value reaches the
// mirror. The engines' ENGINES_RISK_USD default was $2,000 too until
// 2026-12-01 ($10,000 since); Top Picks keep $2,000 unless the Owner saves one.
export const DEFAULT_RISK_USD = 2000;
// Engine stock orders at Webull (Owner rule, 2026-11-19; $2,000 to $25,000
// until 2026-11-23, owner: "For shares its minimum is $10,000 and at most
// $250,000"): each share trade buys at least this many dollars of stock and
// at most this many, at the engine's entry price. Owner Settings WEBULL_STOCK_MIN_USD /
// WEBULL_STOCK_MAX_USD change them (a Vercel value wins); the engine records
// keep their own share counts.
export const STOCK_MIN_USD = 10000;
export const STOCK_MAX_USD = 250000;
// What a mirror run does when its caller passes no sizing: the behavior
// before 2026-11-19 (one contract per option trade, no share orders). The
// endpoint always passes the live switches (Owner Settings WEBULL_QTY,
// WEBULL_PICKS_SIZING, WEBULL_SHARES; each on unless turned off), so this only
// keeps older callers and tests on the path they were written for.
const PICKS_CAPS = Object.freeze({ picksMaxQty: PICKS_MAX_QTY, picksMaxPremiumUsd: PICKS_MAX_PREMIUM_USD, picksPutMaxQty: PICKS_PUT_MAX_QTY, picksPutMaxPremiumUsd: PICKS_PUT_MAX_PREMIUM_USD });
export const DEFAULT_SIZING = Object.freeze({ quantities: false, picksSizing: false, shares: false, riskUsd: DEFAULT_RISK_USD, stockMinUsd: STOCK_MIN_USD, stockMaxUsd: STOCK_MAX_USD, ...PICKS_CAPS });
// Every part on: what the endpoint passes when no switch is off.
export const LIVE_SIZING = Object.freeze({ quantities: true, picksSizing: true, shares: true, riskUsd: DEFAULT_RISK_USD, stockMinUsd: STOCK_MIN_USD, stockMaxUsd: STOCK_MAX_USD, ...PICKS_CAPS });

// Webull's order statuses: SUBMITTED, CANCELLED, FAILED, FILLED, PARTIAL_FILLED
// ("PARTIAL FILLED" in the SDK's labels). Anything not known to be final
// counts as still working, so an unfamiliar status can never let a second
// order go out next to a live one. CANCEL_FAILED is the mirror's own marker.
const WAIT_NOTE = "Waiting: orders are paused until the broker holdings check passes.";
// An entry held for the next run by Webull's paper call limit (lib/webull-quota.mjs).
const QUOTA_NOTE = "Waiting: Webull's call limit for this minute is used up; the entry goes out at the next run.";
const SHARED_WAIT = "Waiting:";
// A sale that will not go through (2026-12-22). 12 tries in one session put
// the trade up for review. Until this date the review had no code, so it never
// cleared, and it held every new buy in the account even after the sale.
const SAME_STOCK_WAIT = `${SHARED_WAIT} a sale in this stock has not gone through at Webull yet.`;
const FINAL = new Set(["FILLED", "CANCELLED", "FAILED", "REJECTED", "EXPIRED"]);
// Stock has no expiry: no expiry control, never "expired".
const NO_EXPIRY = Object.freeze({ known: true, due: false, expired: false, stock: true });

const num = (v) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);

// Bearer token the build workflow sends to trigger a run. Derived from a
// secret both Vercel and GitHub already hold (R2_SECRET_ACCESS_KEY), so no new
// shared secret is needed and the token itself never appears in a log.
export function mirrorTriggerToken(secret) {
  return createHmac("sha256", String(secret)).update("webull-mirror-trigger:v1").digest("hex");
}

// --- Contract description ----------------------------------------------------

function ymd(expirySec) {
  const n = num(expirySec);
  if (n == null) return null;
  const d = new Date(n * 1000);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

// Legs as Webull wants them, opening direction. Null when the record entry
// can't be described (no contract, missing strikes).
export function mirrorLegs(e) {
  const c = e?.contract;
  if (!c) return null;
  const structure = c.structure || "long";
  // A share trade has no option legs: it is one stock line (isStockTrade).
  if (structure === "shares") return [];
  if (structure === "debit_vertical" || structure === "credit_vertical") {
    if (!Array.isArray(c.legs) || c.legs.length !== 2 || c.legs.some((l) => ![1, -1].includes(num(l.qty))) || c.legs.filter((l) => num(l.qty) === 1).length !== 1) return null;
    const legs = c.legs.map((l) => ({
      side: (num(l.qty) || 0) > 0 ? "BUY" : "SELL",
      type: String(l.type || c.optionType || e.side) === "put" ? "PUT" : "CALL",
      strike: num(l.strike),
      expiry: ymd(l.expiry ?? c.expiry),
      expirySec: num(l.expiry ?? c.expiry),
      lastTradingDate: l.lastTradingDate || c.lastTradingDate || null,
    }));
    return legs.every((l) => l.strike > 0 && l.expiry && l.expiry === legs[0].expiry && l.type === legs[0].type) && legs[0].strike !== legs[1].strike ? legs : null;
  }
  if (structure !== "long") return null;
  const strike = num(c.strike), expiry = ymd(c.expiry);
  if (strike == null || !expiry) return null;
  return [{ side: "BUY", type: e.side === "put" ? "PUT" : "CALL", strike, expiry, expirySec: num(c.expiry), lastTradingDate: c.lastTradingDate || null }];
}

// The date of a split the engine trade `e` was rescaled for that this
// ledger trade has not followed, or null. An option ledger whose strikes
// already match the engine's (it was first mirrored after the split) is in
// the new units; a stock ledger is behind when the split is dated after its
// fill (or, unfilled, after the engine entry its size was set from).
export function splitSinceLedger(t, e) {
  const acts = Array.isArray(e?.corpActions) ? e.corpActions.filter((a) => a?.type === "split" && a.date) : [];
  if (!acts.length || !t || !(t.openQty > 0 || t.state === "entering")) return null;
  const last = acts.map((a) => String(a.date)).sort().at(-1);
  if (isStockTrade(t)) { const since = Date.parse(t.fillIso || t.engineEntryIso || ""); return !Number.isFinite(since) || Date.parse(last) > since ? last : null; }
  const now = mirrorLegs(e);
  if (!Array.isArray(now) || !Array.isArray(t.legs) || now.length !== t.legs.length) return last;
  const sorted = (legs) => legs.map((l) => num(l.strike)).sort((a, b) => a - b);
  const a = sorted(now), b = sorted(t.legs);
  return a.some((s, i) => !(Math.abs(s - b[i]) < 0.005)) ? last : null;
}

export function isCredit(structure) {
  return structure === "credit_vertical";
}

// A share trade (engine `contract.structure: "shares"`, 2026-11-19 on Webull):
// long stock, bought at entry and sold at exit, never sold short.
export const isStockTrade = (t) => t?.structure === "shares" || t?.contract?.structure === "shares";

// --- Quantities ----------------------------------------------------------------

const clampQty = (n, cap = MIRROR_MAX_QTY) => Math.min(Math.min(MIRROR_MAX_QTY, cap), Math.max(1, Math.floor(n)));
// A contract cap as set (Owner Settings or Vercel): a whole number from 1 to
// MIRROR_MAX_QTY, anything else the default.
export const normalizeQtyCap = (v, fallback = PICKS_MAX_QTY) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MIRROR_MAX_QTY ? n : fallback;
};
// A premium cap as set: $1,000 to $1,000,000, anything else the default.
export const normalizePremiumCap = (v, fallback = PICKS_MAX_PREMIUM_USD) => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 1000 && n <= 1000000 ? n : fallback;
};
const DAY_SEC = 86400;

// Top Picks risk sizing (2026-11-19, the engines' rule from the roadmap brief):
// risk per contract is the whole premium for an option held under a month,
// else premium x stop x 1.25 (the stop can gap), never more than the premium;
// a credit spread risks its width less the credit. Contracts = budget / risk,
// at least 1 and at most the Top Picks cap (`maxQty`, WEBULL_PICKS_MAX_QTY,
// 200 unless set; never above MIRROR_MAX_QTY) and the premium cap
// (`maxPremiumUsd`, WEBULL_PICKS_MAX_PREMIUM_USD, $200,000: contracts x
// price x 100, a credit spread its width less the credit), whichever comes
// first. A Top Pick is never skipped for size: the record trade exists
// either way, so the mirror buys at least one. The caller passes the put
// caps for a put (picksCapsFor). The Top Picks record itself stays in
// percent per contract.
export function picksRiskQty(e, budgetUsd = DEFAULT_RISK_USD, maxQty = PICKS_MAX_QTY, maxPremiumUsd = PICKS_MAX_PREMIUM_USD) {
  const c = e?.contract || {}, budget = num(budgetUsd);
  const price = num(entryPrice(e));
  if (!(budget > 0) || !(price > 0)) return { qty: 1, riskPerContract: null };
  const structure = c.structure || "long";
  let risk, cash1;
  if (structure === "credit_vertical") {
    const strikes = (Array.isArray(c.legs) ? c.legs : []).map((l) => num(l.strike)).filter((x) => x != null);
    const width = strikes.length === 2 ? Math.abs(strikes[0] - strikes[1]) : null;
    if (!(width > price)) return { qty: 1, riskPerContract: null };
    risk = (width - price) * 100; cash1 = risk;
  } else {
    const premium = price * 100;
    const expSec = num(c.expiry ?? c.legs?.[0]?.expiry), entrySec = Date.parse(e.entryDate) / 1000;
    const dte = expSec != null && Number.isFinite(entrySec) ? (expSec - entrySec) / DAY_SEC : null;
    const stopFrac = Math.abs(num(e.exitPolicy?.stopPct) ?? 50) / 100;
    // Under a month (or an unknown expiry): the whole premium is at risk.
    risk = dte == null || dte < 30 ? premium : Math.min(premium, premium * (stopFrac > 0 ? stopFrac : 0.5) * 1.25);
    cash1 = premium;
  }
  if (!(risk > 0)) return { qty: 1, riskPerContract: null };
  const premUsd = normalizePremiumCap(maxPremiumUsd), qtyCap = normalizeQtyCap(maxQty);
  const premQty = cash1 > 0 ? Math.max(1, Math.floor(premUsd / cash1 + 1e-9)) : qtyCap;
  const cap = Math.min(qtyCap, premQty), want = Math.floor(budget / risk);
  return { qty: clampQty(want, cap), riskPerContract: r2(risk), cap, capBy: premQty < qtyCap ? "premium" : "contracts", maxPremiumUsd: premUsd, ...(want > cap ? { capped: true, wantQty: want } : {}) };
}
// The Top Picks caps for one record trade: a put (side "put") is held under
// the put caps too, never over the calls' (2026-11-23).
export function picksCapsFor(e, s = DEFAULT_SIZING) {
  const qty = normalizeQtyCap(s?.picksMaxQty), prem = normalizePremiumCap(s?.picksMaxPremiumUsd);
  if (e?.side !== "put") return { maxQty: qty, maxPremiumUsd: prem };
  return { maxQty: Math.min(qty, normalizeQtyCap(s?.picksPutMaxQty, PICKS_PUT_MAX_QTY)), maxPremiumUsd: Math.min(prem, normalizePremiumCap(s?.picksPutMaxPremiumUsd, PICKS_PUT_MAX_PREMIUM_USD)) };
}

// The stock order range in force: a value set in the Vercel environment wins,
// else the saved Owner Settings value, else the default. 0 (or blank) for the
// minimum = no minimum. A minimum above the maximum is read as the maximum,
// so the range is never empty.
export function stockRangeFromSettings(values = {}, env = process.env) {
  const pick = (key, pinned) => (pinned != null && String(pinned).trim() !== "" ? pinned : values?.[key]);
  const read = (raw, fallback, floor) => {
    if (raw == null || String(raw).trim() === "") return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= floor ? n : fallback;
  };
  const maxUsd = read(pick("WEBULL_STOCK_MAX_USD", env?.WEBULL_STOCK_MAX_USD), STOCK_MAX_USD, 1);
  const minUsd = Math.min(read(pick("WEBULL_STOCK_MIN_USD", env?.WEBULL_STOCK_MIN_USD), STOCK_MIN_USD, 0), maxUsd);
  return { stockMinUsd: minUsd, stockMaxUsd: maxUsd };
}
// The Top Picks caps at Webull (2026-11-20; premium and put caps
// 2026-11-23): Owner Settings WEBULL_PICKS_MAX_QTY (1 to MIRROR_MAX_QTY,
// default 200), WEBULL_PICKS_MAX_PREMIUM_USD (default $200,000),
// WEBULL_PICKS_PUT_MAX_QTY (default 100), WEBULL_PICKS_PUT_MAX_PREMIUM_USD
// (default $100,000); a Vercel value wins; blank or out of range = the
// default.
export function picksCapFromSettings(values = {}, env = process.env) {
  // Each key is read by name (the Owner Settings smoke checks every key is
  // really read from the environment).
  const raw = (key, pinned) => { const v = pinned != null && String(pinned).trim() !== "" ? pinned : values?.[key]; return v == null || String(v).trim() === "" ? null : Number(String(v).trim()); };
  const q = (v, d) => (v == null ? d : normalizeQtyCap(v, d));
  const p = (v, d) => (v == null ? d : normalizePremiumCap(v, d));
  return {
    picksMaxQty: q(raw("WEBULL_PICKS_MAX_QTY", env?.WEBULL_PICKS_MAX_QTY), PICKS_MAX_QTY),
    picksMaxPremiumUsd: p(raw("WEBULL_PICKS_MAX_PREMIUM_USD", env?.WEBULL_PICKS_MAX_PREMIUM_USD), PICKS_MAX_PREMIUM_USD),
    picksPutMaxQty: q(raw("WEBULL_PICKS_PUT_MAX_QTY", env?.WEBULL_PICKS_PUT_MAX_QTY), PICKS_PUT_MAX_QTY),
    picksPutMaxPremiumUsd: p(raw("WEBULL_PICKS_PUT_MAX_PREMIUM_USD", env?.WEBULL_PICKS_PUT_MAX_PREMIUM_USD), PICKS_PUT_MAX_PREMIUM_USD),
  };
}
// Whole shares for one engine stock order: the record's count when its cost
// at the entry price is inside the range, else raised to the fewest shares
// that reach the minimum, or cut to the most that stay under the maximum.
// One share costing more than the maximum = null (not bought).
export function stockOrderShares(recordShares, price, minUsd = STOCK_MIN_USD, maxUsd = STOCK_MAX_USD) {
  const n = num(recordShares), px = num(price);
  if (!Number.isInteger(n) || n < 1) return { qty: null, basis: "shares" };
  const hi = num(maxUsd) > 0 ? num(maxUsd) : null;
  const lo = Math.min(num(minUsd) > 0 ? num(minUsd) : 0, hi ?? Infinity);
  if (!(px > 0)) return { qty: n, basis: "shares" };
  const fitMax = hi != null ? Math.floor(hi / px + 1e-9) : Infinity;
  if (fitMax < 1) return { qty: null, basis: "shares-over-max" };
  if (n * px > (hi ?? Infinity) + 1e-9) return { qty: fitMax, basis: "shares-max" };
  if (n * px < lo - 1e-9) return { qty: Math.min(Math.ceil(lo / px - 1e-9), fitMax), basis: "shares-min" };
  return { qty: n, basis: "shares" };
}

// What one record trade asks Webull for. Options: an engine trade's `qty`
// (1 to MIRROR_MAX_QTY, 200; a missing value is 1, as on every trade before
// 2026-11-17), a Top Pick's risk size behind its own switch; one contract
// when the quantities switch is off. Shares: the record's whole-share count,
// moved inside the stock order range (stockOrderShares; the shares switch
// decides whether a share trade reaches the mirror at all).
export function mirrorQty(e, sizing = DEFAULT_SIZING) {
  const c = e?.contract || {}, s = { ...DEFAULT_SIZING, ...(sizing || {}) };
  if (c.structure === "shares") {
    const n = num(c.shares);
    if (!(Number.isInteger(n) && n > 0)) return { qty: null, recordQty: null, basis: "shares" };
    const r = stockOrderShares(n, entryPrice(e), s.stockMinUsd, s.stockMaxUsd);
    // The range as applied (a minimum above the maximum reads as the maximum).
    const hi = num(s.stockMaxUsd) > 0 ? num(s.stockMaxUsd) : null, lo = Math.min(num(s.stockMinUsd) > 0 ? num(s.stockMinUsd) : 0, hi ?? Infinity);
    return { qty: r.qty, recordQty: n, basis: r.basis, ...(r.basis !== "shares" ? { stockMinUsd: lo, stockMaxUsd: hi } : {}) };
  }
  const recordQty = Number.isInteger(num(c.qty)) && num(c.qty) > 0 ? num(c.qty) : null;
  if (!s.quantities) return { qty: 1, recordQty, basis: "one" };
  if (e?.engine) return { qty: clampQty(recordQty ?? 1), recordQty, basis: recordQty == null ? "one" : recordQty > MIRROR_MAX_QTY ? "record-capped" : "record" };
  if (!s.picksSizing) return { qty: 1, recordQty, basis: "one" };
  // No budget given (riskUsd null: the Owner Settings file drops a value equal
  // to its default, and no Vercel value) means the $2,000 default, not one
  // contract (2026-11-23 readiness audit).
  const budget = num(s.riskUsd) > 0 ? num(s.riskUsd) : DEFAULT_RISK_USD;
  const caps = picksCapsFor(e, s);
  const r = picksRiskQty(e, budget, caps.maxQty, caps.maxPremiumUsd);
  return { qty: r.qty, recordQty, basis: "risk", riskPerContract: r.riskPerContract, riskUsd: budget, maxQty: r.cap, ...(r.capBy === "premium" ? { capBy: "premium", maxPremiumUsd: r.maxPremiumUsd } : {}), ...(r.capped ? { capped: true, wantQty: r.wantQty } : {}) };
}

// Option ticks: $0.01 under $3, $0.05 at $3 and up (the Penny Interval
// Program rule; a nickel is always a valid price there). Spreads trade in
// pennies. A contract Webull's own list flags as outside the program
// (ppind false, lib/webull-contracts.mjs, 2026-11-19) steps $0.05 under $3
// and $0.10 at $3 and up.
export function roundTick(price, { spread = false, nickel = false, ppind = null } = {}) {
  const p = num(price);
  if (p == null || !(p > 0)) return null;
  const step = optionTick(p, { ppind, spread });
  const tick = nickel ? Math.max(0.05, step) : step;
  return Number(Math.max(tick, Math.round(p / tick) * tick).toFixed(2));
}

function priceText(p) {
  return Number(p).toFixed(2);
}

// Deterministic client_order_id (Webull caps it at 32 chars, unique per
// account): a rerun of the same attempt reuses the same id, so a crash between
// placing and saving can't double-buy. A strategy-engine order carries its
// engine's three-letter tag right after "ms" ("mstec…" = Technicals), so the
// engine can be read in the Webull app itself; a Top Picks order keeps the
// plain form ("ms" + 28 hex characters, which can never spell a tag). Always
// 30 characters. The id is stored on each attempt, so orders sent before the
// tag was added (2026-11-16) keep the id they were sent with.
export function clientOrderId(tradeId, phase, attempt, engine = null) {
  const hex = createHash("sha256").update(`${tradeId}|${phase}|${attempt}`).digest("hex");
  const tag = engine ? String(engineTag(engine) || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6) : "";
  return "ms" + tag + hex.slice(0, 28 - tag.length);
}
// "mstec3fa9…" → "TEC"; a Top Picks order id → "TOP". For reading an order
// id back (the page and the downloads use the stored `engine` instead).
export function orderIdTag(coid) {
  const m = /^ms([a-z]{3})[0-9a-f]+$/.exec(String(coid || ""));
  return m && engineByTag(m[1].toUpperCase()) ? m[1].toUpperCase() : FLAGSHIP.tag;
}
// What an order's id starts with at Webull: "mstec" for a tagged engine
// order, "ms" for Top Picks and for any order sent before tags (null when
// the attempt has no id). The id itself never goes to the page.
// "hand" (2026-12-11) for an order the Owner placed in the Webull app that
// the mirror adopted (a hand sale taken as an exit, a manual recovery).
export function orderIdPrefix(coid) {
  if (!coid) return null;
  // An Owner order adopted as an exit (adoptOwnerHandCloses): not ours.
  if (!/^ms/.test(String(coid))) return "hand";
  const tag = orderIdTag(coid);
  return tag === FLAGSHIP.tag ? "ms" : "ms" + tag.toLowerCase();
}

// A resting stop for an engine share trade (2026-12-02): a SELL STOP_LOSS
// order at the engine's own stop price (Webull's stock order types:
// STOP_LOSS with stop_price; GTC first, DAY when GTC is refused). Long only:
// it can only sell shares the trade holds.
export function buildStopOrder(t, stopPrice, coid, quantity, tif = "GTC") {
  if (!isStockTrade(t)) throw new Error("resting stops are for share trades only");
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error("invalid order quantity");
  if (!(Number(stopPrice) > 0)) throw new Error("invalid stop price");
  return {
    client_order_id: coid,
    combo_type: "NORMAL",
    symbol: t.symbol,
    instrument_type: "EQUITY",
    market: "US",
    order_type: "STOP_LOSS",
    stop_price: priceText(Math.floor(Number(stopPrice) * 100 + 1e-9) / 100),
    quantity: String(quantity),
    side: "SELL",
    time_in_force: tif === "DAY" ? "DAY" : "GTC",
    support_trading_session: "CORE",
    entrust_type: "QTY",
  };
}

// One Webull order body. phase "entry" opens, "exit" closes.
// tradingSession (2026-12-07, 23/5 trading): the stock order's
// support_trading_session - CORE (09:30-16:00 ET), ALL (04:00-20:00, so
// pre-market and after-hours) or NIGHT (20:00-04:00). Options are CORE only
// (Webull refuses them outside it with HTTP 417), so the argument is ignored
// for them. See lib/extended-hours.mjs.
export function buildOrder(t, phase, limit, coid, quantity = 1, tradingSession = "CORE") {
  if (!Number.isInteger(quantity) || quantity < 1) throw new Error("invalid order quantity");
  if (isStockTrade(t)) {
    if (!["CORE", "ALL", "NIGHT"].includes(tradingSession)) throw new Error("invalid trading session");
    // Webull OpenAPI stock order (developer.webull.com/apis/docs/trade-api/stock,
    // "Limit Buy" example; the official Python SDK 3.0.4 samples/order/
    // order_stock_client.py). Whole shares, DAY, limit only outside the
    // regular session. Long only: BUY opens, SELL closes, never SHORT.
    return {
      client_order_id: coid,
      combo_type: "NORMAL",
      symbol: t.symbol,
      instrument_type: "EQUITY",
      market: "US",
      order_type: "LIMIT",
      limit_price: priceText(limit),
      quantity: String(quantity),
      side: phase === "entry" ? "BUY" : "SELL",
      time_in_force: "DAY",
      support_trading_session: tradingSession,
      entrust_type: "QTY",
    };
  }
  const spread = t.legs.length > 1;
  const credit = isCredit(t.structure);
  const opening = phase === "entry";
  // Order-level side: buying the position (long / debit spread open, credit
  // spread close) is BUY; the reverse is SELL.
  const buying = opening ? !credit : credit;
  const flip = (s) => (s === "BUY" ? "SELL" : "BUY");
  const legs = t.legs.map((l) => ({
    side: opening ? l.side : flip(l.side),
    quantity: String(quantity),
    symbol: t.symbol,
    strike_price: String(l.strike),
    option_expire_date: l.expiry,
    instrument_type: "OPTION",
    option_type: l.type,
    market: "US",
  }));
  const order = {
    client_order_id: coid,
    instrument_type: "OPTION", market: "US", symbol: t.symbol,
    combo_type: "NORMAL",
    order_type: "LIMIT",
    quantity: String(quantity),
    limit_price: priceText(limit),
    option_strategy: spread ? "VERTICAL" : "SINGLE",
    side: buying ? "BUY" : "SELL",
    time_in_force: "DAY",
    entrust_type: "QTY",
    legs,
  };
  if (!spread) order.position_intent = opening ? "BUY_TO_OPEN" : "SELL_TO_CLOSE";
  return order;
}

// --- Labels ------------------------------------------------------------------

// + = the paper price is above the engine's.
export function diffPct(paper, engine) {
  const p = num(paper), e = num(engine);
  if (p == null || e == null || !(e > 0)) return null;
  return r1((p / e - 1) * 100);
}

function relWord(pct, actual, modeled) {
  if (pct == null) return "";
  if (Math.abs(actual - modeled) < 1e-9) return "at the engine's price";
  return `${Math.abs(pct) < 0.05 ? "<0.1" : Math.abs(pct).toFixed(1)}% ${actual > modeled ? "above" : "below"} engine`;
}

export function entryLabel(t) {
  const d = t.entryDiffPct;
  if (d == null) return null;
  return isCredit(t.structure) ? `Paper sold to open ${relWord(d, t.fillPrice, t.engineEntryPrice)}` : `Paper bought ${relWord(d, t.fillPrice, t.engineEntryPrice)}`;
}

export function exitLabel(t) {
  const d = t.exitDiffPct;
  if (d == null) return null;
  return isCredit(t.structure) ? `Paper bought back ${relWord(d, t.closeFillPrice, t.engineExitPrice)}` : `Paper sold ${relWord(d, t.closeFillPrice, t.engineExitPrice)}`;
}

// Why an engine stock order's share count differs from the record's (the
// Owner's stock order range), or null when it does not.
export function stockSizeNote(t) {
  const r = t?.stockRange, usd = (v) => `$${Math.round(Number(v)).toLocaleString("en-US")}`;
  if (!r) return null;
  if (t.qtyBasis === "shares-min") return `Raised to the ${usd(r.minUsd)} stock order minimum: ${t.requestedQty} shares (record ${t.recordQty})`;
  if (t.qtyBasis === "shares-max") return `Cut to the ${usd(r.maxUsd)} stock order maximum: ${t.requestedQty} shares (record ${t.recordQty})`;
  if (t.qtyBasis === "shares-over-max") return `One share costs more than the ${usd(r.maxUsd)} stock order maximum`;
  return null;
}

export function paperPnlPct(t) {
  if (saleWasBlocked(t)) return null;
  const open = num(t.fillPrice), close = num(t.closeFillPrice);
  if (open == null || close == null || !(open > 0)) return null;
  return r1(isCredit(t.structure) ? (open - close) / open * 100 : (close / open - 1) * 100);
}

// A sale Webull would not take: an open order of the Owner's held the contracts
// or shares (`saleBlocked`, WEBULL_OWNER_ORDERS), or Webull answered that the
// sale would reverse the position, its answer in the same case. What it sold
// for in the end says how long it was stuck, not how the engine did, so it has
// no paper result: the prices stay, and the averages, the fill checks and the
// chance-of-profit check leave it out. The engine's own record is not touched.
export function saleWasBlocked(t) {
  return !!t?.saleBlocked || !!t?.handClose?.stuck || (t?.exitAttempts || []).some((a) => /REVERSE/.test(String(a?.brokerError?.code || "")));
}

// --- Market hours ------------------------------------------------------------

export function isRegularSession(nowMs) { return marketSession(nowMs).trading; }

// Webull refuses option orders outside 9:30-16:00 ET with HTTP 417
// OPENAPI_OPTION_ONLY_SUPPORT_MARKET_IN_CORE_TIME, paper accounts included.
export function isOrderNotFoundError(err) {
  return /not present|not exist|not found/i.test(String(err?.message || ""));
}

export function isMarketClosedError(err) {
  return /CORE_TIME/i.test(String(err?.code || "")) || /available trading hours/i.test(String(err?.message || ""));
}

// Preview -> estimated fee in $ for the whole order (Webull answers
// { estimated_cost, estimated_transaction_fee, currency }).
export function parsePreviewFee(resp) {
  const body = Array.isArray(resp) ? resp[0] : resp?.data && typeof resp.data === "object" ? resp.data : resp;
  const fee = num(body?.estimated_transaction_fee ?? body?.estimated_fee ?? body?.fee);
  return fee != null && fee >= 0 ? fee : null;
}

// --- Ledger ------------------------------------------------------------------

export function emptyLedger() {
  return { version: 1, goLiveIso: null, lastRunIso: null, accountId: null, trades: {}, runs: [] };
}

// A Top Picks row is keyed by its entry-time ID; a strategy-engine row
// (lib/engines/) carries its own tagged ID ("TEC:AAPL-C-11/16/26-11:00"), so
// two engines that open one name in one run stay apart.
export const mirrorTradeId = (e) => (e?.engine && e?.tradeId ? String(e.tradeId) : pickTradeId(e));

function engineIndex(acc) {
  const map = new Map();
  for (const e of Array.isArray(acc?.open) ? acc.open : []) if (e?.symbol && e.entryDate) map.set(mirrorTradeId(e), { e, closed: false });
  for (const e of Array.isArray(acc?.closed) ? acc.closed : []) if (e?.symbol && e.entryDate) map.set(mirrorTradeId(e), { e, closed: true });
  return map;
}

// --- Strategy engines ----------------------------------------------------------
// Every engine shares the one paper account. Their trades join the Top Picks
// record for a mirror run (Top Picks rows first, then engine rows, rows an
// engine marked "held by another engine" last) and are told apart by
// `engine` on the ledger trade.
//   mirrorNew false (ENGINES_MIRROR=0): no new engine trade enters the mirror;
//   trades already in the ledger keep being managed and closed.
export const sourceName = (id) => engineName(id || "flagship");
// Fixed labels for the public log line (see describeReviewKinds).
export const REVIEW_KIND_LABELS = {
  EOD_ORDER_UNCONFIRMED: "order outcome unconfirmed at the close",
  EOD_EXIT_UNFILLED: "signaled exit unfilled at the close",
  EXIT_TRIES_USED: "sale not filled after 12 tries",
  SALE_REFUSED: "sale refused by Webull",
  CANCEL_UNCONFIRMED: "cancel unconfirmed",
  FILL_PRICE_UNCONFIRMED: "fill price not confirmed",
  SPLIT_REVIEW: "stock split since entry",
  FILL_COUNT_MISMATCH: "fill count did not match the order",
  ORDER_LEGS_MISMATCH: "order contracts did not match the trade",
  RECORD_MISSING: "trade missing from the record",
};
function countReviewKinds(kinds) {
  const out = {};
  for (const { kind, source } of kinds) { const k = source ? `${kind} (${source})` : kind; out[k] = (out[k] || 0) + 1; }
  return out;
}
// "1 order outcome unconfirmed at the close (Fundamentals)" for a public log.
// "3 order status unavailable; 1 cancel unconfirmed" from a { label: n } map of
// fixed labels (summary.errorKinds / pendingKinds; never a ticker or an ID).
export function describeKindCounts(k) {
  if (!k || typeof k !== "object") return "";
  return Object.entries(k).map(([label, n]) => `${Number(n) || 0} ${String(label).replace(/[^a-z0-9 %/-]/gi, "").slice(0, 80)}`).slice(0, 6).join("; ");
}
export function describeReviewKinds(summary) {
  const k = summary?.reviewKinds;
  if (!k || typeof k !== "object") return "";
  return Object.entries(k).map(([label, n]) => `${Number(n) || 0} ${String(label).slice(0, 80)}`).slice(0, 6).join("; ");
}
// --- Cash check (no margin, ever) ------------------------------------------------
// Before each opening order the mirror checks that the paper account's cash
// buying power covers it, so no buy can lean on margin. Exits never wait for it.
//
// Field: Webull's US Account Balance reply (GET /trading/assets/balances/get,
// the SDK's account_v2.get_account_balance), as the US API reference lays it
// out (developer.webull.com/apis/docs/reference/account-balance, read
// 2026-11-19): a per-currency list `account_currency_assets`, each row with
// `currency`, `cash_balance`, `settled_cash` and `buying_power`, plus
// `total_cash_balance` at the top. The US reply has no `cash_power`. The
// mirror reads the USD row's settled cash, else its cash balance, else
// total_cash_balance; `buying_power` and every margin field include margin
// and are never read. A negative cash figure (money owed) counts as 0, so no
// opening buy goes. No captured sandbox reply is in the repo, so the mirror
// saves the live reply's key names (never values) as `balanceShape` in the
// ledger. A reply with none of these fields counts as "cash unknown": the
// order still goes and the run summary warns.
export const CASH_NOTE = "Not enough cash; no margin is used.";
export function parseCashPower(resp) {
  const body = resp && typeof resp === "object" && resp.data && typeof resp.data === "object" && !Array.isArray(resp.data) ? resp.data : resp;
  if (!body || typeof body !== "object") return null;
  const rows = Array.isArray(body.account_currency_assets) ? body.account_currency_assets : null;
  const usd = rows?.find((r) => String(r?.currency || "").toUpperCase() === "USD");
  const topUsd = !body.total_asset_currency || String(body.total_asset_currency).toUpperCase() === "USD";
  const v = num(usd?.settled_cash) ?? num(usd?.cash_balance) ?? (topUsd ? num(body.total_cash_balance) : null);
  return v == null ? null : Math.max(0, v);
}
// The account's value (2026-12-02, per-engine sizing, lib/engines/nav-sizing.mjs):
// the same balance reply's net liquidation value, top level, else the USD
// row's. Positive values only; null when the reply has none.
export function parseAccountValue(resp) {
  const body = resp && typeof resp === "object" && resp.data && typeof resp.data === "object" && !Array.isArray(resp.data) ? resp.data : resp;
  if (!body || typeof body !== "object") return null;
  const rows = Array.isArray(body.account_currency_assets) ? body.account_currency_assets : null;
  const usd = rows?.find((r) => String(r?.currency || "").toUpperCase() === "USD");
  const topUsd = !body.total_asset_currency || String(body.total_asset_currency).toUpperCase() === "USD";
  const v = (topUsd ? num(body.total_net_liquidation_value) ?? num(body.net_liquidation_value) : null) ?? num(usd?.net_liquidation_value);
  return v != null && v > 0 ? v : null;
}
// The account value the mirror sizes from: the ledger's last read when under
// NAV.maxAgeDays old, else the Owner Settings value ACCOUNT_NAV_USD
// (`nav.fallback`), else that last read up to NAV.holdDays old (the first run
// after the site was down sizes like the engines did), else none. `nav` is the
// endpoint's { on, scale, fallback }.
export function navForMirror(ledger, nav = null, nowMs = Date.now()) {
  if (!nav?.on) return null;
  // engineNav (2026-12-07): the account value less the Owner's own P/L.
  const a = ledger?.account, v = num(a?.engineNav) ?? num(a?.nav), age = a ? (nowMs - Date.parse(a.asOf)) / 86400000 : null;
  const read = v != null && v >= NAV.navMin && Number.isFinite(age) && age >= -1 && age <= NAV.holdDays ? { nav: v, source: "webull", asOf: a.asOf } : null;
  if (read && age <= NAV.maxAgeDays) return read;
  const f = num(nav.fallback);
  return f != null && f >= NAV.navMin ? { nav: f, source: "setting", asOf: null } : read && { ...read, held: true };
}
// The mirror's sizing with the account value applied (ENGINES_NAV_SIZING on
// and a value known): Top Picks risk NAV.topPicksPct of the account a trade
// (times the scale) with one option's premium at most NAV.optionPremPct; the
// engine stock order range becomes $1,000 to NAV.orderMaxPct of the account
// unless the Owner set a range (the engines size each lot themselves); and
// opening orders keep NAV.cashFloorPct of the account in cash. No value:
// the sizing as given.
export function navMirrorSizing(sizing, ledger, nowMs = Date.now()) {
  const n = navForMirror(ledger, sizing?.nav, nowMs);
  if (!n) return { ...sizing };
  const pct = (p) => Math.round((n.nav * p) / 100), scale = num(sizing.nav.scale) || 1;
  // normalizePremiumCap takes $1,000 to $1,000,000; held inside it.
  const prem = Math.max(1000, Math.min(1000000, pct(NAV.optionPremPct)));
  return {
    ...sizing,
    riskUsd: pct(NAV.topPicksPct * scale),
    picksMaxPremiumUsd: Math.min(num(sizing.picksMaxPremiumUsd) ?? PICKS_MAX_PREMIUM_USD, prem),
    picksPutMaxPremiumUsd: Math.min(num(sizing.picksPutMaxPremiumUsd) ?? PICKS_PUT_MAX_PREMIUM_USD, prem),
    ...(sizing.nav.stockMinSet ? {} : { stockMinUsd: NAV.minOrderUsd }),
    ...(sizing.nav.stockMaxSet ? {} : { stockMaxUsd: pct(NAV.orderMaxPct) }),
    cashFloorUsd: pct(NAV.cashFloorPct),
    navUsd: Math.round(n.nav), navSource: n.source,
  };
}
export const CASH_FLOOR_NOTE = "The account's cash floor would be passed.";
// Key names only, never values: what the live reply carries.
export function balanceShape(resp) {
  const body = resp && typeof resp === "object" && resp.data && typeof resp.data === "object" && !Array.isArray(resp.data) ? resp.data : resp;
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const row = Array.isArray(body.account_currency_assets) ? body.account_currency_assets[0] : null;
  return { top: Object.keys(body).slice(0, 30), currencyRow: row && typeof row === "object" ? Object.keys(row).slice(0, 30) : null };
}
// Cash an opening order ties up: a share buy pays price x shares, an option
// or debit spread pays the premium x 100, and a credit spread holds its width
// less the credit x 100. Plus the previewed fee when Webull gave one.
export function openingCash(t, limit, quantity, fee = null) {
  const px = num(limit), q = Number(quantity);
  if (!(px > 0) || !Number.isInteger(q) || q < 1) return null;
  let base;
  if (isStockTrade(t)) base = px * q;
  else if (isCredit(t.structure) && t.legs?.length > 1) {
    const ks = t.legs.map((l) => num(l.strike)).filter((k) => k != null);
    const width = ks.length > 1 ? Math.max(...ks) - Math.min(...ks) : null;
    if (!(width > 0)) return null;
    base = Math.max(0, width - px) * 100 * q;
  } else base = px * 100 * q;
  const f = num(fee);
  return Math.round((base + (f != null && f > 0 ? f : 0)) * 100) / 100;
}

// Engine share trades (contract.structure "shares": the signal engines' share
// setups and the Trend / Momentum core engines) reach Webull as stock orders
// since 2026-11-19. shares false (the Owner Settings switch WEBULL_SHARES
// off): no new share trade joins; share trades already in the ledger keep
// being managed and closed, like ENGINES_MIRROR for every engine trade.
export function mergeEngineTrades(acc, enginesRecord, ledger, { mirrorNew = true, shares = false } = {}) {
  if (!Array.isArray(acc?.open) || !Array.isArray(acc?.closed)) return acc;
  const rows = (list) => (Array.isArray(list) ? list : []).filter((e) => e?.engine && e.tradeId && e.symbol && e.entryDate);
  const known = (e) => !!ledger?.trades?.[String(e.tradeId)];
  const keep = (e) => known(e) || mirrorNew && (shares || e.contract?.structure !== "shares");
  const open = rows(enginesRecord?.open).filter(keep), closed = rows(enginesRecord?.closed).filter(keep);
  return { ...acc, open: [...acc.open, ...open.filter((e) => !e.noMirror), ...open.filter((e) => e.noMirror)], closed: [...acc.closed, ...closed] };
}
// A ledger narrowed to one record's trades: "flagship" (Top Picks), "engines",
// or "all". Reports only; a mirror run always reads the whole ledger.
export function scopeLedger(ledger, scope = "flagship") {
  if (scope === "all" || !ledger?.trades) return ledger;
  const want = scope === "engines";
  return { ...ledger, trades: Object.fromEntries(Object.entries(ledger.trades).filter(([, t]) => !!t?.engine === want)) };
}

// The core catch-up (strategy review pack, 2026-12-02; Owner Settings
// WEBULL_CORE_CATCHUP, on unless turned off). The Trend follower's lot opened
// on 17 November 2026, two days before share orders reached Webull, so the
// mirror never bought it and the engine has no live fills. A holding of an
// engine in CORE_CATCH_UP that is still open, was bought before share orders
// went live and is not in the ledger is bought once, in a regular session,
// at the engine's mark now (not the old entry), with its record entry kept
// beside it. The other core engines' older holdings stay on their own
// records, as before.
export const CORE_CATCH_UP = Object.freeze(["trend"]);
export function coreCatchUpOk(e, { closed = false, sharesGoLiveIso = null, sizing = DEFAULT_SIZING, canTrade = false } = {}) {
  if (!CORE_CATCH_UP.includes(String(e?.engine)) || !coreBuyable(e, { closed, sizing, canTrade })) return false;
  const live = Date.parse(sharesGoLiveIso), entered = Date.parse(e.entryDate);
  return Number.isFinite(live) && Number.isFinite(entered) && entered < live;
}
// Also caught up once (2026-12-22, same switch): a core holding the engines
// bought while no mirror run came, because the site was down for its whole
// entry session. The core engines buy on one day a month and hold, so without
// this the account would sit out the month, and every month a name stays in
// the basket. `lastRunIso` is the mirror run before this one. A signal trade
// from that stretch is still never bought: its moment has passed. It is marked
// `siteDown`, and its engine's record keeps it (lib/engines/webull-settle.mjs).
export const CORE_ENGINES = Object.freeze(["trend", "momentum", "rotation"]);
export function coreMissedWhileDown(e, { closed = false, lastRunIso = null, sizing = DEFAULT_SIZING, nowMs = Date.now() } = {}) {
  if (!CORE_ENGINES.includes(String(e?.engine)) || !coreBuyable(e, { closed, sizing, canTrade: true })) return false;
  return openedWhileDown(e.entryDate, lastRunIso, nowMs);
}
// True when a trade entered after the last mirror run and its whole entry
// window has passed since: no run ever had the chance to buy it. A trade
// entered in today's regular session is over once that session has closed
// (`sessionOver`), though its ET date still matches.
export function openedWhileDown(entryIso, lastRunIso, nowMs = Date.now(), { sessionOver = false } = {}) {
  const last = Date.parse(lastRunIso), entered = Date.parse(entryIso), t = { engineEntryIso: entryIso };
  return Number.isFinite(last) && Number.isFinite(entered) && entered > last && entered < nowMs && (sessionOver || !entrySessionMatches(t, nowMs)) && !extendedEntryOpen(t, nowMs);
}
// And tried again (2027-01-02, same switch): a core buy that ended missed. The
// engine keeps the holding on its record for the month, so without this one
// bad day (price away from the limit, orders paused all day) left the account
// out of it until the next monthly read. Once a day in a regular session, at
// the engine's mark now, while the engine still holds it, and only once the
// engine has read its target that day and kept it (`targetOn`): on the first
// session of a month a run before that read would buy last month's holding.
// Never after a "not enough cash" hold, an order in doubt, or anything filled.
export const CORE_RETRY_MAX = 10;
export function coreRetryOk(t, e, { closed = false, sizing = DEFAULT_SIZING, canTrade = false, nowMs = Date.now() } = {}) {
  if (t?.state !== "missed" || !CORE_ENGINES.includes(String(e?.engine)) || !coreBuyable(e, { closed, sizing, canTrade })) return false;
  if (e.targetOn !== etClock(nowMs).date) return false;
  if (t.filledQty || t.closedQty || t.needsReview || t.cashHold || t.entrySource === "manual" || t.manualEntryExpected || (t.catchUp?.tries || 0) >= CORE_RETRY_MAX) return false;
  if ((t.entryAttempts || []).some((a) => !FINAL.has(a.status) || a.lookupFailed || a.filledQty)) return false;
  return !entrySessionMatches(t, nowMs) && !extendedEntryOpen(t, nowMs);
}
// The earlier tries stay on the trade (their order IDs are ours, and numbers
// are never used twice) but count toward no limit of the new one.
function carryTries(t, old) {
  t.entryAttempts = (old.entryAttempts || []).map((a) => ({ ...a, earlier: true }));
  if (old.executionDecisions?.length) t.executionDecisions = old.executionDecisions;
  t.catchUp.tries = (old.catchUp?.tries || 0) + 1;
}
const triesNow = (t) => t.entryAttempts.filter((a) => !a.earlier);
const SITE_DOWN_NOTE = "The site was down until its entry session ended, so no order was sent.";
const missNote = (t, note) => (t.siteDown && !t.entryAttempts.length ? SITE_DOWN_NOTE : note);
function coreBuyable(e, { closed, sizing, canTrade }) {
  if (closed || !canTrade || !sizing?.shares || sizing.coreCatchUp === false) return false;
  if (!isStockTrade(e) || !e.symbol || isNeverTrade(e.symbol)) return false;
  const px = num(markPrice(e));
  return px != null && px > 0;
}
// A core lot the engines already sold part of before the account bought any
// (2027-01-11, the weekly parts sell a lot a quarter at a time): the late buy
// takes only the shares the record still holds, at what those are worth now
// (`optionPnlPct` blends in the part sold), and trimStep counts the earlier
// sales as done (`catchUp.soldBefore`).
const coreSoldBefore = (e) => (e?.scale?.kind === "shares" && e.scale.why === "resize" ? num(e.scale.qty) || 0 : 0);
export function coreStillHeld(e) {
  return coreSoldBefore(e) ? { ...e, contract: { ...e.contract, shares: openSharesOf(e) }, markPnlPct: null, optionPnlPct: e.restPnlPct ?? e.optionPnlPct } : e;
}
export function applyCoreCatchUp(t, e, nowIso, why = null) {
  const px = r2(num(markPrice(coreStillHeld(e)))), sold = coreSoldBefore(e);
  t.catchUp = { recordEntryPrice: t.engineEntryPrice, recordEntryIso: t.engineEntryIso, sinceIso: nowIso, ...(why ? { why } : {}), ...(sold ? { soldBefore: sold } : {}) };
  t.engineEntryPrice = px;
  t.engineEntryIso = nowIso;
  t.labels = [...(t.labels || []), catchUpLabel(t)];
  return t;
}
const CATCH_UP_WHY = { "site-down": "while the site was down", missed: "but no order filled here that day" };
const catchUpLabel = (t) => `Bought late: the engine bought it on ${String(t.catchUp?.recordEntryIso || "").slice(0, 10)}, ${CATCH_UP_WHY[t.catchUp?.why] || "before share orders reached Webull"}; caught up at today's price`;

export function newTrade(e, id, sizing = DEFAULT_SIZING) {
  const structure = e.contract?.structure || "long";
  const size = mirrorQty(e, sizing);
  return {
    tradeId: id,
    ...(e.engine ? { engine: String(e.engine) } : {}),
    // The engine setup that opened it (2026-11-19), so paper results can be
    // read per setup without the engine record.
    ...(e.engine && e.setup ? { setup: String(e.setup) } : {}),
    symbol: e.symbol,
    side: e.side === "put" ? "put" : "call",
    structure,
    legs: mirrorLegs(e),
    engineEntryPrice: r2(entryPrice(e)),
    engineEntryIso: e.entryDate,
    state: "entering",
    executionPolicy: EXECUTION_POLICY,
    instrument: structure === "shares" ? "stock" : "option",
    requestedQty: size.qty ?? 1, filledQty: 0, closedQty: 0, openQty: 0,
    qtyBasis: size.basis, recordQty: size.recordQty ?? null,
    ...(size.riskPerContract != null ? { riskPerContract: size.riskPerContract, riskUsd: size.riskUsd } : {}),
    // The Top Picks cap in force, and the count the budget asked for when the
    // cap set the size (2026-11-20).
    ...(size.maxQty != null ? { qtyCap: size.maxQty } : {}), ...(size.capped ? { qtyWanted: size.wantQty } : {}),
    // The premium cap when it, not the contract cap, set the Top Picks cap (2026-11-23).
    ...(size.capBy === "premium" ? { qtyCapBy: "premium", premiumCapUsd: size.maxPremiumUsd } : {}),
    ...(size.stockMaxUsd != null ? { stockRange: { minUsd: size.stockMinUsd, maxUsd: size.stockMaxUsd } } : {}),
    entryAttempts: [],
    exitAttempts: [],
    fillPrice: null, fillIso: null, entryDiffPct: null,
    engineExitPrice: null, engineExitIso: null, engineCloseReason: null, enginePnlPct: null,
    closeFillPrice: null, closeFillIso: null, exitDiffPct: null,
    paperPnlPct: null, labels: [], note: null,
  };
}

// "stop" (2026-12-02): a share trade's resting broker stop orders, kept apart
// from its exit ladder so a stop never reads as a working exit.
function attemptsOf(t, phase) {
  return phase === "entry" ? t.entryAttempts : phase === "stop" ? (t.stopAttempts ||= []) : t.exitAttempts;
}
function lastAttempt(t, phase) {
  const list = attemptsOf(t, phase);
  return list.length ? list[list.length - 1] : null;
}

// Cumulative fills belong to attempts. Recomputing avoids counting the same
// partial fill or fee again on every poll, cancel, or process restart.
export function updateQuantities(t) {
  const totals = (list) => {
    let qty = 0, value = 0, fees = 0, priceKnown = true, feesKnown = true, timeKnown = true, iso = null;
    for (const a of list || []) {
      const filled = a.filledQty ?? (a.status === "FILLED" ? a.quantity ?? 1 : 0);
      if (!(filled > 0)) continue;
      qty += filled;
      if (num(a.filledPrice) == null) priceKnown = false;
      else value += filled * Number(a.filledPrice);
      if (num(a.feeActual) != null) fees += Number(a.feeActual);
      else if (num(a.feeEst) == null) feesKnown = false;
      else fees += Number(a.feeEst) * filled / (a.quantity ?? 1);
      if (!Number.isFinite(Date.parse(a.filledIso))) timeKnown = false;
      else if (!iso || Date.parse(a.filledIso) > Date.parse(iso)) iso = a.filledIso;
    }
    return { qty, price: qty && priceKnown ? value / qty : null, fees, feesKnown, iso: timeKnown ? iso : null };
  };
  const entry = totals(t.entryAttempts), exit = totals([...(t.exitAttempts || []), ...(t.stopAttempts || [])]);
  t.filledQty = entry.qty; t.closedQty = exit.qty;
  t.openQty = entry.qty - exit.qty - (t.settledQty || 0);
  t.fillPrice = entry.price; t.fillIso = entry.iso;
  t.closeFillPrice = exit.price; t.closeFillIso = exit.iso;
  t.fees = entry.feesKnown && exit.feesKnown ? r2(entry.fees + exit.fees) : null;
  t.entryDiffPct = diffPct(t.fillPrice, t.engineEntryPrice);
  t.exitDiffPct = saleWasBlocked(t) ? null : diffPct(t.closeFillPrice, t.engineExitPrice);
  t.paperPnlPct = entry.qty > 0 && exit.qty === entry.qty ? paperPnlPct(t) : null;
  t.entryEndOfDayUsed = triesNow(t).some(a => a.policyStage === "eod-entry");
  t.emergencyExitUsed = t.exitAttempts.some(a => a.emergency);
  t.emergencyExitFilled = t.exitAttempts.some(a => a.emergency && a.filledQty > 0);
  const unit = isStockTrade(t) ? "shares" : "contracts";
  const entryDone = !t.entryAttempts.some((a) => !FINAL.has(a.status));
  t.labels = [t.entrySource === "manual" ? "Manual entry, broker-confirmed; automated exits only" : null,
    t.catchUp ? catchUpLabel(t) : null,
    t.qtyBasis === "shares-min" || t.qtyBasis === "shares-max" ? stockSizeNote(t) : null, entryLabel(t),
    entry.qty > 0 && entry.qty < (t.requestedQty || 1) && entryDone && t.state !== "entering" ? `Partly filled: ${entry.qty} of ${t.requestedQty} ${unit}` : null,
    t.automaticEntryOutcome === "missed" ? "Earlier automatic entry missed; manually recovered" : null,
    exit.qty === entry.qty && entry.qty > 0 && t.mirrorCloseReason === "owner-hand-close" ? "Sold by hand at Webull: your sale, adopted as this trade's exit" : null,
    exit.qty === entry.qty && entry.qty > 0 ? exitLabel(t) : null,
    exit.qty === entry.qty && entry.qty > 0 && saleWasBlocked(t) ? `${t.saleBlocked ? "Sale held up by your own open order at Webull" : "Sale held up: Webull refused it"}; paper result not counted` : null,
    t.trim && exit.qty > 0 && exit.qty < entry.qty ? `Part sold (${t.trim.why === "resize" ? "core rebalance" : "scale-out"}): ${exit.qty} of ${entry.qty} ${unit}` : null,
    (t.stopAttempts || []).some((a) => a.filledQty > 0) ? "Stopped out at Webull by its resting stop order" : null,
    t.entryEndOfDayUsed ? "End-of-day entry attempt (5% cap)" : null,
    t.emergencyExitUsed ? t.emergencyExitFilled ? t.openQty > 0 ? "Emergency end-of-day exit: broker-confirmed partial fill; exposure remains open" : "Emergency end-of-day exit: broker-confirmed fill" : "Emergency end-of-day exit attempted; fill not confirmed" : null].filter(Boolean);
}

// One hand sale of the Owner's as a trade's exit: the trade closes at its price.
function closeByHandSale(t, s, nowIso, extra = {}) {
  const qty = Number(s.qty), price = Number(s.price);
  t.exitAttempts.push({ phase: "exit", n: t.exitAttempts.length + 1, source: "owner-hand", quantity: qty, filledQty: qty, clientOrderId: String(s.coid), limit: null,
    why: "Sold by hand at Webull (the Owner's order, adopted as this trade's exit)", sentIso: s.placedIso || s.filledIso, status: "FILLED", filledPrice: price, filledIso: s.filledIso,
    ...(s.fees != null && Number.isFinite(Number(s.fees)) ? { feeActual: Number(s.fees), feeSource: "order-history" } : {}) });
  t.mirrorCloseReason = "owner-hand-close"; t.mirrorCloseIso = s.filledIso;
  t.handClose = { price: r2(price), qty, filledIso: s.filledIso, adoptedIso: nowIso, ...extra };
  updateQuantities(t);
  t.state = "closed"; t.paperPnlPct = paperPnlPct(t); t.note = null;
  return { tradeId: t.tradeId, engine: t.engine, symbol: t.symbol, qty, price: r2(price), filledIso: s.filledIso };
}
// A short log of what was adopted, for the Owner pages (no order IDs).
const logHandCloses = (L, out, nowIso) => { L.handCloses = [...out.map((x) => ({ ...x, adoptedIso: nowIso })), ...(Array.isArray(L.handCloses) ? L.handCloses : [])].slice(0, 30); };

// Hand closes (2026-12-11, owner from the Webull review: "Yes, I closed
// the engine's"; "build 1, 2"). The Owner sold an engine's option by hand at
// Webull. Before this, the mirror saw an Owner order against a contract it
// holds and held that trade for review with no end (reconcilePositions), the
// engine record kept it open, and the Owner's own record showed a sale with
// no buy. When the evidence is exact, the sale is adopted as the trade's
// exit instead:
//   - the Owner's sale (owner.sells, lib/owner-trades.mjs ownerSleeve) is a
//     fully filled single-contract-line SELL, not a Top Pick their agent
//     placed, filled after the trade's own entry;
//   - the Owner's orders on that contract since the baseline come to exactly
//     that sale, nothing of it was held before the baseline, nothing of the
//     Owner's is still working on it, and Webull now holds none of it;
//   - exactly one tracked trade holds the contract: an engine's bought
//     single option, open for exactly that many contracts, nothing sold or
//     working, no review flag.
// The sale becomes the trade's exit attempt (source "owner-hand", the
// Owner's own order ID), the trade closes as "owner-hand-close", and this
// run's copy of the Owner's holdings drops the sale, so the holdings check
// reads clean. From the next scan the Owner's record drops the order too
// (mirrorOwnedIds: "adoption wins"), and the engine record closes the trade
// at the sale's price as not counted (lib/engines/webull-settle.mjs). Top
// Picks trades and share trades are never adopted. Anything that does not
// fit stays held for review, as before. Returns what it adopted; mutates the
// ledger's trades and `owner` (the run's own copy).
export function adoptOwnerHandCloses(L, snapshot, owner, { nowIso = new Date().toISOString() } = {}) {
  const out = [];
  if (!owner || !Array.isArray(owner.sells) || !owner.sells.length || !snapshot?.options || !L?.positionBaseline) return out;
  const trades = Object.values(L.trades || {});
  const owned = new Set();
  for (const t of trades) for (const a of [...(t.entryAttempts || []), ...(t.exitAttempts || []), ...(t.stopAttempts || [])]) if (a?.clientOrderId) owned.add(String(a.clientOrderId));
  const used = new Set();
  for (const s of owner.sells) {
    const key = String(s?.key || ""), qty = Number(s?.qty), price = Number(s?.price), coid = s?.coid ? String(s.coid) : "";
    const soldMs = Date.parse(s?.filledIso || "");
    if (s?.stock || !key || !coid || owned.has(coid) || used.has(key) || !Number.isInteger(qty) || qty < 1 || !(price > 0) || !Number.isFinite(soldMs)) continue;
    if ((Number(owner.options?.[key]) || 0) !== -qty || (Number(L.positionBaseline.options?.[key]) || 0) !== 0 || (Number(snapshot.options[key]) || 0) !== 0) continue;
    const w = owner.working?.options?.[key];
    if ((Number(w?.up) || 0) || (Number(w?.down) || 0)) continue;
    const holders = trades.filter((t) => !isStockTrade(t) && !["skipped", "missed", "settled", "closed"].includes(t.state) && t.legs?.some((l) => contractKey(t.symbol, l) === key));
    if (holders.length !== 1) continue;
    const t = holders[0];
    const attempts = [...(t.entryAttempts || []), ...(t.exitAttempts || []), ...(t.stopAttempts || [])];
    if (!t.engine || t.legs.length !== 1 || t.legs[0].side !== "BUY" || t.structure !== "long" || t.openQty !== qty || t.filledQty !== qty || t.closedQty || t.settledQty || t.needsReview
      || !["open", "exiting"].includes(t.state) || attempts.some((a) => !FINAL.has(a.status) || a.lookupFailed) || !(Date.parse(t.fillIso || "") < soldMs)) continue;
    out.push(closeByHandSale(t, s, nowIso));
    // The run's copy of the Owner's holdings no longer holds the sale.
    delete owner.options[key];
    owner.groups = (owner.groups || []).filter((g) => g?.coid !== coid);
    used.add(key);
  }
  if (out.length) {
    owner.sells = owner.sells.filter((s) => !used.has(String(s?.key || "")));
    logHandCloses(L, out, nowIso);
  }
  return out;
}

// The same for a stuck trade (2026-12-24, WEBULL_OWNER_ORDERS): its own sale is
// due and an Owner order holds it, or Webull refused it or never filled it. The
// Owner then sells exactly what the engine still holds, by hand. The rule above
// never closed it: the review mark kept it out, and so did the Owner holding
// the same contract themselves. Here:
//   - the sale is one fully filled order of the Owner's, of exactly the open
//     count, filled after the site first could not sell;
//   - what Webull holds is what every tracked trade and the Owner hold after
//     it, to the contract or share;
//   - exactly one stuck engine trade fits, with nothing of its own working.
// Shares too. A sale of any other count (one order for both holdings) is never
// split between two records. No paper result is counted (saleWasBlocked).
export function adoptStuckHandSales(L, snapshot, owner, { nowIso = new Date().toISOString() } = {}) {
  const out = [];
  if (!owner || !Array.isArray(owner.sells) || !snapshot || !L?.positionBaseline) return out;
  const trades = Object.values(L.trades || {});
  const owned = new Set(trades.flatMap((t) => attemptsAll(t).map((a) => String(a?.clientOrderId || ""))));
  const sells = owner.sells.filter((s) => s?.coid && s.key && !owned.has(String(s.coid)) && Number.isInteger(Number(s.qty)) && Number(s.qty) > 0 && Number(s.price) > 0 && Number.isFinite(Date.parse(s.filledIso || "")))
    .sort((a, b) => Date.parse(a.filledIso) - Date.parse(b.filledIso));
  for (const s of sells) {
    const stock = !!s.stock, book = stock ? "equities" : "options", key = String(s.key), qty = Number(s.qty);
    const count = (o) => Number(o?.[book]?.[key]) || 0;
    const holders = trades.filter((t) => isStockTrade(t) === stock && t.openQty > 0 && (stock ? t.symbol === key : t.legs?.some((l) => contractKey(t.symbol, l) === key)));
    if (!stock && holders.some((t) => t.legs.length !== 1 || t.legs[0].side !== "BUY")) continue;
    if (count(snapshot) !== count(L.positionBaseline) + count(owner) + holders.reduce((n, t) => n + t.openQty, 0)) continue;
    const fit = holders.filter((t) => {
      const last = t.exitAttempts?.at(-1), tried = [t.saleBlocked?.sinceIso, ...(t.exitAttempts || []).filter((a) => !a.trim).map((a) => a.sentIso)].map((x) => Date.parse(x || "")).filter(Number.isFinite);
      return t.engine && t.state === "exiting" && t.openQty === qty && (t.ownerOrderHold || saleReviewOnly(t) || !t.needsReview && last?.status === "REJECTED" && last.brokerError) &&
        attemptsAll(t).every((a) => FINAL.has(a.status) && !a.lookupFailed) && tried.length > 0 && Date.parse(s.filledIso) > Math.min(...tried);
    });
    if (fit.length !== 1) continue;
    const t = fit[0];
    t.needsReview = false; t.reviewCode = null; t.ownerOrderHold = null;
    out.push(closeByHandSale(t, s, nowIso, { stuck: true }));
    // The run's copy of the Owner's holdings no longer holds the sale.
    const left = count(owner) + qty; if (left) owner[book][key] = left; else delete owner[book][key];
    owner.groups = (owner.groups || []).filter((g) => g?.coid !== s.coid); owner.sells = owner.sells.filter((x) => x !== s);
  }
  if (out.length) logHandCloses(L, out, nowIso);
  return out;
}

// How much of a trade's entry Webull filled, for the record pages:
//   filled     every requested contract or share
//   partial    some, not all (the rest was cancelled or is still working)
//   missed     none, and the entry is over
//   pending    no fill yet, the entry is still being worked
//   shared     not bought: another tracked trade holds the same contract
//   not-bought skipped for another reason (contract unsupported, share count missing)
export function fillOutcome(t) {
  const requested = Number.isInteger(t?.requestedQty) && t.requestedQty > 0 ? t.requestedQty : 1;
  const filled = num(t?.filledQty) ?? (num(t?.fillPrice) != null ? 1 : 0);
  if (t?.state === "skipped") return t.sharedContract ? "shared" : "not-bought";
  if (filled >= requested) return "filled";
  if (filled > 0) return "partial";
  return t?.state === "missed" || t?.automaticEntryOutcome === "missed" && t?.entrySource !== "manual" ? "missed" : "pending";
}

// Order detail -> { status, filledPrice, filledIso }. Webull nests the order
// under `orders[]` for a client_order_id lookup; tolerate a bare order too.
export function parseOrderDetail(resp) {
  let o = resp;
  for (let i = 0; i < 5; i++) {
    if (Array.isArray(o)) { if (o.length !== 1) return null; o = o[0]; }
    else if (o?.data) o = o.data;
    else if (o?.orders) { if (o.orders.length !== 1) return null; o = o.orders[0]; }
    else if (o?.order) o = o.order;
    else break;
  }
  if (!o || typeof o !== "object") return null;
  const status = String(o.status || o.order_status || "").trim().toUpperCase().replace(/[\s-]+/g, "_") || null;
  const filledQty = num(o.filled_quantity);
  const filledPrice = num(o.filled_price) ?? num(o.avg_filled_price);
  let filledIso = o.filled_time_at || null;
  if (!filledIso && num(o.filled_time)) filledIso = new Date(num(o.filled_time)).toISOString();
  if (!Number.isFinite(Date.parse(filledIso))) filledIso = null;
  const commissionKnown = o.commission && typeof o.commission === "object" && !Array.isArray(o.commission) &&
    (Object.keys(o.commission).length === 0 || num(o.commission.actual_commission) != null && num(o.commission.actual_commission) >= 0);
  const actualFees = Array.isArray(o.fees) && o.fees.every(f => num(f.actual_value) != null && num(f.actual_value) >= 0) && commissionKnown
    ? o.fees.reduce((s, f) => s + num(f.actual_value), num(o.commission?.actual_commission) || 0) : null;
  return { status, filledQty, filledPrice: filledPrice && filledPrice > 0 ? filledPrice : null, filledIso,
    feeActual: actualFees, brokerLegs: confirmedOrderLegs(o), brokerOrderId: o.order_id == null ? null : String(o.order_id) };
}

// Append changes to known order evidence. Quantities/prices are cumulative
// broker snapshots, never invented individual execution lots. Identical polls
// do not add rows; repeated submissions/cancellation requests are retained.
export function recordOrderObservation(a, kind, observedIso) {
  const row = { kind, observedIso, status: a.status, filledQty: a.filledQty ?? 0,
    filledPrice: a.filledPrice ?? null, filledIso: a.filledIso ?? null,
    feeActual: a.feeActual ?? null, brokerOrderId: a.brokerOrderId ?? a.order?.order_id ?? null };
  a.observations ||= [];
  const previous = a.observations.at(-1);
  if (kind === "broker-detail" && previous && JSON.stringify({ ...previous, observedIso: null }) === JSON.stringify({ ...row, observedIso: null })) return;
  a.observations.push(row);
}

// Webull's own answer to a refused or failed order, kept on the attempt for the
// Owner test view (never in the public workflow log): HTTP status, error code
// and up to 160 characters of text, with account and order IDs (any word of 6 or
// more characters that has a digit) masked. Until 2026-12-22 only "submission not acknowledged" was kept.
export function brokerErrorOf(err) {
  const text = String(err?.message || "").replace(/^Webull \S+: /, "").replace(/\b(?=[\w-]*\d)[\w-]{6,}\b/g, "…").replace(/\s+/g, " ").trim().slice(0, 160);
  return { status: Number(err?.status) || null, code: err?.code != null ? String(err.code).slice(0, 60) : null, text: text || null };
}

// " Webull's last answer: ..." for the Owner's note, or "".
function brokerSaid(t) {
  const e = t.exitAttempts.filter((x) => x.brokerError).at(-1)?.brokerError, said = e && (e.text || e.code || e.status && `HTTP ${e.status}`);
  return said ? ` Webull's last answer: ${said}` : "";
}
// Why a sale waits for an Owner order (heldByOwnerOrder).
export const OWNER_ORDER_NOTE = "Not sold yet: your own ";
export function ownerOrderNote(t, why = "open") {
  const stock = isStockTrade(t), what = stock ? "shares" : "contracts", left = Number(t.openQty) || 0;
  if (why === "filled") return `${OWNER_ORDER_NOTE}sale at Webull took these ${what}. It is being recorded; nothing more is sent.`;
  if (why === "sold") return `${OWNER_ORDER_NOTE}sale at Webull took these ${what} along with yours. This trade has to be fixed by hand.`;
  const expiry = stock ? null : t.legs?.[0]?.expiry, last = expiry ? ` They expire ${expiry}.` : "";
  if (why === "likely") return `${OWNER_ORDER_NOTE}open sell order at Webull most likely holds these ${what}: Webull refused the site's ${left}. Lower your order to the number you bought yourself, or cancel it. The site tries again next session.${last}`;
  return `${OWNER_ORDER_NOTE}open sell order at Webull holds these ${what}, so the site's ${left} can't be sold. Lower your order to the number you bought yourself, or cancel it, and the site sells at its next run.${last}`;
}

// An entry whose send got no answer (neverArrived in the runner).
const LOST_ENTRY_NOTE = "Unacknowledged entry", NEVER_ARRIVED_MS = 10 * 60000;
// Webull never took it in: no acceptance and no order row was ever seen.
const neverAcknowledged = (a) => !a.brokerOrderId && !a.filledQty && Array.isArray(a.observations) && a.observations.every((o) => ["PREPARED", "UNKNOWN"].includes(o.status));
// Refused by Webull with nothing filled, but its own read had failed.
const refusedUnread = (a) => a.status === "REJECTED" && !!a.lookupFailed && !a.filledQty;
const attemptsAll = (t) => [...(t.entryAttempts || []), ...(t.exitAttempts || []), ...(Array.isArray(t.stopAttempts) ? t.stopAttempts : [])];
const unproven = (t) => attemptsAll(t).some((a) => a.lookupFailed || ["UNKNOWN", "PREPARED"].includes(a.status));
// A review about one sale only: Webull refused it or never filled it, every
// order's outcome is known and the position is still tracked. It holds new
// buys in its own stock, not in the whole account (WEBULL_SALE_HOLD).
export function saleReviewOnly(t) {
  return !!t?.needsReview && SALE_REVIEWS.includes(t.reviewCode) && t.openQty > 0 &&
    attemptsAll(t).every((a) => !a.lookupFailed && !["UNKNOWN", "PREPARED", "CANCEL_FAILED"].includes(a.status));
}
// A mark that may clear by itself (2026-12-30, WEBULL_REVIEW_CLEAR). Until then
// one odd answer from Webull, right a moment later, held every new buy until a
// person cleared it. A split, a cancel, a sale or a price review is never one.
export const checkReview = (t) => !!t?.needsReview && (t.reviewCode == null || CHECK_REVIEWS.includes(t.reviewCode));
// What the ledger itself must say before such a mark can clear: the trade is
// open on our record, whole (filled exactly as ordered), every order finished
// with a known outcome, and nothing about it is a person's call: three refused
// orders, a split, an expiry that is near or past, holdings read as flat.
// reading: asked before the orders are read again, when an order whose last
// read failed may still turn out right.
export function reviewLooksRight(t, o) { return checkReview(t) && !reviewStop(t, o); }
// The first of those rules that keeps the mark, in fixed words for the public
// run log (2026-12-31): no name, price or count. null = none does.
export function reviewStop(t, { record, expiry, reading = false } = {}) {
  const refused = (list) => (list || []).filter((a) => a.status === "REJECTED" && !a.marketClosed && !a.notSent).length;
  if (!record) return "not on our record";
  if (record.closed) return "closed on our record";
  if (!["open", "entering"].includes(t.state)) return "not an open trade";
  if (!(Number.isInteger(t.requestedQty) && t.requestedQty >= 1 && t.filledQty === t.requestedQty)) return "not filled as ordered";
  if (!(t.openQty > 0 && (t.closedQty || 0) + (t.settledQty || 0) <= t.filledQty)) return "nothing left open";
  if (!expiry?.known || expiry.expired || expiry.due) return "at or near expiry";
  if (t.splitFlagged) return "stock split";
  if (t.flatSinceIso) return "read as sold at Webull";
  if (!attemptsAll(t).every((a) => FINAL.has(a.status) && (reading || !a.lookupFailed))) return "an order is not settled";
  return [t.entryAttempts, t.exitAttempts, t.stopAttempts].every((list) => refused(list) < 3) ? null : "refused three times";
}

export function resolveOrderReview(t) {
  // A 12-tries review saved before it had a code; nothing else is recoded. A
  // checkReview mark had no code then either, so it is read the same way.
  if (exitTriesReviewUncoded(checkReview(t) ? { ...t, reviewCode: null } : t)) t.reviewCode = "EXIT_TRIES_USED";
  const attempts = [...t.entryAttempts, ...t.exitAttempts, ...(Array.isArray(t.stopAttempts) ? t.stopAttempts : [])];
  const cancelledReview = t.reviewCode === "CANCEL_UNCONFIRMED" || !t.reviewCode && ["entry", "exit", "stop"].some(p => t.note === `couldn't confirm the ${p} order was cancelled; check Webull by hand`);
  const resolved = cancelledReview && attempts.some(a => a.cancelFails >= MAX_CANCEL_FAILS) && attempts.every(a => !(a.cancelFails >= MAX_CANCEL_FAILS) || FINAL.has(a.status) && !a.lookupFailed) ||
    t.reviewCode === "EOD_ORDER_UNCONFIRMED" && attempts.every(a => FINAL.has(a.status) && !a.lookupFailed) ||
    SALE_REVIEWS.includes(t.reviewCode) && t.openQty === 0 ||
    t.reviewCode === "FILL_PRICE_UNCONFIRMED" && t.fillPrice != null && (!t.closedQty || t.closeFillPrice != null);
  if (resolved) { t.needsReview = false; t.reviewCode = null; t.note = null; }
}

// --- Runner ------------------------------------------------------------------

// Order reads the Owner's hand-order scan may make beside a run (2026-12-28,
// lib/owner-trades.mjs followOldOrders), counted in the same ledger log as the
// mirror's own. spare: before the run, true while every order the mirror has
// working can still be read and the run keeps its READ_RESERVE. left: after
// the run, true while the minute has a read left at all.
export function handOrderReads(client, ledger, { now = Date.now } = {}) {
  if (!ledger.webullCalls || typeof ledger.webullCalls !== "object" || Array.isArray(ledger.webullCalls)) ledger.webullCalls = {};
  const quota = makeCallQuota(ledger.webullCalls, { now });
  const own = Object.values(ledger.trades || {}).reduce((n, t) => n + [...(t?.entryAttempts || []), ...(t?.exitAttempts || []), ...(t?.stopAttempts || [])].filter((a) => !FINAL.has(a.status)).length, 0);
  return { client: quotaClient(client, quota), spare: () => quota.left("orderDetail") > own + READ_RESERVE, left: () => quota.left("orderDetail") > 0 };
}

// quoteFn(trade) -> { bid, ask } for the whole position per share in its
// opening direction (a spread's net debit / credit), or null.
export async function runWebullMirror({ client, accountId, acc, ledger, nowMs = Date.now(), quoteFn = async () => null,
  placeOrders = true, checkpoint = async () => {}, guard = () => {}, clock = Date.now, budgetMs = 40000, endOfDayOnly = false, enginesUnavailable = false,
  openGate = null, sizing = DEFAULT_SIZING, pause = (ms) => new Promise((r) => setTimeout(r, ms)), contractCheck = null, owner = null, execution = null, extended = null, ownerNav = null, ownerSells = null }) {
  // execution (2026-12-02, the Webull loss review): exitChase prices an
  // exit the 2% / 4% steps missed off the live quote (mid, then the touch);
  // restingStops keeps a broker STOP_LOSS order at the engine stop on every
  // engine share trade. Off unless passed (the API passes both from the
  // Owner Settings switches WEBULL_EXIT_CHASE and WEBULL_SHARE_GUARD).
  const exitChase = execution?.exitChase === true, restingStops = execution?.restingStops === true;
  // handCloses (2026-12-11, adoptOwnerHandCloses): an Owner's hand sale of
  // an engine's option is adopted as that trade's exit. Off unless passed
  // (the API passes it from the Owner Settings switch WEBULL_HAND_CLOSE).
  const handCloses = execution?.handCloses === true;
  // saleHold (2026-12-22, saleReviewOnly): a sale Webull keeps refusing holds
  // new buys in its own stock only. Off unless passed (the API passes it from
  // the Owner Settings switch WEBULL_SALE_HOLD): it holds every new buy.
  const saleHold = execution?.saleHold === true;
  // reviewClear (2026-12-30, checkReview): a mark that one odd answer from
  // Webull left behind clears after two good looks. Off unless passed (the API
  // passes it from the Owner Settings switch WEBULL_REVIEW_CLEAR): every such
  // mark waits for a person.
  const reviewClear = execution?.reviewClear === true;
  // owner (2026-11-29, lib/owner-trades.mjs ownerSleeve): what the Owner holds
  // from orders they placed by hand. Read only: it explains holdings so an
  // Owner trade never pauses the mirror, and keeps new entries off the
  // Owner's own contracts. It never becomes an order.
  // ownerNav (2026-12-07, Owner Settings NAV_WITHOUT_OWNER): { on, parts }
  // with parts = lib/owner-trades.mjs ownerPnlParts. Each saved account value
  // also keeps engineNav = the value less the Owner's P/L at Webull's own
  // prices from this run's positions read, which is what the engines and Top
  // Picks size from (navForMirror, scripts/build.mjs). Off or no record:
  // engineNav = the account value, as before.
  // ownerSells (2026-12-24, lib/owner-trades.mjs ownerSellReader, Owner
  // Settings WEBULL_OWNER_ORDERS): reads the Owner's open sell orders right
  // before a sale (heldByOwnerOrder). Null = off: a sale is sent unasked and
  // tried up to 12 times a day, as before.
  const sz = { ...DEFAULT_SIZING, ...(sizing || {}) };
  const L = ledger && typeof ledger === "object" ? ledger : emptyLedger();
  L.trades ||= {}; L.runs = Array.isArray(L.runs) ? L.runs : [];
  // The switch turned off: the saved engine value goes back to the whole
  // account at once, not at the next balance read.
  if (ownerNav?.on === false && L.account && num(L.account.engineNav) != null && L.account.engineNav !== L.account.nav) L.account = { ...L.account, engineNav: L.account.nav, navLessOwner: false };
  const nowIso = new Date(nowMs).toISOString(), started = clock(), log = [];
  const eventMs = () => nowMs + Math.max(0, clock() - started);
  const eventIso = () => new Date(eventMs()).toISOString();
  const summary = { at: nowIso, placed: 0, filled: 0, cancelled: 0, missed: 0, closed: 0, errors: 0, skipped: null, note: null };
  // Errors by fixed kind (2026-11-19): labels only, never a ticker or an ID,
  // so the public workflow log can say what went wrong.
  const errorOf = (kind) => { summary.errors++; (summary.errorKinds ||= {})[kind] = (summary.errorKinds[kind] || 0) + 1; };
  // Warnings by fixed kind: shown in the workflow log, never a failure.
  const warnOf = (kind) => { (summary.warnings ||= {})[kind] = (summary.warnings[kind] || 0) + 1; };
  // Webull data use by fixed kind (2026-11-19): contract checks, misses.
  const dataOf = (kind) => { (summary.webullData ||= {})[kind] = (summary.webullData[kind] || 0) + 1; };
  const check = () => { guard(); if (clock() - started >= budgetMs) throw Object.assign(new Error("reconciliation budget reached"), { code: "RUN_BUDGET" }); };
  const save = async () => { guard(); await checkpoint(L); };
  if (!Array.isArray(acc?.open) || !Array.isArray(acc?.closed)) return { ledger: L, summary: { ...summary, skipped: "track record unavailable" }, log };
  if (L.accountId && L.accountId !== String(accountId)) throw Object.assign(new Error("ledger belongs to another account"), { code: "ACCOUNT_MISMATCH" });
  if (L.lastRunIso && nowMs - Date.parse(L.lastRunIso) < MIN_RUN_GAP_MS && (L.engineSnapshotIso ?? null) === (acc.builtAtIso ?? null)) return { ledger: L, summary: { ...summary, skipped: "ran less than a minute ago" }, log };
  const listed = await client.accountList();
  const accounts = Array.isArray(listed) ? listed : Array.isArray(listed?.accounts) ? listed.accounts : Array.isArray(listed?.data) ? listed.data : [];
  if (!accounts.some((a) => String(a?.account_id ?? a?.accountId ?? a?.id) === String(accountId))) throw Object.assign(new Error("configured Webull paper account is not in this key's account list"), { code: "ACCOUNT_NOT_FOUND" });
  L.accountId = String(accountId); L.version = 2;
  // Webull's paper call limits (2026-11-23, lib/webull-quota.mjs): every
  // order, preview, cancel, order read, balance and positions call is counted
  // in the ledger across runs; a call with no room left stops the run like
  // the time budget does, before anything is sent.
  if (!L.webullCalls || typeof L.webullCalls !== "object" || Array.isArray(L.webullCalls)) L.webullCalls = {};
  const quota = makeCallQuota(L.webullCalls, { now: eventMs });
  client = quotaClient(client, quota);
  // What a new entry order needs: its preview, the order, one read if Webull
  // does not acknowledge it, the cash read on the run's first entry, and
  // EXIT_RESERVE orders left over for exits.
  // An exit may first cancel its working order (the cancel, its reads and
  // the positions check) and then read its new order: entries leave that
  // much room too, so exits never wait behind them.
  const exitRoom = { cancelOrder: 1, orderDetail: 2 + CANCEL_SETTLE_MS.length, positions: 1 };
  const entryReads = ENTRY_READS, repriceReads = REPRICE_READS;
  const entryNeed = () => ({ placeOrder: 1 + EXIT_RESERVE, previewOrder: 1, orderDetail: entryReads, cancelOrder: exitRoom.cancelOrder, positions: exitRoom.positions, ...(cash ? {} : { balance: 1 }) });
  // A re-price also cancels the working order and reads it up to three times
  // before the new order (and its own read) goes out.
  const repriceNeed = () => { const e = entryNeed(); return { ...e, cancelOrder: e.cancelOrder + 1, orderDetail: repriceReads, positions: e.positions + 1 }; };
  // The opening pass reads every order it tracks; it leaves READ_RESERVE order
  // reads for the run's own orders and skips the rest until the next run
  // (oldest-read first, so every order is read in turn). Room for two
  // re-prices: each needs fewer reads than it reserves, so a busy run still
  // re-prices several entries. A fill on a skipped order is not an alert
  // (workingOptions / workingShares below).
  const quotaHeld = new Set();
  // Trades whose unacknowledged-order replay was decided this run; a run that
  // stops before it reaches one leaves the replay to the next run.
  const recoverSeen = new Set();
  // Trades with an order read the call limit deferred this run.
  const unread = new Set();
  function quotaWait(t) {
    warnOf("entry waiting for the next run - Webull call limit");
    quotaHeld.add(t.tradeId);
    if (!t.entryAttempts.length) t.note = QUOTA_NOTE;
  }
  if (!L.goLiveIso) {
    const built = Date.parse(acc.builtAtIso), floor = nowMs - GO_LIVE_LOOKBACK_MS;
    L.goLiveIso = new Date(Number.isFinite(built) && built <= nowMs ? Math.max(built - 30 * 60000, floor) : nowMs).toISOString();
  }
  // Share trades reach Webull from the first run with share orders on
  // (2026-11-19), by the same rule as the go-live cutoff: holdings the engines
  // bought before then stay on their own record and are never bought late.
  if (sz.shares && !L.sharesGoLiveIso) {
    const built = Date.parse(acc.builtAtIso), floor = nowMs - GO_LIVE_LOOKBACK_MS;
    L.sharesGoLiveIso = new Date(Number.isFinite(built) && built <= nowMs ? Math.max(built - 30 * 60000, floor) : nowMs).toISOString();
  }
  const prevRunIso = L.lastRunIso || null;
  const engine = engineIndex(acc), session = isRegularSession(nowMs), cutoff = endOfDayWindow(nowMs), canTrade = placeOrders && session;
  // Extended hours (2026-12-07, 23/5 trading; lib/extended-hours.mjs): SHARE
  // orders may also go out in pre-market, after-hours and overnight
  // sessions, where Webull takes whole-share limit orders. Options never can
  // (HTTP 417 outside 09:30-16:00 ET), and nothing goes short.
  // extended: { mode } from Owner Settings ENGINES_EXTENDED, passed by the
  // API; absent = regular hours only, exactly as before.
  const extMode = extended?.mode === "entries" || extended?.mode === "exits" ? extended.mode : "off";
  // The Webull trading session this order may carry, or null when it may not
  // go out now at all.
  function orderSession(t, phase, atMs = nowMs) {
    const s = tradingSessionAt(atMs);
    if (s.id === "core") return "CORE";
    if (!isStockTrade(t) || !extendedAllows(extMode, s.id, phase)) return null;
    return s.webull;
  }
  const canTradeFor = (t, phase) => placeOrders && !!orderSession(t, phase);
  // Whether any share order could go out this run (for the run-level checks
  // that used to read `canTrade` alone).
  const extShares = placeOrders && extMode !== "off" && extendedAllows(extMode, tradingSessionAt(nowMs).id, "exit");
  const canTradeAny = canTrade || extShares;
  // An entry opened outside the regular session (the 16:10 ET after-close
  // run) stays eligible until the next regular close instead of ending with
  // its own ET date.
  const entryStillOpen = (t) => entrySessionMatches(t, nowMs) || extendedEntryOpen(t, nowMs);
  let marketShut = false, snapshot = null, snapshotsHealthy = true, processingComplete = false, marks = null;
  // One paper position per contract. A trade whose contract (any leg) another
  // tracked trade already holds or is buying is recorded, labeled with the
  // holder, and never bought a second time.
  const ENDED = ["skipped", "missed", "settled", "closed"];
  const shares = (a, b) => a !== b && a.symbol === b.symbol && a.legs?.length && b.legs?.length &&
    a.legs.some((l) => b.legs.some((x) => contractKey(a.symbol, l) === contractKey(b.symbol, x)));
  const liveOwner = (t) => Object.values(L.trades).find((o) => shares(o, t) && !ENDED.includes(o.state)) || null;
  const closingNow = (o) => !!engine.get(o.tradeId)?.closed || o.state === "exiting" || !!o.engineExitIso || !!o.mirrorCloseReason;
  function shareSkip(t, heldBy, heldById, holder = null) {
    t.state = "skipped";
    t.sharedContract = { heldBy: heldBy || "flagship", heldById: heldById || null };
    t.note = `Same contract is held by ${sourceName(heldBy)}${heldById ? ` (${heldById})` : ""}: recorded on its own track record, not bought twice.`;
    t.labels = [`Held by ${sourceName(heldBy)}: not bought twice`];
    if (holder && !(holder.sharedWith || []).some((x) => x.tradeId === t.tradeId)) (holder.sharedWith ||= []).push({ source: t.engine || "flagship", tradeId: t.tradeId, sinceIso: nowIso });
  }
  for (const [id, { e, closed }] of engine) {
    // A core holding the engines bought before share orders went live and
    // still hold is caught up once, at today's price (strategy review pack,
    // 2026-12-02; coreCatchUpOk).
    const early = !L.trades[id] && coreCatchUpOk(e, { closed, sharesGoLiveIso: L.sharesGoLiveIso, sizing: sz, canTrade });
    // Bought while the site was down (coreMissedWhileDown). A first run back
    // outside the regular session keeps it (with the run before the gap) for
    // the next one inside it.
    const beforeGap = L.coreLate?.[id] || prevRunIso;
    const down = !L.trades[id] && !early && coreMissedWhileDown(e, { closed, lastRunIso: beforeGap, sizing: sz, nowMs });
    if (down && !canTrade) { (L.coreLate ||= {})[id] = beforeGap; continue; }
    if (L.coreLate?.[id]) { delete L.coreLate[id]; if (!Object.keys(L.coreLate).length) delete L.coreLate; }
    // Missed on an earlier day and still held by its engine (coreRetryOk).
    const again = !!L.trades[id] && coreRetryOk(L.trades[id], e, { closed, sizing: sz, canTrade, nowMs });
    const catchUp = early || down || again;
    if (!catchUp && (L.trades[id] || !e.contract || (Date.parse(e.entryDate) || 0) < Date.parse(L.goLiveIso))) continue;
    // A share trade waits for share orders to go live (never an earlier holding).
    if (!catchUp && isStockTrade(e) && !(Date.parse(L.sharesGoLiveIso) <= (Date.parse(e.entryDate) || 0))) continue;
    const t = newTrade(catchUp ? coreStillHeld(e) : e, id, sz);
    if (again) carryTries(applyCoreCatchUp(t, e, nowIso, "missed"), L.trades[id]);
    else if (catchUp) applyCoreCatchUp(t, e, nowIso, down ? "site-down" : null);
    else if (openedWhileDown(e.entryDate, prevRunIso, nowMs, { sessionOver: !session && cutoff.known && cutoff.minute >= cutoff.closeMinute })) t.siteDown = { lastRunIso: prevRunIso, sinceIso: nowIso };
    if (!t.legs || !(t.engineEntryPrice > 0)) { t.state = "skipped"; t.note = "contract details missing or unsupported"; }
    else if (isStockTrade(t) && t.recordQty == null) { t.state = "skipped"; t.note = "share count missing on the record"; }
    else if (isStockTrade(t) && t.qtyBasis === "shares-over-max") { t.state = "skipped"; t.note = stockSizeNote(t); t.labels = [`Not bought: ${t.note}`]; }
    else if (e.noMirror) shareSkip(t, e.shared?.heldBy, e.shared?.heldById, e.shared?.heldById ? L.trades[e.shared.heldById] : null);
    else if (closed) { t.state = "missed"; t.note = "opened and closed between mirror runs"; }
    // The never-trade list (lib/never-trade.mjs, 2026-11-23): a hard block in
    // code, checked before the Owner controls and independent of them, so no
    // switch, limit or record can send an order on a listed name.
    else if (isNeverTrade(e.symbol) || isNeverTrade(t.symbol)) { t.state = "skipped"; t.note = `Not bought: ${neverTradeNote(e.symbol || t.symbol)}.`; t.labels = [`Not bought: ${neverTradeNote(e.symbol || t.symbol)}`]; }
    // Shares only (same file): an option order on one of these names is
    // refused; a share order goes on as usual.
    else if (!isStockTrade(t) && isSharesOnly(t.symbol)) { t.state = "skipped"; t.note = `Not bought: ${sharesOnlyNote(t.symbol)}.`; t.labels = [`Not bought: ${sharesOnlyNote(t.symbol)}`]; }
    // The Owner controls (lib/owner-controls.mjs): Stop new trades, the Avoid
    // list and the account limits. The trade is logged as not bought, with
    // the reason, and is never bought later.
    else if (openGate && (t.ownerHold = openGate(e, L, t) || null)) { t.state = "skipped"; t.note = t.ownerHold; }
    else {
      // The engines flag a shared contract themselves; this catches what they
      // cannot see (Top Picks opening a contract an engine already holds).
      // A holder that is on its way out is not a holder: the new trade waits
      // for it to finish, then buys.
      const o = liveOwner(t);
      if (o && !closingNow(o)) shareSkip(t, o.engine || "flagship", o.tradeId, o);
    }
    L.trades[id] = t;
  }
  const trades = Object.values(L.trades);
  // Once: mark the trades the old account-wide hold kept from being sent, while
  // the ledger still shows why (lib/webull-sale-hold.mjs).
  if (!L.saleHoldStampedIso) stampSaleHolds(L, nowIso);
  for (const t of trades) {
    t.requestedQty ??= 1; t.entryAttempts ||= []; t.exitAttempts ||= [];
    for (const a of [...t.entryAttempts, ...t.exitAttempts, ...(t.stopAttempts || [])]) {
      a.quantity ??= 1;
      a.filledQty ??= a.status === "FILLED" ? a.quantity : 0;
    }
    updateQuantities(t);
    resolveOrderReview(t);
    if (t.state === "error") { t.needsReview = true; t.note ||= "Legacy execution error; check Webull."; }
  }
  // A stock split the engine record followed (lib/engines/split.mjs) while
  // this ledger is still in pre-split units: an open position is flagged
  // once (SPLIT_REVIEW) and held, with no orders, exit or settlement, until
  // it is checked by hand and the review cleared; an entry with nothing
  // filled or working is abandoned.
  const splitHeld = new Set();
  function markSplit(t) {
    if (ENDED.includes(t.state)) return;
    const split = splitSinceLedger(t, engine.get(t.tradeId)?.e);
    if (!split) return;
    if (t.splitFlagged === split) { if (t.needsReview && t.reviewCode === "SPLIT_REVIEW") splitHeld.add(t.tradeId); return; }
    t.splitFlagged = split;
    const working = t.entryAttempts.some((a) => !FINAL.has(a.status) || a.lookupFailed);
    if (!t.filledQty && t.state === "entering" && !working) { t.state = "skipped"; t.note = "A stock split since this trade was mirrored; entry abandoned."; t.labels = [`Skipped: ${t.note}`]; return; }
    attention(t, "Stock split since this trade was mirrored; Webull adjusts the position. Check its contracts and count by hand, then clear the review.", "SPLIT_REVIEW");
    splitHeld.add(t.tradeId);
  }
  function attention(t, note, code = null) { t.note = note; t.needsReview = true; t.reviewCode = code; delete t.reviewOkSinceIso; }
  function brokerLegsMatch(t, legs, phase) {
    return legs.length === t.legs.length && legs.every(l => t.legs.some(x =>
      t.symbol === l.symbol && x.expiry === l.option_expire_date && x.type === l.option_type && x.strike === Number(l.strike_price) &&
      l.side === (phase === "exit" ? x.side === "BUY" ? "SELL" : "BUY" : x.side)));
  }
  function applyDetail(t, a, d) {
    if (!d?.status) throw new Error("order detail has no status");
    const qty = d.filledQty ?? (d.status === "FILLED" ? a.quantity : FINAL.has(a.status) && d.status === a.status ? a.filledQty : null);
    if (qty == null || !Number.isInteger(qty) || qty < a.filledQty || qty > a.quantity || (d.status === "FILLED" && qty !== a.quantity)) {
      attention(t, "Broker returned inconsistent fill quantities; check Webull.", "FILL_COUNT_MISMATCH"); a.lookupFailed = true; return;
    }
    if (!a.observations?.length) recordOrderObservation(a, "saved-state", eventIso());
    if (qty > 0) {
      if (d.brokerLegs && !brokerLegsMatch(t, d.brokerLegs, a.phase)) {
        a.lookupFailed = true; attention(t, "Confirmed broker order legs differ from the tracked contract; review required.", "ORDER_LEGS_MISMATCH"); return;
      }
      const unchanged = qty === a.filledQty;
      a.filledPrice = d.filledPrice ?? (unchanged ? a.filledPrice : null) ?? null;
      a.filledIso = d.filledIso || (unchanged ? a.filledIso : null) || null;
      a.feeActual = d.feeActual ?? (unchanged ? a.feeActual : null) ?? null;
      if (d.brokerLegs) a.brokerLegs = d.brokerLegs;
    }
    a.status = d.status; a.filledQty = qty; a.lookupFailed = false; a.notFound = false; a.metadataUnavailable = false;
    if (d.brokerOrderId) a.brokerOrderId = d.brokerOrderId;
    recordOrderObservation(a, "broker-detail", eventIso());
    updateQuantities(t);
    resolveOrderReview(t);
  }
  async function refresh(t, phase, a = lastAttempt(t, phase), pass = false) {
    if (!a) return true;
    if (FINAL.has(a.status)) {
      const recent = Number.isFinite(Date.parse(a.sentIso)) && etClock(Date.parse(a.sentIso)).date === etClock(nowMs).date;
      const active = t.openQty > 0 || ["entering", "exiting"].includes(t.state) || recent;
      const missing = a.filledQty > 0 && (a.filledPrice == null || active && (!a.filledIso || a.feeActual == null))
        // A refused order whose own read had failed was never read again, and
        // it held every buy in the account (2026-12-29).
        || refusedUnread(a);
      if (!missing || a.lastEvidenceCheckIso && nowMs - Date.parse(a.lastEvidenceCheckIso) < 120000) return true;
    }
    // The opening pass never uses the reads the run's own orders and exits
    // need: an order it skips is read at the next run, nothing is marked.
    if (pass && !quota.fits({ orderDetail: 1 + READ_RESERVE })) { summary.readsDeferred = (summary.readsDeferred || 0) + 1; return false; }
    check();
    a.lastEvidenceCheckIso = nowIso;
    const terminalConfirmed = FINAL.has(a.status) && !a.lookupFailed;
    try { applyDetail(t, a, parseOrderDetail(await client.orderDetail(accountId, a.clientOrderId))); }
    catch (err) {
      // The call limit (or the lease) stopped the read before it was sent:
      // nothing is known about the order, so nothing is marked.
      if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
      // Failure to enrich a confirmed terminal order does not invalidate its
      // already-confirmed quantity or block a risk-reducing exit.
      if (terminalConfirmed) { a.metadataUnavailable = true; recordOrderObservation(a, "metadata-unavailable", eventIso()); await save(); return true; }
      a.lookupFailed = true;
      // A missing response is not proof a previously submitted order never
      // filled. Only a journaled, unacknowledged intent may be replayed, using
      // its SAME client id and exact order body (never a new attempt).
      if (isOrderNotFoundError(err) && ["PREPARED", "UNKNOWN"].includes(a.status) && !a.filledQty) { a.notFound = true; a.lookupFailed = false; }
      // Refused, and Webull has no such order: that is the same answer twice.
      else if (isOrderNotFoundError(err) && refusedUnread(a)) { a.lookupFailed = false; resolveOrderReview(t); }
      else { errorOf("order status unavailable"); log.push(`${t.tradeId}: order status unavailable`); }
      recordOrderObservation(a, "lookup-unavailable", eventIso());
    }
    await save();
    return true;
  }
  // Entries filled before broker legs were recorded have no proof to bind
  // their v3 position group, which paused the whole account. Re-read the
  // broker's own order detail for those legs; engine legs are never proof.
  async function proveLegs(t, force = false) {
    if (isStockTrade(t) || !(t.openQty > 0) || t.brokerPosition || t.needsReview || t.entryAttempts.some(a => a.filledQty > 0 && a.brokerLegs)) return;
    const a = t.entryAttempts.find(x => x.filledQty > 0 && FINAL.has(x.status) && !x.lookupFailed);
    if (!a) return;
    // Same rule as the opening pass: never use the reads the run's own
    // orders and exits need; this proof is tried again at the next run.
    if (!force && !quota.fits({ orderDetail: 1 + READ_RESERVE })) { summary.readsDeferred = (summary.readsDeferred || 0) + 1; unread.add(t.tradeId); return; }
    check();
    try {
      const d = parseOrderDetail(await client.orderDetail(accountId, a.clientOrderId));
      const qty = d?.filledQty ?? (d?.status === "FILLED" ? a.quantity : null);
      if (d?.status !== a.status || qty !== a.filledQty || !d.brokerLegs) { t.note = "Webull's order record has no confirmable legs, so the spread can't be matched to its position."; log.push(`${t.tradeId}: broker order has no confirmable legs`); }
      else if (!brokerLegsMatch(t, d.brokerLegs, "entry")) { a.lookupFailed = true; attention(t, "Confirmed broker order legs differ from the tracked contract; review required.", "ORDER_LEGS_MISMATCH"); }
      else a.brokerLegs = d.brokerLegs;
    } catch (err) {
      if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
      log.push(`${t.tradeId}: broker order legs unavailable`);
    }
    await save();
  }
  // Contracts the mirror holds or has sent orders for.
  const ownedKeys = () => new Set(trades.filter(t => t.legs?.length && (t.openQty > 0 || t.entryAttempts.length || t.exitAttempts.length) &&
    !["skipped", "missed", "settled", "closed"].includes(t.state)).flatMap(t => t.legs.map(l => contractKey(t.symbol, l))));
  // Shares a still-working stock order could fill before the positions read.
  const workingShares = () => {
    const w = {};
    for (const t of trades) {
      if (!isStockTrade(t)) continue;
      for (const [phase, list] of [["entry", t.entryAttempts], ["exit", t.exitAttempts], ["stop", t.stopAttempts || []]]) for (const a of list) {
        if (FINAL.has(a.status)) continue;
        const left = Math.max(0, (Number(a.quantity) || 0) - (Number(a.filledQty) || 0)), s = (w[t.symbol] ||= { up: 0, down: 0 });
        if (phase === "entry") s.up += left; else s.down += left;
      }
    }
    return w;
  };
  // Option contracts a still-working option order could add or remove before
  // the positions read (the call limit can leave such an order unread).
  const workingOptions = () => {
    const w = {};
    for (const t of trades) {
      if (isStockTrade(t) || !t.legs?.length) continue;
      for (const [phase, list] of [["entry", t.entryAttempts], ["exit", t.exitAttempts]]) for (const a of list) {
        if (FINAL.has(a.status) || a.notFound) continue;
        const left = Math.max(0, (Number(a.quantity) || 0) - (Number(a.filledQty) || 0));
        for (const l of t.legs) {
          const s = (w[contractKey(t.symbol, l)] ||= { up: 0, down: 0 });
          if ((l.side === "BUY") === (phase === "entry")) s.up += left; else s.down += left;
        }
      }
    }
    return w;
  };
  // A fill on an order the call limit left unread (or one that filled after
  // its last read) shows up at Webull as a new position group whose legs carry
  // no side or quantity (v3); the mirror can bind it only from that order's
  // own read. So before the parse, read those orders on any contract such a
  // group holds (the run stops at the
  // call limit before anything else if they don't fit: nothing is cancelled).
  async function readForGroups(response, extra = []) {
    const keys = unboundGroupKeys(response, [...positionBindings(L), ...extra]);
    if (!keys.size) return;
    for (const t of trades) {
      // Unread this run (the call limit), or an order that may have filled
      // since it was read (an entry sent this run that filled at once, read
      // before a later cancel's position check). A confirmed order needs no read.
      const open = [...t.entryAttempts, ...t.exitAttempts].some((a) => !FINAL.has(a.status) && !a.notFound);
      if (!(unread.has(t.tradeId) || open) || isStockTrade(t) || !t.legs?.length) continue;
      if (!keys.has("*") && !t.legs.some((l) => keys.has(contractKey(t.symbol, l)))) continue;
      for (const phase of ["entry", "exit"]) for (const a of (phase === "entry" ? t.entryAttempts : t.exitAttempts).slice().reverse()) await refresh(t, phase, a);
      await proveLegs(t, true);
      unread.delete(t.tradeId);
    }
  }
  async function positions() {
    check();
    let stage = "positions-api";
    try {
      const response = await client.positions(accountId);
      // Webull's own last prices, for the Owner's P/L (ownerNav). Read only.
      marks = positionMarks(response) || marks;
      // The Owner's own groups that touch a mirrored contract, bound from the
      // Owner's filled orders (no Webull call).
      const ownerBound = owner ? ownerGroupBindings(response, owner, { bound: positionBindings(L), ownedKeys: ownedKeys(), legKey: brokerLegKey }) : [];
      await readForGroups(response, ownerBound);
      // One Webull row holding the Owner's contracts and an engine's together
      // (2026-12-29): read only when its size is exactly the two added up.
      if (owner) ownerBound.push(...sharedContractBindings(response, owner, { trades, baseline: L.positionBaseline, bound: [...positionBindings(L), ...ownerBound], legKey: brokerLegKey }));
      stage = "positions-parse";
      bindNewFilledGroups(L, response, ownerBound, reviewProven);
      snapshot = parsePositions(response, [...positionBindings(L), ...ownerBound], { ownedKeys: ownedKeys() });
      snapshotsHealthy = true;
      // An option the Owner held to its expiry is gone at Webull while their
      // record still has its fills: this run's copy lets it go (2026-12-28).
      // Until then a working order on it hid the gap; now its end is read.
      for (const key of Object.keys(owner?.options || {})) if (!snapshot.options[key] && expiryControl({ legs: [{ expiry: key.split("|")[1] }] }, nowMs).expired) delete owner.options[key];
      // The Owner sold an engine's option by hand: adopted as its exit when
      // the evidence is exact (before the flat check and the holdings check).
      if (handCloses && owner) {
        const adopted = [...adoptOwnerHandCloses(L, snapshot, owner, { nowIso }), ...(ownerSells ? adoptStuckHandSales(L, snapshot, owner, { nowIso }) : [])];
        if (adopted.length) { summary.handClosed = (summary.handClosed || 0) + adopted.length; for (const x of adopted) log.push(`${x.tradeId}: sold by hand at Webull; adopted as its exit`); }
      }
      // Expiry settlement is an exposure observation, never a fabricated fill.
      // Two flat snapshots a minute apart, no live orders, unchanged stock.
      for (const t of trades) {
        // Shares never expire; a share mismatch is a holdings alert instead.
        if (!t.openQty || !L.positionBaseline || isStockTrade(t) || splitHeld.has(t.tradeId)) continue;
        const expired = expiryControl(t, nowMs).expired;
        const pending = [...t.entryAttempts, ...t.exitAttempts].some((a) => !FINAL.has(a.status) || a.lookupFailed);
        // An Owner order still working on the contract may have filled since it
        // was read (2026-12-28): that explains the gap, so nothing settles on
        // it. Its fill, or its end, is read at the next run. Not with the
        // switch off: then nothing reads that order again.
        const handWorking = !!ownerSells && !expired && t.legs.some((l) => Number(owner?.working?.options?.[contractKey(t.symbol, l)]?.[l.side === "BUY" ? "down" : "up"]) > 0);
        // The Owner's own contracts and shares are not the mirror's exposure.
        const flat = !handWorking && t.legs.every((l) => !((snapshot.options[contractKey(t.symbol, l)] || 0) - (Number(owner?.options?.[contractKey(t.symbol, l)]) || 0)) && !(L.positionBaseline.options[contractKey(t.symbol, l)] || 0));
        // Shares the engines hold in the same stock are expected, not a sign of
        // an exercise (2026-12-29: they kept an expired option from settling).
        const stockSame = (snapshot.equities[t.symbol] || 0) - (Number(owner?.equities?.[t.symbol]) || 0) - (expectedEquities(L)[t.symbol] || 0) === (L.positionBaseline.equities[t.symbol] || 0);
        if (flat && stockSame && !pending) {
          if (t.flatSinceIso && nowMs - Date.parse(t.flatSinceIso) >= 60000) {
            t.settledQty = (t.settledQty || 0) + t.openQty; updateQuantities(t); t.state = "settled"; t.needsReview = false;
            t.note = expired ? "Broker confirmed flat after expiry; settlement cash/P&L requires review. No closing fill was invented." : "Broker confirmed flat outside tracked closing fills; cash/P&L requires review. No closing fill was invented.";
          } else { t.flatSinceIso ||= nowIso; t.state = "settlement-pending"; }
        } else { t.flatSinceIso = null; if (!expired && t.state === "settlement-pending") t.state = t.engineExitIso || t.mirrorCloseReason ? "exiting" : "open"; if (expired) { t.state = "settlement-pending"; attention(t, "Expired exposure or changed stock holdings: check exercise/assignment in Webull."); } }
      }
      L.reconciliation = reconcilePositions(L, snapshot, eventIso(), { workingShares: workingShares(), workingOptions: workingOptions(), owner });
    } catch (err) {
      if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err.code)) throw err;
      snapshotsHealthy = false;
      L.reconciliation = { checkedAtIso: nowIso, status: "unavailable", alerts: [stage === "positions-api" ? "Broker positions request failed; orders paused." : "Broker position schema or group direction is unverified; orders paused."],
        failure: { stage, code: err.code || (stage === "positions-parse" ? "POSITION_SCHEMA" : "POSITIONS_REQUEST_FAILED"), status: err.status ?? null,
          // Parse errors are fixed strings (no broker data); API errors may echo the broker, so they stay out.
          ...(stage === "positions-parse" ? { reason: String(err.message || "").slice(0, 120) } : {}) }, blockedTradeIds: trades.map((t) => t.tradeId) };
      errorOf(stage === "positions-parse" ? "positions not readable" : "positions unavailable");
    }
    await save();
  }
  const aligned = (t) => snapshotsHealthy && !L.reconciliation?.blockedTradeIds?.includes(t.tradeId) &&
    ![...t.entryAttempts, ...t.exitAttempts, ...(t.stopAttempts || [])].some(a => a.lookupFailed);
  // Marks that clear by themselves (2026-12-30, checkReview), in two steps
  // around the holdings read. First every order of a marked trade is read again
  // at Webull, finished ones too: each must be finished there, with the same
  // outcome, count and contracts as the ledger. A read the call limit has no
  // room for says nothing either way (reviewUnread).
  const reviewProven = new Set(), reviewUnread = new Set(), reviewWaits = new Set(), reviewStarted = new Map(), reviewWhy = new Map();
  const reviewKeeps = (t, reading = false) => reviewStop(t, { record: engine.get(t.tradeId), expiry: isStockTrade(t) ? NO_EXPIRY : expiryControl(t, nowMs), reading });
  async function orderAsRecorded(t, phase, a) {
    let d;
    try { d = parseOrderDetail(await client.orderDetail(accountId, a.clientOrderId)); }
    catch (err) {
      if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err;
      // An order Webull refused outright was never one there.
      return a.status === "REJECTED" && !a.filledQty && isOrderNotFoundError(err);
    }
    // The same reading of a missing count as applyDetail. A refused, failed or
    // cancelled order may carry another of those names at Webull; the count and
    // the holdings must still agree.
    const qty = d?.filledQty ?? (d?.status === "FILLED" ? a.quantity : d?.status === a.status ? a.filledQty : null);
    if (!d || !FINAL.has(d.status) || (d.status === "FILLED") !== (a.status === "FILLED") || !Number.isInteger(qty) || qty !== a.filledQty || d.status === "FILLED" && qty !== a.quantity) return false;
    if (isStockTrade(t) || !qty) return true;
    if (!d.brokerLegs || !brokerLegsMatch(t, d.brokerLegs, phase)) return false;
    a.brokerLegs ||= d.brokerLegs;
    return true;
  }
  // Called before the opening pass over every order, and again after it for a
  // trade only that pass made whole. Last alone it never had its turn: with
  // about ten resting stops the pass uses up the call limit's room each run
  // (2026-12-31, the first live night). One try a run, so an odd answer
  // is never followed by a better one in the same run.
  async function proveReviews() {
    if (!reviewClear) return;
    for (const t of trades) {
      if (!checkReview(t) || reviewStarted.has(t.tradeId) || reviewKeeps(t, true)) continue;
      const orders = [["entry", t.entryAttempts], ["exit", t.exitAttempts], ["stop", t.stopAttempts]].flatMap(([phase, list]) => (list || []).map((a) => [phase, a]));
      if (!quota.fits({ orderDetail: orders.length + READ_RESERVE })) { if (!reviewUnread.has(t.tradeId)) summary.readsDeferred = (summary.readsDeferred || 0) + 1; reviewUnread.add(t.tradeId); continue; }
      reviewUnread.delete(t.tradeId); reviewStarted.set(t.tradeId, eventMs());
      let same = true;
      for (const [phase, a] of orders) {
        check();
        if (!(same = await orderAsRecorded(t, phase, a))) break;
        a.lookupFailed = false;
      }
      if (same) reviewProven.add(t.tradeId);
    }
  }
  // Then Webull must hold that same position, with nothing in the account
  // unexplained. The first good look is stamped; a second one that starts a
  // minute or more after it clears the mark, and any look that shows less takes
  // the stamp away.
  async function settleReviews() {
    let changed = false;
    for (const t of trades) {
      if (!t.needsReview && t.reviewOkSinceIso == null) continue;
      // Orders with no room to be read say nothing; the holdings still do.
      const unread = reviewUnread.has(t.tradeId);
      const keeps = !checkReview(t) ? "another kind of review" : reviewKeeps(t, true) || (unread ? null : !reviewProven.has(t.tradeId) ? "an order differs" : reviewKeeps(t)) ||
        (!aligned(t) ? "holdings differ" : L.reconciliation?.status !== "matched" ? "account holdings differ" : !isStockTrade(t) && L.reconciliation.optionsFilling ? "an order may be filling" : null);
      if (keeps) { if (reviewClear) reviewWhy.set(t.tradeId, keeps); if (t.reviewOkSinceIso != null) { delete t.reviewOkSinceIso; changed = true; } continue; }
      if (unread) { reviewWhy.set(t.tradeId, "orders not read yet"); continue; }
      changed = true; reviewWhy.set(t.tradeId, "first good look");
      const since = Date.parse(t.reviewOkSinceIso);
      if (!Number.isFinite(since)) { t.reviewOkSinceIso = eventIso(); reviewWaits.add(t.tradeId); continue; }
      if (reviewStarted.get(t.tradeId) - since < REVIEW_LOOK_GAP_MS) { reviewWaits.add(t.tradeId); continue; }
      t.needsReview = false; t.reviewCode = null; t.note = null; t.reviewClearedIso = nowIso; delete t.reviewOkSinceIso;
      summary.reviewsCleared = (summary.reviewsCleared || 0) + 1;
      log.push(`${t.tradeId}: review mark cleared; Webull's orders and holdings match the record twice`);
    }
    if (changed) await save();
  }
  async function cancel(t, phase) {
    const a = lastAttempt(t, phase);
    if (!a || FINAL.has(a.status)) return true;
    if (a.lookupFailed || a.notFound || ["PREPARED", "UNKNOWN"].includes(a.status)) return false;
    // Room for the cancel, its reads and the positions check, or the run
    // stops here and the order keeps working until the next run.
    if (!quota.fits({ cancelOrder: 1, orderDetail: 1 + CANCEL_SETTLE_MS.length, positions: 1 })) throw quotaStop("cancelOrder");
    check(); a.cancelRequestedIso ||= nowIso; a.lastCancelRequestedIso = nowIso;
    recordOrderObservation(a, "cancel-request", eventIso()); await save(); check();
    try { await client.cancelOrder(accountId, a.clientOrderId); }
    catch (err) { if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err; /* A fill can win the cancel race. Only the subsequent detail decides. */ }
    await refresh(t, phase);
    for (const ms of CANCEL_SETTLE_MS) {
      if (a.lookupFailed || FINAL.has(a.status) || clock() - started + ms + 5000 >= budgetMs) break;
      await pause(ms); check(); await refresh(t, phase);
    }
    if (a.lookupFailed || !FINAL.has(a.status)) {
      a.status = "CANCEL_FAILED"; a.cancelFails = (a.cancelFails || 0) + 1;
      if (a.cancelFails >= MAX_CANCEL_FAILS && (!t.needsReview || ["CANCEL_UNCONFIRMED", "EXIT_TRIES_USED", "SALE_REFUSED"].includes(t.reviewCode))) attention(t, `couldn't confirm the ${phase} order was cancelled; check Webull by hand`, "CANCEL_UNCONFIRMED");
      errorOf("cancel unconfirmed"); await save(); return false;
    }
    if (a.status === "CANCELLED") summary.cancelled++;
    await positions(); // captures fills that happened while cancelling
    return true;
  }
  async function submit(t, a) {
    if (a.phase === "entry" && t.entrySource === "manual") throw Object.assign(new Error("a manual entry cannot be replayed by the mirror"), { code: "MANUAL_ENTRY_REPLAY" });
    // The PREPARED intent is already saved: from here the run only stops for
    // a lost lease (guard), never for the time budget, so a budget stop can't
    // leave an unsent order that pauses every entry (2026-11-23). The order
    // call's quota was checked before the intent was written.
    a.askedIso = eventIso();
    guard(); recordOrderObservation(a, "submission-request", eventIso()); await save(); guard(); // durable intent BEFORE the broker mutation
    if (!orderSession(t, a.phase, eventMs())) return;
    try {
      await client.placeOrder(accountId, [a.order]);
      a.status = "SENT"; a.notFound = false; summary.placed++;
    } catch (err) {
      if (isMarketClosedError(err)) { a.status = "REJECTED"; a.marketClosed = true; marketShut = true; summary.note = "Webull says the options market is closed"; }
      else {
        // Timeouts/5xx/duplicates are ambiguous. Do not advance the attempt id.
        // "No such order" has to be this read's answer, not an earlier one's.
        a.status = "UNKNOWN"; a.error = "submission not acknowledged"; a.brokerError = brokerErrorOf(err); a.notFound = false;
        await refresh(t, a.phase);
        const refused = a.notFound && Number(err.status) >= 400 && Number(err.status) < 500 && !/duplicate/i.test(String(err.message));
        // A plain refusal is named apart from an answer that never came.
        if (a.status === "UNKNOWN" || a.lookupFailed) errorOf(refused ? "order refused by Webull" : "submission not acknowledged");
        if (refused) { a.status = "REJECTED"; a.notFound = false; a.error = "refused by Webull"; }
      }
    }
    recordOrderObservation(a, "submission-result", eventIso()); await save();
  }
  // An entry whose send got no answer and whose time to buy is over
  // (2026-12-29; it used to stay in review and hold every buy in the account
  // until someone cleared it by hand). Closed out only when Webull never
  // acknowledged it (one it once accepted stays in review), said again
  // in this run that it has no order with that ID, ten minutes or more after
  // it was last sent, and the holdings show nothing beyond the confirmed
  // fills. Its orders are day orders, so nothing of it can fill later.
  function neverArrived(t, a, closing) {
    if (!a.notFound || a.lookupFailed || !neverAcknowledged(a) || a.lastEvidenceCheckIso !== nowIso || t.entrySource === "manual" || t.manualEntryExpected) return false;
    if (!(nowMs - Date.parse(a.askedIso || a.sentIso) >= NEVER_ARRIVED_MS) || !aligned(t)) return false;
    return closing || !entryStillOpen(t) || !session && cutoff.known && cutoff.minute >= cutoff.closeMinute && !extendedEntryOpen(t, nowMs);
  }
  async function recover(t, phase, closing) {
    recoverSeen.add(t.tradeId);
    const a = lastAttempt(t, phase);
    if (!a || !["PREPARED", "UNKNOWN"].includes(a.status)) return false;
    if (phase === "entry" && neverArrived(t, a, closing)) {
      // Closed out: the entry ends as missed (or keeps what had filled), and
      // the other stocks' buys go on.
      a.status = "REJECTED"; a.notFound = false; a.notSent = true; a.error = "never reached Webull";
      if (t.needsReview && !t.reviewCode && String(t.note || "").startsWith(LOST_ENTRY_NOTE)) { t.needsReview = false; t.note = null; }
      resolveOrderReview(t); recordOrderObservation(a, "never-arrived", eventIso());
      if (!t.needsReview && t.state === "entering") finishEntry(t, "The order never reached Webull, and its time to buy is over.");
      await save(); return true;
    }
    if (a.notFound && a.order && canTradeFor(t, phase) && aligned(t) && !(marketShut && !isStockTrade(t))) {
      // Entry recovery on/after a close signal could increase exposure; leave
      // the uncertain intent for manual review rather than buying to unwind.
      const over = closing || !entryStillOpen(t);
      if (phase === "entry" && over && !t.manualEntryExpected && neverAcknowledged(a)) return true; // never sent again; neverArrived closes it out at a later run
      if (phase === "entry" && (over || t.manualEntryExpected)) attention(t, `${LOST_ENTRY_NOTE} outside its eligible session or after a close signal; verify its client order ID in Webull.`);
      else if (quota.fits({ placeOrder: 1, orderDetail: 1 })) await submit(t, a);
      // Held by the call limit: the same order goes out at the next run.
      else quotaHeld.add(t.tradeId);
    }
    return true;
  }
  // Cash buying power, read once per run on the first opening order, less what
  // this run's earlier opening orders tie up.
  let cash = null, committed = 0;
  // The account value for per-engine sizing (lib/engines/nav-sizing.mjs):
  // kept from any balance read, with its time.
  let accountRead = false;
  function saveAccount(r) {
    accountRead = true;
    const v = parseAccountValue(r);
    if (v != null) {
      const nav = Math.round(v * 100) / 100;
      L.account = { nav, cash: parseCashPower(r), asOf: eventIso(), ...engineNavFields(nav, L.account) };
    }
    else if (sz.nav?.on) warnOf("no account value in the balance reply - sizing kept on the last one");
  }
  // The account value the engines size from: the Owner's P/L taken out.
  // No price read this run: the last run's Owner P/L is kept (from "last").
  function engineNavFields(nav, prev) {
    const parts = ownerNav?.parts || null;
    if (!parts) return { engineNav: nav, navLessOwner: false };
    let pnl = null, from = "marks", unpriced = 0;
    if (marks) { const at = ownerPnlAtMarks(parts, marks); pnl = at?.pnlUsd ?? null; unpriced = at?.unpriced || 0; }
    if (pnl == null && Number.isFinite(Number(prev?.ownerPnlUsd))) { pnl = Number(prev.ownerPnlUsd); from = "last"; }
    if (pnl == null) { const at = ownerPnlAtMarks(parts, null); pnl = at?.pnlUsd ?? 0; unpriced = at?.unpriced || 0; from = "cost"; }
    const on = ownerNav?.on !== false, less = Math.round((nav - pnl) * 100) / 100;
    // A value below the sizing floor, or over twice the account (an Owner
    // loss bigger than the account), is not used.
    const inRange = less >= NAV.navMin && less <= 2 * nav;
    if (on && !inRange) warnOf("engine account value out of range - sizing kept on the whole account");
    const engineNav = on && inRange ? less : nav;
    if (unpriced) warnOf("owner trades without a Webull price - counted at cost");
    return { engineNav, navLessOwner: on, ownerPnlUsd: pnl, ownerPnlFrom: from, ...(unpriced ? { ownerUnpriced: unpriced } : {}) };
  }
  async function cashLeft() {
    if (!cash) {
      cash = { power: null };
      if (typeof client.balance !== "function") warnOf("balance read failed - cash not checked");
      else {
        check();
        try {
          const r = await client.balance(accountId);
          L.balanceShape = balanceShape(r);
          cash.power = parseCashPower(r);
          saveAccount(r);
          if (cash.power == null) warnOf("no cash field in the balance reply - cash not checked");
        } catch (err) {
          if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err.code)) throw err;
          warnOf("balance read failed - cash not checked");
        }
        check();
      }
    }
    return cash.power == null ? null : cash.power - committed;
  }
  async function place(t, phase, limit, why, quote, plan = null, partQty = null) {
    if (!canTradeFor(t, phase) || !orderSession(t, phase, eventMs()) || (marketShut && !isStockTrade(t)) || !aligned(t)) return;
    if (phase === "entry" && t.entrySource === "manual") return;
    // Last lock before any buy (lib/never-trade.mjs): an entry on a listed
    // name is never sent, even for a trade the ledger took in before the list
    // existed or a partial fill. Exits still go out, so a holding can be sold.
    if (phase === "entry" && isNeverTrade(t.symbol)) {
      if (!t.filledQty && !t.entryAttempts.length) { t.state = "skipped"; t.note = `Not bought: ${neverTradeNote(t.symbol)}.`; }
      return;
    }
    if (phase === "entry" && !isStockTrade(t) && isSharesOnly(t.symbol)) {
      if (!t.filledQty && !t.entryAttempts.length) { t.state = "skipped"; t.note = `Not bought: ${sharesOnlyNote(t.symbol)}.`; }
      return;
    }
    const inDoubt = (x) => attemptsAll(x).some((a) => a.lookupFailed || ["UNKNOWN", "PREPARED"].includes(a.status));
    if (phase === "entry" && (L.reconciliation.status !== "matched" || trades.some((x) => x.needsReview && !(saleHold && saleReviewOnly(x)) || inDoubt(x)))) {
      if (!t.entryAttempts.length) {
        t.note = WAIT_NOTE;
        // Switch off: held by stuck sales alone, so its record keeps it.
        if (L.reconciliation.status === "matched" && trades.every((x) => (!x.needsReview || saleReviewOnly(x)) && !inDoubt(x))) t.saleHold ||= { sinceIso: nowIso };
      }
      return;
    }
    // A sale in the same stock is stuck: no new buy in it until that is done.
    // `t.saleHold` keeps a trade missed for this on its engine's record
    // (lib/engines/webull-settle.mjs).
    if (phase === "entry" && saleHold && trades.some((x) => x !== t && x.symbol === t.symbol && saleReviewOnly(x))) {
      if (!t.entryAttempts.length) { t.note = SAME_STOCK_WAIT; t.saleHold ||= { sinceIso: nowIso }; }
      return;
    }
    // Never buy into an option contract the Owner holds or is trading by hand. The
    // engine's own record keeps the trade; only its Webull copy is skipped.
    if (phase === "entry" && !t.filledQty && !t.entryAttempts.length && owner && t.legs?.some(l => { const k = contractKey(t.symbol, l); return Number(owner.options?.[k]) || owner.working?.options?.[k]; })) {
      finishEntry(t, "shares a contract with a position the Owner holds by hand"); return;
    }
    // Nor into a contract held outside the mirror for any other reason: ownership would become ambiguous.
    if (phase === "entry" && !t.filledQty && !t.entryAttempts.length && (snapshot?.external || []).some(g => t.legs.some(l => g.keys.includes(contractKey(t.symbol, l))))) {
      finishEntry(t, "shares a contract with a position held outside the mirror"); return;
    }
    if (phase === "entry" && (t.note === WAIT_NOTE || t.note === QUOTA_NOTE)) t.note = null;
    if (phase === "entry" && !t.filledQty) {
      const o = liveOwner(t);
      if (o) { if (!t.entryAttempts.length) t.note = `${SHARED_WAIT} ${sourceName(o.engine)} (${o.tradeId}) ${closingNow(o) ? "is closing the same contract first" : "holds the same contract"}.`; return; }
      if (String(t.note || "").startsWith(SHARED_WAIT)) t.note = null;
    }
    // A scale-out (partQty, management pack 2026-12-01) sells part of the
    // open position; it never sells all of it.
    const quantity = phase === "entry" ? t.requestedQty - t.filledQty : partQty != null ? Math.min(partQty, t.openQty - 1) : t.openQty;
    if (!Number.isInteger(quantity) || quantity < 1) return;
    // Webull's call limit: an entry waits for the next run; an exit never
    // waits behind entries, and with no order call left the run stops here,
    // before the intent is written.
    if (phase === "entry" ? !quota.fits(entryNeed()) : !quota.fits({ placeOrder: 1, orderDetail: 1 })) {
      if (phase !== "entry") throw quotaStop("placeOrder");
      quotaWait(t); return;
    }
    const list = phase === "entry" ? t.entryAttempts : t.exitAttempts;
    const px = plan ? limit : roundTick(limit, { spread: t.legs.length > 1, nickel: list.some((a) => a.status === "REJECTED" && !a.marketClosed), ppind: t.contractCheck?.ppind ?? null });
    if (!(px > 0)) return;
    check(); const q = quote !== undefined ? quote : await quoteFn(t).catch(() => null); check();
    const n = list.length + 1, coid = clientOrderId(t.tradeId, phase, n, t.engine);
    const order = buildOrder(t, phase, px, coid, quantity, orderSession(t, phase, eventMs()) || "CORE");
    // Fee preview first (no broker change), so the cash check can count it.
    let fee, previewed = false;
    if (client.previewOrder) { check(); try { fee = parsePreviewFee(await client.previewOrder(accountId, [order])); previewed = true; } catch { /* unknown fees stay unknown */ } }
    let need = null;
    if (phase === "entry") {
      need = openingCash(t, px, quantity, fee);
      const left = await cashLeft();
      // Per-engine sizing keeps a cash floor (NAV.cashFloorPct of the account).
      const floor = num(sz.cashFloorUsd) > 0 ? num(sz.cashFloorUsd) : 0;
      if (left != null && need != null && need > left - floor) {
        // Never bought later: a skipped trade is done, a partly filled one
        // keeps what filled, and the end-of-day attempt does not revive it.
        const note = need > left ? CASH_NOTE : CASH_FLOOR_NOTE;
        t.cashHold = { needUsd: need, observedIso: eventIso(), ...(floor && need <= left ? { floorUsd: floor } : {}) };
        warnOf(need > left ? "opening order held - not enough cash" : "opening order held - cash floor");
        if (!t.filledQty && !t.entryAttempts.length) { t.state = "skipped"; t.note = note; t.labels = [`Not bought: ${note}`]; }
        else finishEntry(t, `${t.filledQty ? "Rest of the entry" : "Entry"} not sent. ${note}`);
        await save(); return;
      }
    }
    const a = { phase, n, quantity, filledQty: 0, clientOrderId: coid, limit: px, why, sentIso: eventIso(), status: "PREPARED", filledPrice: null, filledIso: null,
      bid: num(q?.bid), ask: num(q?.ask), spot: num(q?.spot), quoteSource: q?.source || "unknown", quoteObservedIso: q?.observedIso || nowIso,
      quoteTimestampIso: q?.quoteTimestampIso || null, executionPolicy: EXECUTION_POLICY,
      policyStage: plan?.stage || null, allowancePct: plan?.allowancePct ?? null, referencePrice: plan?.reference ?? null,
      emergency: !!plan?.emergency, order, ...(previewed ? { feeEst: fee } : {}), ...(partQty != null ? { trim: true } : {}),
      ...(order.support_trading_session && order.support_trading_session !== "CORE" ? { tradingSession: order.support_trading_session } : {}) };
    recordOrderObservation(a, "prepared", eventIso());
    list.push(a); updateQuantities(t); await save();
    if (need != null) committed += need;
    await submit(t, a);
  }
  // Does an open sell order of the Owner's hold what this trade is about to
  // sell (2026-12-24, WEBULL_OWNER_ORDERS)? What Webull holds, less the other
  // tracked trades' working sells, less the Owner's open sells, has to cover
  // the sale. "open" = held by the order; "likely" = Webull refused the sale
  // today and an order that may hold it is there; "filled" = an Owner sale just
  // took them and the next scan books it. null = free, or not known: the sale
  // goes out as before. Only the side the mirror sells is checked (a spread's short
  // leg is bought back, and an open sell order does not hold that).
  let ownerReadWarned = false;
  const soldIds = (t) => isStockTrade(t) ? [t.symbol] : t.legs.filter((l) => l.side === "BUY").map((l) => contractKey(t.symbol, l));
  async function readOwnerSells(t) {
    if (!ownerSells) return null;
    const stock = isStockTrade(t);
    let r = null;
    try {
      r = await ownerSells.read({ client, ledger: L, keys: stock ? [] : soldIds(t), symbol: stock ? t.symbol : null, check,
        // Two order reads stay for the sale itself.
        room: () => quota.fits({ orderDetail: 3 }) });
    } catch (err) { if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err?.code)) throw err; }
    if (!r?.ok && !ownerReadWarned) { ownerReadWarned = true; warnOf("open orders placed by hand not read - sales sent as before"); }
    t.ownerOrdersRead = !!r?.ok;
    return r;
  }
  async function ownerOrderOn(t, qty) {
    if (!ownerSells || !snapshot || !(qty > 0)) return null;
    const stock = isStockTrade(t), ids = soldIds(t), r = await readOwnerSells(t);
    for (const id of r ? ids : []) {
      let free = Number((stock ? snapshot.equities : snapshot.options)[id]) || 0;
      for (const x of trades) {
        if (x === t || isStockTrade(x) !== stock || !(stock ? x.symbol === id : x.legs?.some((l) => l.side === "BUY" && contractKey(x.symbol, l) === id))) continue;
        for (const a of [...(x.exitAttempts || []), ...(x.stopAttempts || [])]) if (!FINAL.has(a.status) && !a.notFound) free -= Math.max(0, (Number(a.quantity) || 0) - (Number(a.filledQty) || 0));
      }
      if (r.held[id] && free - r.held[id] < qty) return "open";
      if (r.filled[id] && free < qty) return "filled";
      // An order that may hold it (ownerSellReader `unsure`), and Webull refused
      // this sale today: the order is the likely reason.
      if (r.unsure[id] && free - r.unsure[id] < qty && refusalsToday(t).length) return "likely";
    }
    return null;
  }
  // True = nothing is sent now, with the reason on the trade. It is not a
  // review: an Owner order never holds an engine's buys.
  async function heldByOwnerOrder(t, qty, { part = false } = {}) {
    const why = await ownerOrderOn(t, qty);
    if (!why) {
      if (t.ownerOrderHold) {
        t.ownerOrderHold = null; if (String(t.note || "").startsWith(OWNER_ORDER_NOTE)) t.note = null;
        if (t.saleBlocked) t.saleBlocked.untilIso = nowIso;
      }
      return false;
    }
    t.ownerOrderHold = { sinceIso: t.ownerOrderHold?.sinceIso || nowIso, lastSeenIso: nowIso, why };
    if (!part) { t.saleBlocked ||= { sinceIso: nowIso }; t.saleBlocked.untilIso = null; }
    if (saleReviewOnly(t)) { t.needsReview = false; t.reviewCode = null; }
    if (!t.needsReview) t.note = ownerOrderNote(t, why);
    return true;
  }
  // Exit orders of today that count towards a day's limit. Tries from before
  // an Owner order let go do not: the sale starts afresh.
  const exitsToday = (t) => {
    const today = etClock(nowMs).date, since = Date.parse(t.saleBlocked?.untilIso || "") || 0;
    return t.exitAttempts.filter((a) => !a.marketClosed && !a.trim && !(Date.parse(a.sentIso) < since) && (!Number.isFinite(Date.parse(a.sentIso)) || etClock(Date.parse(a.sentIso)).date === today));
  };
  // Webull said no (a 429 is its call limit, not an answer about the sale).
  const refusalsToday = (t) => exitsToday(t).filter((a) => a.status === "REJECTED" && a.brokerError && a.brokerError.status !== 429);
  function finishEntry(t, reason) {
    if (t.filledQty > 0) { t.state = "open"; t.note = reason || null; summary.filled++; updateQuantities(t); }
    else {
      const block = (t.note === SAME_STOCK_WAIT ? " A sale in this stock had not gone through at Webull." : "") + (t.lastExecutionBlock?.phase === "entry" ? ` ${t.lastExecutionBlock.reason}` : "");
      t.state = "missed"; t.note = (reason || "Entry unfilled.") + block; t.labels = [`Missed: ${t.note}`]; summary.missed++;
    }
  }
  // Scale-out (management pack, 2026-12-01; lib/engines/book.mjs
  // scaleOutCheck, Owner Settings ENGINES_SCALE_OUT): the engine record sold
  // part of an open trade (e.scale), so Webull sells the same share of what
  // it filled, once, priced off the record's own sale price with the normal
  // exit allowances. Never all of the position: the rest waits for the
  // trade's own exit. TRIM_MAX_ATTEMPTS tries, then it is left (the record
  // keeps its blended result; the label says Webull did not sell the part).
  async function trimStep(t, e) {
    const s = e.scale;
    if (!s || !(Number(s.frac) > 0) || !(t.filledQty > 0) || t.needsReview || endOfDayOnly) return;
    // Parts sold before a late buy were never bought here (coreStillHeld).
    const before = num(t.catchUp?.soldBefore) || 0, sold = num(s.qty) - before, of = num(s.of) - before;
    if (before && !(sold > 0)) return;
    // A core rebalance (2026-12-22, `why: "resize"`) can sell part of the same
    // lot again in a later month: `s.qty` and `s.frac` then count every part
    // sold so far (`s.n` of them), so each new one starts its own tries for
    // the new total.
    if (!t.trim || (num(s.n) || 1) > (t.trim.n || 1)) {
      const want = s.why === "resize" && t.filledQty === of ? sold : Math.floor(t.filledQty * (before ? sold / of : Number(s.frac)) + 1e-9);
      t.trim = { want, recordQty: num(s.qty), of: num(s.of), signalIso: s.at || null, px: num(s.px), ...(s.why ? { why: s.why } : {}), ...(num(s.n) > 1 ? { n: num(s.n), triedBefore: t.exitAttempts.filter((a) => a.trim).length } : {}) };
      if (!(want >= 1) || want >= t.filledQty) { t.trim.skip = "position too small to split"; return; }
    }
    if (t.trim.skip || t.trim.done || t.trim.gaveUp) return;
    if (t.closedQty >= t.trim.want) { t.trim.done = true; t.trim.doneIso = t.closeFillIso || nowIso; summary.trimmed = (summary.trimmed || 0) + 1; return; }
    if (await recover(t, "exit", true)) return;
    if (!canTradeFor(t, "exit") || !aligned(t)) return;
    const tries = t.exitAttempts.filter((a) => a.trim).slice(t.trim.triedBefore || 0).filter((a) => !a.marketClosed);
    const last = lastAttempt(t, "exit");
    if (last && !FINAL.has(last.status)) {
      if (cutoff.due) { await cancel(t, "exit"); return; }
      if (nowMs - Date.parse(last.sentIso) < ENTRY_DWELL_MS) return;
    }
    if (tries.length >= TRIM_MAX_ATTEMPTS) {
      if (last && !FINAL.has(last.status) && !await cancel(t, "exit")) return;
      t.trim.gaveUp = true; t.note = `${s.why === "resize" ? "Core rebalance sale" : "Scale-out"} not filled at Webull within its price allowance; the rest of the position runs to its exit.`; return;
    }
    if (cutoff.due) return;
    if (!(t.trim.px > 0)) { t.trim.skip = "no record sale price"; return; }
    // Before the resting stop comes off: an Owner order can hold these shares.
    if (!(last && !FINAL.has(last.status)) && await heldByOwnerOrder(t, t.trim.want - t.closedQty, { part: true })) return;
    // Priced off the record's sale price, not a closing mark.
    const keep = t.engineExitPrice;
    t.engineExitPrice = t.trim.px;
    let priced = null;
    try { priced = await pricePlan(t, "exit", Math.min(tries.length, 1)); } finally { t.engineExitPrice = keep; }
    if (!priced) return;
    if (last && !FINAL.has(last.status)) {
      const atTouch = last.limit <= priced.q.bid;
      if (atTouch) return;
      if (!await cancel(t, "exit")) return;
    }
    if (t.closedQty >= t.trim.want) return;
    // The resting stop comes off first; it goes back on for what is left.
    if (!await cancel(t, "stop")) return;
    if (t.closedQty >= t.trim.want || !(t.openQty > 1)) return;
    if (!aligned(t)) return;
    await place(t, "exit", priced.plan.limit, `${s.why === "resize" ? "Core rebalance" : "Scale-out"}: ${priced.plan.allowancePct}% allowance`, priced.q, priced.plan, t.trim.want - t.closedQty);
  }
  // Resting stop (2026-12-02, WEBULL_SHARE_GUARD; the Webull loss review):
  // an open engine share trade keeps a broker STOP_LOSS order for its whole
  // open count at the engine's stop price, so a fall through the stop sells
  // at Webull at once instead of at the next build or the end-of-day sweep.
  // Only while nothing else is selling the trade (an exit or a scale-out
  // takes the stop off first), only at a stop under the last price, and not
  // for core holdings or paper trials with no stop. A moved stop or count is
  // re-placed. GTC first; when Webull refuses GTC, DAY; when it refuses both,
  // the mirror stops trying for 7 days (L.stopOrders.unsupportedUntil).
  async function stopStep(t, e) {
    if (!restingStops || !isStockTrade(t) || !t.engine || !(t.openQty > 0) || t.needsReview || !canTrade || !aligned(t)) return;
    const S = (L.stopOrders ||= {});
    const list = attemptsOf(t, "stop"), w = lastAttempt(t, "stop");
    // An unacknowledged stop Webull says it never got is closed out (never
    // replayed: the next stop gets a new order ID); it is not a refusal.
    if (w && ["PREPARED", "UNKNOWN"].includes(w.status) && w.notFound) { w.status = "REJECTED"; w.notFound = false; w.notSent = true; }
    if (w && (w.lookupFailed || ["PREPARED", "UNKNOWN"].includes(w.status))) return;
    if (Date.parse(S.unsupportedUntil) > nowMs || t.stopOff) return;
    const stopPx = Math.floor(Number(e?.stopLevel) * 100 + 1e-9) / 100, last = num(e?.lastSpot) ?? num(e?.entrySpot);
    const want = !(stopPx > 0) || last == null || stopPx >= last ? null : { px: stopPx, qty: t.openQty };
    const working = w && !FINAL.has(w.status);
    if (working) {
      const left = (Number(w.quantity) || 0) - (Number(w.filledQty) || 0);
      if (want && Math.abs(Number(w.stopPrice) - want.px) < 0.005 && left === want.qty) return;
      // Moved, resized or no longer wanted: off first; a fill while
      // cancelling closes the trade.
      if (!await cancel(t, "stop") || !(t.openQty > 0) || !aligned(t)) return;
    }
    if (!want) return;
    // Nothing else may be selling this trade.
    if ([...t.entryAttempts, ...t.exitAttempts].some((a) => !FINAL.has(a.status))) return;
    const today = etClock(nowMs).date;
    if (list.filter((a) => etClock(Date.parse(a.sentIso) || 0).date === today).length >= STOP_MAX_PER_DAY) return;
    // Refused: GTC then DAY; both refused (no other order since) = not supported.
    const refused = list.filter((a) => a.status === "REJECTED" && !a.marketClosed && !a.notSent);
    const lastRef = refused.length ? refused[refused.length - 1] : null;
    // DAY after this trade's own GTC refusal; the account-wide DAY default
    // (set when a DAY stop was taken) lasts a week, then GTC is tried again.
    const accountDay = S.tif === "DAY" && nowMs - (Date.parse(S.tifSinceIso) || 0) < STOP_UNSUPPORTED_MS;
    const tif = refused.some((a) => a.tif === "GTC") || accountDay ? "DAY" : "GTC";
    if (lastRef && lastRef === w && lastRef.tif === "DAY") {
      // This trade stops trying; a second trade refused the same way within
      // the week turns stops off for every trade for 7 days.
      t.stopOff = "Webull refused both a GTC and a DAY stop order";
      const recent = (Array.isArray(S.refused) ? S.refused : []).filter((x) => nowMs - Date.parse(x.iso) < STOP_UNSUPPORTED_MS && x.tradeId !== t.tradeId);
      S.refused = [...recent, { tradeId: t.tradeId, iso: nowIso }].slice(-10);
      if (S.refused.length >= 2) { S.unsupportedUntil = new Date(nowMs + STOP_UNSUPPORTED_MS).toISOString(); S.reason = "Webull refused both a GTC and a DAY stop order on two trades"; S.sinceIso = nowIso; warnOf("resting stops refused - off for 7 days"); }
      else warnOf("resting stop refused on this trade");
      await save(); return;
    }
    // Stops come after entries and exits for Webull's call limit. A stop
    // needs its own reads (a cancel's and the new order's) plus one later
    // exit's room: repriceReads. Not 1 + READ_RESERVE: the opening pass
    // leaves exactly READ_RESERVE reads on a busy run, so that bar never
    // fit and every stop waited (2026-12-04 audit: 7 stops held all day).
    if (!quota.fits({ placeOrder: 1 + EXIT_RESERVE, orderDetail: repriceReads })) { warnOf("resting stop waiting for the Webull call limit"); return; }
    // Shares an Owner order holds can't back a stop: Webull would refuse it, and
    // two trades refused turn stops off for every engine for a week.
    if (await ownerOrderOn(t, want.qty)) { t.stopNote = "No resting stop: your own open sell order at Webull holds these shares."; return; }
    // The engine mark can be hours old: a stock already at or under its stop
    // gets no stop (Webull would refuse it or sell at once); the engine's own
    // exit sells it. Read only now, right before a placement.
    check(); const q = await quoteFn(t).catch(() => null); check();
    const bid = num(q?.bid);
    if (bid != null && bid <= want.px) { t.stopNote = `Stock at or under its stop (bid ${bid}); no resting stop, the engine exit sells it.`; return; }
    t.stopNote = null;
    const n = list.length + 1, coid = clientOrderId(t.tradeId, "stop", n, t.engine);
    const a = { phase: "stop", n, quantity: want.qty, filledQty: 0, clientOrderId: coid, stopPrice: want.px, tif, why: `Resting stop at the engine stop (${tif})`,
      sentIso: eventIso(), status: "PREPARED", filledPrice: null, filledIso: null, spot: bid ?? last, quoteSource: bid != null ? (q?.source || "live quote") : "engine record", quoteObservedIso: nowIso,
      executionPolicy: EXECUTION_POLICY, policyStage: "resting-stop", referencePrice: want.px, order: buildStopOrder(t, want.px, coid, want.qty, tif) };
    recordOrderObservation(a, "prepared", eventIso());
    list.push(a); await save();
    await submit(t, a);
    if (a.status === "SENT") { S.placed = (S.placed || 0) + 1; if (tif === "DAY" && !accountDay) { S.tif = "DAY"; S.tifSinceIso = nowIso; } }
    else if (a.status === "REJECTED") warnOf(`resting stop refused (${tif})`);
  }
  async function pricePlan(t, phase, stage, options = {}) {
    check(); const q = await quoteFn(t).catch(() => null); check();
    const list = phase === "entry" ? t.entryAttempts : t.exitAttempts;
    const plan = executionPrice(t, { phase, stage, quote: q,
      nickel: list.some(a => a.status === "REJECTED" && !a.marketClosed), ...options });
    if (!plan) {
      const decision = { phase, stage: options.emergency ? "emergency-exit" : stage, observedIso: eventIso(),
        reason: !q ? "Quote unavailable; no order sent." : "Quote or net price invalid; no order sent.",
        bid: num(q?.bid), ask: num(q?.ask), quoteSource: q?.source || "unknown" };
      t.executionDecisions ||= []; t.executionDecisions.push(decision); t.lastExecutionBlock = decision;
      t.note = `${phase === "entry" ? "Entry" : "Exit"} needs a usable quote and valid net price; no order sent.`; return null;
    }
    if (t.lastExecutionBlock?.phase === phase) t.lastExecutionBlock = null;
    return { q, plan };
  }
  try {
    // Refresh known orders before comparing holdings, including errored trades.
    await proveReviews();
    // An order whose outcome is not known holds every new buy, so it is read
    // first: behind many resting stops it waited for run after run (2027-01-02).
    for (const t of trades.slice().sort((a, b) => Number(unproven(b)) - Number(unproven(a)) || String(a.lastRefreshedIso || "").localeCompare(String(b.lastRefreshedIso || "")))) {
      let all = true;
      for (const phase of ["entry", "exit", "stop"]) for (const a of attemptsOf(t, phase).slice().reverse()) {
        // A resting stop that is working is read at most every 10 minutes
        // (Webull's call limit); a fill shows sooner as an in-flight
        // holdings gap on that one symbol until the read.
        if (phase === "stop" && !FINAL.has(a.status) && a.status === "SENT" && !a.lookupFailed && nowMs - (Date.parse(a.lastEvidenceCheckIso) || 0) < STOP_READ_EVERY_MS) continue;
        if (!await refresh(t, phase, a, true)) all = false;
      }
      if (all) t.lastRefreshedIso = nowIso; else unread.add(t.tradeId);
    }
    for (const t of trades) await proveLegs(t);
    // Before the position check: it would read a split option's old strikes
    // as flat and settle the trade while Webull still holds the adjusted one.
    for (const t of trades) markSplit(t);
    await proveReviews();
    await positions();
    await settleReviews();
    // Webull's contract list for every option trade about to send its first
    // entry order, in one lookup (lib/webull-contracts.mjs).
    if (contractCheck && canTrade) await contractCheck.prefetch(trades.filter((t) => t.state === "entering" && !t.entryAttempts.length && !t.contractCheck && !isStockTrade(t) && t.entrySource !== "manual"));
    const ordered = trades.slice().sort((a, b) => Number(!!b.openQty) - Number(!!a.openQty) || String(a.lastProcessedIso || "").localeCompare(String(b.lastProcessedIso || "")));
    for (const t of ordered) {
      check();
      if (!t.legs?.length && !isStockTrade(t) || ["skipped", "settled"].includes(t.state)) continue;
      // The engines' record could not be read this run: their trades are held
      // as they are (orders were still polled above), never read as "missing".
      if (enginesUnavailable && t.engine && !engine.has(t.tradeId)) { summary.note ||= "Engine record unavailable; engine trades held this run."; continue; }
      if (t.state === "missed") {
        const eng = engine.get(t.tradeId);
        if (cutoff.due && entryStillOpen(t) && eng && !eng.closed && !t.filledQty && !t.needsReview && !t.cashHold && t.contractCheck?.ok !== false && t.entrySource !== "manual" && !triesNow(t).some(a => a.policyStage === "eod-entry")) t.state = "entering";
        else continue;
      }
      if (!Number.isInteger(t.requestedQty) || t.requestedQty < 1 || t.filledQty > t.requestedQty || t.closedQty + (t.settledQty || 0) > t.filledQty) { attention(t, "Invalid position quantity; check Webull."); continue; }
      const eng = engine.get(t.tradeId), expiry = isStockTrade(t) ? NO_EXPIRY : expiryControl(t, nowMs);
      // Midday options (2026-12-22, ENGINES_OPTION_MIDDAY): an engine option
      // trade marked `middayExit` starts its expiry close at the 12:00 ET run
      // on that day, like its record; a day late, it closes at once.
      if (expiry.due && expiry.known && eng?.e?.middayExit === true && etClock(nowMs).date === expiry.closeDate && optionMorning(nowMs)) expiry.due = false;
      // Flagged for a stock split (markSplit, before the position check): no
      // order of any kind until it is checked by hand.
      if (splitHeld.has(t.tradeId)) { t.lastProcessedIso = nowIso; continue; }
      if (t.engine && !t.setup && eng?.e?.setup) t.setup = String(eng.e.setup);
      t.expiryControl = expiry; t.lastProcessedIso = nowIso;
      if (t.filledQty > 0 && t.fillPrice == null && (!t.needsReview || t.reviewCode === "FILL_PRICE_UNCONFIRMED")) attention(t, "Confirmed contracts have no execution price; P&L remains unknown.", "FILL_PRICE_UNCONFIRMED");
      if (canTradeAny && !aligned(t)) {
        // A holdings mismatch must not leave a known working order capable
        // of adding exposure while replacement orders are blocked.
        for (const phase of ["entry", "exit"]) {
          const a = lastAttempt(t, phase);
          if (a && !FINAL.has(a.status)) await cancel(t, phase);
        }
      }
      // An absent engine row alone is insufficient evidence to liquidate.
      if (!eng && t.openQty > 0) attention(t, "Trade missing from engine record; broker exposure retained for review.", "RECORD_MISSING");
      if (!eng && t.state === "entering" && !expiry.due) {
        const pending = lastAttempt(t, "entry");
        if (pending && !FINAL.has(pending.status) && (!canTradeAny || !await cancel(t, "entry"))) continue;
        if (t.filledQty) { t.state = "open"; attention(t, "Trade missing from engine record; broker exposure retained for review.", "RECORD_MISSING"); }
        else finishEntry(t, "Trade missing from engine record; remaining entry abandoned.");
        continue;
      }
      const closing = !!eng?.closed || expiry.due || t.state === "exiting";
      if (!expiry.known) attention(t, "Expiry calendar unavailable; new entry blocked, review closing exposure.");
      if (eng?.closed && t.engineExitIso == null) {
        t.engineExitIso = eng.e.exitDate || nowIso; t.engineCloseReason = eng.e.status;
        // A share trade's record result is net of its 0.1% costs, so the
        // stock's own closing price (exitMid) is the true reference to sell at.
        t.engineExitPrice = r2(isStockTrade(t) && num(eng.e.exitMid) > 0 ? num(eng.e.exitMid) : markPrice(eng.e)); t.enginePnlPct = r1(num(eng.e.optionPnlPct));
      }
      if (expiry.due && !eng?.closed) { t.mirrorCloseReason = "expiry-control"; t.mirrorCloseIso ||= nowIso; }
      if (await recover(t, "entry", closing)) continue;
      if (t.state === "entering" || (!FINAL.has(lastAttempt(t, "entry")?.status) && lastAttempt(t, "entry"))) {
        const a = lastAttempt(t, "entry");
        // The session ended with nothing working. An entry made outside the
        // regular session (the after-close run) keeps its order alive until
        // the next regular close, so it is not finished here.
        if (!session && cutoff.known && cutoff.minute >= cutoff.closeMinute && (!a || FINAL.has(a.status)) && !extendedEntryOpen(t, nowMs)) {
          finishEntry(t, t.filledQty ? "Partially filled; session ended." : missNote(t, "Session ended without a confirmed entry fill."));
          continue;
        }
        if (t.filledQty === t.requestedQty || closing) {
          if (a && !FINAL.has(a.status) && (!canTradeFor(t, "exit") || !await cancel(t, "entry"))) continue;
          finishEntry(t, !closing || t.filledQty >= t.requestedQty ? null
          : t.entryAttempts.length ? "Remaining entry cancelled for close/expiry."
          : `engine closed the pick before an order was sent${t.note === WAIT_NOTE ? " (orders were paused by the broker holdings check)" : ""}`);
        }
        else if (canTradeFor(t, "entry") && aligned(t) && !t.needsReview) {
          if (t.entrySource === "manual" || t.manualEntryExpected) continue;
          if (!entryStillOpen(t)) {
            if (a && !FINAL.has(a.status) && !await cancel(t, "entry")) continue;
            finishEntry(t, missNote(t, "Entry session ended; no automatic next-day entry.")); continue;
          }
          if (endOfDayOnly && !cutoff.due) continue;
          const rejects = triesNow(t).filter((x) => x.status === "REJECTED" && !x.marketClosed).length;
          if (rejects >= 3) { attention(t, "Repeated entry rejection; review in Webull."); continue; }
          const normal = triesNow(t).filter(x => !x.marketClosed && x.policyStage !== "eod-entry");
          const eodAttempt = triesNow(t).find(x => x.policyStage === "eod-entry");
          const stage = cutoff.due ? "eod-entry" : normal.length;
          // The final working order remains live. Polling it is not a new try.
          if (eodAttempt || stage !== "eod-entry" && normal.length >= ENTRY_MAX_ATTEMPTS) {
            if (a && !FINAL.has(a.status)) continue;
            finishEntry(t, t.filledQty ? "Partially filled; remainder unfilled." : "Entry allowance exhausted; awaiting the capped end-of-day attempt."); continue;
          }
          if (a && !FINAL.has(a.status) && !cutoff.due && nowMs - Date.parse(a.sentIso) < ENTRY_DWELL_MS) continue;
          // Webull's call limit (2026-11-23): no room for this entry (or for a
          // re-price, which cancels first) this run, so the working order, if
          // any, keeps working and the rest waits for the next run.
          if (!quota.fits(a && !FINAL.has(a.status) ? repriceNeed() : entryNeed())) { quotaWait(t); continue; }
          // Contract check before the first entry order (WEBULL_CONTRACT_CHECK):
          // a contract Webull does not list as tradable gets no order. An
          // unreadable list sends the order as before.
          if (contractCheck && !t.entryAttempts.length && !t.contractCheck && !isStockTrade(t)) {
            check(); const v = await contractCheck.check(t); check();
            if (v?.ok === false) {
              t.contractCheck = v; dataOf(`not tradable at Webull - ${v.reason}`);
              finishEntry(t, `${NOT_TRADABLE_PREFIX}: ${v.reason}; no order sent.`); await save(); continue;
            }
            if (v?.ok === true) { t.contractCheck = v; dataOf(v.ppind === false ? "contract checked - standard price step" : "contract checked"); }
            else warnOf(`${v?.reason === "contract list unconfirmed" ? "contract list unconfirmed" : "contract list unavailable"} - contract not checked`);
          }
          const priced = await pricePlan(t, "entry", stage);
          if (!priced) continue;
          if (a && !FINAL.has(a.status)) {
            const atTouch = priced.plan.buying ? a.limit >= priced.q.ask : a.limit <= priced.q.bid;
            if (atTouch && stage !== "eod-entry") continue;
            if (!await cancel(t, "entry") || !aligned(t) || t.filledQty === t.requestedQty) { if (t.filledQty === t.requestedQty) finishEntry(t); continue; }
          }
          await place(t, "entry", priced.plan.limit, stage === "eod-entry" ? "End-of-day entry: 5% ceiling" : `Entry: ${priced.plan.allowancePct}% allowance`, priced.q, priced.plan);
          continue;
        } else {
          if (canTradeAny && !aligned(t) && !t.needsReview && !t.entryAttempts.length) t.note = WAIT_NOTE;
          continue;
        }
      }
      if (t.filledQty > 0 && t.closedQty === t.filledQty) {
        if (t.state !== "closed") summary.closed++;
        // Closed at Webull by its resting stop before the engine closed it.
        const stopFill = !t.engineExitIso && (t.stopAttempts || []).find((a) => a.filledQty > 0);
        if (stopFill) { t.mirrorCloseReason ||= "resting-stop"; t.mirrorCloseIso ||= stopFill.filledIso || nowIso; }
        t.state = "closed";
        if ((t.fillPrice == null || t.closeFillPrice == null) && !t.needsReview) attention(t, "Confirmed closing contracts have no complete execution price; P&L remains unknown.", "FILL_PRICE_UNCONFIRMED");
        t.paperPnlPct = paperPnlPct(t); continue;
      }
      if (!t.openQty) continue;
      if (expiry.expired) { t.state = "settlement-pending"; attention(t, "Expired exposure requires broker settlement/assignment review."); continue; }
      if (t.flatSinceIso || !closing) {
        if (t.state !== "settlement-pending") t.state = "open";
        if (!t.flatSinceIso && t.state === "open" && t.engine && eng?.e?.scale && !eng.closed) await trimStep(t, eng.e);
        if (!t.flatSinceIso && t.state === "open" && t.engine && eng && !eng.closed) await stopStep(t, eng.e);
        continue;
      }
      t.state = "exiting";
      if (await recover(t, "exit", true)) continue;
      if (!canTradeFor(t, "exit")) continue;
      // The holdings don't add up: an old order of the Owner's may have filled
      // since it was read. Read by its
      // ID here, it is in their record for the next run.
      if (!aligned(t)) { if (snapshotsHealthy) await readOwnerSells(t); continue; }
      if (endOfDayOnly && !cutoff.due) continue;
      // A sale is due and none is working: does an Owner order hold it? Asked
      // before the resting stop comes off and before the day's limits.
      const workingExit = lastAttempt(t, "exit"), noneWorking = !workingExit || FINAL.has(workingExit.status);
      if (noneWorking && await heldByOwnerOrder(t, t.openQty)) { if (["open", "likely"].includes(t.ownerOrderHold.why)) summary.heldByOwnerOrder = (summary.heldByOwnerOrder || 0) + 1; continue; }
      const refused = ownerSells && noneWorking ? refusalsToday(t).length : 0;
      if (refused >= SALE_REFUSALS_PER_DAY - (cutoff.due ? 0 : 1)) {
        if (!t.needsReview || SALE_REVIEWS.includes(t.reviewCode)) attention(t, `Webull refused this sale ${refused} times today. ${t.ownerOrdersRead ? "No open order of yours holds it." : "Your open orders could not be read, so check for one that covers it."} ${cutoff.due || refused >= SALE_REFUSALS_PER_DAY ? "The site tries again next session." : "The site tries once more just before the close."}${brokerSaid(t)}`, "SALE_REFUSED");
        continue;
      }
      const attemptsToday = exitsToday(t).length;
      if (attemptsToday >= EXIT_MAX_ATTEMPTS && !cutoff.due) {
        // Keep the last DAY limit working and keep polling fills. A new
        // session restores the retry budget so expiry controls don't give up
        // permanently after one illiquid hour.
        // Another kind of review already on the trade stays: it is not only
        // about this sale. Webull's last answer goes in the Owner's note.
        if (!t.needsReview || SALE_REVIEWS.includes(t.reviewCode)) attention(t, `${EXIT_TRIES_NOTE} Last DAY order remains monitored.${brokerSaid(t)}`, "EXIT_TRIES_USED");
        continue;
      }
      const pendingExit = lastAttempt(t, "exit");
      if (pendingExit && !FINAL.has(pendingExit.status) && (pendingExit.emergency || nowMs - Date.parse(pendingExit.sentIso) < ENTRY_DWELL_MS && !cutoff.due)) continue;
      const normalExits = t.exitAttempts.filter(a => !a.marketClosed && !a.emergency && !a.trim);
      // The exit chase (WEBULL_EXIT_CHASE): past the 2% and 4% steps the
      // exit keeps stepping on the live quote (mid, then the touch, re-placed
      // at the touch while it moves) instead of waiting for the end-of-day
      // sweep. Off: the 4% order is the last until the end-of-day sweep.
      const stage = Math.min(normalExits.length, exitChase ? EXIT_CHASE_LAST : 1);
      const priced = await pricePlan(t, "exit", stage, { emergency: cutoff.due, expiry: expiry.due && !cutoff.due, chase: exitChase });
      if (!priced) continue;
      if (pendingExit && !FINAL.has(pendingExit.status) && !cutoff.due && !expiry.due) {
        const atTouch = priced.plan.buying ? pendingExit.limit >= priced.q.ask : pendingExit.limit <= priced.q.bid;
        // The chase keeps its last order working instead of reaching the
        // 12-a-day review.
        if (atTouch || !exitChase && normalExits.length >= 2 || exitChase && attemptsToday >= EXIT_MAX_ATTEMPTS - 1) continue;
      }
      // No positive price (a zero bid): keep any working order rather than
      // cancel it for an order that cannot be sent.
      if (!(priced.plan.limit > 0) && pendingExit && !FINAL.has(pendingExit.status)) continue;
      if (!await cancel(t, "exit")) continue;
      // A resting stop is cancelled before any exit order, so the two can
      // never both sell (a stop that fills while cancelling closes the trade).
      if (!await cancel(t, "stop")) continue;
      if (!t.openQty) {
        t.state = "closed";
        if ((t.fillPrice == null || t.closeFillPrice == null) && !t.needsReview) attention(t, "Confirmed closing contracts have no complete execution price; P&L remains unknown.", "FILL_PRICE_UNCONFIRMED");
        t.paperPnlPct = paperPnlPct(t); summary.closed++; continue;
      }
      if (!aligned(t)) continue;
      await place(t, "exit", priced.plan.limit, cutoff.due ? "Emergency end-of-day exit: price allowance removed" : expiry.due ? "Expiry control: executable quote" : priced.plan.chase ? `Exit chase: ${priced.plan.chase === "mid" ? "the quote's mid" : "the touch"}` : `Exit: ${priced.plan.allowancePct}% allowance`, priced.q, priced.plan);
    }
    processingComplete = true;
  } catch (err) {
    if (err.code !== "RUN_BUDGET") throw err;
    summary.note = err.quota ? "Webull call limit reached; remaining reconciliation continues next run." : "Time budget reached; remaining reconciliation continues next run.";
    // One copy of the alert, so a second stopped run in a row still counts as
    // a single "incomplete" alert and the window keeps following up.
    L.reconciliation = { ...L.reconciliation, status: "incomplete", alerts: [...new Set([...(L.reconciliation?.alerts || []), "Reconciliation incomplete; a build follow-up or manual reconciliation is needed."])] };
  }
  // The Owner's order has filled for more than the site's part: the holdings
  // check holds the trade (reconcilePositions), and lowering an order is no
  // help. A sale that is due says so, also when the fill was read before the
  // sale was ever asked about (2026-12-28).
  const soldByOwner = (t) => !!owner && !!L.reconciliation?.ownerAlerts?.some((x) => x.startsWith(`${t.symbol}: an Owner order`)) && !!L.reconciliation.blockedTradeIds?.includes(t.tradeId) &&
    (isStockTrade(t) ? Number(owner.equities?.[t.symbol]) < 0 : t.legs.some((l) => l.side === "BUY" && Number(owner.options?.[contractKey(t.symbol, l)]) < 0));
  for (const t of trades) if (ownerSells && t.state === "exiting" && t.openQty > 0 && !t.ownerOrderHold && t.exitAttempts.every((a) => FINAL.has(a.status)) && soldByOwner(t)) {
    t.ownerOrderHold = { sinceIso: nowIso, lastSeenIso: nowIso, why: "sold" };
    t.saleBlocked ||= { sinceIso: nowIso }; t.saleBlocked.untilIso = null;
  }
  if (endOfDayOnly && cutoff.known && cutoff.open && !session && cutoff.minute >= cutoff.closeMinute) for (const t of trades) {
    if (t.needsReview && !["EOD_ORDER_UNCONFIRMED", ...SALE_REVIEWS].includes(t.reviewCode)) continue;
    // A sale an Owner order holds keeps its own reason and is no review.
    if (t.openQty > 0 && (t.engineExitIso || t.mirrorCloseReason) && !t.ownerOrderHold) attention(t, `Session ended with a signaled exit still unfilled; broker exposure remains open.${ownerSells && refusalsToday(t).length ? brokerSaid(t) : ""}`, "EOD_EXIT_UNFILLED");
    if ([...t.entryAttempts, ...t.exitAttempts].some(a => !FINAL.has(a.status))) attention(t, "Session ended with an order outcome unconfirmed; inspect Webull.", "EOD_ORDER_UNCONFIRMED");
  }
  // Sales an Owner order holds go to the Owner's own alerts (My trades), apart
  // from the account's. A hold ends with its sale, or when none is due any more.
  for (const t of trades) if (t.ownerOrderHold && (!(t.openQty > 0) || !ownerSells || t.state === "open" && !(t.trim && !t.trim.done && !t.trim.gaveUp && !t.trim.skip))) {
    t.ownerOrderHold = null; if (String(t.note || "").startsWith(OWNER_ORDER_NOTE)) t.note = null;
  }
  for (const t of trades) if (t.ownerOrderHold && soldByOwner(t)) {
    t.ownerOrderHold.why = "sold"; if (!t.needsReview) t.note = ownerOrderNote(t, "sold");
  }
  const ownerHeldSales = trades.filter((t) => t.ownerOrderHold).map((t) => `${t.symbol}: ${ownerOrderNote(t, t.ownerOrderHold.why)}`);
  if (ownerHeldSales.length && L.reconciliation) L.reconciliation = { ...L.reconciliation, ownerAlerts: [...new Set([...(L.reconciliation.ownerAlerts || []), ...ownerHeldSales])] };
  const review = trades.filter((t) => t.needsReview).map((t) => `${t.symbol}: ${t.note}`);
  const baseAlerts = new Set(L.reconciliation?.alerts || []);
  // Kinds of review for the public workflow log: a fixed label and the source
  // (Top Picks or an engine), never a ticker, order ID or account detail.
  const kinds = trades.filter((t) => t.needsReview).map((t) => ({ kind: (REVIEW_KIND_LABELS[t.reviewCode] || "trade needs a check") + (checkReview(t) && reviewWhy.has(t.tradeId) ? `: ${reviewWhy.get(t.tradeId)}` : ""), source: sourceName(t.engine) }));
  // An unacknowledged order the call limit held back from its replay, or one
  // a stopped run never reached, is not a fault yet: the next run replays it
  // (the follow-up keeps going).
  const replayNext = (t, a) => a.notFound && a.order && (quotaHeld.has(t.tradeId) || !processingComplete && !recoverSeen.has(t.tradeId));
  for (const t of trades) if ([...t.entryAttempts, ...t.exitAttempts, ...(t.stopAttempts || [])].some((a) => a.lookupFailed || ["UNKNOWN", "PREPARED"].includes(a.status) && !replayNext(t, a))) {
    review.push(`${t.symbol}: order acknowledgment/status unverified; entries paused.`);
    kinds.push({ kind: "order status unverified", source: sourceName(t.engine) });
  }
  if (review.length) L.reconciliation = { ...L.reconciliation, status: "attention", alerts: [...new Set([...(L.reconciliation?.alerts || []), ...review])] };
  if (baseAlerts.size) kinds.push(...[...baseAlerts].filter((a) => !review.includes(a)).map(() => ({ kind: "account holdings check", source: null })));
  summary.alerts = L.reconciliation?.alerts?.length || 0;
  // Owner alerts (lib/webull-reconciliation.mjs): a count only. The summary
  // reaches a public workflow log, so nothing about what the Owner holds.
  if (L.reconciliation?.ownerAlerts?.length) summary.ownerAlerts = L.reconciliation.ownerAlerts.length;
  summary.reviewKinds = kinds.length ? countReviewKinds(kinds) : null;
  // Webull calls this run by endpoint (counts only, for the workflow log).
  const callsUsed = quota.used();
  if (Object.keys(callsUsed).length) summary.webullCalls = callsUsed;
  // A stuck sale alone (saleReviewOnly) stays an alert, but the window keeps
  // following up on the other stocks' orders.
  const stuckSale = (t) => saleHold && saleReviewOnly(t);
  // So does a mark that passed its first look: the second one comes with the
  // next run of the window (settleReviews).
  const secondLook = (t) => reviewWaits.has(t.tradeId) && t.needsReview && t.reviewOkSinceIso != null;
  const onlyStuckSales = !baseAlerts.size && kinds.length > 0 && kinds.length === trades.filter((t) => stuckSale(t) || secondLook(t)).length;
  summary.followUpNeeded = !!(canTradeAny && (!summary.alerts || onlyStuckSales || L.reconciliation?.status === "incomplete" && summary.alerts === 1) && trades.some((t) => secondLook(t) || !stuckSale(t) && !t.ownerOrderHold && t.note !== SAME_STOCK_WAIT && (
    [...t.entryAttempts, ...t.exitAttempts].some((a) => !FINAL.has(a.status)) ||
    (t.state === "entering" && t.filledQty < t.requestedQty) || (t.state === "exiting" && t.openQty > 0))));
  // Why the window is still pending, in fixed words (2026-11-19). A limit
  // order still working inside its 2% / 4% allowance is the normal state of
  // the price ladder: it stays live until it fills or the end-of-day window
  // gives it the 5% ceiling, so it is named apart from a real fault.
  if (summary.followUpNeeded) {
    const pk = {};
    const add = (k) => { pk[k] = (pk[k] || 0) + 1; };
    for (const t of trades) {
      if (secondLook(t)) { add("marked trade waiting for its second look"); continue; }
      if (t.ownerOrderHold) continue;
      const working = (list) => list.some((a) => !FINAL.has(a.status) && !["PREPARED", "UNKNOWN", "CANCEL_FAILED"].includes(a.status) && !a.lookupFailed);
      if (t.state === "entering" && working(t.entryAttempts)) add("entry order working inside its price allowance");
      else if (t.state === "exiting" && working(t.exitAttempts)) add("exit order working");
      else if (t.state === "open" && working(t.exitAttempts)) add("trim order working");
      else if ([...t.entryAttempts, ...t.exitAttempts].some((a) => !FINAL.has(a.status))) add("order not yet confirmed");
      else if (t.state === "entering" && t.filledQty < t.requestedQty) add(quotaHeld.has(t.tradeId) ? "entry waiting for the Webull call limit" : t.entryAttempts.length ? "entry waiting to re-price" : "entry waiting for a usable quote");
      else if (t.state === "exiting" && t.openQty > 0) add("exit waiting to re-price");
    }
    summary.pendingKinds = Object.keys(pk).length ? pk : null;
  }
  if (cutoff.due && canTrade && processingComplete && snapshotsHealthy && endOfDayWindow(eventMs()).due) L.lastEndOfDayDeadlineIso = eventIso();
  const observedDeadline = Date.parse(L.lastEndOfDayDeadlineIso);
  summary.endOfDayDeadlineObserved = Number.isFinite(observedDeadline) && etClock(observedDeadline).date === etClock(nowMs).date && endOfDayWindow(observedDeadline).due;
  if (endOfDayOnly && cutoff.known && cutoff.open && !session && cutoff.minute >= cutoff.closeMinute) {
    L.lastEndOfDayAudit = { checkedAtIso: nowIso, deadlineObserved: summary.endOfDayDeadlineObserved, incomplete: !processingComplete || !snapshotsHealthy,
      unresolvedExits: trades.filter(t => t.openQty > 0 && (t.engineExitIso || t.mirrorCloseReason)).length,
      unconfirmedOrders: trades.reduce((n, t) => n + [...t.entryAttempts, ...t.exitAttempts].filter(a => !FINAL.has(a.status) || a.lookupFailed).length, 0) };
  }
  // Per-engine sizing reads the account value from the ledger: one balance
  // read when this run made none and the saved value is over 12 hours old.
  if (sz.nav?.on && !accountRead && typeof client.balance === "function" && !(eventMs() - Date.parse(L.account?.asOf) < 12 * 3600000) && quota.fits({ balance: 1 })) {
    try { check(); saveAccount(await client.balance(accountId)); }
    catch (err) {
      if (["RUN_BUDGET", "LEASE_EXPIRED"].includes(err.code)) throw err;
      warnOf("account value read failed - sizing kept on the last one");
    }
  }
  L.engineSnapshotIso = acc.builtAtIso ?? null;
  L.lastRunIso = nowIso; L.runs = [{ ...summary, session, ...(session ? {} : { tradingSession: tradingSessionAt(nowMs).id, extended: extMode }) }, ...L.runs].slice(0, RUNS_KEPT);
  await save();
  // marks: Webull's own prices this run, for the Owner's record (an option
  // held to its expiry, lib/owner-trades.mjs noteOwnerExpiries).
  return { ledger: L, summary: { ...summary, session }, log, marks };
}

// --- Rows for "Your fills vs the record" ---------------------------------------

// "BUY 2026-12-18 150 CALL" per leg, or "120 shares" for a share trade.
export function positionText(t) {
  if (isStockTrade(t)) return `${t.requestedQty ?? "?"} shares`;
  return (t.legs || []).map((l) => `${l.side} ${l.expiry} ${l.strike} ${l.type}`).join(" / ");
}

const ET_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "2-digit", day: "2-digit", year: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function etStamp(iso) {
  const d = new Date(iso);
  return iso && !Number.isNaN(d.getTime()) ? ET_TIME.format(d).replace(",", "") : "";
}

// Ledger trades -> rows in the picks-fills shape (lib/track-record-fills.mjs
// FILL_COLUMNS), account "Webull paper". Trades still waiting on their first
// order are left out.
export function ledgerToFillRows(ledger) {
  const rows = [];
  for (const t of Object.values(ledger?.trades || {})) {
    if (t.state === "entering" && !t.entryAttempts?.length) continue;
    const missed = t.state === "missed" || t.state === "skipped";
    const filledQty = t.filledQty ?? (t.fillPrice != null ? 1 : 0);
    const closedQty = t.closedQty ?? (t.closeFillPrice != null ? 1 : 0);
    const entryA = (t.entryAttempts || []).filter((a) => a.status !== "REJECTED" && (t.entrySource !== "manual" || a.source === "manual"));
    const exitA = [...(t.exitAttempts || []), ...(t.stopAttempts || [])];
    const fb = feeBreakdown(t);
    const row = {
      trade_id: t.tradeId,
      // `engine` is the engine's id, empty for Top Picks (what the page
      // filters on); `made_by` is the same fact as a name, never empty.
      engine: t.engine || "",
      made_by: sourceName(t.engine),
      setup: t.setup || "",
      source: "webull-paper",
      account: t.entrySource === "manual" ? `${ACCOUNT_LABEL} (manual entry)` : ACCOUNT_LABEL,
      symbol: t.symbol,
      side: t.side,
      structure: t.structure,
      legs: positionText(t),
      qty: filledQty || t.requestedQty || 1,
      requested_qty: t.requestedQty ?? 1,
      fill_outcome: fillOutcome(t),
      instrument: isStockTrade(t) ? "stock" : "option",
      mingstreet_run_time_et: etStamp(t.engineEntryIso),
      mingstreet_entry_mid: t.engineEntryPrice,
      order_sent_time_et: t.entrySource === "manual" ? "" : etStamp(entryA[0]?.sentIso),
      stock_price_at_order: entryA[0]?.spot ?? null,
      bid_at_order: entryA[0]?.bid ?? null,
      ask_at_order: entryA[0]?.ask ?? null,
      order_type: t.entrySource === "manual" ? entryA[0]?.order?.order_type || "unknown" : "LIMIT",
      limit_steps: entryA.length || null,
      fill_price: t.fillPrice,
      fill_time_et: etStamp(t.fillIso),
      skipped: missed ? "yes" : "",
      skip_reason: missed ? (t.note || "") : "",
      close_reason_feed: t.engineCloseReason || "",
      feed_exit_pnl_pct: t.enginePnlPct,
      close_order_time_et: etStamp(exitA[0]?.sentIso),
      bid_at_close: exitA[0]?.bid ?? null,
      ask_at_close: exitA[0]?.ask ?? null,
      close_fill_price: closedQty === filledQty && filledQty > 0 ? t.closeFillPrice : null,
      close_fill_time_et: etStamp(t.closeFillIso),
      fees: t.fees ?? null,
      // Real fees from Webull's order records vs the order previews' estimate
      // (2026-11-19, lib/webull-fees.mjs). `fees` above uses real where known.
      fees_actual: fb.actual, fees_estimated: fb.estimated, fee_basis: fb.basis || "",
      webull_contract_check: t.contractCheck ? (t.contractCheck.ok === false ? `not tradable: ${t.contractCheck.reason}` : t.contractCheck.ppind === false ? "listed; standard price step" : "listed") : "",
      close_trigger: exitA.length ? exitA[exitA.length - 1].why || "" : "",
      notes: [...new Set([...(t.labels || []), t.note, `state: ${t.state}`].filter(Boolean))].join("; "),
      execution_decisions_json: JSON.stringify(t.executionDecisions || []),
      entry_source: t.entrySource || "automatic", entry_price_difference_pct: diffPct(t.fillPrice, t.engineEntryPrice),
      automatic_entry_outcome: t.automaticEntryOutcome || "", automatic_entry_attempt_count: t.automaticEntryAttemptCount ?? entryA.length,
      entry_end_of_day: !!t.entryEndOfDayUsed, emergency_exit_used: !!t.emergencyExitUsed,
      emergency_exit_filled: !!t.emergencyExitFilled, exit_price_difference_pct: t.exitDiffPct,
      exit_slippage_pct: t.exitDiffPct == null ? null : isCredit(t.structure) ? t.exitDiffPct : -t.exitDiffPct,
    };
    row.your_pnl_pct = saleWasBlocked(t) ? null : fillPnlPct(row);
    row.entry_slippage_pct = t.entrySource === "manual" ? null : entrySlippagePct(row);
    rows.push(row);
  }
  rows.sort((a, b) => String(b.mingstreet_run_time_et).localeCompare(String(a.mingstreet_run_time_et)));
  return rows;
}

// Ledger -> one compact object per mirrored trade for the Track Record's
// "Webull test" view (Owner-only GET). Everything the panels need, nothing
// about the account itself.
export function ledgerToTestTrades(ledger) {
  const out = [];
  for (const t of Object.values(ledger?.trades || {})) {
    const entryA = (t.entryAttempts || []).filter((a) => a.status !== "REJECTED" && (t.entrySource !== "manual" || a.source === "manual"));
    const exitA = [...(t.exitAttempts || []), ...(t.stopAttempts || [])].filter((a) => a.status !== "REJECTED");
    const filledEntry = entryA.find((a) => a.status === "FILLED") || null;
    const filledExit = exitA.find((a) => a.status === "FILLED") || null;
    const fb = feeBreakdown(t);
    out.push({
      tradeId: t.tradeId, engine: t.engine || null, setup: t.setup || null, madeBy: sourceName(t.engine), symbol: t.symbol, side: t.side, structure: t.structure, state: t.state,
      sharedContract: t.sharedContract || null, sharedWith: t.sharedWith || null,
      entrySource: t.entrySource || "automatic",
      automaticEntryOutcome: t.automaticEntryOutcome || null, automaticEntryAttemptCount: t.automaticEntryAttemptCount ?? entryA.length,
      executionPolicy: t.executionPolicy || "legacy", entryEndOfDayUsed: !!t.entryEndOfDayUsed,
      emergencyExitUsed: !!t.emergencyExitUsed, emergencyExitFilled: !!t.emergencyExitFilled,
      instrument: isStockTrade(t) ? "stock" : "option", fillOutcome: fillOutcome(t),
      qtyBasis: t.qtyBasis || "one", recordQty: t.recordQty ?? null, riskPerContract: t.riskPerContract ?? null, stockRange: t.stockRange ?? null,
      requestedQty: t.requestedQty ?? 1, filledQty: t.filledQty ?? (t.fillPrice != null ? 1 : 0),
      closedQty: t.closedQty ?? (t.closeFillPrice != null ? 1 : 0), openQty: t.openQty ?? null,
      needsReview: !!t.needsReview, expiryControl: t.expiryControl ?? null, mirrorCloseReason: t.mirrorCloseReason ?? null,
      legs: positionText(t),
      engineEntryPrice: t.engineEntryPrice, engineEntryIso: t.engineEntryIso,
      entrySentIso: t.entrySource === "manual" ? null : entryA[0]?.sentIso || null,
      manualEntrySentIso: t.entrySource === "manual" ? entryA[0]?.sentIso || null : null,
      entryTries: t.entrySource === "manual" ? 0 : entryA.length,
      entryHow: t.entrySource !== "manual" && filledEntry ? (filledEntry.n === entryA[0]?.n ? "first" : "reprice") : null,
      entryBid: entryA[0]?.bid ?? null, entryAsk: entryA[0]?.ask ?? null, entrySpot: entryA[0]?.spot ?? null,
      fillPrice: t.fillPrice, fillIso: t.fillIso, entryDiffPct: t.entryDiffPct,
      engineExitPrice: t.engineExitPrice, engineExitIso: t.engineExitIso,
      engineCloseReason: t.engineCloseReason, enginePnlPct: t.enginePnlPct,
      exitSentIso: exitA[0]?.sentIso || null, exitTries: exitA.length,
      exitBid: exitA[0]?.bid ?? null, exitAsk: exitA[0]?.ask ?? null,
      closeFillPrice: t.closeFillPrice, closeFillIso: t.closeFillIso, exitDiffPct: t.exitDiffPct,
      exitHow: filledExit?.why || null,
      paperPnlPct: t.paperPnlPct, fees: t.fees ?? null,
      feesActual: fb.actual, feesEstimated: fb.estimated, feeBasis: fb.basis,
      contractCheck: t.contractCheck ? { ok: t.contractCheck.ok, reason: t.contractCheck.reason ?? null, ppind: t.contractCheck.ppind ?? null, checkedIso: t.contractCheck.checkedIso ?? null } : null,
      labels: t.labels || [], note: t.note || null, ...(saleWasBlocked(t) ? { saleBlocked: true } : {}), ...(t.ownerOrderHold ? { saleWaits: true } : {}), ...(t.needsReview && t.reviewCode === "SALE_REFUSED" ? { saleRefused: true } : {}),
      decisions: (t.executionDecisions || []).map(d => ({ phase: d.phase, stage: d.stage, observedIso: d.observedIso, reason: d.reason, bid: d.bid, ask: d.ask, quoteSource: d.quoteSource })),
      attempts: [...(t.entryAttempts || []), ...(t.exitAttempts || []), ...(t.stopAttempts || [])].map(a => ({ phase: a.phase, n: a.n, orderPrefix: orderIdPrefix(a.clientOrderId),
        source: a.source || "automatic", stage: a.policyStage || "legacy", sentIso: a.sentIso, status: a.status,
        quantity: a.quantity, filledQty: a.filledQty, limit: a.limit, filledPrice: a.filledPrice ?? null, filledIso: a.filledIso ?? null,
        bid: a.bid ?? null, ask: a.ask ?? null, allowancePct: a.allowancePct ?? null, referencePrice: a.referencePrice ?? null,
        cancelRequestedIso: a.cancelRequestedIso ?? null, lastCancelRequestedIso: a.lastCancelRequestedIso ?? null, quoteSource: a.quoteSource || "unknown",
        quoteObservedIso: a.quoteObservedIso ?? null, quoteTimestampIso: a.quoteTimestampIso ?? null, emergency: !!a.emergency,
        ...(a.brokerError ? { brokerError: a.brokerError } : {}),
        brokerOrderId: a.brokerOrderId ?? a.order?.order_id ?? null, feeActual: a.feeActual ?? null, feeEstimate: a.feeEst ?? null,
        feeSource: a.feeActual == null ? null : a.feeSource || "order-detail", feeLines: a.feeLines || null,
        observations: (a.observations || []).map(o => ({ kind: o.kind, observedIso: o.observedIso, status: o.status,
          filledQty: o.filledQty, filledPrice: o.filledPrice ?? null, filledIso: o.filledIso ?? null,
          feeActual: o.feeActual ?? null, brokerOrderId: o.brokerOrderId ?? null })) })),
    });
  }
  out.sort((a, b) => String(b.engineEntryIso || "").localeCompare(String(a.engineEntryIso || "")));
  return out;
}

const csvCell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

// The rows as a CSV with the trade-log template's columns, plus the mirror's
// computed P&L and entry gap.
export function fillRowsToCsv(rows) {
  const cols = [...FILL_COLUMNS, "requested_qty", "fill_outcome", "instrument", "your_pnl_pct", "entry_slippage_pct", "entry_source", "entry_price_difference_pct", "entry_end_of_day", "emergency_exit_used", "emergency_exit_filled", "exit_slippage_pct", "exit_price_difference_pct", "automatic_entry_outcome", "automatic_entry_attempt_count", "execution_decisions_json", "fees_actual", "fees_estimated", "fee_basis", "webull_contract_check", "setup", "engine", "made_by"];
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
}

export function orderAttemptsToCsv(ledger) {
  const cols = ["trade_id", "symbol", "phase", "attempt", "source", "policy_stage", "broker_status", "requested_qty", "cumulative_filled_qty",
    "modeled_price", "limit_price", "average_fill_price", "fill_price_difference_pct", "adverse_slippage_pct", "broker_order_id",
    "sent_time_iso", "fill_time_iso", "emergency", "end_of_day_entry", "actual_fees", "estimated_fees", "bid", "ask", "quote_source",
    "quote_fetched_iso", "first_cancel_requested_iso", "last_cancel_requested_iso", "observations_json", "fee_source", "engine", "made_by", "webull_order_prefix"];
  const rows = ledgerToTestTrades(ledger).flatMap(t => t.attempts.map(a => {
    const reference = a.referencePrice ?? (a.phase === "entry" ? t.engineEntryPrice : t.engineExitPrice);
    const gap = diffPct(a.filledPrice, reference), credit = isCredit(t.structure);
    const buying = a.phase === "entry" ? !credit : credit;
    return [t.tradeId, t.symbol, a.phase, a.n, a.source, a.stage, a.status, a.quantity, a.filledQty,
      reference, a.limit, a.filledPrice, gap, gap == null ? null : buying ? gap : -gap, a.brokerOrderId,
      a.sentIso, a.filledIso, a.emergency, a.stage === "eod-entry", a.feeActual, a.feeEstimate, a.bid, a.ask, a.quoteSource,
      a.quoteObservedIso, a.cancelRequestedIso, a.lastCancelRequestedIso, JSON.stringify(a.observations), a.feeSource || "", t.engine || "", sourceName(t.engine), a.orderPrefix];
  }));
  return [cols.join(","), ...rows.map(row => row.map(csvCell).join(","))].join("\n") + "\n";
}

// --- Live quotes ----------------------------------------------------------------

// quoteFn for runWebullMirror from lib/yahoo.mjs fetchContract: one Yahoo call
// per distinct leg per run, cached across retries. Returns the position's bid/ask per share in its opening direction:
// a long's own quote, a debit spread's net debit, a credit spread's net credit.
// fetchStock(symbol) -> { bid, ask, spot } (lib/yahoo.mjs fetchQuote) prices
// share trades: the stock's own bid/ask, one Yahoo call per symbol per run.
// Without it a share trade has no quote and sends no order.
export function makeQuoteFn(fetchContract, fetchStock = null) {
  const cache = new Map(), stocks = new Map();
  const stockQuote = async (symbol) => {
    if (!fetchStock) return null;
    if (!stocks.has(symbol)) stocks.set(symbol, Promise.resolve().then(() => fetchStock(symbol)));
    const q = await stocks.get(symbol);
    let b = num(q?.bid), a = num(q?.ask);
    // Yahoo answers 0 / 0 outside the session or for a halted name: no quote.
    if (b == null || a == null || !(b > 0) || !(a > 0) || b > a) return null;
    // A Yahoo book away from Yahoo's own last price prices at that last price
    // (review 2026-11-22; plain Yahoo is the fetcher when WEBULL_STOCK_QUOTES
    // is off). A Webull snapshot passed its own checks in lib/webull-quotes.mjs,
    // and a quote the fetcher already moved to the last price is left alone.
    let source = q?.source || "Yahoo stock quote";
    if (q?.source !== WEBULL_STOCK_SOURCE && !q?.lastOnly && yahooBookOff(q)) {
      const last = yahooLastPriceQuote(q);
      b = last.bid; a = last.ask; source = `${source} (bid/ask away from its last price; priced at the last price)`;
    }
    return { bid: b, ask: a, spot: num(q?.spot), source, observedIso: new Date().toISOString(), quoteTimestampIso: q?.quoteAsOf || null };
  };
  const contract = (symbol, leg) => {
    const key = contractKey(symbol, leg);
    if (!cache.has(key)) cache.set(key, Promise.resolve().then(() => fetchContract(symbol, leg.expirySec, leg.type === "PUT" ? "put" : "call", leg.strike)));
    return cache.get(key);
  };
  return async function quote(t) {
    if (isStockTrade(t)) return stockQuote(t.symbol);
    const legs = t?.legs || [];
    if (!legs.length) return null;
    if (legs.some((l) => l.expirySec == null)) return null;
    const quotes = await Promise.all(legs.map(async (l) => {
      const c = await contract(t.symbol, l);
      const b = num(c?.b), a = num(c?.a);
      if (b == null || a == null || b < 0 || a <= 0 || b > a) return null;
      // A tastytrade fetcher (lib/tastytrade.mjs, WEBULL_TASTY_QUOTES) marks
      // its live rows; a Yahoo row (or its fallback) carries no source.
      return { side: l.side, bid: b, ask: a, spot: num(c?.spot), src: c?.source === "tastytrade" ? "tastytrade" : "Yahoo", at: c?.quoteAsOf || null };
    }));
    if (quotes.some((q) => !q)) return null;
    const spot = quotes[0].spot;
    const srcs = [...new Set(quotes.map((q) => q.src))];
    const from = srcs.length === 1 ? srcs[0] : "tastytrade and Yahoo";
    const stamps = quotes.map((q) => q.at).filter(Boolean).sort();
    const provenance = { source: quotes.length === 1 ? `${from} option quote` : `${from} synthetic net quote`, observedIso: new Date().toISOString(), quoteTimestampIso: srcs.length === 1 && srcs[0] === "tastytrade" ? stamps[0] || null : null };
    if (quotes.length === 1) return { bid: quotes[0].bid, ask: quotes[0].ask, spot, ...provenance };
    const long = quotes.find((q) => q.side === "BUY"), short = quotes.find((q) => q.side === "SELL");
    if (!long || !short) return null;
    // A negative net bid is not an executable zero-credit combo close.
    if (isCredit(t.structure)) return { bid: r2(short.bid - long.ask), ask: r2(short.ask - long.bid), spot, ...provenance };
    return { bid: r2(long.bid - short.ask), ask: r2(long.ask - short.bid), spot, ...provenance };
  };
}
