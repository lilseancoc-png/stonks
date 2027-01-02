// Strategy engines (2026-11-15): the registry. Paper engines that run beside
// the flagship Top Picks, each on its own rules, its own data and its own
// track record (engines-record.json); their option trades are copied into the
// one Webull paper account. Nothing here reads or changes a Top Picks grade,
// gate or record.
//
// Since 2026-11-17 there are two kinds:
//   - signal engines (Earnings, Macro, Technicals, Fundamentals, Flow,
//     Reversion): one trade per setup, single options or a $5,000 share lot;
//   - core engines (`core: true`: Trend follower, Momentum basket): long-only
//     fund and stock holdings in shares, checked once a month and held until
//     the monthly check swaps them (lib/engines/core.mjs). They never short,
//     never learn (a fixed monthly rule) and never reach Webull.
// The Allocator (lib/engines/allocator.mjs) is not an engine with trades of
// its own: it decides which signal-engine setups may trade in today's market
// and how big each trade would be.
//
// Pure data. No network, no AI. Spec: docs/engines.md.

import { HEDGE, PAUSE_ENGINES } from "./hedge.mjs";
import { RANK } from "./rank.mjs";
import { extendedMode } from "../extended-hours.mjs";

export const ENGINES_VERSION = "engines-1";
export const RECORD_KEY = "engines-record.json";
export const STATE_KEY = "engines-state.json";
export const VIEW_KEY = "engines.json";
// First session the engines trade on paper (a Track Record divider date).
export const ENGINES_START = "2026-11-16";
export const FLAGSHIP = Object.freeze({ id: "flagship", tag: "TOP", name: "Top Picks" });
// The funds the Macro engine trades. They are read from the build's existing
// market sweep and chains (all are covered names or sweep symbols).
// HYG (the high-yield bond fund) since 2026-12-02: the credit-ease paper
// trial (the strategy review pack) buys it.
export const MACRO_ETFS = Object.freeze(["SPY", "QQQ", "IWM", "TLT", "GLD", "EWY", "KWEB", "HYG"]);

// Book-wide limits (every engine together, the flagship not counted).
export const BOOK = Object.freeze({
  // New signal-engine trades per decision run, all engines together (5 until
  // 2026-11-23; owner: "the signal engines should be able to open at most 15
  // instead of 5 new trades per run", then "actually raise it to 20"). Owner
  // Settings ENGINES_PER_RUN_TOTAL,
  // 1 to perRunTotalMax. It only lets more trades through that already pass
  // every engine's own bar, slots and per-run limit; no bar moves. The Webull
  // mirror keeps inside Webull's paper call limits and its 40 s run budget
  // (lib/webull-quota.mjs): orders it can't send in one run go out at the
  // build window's two-minute follow-ups.
  perRunTotal: 20,
  perRunTotalMax: 25,
  maxCost: 5000,         // one contract may cost at most this (the flagship's cap)
  minMid: 0.3,           // contracts under 30 cents are not traded
  maxSpreadPct: 18,      // bid/ask spread as % of the mid
  minOi: 50,             // open interest, or
  minVol: 10,            //   today's volume (with ENGINES_FIX_LIQUIDITY on, 2026-11-24: open interest minOi AND today's volume minVol, or open interest minOiAlone)
  minOiAlone: 100,       // open interest that passes with no volume today (ENGINES_FIX_LIQUIDITY)
  fitDelta: 0.15,        // ENGINES_FIX_CONTRACT_FIT: an expiry's best strike is taken only within this of the target delta, else the best fit over the expiries looked at
  shareRiskAtr: 1,       // ENGINES_FIX_SHARE_RISK: a risk-sized share trade counts at least this many ATR of risk a share,
  shareRiskPct: 2,       //   or this % of the price, whichever is larger (the stop itself is unchanged)
  expiryExitSessions: 2, // close at the first run this many sessions before the expiration date (the mirror's own expiry control)
  reentrySessions: 5,    // sessions before an engine re-enters a name it just lost on
  closedKept: 3000,      // closed trades kept in the record file (older ones fold into `archive` totals)
  shadowOpenMax: 12,     // open shadow trades per engine
  shadowClosedKept: 400,
  candidatesKept: 12,    // candidates shown per engine per run
  skippedKept: 6,        // plus setups the chasing filter ruled out (shown, never traded)
  costPts: 3.5,          // round-trip cost, % of premium, used by the history test only
  // Option size (2026-11-17, owner: $2,000 of premium a trade): an option
  // trade buys the number of contracts whose cost is nearest this, at least
  // one (a contract dearer than this is bought once, up to maxCost). Until
  // then every option trade was one contract, so a $40 SPY call counted forty
  // times a $1 call in the dollar totals. Since 2026-11-19 the Webull
  // paper mirror places the same count (mirrorQty, capped at 25). Owner Settings
  // ENGINES_FIX_SIZE off goes back to one contract.
  optionUsd: 2000,
  // Share trades (2026-11-17, "fit the contract to the signal"): the call side
  // of a setup marked `calls: "shares"` buys stock instead of a call. Long
  // only: a put is always an option, so no engine ever shorts stock.
  sharesUsd: 5000,       // stock bought per share trade (at least one share)
  sharesCostPct: 0.05,   // cost each way, % of the price (0.1% a round trip)
  sharesStopAtr: 2,      // stop this many ATR under the entry (or the setup's own stock stop, whichever is higher); an engine may set its own (`sharesStopAtr`, `sharesOwnStop`)
  sharesTargetAtr: 3,    // target this many ATR over the entry (or the setup's own target, whichever is lower)
  sharesMaxSessions: 20, // sessions held at most (the setup's own thesis and event exits still apply)
  // Risk sizing (2026-11-19, "make the paper record honest"; docs/engines.md
  // "Honest paper trades"). Each signal-engine trade risks about `riskUsd`
  // (Owner Settings ENGINES_RISK_USD): an option expiring within
  // `riskWholeDte` days risks its whole premium, a longer one its premium
  // times the stop times `riskStopPad`; shares risk entry minus stop per
  // share. 1 to `riskMaxQty` contracts (10 until 2026-11-20, 25 until
  // 2026-11-23, then 200; Owner Settings ENGINES_MAX_QTY sets it from 1 to
  // 200, `sizing.maxQty`), and never more than `maxPremiumUsd` of premium
  // (2026-11-23, Owner Settings ENGINES_MAX_PREMIUM_USD). A
  // contract that costs more than
  // `riskSkipX` times the budget is not bought (the call side buys shares
  // instead). A share trade is capped at `sharesMaxUsd` of stock (an account
  // cap: no leverage, and a tight stop can't buy a huge lot; $25,000 until
  // 2026-11-23, Owner Settings ENGINES_SHARES_MAX_USD).
  // 2026-12-01 (owner: "raise the risk budget to $10,000"): $10,000 a trade
  // unless set in Owner Settings; $2,000 before (`riskUsdBefore`, rules notes
  // only). Twice the budget is then over `maxCost`, so the most one contract
  // may cost is `maxCost` ($5,000; owner: "the contract price ceiling we can
  // raise to $5,000"; it was twice the $2,000 budget, $4,000, before).
  riskUsd: 10000,
  riskUsdBefore: 2000,
  // 2026-11-23 (owner: "Options up to 200 contracts per trade or a limit of
  // $200,000 whichever first"): 200 contracts, $200,000 of premium.
  riskMaxQty: 200,
  maxPremiumUsd: 200000,
  // The contract cap from 2026-11-20 until 2026-11-23 (rules notes only).
  riskMaxQtyBefore23: 25,
  // The cap before 2026-11-20 (rules notes and the record split only).
  riskMaxQtyBefore: 10,
  // Puts (2026-11-20, owner: "for puts we can cap it at 10 contracts max";
  // 2026-11-23, owner: "for the puts ... 100 contracts or a limit of
  // $100,000"): a risk-sized put buys at most this many contracts (Owner
  // Settings ENGINES_PUT_MAX_QTY, 1 to riskMaxQty) and at most
  // `putMaxPremiumUsd` of premium (ENGINES_PUT_MAX_PREMIUM_USD), under the
  // caps above. Calls keep the caps above.
  putMaxQty: 100,
  putMaxQtyBefore: 10,
  putMaxPremiumUsd: 100000,
  riskWholeDte: 30,
  riskStopPad: 1.25,
  riskSkipX: 2,
  sharesMaxUsd: 250000,
  // The share cap before 2026-11-23 (rules notes only).
  sharesMaxUsdBefore: 25000,
  // Conviction sizing (2026-11-19, owner: "a real trader doesn't just buy 1
  // call or 1 put. They buy more or less based on conviction, positioning,
  // and opportunity"): the risk size times a multiplier kept inside
  // [convMin, convMax]. Every weight is in SIZE_WEIGHTS below and on the page.
  convMin: 0.5,
  convMax: 2,
  // The extreme-fear bounce test (2026-11-19): fires under this fear and
  // greed reading, and stands aside after a one-day drop of `crashDrop` or
  // worse in the prior five sessions (also Reversion's crash stand-aside).
  fearBelow: 25,
  fearMaxAgeDays: 3,
  crashDrop: -0.07,
  // The lead engines (management pack, 2026-12-01; owner: "these 2 engines
  // get the highest allocation", then "Macro and Reversion", "shares setups
  // only"). A lead engine's share trade on a setup the Allocator rates above
  // normal (its size read over 1.0x) buys `mult` times its size, held so the
  // conviction multiplier times the lead step stays at or under
  // `combinedMax`, and the engine gets `slots` more slots and `perRun` more
  // new trades a run for those trades only. The loser brake still wins (a
  // braked trade gets no lead step). The step switches itself off for an
  // engine once `offN` tilted trades have closed with a negative average and
  // a t value under `offT` (state.lead). Owner Settings ENGINES_LEAD.
  lead: Object.freeze({ mult: 1.5, slots: 2, perRun: 1, combinedMax: 2, offN: 20, offT: -1 }),
  // Scale-out (management pack, 2026-12-01, ENGINES_SCALE_OUT): an option
  // trade on time-only exits (Reversion and Macro) sells `optFrac` of its
  // contracts the first time it is up `optAtPct`% at the mid; a signal
  // engine's share trade sells `sharesFrac` of its shares the first time
  // the stock is `sharesAtr` ATR (at entry) over its entry. Once per trade,
  // and only with at least `minQty` contracts or `minShares` shares (so at
  // least one is kept). The rest runs to the trade's own exits.
  scale: Object.freeze({ optAtPct: 50, optFrac: 0.5, sharesAtr: 2, sharesFrac: 1 / 3, minQty: 2, minShares: 3 }),
});
// The engines the Owner can name as leads (Owner Settings ENGINES_LEAD) and
// the choices offered. "off" = no lead engine.
export const LEAD_ENGINES = Object.freeze(["macro", "reversion", "technicals"]);
export const LEAD_CHOICES = Object.freeze(["macro,reversion", "reversion,technicals", "macro,technicals", "macro", "reversion", "off"]);
export const LEAD_DEFAULT = Object.freeze(["macro", "reversion"]);
export function parseLeads(v) {
  const raw = String(v ?? "").trim().toLowerCase();
  if (raw === "") return LEAD_DEFAULT;
  if (/^(0|off|false|no|none)$/.test(raw)) return Object.freeze([]);
  const ids = [...new Set(raw.split(",").map((x) => x.trim()).filter((x) => LEAD_ENGINES.includes(x)))];
  return ids.length ? Object.freeze(ids) : LEAD_DEFAULT;
}
const sameLeads = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// The strategy review pack (2026-12-02, owner: "should be no new puts while
// fear and greed is under 20", "implement 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
// 14"; the strategy review of the same day). Rules only, no AI.
//   fearPutBelow: no new put on a signal engine or Downside while CNN fear
//     and greed reads under this (ENGINES_FEAR_PUT_BRAKE; the earnings
//     straddle trial buys a call and a put together and is left alone).
//   theme: a new long on a stock is held back while its sector group already
//     holds `capPct`% or more of the signal engines' open long cost, once at
//     least `minOpen` longs are open (ENGINES_THEME_CAP).
//   oppositeMult: a new trade on the other side of a name another engine or
//     Top Picks holds is bought at this size (ENGINES_OPPOSITE_HALF).
//   dip: Reversion's stepped dip ladder (ENGINES_DIP_LADDER; owner's pick on
//     2026-12-02: "Stepped buying on deeper dips"): a name Reversion holds
//     from one of `setups` is bought again in shares, at `addBudgetX` of the
//     risk budget, each time the price is `stepAtr` ATRs (the first buy's
//     ATR) under the last buy, while the first buy is open, within `window`
//     sessions of it, the stock above its 200-day and not down `crashPct`%+
//     today; `maxSteps` buys a name at most (the first one counted), so the
//     most risk one name carries is 1 + 2 x 0.5 = two risk budgets.
//   flowScore: Flow's five inputs as one score, a paper trial (bar, inputs).
//   credit: the HYG credit-ease paper trial (Macro).
//   qdip: the quality-dip paper trial (Fundamentals) from the Stock picks desk.
// The broader technical read (2026-12-04, owner: "cover more types of
// technical analysis and use them in our engines"; lib/technical-analysis.mjs,
// docs/engines.md "Technical analysis pack"). Lines fixed before the history
// test, not fitted to it.
// Two paper trials came out of it (ENGINE_TRIALS fibPullback, channelLow);
// the three tilts on existing setups that were tested beside them (an ADX
// gate on the trend pullback, a volume check on the breakout and squeeze, a
// regression-channel score on the washout bounce) did not hold up and were
// left out (docs/engines.md).
export const TA = Object.freeze({
  // Fibonacci pullback: an up leg of 4+ ATR, the last three lows giving back
  // 38.2% to 65% of it; +4 points from an ADX of 25.
  fibLegAtr: 4, fibLo: 0.382, fibHi: 0.65, fibAdxStrong: 25,
  // Regression channel low: R² of the rising 100-session line, residual
  // standard deviations under it.
  channelR2: 0.5, channelZ: 2,
});

export const REVIEW = Object.freeze({
  fearPutBelow: 20,
  theme: Object.freeze({ capPct: 25, minOpen: 4 }),
  oppositeMult: 0.5,
  dip: Object.freeze({ setups: Object.freeze(["oversold-bounce", "capitulation"]), maxSteps: 3, stepAtr: 1, addBudgetX: 0.5, window: 10, crashPct: 7 }),
  flowScore: Object.freeze({ bar: 65, minInputs: 2, wfl5Full: 20, surgeFullUsd: 500000, surgeMinUsd: 100000, siFull: 30, folded: Object.freeze(["aggressive-flow", "gamma-wall", "short-squeeze", "big-order-buying", "option-surge"]) }),
  credit: Object.freeze({ fund: "HYG", lotUsd: 25000, sessions: 20, look: 63, window: 252, widePct: 0.8, offSd: 1 }),
  qdip: Object.freeze({ top: 3, lotUsd: 5000, sessions: 20, stopAtr: 2 }),
});
// The month-end rebalance paper trial (2026-12-22, Macro; lib/engines/month-end.mjs).
//   aheadPct / behindPct: SPY's month to date less TLT's, in points, at the
//     cutoffs of the test's own thirds (2006 to October 2026).
//   tltPayoutPct / spyPayoutPct: one usual payout, % of the price (a 4.4%
//     and a 1.1% yield), added back to the engine's price-only closes.
//   sessions: a backstop; the trade is sold on the month's last session.
export const MONTH_END = Object.freeze({ aheadPct: 3.45, behindPct: 0.96, tltPayoutPct: 0.37, spyPayoutPct: 0.28, lotUsd: 25000, sessions: 3 });
// One budget per signal (2026-12-03, owner: "build 2" from the Webull book
// review; ENGINES_TWIN_BUDGET). An option trade with a shares twin ("both")
// splits one risk budget: the option is sized on `optionShare` of it and the
// twin on the rest, so one signal risks one budget, not two. The too-dear
// check still reads the whole budget, so the same contracts qualify.
export const TWIN = Object.freeze({ optionShare: 0.5 });

// Conviction sizing weights (2026-11-19). Small on purpose: sizing by score
// alone cut the modeled option book 26% in the history test. Each input is a
// plain multiplier, shown on every trade; the product is clamped to
// BOOK.convMin..convMax and the result to 1..the contract cap (sizing.maxQty,
// default BOOK.riskMaxQty).
export const SIZE_WEIGHTS = Object.freeze({
  // Conviction: the score's distance over the engine's entry bar, 0.85x at
  // the bar up to 1.25x at 20+ points over it (linear).
  scoreAtBar: 0.85, scoreTop: 1.25, scoreSpan: 20,
  // The Allocator's read of the setup in today's market type: held back
  // (expected at or under zero) 0.75x; its size 1.5x or more 1.15x; 0.5x or
  // less 0.85x; too few results or no market type: 1x.
  allocHeld: 0.75, allocHigh: 1.15, allocLow: 0.85,
  // Opportunity (options): the IV band from lib/iv-richness.mjs (cheap 1.15x,
  // rich 0.85x, very rich 0.75x) and the spread (over 8% of the mid 0.9x,
  // over 12% 0.8x). Shares: 1x.
  ivCheap: 1.15, ivRich: 0.85, ivVeryRich: 0.75,
  spreadWide: 8, spreadWideX: 0.9, spreadVeryWide: 12, spreadVeryWideX: 0.8,
  // Positioning: the name already open in another engine or Top Picks 0.75x;
  // two or more open engine trades in its sector group 0.85x.
  nameHeld: 0.75, groupBusy: 2, groupBusyX: 0.85,
});

// Exit reasons an engine can close a trade with (status on the record row).
export const CLOSE_LABEL = Object.freeze({
  "take-profit": "take-profit hit",
  "stop": "premium stop hit",
  "trail": "trailing stop hit",
  "stock-stop": "stock stop hit",
  "target": "price target reached",
  "time": "time limit reached",
  "event-exit": "closed before the event",
  "signal-gone": "setup no longer valid",
  "rank-out": "left the top or bottom third of the rank",
  "dte-exit": "closed before expiry",
  "expired": "contract expired",
  "rotate": "swapped at the monthly check",
  // A core lot sold because its holding had grown past the month's size
  // (core rebalance, 2026-12-22, lib/engines/core.mjs coreSizeCheck).
  "resize": "sold back to the month's size",
  "left-coverage": "name left coverage (not counted)",
  "owner-avoid": "closed by the owner's Avoid",
  "news-close": "closed on news (a buyout or a thesis-breaking event)",
  "never-trade": "closed: on the never-trade list",
  "after-report": "sold the morning after the report",
  // Gate shadows (2026-12-03): a shadow trade a gate held back, ended when
  // the engine opened the name for real (lib/engines/gate-shadow.mjs).
  "gate-cleared": "gate cleared: the engine opened it for real",
  "after-event": "sold at the 11:00 ET run after the event",
  "month-end": "sold on the month's last session",
  // Webull settles (2026-12-11, owner from the Webull review: "build 1, 2"):
  // the record follows what the Webull paper account did with the trade.
  // Neither counts (NOT_COUNTED below), so no result, learning, Allocator or
  // brake read moves (lib/engines/webull-settle.mjs).
  "webull-missed": "never filled at Webull (not counted)",
  "owner-hand-close": "sold by hand at Webull (not counted)",
});
// Closes that are not a result: the trade stays on the record (outcome
// "void") but every count, curve and learning read leaves it out.
export const NOT_COUNTED = new Set(["left-coverage", "webull-missed", "owner-hand-close"]);

const freeze = (o) => Object.freeze(o);
const setup = (label, how, extra = {}) => freeze({ label, how, ...extra });
// The event desk's reaction setup, as it traded (and trades again with
// ENGINES_REACTION_LOG_ONLY off).
const REACTION_HOW = "Paper trial, unproven (added 2026-12-04): the event desk's reaction idea. After a CPI or jobs report that surprised where SPY moved the same way on 75%+ of 4+ past same-way surprises: SPY shares when the way is up and SPY's options are rich (about one risk budget to a stop two typical release-day moves down), else one at-the-money SPY call (up) or put (down) sized to about one risk budget. Sold at the next session's 11:00 ET run. At most 1 open.";
const GAMMA_HOW = "A high gamma score with price within 4% under the call wall and bullish flow today (calls bought or puts sold).";
// The Fundamentals engine's idea, from its rules in force: the rank's
// weights, how many calls (or share trades) and puts it holds, whether the
// top of the rank buys shares and whether a put needs a downtrend.
const NUM_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const numWord = (n) => NUM_WORDS[n] ?? String(n);
function funIdea(spec) {
  const ss = spec.sideSlots || {}, w = spec.rankWeights || RANK.weightsBefore, pct = (k) => Math.round((Number(w[k]) || 0) * 100);
  const inst = instrumentFor(spec, "rank-top", "call"), down = !!spec.setups?.["rank-bottom"]?.needDowntrend;
  const noPuts = !!spec.setups?.["rank-bottom"]?.retired;
  const calls = numWord(ss.call ?? spec.slots), puts = numWord(ss.put ?? 0);
  const top = inst === "shares" ? `Buys shares in the ${calls} best names it can buy` : inst === "both" ? `Buys calls plus shares on the ${calls} best names it can buy` : `Holds calls on the ${calls} best names it can buy`;
  const bottom = `puts on the ${puts} worst${down ? " that are in a downtrend" : ""}, in longer-dated options`;
  if (noPuts) return `Keeps one standing rank of every covered stock on earnings power, quality and price (weighted ${pct("earn")} / ${pct("quality")} / ${pct("price")}). ${top} and swaps one only when it leaves the top third. It buys no calls and no puts (shares only since 2026-12-07). A stock is ranked again when the month changes and after each of its reports. No chart pattern and no flow can open a trade here.`;
  return `Keeps one standing rank of every covered stock on earnings power, quality and price (weighted ${pct("earn")} / ${pct("quality")} / ${pct("price")}). ${top} and ${bottom}, and swaps one only when it leaves the top or bottom third. A stock is ranked again when the month changes and after each of its reports. No chart pattern and no flow can open a trade here.`;
}
const withFunIdea = (spec) => freeze({ ...spec, idea: funIdea(spec) });

