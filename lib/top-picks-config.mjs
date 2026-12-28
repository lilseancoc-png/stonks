// Top Picks settings: roster shape, conviction bars, entry timing, exits,
// sizing and IV cost. Moved out of scripts/build.mjs (2026-11-06) with no
// change in values or behavior; build.mjs imports every name and re-exports the
// ones it exported before, so existing imports keep working. Each value still
// reads its PICKS_* environment override once, when the module loads.
// See docs/top-picks.md.
import { ENTRY_VOLATILITY_POLICY } from "./entry-volatility-risk.mjs";

export const PICKS_FILE = "picks.json";
export const GRADES_FILE = "grades.json";
// Cross-build cache for the optional AI thesis-prose gloss (hybrid: deterministic
// thesis is the source of truth, the AI just writes the natural narrative). Keyed
// per symbol:side on a signature of the structured thesis, so the gloss is only
// re-generated when the thesis composition actually changes (regime/driver/
// strategy flip) — most builds reuse it for free. Read-before-wipe / write-after.
export const PICK_THESIS_CACHE_FILE = "pick-thesis-cache.json";

// ---- Roster shape ----------------------------------------------------------
export const PICKS_COUNT = Number(process.env.PICKS_COUNT ?? 6);   // max ACTIONABLE names shipped (Strong grade + Strong thesis)
export const PICKS_WATCH_COUNT = Number(process.env.PICKS_WATCH_COUNT ?? 6); // max IDEAS/WATCH names (demoted: weak thesis or moderate grade)
// Only the TOP N data-gate survivors BY DETERMINISTIC CONVICTION are sent to
// the AI for a thesis + final grade. = PICKS_COUNT (2026-07-10, owner
// directive): the engine is deterministic-first — the deterministic grade
// alone decides WHICH six names are candidates and in what order; the AI is
// ONLY the final should-we-act check on those six (grade / veto / entry
// verdict). There is deliberately NO bench beyond the top 6: an AI reject or
// wait among them means the roster honestly ships fewer actionable picks
// (cash is a position) — it is never backfilled from below the deterministic
// cut. A name beyond the cut ships its deterministic card as a watch idea
// (buildTopPicks falls back like a keyless build; classifyPick's ai-ungraded
// demotion keeps it out of actionable while the grader is live).
export const PICKS_MAX_AI_THESES = Number(process.env.PICKS_MAX_AI_THESES ?? PICKS_COUNT);
export const PICKS_MAX_PER_SIDE = 8;                 // don't ship an all-one-way book

// ---- The conviction scale (absolute, fixed forever) ------------------------
// total = T + M + F + N + timing + ivCost.  Pillars are each clamped to +/-5,
// timing to [-8,+2], ivCost to [-2,+1], so |total| tops out ~ +/-20.
export const PICKS_MIN_CONVICTION = Number(process.env.PICKS_MIN_CONVICTION ?? 4); // actionable (Call/Put)
export const PICKS_TIER_STRONG = Number(process.env.PICKS_TIER_STRONG ?? 7);       // Strong conviction
// ---- Edge-governed selection bar (stand down harder when actually losing) ---
// computeEdgeScale already cuts SIZE when the trailing record is losing, but the
// resolved book had run a ~33% option win rate against the legacy +20%/−30% exits — an
// expectancy that needs a >60% win rate just to break even, so trading the same
// breadth of names *smaller* still trades a structurally losing book. When the
// realized option edge is materially negative, RAISE the actionable conviction
// bar toward the Strong tier so the engine ships only its highest-conviction
// reads (genuinely standing down — top-picks lessons #1 "stand down" / #6 "hold
// cash"), and relaxes automatically as the trailing record recovers.
export const PICKS_EDGE_GATE = process.env.PICKS_EDGE_GATE !== "0";       // on by default
export const PICKS_EDGE_GATE_SOFT = Number(process.env.PICKS_EDGE_GATE_SOFT ?? -8);   // edge ≤ −8% → bar +2
export const PICKS_EDGE_GATE_HARD = Number(process.env.PICKS_EDGE_GATE_HARD ?? -15);  // edge ≤ −15% → bar = Strong
export const PICKS_EDGE_GATE_MIN_N = Number(process.env.PICKS_EDGE_GATE_MIN_N ?? 12); // need this many decided closes to trust the edge
// Only closes from the last N calendar days feed the gate (2026-10-27, owner
// decision). The whole-record average could never recover once negative: a
// raised bar opens few trades, so few new closes move it. 0 = whole record.
export const PICKS_EDGE_GATE_WINDOW_DAYS = Number(process.env.PICKS_EDGE_GATE_WINDOW_DAYS ?? 10);
// While the edge gate is engaged (a losing record), an OPEN PICK needs this
// score instead of PICKS_TIER_STRONG (owner decision 2026-10-19). The candidate
// bar above alone could never bite on open picks: they already need Strong.
export const PICKS_EDGE_GATE_STRONG_BAR = Number(process.env.PICKS_EDGE_GATE_STRONG_BAR ?? 8);
// Read the newest N decided closes instead of the calendar-day window above
// (2026-11-22 review). The 10-day window held 12 closes about once a quarter,
// so the gate could almost never engage. 0 = the day window (the default).
export const PICKS_EDGE_GATE_LAST_N = Math.max(0, Math.round(Number(process.env.PICKS_EDGE_GATE_LAST_N ?? 0) || 0));
export const PICKS_PILLAR_CLAMP = 5;                 // no single pillar dominates
export const PICKS_TRAJECTORY_CLAMP = 2;             // forward-trajectory nudge into the fundamentals pillar (blend, don't dominate)

