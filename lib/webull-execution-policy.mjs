// Prices are net spread prices per share. Price stages never compound and
// cancellation/status polls never advance them. Broker fills remain authoritative.
import { marketSession, etClock } from "./us-equity-calendar.mjs";
import { optionTick } from "./webull-contracts.mjs";

export const EXECUTION_POLICY = "2026-10-29-ladder";
export const ENTRY_ALLOWANCES = [2, 4];
export const EXIT_ALLOWANCES = [2, 4];
export const ENTRY_DWELL_MS = 120000;
// The exit chase (2026-12-02, Owner Settings WEBULL_EXIT_CHASE; the Webull
// loss review): after the 2% and 4% allowances off the engine's exit price,
// an exit that still has not filled is priced off the live quote instead of
// waiting for the end-of-day sweep: the mid, then the bid (the ask when
// buying a credit spread back), re-placed at the touch while the quote moves.
// With the two-minute dwell that is about 8 minutes from the first exit
// order to a limit at the bid, inside one build window's follow-ups.
export const EXIT_CHASE_STAGES = Object.freeze(["mid", "touch"]);
export const EXIT_CHASE_LAST = EXIT_ALLOWANCES.length + EXIT_CHASE_STAGES.length - 1;

export function endOfDayWindow(nowMs) {
  const s = marketSession(nowMs);
  return { ...s, due: s.trading && s.minute >= s.closeMinute - 10,
    monitor: s.trading && s.minute >= s.closeMinute - 20 };
}

export function scheduledClosingWindow(nowMs, schedule) {
  const m = /^40,50 (16|17|18|19|20) \* \* 1-5$/.exec(schedule || "");
  if (!m) return false;
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return endOfDayWindow(Date.parse(`${day}T${m[1]}:40:00Z`)).monitor;
}

export function entrySessionMatches(t, nowMs) {
  const entered = Date.parse(t.engineEntryIso);
  return Number.isFinite(entered) && etClock(entered).date === etClock(nowMs).date;
}

export function spreadWidth(t) {
  return t.legs?.length === 2 ? Math.abs(t.legs[0].strike - t.legs[1].strike) : null;
}

export function executionPrice(t, { phase, stage, quote, emergency = false, expiry = false, nickel = false, chase = false }) {
  const credit = t.structure === "credit_vertical", buying = phase === "entry" ? !credit : credit;
  const reference = phase === "entry" ? t.engineEntryPrice : t.engineExitPrice;
  const bid = Number(quote?.bid), ask = Number(quote?.ask);
  const validQuote = quote?.bid != null && quote?.ask != null && Number.isFinite(bid) && Number.isFinite(ask) && bid >= 0 && ask > 0 && bid <= ask;
  if (!validQuote) return null;
  // Stock (engine share trades, 2026-11-19) trades in pennies: the option
  // nickel rule does not apply. Same 2% / 4% / 5% allowances as options.
  const stock = t.structure === "shares";
  // Options: Webull's own Penny Pilot flag sets the step when the contract
  // check saw it (t.contractCheck.ppind, lib/webull-contracts.mjs); unknown
  // keeps the old rule ($0.01 under $3, $0.05 from $3; spreads $0.01). A
  // rejected order's retry uses at least a nickel.
  const step = stock ? 0.01 : optionTick(Math.max(ask, reference || 0), { ppind: t.contractCheck?.ppind ?? null, spread: t.legs.length > 1 });
  const tick = !stock && nickel ? Math.max(0.05, step) : step;
  const floor = x => Math.floor((x + 1e-9) / tick) * tick;
  const ceil = x => Math.ceil((x - 1e-9) / tick) * tick;
  const width = spreadWidth(t);
  let limit, allowancePct = null, chaseStage = null;
  if (emergency && stock) {
    // Shares are only ever sold here (long only). A sell limit 5% under the
    // bid crosses the book without a penny limit a broker could refuse as
    // far from the market; the fill is the broker's, not this limit.
    limit = buying || !(bid > 0) ? null : Math.max(tick, floor(bid * 0.95));
  } else if (emergency) {
    // Close the complete debit position at any positive net credit. A credit
    // vertical buyback may use its full width, never an unbounded debit.
    limit = buying ? width : tick;
  } else if (expiry) limit = buying ? ceil(ask) : floor(bid);
  else if (chase && phase === "exit" && Number.isInteger(stage) && stage >= EXIT_ALLOWANCES.length) {
    chaseStage = EXIT_CHASE_STAGES[Math.min(stage - EXIT_ALLOWANCES.length, EXIT_CHASE_STAGES.length - 1)];
    if (chaseStage === "mid") {
      // Never less aggressive than the 4% step it follows, never past the touch.
      const mid = (bid + ask) / 2, last = reference > 0 ? reference * (1 + (buying ? 1 : -1) * EXIT_ALLOWANCES[EXIT_ALLOWANCES.length - 1] / 100) : null;
      limit = buying ? Math.min(ceil(ask), Math.max(ceil(mid), last != null ? floor(last) : 0))
        : Math.max(floor(bid), Math.min(floor(mid), last != null ? ceil(last) : Infinity));
    } else limit = buying ? ceil(ask) : floor(bid);
    // A credit spread is never bought back for more than its width.
    if (buying && width && limit > width) limit = width;
  } else {
    if (!(reference > 0)) return null;
    allowancePct = stage === "eod-entry" ? 5 : (phase === "entry" ? ENTRY_ALLOWANCES : EXIT_ALLOWANCES)[stage];
    if (allowancePct == null) return null;
    limit = buying ? Math.min(ceil(ask), floor(reference * (1 + allowancePct / 100)))
      : Math.max(floor(bid), ceil(reference * (1 - allowancePct / 100)));
  }
  if (!(limit > 0) || phase === "entry" && width && limit >= width || emergency && buying && !width) return null;
  // Long only: a stock order never sells at entry or buys at exit.
  if (stock && buying !== (phase === "entry")) return null;
  return { limit: Number(limit.toFixed(2)), allowancePct, reference, buying,
    stage: emergency ? "emergency-exit" : expiry ? "expiry-exit" : stage === "eod-entry" ? stage : chaseStage ? `exit-chase-${chaseStage}` : `${phase}-${allowancePct}`,
    ...(chaseStage ? { chase: chaseStage } : {}),
    emergency, quoteMarketable: buying ? limit >= ask : limit <= bid };
}