// ---------------------------------------------------------------------------
// The money-leak fixes (2026-11-17, owner: "build all 6 fixes", from the
// replay of every 2007-2026 history-test trade; docs/engines.md "Money-leak
// fixes"). Each one is an Owner Settings switch that is on by default; off
// puts that part back the way it was (engineSpecs below). A fix only changes
// new trades: open trades keep the exits and size they opened with.
// ---------------------------------------------------------------------------
const SIGNAL_SIX = ["earnings", "macro", "technicals", "fundamentals", "flow", "reversion"];
export const ENGINE_FIXES = freeze([
  freeze({ id: "retirePuts", env: "ENGINES_FIX_RETIRE_PUTS", step: 3, label: "Retire the two losing put setups", engines: ["technicals", "reversion"] }),
  freeze({ id: "bounce", env: "ENGINES_FIX_BOUNCE", step: 3, label: "Washout bounce: 0.3-delta calls about 21 days out, -60% stop", engines: ["reversion"] }),
  freeze({ id: "size", env: "ENGINES_FIX_SIZE", step: 3, label: "Option trades buy about $2,000 of premium (when risk sizing is off)", engines: SIGNAL_SIX }),
  freeze({ id: "stockStop", env: "ENGINES_FIX_TEC_SHARES", step: 3, label: "Technicals share trades: stop 3 ATR under the entry", engines: ["technicals"] }),
  // Honest paper trades (2026-11-19, the engine roadmap's build wave; docs/
  // engines.md "Honest paper trades"). Not picked from the history: these
  // make the record count what a real account would pay and hold.
  freeze({ id: "fillBasis", env: "ENGINES_FILL_BASIS", step: 4, label: "Option trades book the ask going in and the bid coming out", engines: SIGNAL_SIX }),
  freeze({ id: "riskSize", env: "ENGINES_RISK_SIZE", step: 4, label: "Size by risk: 1 contract up to the cap (200 contracts or $200,000 of premium unless set), about the risk budget a trade", engines: SIGNAL_SIX }),
  freeze({ id: "conviction", env: "ENGINES_SIZE_MULTIPLIER", step: 4, label: "Conviction sizing: more or fewer contracts by conviction, opportunity and positioning (0.5x to 2x)", engines: SIGNAL_SIX }),
  freeze({ id: "tecShares", env: "ENGINES_TEC_SHARES_ONLY", step: 4, label: "Technicals trades shares only (squeeze calls buy shares; squeeze and rally-fade puts retired)", engines: ["technicals"] }),
  freeze({ id: "crashStand", env: "ENGINES_CRASH_STANDASIDE", step: 4, label: "Reversion washout bounce stands aside after a 7%+ one-day drop in the prior five sessions", engines: ["reversion"] }),
  freeze({ id: "fearBounce", env: "ENGINES_FEAR_BOUNCE", step: 4, label: "Extreme-fear bounce test (one call plus a shares twin, fear and greed under 25)", engines: ["reversion"] }),
  // Live data pack (2026-11-20, owner: "anything labeled as build can be
  // built"; docs/engines.md "Live data pack"). Each one is an Owner Settings
  // switch, on by default, and the next rules number on the engines it reaches.
  freeze({ id: "convNoScore", env: "ENGINES_CONV_NO_SCORE", step: 5, label: "Conviction sizing leaves out the setup score on Reversion and Macro", engines: ["reversion", "macro"] }),
  freeze({ id: "runInShares", env: "ENGINES_RUNIN_BY_IV", step: 5, label: "Earnings run-in buys shares when its options are rich (calls when they are not)", engines: ["earnings"] }),
  // Downtrend pack (2026-11-20, owner: "We can increase fundamentals from 2
  // puts to 5 puts allowance" and "Our engines should all be news aware too
  // and adjust based on sentiment"; docs/engines.md "Downtrend pack"). Each
  // one an Owner Settings switch, on by default, and the next rules number
  // on the engines it reaches (with the put cap, BOOK.putMaxQty).
  freeze({ id: "funPuts", env: "ENGINES_FUN_PUTS5", step: 6, label: "Fundamentals holds up to 5 puts (3 calls, 8 slots)", engines: ["fundamentals"] }),
  freeze({ id: "newsGate", env: "ENGINES_NEWS_GATE", step: 6, label: "News gate: a news spike on a name with a souring tone blocks new longs there; a brightening tone blocks new puts", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "tapeSize", env: "ENGINES_TAPE_SIZE", step: 6, label: "Market-risk sizing: new longs shrink with the market tape (0.8x fragile, down to 0.6x risk-off, 0.4x severe risk-off); puts keep full size", engines: SIGNAL_SIX }),
  // Scorecard pack (2026-11-21, owner chose "Scorecard, brake, variants" on
  // the 2026-11-20 engine scorecard review; docs/engines.md "Scorecard pack").
  // Each one an Owner Settings switch, on by default, and the next rules
  // number on the engines it reaches.
  freeze({ id: "loserBrake", env: "ENGINES_LOSER_BRAKE", step: 7, label: "Loser brake: a setup whose own record (history plus live) has 30+ closes and t under -1 trades at half size (never under a quarter, never off)", engines: SIGNAL_SIX }),
  freeze({ id: "tecNoScore", env: "ENGINES_TEC_NO_SCORE", step: 7, label: "Conviction sizing leaves out the setup score on Technicals", engines: ["technicals"] }),
  // VIX and rates pack (2026-11-21, owner: "Build all five, one PR", from
  // the rotate-out-of-tech vs hedge history test; lib/engines/hedge.mjs,
  // docs/engines.md "VIX and rates pack"). Puts and inverse funds lost money
  // at every VIX trigger tested, so none of these hedges: they pause new tech
  // longs, move the Momentum basket out of tech, and size the standing
  // baskets by their volatility. The fifth rule (the VIX-rollover buy) is a
  // Macro paper trial (ENGINE_TRIALS). Each one an Owner Settings switch.
  freeze({ id: "vixPause", env: "ENGINES_VIX_PAUSE", step: 8, label: "VIX pause: no new tech or index-fund longs from a VIX jump under 25 until VIX closes back under its 50-day average", engines: PAUSE_ENGINES }),
  freeze({ id: "hikePause", env: "ENGINES_HIKE_PAUSE", step: 8, label: "Rate-hike pause: no new tech or index-fund longs while the 2-year is 0.5+ points over fed funds and QQQ is under its 200-day", engines: PAUSE_ENGINES }),
  freeze({ id: "momSectors", env: "ENGINES_MOM_SECTORS", step: 8, label: "Momentum holds the three strongest non-tech sector funds while QQQ closes a month under its 10-month average", engines: ["momentum"] }),
  freeze({ id: "volTarget", env: "ENGINES_VOL_TARGET", step: 8, label: "Volatility target: Momentum's new monthly holdings sized to 35% yearly volatility, the rest in T-bills", engines: ["momentum"] }),
  // Logic audit fixes (2026-11-21, owner: "Build all 6 fixes", from the
  // engine logic audit; docs/engines.md "Logic audit fixes"). Each one an
  // Owner Settings switch; off puts that part back the way it was.
  freeze({ id: "dearFull", env: "ENGINES_FIX_DEAR_FULL", step: 9, label: "Downside puts: the too-dear check reads the full risk budget (the half sizes only set the count)", engines: ["downside"] }),
  freeze({ id: "allocAdvise", env: "ENGINES_FIX_ALLOC_ADVISE", step: 9, label: "Allocator on advise: its read no longer moves the conviction size", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "heldSameSide", env: "ENGINES_FIX_HELD_SAME_SIDE", step: 9, label: "Name-held size cut counts only same-side trades, not the core engines' fund holdings", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "slotRetry", env: "ENGINES_FIX_SLOT_RETRY", step: 9, label: "A signal with no free slot or over the run limit can still open at a later run", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "runInEarly", env: "ENGINES_FIX_RUNIN_EARLY", step: 9, label: "Earnings run-in also closes at the 11:00 run on its last day before the report", engines: ["earnings"] }),
  // Bounce skip rules (2026-11-22, owner chose "Both skip rules, panic
  // exception" on the bounce falling-knife test; lib/engines/hedge.mjs
  // BOUNCE, docs/engines.md "Bounce skip rules").
  freeze({ id: "bounceSkip", env: "ENGINES_BOUNCE_SKIP", step: 10, label: "Bounce skip: no new washout bounce or RSI(2) dip while VIX is under 30 and the market is grinding lower", engines: ["reversion"] }),
  // Trade audit fixes (2026-11-24, owner chose "Build fixes 1-3" from the
  // 2026-11-23 engine audit; docs/engines.md "Trade audit fixes").
  freeze({ id: "contractFit", env: "ENGINES_FIX_CONTRACT_FIT", step: 11, label: "Contract choice: a strike within 0.15 of the target delta, else the best fit over the first four expiries", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "liquidAnd", env: "ENGINES_FIX_LIQUIDITY", step: 11, label: "Liquidity: open interest 50 with 10 traded today, or open interest 100", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "shareRisk", env: "ENGINES_FIX_SHARE_RISK", step: 11, label: "Share sizing counts at least 1 ATR (or 2% of the price) of risk a share", engines: SIGNAL_SIX }),
  // The exit pack (2026-11-27, owner: "Implement what you suggested and we
  // can test it out", after the bench test of dropping the take-profit;
  // docs/engines.md "Exit pack"). Each one an Owner Settings switch, on by
  // default; only new trades.
  freeze({ id: "optTimeExits", env: "ENGINES_OPT_TIME_EXITS", step: 12, label: "Reversion and Macro option trades: no premium target or stop, held for the setup's sessions", engines: ["reversion", "macro"] }),
  freeze({ id: "tecNoTarget", env: "ENGINES_TEC_NO_TARGET", step: 12, label: "Technicals share trades: no price target (the 3 ATR stop and the session limit stay)", engines: ["technicals"] }),
  // The quantamental pack (2026-11-28, owner: "Mingstreet will be
  // quantamental investing", then "FUN puts can have 3 slots" and only in a
  // downtrend, after the point-in-time SEC research pass and its audit;
  // docs/engines.md "Quantamental pack"). Each one an Owner Settings switch,
  // on by default; only new trades.
  freeze({ id: "funPutsDown", env: "ENGINES_FUN_PUTS_DOWN", step: 13, label: "Fundamentals puts: up to 3, only on bottom-ranked stocks in a downtrend (price under a falling 50-day, the 50-day under the 200-day)", engines: ["fundamentals"] }),
  freeze({ id: "funShares", env: "ENGINES_FUN_SHARES", step: 13, label: "Fundamentals top-of-rank trades buy shares (3 ATR stop, no target, 60 sessions) instead of calls", engines: ["fundamentals"] }),
  freeze({ id: "funWeights", env: "ENGINES_FUN_WEIGHTS", step: 13, label: "Fundamentals rank weights: 60% earnings power, 30% quality, 10% price (was 40 / 30 / 30)", engines: ["fundamentals"] }),
  // News events pack (2026-11-29, owner: "make sure we are properly pricing
  // in things. This helps our engines"; the news labeling audit). An Owner
  // Settings switch, on by default; only new trades.
  freeze({ id: "eventGate", env: "ENGINES_EVENT_GATE", step: 14, label: "Event gate: a high-impact news event the price has not taken in yet blocks new trades against it (bad news blocks longs, good news blocks puts)", engines: [...SIGNAL_SIX, "downside"] }),
  // Company credit pack (2026-12-01, owner: "if a company's spread is rising
  // fast and hard it means it could be under distress"). An Owner Settings
  // switch, on by default; only new trades.
  freeze({ id: "creditGate", env: "ENGINES_CREDIT_GATE", step: 15, label: "Credit gate: a company whose own bond spread reads as distress opens no new long; one whose spread is widening hard against the market buys longs at half size", engines: [...SIGNAL_SIX, "downside"] }),
  // Management pack (2026-12-01, owner: "make the engines actively manage
  // their positions"). An Owner Settings switch, on by default.
  freeze({ id: "scaleOut", env: "ENGINES_SCALE_OUT", step: 16, label: "Scale-out: Reversion and Macro option trades sell half at +50%; signal share trades sell a third at +2 ATR; the rest runs to its own exits", engines: SIGNAL_SIX }),
  // The strategy review pack (2026-12-02; REVIEW above; docs/engines.md
  // "Strategy review pack"). Each an Owner Settings switch; only new trades.
  freeze({ id: "fearPutBrake", env: "ENGINES_FEAR_PUT_BRAKE", step: 17, label: "Extreme-fear put brake: no new puts while fear and greed is under 20", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "reliefTape", env: "ENGINES_RELIEF_TAPE", step: 17, label: "Call relief reaches the engines: longs back to full size and no new Downside puts while the Top Picks call relief is on", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "oppositeHalf", env: "ENGINES_OPPOSITE_HALF", step: 17, label: "Net the book: a trade against a side another engine or Top Picks holds on the name opens at half size", engines: [...SIGNAL_SIX, "downside"] }),
  freeze({ id: "themeCap", env: "ENGINES_THEME_CAP", step: 17, label: "Theme cap: no new long in a sector group that already holds 10% of the account (a quarter of the open engine longs with no account value)", engines: SIGNAL_SIX }),
  freeze({ id: "dipLadder", env: "ENGINES_DIP_LADDER", step: 17, label: "Stepped dip ladder: Reversion buys a held washout or capitulation name again in half-size share adds, 1 ATR deeper each time, three buys a name at most", engines: ["reversion"] }),
  freeze({ id: "ivVehicle", env: "ENGINES_IV_VEHICLE", step: 17, label: "Vehicle by IV: with an option plus a shares twin, rich or very rich options buy the shares only", engines: SIGNAL_SIX }),
  freeze({ id: "learnMeasure", env: "ENGINES_LEARN_MEASURE", step: 17, label: "Learning measure-only: the learning layer records what it would do and holds nothing back", engines: [...SIGNAL_SIX, "downside"] }),
  // One budget per signal (2026-12-03; TWIN above; docs/engines.md "One
  // budget per signal"). An Owner Settings switch; only new trades.
  freeze({ id: "twinBudget", env: "ENGINES_TWIN_BUDGET", step: 18, label: "One budget per signal: an option and its shares twin split one risk budget, half each", engines: SIGNAL_SIX }),
  // Entry EV gate (built 2026-12-02, live 2026-12-04, owner: "Build fixes 1 to 3" from the Webull
  // loss review: option trades the engine's own expected-gain estimate rated
  // below -1% lost about $3,600 at Webull in two weeks). An Owner Settings
  // switch, on by default; only new trades.
  freeze({ id: "evGate", env: "ENGINES_EV_GATE", step: 19, label: "Entry EV gate: a new option trade whose expected gain at entry is under -1% is not bought (the call side buys shares instead when shares rate better); setups with a strong option history are exempt", engines: [...SIGNAL_SIX, "downside"] }),
  // Fundamentals shares only (2026-12-07, owner picked "Fundamentals shares
  // only, no puts" from the exits review: the MU call and its twin gave back
  // about $20,900 of the book's $21,700 swing Dec 3-7). An Owner Settings
  // switch, on by default; only new trades.
  freeze({ id: "funSharesOnly", env: "ENGINES_FUN_SHARES_ONLY", step: 20, label: "Fundamentals shares only: the top of the rank buys shares (no call, whatever the instrument setting), and the bottom-of-rank puts are retired", engines: ["fundamentals"] }),
  // Stock pay as a cost (2026-12-22, owner: "implement 1-4" from the
  // fundamentals review): the rank's free cash flow yield is read after
  // stock pay. One switch for the whole site (Owner Settings
  // FCF_AFTER_STOCK_PAY, lib/stock-pay.mjs), on by default.
  freeze({ id: "funStockPay", env: "FCF_AFTER_STOCK_PAY", step: 21, label: "Stock pay counts as a cost: the Fundamentals rank reads free cash flow after stock-based pay", engines: ["fundamentals"] }),
  // Short-volume points out (2026-12-22, owner: "implement 5-7" from the
  // order flow research). FINRA's daily short-sale volume is mostly market
  // makers filling buy orders, so it is not a read of bearish bets or of a
  // coming squeeze; it stays a logged test key (`sv`, `svz`). An Owner
  // Settings switch, on by default; only new trades.
  freeze({ id: "flowNoShortVol", env: "ENGINES_FLOW_NO_SHORT_VOL", step: 24, label: "Short-sale volume scores nothing in the Flow engine: the short squeeze's +3 points and the flow score's -0.5 vote are zero (the number is still logged as a test signal)", engines: ["flow"] }),
  // The gamma set-up's target (2026-12-22, same request: "if the setup does no
  // better, change its target to the usual 3 ATR and keep the setup"). Stocks
  // under a call wall reached it no more often than other stocks reached a
  // level the same distance away (68% of 147 cases against 70%, May and June
  // 2026 scans), and the wall sat about 0.75 ATR up against a 2 ATR stop.
  // An Owner Settings switch, on by default; only new trades.
  freeze({ id: "flowWallTarget", env: "ENGINES_FLOW_WALL_3ATR", step: 24, label: "The Flow gamma set-up's shares sell at the usual 3 ATR target, not at the call wall (the entry rule is unchanged)", engines: ["flow"] }),
  // Core rebalance (2026-12-22; CORE_RESIZE below). An Owner Settings switch,
  // on by default; reaches the three core engines only.
  freeze({ id: "coreResize", env: "ENGINES_CORE_RESIZE", step: 25, label: "Core rebalance: holdings that stay in the monthly target are brought back to the month's size when more than 20% away (the Trend follower only buys more)", engines: ["trend", "momentum", "rotation"] }),
  // Storyline pack (2026-12-22, owner "Implement 1-3": one running storyline
  // per company, first used by the Owner pages, the MCP and the engine risk
  // gate). An Owner Settings switch, on by default; only new trades.
  freeze({ id: "storylineGate", env: "ENGINES_STORYLINE_GATE", step: 22, label: "Storyline gate: a company whose running story is getting worse opens no new long when it is major, and buys longs at half size when it is serious", engines: [...SIGNAL_SIX, "downside"] }),
  // The reaction trade logged, not traded (owner, 2026-12-22, the "fix and
  // both rules" choice on the build list). The setup carries `logOnly`, and
  // openEventTrades (event-desk-trades.mjs) writes down why it did not open;
  // the event desk keeps every idea at its price and scores it at its exit, so
  // what the old rule would have made stays on file. Its own switch, because
  // ENGINES_EVENT_DESK also runs the Earnings engine's protective puts.
  freeze({ id: "reactionLogged", env: "ENGINES_REACTION_LOG_ONLY", step: 27, label: "The event desk's reaction trade (SPY after a CPI or jobs surprise) is logged and scored, not traded", engines: ["macro"] }),
  // The run-in repair (owner, 2026-12-29; the December 28 audit): very rich
  // options bought nothing since "a call plus shares" became the default
  // (2026-12-02), though the rule buys shares then.
  freeze({ id: "runInDear", env: "ENGINES_RUNIN_DEAR_SHARES", step: 37, label: "The earnings run-in buys shares when options are very rich, instead of nothing", engines: ["earnings"] }),
  // The weekly parts (2027-01-11; CORE_WEEKLY below). An Owner Settings
  // switch, on by default; reaches the three core engines.
  freeze({ id: "coreWeekly", env: "ENGINES_CORE_WEEKLY", step: 28, label: "Core engines in weekly parts: a quarter of the Trend follower, of Momentum and of Rotation is checked and traded each week, instead of all of it once a month", engines: ["trend", "momentum", "rotation"] }),
]);
export const ENGINE_FIX_IDS = freeze(ENGINE_FIXES.map((f) => f.id));
const DOWNSIDE_RULES1 = freeze({ n: 1, date: "2026-11-20", note: "First rules (live test): puts on stocks that just lost their 200-day while the market tape is risk-off, half the risk budget, at most 10 contracts.", key: "downside-1" });
const FIX_STEP = freeze(Object.fromEntries(ENGINE_FIXES.map((f) => [f.id, f.step])));
const FIX_ENGINES = freeze(Object.fromEntries(ENGINE_FIXES.map((f) => [f.id, f.engines])));
const ALL_FIXES = freeze(Object.fromEntries(ENGINE_FIX_IDS.map((id) => [id, true])));
// What each fix says in an engine's rules note.
const FIX_PARTS = freeze({
  retirePuts: { technicals: "the range breakdown is retired (it lost 7.2% a trade over 88 trades in the 2007-2026 test)", reversion: "the spike-in-a-downtrend fade is retired (it lost 10.3% a trade over 284 trades in the 2007-2026 test)" },
  bounce: { reversion: "the washout bounce buys calls of about 0.3 delta, about 21 days out, with a -60% stop" },
  stockStop: { technicals: "share trades stop 3 ATR under the entry instead of at the setup's own stop or 2 ATR" },
  size: { "*": "option trades buy about $2,000 of premium instead of one contract (results in % are unchanged; the dollar totals now count every trade about the same)" },
  fillBasis: { "*": "new option trades book the ask going in and the bid coming out (they booked the mid both ways before); stops and targets still fire on the mid, only the booked result changes" },
  riskSize: { "*": "each trade is sized to risk about the budget (whole premium for options expiring within 30 days, premium x stop x 1.25 for longer ones, entry minus stop for shares), 1 to 10 contracts; a contract dearer than twice the budget is not bought, and a call side buys shares instead" },
  conviction: { "*": "the risk size is multiplied by a stated conviction read (score over the bar, the Allocator's read, the IV band, the spread, and what is already open in the name and its sector group), 0.5x to 2x; the flat risk size is kept beside it" },
  tecShares: { technicals: "shares only: the squeeze's up side buys shares, and the squeeze's down side and the downtrend rally fade (puts) are retired" },
  crashStand: { reversion: "the washout bounce stands aside when the prior five sessions include a one-day drop of 7% or more (flagged trades lost 12.6% a trade on real implied volatility, both halves)" },
  fearBounce: { reversion: "a labeled test: the extreme-fear bounce buys one call plus a shares twin when fear and greed is under 25, with the crash stand-aside built in" },
  convNoScore: { reversion: "conviction sizing leaves out the setup score (in the 2007-2026 test Reversion's 80-84 scores lost 5.2% a trade, worse than lower scores), so the size comes from the Allocator, the option price and what is already open", macro: "conviction sizing leaves out the setup score (in the 2007-2026 test Macro's 75-79 scores lost 4.1% a trade, worse than lower scores), so the size comes from the Allocator, the option price and what is already open" },
  runInShares: { earnings: "the pre-earnings run-in's up side buys shares when the stock's options are rich or very rich against its own history (it bought calls, and skipped very rich options), and calls otherwise; still closed before the report" },
  funPuts: { fundamentals: "puts on up to the five worst-ranked names (was two), calls still on the three best, eight slots in all" },
  newsGate: { "*": "a new long (call or shares) is not opened while the name's news volume is at least twice its usual with the tone souring (24-hour tone at least 1 point under the six days before), and a new put is not opened while the tone is brightening by as much; the skipped trade is tracked as a shadow trade so the gate can be scored" },
  eventGate: { "*": "the event gate: a high-impact company event from the news read (a major surprise, news that lasts quarters, or a stated size large next to the company; from the last 3 days, or 14 for news that lasts quarters) that the price has not taken in yet blocks new trades against it, a bad one new longs and a good one new puts; it is taken in once the stock's own move since the story's first report (after the market and its own group) is about one of its usual own daily moves per point of surprise (at least 1% a point) its way; every item about one filing, call or story counts once; the skipped trade is tracked as a shadow trade so the gate can be scored" },
  scaleOut: {
    reversion: "scale-out: an option trade sells half its contracts the first time it is up 50% at the mid and holds the rest to its session limit, and a share trade sells a third of its shares the first time the stock is 2 ATR (at entry) over its entry; once a trade, with at least two contracts or three shares",
    macro: "scale-out: an option trade sells half its contracts the first time it is up 50% at the mid and holds the rest to its session limit, and a share trade sells a third of its shares the first time the stock is 2 ATR (at entry) over its entry; once a trade, with at least two contracts or three shares",
    "*": "scale-out: a share trade sells a third of its shares the first time the stock is 2 ATR (at entry) over its entry and holds the rest to its own exits; once a trade, with at least three shares",
  },
  // The strategy review pack (2026-12-02).
  fearPutBrake: { "*": `no new put while CNN fear and greed reads under ${REVIEW.fearPutBelow} (a stale reading, or one more than ${BOOK.fearMaxAgeDays} days old, does not count); the skipped put is tracked as a shadow trade (a Fundamentals put is read again at the next run instead). In the Nov 2026 loss review 6 of 8 losing puts were bought after the Nov 20 low with fear and greed at 9 to 19` },
  reliefTape: {
    downside: "while the Top Picks call relief is on (the tape reads risk-off on rates, oil and other non-stock votes for 5+ sessions while the indexes, VIX, credit and breadth are not risk-off) no new put opens; the skipped put is tracked as a shadow trade",
    "*": "while the Top Picks call relief is on (the tape reads risk-off on rates, oil and other non-stock votes for 5+ sessions while the indexes, VIX, credit and breadth are not risk-off) new longs keep their full size instead of the risk-off tape cut",
  },
  oppositeHalf: { "*": `a new trade on the other side of a name another engine or Top Picks already holds (a long against a put, a put against a long) is bought at ${REVIEW.oppositeMult}x its size, never under one contract or share` },
  // With an account value read, nav-sizing.mjs measures the cap on the
  // account (NAV.themePct, 10%, Owner 2026-12-04); kept as text here so this
  // file does not import nav-sizing.mjs.
  themeCap: { "*": `a new long on a stock is held back while its sector group's open signal-engine longs already cost 10% of the account (with an account value read; without one, ${REVIEW.theme.capPct}% or more of the signal engines' open long cost, with at least ${REVIEW.theme.minOpen} longs open); funds and paper trials are not held back; the skipped trade is tracked as a shadow trade` },
  dipLadder: { reversion: `stepped dip ladder: a name it holds from the washout bounce or the capitulation day is bought again in shares, at ${REVIEW.dip.addBudgetX}x the risk budget, each time the price is ${REVIEW.dip.stepAtr} ATR (the first buy's) under the last buy, while the first buy is open and within ${REVIEW.dip.window} sessions of it, with the stock still above its 200-day and not down ${REVIEW.dip.crashPct}% or more today; ${REVIEW.dip.maxSteps} buys a name at most, so one name carries at most two risk budgets. Each add has its own 2 ATR stop and the first buy's target. The RSI(2) dip trial and the extreme-fear test keep their own tested rules` },
  ivVehicle: { "*": "with an option plus a shares twin, a long whose options are rich or very rich against the stock's own history buys the shares only (cheap and normal options keep the call and the twin)" },
  learnMeasure: { "*": "the learning layer is measure-only: it keeps recording what it would do (pauses, mutes, market-type stand-downs, bar moves) on a side read but holds nothing back; the entry bar stays at its base, and a setup that starts on shadow still starts trading when its shadow record proves it. On the 2007-2026 bench learning cost about $78,000" },
  twinBudget: { "*": `one budget per signal: an option trade with a shares twin sizes the option on ${Math.round(TWIN.optionShare * 100)}% of the risk budget and the twin on the other ${Math.round((1 - TWIN.optionShare) * 100)}%, so the pair risks one budget (each leg used to take a whole budget); a signal that buys only the option or only the shares keeps the whole budget, and the too-dear check still reads the whole budget` },
  funSharesOnly: { fundamentals: "shares only: the top of the rank buys shares and never a call (the Owner Settings instrument choice no longer adds a call or a shares twin here), and the bottom-of-rank puts are retired. On the 2011-2026 bench the top-of-rank shares made about $261,000 (t 4.5) where calls at 0.62 delta made about $25,000 (t 0.2) and at the 0.36-0.45 delta the $5,000 contract ceiling actually bought lost $60,000 to $80,000; puts lost at every delta tested (about -$19,000 to -$85,000, t -2.2 to -3.7). Open calls and puts keep their own exits" },
  funStockPay: { fundamentals: "the rank's free cash flow yield is read after stock-based pay (the cash-flow statement adds pay in shares back, though it dilutes owners or is bought back with cash); the reported figure is still used for a stock whose four newest quarters do not carry both numbers" },
  // The order flow clean-up (2026-12-22).
  flowNoShortVol: { flow: "FINRA short-sale volume scores nothing: the short squeeze's +3 points and the flow score's -0.5 vote are zero, because that number mixes in market makers' own short sales, and in published tests heavy short volume came before slightly lower returns, not a squeeze (0.01% to 0.02% a day in large stocks, too small for a vote). The squeeze keeps its short interest, covering, price, volume and borrow parts, a stock the vote used to mark down now reads 0 there like any other stock, so no bar moves, and the number is still logged as a test signal" },
  flowWallTarget: { flow: "the gamma set-up keeps its entry rule but its shares sell at the usual target, 3 ATR over the entry, instead of at the call wall. In 13 scans from May 27 to June 12, 2026, 68% of 147 stocks within 4% under their call wall reached it within 7 sessions, against 70% of other stocks for a level the same distance away, so the wall did not pull the price; it also sat about 0.75 ATR up against a 2 ATR stop, a small gain for a larger risk" },
  coreResize: {
    trend: "with sizes set from the account, a fund that stays in the month's target is topped up to the month's size when it is more than 20% under it, and never trimmed. First at the January 2027 check. Before, a kept holding kept the dollars it opened with, for as long as it stayed",
    momentum: "with sizes set from the account, a holding that stays in the month's target is brought back to the month's size when it is more than 20% away from it: more is bought when it is under, part is sold when it is over. First at the January 2027 check. Before, a kept holding kept the dollars it opened with, for as long as it stayed", rotation: "with sizes set from the account, a holding that stays in the month's target is brought back to the month's size when it is more than 20% away from it: more is bought when it is under, part is sold when it is over. First at the January 2027 check. Before, a kept holding kept the dollars it opened with, for as long as it stayed" },
  coreWeekly: {
    trend: "the engine's money is in four equal parts, each with its own monthly check, at the month-end close and 5, 10 and 15 sessions after it, so about a quarter is checked and traded each week, and the parts can hold different funds. Every part follows the same rules on its own quarter, the volatility target and the size check included. The January 4, 2027 check still moved the whole engine; the first quarter is checked at the January 8 close. Before, everything hung on one day of the month: on 2007-2026 prices the same rules earned 8.9% to 12.1% a year depending on that day alone. It missed its test (0.47 point a year above the average check day, where the limit was 0.25) and went in by the owner's choice",
    momentum: "the engine's money is in four equal parts, each with its own monthly check, at the month-end close and 5, 10 and 15 sessions after it, so about a quarter is checked and traded each week. Every part follows the same rules on its own quarter, the size check included. The January 4, 2027 check still moved the whole engine; the first quarter is checked at the January 8 close. Before, everything hung on one day of the month: on 2007-2026 prices the same rules earned 6.9% to 14.2% a year (S&P 500 members) depending on that day alone",
    rotation: "the engine's money is in four equal parts, each with its own monthly check, at the month-end close and 5, 10 and 15 sessions after it, so about a quarter is checked and traded each week. Every part follows the same rules on its own quarter, the size check included. The January 4, 2027 check still moved the whole engine; the first quarter is checked at the January 8 close. Before, everything hung on one day of the month: on 2007-2026 prices the same rules earned 8.2% to 11.0% a year depending on that day alone" },
  evGate: { "*": "the entry EV gate: a new option trade whose expected gain at entry (the chance-of-profit simulation at the option's own IV through its real exits, ask in and bid out, with the setup's forecast move) is under -1% is not bought; the call side buys shares instead when the shares twin rates better, a put is skipped, a setup whose 2007-2026 history test made +5% a trade or more over 100 or more option trades is exempt (the estimate cannot see a setup's own edge), and the skipped trade is tracked as a shadow trade" },
  creditGate: { "*": "the credit gate: a stock whose own bonds (iShares USIG and HYG holdings, spread over Treasuries) read as distress (1,000bp or more, or 100bp or more wider than the market in five sessions) opens no new long, and one whose spread reads as a warning (500bp or more, or widening hard against the market) buys a new long at half size; puts are untouched, a stock with no bonds in the funds is never held back, and the skipped trade is tracked as a shadow trade" },
  storylineGate: { "*": "the storyline gate: a company whose running storyline (its news events and stories joined across days by subject) is escalating on bad news from the last 5 days opens no new long when the storyline is major, and buys a new long at 0.5x its size when it is serious, never under one contract or share; the skipped trade is tracked as a shadow trade, a put is never touched, and a name with no storyline is never held back" },
  tapeSize: { "*": "new longs (calls and shares) are sized down with the Top Picks market tape: its own de-gross multiplier (0.8x on a fragile tape, 0.6x to 1x risk-off by stress, 0.4x severe risk-off); puts keep their full size" },
  loserBrake: { "*": "the loser brake: a setup whose own record (the 2007-2026 history test on real option prices plus every live and shadow close since) has 30 or more closes and a t value under -1 trades at half size, never under a quarter of its size after the market tape and never skipped, so it keeps gathering live data; it only ever sizes down" },
  tecNoScore: { technicals: "conviction sizing leaves out the setup score (in the 2007-2026 test Technicals' 60-64 scores lost 0.84% a trade in both halves while its higher scores earned, so the score's 0.85x-1.25x step did not order results), so the size comes from the Allocator and what is already open" },
  vixPause: { "*": "no new long (call or shares) in a tech stock or a stock-index fund from a VIX jump while VIX is under 25 (up 20% in five sessions, or over 1.25x its 50-day average) until VIX closes back under its 50-day average; puts, paper trials and other names are untouched, and the skipped trade is tracked as a shadow trade" },
  hikePause: { "*": "no new long (call or shares) in a tech stock or a stock-index fund while the 2-year yield is 0.5 points or more over fed funds and QQQ is under its 200-day average (puts, paper trials and other names untouched; the skipped trade tracked as a shadow trade)" },
  momSectors: { momentum: "while QQQ closes a month under its 10-month average and SPY does not, the basket holds the three strongest non-tech sector funds (staples, health care, utilities, energy, financials, industrials, materials, consumer discretionary, real estate), ranked by their average 3, 6 and 12-month rise and each above its 10-month average and ahead of T-bills, at $10,000 each, instead of ten stocks" },
  volTarget: { momentum: "each new monthly holding is bought at min(1, 35% / the basket's trailing 126-session volatility) of its lot, the rest left in T-bills" },
  // The logic audit fixes (2026-11-21).
  dearFull: { downside: "a put is skipped as too dear only when one contract costs more than twice the full risk budget (it read the half and quarter budgets, so in extreme fear any put over $1,000 was skipped); the half sizes still set the number of contracts" },
  allocAdvise: { "*": "while the Allocator only advises, its read is recorded but no longer moves the conviction size (it sized setups up or down from the modeled-price history)" },
  heldSameSide: { "*": "the 0.75x name-held size cut counts only open trades on the same side, and not the Trend, Momentum and Rotation fund holdings" },
  slotRetry: { "*": "a signal turned away for no free slot or the run limit is still tracked as a shadow trade but can still open for real at a later run while the signal holds and room frees up (it is never shadowed twice)" },
  runInEarly: { earnings: "the pre-earnings run-in closes at whichever run comes first on its last day before the report (the 11:00 run too), so a late or missed afternoon run never holds it through the report" },
  // The bounce skip rules (2026-11-22).
  bounceSkip: { reversion: "the washout bounce and the RSI(2) dip trial open no new trade while VIX is under 30 and the market is grinding lower (SPY under its 50-day with more than 60% of covered names under theirs); with VIX at 30 or more both trade as before (in the 2007-2026 test those bounces lost money in both halves, while bounces with VIX 30+ made 2.44% a trade); a skipped washout bounce is tracked as a shadow trade" },
  // The trade audit fixes (2026-11-24).
  contractFit: { "*": "an option is taken from the expiry nearest the ideal only when its best strike is within 0.15 of the target delta; otherwise the best fit over the first four expiries in the window wins (it took the first expiry with any passing strike, so on 2026-11-23 a 0.50-delta put bought UNH at 0.70 delta with a 13.6% spread)" },
  liquidAnd: { "*": "a strike counts as liquid with open interest of 50 and at least 10 contracts traded today, or open interest of 100 (it passed with open interest of 50 or 10 traded, so one busy day let open interest of 3 or 4 through)" },
  shareRisk: { "*": "a risk-sized share trade counts at least 1 ATR, or 2% of the price, of risk a share, so a stop close to the entry cannot buy a very large position (with the $250,000 cap a 1% stop bought about $200,000 of stock, and a 5% gap through it lost about five times the budget); the stop itself is unchanged" },
  // The exit pack (2026-11-27).
  optTimeExits: {
    reversion: "option trades have no premium take-profit or stop and no stock target or stop: each is held for its setup's sessions (5), closing earlier only on a thesis break or the pre-expiry day; with no stop each is risk sized on its whole premium. The extreme-fear bounce test keeps its own exits. On the 2007-2026 bench (calibrated option prices) these exits beat the +30% / -35% ones at today's costs, at 12-point costs and on the older prices, though random entries in the same stocks held the same way gained most of it (the engine beat 15 of 20 random books), so the gain is mostly the hold, not the timing",
    macro: "option trades have no premium take-profit or stop and no stock target or stop: each is held for its setup's sessions (12, the event drift 5), closing earlier only on a thesis break or the pre-expiry day; with no stop each is risk sized on its whole premium. On the 2007-2026 bench Macro's option losses came from its fixed exits: with these, sized on the whole premium, it went from about -$65,000 to about +$12,000 (and from about -$171,000 to about -$10,000 at 12-point costs)",
  },
  reactionLogged: { macro: "the event desk's reaction trade (SPY after a CPI or jobs surprise) is logged and scored at its exit, not traded. The engine can only trade it from the 11:00 ET run on, once most of the move is over. Replayed on past reports from SPY's open that day to the next open it won 1 of 10 and lost 0.35% of SPY's price on average; ten cases are too few to prove it loses, so the log goes on" },
  runInDear: { earnings: "the pre-earnings run-in buys shares alone when the options are very rich against the stock's own history, as its text says. Since 2026-12-02, when a call plus shares became the default, it bought nothing then. A repair, not an edge: option prices are stored since May 2026 only, too short to test it" },
  tecNoTarget: { technicals: "share trades have no price target: the 3 ATR stop and the session limit stay, so a winner runs until the stop, a thesis break or the last session (on the 2007-2026 bench about +$19,000 more)" },
  // The quantamental pack (2026-11-28). Bench: point-in-time SEC numbers,
  // 2011-2026, the live entry rules (daily entries from the 8 at each end,
  // slots, one trade per stock per rank month).
  funPutsDown: { fundamentals: "puts on up to three of the worst-ranked names (was five), and only while the stock is in a downtrend: a close under its 50-day average, the 50-day under the 200-day and lower than 10 sessions ago. On the bench every put rule tested lost 7% to 15% a trade, and puts on randomly ranked stocks lost the same, so the rank has shown no skill on the put side; the downtrend rule halves how often puts trade (from about -$177,000 to about -$85,000 over 2011-2026). They are kept, small, to gather live data" },
  funShares: { fundamentals: "the top of the rank buys shares instead of calls: a 3 ATR stop under the entry, no price target, held up to 60 sessions or until the stock leaves the top third. On the bench these share trades made about 5% a trade ($261,000 over 2011-2026) against about 2% ($25,000) for the calls (about 1.3% a trade more than every covered stock held on the same days, so most of the dollars are the list's own rise), and a 3 ATR target cut the shares to about 1% a trade" },
  funWeights: { fundamentals: "the rank weighs earnings power 60%, quality 30% and price 10% (was 40 / 30 / 30): on point-in-time numbers cheapness ranked our stocks backwards (the cheap third trailed the dear third by about 18% a year), and 60 / 30 / 10 made the most on the top-of-rank share trades (about 6% a trade, though still not past the bench's bar for a proven edge). Every stock is ranked again on the day the weights change, so a held stock that leaves its third then closes as rank-out" },
});
// Each signal engine's rules before the fixes (rules 2).
const RULES_BEFORE = freeze({
  earnings: freeze({ n: 2, date: "2026-11-17", note: "New rules: the post-earnings drift's call side buys shares instead of a call ($5,000 of stock, stop 2 ATR under the entry, target 3 ATR over it, 20 sessions at most). Puts and the run-in stay options." }),
  macro: freeze({ n: 2, date: "2026-11-17", note: "New rules: the VIX-curve-back-to-normal setup is dropped (it lost 11.6% a trade over 128 trades in the 1971-2026 history test), and the gold and Asia-fund setups buy fund shares on the up side instead of calls." }),
  technicals: freeze({ n: 2, date: "2026-11-17", note: "New rules: the trend pullback and the range breakout buy shares instead of calls ($5,000 of stock, the setup's own stock stop or 2 ATR under the entry, 3 ATR target, 20 sessions at most). The squeeze and every put stay options." }),
  fundamentals: freeze({ n: 2, date: "2026-11-16", note: "New rules: one standing rank of every covered stock (calls on the best three, puts on the worst two, swapped only when a holding leaves the top or bottom third) replaced the three-week window after each report. Trades opened under the first rules keep their own exits." }),
  flow: freeze({ n: 2, date: "2026-11-17", note: "New rules: bullish flow, the gamma set-up and the short squeeze buy shares instead of calls ($5,000 of stock, stop 2 ATR under the entry, 3 ATR target or the call wall, 20 sessions at most). Bearish flow stays puts." }),
  reversion: freeze({ n: 2, date: "2026-11-17", note: "New rules: the capitulation-day bounce buys shares instead of a call ($5,000 of stock, the setup's own stop and 10-day target, 20 sessions at most). The washout bounce and every put stay options." }),
});