// ---- Contract selection (near-the-money, 1-3 month runway) -----------------
// 2026-07-10: the window moved out (was 14-60, ideal 21-45) — picks are
// buy-and-hold-while-the-thesis-holds trades now (no time stop), and a 2-week
// contract turns a thesis trade into a theta race. 30 DTE minimum keeps early
// decay slow; the 45-75 ideal buys the thesis 1.5-2.5 months to play out.
// MAX_EXPIRATIONS must keep covering PICKS_MAX_DTE for weekly-heavy chains.
//
// SHORTER CONTRACTS (PICKS_SHORT_DTE, on since 2026-11-22, owner decision after
// the combination test): new picks buy about a month (21-45 days, ideal 25-35)
// instead of 30-90 / ideal 45-75. 30-day contracts did better on the saved
// grades (+7.3% vs +3.5% a trade) and lost less over 20 years of the price half
// (-4.6% vs -5.4%); with the call hold exit (10 sessions) a call still has
// about two weeks left when it closes. PICKS_SHORT_DTE=0 = the earlier window.
export const PICKS_SHORT_DTE = process.env.PICKS_SHORT_DTE !== "0";
export const PICKS_DTE_VERSION = PICKS_SHORT_DTE ? "2026-11-22-short-dte" : null;
// PICKS_MIN_DTE / PICKS_MAX_DTE stay the outer data window (the chain fetch
// covers 90 days, checked by verify:risk-cost); the picker reads
// PICKS_DTE_LO / PICKS_DTE_HI, which sit inside it.
export const PICKS_MIN_DTE = 30;
export const PICKS_MAX_DTE = 90;
export const PICKS_DTE_LO = PICKS_SHORT_DTE ? 21 : PICKS_MIN_DTE;
export const PICKS_DTE_HI = PICKS_SHORT_DTE ? 45 : PICKS_MAX_DTE;
export const PICKS_IDEAL_DTE_LO = PICKS_SHORT_DTE ? 25 : 45;
export const PICKS_IDEAL_DTE_HI = PICKS_SHORT_DTE ? 35 : 75;
export const PICKS_DELTA_MIN = 0.30;
export const PICKS_DELTA_MAX = 0.50;
export const PICKS_SINGLE_DELTA_IDEAL = 0.40;
export const PICKS_DELTA_IDEAL = 0.55; // debit-spread anchor; independent of single options
export const PICKS_MAX_SPREAD_PCT = 0.12;            // bid/ask spread cap
export const PICKS_MIN_OI = 100;                      // need a real two-sided quote
export const PICKS_MAX_IV = 2.0;                       // 200% IV ceiling
export const PICKS_MAX_PREMIUM_PCT = 0.12;            // premium <= max($35, 12% of spot)
export const PICKS_MAX_PREMIUM_ABS = 35;
export const PICKS_MIN_QUALITY = 0.45;                // composite contract-quality floor

// ---- Strategy selection (structure: naked long vs defined-risk verticals) ---
// The grade decides the SIDE + conviction; selectStrategy() then decides the
// STRUCTURE from the IV regime + conviction strength + THESIS QUALITY (see
// docs/top-picks.md §Strategy). The whole point: stop reflexively buying a naked
// long into every setup, and never recommend a structure when the thesis is too
// thin to justify a defined trade. Four outcomes, one deterministic decision tree:
//   * NONE — the thesis is WEAK (assessThesisQuality tier === "weak"). We show the
//     grade but recommend no structure ("high grade, weak thesis — watch only").
//   * CREDIT vertical — the name's options are VERY RICH under the site's one IV
//     rule (lib/iv-richness.mjs: own-history percentile >= 90 AND ATM IV above
//     30-day realized vol) and the grade is a directional read: SELL the rich
//     premium on the bias side (bullish -> bull-put credit spread; bearish ->
//     bear-call), near-money short + further-OTM wing, targeting a credit
//     ~PICKS_CREDIT_WIDTH_FRAC of the strike width. High IV mean-reverts, so you
//     collect theta + a vol-contraction tailwind. Suppressed into binary events
//     (a gap maxes the loss) and on illiquid wings. (Before 2026-10-26 the credit
//     band was z >= 1.5σ or the 60th percentile.)
//   * NAKED long — RARE: very-high grade (Strong tier) AND a STRONG thesis AND IV
//     Cheap or Normal: a single long for max gamma/delta + uncapped upside,
//     accepting full premium + theta because the edge is exceptional.
//   * DEBIT vertical — the default for a grounded directional view with a non-weak
//     thesis, and the structure whenever IV is Rich but not Very rich (or Very
//     rich but event-blocked): long near-money financed by a short OTM wing. Caps
//     theta/vega + the premium at risk; capped upside is the price. A candidate
//     must clear PICKS_DEBIT_MIN_RR (reward:risk >= 1.0 — the debit can never
//     exceed half the strike width) or it is rejected, mirroring the credit
//     side's PICKS_CREDIT_WIDTH_FRAC_MIN floor.
export const PICKS_STRATEGY_AUTO = process.env.PICKS_STRATEGY_AUTO !== "0"; // off -> always naked long (legacy)
export const PICKS_SKEW_ADVERSE_RAW = Number(process.env.PICKS_SKEW_ADVERSE_RAW ?? 0.05); // 5 vol-point side premium before skew history matures
export const PICKS_CREDIT_WIDTH_FRAC = Number(process.env.PICKS_CREDIT_WIDTH_FRAC ?? 0.34); // target credit ~ 1/3 of the spread width
export const PICKS_CREDIT_WIDTH_FRAC_MIN = 0.22;      // reject a credit spread paying < this fraction of width
export const PICKS_CREDIT_SHORT_DELTA = 0.34;         // credit spread: sell ~this delta (near-the-money); the long wing is chosen by pickCreditWing to hit PICKS_CREDIT_WIDTH_FRAC
export const PICKS_DEBIT_SHORT_DELTA = 0.28;          // debit spread: short the OTM financing wing ~this delta
export const PICKS_DEBIT_MIN_RR = Number(process.env.PICKS_DEBIT_MIN_RR ?? 1.0); // reject a debit spread whose maxProfit/maxLoss < this — never pay more than width/(1+RR) (1.0 = never more than half the width)
export const PICKS_VERT_MIN_WIDTH_PCT = 0.02;         // a vertical's strikes must be >= 2% of spot apart (a real wing)
export const PICKS_VERT_MAX_SPREAD_PCT = 0.18;        // per-leg bid/ask cap on a vertical's wings (looser than a naked NTM long)
export const PICKS_VERT_MIN_OI = 50;                  // per-leg open-interest floor on a vertical's wings
export const PICKS_VERT_DELTA_BAND = 0.15;            // max |Δ| distance from the leg target — without a band, a thin chain let the "~0.34Δ" credit short silently be a 0.9Δ deep-ITM row
export const PICKS_IVRANK_STD_MIN_N = Number(process.env.PICKS_IVRANK_STD_MIN_N ?? 20); // need >= this many IV samples for a z-score
// A binary event THIS close forces a defined-risk debit (no naked long into the
// IV crush; no credit spread into the gap). Kept near the hold/contract window —
// NOT the full PICKS_MAX_DTE, or every quarterly print would block naked/credit.
export const PICKS_STRATEGY_EARNINGS_DAYS = Number(process.env.PICKS_STRATEGY_EARNINGS_DAYS ?? 14);
// DEFAULT-OFF stub. A market-wide scheduled macro print (NFP/CPI/FOMC) sets the
// book's eventRisk.active, which currently defers EVERY elevated-IV name from a
// credit spread down to a long-premium debit (selectStrategy step 1 is gated on
// !eventImminent). Because macro prints cluster ~monthly with a 5-day window,
// that means the engine almost never actually SELLS rich premium even when its
// own z-score flags it as richest. Flip this to "1" to let a DEFINED-RISK credit
// spread (width-capped, so the gap loss is bounded) fire into a *macro* event —
// it actually benefits from the post-print IV crush. Single-name EARNINGS stay
// deferred (a name-specific gap can still max the spread) and the naked-long gate
// is never relaxed. Ships OFF: retune only on RESOLVED picks, never day-1 marks.
export const PICKS_CREDIT_INTO_MACRO_EVENT = process.env.PICKS_CREDIT_INTO_MACRO_EVENT === "1";