// The rules note an engine runs under, from the fixes that reach it: rules 3
// (the money-leak fixes of 2026-11-17), the paper trials on Reversion and
// Macro (rules 4, 2026-11-19) and then the honest paper trades (2026-11-19:
// rules 5 on Reversion and Macro, rules 4 on the others), each over the rules
// it replaced. The note lists only the fixes
// that are on. `before` is the rules it replaced, so an engine a step or two
// behind logs every skipped note in one change (adoptRules); `key` names the
// fixes that reach this engine (and an Owner Settings instrument choice), so
// switching one off or on is logged as a rule change too (the record splits
// there), with `switchNote` as its text. While risk sizing is on, the $2,000
// premium size is not in force and is left out.
const INST_WORDS = freeze({ options: "options only", shares: "shares on the up side (puts stay options)", both: "an option plus a shares twin on the up side" });
function fixRules(id, on = ALL_FIXES, inst = null, trialsOn = ALL_TRIALS, maxQty = BOOK.riskMaxQty, putMaxQty = BOOK.putMaxQty, caps = null, leads = LEAD_DEFAULT) {
  const partOf = (f) => FIX_PARTS[f][id] || FIX_PARTS[f]["*"];
  // The live data pack (step 5) and the downtrend pack (step 6) are keyed and
  // noted by their own layers (packRules).
  const reach = ENGINE_FIX_IDS.filter((f) => FIX_STEP[f] < 5 && on[f] && partOf(f) && !(f === "size" && on.riskSize) && !(f === "conviction" && !on.riskSize));
  // Rules 3 as adopted on 2026-11-17 (the $2,000 size included while its
  // switch is on, even when risk sizing has replaced it since).
  const r3 = ENGINE_FIX_IDS.filter((f) => FIX_STEP[f] === 3 && on[f] && partOf(f)), r4 = reach.filter((f) => FIX_STEP[f] === 4);
  const instPart = inst && INST_WORDS[inst] ? `the owner chose ${INST_WORDS[inst]} for every setup` : null;
  const parts = [...reach.map(partOf), ...(instPart ? [instPart] : [])];
  const key = `fixes:${reach.join(",")}${inst ? `|inst:${inst}` : ""}`;
  const switchNote = parts.length
    ? `Rule changes switched in Owner Settings. On now: ${parts.join("; ")}.`
    : "Rule changes switched off in Owner Settings: back to the rules before the money-leak fixes.";
  const rules3 = r3.length ? freeze({ n: 3, date: "2026-11-17", note: `New rules (the money-leak fixes): ${r3.map(partOf).join("; ")}.`, before: RULES_BEFORE[id] }) : RULES_BEFORE[id];
  // The paper trials (rules 4 on Reversion and Macro, #870) sit under the
  // honest paper trades, which take the next number on every engine they
  // reach (5 there, 4 elsewhere, never under 4), so the record splits on
  // their own date.
  const base = trialRules(freeze({ ...rules3, key, switchNote }), id, trialsOn, "under");
  const honest = !r4.length && !instPart ? base
    : freeze({ n: Math.max(4, (base.n || 1) + 1), date: "2026-11-19", note: `New rules (honest paper trades): ${[...r4.map(partOf), ...(instPart ? [instPart] : [])].join("; ")}.`, before: base, key: base.key, switchNote: base.switchNote });
  const live = packRules(capRules(honest, on, maxQty, caps), id, on, LIVE_PACK);
  // The downtrend pack is the newest layer, so it sits on top (a running
  // engine logs every note over the number it is on, oldest first).
  const down = packRules(trialRules(live, id, trialsOn, "top"), id, on, downPack(on, maxQty, putMaxQty, caps));
  // The scorecard pack (2026-11-21) and then the VIX and rates pack (same
  // day, merged after it) are the newest layers: the latter's paper trial
  // (the VIX-rollover buy on Macro) and then its fixes.
  const card = packRules(down, id, on, SCORE_PACK);
  const hedge = packRules(trialRules(card, id, trialsOn, "hedge"), id, on, HEDGE_PACK);
  // The logic audit fixes (2026-11-21), then the bounce skip rules
  // (2026-11-22), the newest layer.
  const bounce = packRules(packRules(hedge, id, on, AUDIT_PACK), id, on, BOUNCE_PACK);
  // The bigger size limits (2026-11-23), the trade audit fixes (2026-11-24),
  // then more trades a run, the newest layer.
  // The exit pack (2026-11-27) on Reversion, Macro and Technicals, and the
  // earnings straddle trial (2026-11-27) on Earnings, then the quantamental
  // pack (2026-11-28) on Fundamentals, the newest layer.
  const exit = trialRules(packRules(runLimitRules(packRules(sizeLimitRules(bounce, on, maxQty, putMaxQty, caps), id, on, TRADE_PACK), id), id, on, EXIT_PACK), id, trialsOn, "event");
  // The news events pack (2026-11-29), the company credit pack
  // (2026-12-01), then the management pack and the lead engines (same day),
  // the newest layers.
  // Bigger budget and more room (2026-12-01) on top of everything.
  const room = roomRules(leadRules(packRules(packRules(packRules(packRules(exit, id, on, QUANT_PACK), id, on, EVENT_PACK), id, on, CREDIT_PACK), id, on, MANAGE_PACK), id, leads), id, on);
  // The strategy review pack (2026-12-02) and its paper trials, then one
  // budget per signal (2026-12-03), then the technical analysis pack's paper
  // trials (2026-12-04, Technicals and Reversion), then the event desk's ideas
  // (2026-12-04, Earnings and Macro), the newest layer.
  // The entry EV gate (built 2026-12-02, live 2026-12-04), then Fundamentals
  // shares only (2026-12-07), the month-end trial (2026-12-22, Macro), then
  // stock pay as a cost (2026-12-22, Fundamentals), the order flow clean-up
  // (2026-12-22, Flow only), the storyline pack (2026-12-22), then the event
  // rules (2026-12-30, Macro only), then the run-in repair (2026-12-30,
  // Earnings only) on top of everything.
  return packRules(packRules(packRules(packRules(packRules(trialRules(packRules(packRules(trialRules(trialRules(packRules(trialRules(packRules(room, id, on, REVIEW_PACK), id, trialsOn, "review"), id, on, TWIN_PACK), id, trialsOn, "ta"), id, trialsOn, "desk"), id, on, EV_PACK), id, on, FUN_PACK), id, trialsOn, "month"), id, on, STOCK_PAY_PACK), id, on, ORDER_FLOW_PACK), id, on, STORY_PACK), id, on, EVENT_RULES_PACK), id, on, RUNIN_PACK);
}
// More trades a run (2026-11-23, owner: "the signal engines should be able to
// open at most 15 instead of 5 new trades per run", then 20, and chose to
// raise each engine's own per-run limit by one so the engines can reach it): a dated rules step
// on every signal engine, so the record splits on the day. Entry bars, slots
// and every other rule are unchanged; only how many passing trades one run
// may open. The book-wide number is an Owner Settings value (ENGINES_PER_RUN_TOTAL).
export const RUN_LIMIT_BEFORE = freeze({ earnings: 2, macro: 1, technicals: 2, fundamentals: 1, flow: 1, reversion: 2, downside: 1, book: 5 });
function runLimitRules(base, id) {
  const was = RUN_LIMIT_BEFORE[id];
  if (was == null) return base;
  return freeze({
    n: (base.n || 1) + 1, date: "2026-11-23",
    note: `New rules (more trades a run): up to ${was + 1} new trades a run from this engine (was ${was}), and up to ${BOOK.perRunTotal} a run across the signal engines unless set in Owner Settings (was ${RUN_LIMIT_BEFORE.book}). Entry bars, slots and sizes are unchanged: only passing setups that a run turned away for room now open.`,
    before: base, key: base.key, switchNote: base.switchNote,
  });
}
// The bigger size limits (2026-11-23, owner: "Options up to 200 contracts
// per trade or a limit of $200,000 whichever first", puts "100 contracts or
// a limit of $100,000", shares "at most $250,000"): a dated rules step on
// every signal engine while risk sizing is on, so the record splits on the
// day the caps took effect. Its key is the layer below's (the caps are
// already in it), so a later change in Owner Settings is a rule change too.
function sizeLimitRules(base, on, maxQty, putMaxQty, caps = null) {
  if (!on.riskSize) return base;
  const cap = normalizeMaxQty(maxQty), prem = normalizePremiumUsd(caps?.maxPremiumUsd), shares = normalizeSharesMaxUsd(caps?.sharesMaxUsd);
  const putCap = Math.min(cap, normalizePutMaxQty(putMaxQty)), putPrem = Math.min(prem, normalizePutPremiumUsd(caps?.putMaxPremiumUsd));
  const puts = putCap < cap || putPrem < prem ? `; a risk-sized put 1 to ${putCap} contract${putCap === 1 ? "" : "s"} and at most ${usdWords(putPrem)} (was 1 to ${BOOK.putMaxQtyBefore})` : "";
  return freeze({
    n: (base.n || 1) + 1, date: "2026-11-23",
    note: `New rules (bigger size limits): ${capWords(cap)} and at most ${usdWords(prem)} of premium, whichever comes first (was 1 to ${BOOK.riskMaxQtyBefore23}, no premium cap)${puts}; a risk-sized share trade buys at most ${usdWords(shares)} of stock (was ${usdWords(BOOK.sharesMaxUsdBefore)}). Trades already open keep their size; the risk budget and the conviction multiplier still set most sizes.`,
    before: base, key: base.key, switchNote: base.switchNote,
  });
}
// An engine born after the fixes (Downside puts) keeps its own first rules,
// with only the logic audit fixes that reach it layered on top.
function ownRules(id, first, on = ALL_FIXES) {
  return packRules(packRules(packRules(roomRules(packRules(packRules(runLimitRules(packRules(packRules(first, id, on, AUDIT_PACK), id, on, TRADE_PACK), id), id, on, EVENT_PACK), id, on, CREDIT_PACK), id), id, on, REVIEW_PACK), id, on, EV_PACK), id, on, STORY_PACK);
}
// Core rebalance (2026-12-22, owner: "implement 1-3" from the engines and
// backtesting research; docs/engines.md "Core rebalance"). At each monthly
// check a core holding that stays in the target is brought back to the
// month's size when it is more than `add` under it (more is bought) or `trim`
// over it (part is sold). Only with per-engine sizing on (an account value),
// and from the December 2026 month-end on, so the first one is Monday
// 2027-01-04. The Trend follower never trims: on the 2008-2026 bench cutting
// its winner cost it return. `minUsd` = no order smaller than this.
export const CORE_RESIZE = freeze({ from: "2026-12", minUsd: 1000,
  engines: freeze({ trend: freeze({ add: 0.2, trim: null }), momentum: freeze({ add: 0.2, trim: 0.2 }), rotation: freeze({ add: 0.2, trim: 0.2 }) }) });