// ---- Single options by default (2026-11-07, owner-approved "Change 1") -----
// The Jan 2 - Nov 6 backtest found debit spreads trailing single options by
// 5-8 points a trade after costs in every window (about 12 points round trip
// for a spread against 3.5 for a single; before costs they were about even).
// With this on, selectStrategy buys a single call or put by default and uses a
// debit spread only when:
//   * the stock's earnings fall inside the planned hold
//     (PICKS_STRATEGY_EARNINGS_DAYS), where the post-report IV crush is real;
//   * one contract of the single would cost more than PICKS_SINGLE_MAX_COST
//     dollars (mid x 100; checked in buildPickContract once the contract is
//     known);
//   * IV is very rich and an event blocks the credit spread (the credit rule
//     itself is unchanged), IV history is missing, or skew is adverse.
// Macro events (FOMC/CPI/PPI/jobs) no longer force a spread: the event plays
// (lib/event-play.mjs) already decide whether to trade through one. Rich (not
// very rich) IV and a moderate grade or thesis no longer force one either.
// PICKS_SINGLES_DEFAULT=0 restores the previous engine mix. New record trades
// carry PICKS_STRUCTURE_POLICY_VERSION so the Track Record draws a divider.
export const PICKS_SINGLES_DEFAULT = process.env.PICKS_SINGLES_DEFAULT !== "0";
const singleMaxCost = Number(process.env.PICKS_SINGLE_MAX_COST ?? 5000);
// Dollars per contract; 0 turns the cap off. A bad value keeps the $5,000 cap.
// A single over the cap becomes a debit spread, and a debit spread uses a width
// at or under the cap when one exists (buildPickContract).
export const PICKS_SINGLE_MAX_COST = Number.isFinite(singleMaxCost) && singleMaxCost >= 0 ? singleMaxCost : 5000;
export const PICKS_STRUCTURE_POLICY_VERSION = PICKS_SINGLES_DEFAULT ? "2026-11-singles-default" : null;

// ---- Thesis quality (assessThesisQuality) ----------------------------------
// A name's GRADE and its THESIS are scored separately. The grade says "how
// strong is the signal"; the thesis quality says "is there a clear, multi-factor,
// testable, strategy-coherent CASE behind it" (the spec's "a Strong Thesis must
// have clear drivers + supporting evidence + clear invalidation + a logical
// strategy link"). assessThesisQuality sums an auditable 0..8 points rubric and
// maps it to strong/moderate/weak; that tier crosses the grade tier in the
// execution matrix (buildTopPicks) to decide actionable vs. watch + whether a
// strategy is recommended at all.
export const PICKS_THESIS_STRONG_SCORE = Number(process.env.PICKS_THESIS_STRONG_SCORE ?? 5); // >= this (+ hard gates) -> strong thesis
export const PICKS_THESIS_MOD_SCORE = Number(process.env.PICKS_THESIS_MOD_SCORE ?? 3);       // >= this (+ alignment) -> moderate thesis