// The weekly parts (2027-01-11; the owner picked "From January 11" on the
// card of 2026-12-22, from the quant fund research; docs/engines.md "Core
// engines in weekly parts"). `days`: sessions after the month-end close each
// part is checked on; it trades at the first run after that close. The
// January 4, 2027 check is still the whole engine at once; from `from` on
// every lot is counted in parts, and the first part to move is the one
// checked at the January 8 close. The Trend follower missed the test: on
// 2007-2026 prices its parts landed 0.47 point a year above the average check
// day, past the 0.25 set before the test. It went in by the owner's choice
// ("Include Trend", 2026-12-28).
export const CORE_WEEKLY = freeze({ from: "2027-01-11", days: freeze([0, 5, 10, 15]) });
const coreResizeOf = (id) => freeze({ ...CORE_RESIZE.engines[id], from: CORE_RESIZE.from, minUsd: CORE_RESIZE.minUsd });
// The core engines' rules: their first rules with the VIX and rates pack on
// top (Momentum's sector switch and volatility target; the Trend follower
// and the rotation have none), then the core rebalance, then the weekly parts.
const CORE_RULES = freeze({
  trend: freeze({ n: 1, date: "2026-11-17", note: "First rules: dual momentum with a T-bill fallback, checked once a month." }),
  momentum: freeze({ n: 1, date: "2026-11-17", note: "First rules: the ten strongest stocks by 12-1 momentum, re-picked monthly, Treasuries or T-bills while the S&P 500 is under its 10-month average." }),
  rotation: freeze({ n: 1, date: "2026-11-20", note: "First rules (a live paper test): the three strongest of ten funds by their average 3, 6 and 12-month rise, each above its 10-month average and ahead of T-bills over 12 months, re-picked monthly; an empty place stays in T-bills." }),
});
function coreRules(id, on = ALL_FIXES) {
  return packRules(packRules(packRules(CORE_RULES[id], id, on, HEDGE_PACK), id, on, COREBAL_PACK), id, on, COREWEEKLY_PACK);
}
// A pack of fixes that came in on one day (the live data pack, step 5; the
// downtrend pack, step 6, both 2026-11-20): the pack's fixes that reach this
// engine, on top of everything above, as the next rules number dated the day
// they came in. `key` gains "|<tag>:" and the fixes that are on (plus any
// extra the pack carries, such as the put cap), so switching one in Owner
// Settings is logged as a rule change.
const LIVE_PACK = freeze({ step: 5, tag: "live", name: "live data pack", date: "2026-11-20" });
const SCORE_PACK = freeze({ step: 7, tag: "card", name: "scorecard pack", date: "2026-11-21" });
const HEDGE_PACK = freeze({ step: 8, tag: "hedge", name: "VIX and rates pack", date: "2026-11-21" });
const AUDIT_PACK = freeze({ step: 9, tag: "audit", name: "logic audit fixes", date: "2026-11-21" });
const BOUNCE_PACK = freeze({ step: 10, tag: "bounce", name: "bounce skip rules", date: "2026-11-22" });
const TRADE_PACK = freeze({ step: 11, tag: "trade", name: "trade audit fixes", date: "2026-11-24" });
const EXIT_PACK = freeze({ step: 12, tag: "exit", name: "exit pack", date: "2026-11-27" });
const QUANT_PACK = freeze({ step: 13, tag: "quant", name: "quantamental pack", date: "2026-11-28" });
const EVENT_PACK = freeze({ step: 14, tag: "events", name: "news events pack", date: "2026-11-29" });
const CREDIT_PACK = freeze({ step: 15, tag: "credit", name: "company credit pack", date: "2026-12-01" });
const MANAGE_PACK = freeze({ step: 16, tag: "manage", name: "management pack", date: "2026-12-01" });
const REVIEW_PACK = freeze({ step: 17, tag: "review", name: "strategy review pack", date: "2026-12-02" });
const TWIN_PACK = freeze({ step: 18, tag: "twin", name: "one budget per signal", date: "2026-12-03" });
const EV_PACK = freeze({ step: 19, tag: "ev", name: "entry EV gate", date: "2026-12-04" });
const FUN_PACK = freeze({ step: 20, tag: "funshares", name: "Fundamentals shares only", date: "2026-12-07" });
const STOCK_PAY_PACK = freeze({ step: 21, tag: "stockpay", name: "stock pay counted as a cost", date: "2026-12-22" });
const ORDER_FLOW_PACK = freeze({ step: 24, tag: "orderflow", name: "order flow clean-up", date: "2026-12-22" });
const COREBAL_PACK = freeze({ step: 25, tag: "corebal", name: "core rebalance", date: "2026-12-22" });
const STORY_PACK = freeze({ step: 22, tag: "story", name: "storyline pack", date: "2026-12-22" });
// Dated the day it merges (planned: 2026-12-30; its rule card has the same date).
const EVENT_RULES_PACK = freeze({ step: 27, tag: "eventrules", name: "event rules", date: "2026-12-30" });
const RUNIN_PACK = freeze({ step: 37, tag: "runin", name: "run-in repair", date: "2026-12-30" });
const COREWEEKLY_PACK = freeze({ step: 28, tag: "coreweekly", name: "weekly parts", date: "2027-01-11" });
// The lead engines (2026-12-01, Owner Settings ENGINES_LEAD): a lead engine
// takes the next rules number dated the day it was named; an engine that can
// be a lead carries "|lead:" in its key, so naming or dropping it in Owner
// Settings is logged as a rule change and the record splits there.
function leadRules(base, id, leads = LEAD_DEFAULT) {
  if (!LEAD_ENGINES.includes(id)) return base;
  const on = leads.includes(id), L = BOOK.lead;
  const part = `lead engine: a share trade on a setup the Allocator rates above normal buys ${L.mult}x its size (conviction times the lead step at most ${L.combinedMax}x; never on a trade the loser brake cut), with ${L.slots} more slots and ${L.perRun} more new trade a run for those trades; it switches itself off after ${L.offN} such trades close with a negative average and a t value under ${L.offT}`;
  const key = `${base.key ?? ""}|lead:${on ? 1 : 0}`;
  const switchNote = `${base.switchNote || "Rules switched in Owner Settings."}${on ? ` Lead engine on: ${part}.` : " Not a lead engine."}`;
  if (!on) return freeze({ ...base, key, switchNote });
  return freeze({ n: (base.n || 1) + 1, date: "2026-12-01", note: `New rules (${part}).`, before: base, key, switchNote });
}
// Bigger budget and more room (2026-12-01, owner: "raise the risk budget to
// $10,000", "the contract price ceiling we can raise to $5,000",
// "technicals can be raised to 10 max, fundamental too"): a dated rules step
// on every signal engine (the budget reaches them all), the newest layer, so
// the record splits on the day. Its key is the layer below's: the budget is
// an Owner Settings number, and the slots have no switch.
export const ROOM_BEFORE = freeze({ riskUsd: 2000, maxCostBefore: 4000, slots: freeze({ technicals: 5, fundamentals: 6 }), sideSlots: freeze({ fundamentals: freeze({ call: 3, put: 3 }) }) });
// The room from that day; the registry below reads it (ENGINES is built after
// this layer runs for Downside puts, so the layer reads this, not ENGINES).
export const ROOM_NOW = freeze({ slots: freeze({ technicals: 10, fundamentals: 10 }), sideSlots: freeze({ fundamentals: freeze({ call: 5, put: 5 }) }), budgetX: freeze({ downside: 0.5 }) });
function roomRules(base, id, on = ALL_FIXES) {
  const bx = ROOM_NOW.budgetX[id];
  // With the quantamental pack's put rule off, Fundamentals' slots come from
  // the older switches (UNDO_AFTER), so the note leaves the slots out.
  const slotsHere = !(id === "fundamentals" && on && on.funPutsDown === false);
  const parts = [`the default risk budget is ${usdWords(BOOK.riskUsd)} a trade (was ${usdWords(ROOM_BEFORE.riskUsd)}; an Owner Settings value still wins)${bx ? `, of which this engine risks ${Math.round(bx * 100)}%` : ""}, so one contract may cost up to ${usdWords(BOOK.maxCost)} (was twice the old budget, ${usdWords(ROOM_BEFORE.maxCostBefore)})`];
  const was = ROOM_BEFORE.slots[id], now = ROOM_NOW.slots[id], ss = ROOM_BEFORE.sideSlots[id], ns = ROOM_NOW.sideSlots[id];
  if (slotsHere && was != null && now != null) parts.push(`up to ${now} open trades (was ${was})${ss && ns ? `, ${ns.call} calls and ${ns.put} puts at most (was ${ss.call} and ${ss.put})` : ""}`);
  return freeze({
    n: (base.n || 1) + 1, date: "2026-12-01",
    note: `New rules (bigger budget and more room): ${parts.join("; ")}. Trades already open keep their size; the contract, premium and share caps and the open engine stock cap are unchanged.`,
    before: base, key: base.key, switchNote: base.switchNote,
  });
}
// The downtrend pack also carries the put cap (BOOK.putMaxQty, Owner Settings
// ENGINES_PUT_MAX_QTY) while risk sizing is on.
function downPack(on, maxQty, putMaxQty, caps = null) {
  // A put cap at or over the calls' cap is no cap of its own.
  const all = normalizeMaxQty(maxQty), put = Math.min(all, normalizePutMaxQty(putMaxQty));
  const allPrem = normalizePremiumUsd(caps?.maxPremiumUsd), putPrem = Math.min(allPrem, normalizePutPremiumUsd(caps?.putMaxPremiumUsd));
  const cap = on.riskSize && put < all ? put : null, prem = on.riskSize && putPrem < allPrem ? putPrem : null;
  const words = [cap ? `1 to ${cap} contract${cap === 1 ? "" : "s"}` : null, prem ? `at most ${usdWords(prem)} of premium` : null].filter(Boolean);
  return freeze({ step: 6, tag: "down", name: "downtrend pack", date: "2026-11-20",
    extraKey: `${cap ? `|putcap:${cap}` : ""}${prem ? `|putprem:${prem}` : ""}`,
    extra: words.length ? `each risk-sized put buys ${words.join(", ")}${cap && prem ? ", whichever comes first" : ""} (calls keep the ${all}-contract, ${usdWords(allPrem)} caps)` : null });
}
function packRules(base, id, on, pack) {
  const partOf = (f) => FIX_PARTS[f]?.[id] || FIX_PARTS[f]?.["*"];
  const mine = ENGINE_FIX_IDS.filter((f) => FIX_STEP[f] === pack.step && partOf(f) && (FIX_ENGINES[f] || []).includes(id));
  if (!mine.length && !pack.extra) return base;
  const live = mine.filter((f) => on[f]), offLabels = mine.filter((f) => !on[f]).map((f) => `${ENGINE_FIXES.find((x) => x.id === f).label} is switched off`);
  const parts = [...live.map(partOf), ...(pack.extra ? [pack.extra] : [])];
  const key = `${base.key ?? ""}|${pack.tag}:${live.join(",")}${pack.extraKey || ""}`;
  const switchNote = `${base.switchNote || "Rules switched in Owner Settings."}${parts.length ? ` ${pack.name[0].toUpperCase()}${pack.name.slice(1)} on: ${parts.join("; ")}.` : ""}${offLabels.length ? ` ${offLabels.join("; ")}.` : ""}`;
  if (!parts.length) return freeze({ ...base, key, switchNote });
  return freeze({ n: (base.n || 1) + 1, date: pack.date, note: `New rules (${pack.name}): ${parts.join("; ")}.`, before: base, key, switchNote });
}
// The contract cap (2026-11-20, owner: "both to 25 and we can raise or lower
// in owner settings"). Under risk sizing the cap of 10 set the size of about
// two option trades in three in the history test, so the conviction
// multiplier could rarely move it. A cap other than the old 10 is the next
// rules number, dated the day it came in; the cap is in the rules `key`, so
// changing Owner Settings ENGINES_MAX_QTY later is logged as a rule change
// and the record splits there.
const capWords = (cap) => `each risk-sized option trade buys 1 to ${cap} contract${cap === 1 ? "" : "s"}`;
const usdWords = (x) => "$" + Math.round(x).toLocaleString("en-US");
// The premium and share caps (2026-11-23, owner: options "up to 200
// contracts per trade or a limit of $200,000 whichever first", shares "at
// most $250,000"): both are in the rules key, so changing either in Owner
// Settings is logged as a rule change and the record splits there.
const sizeCapWords = (cap, caps) => `${capWords(cap)} and at most ${usdWords(normalizePremiumUsd(caps?.maxPremiumUsd))} of premium, whichever comes first; a risk-sized share trade buys at most ${usdWords(normalizeSharesMaxUsd(caps?.sharesMaxUsd))} of stock`;
function capRules(honest, on, maxQty, caps = null) {
  if (!on.riskSize) return honest;
  const cap = normalizeMaxQty(maxQty), was = BOOK.riskMaxQtyBefore;
  const key = `${honest.key ?? ""}|cap:${cap}|prem:${normalizePremiumUsd(caps?.maxPremiumUsd)}|shcap:${normalizeSharesMaxUsd(caps?.sharesMaxUsd)}`;
  const switchNote = `${honest.switchNote || "Rules switched in Owner Settings."} Size range: ${sizeCapWords(cap, caps)}.`;
  if (cap === was) return freeze({ ...honest, key, switchNote });
  return freeze({
    n: (honest.n || 1) + 1, date: "2026-11-20",
    // The cap of that day (25 unless set lower; 200 since the 2026-11-23 step).
    note: `New rules (${cap > was ? "wider" : "narrower"} size range): ${capWords(Math.min(cap, BOOK.riskMaxQtyBefore23))} (was 1 to ${was})${cap > was ? ", so the risk budget and the conviction multiplier set the size instead of the cap" : ""}; the Riskier dial stops at the same cap.`,
    before: honest, key, switchNote,
  });
}
// Owner Settings ENGINES_PER_RUN_TOTAL (2026-11-23): a whole number from 1
// to BOOK.perRunTotalMax; anything else is the default (BOOK.perRunTotal).
export function normalizePerRunTotal(v) {
  const n = Number(v);
  return v != null && v !== "" && Number.isInteger(n) && n >= 1 && n <= BOOK.perRunTotalMax ? n : BOOK.perRunTotal;
}
// Owner Settings ENGINES_MAX_QTY: a whole number from 1 to BOOK.riskMaxQty;
// anything else is the default.
export function normalizeMaxQty(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= BOOK.riskMaxQty ? n : BOOK.riskMaxQty;
}
// Owner Settings ENGINES_PUT_MAX_QTY (2026-11-20): a whole number from 1 to
// BOOK.riskMaxQty; anything else is the default (BOOK.putMaxQty: 100 since
// 2026-11-23, 10 before).
export function normalizePutMaxQty(v) {
  const n = Number(v);
  return v != null && v !== "" && Number.isInteger(n) && n >= 1 && n <= BOOK.riskMaxQty ? n : BOOK.putMaxQty;
}
// Owner Settings ENGINES_MAX_PREMIUM_USD (2026-11-23): dollars of premium one
// risk-sized option trade may buy, 1,000 to 1,000,000; anything else is the
// default (BOOK.maxPremiumUsd, $200,000).
export function normalizePremiumUsd(v) {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 1000 && n <= 1000000 ? n : BOOK.maxPremiumUsd;
}
// Owner Settings ENGINES_PUT_MAX_PREMIUM_USD (2026-11-23): the premium cap
// on a put, $1,000 to $1,000,000; anything else is the default
// (BOOK.putMaxPremiumUsd, $100,000).
export function normalizePutPremiumUsd(v) {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 1000 && n <= 1000000 ? n : BOOK.putMaxPremiumUsd;
}
// Owner Settings ENGINES_SHARES_MAX_USD (2026-11-23): dollars of stock one
// risk-sized share trade may buy, 1,000 to 1,000,000; anything else is the
// default (BOOK.sharesMaxUsd, $250,000).
export function normalizeSharesMaxUsd(v) {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) && n >= 1000 && n <= 1000000 ? n : BOOK.sharesMaxUsd;
}
// The most contracts the premium cap lets one option trade buy at `cost1`
// dollars a contract (premium x 100): at least one, so the cap never skips
// a trade the risk budget allows (a contract over the cap is already skipped
// as too dear, at twice the risk budget).
export function premiumMaxQty(cost1, maxPremiumUsd) {
  const c = Number(cost1);
  if (!(c > 0)) return Infinity;
  return Math.max(1, Math.floor(normalizePremiumUsd(maxPremiumUsd) / c + 1e-9));
}
// The news gate (downtrend pack, 2026-11-20): the bake's GDELT read for the
// name (view.live.news from lib/policy-news: `nvr` news volume over the last
// 24 hours against the six days before; `ntn` the 24-hour tone minus the six
// days before, read only on a volume spike). A spike (twice the usual
// volume, GDELT_SPIKE_RATIO) with the tone down a point or more blocks a new
// long; with the tone up a point or more it blocks a new put. A name with no
// read (not covered, or stale) is never blocked: "no read" is not "no news".
export const NEWS_GATE = Object.freeze({ ratio: 2, tone: 1 });
export function newsBlock(news, side) {
  const nvr = Number(news?.nvr), ntn = Number(news?.ntn);
  if (news?.nvr == null || news?.ntn == null || !Number.isFinite(nvr) || !Number.isFinite(ntn) || nvr < NEWS_GATE.ratio) return null;
  const read = `${Math.round(nvr * 10) / 10}x its usual news volume, tone ${ntn > 0 ? "+" : ""}${Math.round(ntn * 100) / 100}`;
  if (side !== "put" && ntn <= -NEWS_GATE.tone) return `news gate: a news spike with a souring tone (${read}) blocks new longs`;
  if (side === "put" && ntn >= NEWS_GATE.tone) return `news gate: a news spike with a brightening tone (${read}) blocks new puts`;
  return null;
}
// The event gate (news events pack, 2026-11-29, owner: "make sure we are
// properly pricing in things. This helps our engines"): the structured news
// read's high-impact company events on the name (view.live.events, from
// lib/news-events.mjs engineEvents: a direction, medium or high confidence,
// on topic, from the last 3 days, or 14 for news that lasts quarters), each
// with its priced-in check (the stock's own move since the story's first
// report, after the market and its group, against its own usual daily move per
// point of surprise; lib/story-move.mjs, 2026-12-22). A negative event the
// price has not taken in yet ("no" or only "partly") blocks a new long; a
// positive one blocks a new put. Once the move has happened ("yes"), or the
// stock went the other way, or there is no move to read, nothing is blocked.
// The skipped trade is tracked as a shadow trade so the gate can be scored.
export const EVENT_GATE_STATES = Object.freeze(["no", "partly"]);
export function eventBlock(events, side) {
  const list = Array.isArray(events) ? events : [];
  const long = side !== "put";
  const hit = list.find((e) => e && Number.isFinite(Number(e.surprise)) && Number(e.surprise) !== 0 && (long ? Number(e.surprise) < 0 : Number(e.surprise) > 0) && EVENT_GATE_STATES.includes(e.priced));
  if (!hit) return null;
  const own = typeof hit.ownPct === "number" && Number.isFinite(hit.ownPct);
  const mv = own ? hit.ownPct : Number(hit.afterSpyPct);
  const pct1 = (x) => `${x > 0 ? "+" : ""}${Math.round(x * 10) / 10}%`;
  const grp = own && typeof hit.groupPct === "number" && Number.isFinite(hit.groupPct) ? `, which moved ${pct1(hit.groupPct)},` : "";
  const moved = Number.isFinite(mv) ? `, stock ${pct1(mv)} ${!own ? "after SPY" : hit.vs === "the market" || !hit.vs ? "after the market" : `against ${hit.vs}${grp}`} since` : "";
  return `event gate: ${String(hit.label || hit.type || "news").toLowerCase()} (surprise ${Number(hit.surprise) > 0 ? "+" : ""}${hit.surprise}, high impact) not priced in yet${moved} blocks new ${long ? "longs" : "puts"}`;
}
// The credit gate (company credit pack, 2026-12-01; ENGINES_CREDIT_GATE):
// the stock's own bond spread over Treasuries (lib/company-credit.mjs,
// creditGateRead). Distress holds back a new long (shadow-tracked); a
// warning (wide, or widening hard against the market) halves a new long's
// size. A put is never touched, and a stock with no bond read is never held
// back. Credit stress is a long's risk; a put on it is the bet it describes.
export const CREDIT_GATE = Object.freeze({ warnMult: 0.5 });
export function creditBlock(credit, side) {
  if (!credit || side === "put" || credit.level !== "distress") return null;
  const ch = Number.isFinite(Number(credit.chg5Bp)) ? `, ${Number(credit.chg5Bp) >= 0 ? "+" : ""}${Math.round(Number(credit.chg5Bp))}bp in 5 sessions` : "";
  return `credit gate: its bonds read as distress (${Math.round(Number(credit.spreadBp))}bp over Treasuries${ch}) blocks new longs`;
}
// The unlock gate (2026-12-22; Owner Settings ENGINES_UNLOCK_GATE): a
// prospectus share-unlock step that frees a tenth or more of the shares
// already trading (lib/market-dates.mjs LOCKUP_SCHEDULES, unlockGateFeed)
// holds back a new long from two sessions before it through its own
// session. A put is never touched. Shadow-tracked like the other gates.
export function unlockBlock(unlock, side) {
  if (!unlock || side === "put" || !(Number(unlock.pctOfFloat) >= 10)) return null;
  const when = Number(unlock.sessionsOut) === 0 ? "today" : `in ${unlock.sessionsOut} session${Number(unlock.sessionsOut) === 1 ? "" : "s"}`;
  return `unlock gate: up to ${Math.round(Number(unlock.shares) / 1e6)}M shares (${Math.round(Number(unlock.pctOfFloat))}% of those trading) may be sold ${when} (${unlock.date}) blocks new longs`;
}
export function creditSizeMult(credit, side) {
  if (!credit || side === "put" || credit.level !== "warn") return 1;
  return CREDIT_GATE.warnMult;
}
// The storyline gate (storyline pack, 2026-12-22; ENGINES_STORYLINE_GATE):
// the name's running storyline (view.live.story, lib/news-storylines.mjs
// engineStorylines: only names escalating on bad news, severity 2 or 3).
// Major (3) holds back a new long (shadow-tracked as "story"); serious (2)
// halves it. It holds after the event gate lets go: that gate lifts once a
// single event is priced, this one stays while the story keeps getting worse.
// The last item must be from the last maxAgeDays. A put is never touched.
export const STORY_GATE = Object.freeze({ block: 3, half: 2, mult: 0.5, maxAgeDays: 5 });
function storyLive(story, side, nowMs) {
  if (!story || side === "put" || story.status !== "escalating" || !(Number(story.dir) < 0)) return null;
  const at = Date.parse(story.lastAt || "");
  if (Number.isFinite(at) && Number.isFinite(nowMs) && nowMs - at > STORY_GATE.maxAgeDays * 86400000) return null;
  return Number(story.severity) || null;
}
export function storyBlock(story, side, nowMs = Date.now()) {
  const sev = storyLive(story, side, nowMs);
  if (!(sev >= STORY_GATE.block)) return null;
  return `story gate: a major story is getting worse (${String(story.label || "company news").toLowerCase()}) and blocks new longs`;
}
export function storySizeMult(story, side, nowMs = Date.now()) {
  return storyLive(story, side, nowMs) === STORY_GATE.half ? STORY_GATE.mult : 1;
}
// The entry EV gate (2026-12-02, ENGINES_EV_GATE; the Webull loss review,
// docs/engines.md "Entry EV gate"). `eg` is the expected-gain block the
// chance-of-profit stamp carries (lib/trade-pop.mjs expectedGain: ev in % of
// premium, better, fc.ref = the setup's history-test option average). An
// option trade under `minEv` is not bought; when the shares twin rates better
// the call side buys shares instead. A setup whose history test made `exemptAvg`%
// a trade or more over `exemptN`+ option trades is exempt: with no live
// record its forecast move is zero, so the estimate sees only the spread and
// the decay, not the setup's own edge (the washout bounce, +8.2% over 898
// trades, would otherwise be blocked by its wide spreads). No estimate = no gate.
export const EV_GATE = Object.freeze({ minEv: -1, exemptAvg: 5, exemptN: 100 });
export function evGateRead(eg) {
  if (!eg || eg.ev == null || eg.ev === "") return null;
  const ev = Number(eg.ev);
  if (!Number.isFinite(ev)) return null;
  const ref = eg.fc?.ref || null, refAvg = Number(ref?.optAvg), refN = Number(ref?.optN);
  const exempt = Number.isFinite(refAvg) && Number.isFinite(refN) && refAvg >= EV_GATE.exemptAvg && refN >= EV_GATE.exemptN;
  const read = { ev, minEv: EV_GATE.minEv, better: eg.better ?? null, ...(Number.isFinite(Number(eg.twin?.ev)) ? { twinEv: Number(eg.twin.ev) } : {}) };
  if (exempt) return { ...read, block: false, exempt: `history test ${refAvg >= 0 ? "+" : ""}${refAvg}% a trade over ${refN} option trades` };
  if (ev >= EV_GATE.minEv) return { ...read, block: false };
  return { ...read, block: true, shares: eg.better === "shares", why: `entry EV gate: expected gain ${ev}% at entry, under ${EV_GATE.minEv}%` };
}
// Market-risk sizing (downtrend pack, 2026-11-20): the Top Picks market tape
// (computeMacroRegime in scripts/build.mjs: indexes, VIX, dollar, yields,
// Fed path, credit, breadth, fear and greed, put/call and more) and its own
// de-gross multiplier. A new long is sized by it; a put is not. Missing or
// insufficient data, risk-on and a plain neutral tape are 1x.
export const TAPE_MULT = Object.freeze({ "severe-risk-off": 0.4, "risk-off": 0.6, fragile: 0.8, min: 0.4 });
// The call relief (strategy review pack, 2026-12-02, ENGINES_RELIEF_TAPE):
// `relief` is the Top Picks call relief read (lib/top-picks-call-relief.mjs);
// while it is active a risk-off tape sizes longs at 1x, as Top Picks judges
// stock calls on a neutral tape then.
export function tapeRead(state, gross, relief = null) {
  if (!state || state === "insufficient-data" || state === "risk-on") return { state: state || null, mult: 1 };
  const g = Number(gross);
  const own = gross != null && Number.isFinite(g) && g > 0 && g < 1 ? Math.max(TAPE_MULT.min, Math.round(g * 100) / 100) : null;
  if ((state === "severe-risk-off" || state === "risk-off") && relief?.active) return { state, mult: 1, relief: true };
  if (state === "severe-risk-off" || state === "risk-off") return { state, mult: own ?? TAPE_MULT[state] };
  // A neutral tape with its own multiplier under 1 is the fragile one.
  if (state === "neutral" && own != null) return { state: "fragile", mult: own };
  return { state, mult: 1 };
}
// The most contracts a risk-sized trade on this side buys: a put is held
// under both caps.
export function sideMaxQty(sizing, side) {
  const cap = normalizeMaxQty(sizing?.maxQty);
  return side === "put" ? Math.min(cap, normalizePutMaxQty(sizing?.putMaxQty)) : cap;
}
// The most premium a risk-sized trade on this side buys (2026-11-23): a put
// is held under both premium caps.
export function sideMaxPremiumUsd(sizing, side) {
  const cap = normalizePremiumUsd(sizing?.maxPremiumUsd);
  return side === "put" ? Math.min(cap, normalizePutPremiumUsd(sizing?.putMaxPremiumUsd)) : cap;
}

// ---------------------------------------------------------------------------
// Paper trials (2026-11-19, the strategy test series; docs/engines.md "Paper
// trials"). A trial is a setup that did well in the 2007-2026 test but has
// not proven itself (it did not clear every bar), so it trades on paper,
// labeled, to show whether it holds up live. Each one is an Owner Settings
// switch that is on by default; off retires the setup for new trades (open
// trades keep their exits). A trial buys shares only: with ENGINES_SHARES
// off it opens nothing (engineSwitches).
// ---------------------------------------------------------------------------
// `layer`: "under" = the first trials (2026-11-19), which sit under the
// honest paper trades in the rules chain; "top" = trials added later, the
// newest rules number on their engine, dated `date`.
export const ENGINE_TRIALS = freeze([
  freeze({ id: "rsi2Dip", env: "ENGINES_TRIAL_RSI2_DIP", engine: "reversion", setup: "rsi2-dip", label: "Paper trial: RSI(2) dip in an uptrend (shares)", date: "2026-11-19", layer: "under" }),
  freeze({ id: "fearIndex", env: "ENGINES_TRIAL_FEAR_INDEX", engine: "macro", setup: "fear-index", label: "Paper trial: index funds after extreme fear (shares)", date: "2026-11-19", layer: "under" }),
  // Flow trials (2026-11-20, owner: "can we try running the flow engine").
  // The Flow engine's own setups need five prints with a readable bought or
  // sold side, and most hourly prints have none (the last trade is too old
  // to sign), so it opened nothing. These two read data it does have.
  freeze({ id: "bigOrder", env: "ENGINES_TRIAL_BIG_ORDER", engine: "flow", setup: "big-order-buying", label: "Paper trial: Webull big-order buying (shares)", date: "2026-11-20", layer: "top" }),
  freeze({ id: "optionSurge", env: "ENGINES_TRIAL_OPTION_SURGE", engine: "flow", setup: "option-surge", label: "Paper trial: call volume surge with the stock rising (shares)", date: "2026-11-20", layer: "top" }),
  // The VIX and rates pack (2026-11-21): QQQ shares when VIX rolls over from
  // a spike (lib/engines/hedge.mjs), the newest layer on Macro.
  freeze({ id: "vixRollover", env: "ENGINES_TRIAL_VIX_ROLLOVER", engine: "macro", setup: "vix-rollover", label: "Paper trial: QQQ shares when VIX rolls over from a spike", date: "2026-11-21", layer: "hedge" }),
  // The earnings straddle (2026-11-27, owner, after the 2026-11-26 event
  // tests; lib/engines/straddle.mjs): options, not shares, so it does not
  // need share trades on. The newest layer on Earnings.
  freeze({ id: "straddle", env: "ENGINES_TRIAL_STRADDLE", engine: "earnings", setup: "straddle", label: "Paper trial: earnings straddle when options are cheap", date: "2026-11-27", layer: "event", options: true }),
  // The strategy review pack (2026-12-02): Flow's five inputs as one score
  // (its own setups and two trials are tracked as shadow trades meanwhile),
  // the HYG credit setup (benched on the HYG-to-IEF price ratio) and the
  // Stock picks desk's quality dips (benched against the same-days basket).
  freeze({ id: "flowScore", env: "ENGINES_TRIAL_FLOW_SCORE", engine: "flow", setup: "flow-score", label: "Paper trial: one flow score (signed flow, big orders, call surge, gamma wall, short interest; shares)", date: "2026-12-02", layer: "review" }),
  freeze({ id: "hygCredit", env: "ENGINES_TRIAL_HYG_CREDIT", engine: "macro", setup: "credit-ease", label: "Paper trial: HYG shares when high-yield spreads ease from a wide level", date: "2026-12-02", layer: "review" }),
  freeze({ id: "qualityDip", env: "ENGINES_TRIAL_QUALITY_DIP", engine: "fundamentals", setup: "quality-dip", label: "Paper trial: the Stock picks desk's top quality dips (shares)", date: "2026-12-02", layer: "review" }),
  // The technical analysis pack (2026-12-04, owner: "cover more types of
  // technical analysis and use them in our engines"; TA above,
  // lib/technical-analysis.mjs). The newest layer on Technicals and Reversion.
  freeze({ id: "fibPullback", env: "ENGINES_TRIAL_FIB_PULLBACK", engine: "technicals", setup: "fib-pullback", label: "Paper trial: Fibonacci pullback in an uptrend (shares)", date: "2026-12-04", layer: "ta" }),
  freeze({ id: "channelLow", env: "ENGINES_TRIAL_CHANNEL_LOW", engine: "reversion", setup: "channel-low", label: "Paper trial: 2 standard deviations under a rising regression channel (shares)", date: "2026-12-04", layer: "ta" }),
  // The event desk's ideas (2026-12-04, owner: "let the engines execute the
  // trades"; lib/engines/event-desk-trades.mjs): one Owner Settings choice,
  // ENGINES_EVENT_DESK (auto / approved / off), for both. The newest layer.
  freeze({ id: "eventProtect", env: "ENGINES_EVENT_DESK", engine: "earnings", setup: "event-protect", label: "Paper trial: event desk protect (bought puts on a held stock before its report)", date: "2026-12-04", layer: "desk", options: true }),
  freeze({ id: "eventAfter", env: "ENGINES_EVENT_DESK", engine: "macro", setup: "event-after", label: "Paper trial: event desk reaction trade after a CPI or jobs surprise (SPY shares or options)", date: "2026-12-04", layer: "desk", options: true }),
  // The month-end rebalance (2026-12-22, owner, from the market mechanics
  // report; lib/engines/month-end.mjs). The newest layer on Macro.
  freeze({ id: "monthEnd", env: "ENGINES_TRIAL_MONTH_END", engine: "macro", setup: "month-end", label: "Paper trial: month-end rebalance (TLT after stocks led the month, SPY after they lagged; shares)", date: "2026-12-22", layer: "month" }),
]);
// ENGINES_EVENT_DESK: "auto" (every live idea unless the Owner skipped it,
// the default), "approved" (only approved ideas) or "off".
export function eventDeskMode(env = process.env) {
  const v = String(env?.ENGINES_EVENT_DESK ?? "").trim().toLowerCase();
  if (/^(0|off|false|no)$/.test(v)) return "off";
  return v === "approved" ? "approved" : "auto";
}
export const ENGINE_TRIAL_IDS = freeze(ENGINE_TRIALS.map((t) => t.id));
const ALL_TRIALS = freeze(Object.fromEntries(ENGINE_TRIAL_IDS.map((id) => [id, true])));
const TRIAL_PARTS = freeze({
  rsi2Dip: "the RSI(2) dip in an uptrend (above the 200-day, 2-day RSI under 5) buys $5,000 of stock and sells on a close back above the 5-day average or after 10 sessions",
  fearIndex: "when Fear & Greed first closes under 25, it buys $5,000 each of SPY, QQQ and IWM and holds them 20 sessions, with no stop or target",
  bigOrder: "a stock whose large orders were net buyers over the last five sessions (at least 10% of everything traded, Webull capital flow) and on the latest session, above its 50-day, buys $5,000 of stock for up to 10 sessions with the usual 2 ATR stop and 3 ATR target",
  vixRollover: `after VIX has been 25 or higher within 10 sessions and closes 15% under that peak, it buys $${HEDGE.rollUsd.toLocaleString("en-US")} of ${HEDGE.rollFund} and holds it ${HEDGE.rollSessions} sessions, with no stop or target (at most one buy every ${HEDGE.rollGap} sessions)`,
  straddle: "the earnings straddle: at the 15:30 ET run before a report whose time is known, when the stock's last 8 report-day moves average at least 1.15 times the move its at-the-money straddle prices, it buys the call and the put at that strike in the first expiry that outlasts the report (about the $2,000 risk budget for the pair, at most 2 a day and 4 open) and sells both at the 11:00 ET run on the reaction day, with no stop or target",
  flowScore: `one flow score from five inputs (signed flow, Webull big-order buying, the call volume surge, the gamma wall and short interest), each a vote from -1 to +1, scored 50 plus 50 times their average (at least ${REVIEW.flowScore.minInputs} inputs read); a stock above its 50-day scoring ${REVIEW.flowScore.bar} or more buys $5,000 of stock for up to 10 sessions with the usual 2 ATR stop and 3 ATR target. While it is on, Flow's own long setups are tracked as shadow trades and its two older trials open nothing new (bearish flow still buys puts). No history: Webull keeps five days of order flow`,
  hygCredit: `after high-yield spreads (FRED's ICE BofA US high-yield option-adjusted spread) peaked at their 80th percentile of the year or wider within ${REVIEW.credit.look} sessions and have since eased one year's standard deviation, with no widening over 20 sessions and HYG above its 50-day, it buys $${REVIEW.credit.lotUsd.toLocaleString("en-US")} of HYG and holds it ${REVIEW.credit.sessions} sessions, with no stop or target. On the 2007-2026 bench (the HYG-to-IEF price ratio standing in for spreads) it made +0.35% a trade over 63 trades, about what holding HYG on any day made (+0.30%), so it is on paper for a live record`,
  qualityDip: `the Stock picks desk's quality-on-a-dip list at each decision run: its top ${REVIEW.qdip.top} names not already held buy $${REVIEW.qdip.lotUsd.toLocaleString("en-US")} of stock each, held up to ${REVIEW.qdip.sessions} sessions with a ${REVIEW.qdip.stopAtr} ATR stop and no target. On the 2011-2026 bench (point-in-time quality, 3,221 trades) it made +1.37% a trade but trailed every covered stock bought on the same days by about 0.3% a day, so it is on paper for the desk's live record, not as a proven edge`,
  fibPullback: `the Fibonacci pullback: an uptrend whose latest up leg of ${TA.fibLegAtr}+ ATR (an ATR zigzag swing, confirmed once price turns 3 ATR) gave back ${TA.fibLo * 100}% to ${TA.fibHi * 100}% in the last three sessions, then closed up in the top half of the day with money not flowing out, buys $5,000 of stock with a stop under the 78.6% level and the leg's top as target. On the 2007-2026 bench in its own slots it made +1.36% a trade over 1,000 trades (t 4.3; +0.98% in 2007-2016, +1.71% after; losing years 2008, 2015, 2018 and 2022), so it is on paper for a live record`,
  channelLow: `the regression channel low: a stock above its 200-day in a straight rising 100-session regression channel (R² ${TA.channelR2}+) that closes ${TA.channelZ}+ residual standard deviations under the line and then closes back up buys $5,000 of stock, target the line, 2 ATR stop, standing aside after a crash day. On the 2007-2026 bench in its own slots it made +0.95% a trade over 590 trades (t 3.1; +0.88% in 2007-2016, +1.02% after), so it is on paper for a live record`,
  eventProtect: "the event desk's protect idea: before a held stock's report, when its largest past move would cost the paper book more than one risk budget, it buys at-the-money puts (calls on a book short the stock), as many as it takes to offset the position at a 0.5 delta each but at most one risk budget of premium, and sells them at the 11:00 ET run after the report, with no stop or target (at most 3 open; 3 event trades a day across both engines)",
  eventAfter: "the event desk's reaction trade: after a CPI or jobs report that surprised (z 1 or more) where SPY moved the same way on 75%+ of 4+ past same-way surprises, it buys SPY shares when the way is up and SPY's options are rich (about one risk budget to a stop two typical release-day moves down), else one at-the-money SPY call (up) or put (down) sized to about one risk budget, and sells at the next session's 11:00 ET run (at most 1 open)",
  monthEnd: `the month-end rebalance: at the 15:30 ET run on the month's third-to-last session, when SPY's month to date is ${MONTH_END.aheadPct} points or more ahead of TLT's it buys $${MONTH_END.lotUsd.toLocaleString("en-US")} of TLT, when it is ${MONTH_END.behindPct} points or more behind it buys the same of SPY, and it sells at the 15:30 ET run on the month's last session, with no stop or target. In the 2006-2026 test TLT made +0.50% (t 3.6) over the two sessions after stocks had led and SPY +0.53% (t 2.5) after they had lagged, about eight trades a year, before costs, so it is on paper for a live record`,
  optionSurge: "a stock with $500k+ of flagged call volume (7+ days out) today, 70%+ of its flagged premium in calls, above its 50-day and rising today, buys $5,000 of stock for up to 10 sessions with the usual 2 ATR stop and 3 ATR target (the side of each print is often unreadable, so the stock's own move stands in)",
});
// The engine's rules with its paper trials on top. A trial that is on makes
// the next rules number (dated the day it was added); all off leaves the
// rules underneath. `key` names the trials that are on, so switching one in
// Owner Settings is logged as a rule change (adoptRules) and the record
// splits there.
function trialRules(base, id, on = ALL_TRIALS, layer = "under") {
  const mine = ENGINE_TRIALS.filter((t) => t.engine === id && (t.layer || "under") === layer);
  if (!mine.length) return base;
  const live = mine.filter((t) => on[t.id] !== false);
  const key = `${base.key ?? ""}|${layer === "top" ? "trials2" : layer === "hedge" ? "trials3" : layer === "event" ? "trials4" : layer === "review" ? "trials5" : layer === "ta" ? "trials6" : layer === "desk" ? "trials7" : layer === "month" ? "trials8" : "trials"}:${live.map((t) => t.id).join(",")}`;
  const off = mine.filter((t) => on[t.id] === false).map((t) => `${t.label} is switched off and opens nothing new`);
  if (!live.length) return freeze({ ...base, key, switchNote: `${base.switchNote || "Rules switched in Owner Settings."} ${off.join("; ")}.` });
  const parts = live.map((t) => TRIAL_PARTS[t.id]);
  return freeze({
    n: (base.n || 1) + 1, date: live.map((t) => t.date || "2026-11-19").sort().pop(),
    note: `New rules: ${parts.length > 1 ? "paper trials are" : "a paper trial is"} added, labeled unproven: ${parts.join("; ")}.`,
    before: base, key,
    switchNote: `${base.switchNote || "Rules switched in Owner Settings."} Paper trial on: ${parts.join("; ")}.${off.length ? ` ${off.join("; ")}.` : ""}`,
  });
}