// ---- Exits -----------------------------------------------------------------
export const PICKS_OPT_TP_PCT = 0.25;                 // +25% of premium: hard take-profit (banks half + trails when PICKS_OPT_SCALE_OUT=1)
export const PICKS_OPT_STOP_PCT = 0.50;               // cut loss at -50% of premium
// Scale-out + trail (OPT-IN since 2026-07-15): the former flat +20% take-profit caps
// every winner at ~+20%, so the scale-out banked HALF at the TP and trailed the
// runner (breakeven floor, ratcheting to peak − giveback). But with the book
// capped at PICKS_MAX_OPEN_POSITIONS, armed runners held slots open for days
// and froze enrollment — the record filled to 20 open / 0 closed inside three
// sessions. Owner call: resolve fast (flat +20% TP / −50% stop) so positions
// turn over and new picks keep enrolling; PICKS_OPT_SCALE_OUT=1 restores the
// bank-half-and-trail behavior.
export const PICKS_OPT_SCALE_OUT = process.env.PICKS_OPT_SCALE_OUT === "1";           // 1 = bank half + trail the runner at the TP
export const PICKS_OPT_TRAIL_GIVEBACK_PCT = Number(process.env.PICKS_OPT_TRAIL_GIVEBACK_PCT ?? 0.25); // runner stop = max(breakeven, peak − 25pts)
// The exit ladder's confirmed-bar structural stock stop (buildExitPlan's `cut`)
// is ENFORCED in the track record: a name that closes through it resolves
// (status hit-stop-under) even if the modeled premium hasn't printed -50% at a
// mark yet — the premium stop alone only fires at build-time marks, so gaps
// sailed straight through it. 0 = display-only (legacy).
export const PICKS_UNDERLYING_STOP = process.env.PICKS_UNDERLYING_STOP !== "0";
// ---- Flagship review changes (2026-11-22) --------------------------------
// HOLD EXIT for single calls (PICKS_CALL_HOLD, ON since 2026-11-22 by owner
// decision after the combination test; PICKS_CALL_HOLD=0 turns it off): a new single call is held
// PICKS_CALL_HOLD_SESSIONS trading sessions with a -PICKS_CALL_HOLD_STOP_PCT%
// premium stop, no take-profit, no stock stop, and closes early only on a
// grade flip to the other side or expiry (status time-limit at the end). The
// history test on saved grades: +25.5%/trade vs +3.5% today, but on modeled
// prices with a fat tail, so the shadow exit (below) checks it on live marks.
export const PICKS_CALL_HOLD = process.env.PICKS_CALL_HOLD !== "0";
export const PICKS_CALL_HOLD_SESSIONS = Math.max(1, Math.min(30, Math.round(Number(process.env.PICKS_CALL_HOLD_SESSIONS ?? 10) || 10)));
export const PICKS_CALL_HOLD_STOP_PCT = Math.max(10, Math.min(100, Number(process.env.PICKS_CALL_HOLD_STOP_PCT ?? 60) || 60));
// SHADOW EXIT (measurement, on by default): every open single option also
// runs the other exit rule on the same marks and keeps it after the real
// close (lib/top-picks-exit-review.mjs). Changes no trade. 0 = off.
export const PICKS_SHADOW_EXIT = process.env.PICKS_SHADOW_EXIT !== "0";
// SOFT TIMING WAITS (PICKS_SOFT_WAITS=1): an entry held only by the soft
// timing checks (one evidence family, direction or structure not yet
// confirmed, an unproven crowded or countertrend read, a negative timing
// score) no longer blocks the trade or its AI grader slot. The hard holds stay
// (entryHardBlocked in build.mjs): the top guard (a parabola), an event or
// earnings defer, a hard wait or veto (falling knife), a reclaim or reversal
// wait, an unclear stop, a payoff under 1.5:1. The AI grader's wait still
// holds the name back. History test on saved grades: see the PR.
export const PICKS_SOFT_WAITS = process.env.PICKS_SOFT_WAITS === "1";
export const PICKS_SOFT_WAITS_VERSION = PICKS_SOFT_WAITS ? "2026-11-22-soft-waits" : null;
// PUT SKEW AGAINST THE MARKET (PICKS_SKEW_RELATIVE=1): a put's skew counts as
// adverse (forcing a spread) only when the stock's skew z-score is 1.5+ above
// SPY's, not merely 1.5+ on its own. In a sell-off every put skew is high, so
// the absolute test turned most puts into spreads exactly when singles pay.
export const PICKS_SKEW_RELATIVE = process.env.PICKS_SKEW_RELATIVE === "1";
// There is deliberately NO time stop and NO pre-earnings exit: a position is
// held — through earnings prints, past two weeks — for as long as its thesis
// stays intact and the contract hasn't expired (resolvePickOutcome's
// thesis-broken exit is the invalidation path). The theta stop below remains:
// a dead-money bleeder is a vehicle failure, not a thesis call.
export const PICKS_THETA_STOP_PCT = 0.025;            // dead-money bleed/day ...
export const PICKS_THETA_STOP_MIN_HOLD = 4;           // ... after 4 days held
// Credit verticals decay in our favor, so they take profit / stop on a different
// scale than a long debit: bank ~half the credit captured, cut if the cost to
// buy it back runs past ~1.5x the credit received (defined-risk, but don't ride
// a loser toward max loss). Expressed as % of the credit received (the marked
// P/L base for a credit spread in markOptionToMarket). The stop default was
// -100% of the credit (buy-back ~2x) — a 2:1 inverted payoff vs the +50% TP
// that let one stopped spread erase two winners; -50% makes the gates symmetric.
export const PICKS_CREDIT_TP_PCT = Number(process.env.PICKS_CREDIT_TP_PCT ?? 0.50);   // bank +50% of the credit
export const PICKS_CREDIT_STOP_PCT = Number(process.env.PICKS_CREDIT_STOP_PCT ?? 0.50); // cut at -50% of the credit (buyback ~1.5x)

// ---- Sizing ----------------------------------------------------------------
export const PICKS_GROSS_TARGET = 0.80;               // deploy 80% of book, rest cash
export const PICKS_DISPLAY_ACCOUNT = Number(process.env.PICKS_DISPLAY_ACCOUNT ?? 25000);
export const PICKS_SIZE_FULL_ROSTER_N = 5;            // ramp gross to full at 5 names
export const PICKS_SIZE_TILT_MIN = 0.6, PICKS_SIZE_TILT_MAX = 1.4;
// A pick whose entry signal is still a wait/dip trigger (entry.now === false)
// sizes down. Since the 2026-07-10 entry gate an actionable pick is ALWAYS
// entry-confirmed (a wait-entry name demotes to the watch group), so this
// haircut now only shapes the display sizing of contract-bearing WATCH ideas.
export const PICKS_ENTRY_WAIT_SIZE_MULT = Number(process.env.PICKS_ENTRY_WAIT_SIZE_MULT ?? 0.75);
// Tactical puts are a below-bar defensive exception, so their advertised size
// reduction must survive portfolio normalization rather than being redistributed
// to the same name when the roster is small.
export const PICKS_TACTICAL_SIZE_CONFIG = Number(process.env.PICKS_TACTICAL_SIZE_MULT ?? 0.50);
export const PICKS_TACTICAL_SIZE_MULT = Number.isFinite(PICKS_TACTICAL_SIZE_CONFIG)
  ? Math.max(0.25, Math.min(0.75, PICKS_TACTICAL_SIZE_CONFIG))
  : 0.50;