// A setup marked `probation: true` starts on shadow (tracked, not traded): it
// lost more than 3% a trade in BOTH halves of the first history test
// (2007-2016 and 2017-2026). It starts trading when 40+ shadow trades average
// +5% or better, clearly above zero (lib/engines/learn.mjs).
//
// One entry per engine. `bar` is the entry score (0-100 scale, the engine's
// own); the learning layer may move it inside [min, max]. `exits` are % of
// the entry premium. `contract` is what the engine buys: one single long call
// or put, except that a setup marked `calls: "shares"` buys $5,000 of stock on
// its call side (BOOK.shares*; its exits are then stock levels and a session
// limit, not premium %).
export const ENGINES = freeze({
  earnings: freeze({
    id: "earnings", tag: "ERN", name: "Earnings & events",
    idea: "Trades the days around a company's own earnings report: the drift after a real surprise, and the run-in before a report for stocks that usually climb into it. Never holds a run-in trade through the report.",
    reads: ["Earnings dates and sessions", "EPS surprise and guidance", "Each stock's past reactions and run-ins", "Options-implied move vs past moves", "Daily prices and volume"],
    universe: "stocks", slots: 5, perRun: 3,
    contract: freeze({ dteMin: 21, dteIdeal: 35, dteMax: 60, delta: 0.55 }),
    exits: freeze({ tp: 30, stop: -40, maxSessions: 10 }),
    bar: freeze({ base: 60, min: 54, max: 78, step: 2 }),
    // Rules 2 (2026-11-17): fit the contract to the signal.
    // Rules 3 (2026-11-17): option trades sized in dollars (BOOK.optionUsd).
    rules: fixRules("earnings"),
    setups: freeze({
      "drift": setup("Post-earnings drift", "A beat (or miss) of 5%+ with a gap of 3%+ the same way that held. Enters 1 to 3 sessions after the report. Calls side buys shares (up to 20 sessions); puts ride up to 10 sessions.", { calls: "shares" }),
      // Live data pack (2026-11-20, ENGINES_RUNIN_BY_IV): the up side buys
      // shares when the options are rich or very rich (`ivShares`). Since
      // 2026-12-30 (ENGINES_RUNIN_DEAR_SHARES) that also works when the engine
      // buys a call plus shares (`bothShares`).
      "run-in": setup("Pre-earnings run-in", "A stock that rose into most of the 8 reports before its newest one, in an uptrend, 4 to 9 sessions before the next one. Calls, or shares when the stock's options are rich or very rich against its own history (since 2026-11-20). Always closed before the report.", { exits: { tp: 25, stop: -35, maxSessions: 8 }, ivShares: true, bothShares: true }),
      // Paper trial (2026-11-27, ENGINES_TRIAL_STRADDLE; lib/engines/straddle.mjs
      // opens it, not the evaluator). In the 2026-11-26 event study (AAPL,
      // AMZN, IBM, GS since 2011, real pre-report implied moves) the cheap
      // side made +44% a straddle over 99 prints (t 3.6, both halves), the
      // rich side lost 26%; on the site's 2026 prints the cheap side made
      // +40% over 18 but three names carried it.
      "straddle": setup("Earnings straddle (paper trial)", "Paper trial, unproven (added 2026-11-27): at the 15:30 ET run before a report whose time is known, when the stock's last 8 report-day moves average at least 1.15 times the move its at-the-money straddle prices now, buys the call and the put at that strike in the first expiry that outlasts the report, about $2,000 for the pair, and sells both at the 11:00 ET run on the reaction day. No stop or target. At most 2 a day and 4 open.",
        { trial: true, instrument: "options", straddle: true, slots: 4, perRun: 2, levels: false, exits: {} }),
      // The event desk's protect idea (2026-12-04; lib/engines/event-desk-trades.mjs
      // opens it from event-desk.json, not the evaluator).
      "event-protect": setup("Event desk: protect a held stock (paper trial)", "Paper trial, unproven (added 2026-12-04): the event desk's protect idea. Before a held stock's report, when its largest past move would cost the paper book more than one risk budget, buys at-the-money puts (calls when the book is short the stock), as many as it takes to offset the position at a 0.5 delta each but at most one risk budget of premium, and sells them at the 11:00 ET run after the report. No stop or target. At most 3 open. Owner Settings ENGINES_EVENT_DESK: every idea unless skipped, only approved ones, or off.",
        { trial: true, apart: true, instrument: "options", eventDesk: true, slots: 3, perRun: 3, levels: false, exits: {} }),
    }),
    test: "replay",
  }),
  macro: freeze({
    id: "macro", tag: "MAC", name: "Macro",
    idea: "Trades index, bond, gold and Asia funds only, from rates, the dollar, financial conditions, the VIX curve and the reaction to Fed, CPI and jobs days.",
    reads: ["10-year and 2-year yields", "Chicago Fed financial conditions", "VIX against 3-month VIX", "Trade-weighted dollar", "Fed, CPI and jobs dates", "High-yield credit spread (the HYG paper trial)", "Fund prices (SPY, QQQ, IWM, TLT, GLD, EWY, KWEB, HYG)"],
    universe: "etfs", slots: 3, perRun: 2,
    // Live data pack (2026-11-20, ENGINES_CONV_NO_SCORE): conviction sizing
    // leaves out the setup score.
    convScore: false,
    contract: freeze({ dteMin: 21, dteIdeal: 40, dteMax: 70, delta: 0.5 }),
    exits: freeze({ tp: 30, stop: -40, maxSessions: 12 }),
    // Exit pack (2026-11-27, ENGINES_OPT_TIME_EXITS): option trades keep only
    // the session limit (optionExitsFor); the paper trials are shares.
    optTimeExits: true,
    bar: freeze({ base: 60, min: 54, max: 78, step: 2 }),
    // Rules 2 (2026-11-17): fit the contract to the signal. Rules 3
    // (2026-11-17, the money-leak fixes): option trades sized in dollars.
    // The yields-falling TLT calls keep their +30% take-profit: dropping it
    // looked better trade by trade (+29.3% against +11.8% on the same 115
    // entries) but lost money in the full book (72 trades and $17,356
    // against 115 and $27,060), because a call held 12 sessions blocks the
    // next TLT signal that the take-profit would have let in.
    rules: fixRules("macro"),
    // A lead engine (2026-12-01, Owner Settings ENGINES_LEAD; BOOK.lead).
    lead: true,
    setups: freeze({
      "stress-on": setup("Conditions tightening", "Financial conditions tightened over four weeks, the VIX curve is flat or inverted and SPY is under its 50-day. Puts on the weaker index fund.", { modelGain: true }),
      "stress-off": setup("Conditions easing", "Financial conditions eased over four weeks from a tight level, the VIX curve is back to normal and SPY is rising. Calls on the stronger index fund.", { probation: true }),
      "rates-fall": setup("Yields falling", "The 10-year yield fell 25bp+ in a month and TLT is above its 50-day. TLT calls."),
      "rates-rise": setup("Yields rising", "The 10-year yield rose 25bp+ in a month and TLT is under its 50-day. TLT puts.", { modelGain: true }),
      "vol-inverted": setup("VIX curve inverted", "VIX above 3-month VIX for two sessions with SPY under its 20-day. SPY puts.", { modelGain: true }),
      "vol-normal": setup("VIX curve back to normal (dropped)", "Retired 2026-11-17: lost 11.6% a trade over 128 trades in the 1971-2026 history test, the worst Macro setup. Was: the VIX curve inverted in the last 10 sessions and normal again with SPY above its 10-day, SPY calls.", { retired: true }),
      "event-drift": setup("After a Fed, CPI or jobs day", "A move of 1 ATR+ on the event day, followed the next session in QQQ or TLT for up to 5 sessions.", { exits: { tp: 25, stop: -35, maxSessions: 5 }, modelGain: true }),
      "gold-rates": setup("Gold with yields and the dollar", "Yields and the dollar both falling with GLD breaking a 20-day high (buys GLD shares), or both rising with GLD breaking a 20-day low (puts).", { probation: true, calls: "shares" }),
      "dollar-asia": setup("Dollar against Asia funds", "The dollar moved 1.5%+ in a month and EWY or KWEB is on the matching side of its 50-day (buys the fund's shares on the up side, puts on the down side).", { probation: true, calls: "shares" }),
      // Paper trial (2026-11-19, ENGINES_TRIAL_FEAR_INDEX). In the 2007-2026
      // test (our rebuild of Fear & Greed crossing under 25, SPY/QQQ/IWM held
      // 20 sessions): +1.26% a trade over 162 trades but -0.06% in 2007-2016
      // (+2.49% after), t 1.0 against random days, so it is unproven. Through
      // the engine code (entry at the next open): 162 trades, +1.3%, 62% wins,
      // +0.3% in 2007-2016 and +2.2% after. The owner asked for it on paper
      // anyway (2026-11-19).
      "fear-index": setup("Index funds after extreme fear (paper trial)", "Paper trial, unproven (added 2026-11-19): the day after CNN Fear & Greed first closes under 25, buys $5,000 each of SPY, QQQ and IWM and holds them 20 sessions, with no stop or target (as tested). It made money over 2007-2026 but little or nothing in 2007-2016, so it is on paper to see how it does live.",
        { calls: "shares", trial: true, idSuffix: "FI", slots: 3, perRun: 3, levels: false, exits: { maxSessions: 20 } }),
      // Paper trial (2026-11-21, the VIX and rates pack; ENGINES_TRIAL_VIX_ROLLOVER).
      // In the 2007-2026 test (72 events, VIX 25+ within 10 sessions and a
      // close 15% under that peak, 20 sessions apart) QQQ rose 2.1% over the
      // next 20 sessions, 69% of the time, against 1.35% on any day, in both
      // halves; the worst was -18% and the average dip on the way was -4.5%.
      "vix-rollover": setup("QQQ when VIX rolls over (paper trial)", "Paper trial, unproven (added 2026-11-21): the session after VIX, having closed at 25 or higher within the last 10 sessions, closes 15% or more under that peak, buys $25,000 of QQQ and holds it 20 sessions, with no stop or target (as tested). At most one buy every 20 sessions.",
        { calls: "shares", trial: true, idSuffix: "VR", slots: 1, perRun: 1, levels: false, exits: { maxSessions: 20 } }),
      // Paper trial (2026-12-02, the strategy review pack;
      // ENGINES_TRIAL_HYG_CREDIT). Bench (HYG and IEF daily bars 2007-2026,
      // -ln(HYG/IEF) standing in for the spread): 63 trades, +0.35% a trade
      // (+0.63% in 2007-2016, +0.05% after), t 1.08, against +0.30% for HYG
      // held 20 sessions from any day. Live it reads FRED's high-yield spread.
      "credit-ease": setup("HYG when credit spreads ease (paper trial)", "Paper trial, unproven (added 2026-12-02): after the high-yield spread (FRED's ICE BofA option-adjusted spread) peaked at the 80th percentile of its year or wider within 63 sessions and has since come in by one year's standard deviation, with no widening over 20 sessions and HYG above its 50-day, buys $25,000 of HYG and holds it 20 sessions, with no stop or target. On the 2007-2026 bench it made about what holding HYG on any day made, so it is on paper for a live record.",
        { calls: "shares", trial: true, idSuffix: "CE", slots: 1, perRun: 1, levels: false, lotUsd: REVIEW.credit.lotUsd, exits: { maxSessions: REVIEW.credit.sessions } }),
      // The event desk's reaction trade (2026-12-04; lib/engines/event-desk-trades.mjs).
      // `logOnly` since 2026-12-30 (ENGINES_REACTION_LOG_ONLY): the idea is
      // logged and scored, not traded.
      "event-after": setup("Event desk: reaction after a CPI or jobs surprise (paper trial)", `Logged and scored, not traded, since 2026-12-30: on past reports the trade won 1 of 10 from SPY's open that day to the next open. ${REACTION_HOW}`,
        { trial: true, apart: true, instrument: "both", eventDesk: true, logOnly: true, slots: 1, perRun: 1, levels: false, exits: {} }),
      // Paper trial (2026-12-22, ENGINES_TRIAL_MONTH_END; lib/engines/month-end.mjs).
      // Test (SPY and TLT daily closes with dividends, 2006 to October 2026,
      // bought at the third-to-last close, sold at the last): stocks ahead of
      // bonds by 3.45 points or more, TLT +0.50% (t 3.6); behind by 0.96 or
      // more, SPY +0.53% (t 2.5).
      "month-end": setup("Month-end rebalance (paper trial)", "Paper trial, unproven (added 2026-12-22): funds that hold a fixed stock and bond mix sell the side that led the month and buy the other into the month's close. At the 15:30 ET run on the month's third-to-last session it buys $25,000 of TLT when SPY's month to date is 3.45 points or more ahead of TLT's, or of SPY when it is 0.96 points or more behind, and sells at the 15:30 ET run on the month's last session, with no stop or target (as tested).",
        { calls: "shares", trial: true, apart: true, idSuffix: "ME", slots: 1, perRun: 1, levels: false, lotUsd: MONTH_END.lotUsd, exits: { maxSessions: MONTH_END.sessions } }),
    }),
    test: "history",
  }),
  technicals: freeze({
    id: "technicals", tag: "TEC", name: "Technicals",
    idea: "Price and volume only. Buys shares on pullbacks inside strong trends, on breakouts from tight ranges on heavy volume and on squeeze breaks to the upside. Shares only since 19 November 2026 (its puts are retired: the engines never short stock).",
    reads: ["Daily open, high, low, close and volume", "Moving averages, ATR, RSI, Bollinger width", "55-day and 52-week highs and lows", "Strength against SPY"],
    // 10 slots since 2026-12-01 (owner: "technicals can be raised to 10
    // max"; 5 before, ROOM_BEFORE).
    universe: "all", slots: ROOM_NOW.slots.technicals, perRun: 3,
    // Deeper in the money and longer dated than the other engines: a trend
    // needs time, and the history test lost less this way in both halves.
    contract: freeze({ dteMin: 30, dteIdeal: 60, dteMax: 90, delta: 0.7 }),
    exits: freeze({ tp: 30, stop: -40, maxSessions: 15 }),
    bar: freeze({ base: 60, min: 54, max: 78, step: 2 }),
    // Rules 2 (2026-11-17): fit the contract to the signal. Rules 3
    // (2026-11-17, the money-leak fixes): the range breakdown is retired and
    // the share trades' stop is 3 ATR under the entry.
    rules: fixRules("technicals"),
    // Share trades' stock stop (2026-11-17): 3 ATR under the entry, in place
    // of the setup's own tighter stop and the book's 2 ATR. Re-run through
    // the whole 2007-2026 book as the engine runs: +0.9% a trade over 1,158
    // share trades against +0.5% over 1,454 with the earlier stop.
    sharesStopAtr: 3, sharesOwnStop: false,
    // Exit pack (2026-11-27, ENGINES_TEC_NO_TARGET): share trades have no
    // price target; the 3 ATR stop and the session limit stay.
    noShareTarget: true,
    // Scorecard pack (2026-11-21, ENGINES_TEC_NO_SCORE): conviction sizing
    // leaves out the setup score.
    convScore: false,
    setups: freeze({
      "pullback": setup("Trend pullback", "An uptrend (price, 50-day and 200-day in order, 50-day still rising), a 2-day RSI washout near the 20-day, then a close back up. Buys shares.", { calls: "shares" }),
      "rally-fade": setup("Downtrend rally fade (retired)", "Retired 2026-11-19 (Technicals trades shares only, and a put can't become shares: the engines never short). It had been on shadow since it started. Was: a downtrend (price, 50-day and 200-day in order, 50-day still falling), a 2-day RSI spike near the 20-day, then a close back down. Puts.", { probation: true, retired: true }),
      "breakout": setup("Range breakout", "A close through the prior 55-day high, a move of 0.8 ATR+, volume 1.4x normal, above the 200-day. Buys shares.", { calls: "shares" }),
      "breakdown": setup("Range breakdown (retired)", "Retired 2026-11-17: lost 7.2% a trade over 88 trades in the 2007-2026 history test, in both halves, while the stocks rose 3.2% against the puts. Was: a close through the prior 55-day low, a move of 0.8 ATR+, volume 1.4x normal, under the 200-day. Puts.", { retired: true }),
      // Shares only (2026-11-19, rules 4): the up side buys shares; the down
      // side (puts) is retired, kept here so old put trades keep their checks.
      "squeeze": setup("Squeeze break", "Bollinger width in the lowest 15% of six months, then a close above the band with volume. Buys shares. (The down side, a close below the band, bought puts until 2026-11-19 and is retired.)", { calls: "shares", retiredSides: ["put"] }),
      // Paper trial (2026-12-04, ENGINES_TRIAL_FIB_PULLBACK; the technical
      // analysis pack). Its own slots, beside the setups above.
      "fib-pullback": setup("Fibonacci pullback (paper trial)", "Paper trial, unproven (added 2026-12-04): an uptrend (price, 50-day and 200-day in order, 50-day still rising) whose latest up leg of 4+ ATR (a swing confirmed once price turns 3 ATR, nothing read ahead) gave back 38.2% to 65% in the last three sessions, then a close back up in the top half of the day's range, with money not flowing out (Chaikin money flow under zero and on-balance volume under its 20-day average stands aside). Buys $5,000 of stock; stop under the 78.6% level, target the leg's top.",
        { calls: "shares", trial: true, apart: true, slots: 4, perRun: 2, idSuffix: "FP" }),
    }),
    test: "history",
  }),
  // The idea is written from the rules in force (funIdea), so a switch in
  // Owner Settings changes it too (engineSpecs writes it again).
  fundamentals: withFunIdea({
    id: "fundamentals", tag: "FUN", name: "Fundamentals",
    reads: ["EPS growth and beat record", "Estimate revisions and revenue growth", "Margins, return on equity, free cash flow, debt", "Forward P/E against its sector group", "Analyst targets"],
    universe: "stocks", slots: ROOM_NOW.slots.fundamentals, perRun: 2,
    // Five calls and five puts at most since 2026-12-01 (owner: "fundamental
    // too", 10 slots; ROOM_BEFORE). Three calls and three puts from 2026-11-28 (the quantamental
    // pack, ENGINES_FUN_PUTS_DOWN; five puts and eight slots from 2026-11-20,
    // the downtrend pack, ENGINES_FUN_PUTS5; two puts and five slots before).
    // `standing`: a name that has no free slot today is not tracked as a
    // shadow trade, so it can still open when a slot frees up.
    sideSlots: ROOM_NOW.sideSlots.fundamentals, standing: true,
    contract: freeze({ dteMin: 75, dteIdeal: 120, dteMax: 200, delta: 0.62 }),
    exits: freeze({ tp: 50, stop: -40, maxSessions: 60 }),
    bar: freeze({ base: 62, min: 56, max: 80, step: 2 }),
    // The quantamental pack (2026-11-28): the rank's weights
    // (ENGINES_FUN_WEIGHTS) and the top-of-rank share trades' exits
    // (ENGINES_FUN_SHARES: 3 ATR stop, no target; 60 sessions on the setup).
    rankWeights: RANK.weights,
    // Free cash flow after stock pay (2026-12-22, FCF_AFTER_STOCK_PAY).
    stockPay: true,
    sharesStopAtr: 3, sharesOwnStop: false, noShareTarget: true,
    // Rules 2 (2026-11-16): the standing rank replaced the post-report window.
    // Rules 3 (2026-11-17): option trades sized in dollars (BOOK.optionUsd).
    rules: fixRules("fundamentals"),
    setups: freeze({
      // `instrument: "shares"` (ENGINES_FUN_SHARES_ONLY, 2026-12-07) wins over
      // the Owner Settings instrument choice, so no call or shares twin.
      "rank-top": setup("Top of the rank", "One of the 8 best-ranked stocks, not inside six sessions of its report, not far under its 200-day. Buys shares only (3 ATR stop, no target, 60 sessions at most), held while the stock stays in the top third.", { calls: "shares", instrument: "shares", exits: freeze({ maxSessions: 60 }) }),
      "rank-bottom": setup("Bottom of the rank", "Retired 2026-12-07 (Fundamentals shares only): puts lost at every delta on the 2011-2026 bench. It bought puts on one of the 8 worst-ranked stocks in a downtrend (a close under its 50-day, the 50-day under the 200-day and lower than 10 sessions ago), not inside six sessions of its report. Open puts keep their exits and still close when the stock leaves the bottom third.", { needDowntrend: true, retired: true }),
      "compounder": setup("Growing and beating (first rules)", "Retired 2026-11-16. EPS up on the year with 3+ beats in the last 4 reports, scored in the three weeks after a report. Trades already open keep their 45-session limit.", { retired: true }),
      "deteriorating": setup("Shrinking and missing (first rules)", "Retired 2026-11-16. EPS down on the year with 2+ misses in the last 4 reports, scored in the three weeks after a report. Trades already open keep their 45-session limit.", { retired: true }),
      // Paper trial (2026-12-02, the strategy review pack;
      // ENGINES_TRIAL_QUALITY_DIP): the Stock picks desk's list, its own
      // slots, a 2 ATR stop (not the engine's 3) and no target.
      "quality-dip": setup("Quality dip from Stock picks (paper trial)", "Paper trial, unproven (added 2026-12-02): at each decision run the Stock picks desk's quality-on-a-dip list (its quality gate, then two or more of five dip reads, ordered by the dip score); its top three names not already held buy $5,000 of stock each, held up to 20 sessions with a 2 ATR stop and no target. On the 2011-2026 bench it made +1.37% a trade but trailed every covered stock bought on the same days, so it is a live record for the desk, not a proven edge.",
        { calls: "shares", trial: true, idSuffix: "QD", slots: 8, perRun: 3, sharesStopAtr: REVIEW.qdip.stopAtr, exits: freeze({ maxSessions: REVIEW.qdip.sessions }) }),
    }),
    test: "replay",
  }),
  flow: freeze({
    id: "flow", tag: "FLO", name: "Flow & positioning",
    idea: "Follows where option money is actually going: flagged trades signed by whether they were bought or sold (calls bought or puts sold read bullish), a week of one-sided flow, gamma set-ups near a call wall and short squeezes.",
    reads: ["Unusual options prints and their premium", "7-day flow balance", "Open-interest walls and gamma score", "Short interest (borrow fees only when that feed is on; it is off by default). Short-sale volume is logged as a test signal and scores nothing", "Today's volume and move"],
    universe: "all", slots: 4, perRun: 2,
    contract: freeze({ dteMin: 14, dteIdeal: 28, dteMax: 50, delta: 0.5 }),
    exits: freeze({ tp: 35, stop: -40, maxSessions: 7 }),
    bar: freeze({ base: 62, min: 56, max: 80, step: 2 }),
    // Rules 2 (2026-11-17): fit the contract to the signal.
    // Rules 3 (2026-11-17): option trades sized in dollars (BOOK.optionUsd).
    rules: fixRules("flow"),
    setups: freeze({
      "aggressive-flow": setup("Aggressive option buying", "Five or more flagged trades today with a readable side, 70%+ of their delta dollars on one side ($250k+ of premium), the week's signed flow not against it and the stock moving with it today. Bullish flow buys shares; bearish flow buys puts.", { calls: "shares" }),
      "gamma-wall": setup("Gamma set-up", `${GAMMA_HOW} Buys shares, target 3 ATR over the entry.`, { calls: "shares" }),
      "short-squeeze": setup("Short squeeze", "15%+ of the float short, shorts covering, and price up 5%+ in five sessions on heavy volume. Buys shares.", { calls: "shares" }),
      // Paper trials (2026-11-20, ENGINES_TRIAL_BIG_ORDER and
      // ENGINES_TRIAL_OPTION_SURGE). Neither was in a history test (Webull
      // keeps five days of order flow, and the flagged-print log seven), so
      // they trade on paper to learn whether the signal holds up live.
      "big-order-buying": setup("Big-order buying (paper trial)", "Paper trial, untested (added 2026-11-20): Webull's capital flow shows large orders net buying over the last five sessions (at least 10% of everything traded in the stock) and on the latest session, with the stock above its 50-day. Buys $5,000 of stock and holds it up to 10 sessions, with a 2 ATR stop and a 3 ATR target.",
        { calls: "shares", trial: true, idSuffix: "BO", slots: 3, perRun: 1, exits: { maxSessions: 10 } }),
      "option-surge": setup("Call volume surge (paper trial)", "Paper trial, untested (added 2026-11-20): $500k+ of flagged call volume 7+ days out today, 70%+ of the stock's flagged premium in calls, the stock above its 50-day and rising today. Most prints have no readable bought or sold side, so the stock's own move stands in for it. Buys $5,000 of stock and holds it up to 10 sessions, with a 2 ATR stop and a 3 ATR target.",
        { calls: "shares", trial: true, idSuffix: "OS", slots: 3, perRun: 1, exits: { maxSessions: 10 } }),
      // Paper trial (2026-12-02, the strategy review pack;
      // ENGINES_TRIAL_FLOW_SCORE): the five reads above as one score with one
      // bar. While it is on, the long side of the three setups above is
      // tracked as shadow trades (REVIEW.flowScore.folded), so their records
      // keep growing while the score trades; the two trials open nothing new
      // (a trial is never a shadow trade).
      "flow-score": setup("One flow score (paper trial)", "Paper trial, untested (added 2026-12-02): signed option flow, Webull big-order buying, the call volume surge, the gamma wall and short interest each vote from -1 to +1; the score is 50 plus 50 times their average (two or more read). A stock above its 50-day scoring 65 or more buys $5,000 of stock and holds it up to 10 sessions, with a 2 ATR stop and a 3 ATR target. While it runs, Flow's own long setups are tracked as shadow trades and its two older trials open nothing new; bearish flow still buys puts.",
        { calls: "shares", trial: true, idSuffix: "FS", slots: 3, perRun: 1, exits: { maxSessions: 10 } }),
    }),
    test: "forward",
  }),
  reversion: freeze({
    id: "reversion", tag: "REV", name: "Reversion",
    idea: "Bets against stretched moves. Buys washed-out stocks that are still in long-term uptrends (its fade of spikes in downtrends was retired on 17 November 2026), and stands aside after a crash day. Short holds, quick exits. Since 19 November 2026 it also runs a labeled test: the same washout bought only in extreme fear.",
    reads: ["2-day RSI and distance from the 20-day", "5-day move in ATRs", "200-day trend", "Volume on the washout day", "Earnings dates (it stands aside near a report)"],
    universe: "all", slots: 4, perRun: 3,
    convScore: false,
    contract: freeze({ dteMin: 14, dteIdeal: 25, dteMax: 45, delta: 0.6 }),
    exits: freeze({ tp: 30, stop: -35, maxSessions: 5 }),
    // Exit pack (2026-11-27, ENGINES_OPT_TIME_EXITS): option trades keep only
    // the session limit (optionExitsFor); the extreme-fear test keeps its own.
    optTimeExits: true,
    bar: freeze({ base: 60, min: 54, max: 78, step: 2 }),
    // Rules 2 (2026-11-17): fit the contract to the signal. Rules 3
    // (2026-11-17, the money-leak fixes): the downtrend spike fade is retired
    // and the washout bounce buys cheaper, shorter calls with a wider stop.
    rules: fixRules("reversion"),
    // A lead engine (2026-12-01, Owner Settings ENGINES_LEAD; BOOK.lead).
    lead: true,
    setups: freeze({
      // Own contract and stop (2026-11-17): 0.3-delta calls about 21 days out
      // with a -60% stop. Re-run through the whole 2007-2026 book as the
      // engine runs: +7.7% a trade over 884 trades against +0.8% over 981
      // for the engine's 0.6-delta 25-day calls, ahead in both halves (+5.3%
      // against +1.8% with every setup trading). Part of it is the option
      // price model (+3.5% against +1.2% with volatility held flat in the
      // trade-by-trade replay).
      // Crash stand-aside (2026-11-19, owner: "Yes, live with a kill
      // switch"): no bounce buy when the prior five sessions (the entry day
      // not counted) include a one-day drop of 7% or more. On real implied
      // volatility those flagged trades lost 12.6% a trade, in both halves.
      "oversold-bounce": setup("Washout in an uptrend", "Above the 200-day, 2-day RSI under 8, 1.8+ standard deviations under the 20-day after a 5-day drop of 2 ATR+. Calls of about 0.3 delta, 14 to 35 days out (ideal 21), closed when price is back at the 20-day; -60% stop. Stands aside when the prior five sessions had a one-day drop of 7% or more.",
        { contract: { dteMin: 14, dteIdeal: 21, dteMax: 35, delta: 0.3 }, exits: { stop: -60 }, crashStand: true }),
      "overbought-fade": setup("Spike in a downtrend (retired)", "Retired 2026-11-17: lost 10.3% a trade over 284 trades in the 2007-2026 history test, every year and in both halves; the stocks moved 0.0% the puts' way. Was: under the 200-day, 2-day RSI over 92, 1.8+ standard deviations over the 20-day after a 5-day rise of 2 ATR+. Puts, closed back at the 20-day.", { probation: true, retired: true }),
      "capitulation": setup("Capitulation day", "A 3-day fall of 3 ATR+ ending on 2x volume with a close in the top 40% of the day's range. Buys shares, target the 10-day.", { calls: "shares" }),
      // Paper trial (2026-12-04, ENGINES_TRIAL_CHANNEL_LOW; the technical
      // analysis pack). Its own slots, beside the setups above.
      "channel-low": setup("Regression channel low (paper trial)", "Paper trial, unproven (added 2026-12-04): above the 200-day in a straight rising 100-session regression channel (R² 0.5+), a close 2+ residual standard deviations under the line, then a close back up in the top half of the day's range. Buys $5,000 of stock, target the line, 2 ATR stop. Stands aside after a crash day, like the washout. Bought the next morning (ENGINES_CLOSE_ENTRY on: at the 16:10 ET run on that day's close).",
        { calls: "shares", trial: true, apart: true, slots: 4, perRun: 2, idSuffix: "CL" }),
      // Paper trial (2026-11-19, ENGINES_TRIAL_RSI2_DIP). In the 2007-2026
      // test on real prices: +0.62% a trade over 4,181 trades (+0.63% /
      // +0.62% by half), ahead of the same stocks on random days (t 3.0) and
      // of SPY (t 5.1), but under the bar for 553 tries (t 3.9) and weak on
      // sector funds (+0.21%), so it is unproven: labeled, on paper only.
      "rsi2-dip": setup("RSI(2) dip in an uptrend (paper trial)", "Paper trial, unproven (added 2026-11-19): above the 200-day with a 2-day RSI under 5. Buys $5,000 of stock and sells on a close back above the 5-day average, after 10 sessions, or at the usual 2 ATR stop / 3 ATR target. Calls on these dips lost money on real option prices, so it buys shares only.",
        { calls: "shares", trial: true, idSuffix: "RD", slots: 4, perRun: 2, exits: { maxSessions: 10 } }),
      // The extreme-fear bounce test (2026-11-19, owner: "add an engine or a
      // strategy that does the extreme fear bounce and test it on webull").
      // The washout's own conditions while the market's fear and greed
      // reading is under 25 (CNN's, from fear-greed.json), with the crash
      // stand-aside built in. On real implied volatility these calls lost
      // 9.3% a trade in 2007-2026 (+14.4% on the old modeled prices), so it is
      // a labeled paper test, not a proven setup: one call plus a shares twin,
      // scored apart. Its own pool (`pool`: slots, run limit and the
      // one-per-name rule apart from the washout bounce), its own trade IDs
      // (suffix "-XF") and its own contract at Webull (`ownFills`: it never
      // takes a contract another trade already holds, so it is never a
      // follower and nothing is counted twice).
      "fear-bounce": setup("Extreme-fear bounce (test)", "Test since 2026-11-19. The washout in an uptrend (above the 200-day, 2-day RSI under 8, 1.8+ standard deviations under the 20-day after a 5-day drop of 2 ATR+) while CNN's fear and greed reading is under 25. Stands aside when the prior five sessions had a one-day drop of 7% or more. Buys one call of about 0.3 delta, 14 to 35 days out, plus a shares twin, scored apart; -60% stop on the call, closed back at the 20-day.",
        { test: true, instrument: "both", qty: 1, pool: "fear", slots: 3, perRun: 1, ownFills: true, idSuffix: "XF", crashStand: true,
          contract: { dteMin: 14, dteIdeal: 21, dteMax: 35, delta: 0.3 }, exits: { stop: -60 } }),
    }),
    test: "history",
  }),
  // Downside puts (2026-11-20, owner: "an engine that only fires puts but
  // under certain conditions, it checks out market risk, sentiment and odds,
  // our bubble tracker feature, and makes decisions based off stocks losing
  // 200 SMA, market news"). A live paper test at half the risk budget: in
  // the 2007-2026 history test (about 70 stocks, 1,881 first closes under
  // the 200-day after 20+ sessions above it) the stocks rose 1.6% over the
  // next 20 sessions and 45-day puts lost money under every gate the test
  // could see (best: SPY under its 200-day with hikes priced, -7.5% a trade;
  // survivorship makes puts look worse than they were). The market tape, the
  // bubble tracker and the news read have no stored history, so the live
  // record is the test (`test: "forward"`). Owner Settings ENGINES_DOWNSIDE.
  downside: freeze({
    id: "downside", tag: "DWN", name: "Downside puts",
    idea: "Buys puts only, and only while the market tape Top Picks uses reads risk-off or severe risk-off. It looks for stocks that just lost their 200-day after a run above it, with a falling 50-day and weaker than the S&P over three months, and scores them up for the bubble tracker (AI buildout and whole-market stage), rate hikes priced in, and a news spike with a souring tone. It stands aside before a report and when options are very rich, and halves its size in extreme fear. A live test at half the risk budget, held under the put contract cap (10 by default).",
    reads: ["Market tape (risk-off or severe, the Top Picks read)", "Close against the 200-day and 50-day, 3-month return against SPY", "Bubble tracker stages and the stock's AI buildout role", "2-year yield against fed funds (hikes priced)", "News volume and tone (GDELT; a stock with no fresh read gets no news points), Federal Register notices (logged only)", "Fear and greed, IV richness, report dates"],
    universe: "stocks", slots: 4, perRun: 2, liveTest: true, onlySide: "put",
    // Half the Owner's risk budget a trade (ENGINES_RISK_USD); a candidate
    // in extreme fear (fear and greed under 25) halves it again.
    budgetX: ROOM_NOW.budgetX.downside,
    contract: freeze({ dteMin: 30, dteIdeal: 45, dteMax: 70, delta: 0.5 }),
    exits: freeze({ tp: 50, stop: -40, maxSessions: 20 }),
    bar: freeze({ base: 60, min: 56, max: 76, step: 2 }),
    firstRules: DOWNSIDE_RULES1,
    rules: ownRules("downside", DOWNSIDE_RULES1),
    ownRules: true,
    forwardWhy: "This engine fires only on the live market tape (risk-off or severe), and reads the bubble tracker and the news, none of which has a stored history, so it is judged forward only: its paper record and its shadow trades are the test. The part history can see (stocks losing their 200-day, 2007-2026) lost money on 45-day puts under every gate tested.",
    setups: freeze({
      "lost-200": setup("Lost the 200-day in a risk-off market", "The market tape reads risk-off or severe risk-off; the stock closed under its 200-day within the last 10 sessions after at least 15 of the 20 sessions before closed above it; its 50-day is falling and it trails SPY over three months. Not within 6 sessions of a report, not when options are very rich. Puts of about 0.5 delta, 30 to 70 days out (ideal 45): +50% target, -40% stop, 20 sessions, or a close back 0.5 ATR over the 200-day."),
    }),
    test: "forward",
  }),
  // Core engines (2026-11-17, "beat the S&P" plan: owner chose Trend follower,
  // Momentum basket and the Allocator). Long-only, shares only, one check a
  // month at the first decision run of a new month, read from month-end
  // closes. `lotUsd` is the stock bought per holding: the trend follower is
  // one $50,000 holding and the basket ten $3,000 holdings (about half and a
  // third of a $100,000 account; the option engines are the rest).
  trend: freeze({
    id: "trend", tag: "TRD", name: "Trend follower",
    idea: "Holds one index fund while its trend is up and steps aside when it turns. Each month it compares the last 12 months of the S&P 500 (SPY) and the Nasdaq-100 (QQQ) and holds the stronger one if it beat T-bills; otherwise it holds Treasuries (TLT), or T-bills (cash) when Treasuries are falling too. Shares only, long only, a few trades a year.",
    reads: ["SPY, QQQ and TLT month-end closes (12 months)", "Fed funds rate (the T-bill return)"],
    universe: "etfs", slots: 1, perRun: 1, core: true, standing: true, lotUsd: 50000, resize: coreResizeOf("trend"), weekly: CORE_WEEKLY,
    contract: freeze({ shares: true }),
    exits: freeze({}),
    bar: freeze({ base: 0, min: 0, max: 0, step: 0 }),
    rules: coreRules("trend"),
    setups: freeze({
      "index": setup("Stronger index fund", "SPY or QQQ, whichever rose more over the last 12 months, while that rise beat T-bills. Held until a monthly check picks something else.", { calls: "shares" }),
      "bonds": setup("Treasuries", "TLT when neither index fund beat T-bills over 12 months and TLT did. Held until a monthly check picks something else.", { calls: "shares" }),
    }),
    test: "history",
  }),
  momentum: freeze({
    id: "momentum", tag: "MOM", name: "Momentum basket",
    idea: "Owns the ten covered stocks that rose the most over the last 12 months (leaving out the latest month), equal weight in shares, and re-picks them once a month. While the S&P 500 is under its 10-month average it holds Treasuries (TLT) instead, or T-bills when Treasuries are falling too. Long only.",
    reads: ["Month-end closes of every covered stock (13 months)", "SPY against its 10-month average", "TLT and the fed funds rate"],
    universe: "stocks", slots: 10, perRun: 10, core: true, standing: true, lotUsd: 3000, top: 10, resize: coreResizeOf("momentum"), weekly: CORE_WEEKLY,
    // The VIX and rates pack (2026-11-21): the non-tech sector switch
    // (ENGINES_MOM_SECTORS) and the volatility target (ENGINES_VOL_TARGET).
    sectorSwitch: true, sectorFunds: HEDGE.sectorFunds, sectorTop: HEDGE.sectorTop, volTarget: HEDGE.volTarget.momentum,
    contract: freeze({ shares: true }),
    exits: freeze({}),
    bar: freeze({ base: 0, min: 0, max: 0, step: 0 }),
    rules: coreRules("momentum"),
    setups: freeze({
      "top-10": setup("Ten strongest stocks", "One of the ten covered stocks with the biggest rise from 12 months ago to 1 month ago. Held while it stays in the ten at each monthly check.", { calls: "shares" }),
      "safe": setup("Treasuries while the market is weak", "The S&P 500 closed the month under its 10-month average: the whole basket's money goes to TLT if it beat T-bills over 12 months, else stays in T-bills.", { calls: "shares" }),
      "sectors": setup("Non-tech sector funds while tech is weak", "Since 2026-11-21: QQQ closed the month under its 10-month average while SPY did not. The basket holds the three strongest of nine non-tech sector funds (XLP, XLV, XLU, XLE, XLF, XLI, XLB, XLY, XLRE) by their average 3, 6 and 12-month rise, each above its 10-month average and ahead of T-bills, $10,000 each; an empty place stays in T-bills.", { calls: "shares" }),
    }),
    test: "history",
  }),
  // Multi-asset rotation (2026-11-20, owner: "build whichever engine you
  // deem worth testing in a live market environment"). A live paper test:
  // in the 2026-11-20 review a multi-asset trend book did worse than the
  // Trend follower over 2007-2026, but it is the one engine that can own
  // gold, silver, oil, small caps and Asia when stocks are not leading, so
  // it is run live to see. Three $10,000 holdings, re-picked monthly.
  rotation: freeze({
    id: "rotation", tag: "ROT", name: "Multi-asset rotation",
    idea: "Each month it ranks ten funds (US large, tech and small caps, chips, Treasuries, gold, silver, oil, Korea and China internet) by their average rise over the last 3, 6 and 12 months and holds the three strongest that are also above their 10-month average and beat T-bills over 12 months. An empty place stays in T-bills (cash). Shares only, long only, a live paper test.",
    reads: ["Month-end closes of SPY, QQQ, IWM, SMH, TLT, GLD, SLV, USO, EWY and KWEB (13 months)", "Fed funds rate (the T-bill return)"],
    universe: "etfs", slots: 3, perRun: 3, core: true, standing: true, lotUsd: 10000, top: 3, liveTest: true, resize: coreResizeOf("rotation"), weekly: CORE_WEEKLY,
    funds: freeze(["SPY", "QQQ", "IWM", "SMH", "TLT", "GLD", "SLV", "USO", "EWY", "KWEB"]),
    contract: freeze({ shares: true }),
    exits: freeze({}),
    bar: freeze({ base: 0, min: 0, max: 0, step: 0 }),
    rules: coreRules("rotation"),
    setups: freeze({
      "top-3": setup("Three strongest funds", "One of the three funds with the biggest average rise over 3, 6 and 12 months, above its 10-month average and ahead of T-bills over 12 months. Held while it stays in the three at each monthly check.", { calls: "shares" }),
    }),
    test: "history",
  }),
});