// A high-cap continuation regime may favor primary-scenario alignment in rank,
// but only by a small bounded amount. Against-primary names in that state must
// already be Strong before the regime layer touches them.
export const PICKS_SCENARIO_HIGH_GROSS_MIN = Number(process.env.PICKS_SCENARIO_HIGH_GROSS_MIN ?? 0.85);
export const PICKS_PRIMARY_ALIGNMENT_SORT_NUDGE = 0.15;

// ---- One simple market regime (SPY trend + VIX) ----------------------------
export const PICKS_RISKOFF_VIX = 20;
export const PICKS_SEVERE_VIX = 28;
export const PICKS_RISKOFF_SPY = -1.0;                // SPY 1d % that confirms risk-off
export const PICKS_RISKON_SPY = 0.6;
export const PICKS_RISKOFF_GROSS = 0.6;               // de-gross multipliers
export const PICKS_SEVERE_GROSS = 0.4;
export const PICKS_RISKOFF_PUT_BAR = -3;              // tactical-put bar in risk-off (sub-conviction)

// ---- Entry-timing thresholds (also mirrored to the client live gate) -------
// Entry timing is an EXECUTION overlay, not part of directional conviction.
// Every price/volume indicator below is recomputed from one confirmed-bar cutoff.
export const PICKS_TIMING_MIN_BARS = 30;
export const PICKS_TIMING_KNIFE_RET1D = -6;           // legacy fallback when prior ATR is unavailable
export const PICKS_TIMING_KNIFE_RET3D = -8;
export const PICKS_TIMING_KNIFE_SEVERE_1D = -8;
export const PICKS_TIMING_KNIFE_SEVERE_3D = -12;
export const PICKS_TIMING_CHASE_RSI = 72;             // soft heat band in the trade direction
export const PICKS_TIMING_CHASE_DIST_SMA20 = 8;       // soft extension band
export const PICKS_TIMING_CHASE_DIST_SMA20_SOFT = 4;  // mild stretch
export const PICKS_TIMING_CHASE_52W = 0.97;           // retained for the live client gate
export const PICKS_TIMING_CHASE_RET5D = 12;           // exhaustion-confluence input
export const PICKS_TIMING_CHASE_RET3D = 10;
export const PICKS_TIMING_VOL_CONFIRM = 1.3;          // directional turn-day confirmation
export const PICKS_TIMING_VOL_DRY = 0.90;             // pullback volume vs preceding baseline
export const PICKS_TIMING_VOL_CLIMAX = 1.80;
export const PICKS_TIMING_PULLBACK_BAND = 3;          // retained for the live client gate
// 1 = the 3–7 session macro-event drag counts toward the timing score again
// (pre-2026-10-27 behavior). The 0–2 session hard wait always applies.
export const PICKS_EVENT_SOFT_BLOCKS = process.env.PICKS_EVENT_SOFT_BLOCKS === "1";
// Event-aware Top Picks (2026-11-06): open picks may enter THROUGH a macro
// event or the stock's own earnings when lib/event-play.mjs says the evidence
// agrees, instead of always waiting for the event to clear; plus the
// post-shock put lane. Top Picks only (topPicksPolicy); the shared grade and
// every other caller keep the old waits. PICKS_EVENT_AWARE=0 restores them.
export const PICKS_EVENT_AWARE = process.env.PICKS_EVENT_AWARE !== "0";
// Macro, cycle and rotation context (lib/macro-context.mjs, built 2026-11-08,
// ON since the owner approved it on 2026-11-08; PICKS_MACRO_CONTEXT=0 turns it
// all off). Every stock carries its macro fit (at most +/-1.5 points), a trade
// the fit points against by PICKS_MACRO_BLOCK_PTS or more is kept off the open
// list, the Fed-path axis also reads the hikes or cuts already priced, the
// rotation axis reads the one-month offense-vs-defense spread instead of one
// day, and the AI grader sees the cycle, rotation and stress read. The
// 2008-2026 replay favored the block over adding the points to the grade
// (docs/top-picks.md, "Macro, cycle and rotation context").
export const PICKS_MACRO_CONTEXT = process.env.PICKS_MACRO_CONTEXT !== "0";
// Signed option flow (lib/flow-direction.mjs, 2026-11-16, live on merge by
// owner decision): the grade's Unusual flow vote, the FLO engine and the
// 7-day flow fallback read each flagged trade's side (bought at the ask or
// sold at the bid), weight it in delta dollars and confirm it with the next
// morning's open interest. FLOW_SIGNED=0 brings back the older call/put count.
export const PICKS_FLOW_SIGNED = process.env.FLOW_SIGNED !== "0";
// The Stocktwits point (2027-01-06, Owner decision 2026-12-23): the bullish-minus-bearish
// share of the newest posts used to add or take one point in the Narrative
// pillar. It is still read and shown, but no longer scored. 1 brings it back.
export const PICKS_STOCKTWITS_VOTE = /^(1|on|true|yes)$/i.test(String(process.env.PICKS_STOCKTWITS_VOTE ?? "").trim());
// 1 = also add the fit's points to the grade (before the market-regime overlay,
// never across zero). Off by default: the fit is shown and used as a block.
export const PICKS_MACRO_POINTS = process.env.PICKS_MACRO_POINTS === "1";
// Macro points against the trade that keep it off the open list (a call at
// -0.5 or lower, a put at +0.5 or higher). 0 turns the block off.
export const PICKS_MACRO_BLOCK_PTS = Math.max(0, Number(process.env.PICKS_MACRO_BLOCK_PTS ?? 0.5) || 0);
// One-month offense-minus-defense spread (pp) that flags a rotation (+/-1).
export const PICKS_MACRO_ROTATION_PP_20D = Number(process.env.PICKS_MACRO_ROTATION_PP_20D ?? 4);
// Hikes (or cuts) priced over the next year, in percentage points of the 2-year
// yield over fed funds, that sets the Fed-path axis floor.
export const PICKS_MACRO_FED_PRICED_PTS = Number(process.env.PICKS_MACRO_FED_PRICED_PTS ?? 0.25);
// Crowd & positioning hooks (lib/crowd/, 2026-11-09). Every one is OFF by
// default until the shadow read (lib/shadow-research.mjs, Owner Lab Evidence
// tab) clears the agreed bar (the Dec 7 lock was lifted 2026-11-16); the facts are logged
// either way. Each is a repo variable passed by daily.yml.
// 1 = a put is kept off the open list while the name is hard to borrow (IBKR
// fee at PICKS_CROWD_SQUEEZE_FEE or more) or borrow is tight and FINRA short
// volume is already heavy (fee at PICKS_CROWD_SQUEEZE_FEE_LO or more and the
// short-volume share z at PICKS_CROWD_SQUEEZE_SVZ or more): squeeze fuel,
// gate `crowd-squeeze`.
export const PICKS_CROWD_SQUEEZE_VETO = process.env.PICKS_CROWD_SQUEEZE_VETO === "1";
// Company credit (2026-12-01, owner: "if a company's spread is rising fast
// and hard it means it could be under distress"): a new call is kept off a
// company whose own bonds read as distress (lib/company-credit.mjs
// CREDIT_RULES; gate `credit-distress`). On by default; 0 turns it off.
// Puts are never held back by it, and a company with no bonds never is.
export const PICKS_CREDIT_VETO = !/^(0|off|false|no)$/i.test(String(process.env.PICKS_CREDIT_VETO ?? "").trim());
export const PICKS_CROWD_SQUEEZE_FEE = Number(process.env.PICKS_CROWD_SQUEEZE_FEE ?? 5);
export const PICKS_CROWD_SQUEEZE_FEE_LO = Number(process.env.PICKS_CROWD_SQUEEZE_FEE_LO ?? 2);
export const PICKS_CROWD_SQUEEZE_SVZ = Number(process.env.PICKS_CROWD_SQUEEZE_SVZ ?? 1.5);
// The AI grader's prompt gets the crowd lines (CFTC positioning, Cboe
// put/call, margin debt, and the name's short volume, borrow fee and retail
// attention, plus the credit and forced-selling line) after the macro block.
// On by default since 2026-12-01 (the full picture for the grader, Owner
// request); 0 = the prompt is byte-for-byte as before.
export const PICKS_CROWD_GRADER = process.env.PICKS_CROWD_GRADER !== "0";
// The full picture for the AI grader (2026-12-01, lib/grader-context.mjs):
// four more prompt blocks after the crowd lines, each on by default with its
// own kill switch (0 = that block is left out, the rest unchanged):
//   PICKS_GRADER_NEWS       labeled news events still in force, with the
//                           priced-in check (news-events.mjs)
//   PICKS_GRADER_VALUATION  the Valuation lab value, analysts' target, what
//                           the price implies and the umbrella (prior build)
//   PICKS_GRADER_MARKET     the Regime Lab market type, the Bottom tracker
//                           verdict and the Quant labs market-fall odds
//   PICKS_GRADER_ENGINES    the strategy engines' open trades, recent closes
//                           and the Fundamentals rank on the name
// Context only: no block adds points, gates or vetoes; the grader reads them.
export const PICKS_GRADER_NEWS = process.env.PICKS_GRADER_NEWS !== "0";
export const PICKS_GRADER_VALUATION = process.env.PICKS_GRADER_VALUATION !== "0";
export const PICKS_GRADER_MARKET = process.env.PICKS_GRADER_MARKET !== "0";
export const PICKS_GRADER_ENGINES = process.env.PICKS_GRADER_ENGINES !== "0";
// The code chart read (2026-12-04, lib/technical-analysis.mjs taSnapshot:
// trend votes, volume, the Fibonacci leg, support / resistance zones), one
// line after TECHNICAL STRUCTURE. Context only, like the blocks above.
export const PICKS_GRADER_CHART = process.env.PICKS_GRADER_CHART !== "0";
// tastytrade's vol line (2026-12-10, lib/tastytrade.mjs tastyGraderLine): the
// name's IV with its rank and percentile over the past year, 30-day realized
// vol and the gap, IV by expiry, beta, borrow and the next report's date and
// time of day, one line after the company credit line. Context only, like the
// blocks above; a name with no fresh tastytrade row gets no line.
export const PICKS_GRADER_BROKER = process.env.PICKS_GRADER_BROKER !== "0";
// History standing (2026-12-10, lib/history-standing.mjs): one HISTORY line
// saying where the 10-year, fed funds, the curve, the Baa spread, CPI
// inflation, VIX and Fear & Greed sit in their own 1-year / 10-year / full
// history (percentiles). Whole market, the same line for every name. Context
// only, like the blocks above.
export const PICKS_GRADER_HISTORY = process.env.PICKS_GRADER_HISTORY !== "0";
// The outside view on growth (2026-12-22, lib/valuation-base-rates.mjs): one
// clause in the valuation line, how often companies growing as fast went on to
// deliver the growth the price needs. Not a switch of its own: it follows
// VALUATION_OUTSIDE_VIEW and needs the valuation line it sits in.
export const PICKS_GRADER_OUTSIDE = PICKS_GRADER_VALUATION && process.env.VALUATION_OUTSIDE_VIEW !== "0";
// Memory turn watch (2026-12-22, lib/memory-turn.mjs): one MEMORY CYCLE line
// for memory makers only (MU, SNDK, WDC): the weekly memory-turn flag, the
// 30-day DRAM spot change, the spot premium over contract and Korea's chip
// exports. Context only, like the blocks above; other names get no line.
export const PICKS_GRADER_MEMORY = process.env.PICKS_GRADER_MEMORY !== "0";
// The news line says whether a story is priced in after the market AND the
// stock's own group (2026-12-22, lib/story-move.mjs). Follows its switch.
const PICKS_GRADER_GROUP = PICKS_GRADER_NEWS && !/^(?:0|false|off)$/i.test(String(process.env.EVENT_PRICED_GROUP ?? "1").trim());
// A figure we do not have is left out of the grader's facts (2027-01-06, Owner
// approved 2026-12-23). Before, a missing EPS or revenue growth, analyst
// target, P/E, beta, option-implied report move, RSI, volume or IV change read
// as a real zero ("analyst target $0 (-100.0% vs spot)"). A real zero still
// shows. The same switch prints report moves in percent: the store keeps them
// as fractions, and the old text read a 6.5% option-implied move as "±0.1%".
// Every other line of a name with every figure reads word for word as before.
// The grade's short interest vote follows the same switch (Owner approved
// 2026-12-23): with no share-of-float figure from FINRA or Yahoo there is no
// vote, where a missing one read as 0% (shortInterestVote in scripts/build.mjs).
// 0 = the text and the vote as before.
export const PICKS_GRADER_SKIP_MISSING = process.env.PICKS_GRADER_SKIP_MISSING !== "0";
// 1 = the AI grader's credit and forced-selling line also names stressed funds,
// as before 2027-01-06: "stressed hot funds hold X days of its volume", "part
// of today's hot-fund cluster selloff" and the ending "forced selling can
// overshoot and then reverse". Off since 2027-01-06 (Owner approved
// 2026-12-28): the fund list counted companies' own stakes as funds in
// trouble, the cluster read never looked at funds at all, and in a test on
// 2013-2026 fund filings stocks held by stressed funds did no worse than
// similar stocks and did not bounce after the selling. The rest of the line
// (default chance, pledged shares, ETF rebalance, insiders, borrow) stays.
// Both numbers are still logged every day (hfp, csh in the shadow row).
export const PICKS_GRADER_FUND_STRESS = /^(?:1|on|true|yes)$/i.test(String(process.env.PICKS_GRADER_FUND_STRESS ?? "").trim());
// Stamped on new record trades (graderContext) so the Track Record draws a
// dated divider: the date plus the blocks that were on. Null with all five
// (crowd included) off, the prompt as it was before 2026-12-01.
export const PICKS_GRADER_CONTEXT_VERSION = (() => {
  const on = [["crowd", PICKS_CROWD_GRADER], ["news", PICKS_GRADER_NEWS], ["valuation", PICKS_GRADER_VALUATION], ["market", PICKS_GRADER_MARKET], ["engines", PICKS_GRADER_ENGINES]].filter(([, v]) => v).map(([k]) => k);
  // The chart read (2026-12-04) adds its own tag, so the divider is dated.
  // The history line and the tastytrade vol line (both 2026-12-10) add their
  // own tags, so each mix of them draws its own dated divider. The outside
  // view on growth (2026-12-22) is a clause of the valuation line, and the
  // memory line (2026-12-22) has its own; both are tagged last, outside first,
  // and either one dates the divider 2026-12-22. Priced-in against the group
  // (2026-12-22) comes after them.
  const later = [...on, ...(PICKS_GRADER_CHART ? ["chart"] : []), ...(PICKS_GRADER_HISTORY ? ["history"] : []), ...(PICKS_GRADER_BROKER ? ["broker"] : [])];
  const dec22 = [...(PICKS_GRADER_OUTSIDE ? ["outside"] : []), ...(PICKS_GRADER_MEMORY ? ["memory"] : []), ...(PICKS_GRADER_GROUP ? ["group"] : [])];
  // Missing figures left out and report moves in percent (2027-01-06): tagged
  // "gaps". Stressed funds left out of the crowd block (same date): tagged
  // "nofunds", always last, only when that block is on.
  const jan6 = [...(PICKS_GRADER_SKIP_MISSING ? ["gaps"] : []), ...(PICKS_CROWD_GRADER && !PICKS_GRADER_FUND_STRESS ? ["nofunds"] : [])];
  if (jan6.length) return `2027-01-06-full:${[...later, ...dec22, ...jan6].join(",")}`;
  if (dec22.length) return `2026-12-22-full:${[...later, ...dec22].join(",")}`;
  if (PICKS_GRADER_HISTORY || PICKS_GRADER_BROKER) return `2026-12-10-full:${later.join(",")}`;
  if (PICKS_GRADER_CHART) return `2026-12-04-full:${[...on, "chart"].join(",")}`;
  return on.length ? `2026-12-01-full:${on.join(",")}` : null;
})();
// 1 = the AI grader's prompt gets the name's linked prediction-market odds
// (lib/prediction/, Kalshi and Polymarket: chance, 7-day move, days to the
// result, the link's direction). Off = the prompt is byte-for-byte unchanged.
// Off by default; the Owner can switch it on in Settings (the 2026-12-07 lock
// was lifted on 2026-11-16).
export const PICKS_ODDS_GRADER = process.env.PICKS_ODDS_GRADER === "1";
// Source of the market tape's put/call axis: "universe" (default; the tracked
// names' option open interest, as before) or "cboe" (the Cboe equity-only
// put/call ratio's percentile against its own 250 sessions, from crowd.json:
// -2 at PICKS_MACRO_PUTCALL_CBOE_VHI+, -1 at _HI+, +1 at _LO or below). The
// universe read stays the fallback on a day Cboe has not published.
export const PICKS_MACRO_PUTCALL_SRC = process.env.PICKS_MACRO_PUTCALL_SRC === "cboe" ? "cboe" : "universe";
export const PICKS_MACRO_PUTCALL_CBOE_HI = Number(process.env.PICKS_MACRO_PUTCALL_CBOE_HI ?? 75);
export const PICKS_MACRO_PUTCALL_CBOE_VHI = Number(process.env.PICKS_MACRO_PUTCALL_CBOE_VHI ?? 90);
export const PICKS_MACRO_PUTCALL_CBOE_LO = Number(process.env.PICKS_MACRO_PUTCALL_CBOE_LO ?? 15);
// Market-side lanes (2026-11-20, owner decision after the Jun 24-Nov 19
// backtest: the grade bar showed no edge at any level from 4 to 8, so a lower
// bar adds trades without lowering their quality). When the market tape reads
// risk-on, calls are on the market's side; risk-off or severe risk-off, puts.
// A stock trade on the market's side opens at PICKS_MARKET_SIDE_BAR with a
// strong or moderate thesis, one against it needs PICKS_MARKET_AGAINST_BAR, the
// AI grader runs on the market's side every Top Picks run, and the macro
// block only stops trades against the market. A neutral tape changes nothing,
// and gold, bond and volatility funds are left out (their side is not the
// market's). PICKS_MARKET_SIDE=0 turns all of it off.
export const PICKS_MARKET_SIDE = process.env.PICKS_MARKET_SIDE !== "0";
export const PICKS_MARKET_SIDE_BAR = Number(process.env.PICKS_MARKET_SIDE_BAR ?? 5);
export const PICKS_MARKET_AGAINST_BAR = Number(process.env.PICKS_MARKET_AGAINST_BAR ?? 8);
// Stamped on every new record trade while the lanes are on (Track Record divider).
export const PICKS_MARKET_SIDE_VERSION = PICKS_MARKET_SIDE ? "2026-11-20-market-side" : null;
// 0 = call the AI grader even when no candidate can become an open pick.
export const PICKS_AI_SKIP_WHEN_NONE_READY = process.env.PICKS_AI_SKIP_WHEN_NONE_READY !== "0";
export const PICKS_ENTRY_READY_BAR = 2;               // execution score bar; prerequisites also bind
export const PICKS_ENTRY_EXTENDED_DIST = 4;
export const PICKS_ENTRY_EXTENDED_HARD = 15;
export const PICKS_ENTRY_CHASE_RSI_HARD = 80;
export const PICKS_ENTRY_EXTREME_DIST = 25;           // a single catastrophic extension is still a veto
export const PICKS_ENTRY_EXTREME_RSI = 88;
export const PICKS_ENTRY_EXTREME_RET5D = 20;
export const PICKS_ENTRY_PULLBACK_ATR_MULT = 1.5;     // reachable wait trigger, clamped 2–5%
export const PICKS_TIMING_IMPULSE_LOOKBACK = 20;
export const PICKS_TIMING_IMPULSE_MIN_PCT = 4;
export const PICKS_TIMING_PULLBACK_RETRACE_LO = 0.25;
export const PICKS_TIMING_PULLBACK_RETRACE_HI = 0.50;
export const PICKS_TIMING_PULLBACK_RETRACE_DEEP = 0.67;
export const PICKS_TIMING_PULLBACK_MAX_SESSIONS = 10;
export const PICKS_TIMING_STRUCTURE_MAX_ATR = 2;
export const PICKS_TIMING_MIN_RR = 1.5;
export const PICKS_TIMING_EARNINGS_HARD_DAYS = 2;
export const PICKS_TIMING_EARNINGS_DEFER_DAYS = 7;
export const PICKS_TIMING_EVENT_HARD_DAYS = 2;
export const PICKS_ENTRY_TIMING_VERSION = 5;
export const PICKS_TIMING_THRESHOLDS = Object.freeze({
  volatility: ENTRY_VOLATILITY_POLICY,
  knifeRet1d: PICKS_TIMING_KNIFE_RET1D,
  knifeRet3d: PICKS_TIMING_KNIFE_RET3D,
  chaseRsi: PICKS_TIMING_CHASE_RSI,
  chaseDistSma20: PICKS_TIMING_CHASE_DIST_SMA20,
  chaseDistSma20Soft: PICKS_TIMING_CHASE_DIST_SMA20_SOFT,
  chase52w: PICKS_TIMING_CHASE_52W,
  chaseRet5d: PICKS_TIMING_CHASE_RET5D,
  chaseRet3d: PICKS_TIMING_CHASE_RET3D,
  volConfirm: PICKS_TIMING_VOL_CONFIRM,
  volDry: PICKS_TIMING_VOL_DRY,
  extendedDist: PICKS_ENTRY_EXTENDED_DIST,
  extendedHard: PICKS_ENTRY_EXTENDED_HARD,
  rsiHard: PICKS_ENTRY_CHASE_RSI_HARD,
  minRewardRisk: PICKS_TIMING_MIN_RR,
});

// ---- IV cost ---------------------------------------------------------------
// Cheap / Rich / Very rich cut-offs live in lib/iv-richness.mjs (one rule for
// the grade, Top Picks, the Strategy builder and Trending IV).
export const PICKS_IVRANK_MIN_N = Number(process.env.PICKS_IVRANK_MIN_N ?? 10); // min IV-history entries to rank (attachIvRanks)

// ---- Overnight global-tape axis (consumed by deriveGlobalTapeAxis) ----------
// The axis is the day's saved PRE-OPEN overnight call (lib/overnight-tone.mjs,
// data/overnight-log.json), frozen at about 09:05 ET. Intraday swings in
// futures belong to the indexes axis, so the tape axis no longer re-reads the
// live session. PICKS_MACRO_GLOBAL=0 turns the axis off.
export const PICKS_MACRO_GLOBAL = process.env.PICKS_MACRO_GLOBAL !== "0";