export const ENGINE_IDS = freeze(Object.keys(ENGINES));
export const engineByTag = (tag) => ENGINE_IDS.map((id) => ENGINES[id]).find((e) => e.tag === tag) || null;
export const engineName = (id) => (id === FLAGSHIP.id ? FLAGSHIP.name : id === "allocator" ? "Allocator" : ENGINES[id]?.name || id);
// The signal engines (one trade per setup) and the core engines (monthly holdings).
export const isCoreEngine = (id) => !!ENGINES[id]?.core;
export const SIGNAL_IDS = freeze(ENGINE_IDS.filter((id) => !ENGINES[id].core));
export const CORE_IDS = freeze(ENGINE_IDS.filter((id) => ENGINES[id].core));

// Exits for one trade: the setup's own when it has them, else the engine's.
// An option trade of an engine on time-only exits (the exit pack,
// 2026-11-27, ENGINES_OPT_TIME_EXITS) keeps only the session limit.
export function exitsFor(engineId, setupKey, specs = ENGINES) {
  return optionExitsFor(specs[engineId], setupKey);
}
// Does this setup's option trade run on time-only exits? The engine's
// `optTimeExits` (Reversion and Macro), never a labeled test or a paper
// trial (they keep the exits they were tested with).
export function optTimeOnly(spec, setupKey) {
  const s = spec?.setups?.[setupKey] || {};
  return spec?.optTimeExits === true && !s.test && !s.trial;
}
export function optionExitsFor(spec, setupKey) {
  const x = { ...(spec?.exits || {}), ...(spec?.setups?.[setupKey]?.exits || {}) };
  if (!optTimeOnly(spec, setupKey)) return x;
  return typeof x.maxSessions === "number" && Number.isFinite(x.maxSessions) ? { maxSessions: x.maxSessions } : {};
}
// The option a setup buys: its own window and delta where it has them
// (Reversion's washout bounce since 2026-11-17), else the engine's.
export function contractFor(spec, setupKey) {
  return { ...(spec?.contract || {}), ...(spec?.setups?.[setupKey]?.contract || {}) };
}

// The registry with some money-leak fixes switched off (`fixes`: { id: bool },
// a missing id counts as on). All on returns ENGINES itself. Off puts the
// setup, the engine's share stop and the rules note back as they were; the
// option size is the book's (engineSwitches().optionUsd).
const UNDO = freeze({
  retirePuts: [
    ["technicals", "breakdown", setup("Range breakdown", "A close through the prior 55-day low, a move of 0.8 ATR+, volume 1.4x normal, under the 200-day. Puts.")],
    ["reversion", "overbought-fade", setup("Spike in a downtrend", "Under the 200-day, 2-day RSI over 92, 1.8+ standard deviations over the 20-day after a 5-day rise of 2 ATR+. Puts, closed back at the 20-day.", { probation: true })],
  ],
  bounce: [["reversion", "oversold-bounce", setup("Washout in an uptrend", "Above the 200-day, 2-day RSI under 8, 1.8+ standard deviations under the 20-day after a 5-day drop of 2 ATR+. Calls, closed when price is back at the 20-day.")]],
  stockStop: [["technicals", null, { sharesStopAtr: null, sharesOwnStop: true }]],
  size: [],
  fillBasis: [],
  riskSize: [],
  conviction: [],
  tecShares: [
    ["technicals", "squeeze", setup("Squeeze break", "Bollinger width in the lowest 15% of six months, then a close outside the band with volume.")],
    ["technicals", "rally-fade", setup("Downtrend rally fade", "A downtrend (price, 50-day and 200-day in order, 50-day still falling), a 2-day RSI spike near the 20-day, then a close back down. Puts.", { probation: true })],
  ],
  crashStand: [["reversion", "oversold-bounce", null, { crashStand: false }]],
  // Switched off: the test opens nothing (open test trades run to their exits).
  fearBounce: [["reversion", "fear-bounce", null, { retired: true, switchedOff: true }]],
  convNoScore: [["reversion", null, { convScore: true }], ["macro", null, { convScore: true }]],
  runInShares: [["earnings", "run-in", null, { ivShares: false }]],
  // Applied only while the quantamental pack's put rule is off too (that
  // rule sets the put slots itself; UNDO_AFTER).
  funPuts: [["fundamentals", null, { slots: 5, sideSlots: freeze({ call: 3, put: 2 }) }]],
  // Switched off: the engine reads no news and sizes no long by the tape.
  newsGate: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { newsGate: false }]),
  tapeSize: SIGNAL_SIX.map((id) => [id, null, { tapeSize: false }]),
  // Switched off: no setup is braked (the brake table is still kept).
  loserBrake: SIGNAL_SIX.map((id) => [id, null, { loserBrake: false }]),
  tecNoScore: [["technicals", null, { convScore: true }]],
  // The VIX and rates pack (2026-11-21).
  vixPause: PAUSE_ENGINES.map((id) => [id, null, { vixPause: false }]),
  hikePause: PAUSE_ENGINES.map((id) => [id, null, { hikePause: false }]),
  momSectors: [["momentum", null, { sectorSwitch: false }]],
  volTarget: [["momentum", null, { volTarget: null }]],
  // The logic audit fixes (2026-11-21).
  dearFull: [["downside", null, { dearFull: false }]],
  allocAdvise: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { allocAdvise: false }]),
  heldSameSide: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { heldSameSide: false }]),
  slotRetry: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { slotRetry: false }]),
  runInEarly: [["earnings", null, { runInEarly: false }]],
  // The bounce skip rules (2026-11-22).
  bounceSkip: [["reversion", null, { bounceSkip: false }]],
  // The trade audit fixes (2026-11-24).
  contractFit: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { contractFit: false }]),
  liquidAnd: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { liquidAnd: false }]),
  shareRisk: SIGNAL_SIX.map((id) => [id, null, { shareRisk: false }]),
  // The exit pack (2026-11-27).
  optTimeExits: [["reversion", null, { optTimeExits: false }], ["macro", null, { optTimeExits: false }]],
  tecNoTarget: [["technicals", null, { noShareTarget: false }]],
  // The quantamental pack (2026-11-28).
  funPutsDown: [
    ["fundamentals", null, { slots: 8, sideSlots: freeze({ call: 3, put: 5 }) }],
    ["fundamentals", "rank-bottom", setup("Bottom of the rank", "One of the 8 worst-ranked stocks, not inside six sessions of its report, not far above its 200-day. Puts, held while the stock stays in the bottom third.")],
  ],
  funShares: [
    ["fundamentals", null, { sharesStopAtr: null, sharesOwnStop: true, noShareTarget: false }],
    ["fundamentals", "rank-top", setup("Top of the rank", "One of the 8 best-ranked stocks, not inside six sessions of its report, not far under its 200-day. Calls, held while the stock stays in the top third.")],
  ],
  funWeights: [["fundamentals", null, { rankWeights: RANK.weightsBefore }]],
  // The news events pack (2026-11-29).
  eventGate: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { eventGate: false }]),
  // The company credit pack (2026-12-01).
  creditGate: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { creditGate: false }]),
  // The storyline pack (2026-12-22).
  storylineGate: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { storylineGate: false }]),
  // The management pack (2026-12-01).
  scaleOut: SIGNAL_SIX.map((id) => [id, null, { scaleOut: false }]),
  // The strategy review pack (2026-12-02).
  fearPutBrake: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { fearPutBrake: false }]),
  reliefTape: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { reliefTape: false }]),
  oppositeHalf: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { oppositeHalf: false }]),
  themeCap: SIGNAL_SIX.map((id) => [id, null, { themeCap: false }]),
  dipLadder: [["reversion", null, { dipLadder: false }]],
  ivVehicle: SIGNAL_SIX.map((id) => [id, null, { ivVehicle: false }]),
  learnMeasure: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { learnMeasure: false }]),
  // One budget per signal (2026-12-03).
  twinBudget: SIGNAL_SIX.map((id) => [id, null, { twinBudget: false }]),
  // The entry EV gate (2026-12-02).
  evGate: [...SIGNAL_SIX, "downside"].map((id) => [id, null, { evGate: false }]),
  // Fundamentals shares only (2026-12-07): the instrument setting and the
  // puts come back (merged, so the other packs' setup text stays).
  funSharesOnly: [["fundamentals", "rank-top", null, { instrument: null }], ["fundamentals", "rank-bottom", null, { retired: false }]],
  // Stock pay as a cost (2026-12-22).
  funStockPay: [["fundamentals", null, { stockPay: false }]],
  // The order flow clean-up (2026-12-22): the squeeze's +3 and the flow
  // score's -0.5 come back.
  flowNoShortVol: [["flow", null, { shortVolPoints: true }]],
  // The gamma set-up sells at the call wall again.
  flowWallTarget: [["flow", null, { wallTarget: true }], ["flow", "gamma-wall", null, { how: `${GAMMA_HOW} Buys shares, target the call wall.` }]],
  // Core rebalance (2026-12-22): kept holdings keep the size they opened with.
  coreResize: [["trend", null, { resize: null }], ["momentum", null, { resize: null }], ["rotation", null, { resize: null }]],
  // The event rules (2026-12-30): the reaction trade opens on paper again.
  reactionLogged: [["macro", "event-after", null, { logOnly: false, how: REACTION_HOW }]],
  // The run-in repair (2026-12-30): very rich options buy nothing again.
  runInDear: [["earnings", "run-in", null, { bothShares: false }]],
  // The weekly parts (2027-01-11): the whole engine at the month-end check.
  coreWeekly: [["trend", null, { weekly: null }], ["momentum", null, { weekly: null }], ["rotation", null, { weekly: null }]],
});
// A fix whose undo is applied after another's, and only while that one is
// off too: the downtrend pack's five puts (funPuts) sit under the
// quantamental pack's three (funPutsDown).
const UNDO_AFTER = freeze({ funPuts: "funPutsDown" });
// Owner Settings instrument choice per signal engine (2026-11-19):
// "default" (the registry), "options", "shares" (the up side buys shares;
// a put stays an option) or "both" (an option plus a shares twin).
export const INSTRUMENT_CHOICES = freeze(["default", "options", "shares", "both"]);
// What each signal engine buys when Owner Settings has no choice saved
// (2026-12-02, owner: "I want calls back"): an option plus a shares twin on
// the up side, so bullish signals buy calls again while the share trades that
// the history test favoured keep running beside them, each scored on its own
// line. "default" in Owner Settings goes back to each setup's own choice.
export const INSTRUMENT_DEFAULTS = freeze({ earnings: "both", macro: "both", technicals: "both", fundamentals: "both", flow: "both", reversion: "both" });
const instEnv = (id) => `ENGINES_INSTRUMENT_${id.toUpperCase()}`;
export const instrumentEnvKey = instEnv;
export function engineSpecs(fixes = ALL_FIXES, trials = ALL_TRIALS, inst = null, maxQty = BOOK.riskMaxQty, putMaxQty = BOOK.putMaxQty, caps = null, leads = LEAD_DEFAULT) {
  const off = ENGINE_FIX_IDS.filter((id) => fixes?.[id] === false);
  const trialsOff = ENGINE_TRIALS.filter((t) => trials?.[t.id] === false);
  const instOf = (id) => (inst && INSTRUMENT_CHOICES.includes(inst[id]) && inst[id] !== "default" ? inst[id] : null);
  const cap = normalizeMaxQty(maxQty), putCap = normalizePutMaxQty(putMaxQty);
  const premCap = normalizePremiumUsd(caps?.maxPremiumUsd), shareCap = normalizeSharesMaxUsd(caps?.sharesMaxUsd), putPrem = normalizePutPremiumUsd(caps?.putMaxPremiumUsd);
  if (!off.length && !trialsOff.length && !ENGINE_IDS.some(instOf) && cap === BOOK.riskMaxQty && putCap === BOOK.putMaxQty && premCap === BOOK.maxPremiumUsd && shareCap === BOOK.sharesMaxUsd && putPrem === BOOK.putMaxPremiumUsd && sameLeads(leads, LEAD_DEFAULT)) return ENGINES;
  const on = Object.fromEntries(ENGINE_FIX_IDS.map((id) => [id, !off.includes(id)]));
  const trialsOn = Object.fromEntries(ENGINE_TRIAL_IDS.map((id) => [id, !trialsOff.some((t) => t.id === id)]));
  const out = {};
  for (const id of ENGINE_IDS) {
    const e = ENGINES[id];
    // A core engine takes only the VIX and rates pack's switches (2026-11-21).
    if (e.core) {
      if (!off.some((f) => (FIX_ENGINES[f] || []).includes(id))) { out[id] = e; continue; }
      let cs = { ...e, rules: coreRules(id, on) };
      for (const f of off) for (const [eid, key, patch] of UNDO[f]) if (eid === id && !key) cs = { ...cs, ...patch };
      out[id] = freeze(cs); continue;
    }
    // An engine born after the fixes (Downside puts, 2026-11-20) keeps its
    // own rules (with the logic audit fixes on top, 2026-11-21); the
    // switches that reach it still patch it below.
    let spec = { ...e, rules: e.ownRules ? (off.some((f) => (FIX_ENGINES[f] || []).includes(id)) ? ownRules(id, e.firstRules || e.rules, on) : e.rules) : fixRules(id, on, instOf(id), trialsOn, cap, putCap, { maxPremiumUsd: premCap, sharesMaxUsd: shareCap, putMaxPremiumUsd: putPrem }, leads) }, setups = { ...e.setups };
    // The lead engines (2026-12-01, Owner Settings ENGINES_LEAD).
    // Only set when it differs from the registry, so an unchanged engine
    // stays deep-equal to its registry entry.
    if (LEAD_ENGINES.includes(id)) { if (leads.includes(id)) spec.lead = true; else if (e.lead) spec.lead = false; }
    // A trial switched off is retired for new trades (open ones keep their exits).
    for (const t of trialsOff) if (t.engine === id && setups[t.setup]) setups[t.setup] = freeze({ ...setups[t.setup], retired: true });
    const undone = off.filter((f) => !UNDO_AFTER[f] || off.includes(UNDO_AFTER[f]));
    undone.sort((a, b) => (UNDO_AFTER[a] ? 1 : 0) - (UNDO_AFTER[b] ? 1 : 0));
    for (const f of undone) for (const [eid, key, patch, merge] of UNDO[f]) {
      if (eid !== id) continue;
      if (key && merge) setups[key] = freeze({ ...setups[key], ...merge });
      else if (key) setups[key] = patch; else spec = { ...spec, ...patch };
    }
    if (instOf(id)) spec.instrument = instOf(id);
    // Fundamentals shares only (2026-12-07) wins over the older packs' undo:
    // with ENGINES_FUN_SHARES off or ENGINES_FUN_PUTS_DOWN off the setups are
    // replaced whole above, so shares only and the retired puts go back on.
    if (id === "fundamentals" && on.funSharesOnly) {
      if (setups["rank-top"] && setups["rank-top"].instrument !== "shares") setups["rank-top"] = freeze({ ...setups["rank-top"], instrument: "shares" });
      if (setups["rank-bottom"] && !setups["rank-bottom"].retired) setups["rank-bottom"] = freeze({ ...setups["rank-bottom"], retired: true });
    }
    out[id] = id === "fundamentals" ? withFunIdea({ ...spec, setups: freeze(setups) }) : freeze({ ...spec, setups: freeze(setups) });
  }
  return freeze(out);
}

// What a candidate buys: "shares" for the call side of a setup marked
// `calls: "shares"` (unless ENGINES_SHARES=0), else "option". A put is always
// an option: the engines never short stock.
// A core engine always buys shares (ENGINES_SHARES only moves the signal
// engines' setups).
// Since 2026-11-19 it can also be "both" (an option trade plus a shares twin,
// scored apart): a setup's own `instrument` (the extreme-fear bounce test)
// wins, then the Owner Settings choice for the engine (`spec.instrument`:
// "options", "shares" or "both"), then the setup's `calls`. ENGINES_SHARES=0
// only moves the registry's own share setups back to options.
export function instrumentFor(spec, setupKey, side, { shares = true } = {}) {
  if (spec?.core) return "shares";
  if (side === "put") return "option";
  const s = spec?.setups?.[setupKey] || {};
  // A setup pinned to shares (Fundamentals shares only, 2026-12-07) still
  // follows ENGINES_SHARES=0, which puts every share setup back on options.
  if (s.instrument === "shares" && !shares) return "option";
  if (s.instrument === "both" || s.instrument === "shares" || s.instrument === "options") return s.instrument === "options" ? "option" : s.instrument;
  if (spec?.instrument === "options") return "option";
  if (spec?.instrument === "shares" || spec?.instrument === "both") return spec.instrument;
  return shares && s.calls === "shares" ? "shares" : "option";
}
export const isSharesTrade = (t) => t?.contract?.structure === "shares";

// Close entries (2026-12-22, ENGINES_CLOSE_ENTRY): the setups the after-close
// run (16:10 ET) reads on that day's finished bar and buys in shares, instead
// of the next morning. Off by default: the +0.24% first night that suggested it
// came from trades the history test had picked with the next open in hand.
// Every channel low on the same stocks made +0.04% (t 0.9, 967 signals), less
// than an after-hours order costs.
export const CLOSE_ENTRY_SETUPS = freeze({ reversion: freeze(["channel-low"]) });

// ENGINES env: unset / "on" = run; "pause" = manage open trades, open none;
// "0" / "off" / "false" = freeze (files carried forward untouched).
// ENGINES_OFF: comma list of engine ids or tags that open no new trades.
// ENGINES_SHARES: "0" / "off" puts every setup back on options (open share
// trades are still managed to their exits).
// ENGINES_ALLOCATOR: unset / "advise" = the Allocator records its read on
// every signal trade and holds nothing back (the default since 2026-11-17:
// holding back lowered the dollar total in both history runs); "on" = it
// holds back setups expected to lose in today's market; "0" / "off" = not run.
// ENGINES_FIX_RETIRE_PUTS, ENGINES_FIX_BOUNCE,
// ENGINES_FIX_SIZE, ENGINES_FIX_TEC_SHARES: the money-leak fixes
// (2026-11-17), and ENGINES_FILL_BASIS, ENGINES_RISK_SIZE,
// ENGINES_SIZE_MULTIPLIER, ENGINES_TEC_SHARES_ONLY, ENGINES_CRASH_STANDASIDE,
// ENGINES_FEAR_BOUNCE: honest paper trades (2026-11-19). Each on unless set
// to "0" / "off" (Owner Settings; no repo variable). `fixes` is { id: bool };
// `optionUsd` is the $2,000 premium size (null = one contract), used only
// while risk sizing is off. ENGINES_RISK_USD is the risk budget (default
// BOOK.riskUsd). ENGINES_INSTRUMENT_EARNINGS, _MACRO, _TECHNICALS,
// _FUNDAMENTALS, _FLOW, _REVERSION: "default" | "options" | "shares" |
// "both" (`inst`). ENGINES_MAX_QTY: the most contracts a risk-sized option
// trade buys, 1 to 200 (default 200 since 2026-11-23; 25 from 2026-11-20).
// ENGINES_MAX_PREMIUM_USD: the most premium one risk-sized option trade
// buys, $1,000 to $1,000,000 (default $200,000, since 2026-11-23).
// ENGINES_SHARES_MAX_USD: the most stock one risk-sized share trade buys,
// $1,000 to $1,000,000 (default $250,000 since 2026-11-23; $25,000 before).
// ENGINES_PER_RUN_TOTAL: new signal-engine trades per run, all engines
// together, 1 to 25 (default 20 since 2026-11-23; 5 before).
// ENGINES_PUT_MAX_QTY: the most contracts a risk-sized put buys, 1 to 200
// (default 100 since 2026-11-23, 10 from 2026-11-20; under ENGINES_MAX_QTY
// too). ENGINES_PUT_MAX_PREMIUM_USD: the most premium a risk-sized put buys,
// $1,000 to $1,000,000 (default $100,000, since 2026-11-23; under
// ENGINES_MAX_PREMIUM_USD too).
// ENGINES_FUN_PUTS5, ENGINES_NEWS_GATE, ENGINES_TAPE_SIZE: the downtrend pack
// (2026-11-20), each on unless "0" / "off". ENGINES_LOSER_BRAKE,
// ENGINES_TEC_NO_SCORE: the scorecard pack (2026-11-21), the same.
// ENGINES_VARIANTS: the variant shadows, on unless "0" / "off".
// ENGINES_VIX_PAUSE, ENGINES_HIKE_PAUSE, ENGINES_MOM_SECTORS, ENGINES_VOL_TARGET
// and the paper trial ENGINES_TRIAL_VIX_ROLLOVER: the VIX and rates pack
// (2026-11-21), the same way, except ENGINES_HIKE_PAUSE: off by default since
// 2026-11-22 (owner), on only with "1" / "on".
// { mode: "risk", budget, conviction, maxQty, putMaxQty, maxPremiumUsd, putMaxPremiumUsd, sharesMaxUsd } or
// { mode: "premium" | "one", optionUsd }.
export function engineSwitches(env = process.env) {
  const raw = String(env.ENGINES ?? "").trim().toLowerCase();
  const mode = /^(0|off|false|no)$/.test(raw) ? "off" : raw === "pause" ? "pause" : "on";
  const isOff = (v) => /^(0|off|false|no)$/.test(String(v ?? "").trim().toLowerCase());
  const isOn = (v) => /^(1|on|true|yes)$/.test(String(v ?? "").trim().toLowerCase());
  // Each key is read by name (the Owner Settings smoke checks every key is
  // really read); ENGINE_FIXES carries the same names for the page.
  const fixes = {
    retirePuts: !isOff(env.ENGINES_FIX_RETIRE_PUTS),
    bounce: !isOff(env.ENGINES_FIX_BOUNCE),
    size: !isOff(env.ENGINES_FIX_SIZE),
    stockStop: !isOff(env.ENGINES_FIX_TEC_SHARES),
    fillBasis: !isOff(env.ENGINES_FILL_BASIS),
    riskSize: !isOff(env.ENGINES_RISK_SIZE),
    conviction: !isOff(env.ENGINES_SIZE_MULTIPLIER),
    tecShares: !isOff(env.ENGINES_TEC_SHARES_ONLY),
    crashStand: !isOff(env.ENGINES_CRASH_STANDASIDE),
    fearBounce: !isOff(env.ENGINES_FEAR_BOUNCE),
    convNoScore: !isOff(env.ENGINES_CONV_NO_SCORE),
    runInShares: !isOff(env.ENGINES_RUNIN_BY_IV),
    funPuts: !isOff(env.ENGINES_FUN_PUTS5),
    newsGate: !isOff(env.ENGINES_NEWS_GATE),
    tapeSize: !isOff(env.ENGINES_TAPE_SIZE),
    loserBrake: !isOff(env.ENGINES_LOSER_BRAKE),
    tecNoScore: !isOff(env.ENGINES_TEC_NO_SCORE),
    vixPause: !isOff(env.ENGINES_VIX_PAUSE),
    hikePause: isOn(env.ENGINES_HIKE_PAUSE),
    momSectors: !isOff(env.ENGINES_MOM_SECTORS),
    volTarget: !isOff(env.ENGINES_VOL_TARGET),
    dearFull: !isOff(env.ENGINES_FIX_DEAR_FULL),
    allocAdvise: !isOff(env.ENGINES_FIX_ALLOC_ADVISE),
    heldSameSide: !isOff(env.ENGINES_FIX_HELD_SAME_SIDE),
    slotRetry: !isOff(env.ENGINES_FIX_SLOT_RETRY),
    runInEarly: !isOff(env.ENGINES_FIX_RUNIN_EARLY),
    bounceSkip: !isOff(env.ENGINES_BOUNCE_SKIP),
    contractFit: !isOff(env.ENGINES_FIX_CONTRACT_FIT),
    liquidAnd: !isOff(env.ENGINES_FIX_LIQUIDITY),
    shareRisk: !isOff(env.ENGINES_FIX_SHARE_RISK),
    optTimeExits: !isOff(env.ENGINES_OPT_TIME_EXITS),
    tecNoTarget: !isOff(env.ENGINES_TEC_NO_TARGET),
    // The quantamental pack (2026-11-28).
    funPutsDown: !isOff(env.ENGINES_FUN_PUTS_DOWN),
    funShares: !isOff(env.ENGINES_FUN_SHARES),
    funWeights: !isOff(env.ENGINES_FUN_WEIGHTS),
    // The news events pack (2026-11-29).
    eventGate: !isOff(env.ENGINES_EVENT_GATE),
    // The company credit pack (2026-12-01).
    creditGate: !isOff(env.ENGINES_CREDIT_GATE),
    // The management pack (2026-12-01).
    scaleOut: isOn(env.ENGINES_SCALE_OUT),
    // The strategy review pack (2026-12-02).
    fearPutBrake: !isOff(env.ENGINES_FEAR_PUT_BRAKE),
    reliefTape: !isOff(env.ENGINES_RELIEF_TAPE),
    oppositeHalf: !isOff(env.ENGINES_OPPOSITE_HALF),
    themeCap: !isOff(env.ENGINES_THEME_CAP),
    dipLadder: !isOff(env.ENGINES_DIP_LADDER),
    ivVehicle: !isOff(env.ENGINES_IV_VEHICLE),
    learnMeasure: !isOff(env.ENGINES_LEARN_MEASURE),
    // One budget per signal (2026-12-03).
    twinBudget: !isOff(env.ENGINES_TWIN_BUDGET),
    // The entry EV gate (2026-12-02).
    evGate: !isOff(env.ENGINES_EV_GATE),
    // Fundamentals shares only (2026-12-07).
    funSharesOnly: !isOff(env.ENGINES_FUN_SHARES_ONLY),
    // Stock pay as a cost (2026-12-22).
    funStockPay: !isOff(env.FCF_AFTER_STOCK_PAY),
    // The order flow clean-up (2026-12-22).
    flowNoShortVol: !isOff(env.ENGINES_FLOW_NO_SHORT_VOL),
    flowWallTarget: !isOff(env.ENGINES_FLOW_WALL_3ATR),
    // Core rebalance (2026-12-22).
    coreResize: !isOff(env.ENGINES_CORE_RESIZE),
    // The storyline pack (2026-12-22).
    storylineGate: !isOff(env.ENGINES_STORYLINE_GATE),
    // The event rules (2026-12-30).
    reactionLogged: !isOff(env.ENGINES_REACTION_LOG_ONLY),
    runInDear: !isOff(env.ENGINES_RUNIN_DEAR_SHARES),
    // The weekly parts (2027-01-11).
    coreWeekly: !isOff(env.ENGINES_CORE_WEEKLY),
  };
  const optionUsd = fixes.size ? BOOK.optionUsd : null;
  // Risk sizing (2026-11-19): the budget is an Owner Settings number; an
  // unreadable or out-of-range value falls back to the default.
  const rawRisk = Number(String(env.ENGINES_RISK_USD ?? "").trim());
  const riskUsd = String(env.ENGINES_RISK_USD ?? "").trim() !== "" && Number.isFinite(rawRisk) && rawRisk >= 500 && rawRisk <= 10000 ? rawRisk : BOOK.riskUsd;
  // The contract cap (2026-11-20): Owner Settings number, 1 to 200 (default
  // 200 since 2026-11-23; 25 before).
  const maxQty = normalizeMaxQty(String(env.ENGINES_MAX_QTY ?? "").trim() === "" ? null : Number(String(env.ENGINES_MAX_QTY).trim()));
  // The put cap (2026-11-20): Owner Settings number, 1 to 200 (default 100
  // since 2026-11-23; 10 before).
  const putMaxQty = normalizePutMaxQty(String(env.ENGINES_PUT_MAX_QTY ?? "").trim() === "" ? null : Number(String(env.ENGINES_PUT_MAX_QTY).trim()));
  // The premium cap and the share cap (2026-11-23): Owner Settings numbers.
  const maxPremiumUsd = normalizePremiumUsd(String(env.ENGINES_MAX_PREMIUM_USD ?? "").trim() === "" ? null : Number(String(env.ENGINES_MAX_PREMIUM_USD).trim()));
  const sharesMaxUsd = normalizeSharesMaxUsd(String(env.ENGINES_SHARES_MAX_USD ?? "").trim() === "" ? null : Number(String(env.ENGINES_SHARES_MAX_USD).trim()));
  // New signal-engine trades per run, all engines together (2026-11-23):
  // Owner Settings number, 1 to 25, default 20 (5 before).
  const perRunTotal = normalizePerRunTotal(String(env.ENGINES_PER_RUN_TOTAL ?? "").trim() === "" ? null : Number(String(env.ENGINES_PER_RUN_TOTAL).trim()));
  const putMaxPremiumUsd = normalizePutPremiumUsd(String(env.ENGINES_PUT_MAX_PREMIUM_USD ?? "").trim() === "" ? null : Number(String(env.ENGINES_PUT_MAX_PREMIUM_USD).trim()));
  const sizing = fixes.riskSize ? { mode: "risk", budget: riskUsd, conviction: !!fixes.conviction, maxQty, putMaxQty, maxPremiumUsd, putMaxPremiumUsd, sharesMaxUsd } : { mode: optionUsd ? "premium" : "one", optionUsd };
  const instRaw = {
    earnings: env.ENGINES_INSTRUMENT_EARNINGS, macro: env.ENGINES_INSTRUMENT_MACRO, technicals: env.ENGINES_INSTRUMENT_TECHNICALS,
    fundamentals: env.ENGINES_INSTRUMENT_FUNDAMENTALS, flow: env.ENGINES_INSTRUMENT_FLOW, reversion: env.ENGINES_INSTRUMENT_REVERSION,
  };
  const inst = {};
  for (const id of ENGINE_IDS) {
    if (ENGINES[id].core) continue;
    const v = String(instRaw[id] ?? env[instEnv(id)] ?? "").trim().toLowerCase();
    inst[id] = INSTRUMENT_CHOICES.includes(v) ? v : (INSTRUMENT_DEFAULTS[id] || "default");
  }
  const shares = !/^(0|off|false|no)$/.test(String(env.ENGINES_SHARES ?? "").trim().toLowerCase());
  // A paper trial buys shares only, so it is off while share trades are off.
  const trials = {
    rsi2Dip: shares && !isOff(env.ENGINES_TRIAL_RSI2_DIP), fearIndex: shares && !isOff(env.ENGINES_TRIAL_FEAR_INDEX),
    bigOrder: shares && !isOff(env.ENGINES_TRIAL_BIG_ORDER), optionSurge: shares && !isOff(env.ENGINES_TRIAL_OPTION_SURGE),
    vixRollover: shares && !isOff(env.ENGINES_TRIAL_VIX_ROLLOVER),
    // The earnings straddle buys options, so it runs with share trades off too.
    straddle: !isOff(env.ENGINES_TRIAL_STRADDLE),
    // The strategy review pack (2026-12-02).
    flowScore: shares && !isOff(env.ENGINES_TRIAL_FLOW_SCORE),
    hygCredit: shares && !isOff(env.ENGINES_TRIAL_HYG_CREDIT),
    qualityDip: shares && !isOff(env.ENGINES_TRIAL_QUALITY_DIP),
    // The technical analysis pack (2026-12-04).
    fibPullback: shares && !isOff(env.ENGINES_TRIAL_FIB_PULLBACK),
    channelLow: shares && !isOff(env.ENGINES_TRIAL_CHANNEL_LOW),
    // The event desk's ideas (2026-12-04): options (and SPY shares when
    // share trades are on), one choice for both.
    eventProtect: eventDeskMode(env) !== "off",
    eventAfter: eventDeskMode(env) !== "off",
    // The month-end rebalance (2026-12-22).
    monthEnd: shares && !isOff(env.ENGINES_TRIAL_MONTH_END),
  };
  const a = String(env.ENGINES_ALLOCATOR ?? "").trim().toLowerCase();
  const allocator = /^(0|off|false|no)$/.test(a) ? "off" : /^(on|1|true|yes)$/.test(a) ? "on" : "advise";
  const off = new Set();
  for (const part of String(env.ENGINES_OFF ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const id = ENGINE_IDS.find((k) => k === part.toLowerCase() || ENGINES[k].tag === part.toUpperCase());
    if (id) off.add(id);
  }
  // The multi-asset rotation (2026-11-20, a live paper test) has its own
  // Owner Settings switch: off opens no new holdings.
  if (isOff(env.ENGINES_ROTATION)) off.add("rotation");
  // Downside puts (2026-11-20, a live paper test) the same way.
  if (isOff(env.ENGINES_DOWNSIDE)) off.add("downside");
  // Variant shadows (2026-11-21, lib/engines/variants.mjs): paper copies of
  // an engine with one variable changed. Off runs none (their books are kept).
  const variants = !isOff(env.ENGINES_VARIANTS);
  // Live VIX (2026-11-22, owner): on a decision run the VIX and VIX3M reads use
  // the bake's own quote for today instead of the prior close. Off = prior
  // close, the history test's rule. An input read, not a rule step.
  const liveVix = !isOff(env.ENGINES_LIVE_VIX);
  // Management runs (management pack, 2026-12-01, owner: "review them
  // constantly"): the 10:00 and 13:30 ET builds mark every open signal
  // trade, close what has hit an exit and sell any scale-out, and open
  // nothing (entries stay at 11:00 and 15:30). Off = the engines act only
  // on the Top Picks runs, as before. When the book acts, not a rule.
  const manage = !isOff(env.ENGINES_MANAGE);
  // Every in-session run (2026-12-07, owner: "upgrade our frequency for
  // trading"): the 10:00, 12:00, 13:30 and 14:30 ET builds open new trades
  // too, not only the 11:00 and 15:30 Top Picks runs. Off = those builds
  // only manage open trades (the management pack above).
  const everyRun = !isOff(env.ENGINES_EVERY_RUN);
  // Extended hours (lib/extended-hours.mjs, 2026-12-07): share trades
  // before and after the regular session. "entries" (default) opens share
  // trades at the 16:10 ET after-close run and sells on Webull's
  // extended-hours prices; "exits" only sells; "off" = regular hours only.
  const extended = extendedMode(env);
  // Midday options (2026-12-22, owner): option trades open from the 12:00 ET
  // run, and an option trade's time limit and days-to-expiry exit wait for it
  // too. Option spreads measured 1.33x their midday width at 10:00 ET and
  // 1.10x at 11:00 (83 names, Dec 10-11). Shares, stops, targets and event
  // exits never wait. Off = any run, as before. When the book acts, not a rule.
  const optionMidday = !isOff(env.ENGINES_OPTION_MIDDAY);
  // Close entries (2026-12-22): the channel-low trial buys its shares at the
  // 16:10 ET after-close run on that day's finished bar instead of the next
  // morning. On only when set: the recheck found no gain after costs.
  const closeEntry = isOn(env.ENGINES_CLOSE_ENTRY);
  // The lead engines (2026-12-01): Owner Settings ENGINES_LEAD, a comma list
  // of LEAD_ENGINES or "off"; unset = Macro and Reversion.
  const leads = parseLeads(env.ENGINES_LEAD);
  // The wide-list Momentum shadow basket (strategy review pack, 2026-12-02,
  // lib/engines/wide-momentum.mjs): never traded or mirrored. Off stops it
  // (its book is kept).
  const wideMomentum = !isOff(env.ENGINES_WIDE_MOMENTUM);
  // Gate shadows (2026-12-03, lib/engines/gate-shadow.mjs): a standing
  // engine's (Fundamentals') name held back by the news, event or credit gate
  // is tracked as a shadow trade, so the gate can be scored there too. Off =
  // looked at again next run with no shadow trade, as before. Measure only.
  const gateShadow = !isOff(env.ENGINES_GATE_SHADOW);
  // Webull settles (2026-12-11, lib/engines/webull-settle.mjs): an open
  // signal-engine trade whose Webull entry ended unfilled, or that the Owner
  // sold by hand at Webull, closes on the record as not counted. Off = the
  // record keeps such trades to their own exits, as before.
  const webullSettle = !isOff(env.ENGINES_WEBULL_SETTLE);
  return { mode, off, shares, allocator, fixes, trials, optionUsd, sizing, inst, maxQty, putMaxQty, caps: { maxPremiumUsd, sharesMaxUsd, putMaxPremiumUsd }, variants, liveVix, perRunTotal, manage, everyRun, extended, optionMidday, closeEntry, leads, wideMomentum, gateShadow, webullSettle, eventDesk: eventDeskMode(env) };
}
